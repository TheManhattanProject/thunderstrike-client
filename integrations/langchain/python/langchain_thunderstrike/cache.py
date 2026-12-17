"""Cache text and chat model generations without loading arbitrary classes."""

import json
from collections.abc import Sequence
from typing import Any

from langchain_core.caches import BaseCache
from langchain_core.messages import message_to_dict, messages_from_dict
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, Generation
from thunderstrike import Thunderstrike

from .stores import encode, storage_key


def _restore(item: dict[str, Any]) -> Generation:
    if "message" in item:
        item["message"] = messages_from_dict([item["message"]])[0]
        cls = ChatGenerationChunk if item["type"] == "ChatGenerationChunk" else ChatGeneration
        return cls(**item)
    return Generation(**item)


class ThunderstrikeCache(BaseCache):
    """Exact matches only. Include all model settings in the LangChain LLM string."""

    def __init__(self, client: Thunderstrike, *, namespace: str = "default"):
        self.client = client
        self.namespace = namespace

    def _key(self, prompt: str, llm_string: str) -> bytes:
        return storage_key("py-cache", self.namespace, prompt, llm_string)

    def lookup(self, prompt: str, llm_string: str) -> list[Generation] | None:
        raw = self.client.get(self._key(prompt, llm_string))
        return None if raw is None else [_restore(item) for item in json.loads(raw)]

    def update(self, prompt: str, llm_string: str, return_val: Sequence[Generation]) -> None:
        items = []
        for generation in return_val:
            item = generation.model_dump(mode="json", exclude={"message"})
            if isinstance(generation, ChatGeneration):
                item["message"] = message_to_dict(generation.message)
            items.append(item)
        self.client.set(self._key(prompt, llm_string), encode(items))

    def delete(self, prompt: str, llm_string: str) -> bool:
        """Invalidate one known request without affecting other cache entries."""
        return self.client.delete(self._key(prompt, llm_string))

    def clear(self, **kwargs: Any) -> None:
        raise NotImplementedError("Whole-cache clearing is unavailable. Use delete(prompt, llm_string).")
