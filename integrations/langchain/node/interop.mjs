import assert from "node:assert/strict";
import { ThunderstrikeClient } from "@shortsqueeze/thunderstrike";
import { ThunderstrikeByteStore, ThunderstrikeDocumentStore, ThunderstrikeJSONStore } from "./dist/index.js";

const scope = process.argv[2];
const db = await ThunderstrikeClient.connect({
  endpoints: ["127.0.0.1:" + Number(process.env.THUNDERSTRIKE_MOCK_PORT)],
  insecurePlaintext: true,
});
try {
  const docs = new ThunderstrikeDocumentStore(db, scope);
  const data = new ThunderstrikeByteStore(db, scope);
  const state = new ThunderstrikeJSONStore(db, scope);
  const [doc] = await docs.mget(["doc:α"]);
  assert.equal(doc.pageContent, "hello");
  assert.equal(doc.id, "42");
  assert.deepEqual(doc.metadata, { version: 1 });
  assert.deepEqual(await state.mget(["json"]), [{ status: "started" }]);
  assert.deepEqual(await data.mget(["binary", "empty"]), [Buffer.from([255, 0]), Buffer.alloc(0)]);
  doc.metadata.version++;
  await docs.mset([["doc:α", doc]]);
  await state.mset([["json", { status: "done" }]]);
  await data.mset([["binary", Buffer.alloc(0)], ["empty", Buffer.from([255, 255])]]);
} finally {
  db.close();
}
