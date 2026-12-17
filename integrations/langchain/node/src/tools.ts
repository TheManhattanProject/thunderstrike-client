import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import type { ThunderstrikeClient } from "@shortsqueeze/thunderstrike";
import { z } from "zod";
import { ThunderstrikeByteStore } from "./stores.js";

export interface ToolOptions {
  namespace: string;
  writable?: boolean;
  diagnostics?: boolean;
}

/** Expose UTF-8 values inside one application-selected byte store. */
export function thunderstrikeTools(
  client: ThunderstrikeClient, { namespace, writable = false, diagnostics = false }: ToolOptions,
): StructuredToolInterface[] {
  if (!namespace) throw new TypeError("Select a namespace for agent tools");
  const store = new ThunderstrikeByteStore(client, namespace);
  const one = z.object({ key: z.string() });
  const many = z.object({ keys: z.array(z.string()) });
  const decode = (v?: Uint8Array) => v === undefined ? null : new TextDecoder("utf-8", {
    fatal: true, ignoreBOM: true,
  }).decode(v);

  const tools: StructuredToolInterface[] = [
    tool(async ({ key }) => decode((await store.mget([key]))[0]), {
      name: "thunderstrike_get", description: "Read text by exact key, or null if missing.", schema: one,
    }),
    tool(({ key }) => store.exists(key), {
      name: "thunderstrike_exists", description: "Check whether a key exists.", schema: one,
    }),
    tool(async ({ keys }) => (await store.mget(keys)).map(decode), {
      name: "thunderstrike_mget", description: "Read text values in order, with null for missing keys.", schema: many,
    }),
  ];

  if (writable) {
    tools.push(
      tool(async ({ key, value }) => {
        await store.mset([[key, Buffer.from(value)]]);
        return "OK";
      }, {
        name: "thunderstrike_set", description: "Create or replace a text value.",
        schema: one.extend({ value: z.string() }),
      }),
      tool(async ({ key, value }) => {
        await store.appendText(key, value);
        return "OK";
      }, {
        name: "thunderstrike_append", description: "Append nonempty text to a key.",
        schema: one.extend({ value: z.string().min(1) }),
      }),
      tool(({ key }) => store.delete(key), {
        name: "thunderstrike_delete", description: "Delete one key and report whether it existed.", schema: one,
      }),
      tool(async ({ items }) => {
        await store.mset(Object.entries(items).map(([k, v]) => [k, Buffer.from(v)]));
        return "OK";
      }, {
        name: "thunderstrike_mset", description: "Create or replace a mapping of keys to text values.",
        schema: z.object({ items: z.record(z.string(), z.string()) }),
      }),
      tool(async ({ keys }) => keys.length ? store.deleteMany(keys) : [], {
        name: "thunderstrike_mdelete", description: "Delete specified keys and report which existed.", schema: many,
      }),
    );
  }
  if (diagnostics) {
    tools.push(
      tool(async () => { await client.ping(); return "OK"; }, {
        name: "thunderstrike_ping", description: "Check database connectivity.", schema: z.object({}),
      }),
      tool(async () => {
        const { connections, requests, inflight } = client.stats();
        return { connections, requests, inflight };
      }, {
        name: "thunderstrike_stats", description: "Read client-wide connection and request counts.", schema: z.object({}),
      }),
    );
  }
  return tools;
}
