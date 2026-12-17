"""Run against the client's disposable Rust mock server on loopback."""

import asyncio
import os
import unittest
from uuid import uuid4

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, Generation
from thunderstrike import Thunderstrike

from langchain_thunderstrike import (
    ThunderstrikeByteStore,
    ThunderstrikeCache,
    ThunderstrikeChatMessageHistory,
    ThunderstrikeDocumentStore,
    ThunderstrikeEmbeddings,
    ThunderstrikeJSONStore,
    thunderstrike_tools,
)


class CountingEmbeddings(Embeddings):
    def __init__(self):
        self.calls = []

    def embed_documents(self, texts):
        self.calls.append(texts)
        return [[len(t)] for t in texts]

    def embed_query(self, text):
        self.calls.append(text)
        return [-len(text)]


class IntegrationTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        port = int(os.environ["THUNDERSTRIKE_MOCK_PORT"])
        cls.db = Thunderstrike(f"127.0.0.1:{port}", insecure_plaintext=True)
        cls.addClassCleanup(cls.db.close)

    def setUp(self):
        self.ns = uuid4().hex

    async def test_byte_store(self):
        store = ThunderstrikeByteStore(self.db, namespace=self.ns)
        self.assertEqual(store.mget([]), [])
        store.mset([])
        store.mdelete([])
        await store.amset([("k", b"first"), ("empty", b""), ("k", b"\xff\x00")])
        self.assertEqual(store.mget(["k", "absent", "empty", "k"]), [b"\xff\x00", None, b"", b"\xff\x00"])
        await store.amdelete(["k", "absent"])
        self.assertEqual(await store.amget(["k", "empty"]), [None, b""])
        with self.assertRaises(NotImplementedError):
            list(store.yield_keys(prefix="x"))
        with self.assertRaises(NotImplementedError):
            [key async for key in store.ayield_keys()]

    def test_documents_and_state(self):
        docs = ThunderstrikeDocumentStore(self.db, namespace=self.ns)
        state = ThunderstrikeJSONStore(self.db, namespace=self.ns)
        doc = Document(id="d1", page_content="हैलो", metadata={"tags": ["x", 2]})
        docs.mset([("id", doc)])
        state.mset([("id", {"enabled": False})])
        self.assertEqual(docs.mget(["id", "missing"]), [doc, None])
        self.assertEqual(state.mget(["id"]), [{"enabled": False}])
        other = ThunderstrikeDocumentStore(self.db, namespace=self.ns + ":other")
        self.assertEqual(other.mget(["id"]), [None])
        with self.assertRaises(ValueError):
            state.mset([("id", None)])

    async def test_cache(self):
        cache = ThunderstrikeCache(self.db, namespace=self.ns)
        text = Generation(text="value", generation_info={"score": 1})
        msg = AIMessage(content="", tool_calls=[{"name": "find", "args": {"q": "hi"}, "id": "42"}])
        chat = ChatGeneration(message=msg, generation_info={"finish": "tool"})
        prompt = "😊" * 70000
        self.assertIsNone(cache.lookup(prompt, "a"))
        await cache.aupdate(prompt, "a", [text, chat])
        self.assertEqual(await cache.alookup(prompt, "a"), [text, chat])
        self.assertIsNone(cache.lookup(prompt, "b"))
        with self.assertRaises(NotImplementedError):
            await cache.aclear()
        self.assertTrue(cache.delete(prompt, "a"))
        self.assertIsNone(cache.lookup(prompt, "a"))

    async def test_langchain_calls_cache(self):
        cache = ThunderstrikeCache(self.db, namespace=self.ns)
        model = FakeListChatModel(responses=["first", "second"], cache=cache)
        self.assertEqual(model.invoke("question").content, "first")
        self.assertEqual((await model.ainvoke("question")).content, "first")
        self.assertEqual(model.invoke("different").content, "second")

    async def test_chat(self):
        log = ThunderstrikeChatMessageHistory(self.db, "one", namespace=self.ns)
        other = ThunderstrikeChatMessageHistory(self.db, "two", namespace=self.ns)
        messages = [HumanMessage(content="hello\nworld"), AIMessage(content="hi")]
        self.assertEqual(log.messages, [])
        log.add_messages([])
        await log.aadd_messages(messages)
        last = ToolMessage(content="result", tool_call_id="42")
        log.add_message(last)
        self.assertEqual(await log.aget_messages(), [*messages, last])
        await asyncio.gather(*(log.aadd_messages([HumanMessage(content=str(i))]) for i in range(10)))
        self.assertCountEqual([m.content for m in log.messages[3:]], list(map(str, range(10))))
        other.add_user_message("keep")
        await log.aclear()
        self.assertEqual(log.messages, [])
        self.assertEqual(other.messages[0].content, "keep")

    async def test_embeddings(self):
        model = CountingEmbeddings()
        emb = ThunderstrikeEmbeddings(self.db, model, model_id="v1", namespace=self.ns)
        self.assertEqual(emb.embed_documents(["ab", "x", "ab"]), [[2], [1], [2]])
        self.assertEqual(await emb.aembed_documents(["x", "abc"]), [[1], [3]])
        self.assertEqual(emb.embed_query("x"), [-1])
        self.assertEqual(await emb.aembed_query("x"), [-1])
        self.assertEqual(model.calls, [["ab", "x"], ["abc"], "x"])
        ThunderstrikeEmbeddings(self.db, model, model_id="v2", namespace=self.ns).embed_query("x")
        self.assertEqual(len(model.calls), 4)

    async def test_tools(self):
        read = thunderstrike_tools(self.db, namespace=self.ns + "-read")
        self.assertEqual({t.name for t in read}, {"thunderstrike_get", "thunderstrike_exists", "thunderstrike_mget"})
        tools = {t.name.removeprefix("thunderstrike_"): t for t in thunderstrike_tools(
            self.db, namespace=self.ns, writable=True, diagnostics=True
        )}
        tools["set"].invoke({"key": "k", "value": "a"})
        self.assertTrue(tools["exists"].invoke({"key": "k"}))
        self.assertEqual(tools["append"].invoke({"key": "k", "value": "b"}), "OK")
        tools["set"].invoke({"key": "empty", "value": ""})
        self.assertEqual(tools["get"].invoke({"key": "empty"}), "")
        tools["append"].invoke({"key": "empty", "value": "ok"})
        self.assertEqual(tools["get"].invoke({"key": "empty"}), "ok")
        self.assertEqual(await tools["get"].ainvoke({"key": "k"}), "ab")
        self.assertIsNone(read[0].invoke({"key": "k"}))
        tools["mset"].invoke({"items": {"1": "one", "2": "two"}})
        self.assertEqual(tools["mget"].invoke({"keys": ["2", "missing", "1"]}), ["two", None, "one"])
        self.assertEqual(tools["mdelete"].invoke({"keys": ["1", "2"]}), [True, True])
        self.assertTrue(tools["delete"].invoke({"key": "k"}))
        self.assertEqual(tools["ping"].invoke({}), "OK")
        self.assertGreater(tools["stats"].invoke({})["requests"], 0)
