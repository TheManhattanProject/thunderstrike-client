import { createHash } from "node:crypto";
import { Document } from "@langchain/core/documents";
import { BaseStore } from "@langchain/core/stores";
import type { ThunderstrikeClient } from "@shortsqueeze/thunderstrike";

export function encode(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value, (_, v) => {
    if (typeof v === "number" && !Number.isFinite(v)) throw new TypeError("Expected a finite number");
    return v;
  }));
}

function prefix(kind: string, namespace: string): string {
  if (typeof namespace !== "string" || !namespace) throw new TypeError("Expected a nonempty namespace");
  const scope = createHash("sha256").update(namespace).digest("hex");
  return `lc:v1:${kind}:${scope}:`;
}

export function storageKey(kind: string, namespace: string, ...parts: string[]): Buffer {
  if (parts.some(s => typeof s !== "string")) throw new TypeError("Expected string keys");
  return Buffer.from(prefix(kind, namespace) + createHash("sha256").update(encode(parts)).digest("hex"));
}

abstract class Store<V> extends BaseStore<string, V> {
  lc_namespace = ["thunderstrike", "stores"];
  private readonly prefix: string;
  protected abstract serialize(value: V): Buffer;
  protected abstract deserialize(value: Buffer): V;

  protected constructor(protected client: ThunderstrikeClient, kind: string, namespace = "default") {
    super();
    this.prefix = prefix(kind, namespace);
  }

  protected key(id: string) {
    if (typeof id !== "string") throw new TypeError("Expected a string store ID");
    return Buffer.from(this.prefix + id);
  }

  async mget(keys: string[]): Promise<(V | undefined)[]> {
    if (!keys.length) return [];
    const values = await this.client.getMany(keys.map(k => this.key(k)));
    return values.map(v => v === null ? undefined : this.deserialize(v));
  }

  async mset(pairs: [string, V][]): Promise<void> {
    if (!pairs.length) return;
    const entries = new Map(pairs);
    await this.client.setMany(
      Array.from(entries.keys(), k => this.key(k)),
      Array.from(entries.values(), v => this.serialize(v)),
    );
  }

  async mdelete(keys: string[]): Promise<void> {
    if (keys.length) await this.client.deleteMany(keys.map(k => this.key(k)));
  }

  async *yieldKeys(_prefix?: string): AsyncGenerator<string> {
    throw new Error("Thunderstrike cannot enumerate keys. Supply known IDs to mget.");
  }
}

export class ThunderstrikeByteStore extends Store<Uint8Array> {
  constructor(client: ThunderstrikeClient, namespace?: string) { super(client, "bytes", namespace); }
  exists(id: string) { return this.client.exists(this.key(id)); }
  appendText(id: string, text: string) { return this.client.append(this.key(id), Buffer.from(text)); }
  delete(id: string) { return this.client.delete(this.key(id)); }
  deleteMany(ids: string[]) { return this.client.deleteMany(ids.map(id => this.key(id))); }
  protected serialize(value: Uint8Array) {
    // SET rejects zero bytes. Escape the marker too, leaving UTF-8 appendable.
    return !value.length || value[0] === 255
      ? Buffer.concat([Buffer.from([255]), value])
      : Buffer.from(value);
  }
  protected deserialize(value: Buffer) { return value[0] === 255 ? value.subarray(1) : value; }
}

export class ThunderstrikeJSONStore<T = unknown> extends Store<T> {
  constructor(client: ThunderstrikeClient, namespace?: string) { super(client, "json", namespace); }
  protected serialize(value: T) {
    if (value == null) throw new TypeError("Expected a non-null JSON value");
    return encode(value);
  }
  protected deserialize(value: Buffer): T { return JSON.parse(value.toString()); }
}

export class ThunderstrikeDocumentStore extends Store<Document> {
  constructor(client: ThunderstrikeClient, namespace?: string) { super(client, "docs", namespace); }
  protected serialize(doc: Document) {
    return encode({ id: doc.id ?? null, page_content: doc.pageContent, metadata: doc.metadata });
  }
  protected deserialize(value: Buffer): Document {
    const doc = JSON.parse(value.toString());
    return new Document({ id: doc.id ?? undefined, pageContent: doc.page_content, metadata: doc.metadata });
  }
}
