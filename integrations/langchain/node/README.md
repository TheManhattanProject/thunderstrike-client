# LangChain for Thunderstrike in Node.js

Use Node.js 20 or newer.

```sh
npm install @shortsqueeze/langchain-thunderstrike @langchain/core@1 @shortsqueeze/thunderstrike@^0.1.5
```

To build the TypeScript adapter from the client source, run the following
commands from the repository root.

```sh
cd integrations/langchain/node
npm install
npm pack
```

In your application directory, run
`npm install @langchain/core@1 @shortsqueeze/thunderstrike@^0.1.5 /path/to/shortsqueeze-langchain-thunderstrike-0.1.0.tgz`.
The package exports an ES module with TypeScript declarations.

```js
import { readFileSync } from "node:fs";
import { Document } from "@langchain/core/documents";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { ThunderstrikeClient } from "@shortsqueeze/thunderstrike";
import {
  ThunderstrikeCache, ThunderstrikeChatMessageHistory,
  ThunderstrikeDocumentStore, thunderstrikeTools,
} from "@shortsqueeze/langchain-thunderstrike";

const db = await ThunderstrikeClient.connect({
  endpoints: ["127.0.0.1:7380"], tlsServerName: "localhost",
  tlsCaPem: readFileSync("ca.crt"),
});
try {
  const cache = new ThunderstrikeCache(db, "demo-v1");
  const model = new FakeListChatModel({ responses: ["first", "second"], cache });
  console.log((await model.invoke("Hello")).content);
  console.log((await model.invoke("Hello")).content); // Same response.

  const docs = new ThunderstrikeDocumentStore(db, "manual");
  await docs.mset([["intro", new Document({ pageContent: "Welcome" })]]);
  console.log(await docs.mget(["intro", "missing"])); // A Document and undefined.
  await docs.mdelete(["intro"]);

  const history = new ThunderstrikeChatMessageHistory(db, "session-1", "demo");
  await history.addUserMessage("Hello");
  console.log(await history.getMessages());
  await history.clear(); // Only session-1.

  const tools = thunderstrikeTools(db, { namespace: "support-text" });
} finally {
  db.close();
}
```

Use `ThunderstrikeByteStore` for Uint8Array values and `ThunderstrikeJSONStore`
for JSON state. Wrap an embeddings provider with
`new ThunderstrikeEmbeddings(db, provider, "provider/model@version:settings")`.
The tools read UTF-8 text from the corresponding byte store. Writes and
diagnostics require explicit `writable: true` and `diagnostics: true` options.
Key enumeration and whole-cache clearing throw errors.
See the [integration guide](https://github.com/TheManhattanProject/thunderstrike-client/tree/main/integrations/langchain) for supported operations and limits.
