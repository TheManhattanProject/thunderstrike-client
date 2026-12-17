# LangChain for Thunderstrike in Python

Use Python 3.10 or newer.

```sh
python -m pip install langchain-thunderstrike
```

To install from the client source root, run
`python -m pip install ./integrations/langchain/python`.

The adapter reuses the Rust-backed `thunderstrike` client. Configure the
endpoint, TLS name and CA for your deployment.

```python
from pathlib import Path
from langchain_core.documents import Document
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from thunderstrike import Thunderstrike
from langchain_thunderstrike import (
    ThunderstrikeCache, ThunderstrikeChatMessageHistory,
    ThunderstrikeDocumentStore, thunderstrike_tools,
)

db = Thunderstrike("127.0.0.1:7380", tls_server_name="localhost",
                   tls_ca_pem=Path("ca.crt").read_bytes())
try:
    cache = ThunderstrikeCache(db, namespace="demo-v1")
    model = FakeListChatModel(responses=["first", "second"], cache=cache)
    print(model.invoke("Hello").content)
    print(model.invoke("Hello").content)  # Reuses the same response.

    docs = ThunderstrikeDocumentStore(db, namespace="manual")
    docs.mset([("intro", Document(page_content="Welcome", metadata={"version": 1}))])
    print(docs.mget(["intro", "missing"]))  # A Document and None.
    docs.mdelete(["intro"])

    history = ThunderstrikeChatMessageHistory(db, "session-1", namespace="demo")
    history.add_user_message("Hello")
    print(history.messages)
    history.clear()  # Only session-1.

    tools = thunderstrike_tools(db, namespace="support-text")
finally:
    db.close()
```

Use `ThunderstrikeByteStore` for bytes and `ThunderstrikeJSONStore` for
JSON state with the same batch API. For embedding reuse, wrap an existing
LangChain embeddings provider with
`ThunderstrikeEmbeddings(db, provider, model_id="provider/model@version:settings")`.
LangChain Core runs async calls such as `amget`, `alookup`, `aadd_messages`
and `aembed_documents` in its executor. The chat history adapter targets
the legacy LangChain Core 1.x history interface.

Agent tools default to read-only. Pass `writable=True` or `diagnostics=True`
only for callers with those permissions. Access the same text through a
`ThunderstrikeByteStore` with the same namespace, using UTF-8 bytes.
Key enumeration and whole-cache clearing raise `NotImplementedError`.
See the [integration guide](https://github.com/TheManhattanProject/thunderstrike-client/tree/main/integrations/langchain) for supported operations and limits.
