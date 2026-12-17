"""Chat history for applications using LangChain Core 1.x."""

import json
from collections.abc import Sequence

from langchain_core.chat_history import BaseChatMessageHistory
from langchain_core.messages import BaseMessage, message_to_dict, messages_from_dict
from thunderstrike import Thunderstrike

from .stores import encode, storage_key


class ThunderstrikeChatMessageHistory(BaseChatMessageHistory):
    """One newline-delimited message log per session."""

    def __init__(self, client: Thunderstrike, session_id: str, *, namespace: str = "default"):
        if not session_id:
            raise ValueError("A session ID is required")
        self.client = client
        self._key = storage_key("py-chat", namespace, session_id)

    @property
    def messages(self) -> list[BaseMessage]:
        raw = self.client.get(self._key)
        if raw is None:
            return []
        return messages_from_dict([json.loads(line) for line in raw.splitlines()])

    def add_messages(self, messages: Sequence[BaseMessage]) -> None:
        # A single APPEND per batch avoids losing messages to read-modify-write races.
        if messages:
            self.client.append(self._key, b"".join(encode(message_to_dict(m)) + b"\n" for m in messages))

    def clear(self) -> None:
        self.client.delete(self._key)
