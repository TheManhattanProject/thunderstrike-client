"""Memoize vectors by text, provider configuration and embedding operation."""

import json

from langchain_core.embeddings import Embeddings
from thunderstrike import Thunderstrike

from .stores import encode, storage_key


class ThunderstrikeEmbeddings(Embeddings):
    def __init__(
        self, client: Thunderstrike, embeddings: Embeddings, *, model_id: str, namespace: str = "default"
    ):
        if not model_id:
            raise ValueError("Provide the embedding model, version and settings as model_id")
        self.client = client
        self.embeddings = embeddings
        self.model_id = model_id
        self.namespace = namespace

    def _key(self, mode: str, text: str) -> bytes:
        return storage_key("vectors", self.namespace, self.model_id, mode, text)

    def embed_query(self, text: str) -> list[float]:
        key = self._key("query", text)
        data = self.client.get(key)
        if data is not None:
            return json.loads(data)
        vector = self.embeddings.embed_query(text)
        self.client.set(key, encode(vector))
        return vector

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        unique = list(dict.fromkeys(texts))
        keys = [self._key("document", text) for text in unique]
        cached = self.client.mget(keys)
        vectors = {t: json.loads(v) for t, v in zip(unique, cached, strict=True) if v is not None}
        missing = [t for t in unique if t not in vectors]
        if missing:
            fresh = dict(zip(missing, self.embeddings.embed_documents(missing), strict=True))
            self.client.mset({self._key("document", t): encode(v) for t, v in fresh.items()})
            vectors.update(fresh)
        return [vectors[t] for t in texts]
