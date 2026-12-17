import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Document } from "@langchain/core/documents";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { ThunderstrikeClient } from "@shortsqueeze/thunderstrike";
import {
  ThunderstrikeByteStore, ThunderstrikeCache, ThunderstrikeChatMessageHistory,
  ThunderstrikeDocumentStore, ThunderstrikeEmbeddings, ThunderstrikeJSONStore, thunderstrikeTools,
} from "./dist/index.js";

const port = Number(process.env.THUNDERSTRIKE_MOCK_PORT);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536, "Set THUNDERSTRIKE_MOCK_PORT");
const db = await ThunderstrikeClient.connect({ endpoints: ["127.0.0.1:" + port], insecurePlaintext: true });
after(() => db.close());

test("batch store preserves empty values, missing keys and duplicate order", async () => {
  const store = new ThunderstrikeByteStore(db, randomUUID());
  await store.mset([]);
  await store.mdelete([]);
  assert.deepEqual(await store.mget([]), []);
  const payload = Buffer.from([255, 0, 17]);
  await store.mset([["k", Buffer.from("old")], ["empty", Buffer.alloc(0)], ["k", payload]]);
  assert.deepEqual(await store.mget(["k", "missing", "empty", "k"]), [payload, undefined, Buffer.alloc(0), payload]);
  await store.mdelete(["k", "absent"]);
  assert.deepEqual(await store.mget(["k"]), [undefined]);
  await assert.rejects(store.yieldKeys().next(), /enumerate/);
});

test("document and state use distinct namespaces", async () => {
  const ns = randomUUID();
  const docs = new ThunderstrikeDocumentStore(db, ns);
  const state = new ThunderstrikeJSONStore(db, ns);
  const doc = new Document({ id: "1", pageContent: "मैं", metadata: { tags: ["x"] } });
  await docs.mset([["x", doc]]);
  await state.mset([["x", false]]);
  assert.deepEqual(await docs.mget(["x", "y"]), [doc, undefined]);
  assert.deepEqual(await state.mget(["x"]), [false]);
  assert.deepEqual(await new ThunderstrikeDocumentStore(db, ns + ":other").mget(["x"]), [undefined]);
  await assert.rejects(state.mset([["x", null]]), /non-null/);
});

test("cache preserves generations, model separation, long inputs and tool calls", async () => {
  const cache = new ThunderstrikeCache(db, randomUUID());
  const message = new AIMessage({ content: "", tool_calls: [{ name: "lookup", args: { id: 1 }, id: "42", type: "tool_call" }] });
  const prompt = "😊".repeat(70000);
  const values = [{ text: "a" }, { text: "", message, generationInfo: { finish: "tool" } }];
  await cache.update(prompt, "model", values);
  assert.equal(await cache.lookup(prompt, "other"), null);
  const [text, chat] = await cache.lookup(prompt, "model");
  assert.deepEqual(text, values[0]);
  assert.ok(chat.message instanceof AIMessage);
  assert.deepEqual(chat.message.tool_calls, message.tool_calls);
  assert.deepEqual(chat.generationInfo, values[1].generationInfo);
  await assert.rejects(cache.clear(), /Whole-cache/);
  assert.equal(await cache.delete(prompt, "model"), true);
  assert.equal(await cache.lookup(prompt, "model"), null);
  await cache.update("a_b", "c", values);
  assert.equal(await cache.lookup("a", "b_c"), null);
});

test("LangChain model reuses a cached response", async () => {
  const cache = new ThunderstrikeCache(db, randomUUID());
  const model = new FakeListChatModel({ responses: ["first", "second"], cache });
  assert.equal((await model.invoke("question")).content, "first");
  assert.equal((await model.invoke("question")).content, "first");
  assert.equal((await model.invoke("different")).content, "second");
});

test("chat history appends and clears just one session", async () => {
  const ns = randomUUID();
  const log = new ThunderstrikeChatMessageHistory(db, "one", ns);
  const other = new ThunderstrikeChatMessageHistory(db, "two", ns);
  assert.deepEqual(await log.getMessages(), []);
  await log.addMessages([]);
  await log.addMessages([new HumanMessage("a\nb"), new AIMessage("hi")]);
  await log.addMessage(new ToolMessage({ content: "ok", tool_call_id: "42" }));
  const messages = await log.getMessages();
  assert.deepEqual(messages.map(m => m.content), ["a\nb", "hi", "ok"]);
  assert.equal(messages[2].tool_call_id, "42");
  await Promise.all(Array.from({ length: 10 }, (_, i) => log.addUserMessage(String(i))));
  assert.equal((await log.getMessages()).length, 13);
  await other.addUserMessage("keep");
  await log.clear();
  assert.deepEqual(await log.getMessages(), []);
  assert.equal((await other.getMessages())[0].content, "keep");
});

test("embedding cache batches misses and separates queries from documents", async () => {
  const calls = [];
  const ns = randomUUID();
  const model = {
    async embedDocuments(texts) { calls.push(texts); return texts.map(t => [t.length]); },
    async embedQuery(t) { calls.push(t); return [-t.length]; },
  };
  const emb = new ThunderstrikeEmbeddings(db, model, "v1", ns);
  assert.deepEqual(await emb.embedDocuments(["ab", "x", "ab"]), [[2], [1], [2]]);
  assert.deepEqual(await emb.embedDocuments(["x", "abc"]), [[1], [3]]);
  assert.deepEqual(await emb.embedQuery("x"), [-1]);
  assert.deepEqual(await emb.embedQuery("x"), [-1]);
  assert.deepEqual(calls, [["ab", "x"], ["abc"], "x"]);
  await new ThunderstrikeEmbeddings(db, model, "v2", ns).embedQuery("x");
  assert.equal(calls.length, 4);
});

test("read-only by default, scoped writes and opt-in diagnostics", async () => {
  const namespace = randomUUID();
  const read = thunderstrikeTools(db, { namespace: namespace + ":other" });
  assert.deepEqual(read.map(t => t.name), ["thunderstrike_get", "thunderstrike_exists", "thunderstrike_mget"]);
  const tools = Object.fromEntries(thunderstrikeTools(db, { namespace, writable: true, diagnostics: true })
    .map(t => [t.name.slice("thunderstrike_".length), t]));
  await tools.set.invoke({ key: "k", value: "" });
  assert.equal(await tools.get.invoke({ key: "k" }), "");
  await tools.append.invoke({ key: "k", value: "b" });
  assert.equal(await tools.get.invoke({ key: "k" }), "b");
  assert.equal(await read[0].invoke({ key: "k" }), null);
  assert.equal(await tools.exists.invoke({ key: "k" }), true);
  await tools.mset.invoke({ items: { a: "1", b: "2" } });
  assert.deepEqual(await tools.mget.invoke({ keys: ["b", "missing", "a"] }), ["2", null, "1"]);
  assert.deepEqual(await tools.mdelete.invoke({ keys: ["a", "b"] }), [true, true]);
  assert.equal(await tools.delete.invoke({ key: "k" }), true);
  assert.equal(await tools.ping.invoke({}), "OK");
  assert.ok((await tools.stats.invoke({})).requests > 0);
});
