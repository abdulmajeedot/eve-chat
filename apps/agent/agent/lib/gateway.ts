import { LOCAL, type Space } from "@eve-chat/workbook/account";
import { isSummaryRequest } from "@eve-chat/workbook/compact";
import { createOpenAI } from "@ai-sdk/openai";
import { type LanguageModelMiddleware, wrapLanguageModel } from "ai";
import { continued, type History } from "#lib/history.ts";
import { tellContext } from "#lib/models.ts";

/** The gateway app this agent's key is bound to; every call and stored chat belongs to it. */
const APP = "eve-chat";

function config() {
  const url = process.env.LLM_GATEWAY_URL;
  const key = process.env.LLM_GATEWAY_KEY;
  if (!url || !key) throw new Error("Set LLM_GATEWAY_URL and LLM_GATEWAY_KEY in apps/agent/.env");
  return { url: url.replace(/\/+$/, ""), key };
}

/** Requests for a summary are kept apart, so they don't become the chat's newest messages. */
const SUMMARIES = "summary-";
export const summaryThread = (chatId: string) => SUMMARIES + chatId;

/** The gateway keeps each person's chats apart by this name. What was made without accounts has none. */
const userHeader = (space: Space): Record<string, string> => (space === LOCAL ? {} : { "X-GW-User": space });

/**
 * A chat model behind the gateway. X-Thread-Id makes one chat one stored conversation, so the
 * sidebar can list it from the gateway's store and reopen it here by the same id. `before` is what
 * was said in the chat before this eve session.
 *
 * A model that thinks only sends its reasoning over the Responses API; chat completions just counts it.
 * Models that don't think stay on chat completions.
 */
export function gatewayModel({ id: modelId, thinks }: { id: string; thinks: boolean }, space: Space, chatId: string, before?: History) {
  const { url, key } = config();
  const gateway = createOpenAI({
    name: "llm-gateway",
    baseURL: url,
    apiKey: key,
    headers: { "X-GW-App": APP, "X-GW-Tags": "source=eve-agent", "X-Thread-Id": chatId, ...userHeader(space) },
    fetch: async (input, init) => {
      return checked(modelId, await fetch(input, init));
    },
  });
  const middleware = [summaries(chatId, thinks), ...(before ? [continued(before)] : []), ...(thinks ? [spacedThoughts] : [])];
  const model = thinks ? gateway.responses(modelId) : gateway.chat(modelId);
  return wrapLanguageModel({ model, middleware });
}

/**
 * A summary goes to a stored conversation of its own. eve turns thinking off for it, which some models
 * refuse (they can only think less); models that don't think aren't asked about it.
 */
const summaries = (chatId: string, thinks: boolean): LanguageModelMiddleware => ({
  transformParams: async ({ params }) => {
    const system = params.prompt[0];
    const summary = system?.role === "system" && isSummaryRequest(system.content);
    return {
      ...params,
      ...(params.reasoning === "none" && { reasoning: thinks ? "minimal" : undefined }),
      ...(summary && { headers: { ...params.headers, "X-Thread-Id": summaryThread(chatId) } }),
    };
  },
});

/** eve joins all thoughts of one step into one text, so each one after the first starts a new paragraph. */
const spacedThoughts: LanguageModelMiddleware = {
  wrapStream: async ({ doStream }) => {
    const { stream, ...rest } = await doStream();
    let seen = false;
    const started = new Set<string>();
    const space = new TransformStream({
      transform(part, out) {
        if (part.type !== "reasoning-delta" || !part.delta) return out.enqueue(part);
        const first = !started.has(part.id);
        started.add(part.id);
        out.enqueue(first && seen ? { ...part, delta: `\n\n${part.delta}` } : part);
        seen = true;
      },
    } satisfies Transformer<StreamPart, StreamPart>);
    return { stream: stream.pipeThrough(space), ...rest };
  },
};
type StreamResult = Awaited<ReturnType<NonNullable<LanguageModelMiddleware["wrapStream"]>>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer T> ? T : never;

/**
 * eve takes any "authentication_error" for Vercel's AI Gateway and says to run `eve link`. Here it
 * is either this agent's gateway key or the key the gateway holds for a hosted provider. Passed on
 * as 503, because eve ends the whole session on a 4xx; this way the person can switch models.
 */
