import { type AgentKind, kindOf } from "~/lib/agent";
import type { Shown } from "~/lib/pictures";

/** The chat list: the LLM gateway's conversation store, read through the agent's /eve/v1/chats. */

export interface Chat {
  /** the gateway's thread id */
  id: string;
  /** the session the chat began with, which the agents send as X-Thread-Id */
  external_id: string | null;
  title: string | null;
  /** the model that answered last */
  model: string | null;
  message_count: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  created_at: string;
  updated_at: string;
  /** `settled_at` is when the chat was settled; a chat without it is active */
  metadata: { settled_at?: string; agent?: Joined } | null;
}

/**
 * A chat is one conversation in the gateway's store, and the agents take turns in it. Each keeps
 * only its own part, a session. This says who has the newest part, if it isn't the first one.
 */
export interface Joined {
  kind: AgentKind;
  session: string;
  /** the last stored message before this part */
  after: string;
  /** the parts before it; `asked` counts your messages up to the end of each */
  past: Past[];
}
export interface Past {
  kind: AgentKind;
  session: string;
  asked: number;
}
export const agentOf = (chat: Chat): AgentKind => chat.metadata?.agent?.kind ?? kindOf(chat.external_id);

export interface Model {
  id: string;
  label: string;
  hint: string;
  /** it can read pictures */
  images: boolean;
  /** it thinks before it answers, and can sum that up */
  thinks: boolean;
  /** it runs on a machine of your own rather than at a provider */
  local: boolean;
  contextTokens: number;
}

export interface StoredMessage {
  id: string;
  role: string;
  content: unknown;
  tool_calls: { id: string; function: { name: string; arguments: string } }[] | null;
  tool_call_id: string | null;
  reasoning_content: string | null;
  created_at: string;
  parent_id: string | null;
}

export class RequestFailed extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/eve/v1/chats${path}`, {
    method: init?.method,
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = (await res.json().catch(() => null)) as { error?: unknown; detail?: unknown } | null;
  if (!res.ok) {
    const reason = data?.error ?? data?.detail;
    throw new RequestFailed(typeof reason === "string" ? reason : `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

const at = (id: string) => `/${encodeURIComponent(id)}`;

export const listChats = (q: string) =>
  call<{ threads: Chat[] }>(q ? `?q=${encodeURIComponent(q)}` : "").then((r) =>
    r.threads.map((t) => {
      if (t.title?.startsWith(CONTEXT)) void retitle(t.id);
      // a long title can end inside the line about the tab
      const title = t.title && withoutFiles(t.title).replace(/\n\s*\[[^\]]*$/, "");
      return { ...t, title: t.title && (title || (t.title.startsWith(CONTEXT) ? "New chat" : "Picture")) };
    }),
  );

/** How eve stores what goes with a message for one turn: as a message of its own, before yours. */
const CONTEXT = "Client context:";
/** The gateway names a chat after its first message, which is that one when a workbook was open. */
const retitled = new Set<string>();
async function retitle(id: string) {
  if (retitled.has(id)) return;
  retitled.add(id);
  try {
    const first = (await chatMessages(id)).find((m) => m.role === "user" && textOf(m.content));
    if (first) await renameChat(id, textOf(first.content).split("\n")[0]!.slice(0, 120));
  } catch {
    retitled.delete(id);
  }
}
export const listModels = () => call<Model[]>("/models");
/** Every message there ever was, also those that a summary took the place of. */
export const allMessages = (id: string) => call<{ messages: StoredMessage[] }>(`${at(id)}/messages?all`).then((r) => r.messages);
/** The conversation as it is now, or up to one message. */
export const chatMessages = (id: string, leaf?: string) =>
  call<{ messages: StoredMessage[] }>(`${at(id)}/messages${leaf ? `?leaf=${leaf}` : ""}`).then((r) => r.messages);
export const renameChat = (id: string, title: string) => call(at(id), { method: "PATCH", body: { title } });
export const settleChat = (id: string, settled: boolean) => call(at(id), { method: "PATCH", body: { settled } });
export const chatAgent = (id: string) => call<Chat>(`${at(id)}/info`).then((chat) => chat.metadata?.agent);
export const joinChat = (id: string, agent: Joined) => call(at(id), { method: "PATCH", body: { agent } });
export const settledAt = (chat: Chat) => chat.metadata?.settled_at;

/** eve tells the model where it put an attached file, and the browser agent which tab you were on; that line isn't part of what you wrote. */
const withoutFiles = (text: string) => (text.startsWith(CONTEXT) ? "" : text).replace(/\s*(?:Attached file:? \/workspace\/\.eve\/attachments\/|\[Working tab: ).*$/s, "");

/** The file was in the sandbox of another session. */
export const withoutAttached = (text: string) => text.replace(/\s*Attached file:? \/workspace\/\.eve\/attachments\/.*$/s, "");

/** A call's arguments; a reply that was stopped can end halfway through them. */
export function inputOf(json: string): Record<string, unknown> {
  try {
    const input: unknown = JSON.parse(json || "{}");
    return input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Stored content is a string or a list of parts. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return withoutFiles(content);
  if (!Array.isArray(content)) return "";
  return withoutFiles(content.map((p) => (p && typeof p === "object" && "text" in p ? String(p.text) : "")).join(""));
}

/** The pictures in a stored message; eve's line about each one names it. */
export function picturesOf(content: unknown): Shown[] {
  if (!Array.isArray(content)) return [];
  const names = [...content.map((p) => p?.text ?? "").join("\n").matchAll(/Attached file:? \/workspace\/\.eve\/attachments\/[^/\n]+\/(\S+)/g)].map((m) => m[1]);
  return content
    .map((p) => p?.image_url?.url)
    .filter((url) => typeof url === "string" && url.startsWith("data:image/"))
    .map((src, i) => ({ src, name: names[i] ?? "Picture" }));
}

/** The id that reopens a chat: its eve session, or the gateway's id for a read-only copy. */
export const chatKey = (chat: Chat) => chat.external_id ?? chat.id;
