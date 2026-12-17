"""Batch stores over an existing, caller-owned Thunderstrike connection."""

import hashlib
import json
from collections.abc import Iterator, Sequence
from typing import Any, TypeVar

from langchain_core.documents import Document
from langchain_core.stores import BaseStore
from thunderstrike import Thunderstrike

V = TypeVar("V")


def encode(data: Any) -> bytes:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def _prefix(kind: str, namespace: str) -> bytes:
    if not isinstance(namespace, str) or not namespace:
        raise ValueError("Expected a nonempty namespace")
    scope = hashlib.sha256(namespace.encode()).hexdigest()
    return f"lc:v1:{kind}:{scope}:".encode()


def storage_key(kind: str, namespace: str, *parts: str) -> bytes:
    # Hash long prompts and keep tuple boundaries unambiguous.
    if not all(isinstance(s, str) for s in parts):
        raise TypeError("Expected string keys")
    return _prefix(kind, namespace) + hashlib.sha256(encode(parts)).hexdigest().encode()


class _Store(BaseStore[str, V]):
    kind: str

    def __init__(self, client: Thunderstrike, *, namespace: str = "default"):
        self.client = client
        self._prefix = _prefix(self.kind, namespace)

    def _key(self, key: str) -> bytes:
        # Keep original store IDs available for a future prefix scan.
        if not isinstance(key, str):
            raise TypeError("Expected a string store ID")
        return self._prefix + key.encode()

    def _encode(self, value: V) -> bytes:
        raise NotImplementedError

    def _decode(self, raw: bytes) -> V:
        raise NotImplementedError

    def mget(self, keys: Sequence[str]) -> list[V | None]:
        values = self.client.mget([self._key(k) for k in keys])
        return [None if v is None else self._decode(v) for v in values]

    def mset(self, key_value_pairs: Sequence[tuple[str, V]]) -> None:
        # Resolve duplicates before pipelining, so the last value always wins.
        self.client.mset({self._key(k): self._encode(v) for k, v in key_value_pairs})

    def mdelete(self, keys: Sequence[str]) -> None:
        self.client.mdelete([self._key(k) for k in keys])

    def yield_keys(self, *, prefix: str | None = None) -> Iterator[str]:
        raise NotImplementedError("Thunderstrike cannot enumerate keys. Supply known IDs to mget.")


class ThunderstrikeByteStore(_Store[bytes]):
    """Store opaque bytes, including empty values."""

    kind = "bytes"

    def _encode(self, value: bytes) -> bytes:
        if not isinstance(value, bytes):
            raise TypeError("Expected bytes")
        # SET rejects zero bytes. Escape the marker too, leaving UTF-8 appendable.
        return b"\xff" + value if not value or value.startswith(b"\xff") else value

    def _decode(self, raw: bytes) -> bytes:
        return raw.removeprefix(b"\xff")


class ThunderstrikeJSONStore(_Store[Any]):
    """Store application state, preferences and tool results by ID."""

    kind = "json"

    def _encode(self, value: Any) -> bytes:
        if value is None:
            raise ValueError("Top-level None is reserved for missing values")
        return encode(value)

    def _decode(self, raw: bytes) -> Any:
        return json.loads(raw)


class ThunderstrikeDocumentStore(_Store[Document]):
    """Preserve document IDs, text and JSON metadata."""

    kind = "docs"

    def _encode(self, value: Document) -> bytes:
        return encode({"id": value.id, "page_content": value.page_content, "metadata": value.metadata})

    def _decode(self, raw: bytes) -> Document:
        return Document(**json.loads(raw))
