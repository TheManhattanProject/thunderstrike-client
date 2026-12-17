import { BaseCache, deserializeStoredGeneration, serializeGeneration } from "@langchain/core/caches";
import { BaseListChatMessageHistory } from "@langchain/core/chat_history";
import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import { type BaseMessage, mapChatMessagesToStoredMessages, mapStoredMessagesToChatMessages } from "@langchain/core/messages";
import type { Generation } from "@langchain/core/outputs";
import type { ThunderstrikeClient } from "@shortsqueeze/thunderstrike";

import { encode, storageKey } from "./stores.js";
export { ThunderstrikeByteStore, ThunderstrikeDocumentStore, ThunderstrikeJSONStore } from "./stores.js";
export { thunderstrikeTools } from "./tools.js";

type Stored = ReturnType<typeof serializeGeneration> & Pick<Generation, "generationInfo">;

export class ThunderstrikeCache extends BaseCache {
  constructor(private client: ThunderstrikeClient, private namespace = "default") {
    super();
    this.makeDefaultKeyEncoder((prompt, llmKey) => JSON.stringify([prompt, llmKey]));
  }

  private key(prompt: string, llmKey: string) {
    return storageKey("js-cache", this.namespace, this.keyEncoder(prompt, llmKey));
  }

  async lookup(prompt: string, llmKey: string): Promise<Generation[] | null> {
    const raw = await this.client.get(this.key(prompt, llmKey));
    if (raw === null) return null;
    const data: Stored[] = JSON.parse(raw.toString());
    return data.map(item => {
      const generation: Generation = deserializeStoredGeneration(item);
      if (item.generationInfo !== undefined) generation.generationInfo = item.generationInfo;
      return generation;
    });
  }

  async update(prompt: string, llmKey: string, values: Generation[]): Promise<void> {
    const data = values.map(v => ({ ...serializeGeneration(v), generationInfo: v.generationInfo }));
    await this.client.set(this.key(prompt, llmKey), encode(data));
  }

  delete(prompt: string, llmKey: string): Promise<boolean> {
    return this.client.delete(this.key(prompt, llmKey));
  }

  async clear(): Promise<void> {
    throw new Error("Whole-cache clearing is unavailable. Use delete(prompt, llmKey).");
  }
}

export class ThunderstrikeChatMessageHistory extends BaseListChatMessageHistory {
  lc_namespace = ["thunderstrike", "history"];
  private key: Buffer;

  constructor(private client: ThunderstrikeClient, sessionId: string, namespace = "default") {
    super();
    if (!sessionId) throw new TypeError("A session ID is required");
    this.key = storageKey("js-chat", namespace, sessionId);
  }

  async getMessages(): Promise<BaseMessage[]> {
    const raw = await this.client.get(this.key);
    if (raw === null) return [];
    const messages = raw.toString().trimEnd().split("\n").map(line => JSON.parse(line));
    return mapStoredMessagesToChatMessages(messages);
  }

  addMessage(message: BaseMessage): Promise<void> {
    return this.addMessages([message]);
  }

  async addMessages(messages: BaseMessage[]): Promise<void> {
    if (!messages.length) return;
    const lines = mapChatMessagesToStoredMessages(messages).map(m => JSON.stringify(m) + "\n");
    await this.client.append(this.key, Buffer.from(lines.join("")));
  }

  async clear(): Promise<void> {
    await this.client.delete(this.key);
  }
}

export class ThunderstrikeEmbeddings implements EmbeddingsInterface {
  constructor(
    private client: ThunderstrikeClient, private embeddings: EmbeddingsInterface,
    private modelId: string, private namespace = "default",
  ) {
    if (!modelId) throw new TypeError("Provide an embedding model ID with version and settings");
  }

  private key(mode: string, text: string) {
    return storageKey("vectors", this.namespace, this.modelId, mode, text);
  }

  async embedQuery(text: string): Promise<number[]> {
    const key = this.key("query", text);
    const raw = await this.client.get(key);
    if (raw !== null) return JSON.parse(raw.toString());
    const vector = await this.embeddings.embedQuery(text);
    await this.client.set(key, encode(vector));
    return vector;
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const unique = [...new Set(texts)];
    const raw = await this.client.getMany(unique.map(t => this.key("document", t)));
    const vectors = new Map<string, number[]>();
    const missing: string[] = [];
    unique.forEach((t, i) => {
      const cached = raw[i];
      if (cached === null) missing.push(t);
      else vectors.set(t, JSON.parse(cached.toString()));
    });
    if (missing.length) {
      const fresh = await this.embeddings.embedDocuments(missing);
      if (fresh.length !== missing.length) throw new Error("Unexpected embedding count");
      await this.client.setMany(missing.map(t => this.key("document", t)), fresh.map(encode));
      missing.forEach((t, i) => vectors.set(t, fresh[i]));
    }
    return texts.map(t => vectors.get(t)!);
  }
}