function refusedKey(modelId: string, body: string): Response {
  console.error(`[llm-gateway] 401 for ${modelId}: ${body.slice(0, 500)}`);
  const message =
    `The key for ${modelId} was refused. Check the provider's key in the LLM gateway's .env, ` +
    "then LLM_GATEWAY_KEY in apps/agent/.env.";
  return Response.json({ error: { message, type: "key_refused", code: "key_refused" } }, { status: 503 });
}

/** The ways servers say that a request doesn't fit; some self-hosted servers also say how much would. */
const TOO_LONG = /context[ _](?:size|length|window)|maximum context|prompt (?:is )?too long|too many (?:input )?tokens/i;

/** Both agents know these words, and sum the chat up when they read them. */
async function checked(modelId: string, res: Response): Promise<Response> {
  if (res.status === 401) return refusedKey(modelId, await res.text());
  if (res.status !== 400 && res.status !== 413 && res.status !== 500) return res;
  const body = await res.text();
  if (!TOO_LONG.test(body)) return new Response(body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
  const room = Number(/n_ctx\\?"?\s*:\s*(\d+)/.exec(body)?.[1]);
  if (room >= 1024) tellContext(modelId, room);
  return Response.json({ error: { message: `This exceeds the context window of ${modelId}.`, type: "invalid_request_error", code: "context_length_exceeded" } }, { status: 400 });
}

/**
 * A model call the browser agent makes itself (its loop runs in the web page). It goes out with this
 * server's key and under the chat's id, so it is stored and listed like eve's own.
 */
export async function forward(path: "responses" | "chat/completions", space: Space, chatId: string, modelId: string, body: string, signal: AbortSignal): Promise<Response> {
  const { url, key } = config();
  try {
    const res = await fetch(`${url}/${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "X-GW-App": APP,
        "X-GW-Tags": "source=browser-agent",
        "X-Thread-Id": chatId,
        ...userHeader(space),
      },
      body,
      signal,
    });
    const answer = await checked(modelId, res);
    return new Response(answer.body, {
      status: answer.status,
      headers: { "content-type": answer.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ error: { message: `The LLM gateway at ${url} isn't answering.` } }, { status: 502 });
  }
}

/** The gateway's own web page: usage, requests and stored chats. */
export const dashboardUrl = () => new URL("/ui", config().url).href;

interface StoreCall {
  method?: string;
  body?: unknown;
}

/** Calls the gateway's conversation store (/v1/store/*) and passes its answer on. */
async function store(space: Space, path: string, init: StoreCall = {}): Promise<Response> {
  const { url, key } = config();
  try {
    const res = await fetch(`${url}/store${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...userHeader(space) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(15_000),
    });
    return new Response(res.body, {
      status: res.status,
      headers: { "content-type": res.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ error: `The LLM gateway at ${url} isn't answering.` }, { status: 502 });
  }
}

const isTheirs = (space: Space, { end_user }: { end_user: string | null }) => (space === LOCAL ? end_user === null : end_user === space);

/** A chat never changes hands, so it is looked up once. */
const theirs = new Set<string>();

/**
 * One chat of theirs: `rest` is what follows its id. The gateway finds a chat by its own id no matter
 * who asks, so whose it is has to be checked here.
 */
export async function chatStore(space: Space, id: string, rest = "", init?: StoreCall): Promise<Response> {
  const path = `/threads/${encodeURIComponent(id)}`;
  const key = `${space}/${id}`;
  if (!theirs.has(key)) {
    const found = await store(space, path);
    if (!found.ok) return found;
    if (!isTheirs(space, (await found.json()) as { end_user: string | null })) return Response.json({ error: "thread not found" }, { status: 404 });
    if (theirs.size > 5000) theirs.clear();
    theirs.add(key);
  }
  return store(space, path + rest, init);
}

/** Their newest chats. The gateway can't list those without a name, so the others are left out here. */
export async function listChats(space: Space, q: string | undefined): Promise<Response> {
  const threads: unknown[] = [];
  const most = 200;
  for (let page = 0; page < 5 && threads.length < most; page++) {
    const query = new URLSearchParams({ limit: String(most), offset: String(page * most), ...(q && { q }), ...(space !== LOCAL && { user: space }) });
    const found = await store(space, `/threads?${query}`);
    if (!found.ok) return found;
    const got = ((await found.json()) as { threads: { end_user: string | null; external_id: string | null }[] }).threads;
    threads.push(...got.filter((thread) => isTheirs(space, thread) && !thread.external_id?.startsWith(SUMMARIES)));
    if (got.length < most) break;
  }
  return Response.json({ threads: threads.slice(0, most) }, { headers: { "cache-control": "no-store" } });
}
