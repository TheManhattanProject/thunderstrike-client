"""Opt-in LangChain tools scoped to the caller's chosen byte store."""

from langchain_core.tools import BaseTool, tool
from thunderstrike import Thunderstrike

from .stores import ThunderstrikeByteStore


def thunderstrike_tools(
    client: Thunderstrike, *, namespace: str, writable: bool = False, diagnostics: bool = False
) -> list[BaseTool]:
    """Expose UTF-8 values. Keep authorization and namespace selection in the application."""
    store = ThunderstrikeByteStore(client, namespace=namespace)

    @tool("thunderstrike_get")
    def get(key: str) -> str | None:
        """Read text by exact key. Return null for a missing key."""
        data = client.get(store._key(key))
        return None if data is None else store._decode(data).decode()

    @tool("thunderstrike_exists")
    def exists(key: str) -> bool:
        """Check whether a key exists."""
        return client.exists(store._key(key))

    @tool("thunderstrike_mget")
    def mget(keys: list[str]) -> list[str | None]:
        """Read multiple text values in order, with null for missing keys."""
        return [None if v is None else v.decode() for v in store.mget(keys)]

    tools: list[BaseTool] = [get, exists, mget]

    if writable:
        @tool("thunderstrike_set")
        def put(key: str, value: str) -> str:
            """Create or replace one text value."""
            client.set(store._key(key), store._encode(value.encode()))
            return "OK"

        @tool("thunderstrike_append")
        def append(key: str, value: str) -> str:
            """Append nonempty text to a key."""
            if not value:
                raise ValueError("APPEND requires nonempty text")
            client.append(store._key(key), value.encode())
            return "OK"

        @tool("thunderstrike_delete")
        def delete(key: str) -> bool:
            """Delete one key and report whether it existed."""
            return client.delete(store._key(key))

        @tool("thunderstrike_mset")
        def mset(items: dict[str, str]) -> str:
            """Create or replace a mapping of keys to text values."""
            store.mset([(k, v.encode()) for k, v in items.items()])
            return "OK"

        @tool("thunderstrike_mdelete")
        def mdelete(keys: list[str]) -> list[bool]:
            """Delete the specified keys and report which existed."""
            return client.mdelete([store._key(k) for k in keys])

        tools.extend([put, append, delete, mset, mdelete])

    if diagnostics:
        @tool("thunderstrike_ping")
        def ping() -> str:
            """Check database connectivity."""
            client.ping()
            return "OK"

        @tool("thunderstrike_stats")
        def stats() -> dict[str, int]:
            """Read client-wide connection and request counts."""
            s = client.stats()
            return {"connections": s.connections, "requests": s.requests, "inflight": s.inflight}

        tools.extend([ping, stats])

    return tools
