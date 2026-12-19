import { defineChannel, GET, PATCH } from "eve/channels";
import { routeAuth } from "eve/channels/auth";
import type { Space } from "@eve-chat/workbook/account";
import { localUser, spaceOf } from "#lib/auth.ts";
import { chatStore, dashboardUrl, listChats } from "#lib/gateway.ts";
import { CHAT_ID, MESSAGE_ID } from "#lib/history.ts";
import { contextOf, models } from "#lib/models.ts";

/**
 * The web app's chat list. The gateway's store is the only copy; these routes exist so the
 * gateway key stays on the server.
 */
async function signedIn(request: Request, run: (space: Space) => Promise<Response>): Promise<Response> {
  const auth = await routeAuth(request, [localUser]);
  return auth instanceof Response ? auth : run(spaceOf(auth));
}

const PICTURES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** eve's replay tells a sent picture's type and size, so that is how the web app asks for it. */
function pictureIn(messages: { role: string; content: unknown }[], type: string, size: number): Response | undefined {
  if (!PICTURES.has(type)) return;
  const start = `data:${type};base64,`;
  for (const { role, content } of messages) {
    if (role !== "user" || !Array.isArray(content)) continue;
    for (const part of content as { image_url?: { url?: unknown } }[]) {
      const url = part?.image_url?.url;
      if (typeof url !== "string" || !url.startsWith(start) || Buffer.byteLength(url.slice(start.length), "base64") !== size) continue;
      return new Response(Buffer.from(url.slice(start.length), "base64"), {
        headers: { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "private, max-age=31536000, immutable" },
      });
    }
  }
}

/** Who answers in a chat now; the web app's lib/chats.ts has the type. */
function agentIn(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return;
  const { kind, session, after, past } = value as Record<string, unknown>;
  const agent = (x: unknown) => x === "eve" || x === "browser";
  if (!agent(kind) || typeof session !== "string" || !CHAT_ID.test(session) || typeof after !== "string" || !MESSAGE_ID.test(after)) return;
  if (!Array.isArray(past) || past.length > 100) return;
  const before = (past as Record<string, unknown>[]).map((x) => ({ kind: x?.kind, session: x?.session, asked: x?.asked }));
  if (before.some((x) => !agent(x.kind) || typeof x.session !== "string" || !CHAT_ID.test(x.session) || !Number.isInteger(x.asked))) return;
  return { kind, session, after, past: before };
}

/** The store replaces a chat's metadata as a whole, so changes to it wait for each other and keep the rest. */
const changing = new Map<string, Promise<unknown>>();
function changeMetadata(space: Space, id: string, change: (now: Record<string, unknown>) => Record<string, unknown>): Promise<Response> {
  const run = async () => {
    const found = await chatStore(space, id);
    if (!found.ok) return found;
    const { metadata } = (await found.json()) as { metadata: Record<string, unknown> | null };
    return chatStore(space, id, "", { method: "PATCH", body: { metadata: change(metadata ?? {}) } });
  };
  const key = `${space}/${id}`;
  const mine = (changing.get(key) ?? Promise.resolve()).then(run, run);
  changing.set(key, mine);
  void mine.finally(() => changing.get(key) === mine && changing.delete(key));
  return mine;
}

export default defineChannel({
  routes: [
    GET("/eve/v1/chats", (request) =>
      signedIn(request, (space) => listChats(space, new URL(request.url).searchParams.get("q")?.trim())),
    ),
    GET("/eve/v1/chats/models", (request) =>
      signedIn(request, async () => Response.json(models().map((m) => ({ ...m, contextTokens: contextOf(m) })))),
    ),
    GET("/eve/v1/chats/dashboard", (request) =>
      signedIn(request, async () => new Response(null, { status: 302, headers: { location: dashboardUrl() } })),
    ),
    // not just /:id, which eve refuses beside /models
    GET("/eve/v1/chats/:id/info", (request, { params }) => signedIn(request, (space) => chatStore(space, params.id ?? ""))),
    GET("/eve/v1/chats/:id/messages", (request, { params }) =>
      signedIn(request, (space) => {
        const { searchParams } = new URL(request.url);
        const leaf = searchParams.get("leaf");
        // all of it, also what a summary took the place of
        if (searchParams.has("all")) return chatStore(space, params.id ?? "", "/messages?branches=true");
        return chatStore(space, params.id ?? "", `/messages${leaf ? `?leaf=${encodeURIComponent(leaf)}` : ""}`);
      }),
    ),
    GET("/eve/v1/chats/:id/picture", (request, { params }) =>
      signedIn(request, async (space) => {
        const query = new URL(request.url).searchParams;
        // every branch, because eve drops old messages from the newest one when a chat gets long
        const found = await chatStore(space, params.id ?? "", "/messages?branches=true");
        if (!found.ok) return found;
        const { messages } = (await found.json()) as { messages: { role: string; content: unknown }[] };
        return pictureIn(messages, query.get("type") ?? "", Number(query.get("size"))) ?? Response.json({ error: "No such picture" }, { status: 404 });
      }),
    ),
    PATCH("/eve/v1/chats/:id", (request, { params }) =>
      signedIn(request, async (space) => {
        const body = (await request.json().catch(() => null)) as { title?: unknown; settled?: unknown; agent?: unknown } | null;
        if (typeof body?.settled === "boolean") {
          const { settled } = body;
          return changeMetadata(space, params.id ?? "", ({ settled_at: _, ...rest }) => (settled ? { ...rest, settled_at: new Date().toISOString() } : rest));
        }
        if (body?.agent !== undefined) {
          const agent = agentIn(body.agent);
          if (!agent) return Response.json({ error: "Not an agent of this app" }, { status: 400 });
          return changeMetadata(space, params.id ?? "", (now) => ({ ...now, agent }));
        }
        const title = typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";
        if (!title) return Response.json({ error: "title, settled or agent is required" }, { status: 400 });
        return chatStore(space, params.id ?? "", "", { method: "PATCH", body: { title } });
      }),
    ),
  ],
});
