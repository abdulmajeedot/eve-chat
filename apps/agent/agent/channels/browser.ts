import { defineChannel, POST } from "eve/channels";
import { routeAuth } from "eve/channels/auth";
import { localUser, spaceOf } from "#lib/auth.ts";
import { forward, summaryThread } from "#lib/gateway.ts";
import { CHAT_ID } from "#lib/history.ts";
import { models } from "#lib/models.ts";

/**
 * Model calls of the browser agent, whose loop runs in the web page (apps/web/src/browser). Only
 * this app's chats, its own or one that Eve began, and the models in the picker.
 */
const call = (path: "responses" | "chat/completions") =>
  POST(`/eve/v1/browser/${path}`, async (request) => {
    const auth = await routeAuth(request, [localUser]);
    if (auth instanceof Response) return auth;
    const chatId = request.headers.get("x-eve-chat-id") ?? "";
    if (!CHAT_ID.test(chatId)) return Response.json({ error: { message: "Not a chat of this app" } }, { status: 400 });
    const text = await request.text();
    let model: unknown;
    try {
      model = (JSON.parse(text) as { model?: unknown }).model;
    } catch {}
    const known = models().find((m) => m.id === model);
    if (!known) return Response.json({ error: { message: "Unknown model" } }, { status: 400 });
    return forward(path, spaceOf(auth), request.headers.has("x-eve-summary") ? summaryThread(chatId) : chatId, known.id, text, request.signal);
  });

export default defineChannel({ routes: [call("responses"), call("chat/completions")] });
