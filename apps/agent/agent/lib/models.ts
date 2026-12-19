/**
 * The gateway models people may pick in the composer. The first one is the default.
 *
 * They come from EVE_MODELS in apps/agent/.env, a JSON list such as
 *   [{ "id": "my-model", "label": "My model", "hint": "Hosted", "contextTokens": 131072, "images": true, "thinks": false, "local": false }]
 * `id`: the model's name at the gateway.
 * `contextTokens`: what the model can read at once. For a self-hosted model it is what its server
 * was started with, for each slot.
 * `images`: it can look at pictures.
 * `thinks`: it reasons before it answers and can sum that up for the chat.
 * `local`: it runs on a machine of your own rather than at a provider; the composer marks it so.
 * Without EVE_MODELS there is one model, named "default" at the gateway.
 */
export interface Model {
  id: string;
  label: string;
  hint: string;
  contextTokens: number;
  images: boolean;
  thinks: boolean;
  local: boolean;
}

const FALLBACK: Model[] = [{ id: "default", label: "Default model", hint: "From the LLM gateway", contextTokens: 131_072, images: false, thinks: false, local: false }];

function fromEnv(raw: string | undefined): Model[] {
  if (!raw?.trim()) return FALLBACK;
  try {
    const list = (JSON.parse(raw) as Partial<Model>[])
      .filter((m) => typeof m?.id === "string" && m.id)
      .map((m) => ({
        id: m.id!,
        label: typeof m.label === "string" && m.label ? m.label : m.id!,
        hint: typeof m.hint === "string" ? m.hint : "",
        contextTokens: typeof m.contextTokens === "number" && m.contextTokens > 0 ? m.contextTokens : FALLBACK[0]!.contextTokens,
        images: m.images === true,
        thinks: m.thinks === true,
        local: m.local === true,
      }));
    if (list.length) return list;
  } catch {}
  console.error("[models] EVE_MODELS in apps/agent/.env isn't a JSON list of models; using the gateway's default model.");
  return FALLBACK;
}

let read: { raw: string | undefined; list: Model[] } | undefined;
/** Read when first asked, as .env is loaded by then; again only if it changed. */
export function models(): Model[] {
  const raw = process.env.EVE_MODELS;
  if (!read || read.raw !== raw) read = { raw, list: fromEnv(raw) };
  return read.list;
}

/** The request header the web app names its choice in. */
export const MODEL_HEADER = "x-eve-chat-model";

export function modelOrDefault(id: unknown): Model {
  const list = models();
  return list.find((m) => m.id === id) ?? list[0]!;
}

/** A server that was started with less room says so when it refuses a request. */
const told = new Map<string, { tokens: number; at: number }>();
export const tellContext = (id: string, tokens: number) => void told.set(id, { tokens, at: Date.now() });
/** Forgotten after a while, because the server can be started again with more. */
export function contextOf({ id, contextTokens }: { id: string; contextTokens: number }): number {
  const less = told.get(id);
  return less && Date.now() - less.at < 600_000 ? Math.min(less.tokens, contextTokens) : contextTokens;
}
