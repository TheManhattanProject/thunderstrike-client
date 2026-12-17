# LangChain integrations

Use [Python](python/README.md) or [Node.js and TypeScript](node/README.md)
with a connected Thunderstrike client. Both packages are optional. The
application owns the client and closes it after the last operation.

| Adapter | Operations |
| --- | --- |
| `ThunderstrikeCache` | Cache text and chat generations by prompt and model configuration. Delete an exact pair. |
| `ThunderstrikeEmbeddings` | Cache query and document vectors separately. Batch missing texts and reuse duplicates. |
| `ThunderstrikeByteStore` | Batch read, write and delete arbitrary bytes by ID. |
| `ThunderstrikeDocumentStore` | Store LangChain documents by ID with text, metadata and optional document ID. |
| `ThunderstrikeJSONStore` | Store application memory, preferences, session data or tool results by ID. |
| `ThunderstrikeChatMessageHistory` | Append messages in batches, read a session and clear one session. |
| `thunderstrike_tools` / `thunderstrikeTools` | Read text from a scoped byte store. Enable writes or diagnostics explicitly. |

## Scope and storage

- Choose namespaces in trusted application code. Separate tenants and data
  versions. Namespace selection does not replace authorization. The tools
  access only the selected byte store. Use a dedicated namespace for UTF-8 text.
  Writes allow replacement, appending and deletion of known keys. Diagnostics
  expose client-wide counters and connectivity.
- Store keys include a format version, store type, SHA-256 namespace digest
  and the UTF-8 ID. Keep the entire key within 65,535 bytes. Prompt and vector
  inputs use fixed-size digests. Include the embedding provider, model,
  version and settings in the model ID. Values remain readable to database
  clients with access to the keys.
- Python and Node share byte, document, JSON and embedding formats. Use
  JSON-compatible metadata and state, with integers in JavaScript's safe
  range. Reserve top-level null for misses. Byte values that are empty or
  begin with 0xff get one extra 0xff prefix because SET rejects empty payloads.
  Chat history and generation caches use language-specific message formats.
- Batch reads preserve request order and misses. Repeated IDs in one
  batch write use the last value. The native SDK pipelines the operations.
  A failed batch can have partially applied. Transport and decoding errors
  propagate to the caller.
- Each chat session occupies one growing value and reads the full history.
  Rotate or clear sessions before reaching the server's value limit. Do not
  blindly retry APPEND after a lost response. This adapter provides message
  history only. LangGraph checkpointing and search by similarity are outside
  its scope.

## Deferred operations

Key enumeration (`yield_keys` / `yieldKeys`) and whole-cache `clear()` raise
explicit errors. No key index or background cleanup is maintained. Use
`mdelete` with known store IDs or `cache.delete(prompt, modelKey)` for a
single entry. Chat history `clear()` deletes only its own session.

## Tests

The integration tests exercise native clients against the SDK's disposable
Rust protocol test server. No model API key is used. The test server is in the client development
repository. Install the Python adapter from source and run `npm install`
and `npm run build` in the node directory. From the client root, run

```sh
cargo build --locked --example mock_server
python integrations/langchain/test.py target/debug/examples/mock_server
```

On Windows, pass the path ending in `.exe`. The runner starts a temporary
server, runs both suites and checks cross-language reads. Only the disposable
test server accepts the plaintext test connections.
