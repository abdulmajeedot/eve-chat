import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { HOSTS as OUR_HOSTS, ORIGINS as OUR_ORIGINS } from "@eve-chat/workbook/hosts";
import { Refused, whoIs } from "@eve-chat/workbook/server";
import { PARSER } from "../shared/model.ts";
import { DRAWINGS_PATH, mention, TOOLS, type ToolName } from "../shared/tools.ts";
import { marked, run, summary } from "./run.ts";
import { type Client, isFile, MOST_BYTES, shelfOf } from "./store.ts";

/** As nginx passes it on: the drawings share port 80 with Eve Chat. Straight to this port is refused. */
const HOSTS = new Set(OUR_HOSTS);
/** The page itself and Eve Chat. Other websites you visit must not get at your drawings. */
const ORIGINS = new Set(OUR_ORIGINS);

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MOST_BYTES) throw new Refused(413, "A drawing can be up to 60 MB.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
  const { origin } = req.headers;
  // a wrong Host is a website whose name points at this machine
  if (!HOSTS.has(req.headers.host ?? "") || (origin ? !ORIGINS.has(origin) : req.headers["sec-fetch-site"] === "cross-site")) throw new Refused(403, "Not allowed");
  const { method = "GET" } = req;
  res.setHeader("cache-control", "no-store");
  if (origin) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("vary", "origin");
  }
  if (method === "OPTIONS") {
    res.setHeader("access-control-allow-methods", "GET, POST, PATCH, DELETE");
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-max-age", "600");
    return res.writeHead(204).end();
  }
  const { space, until } = whoIs(req);
  const shelf = shelfOf(space);
  const json = (value: unknown) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(value));
  };
  const read = async <T>() => JSON.parse((await bodyOf(req)).toString() || "{}") as T;
  const [, , area, id = "", what, file = ""] = url.pathname.split("/");

  switch (`${method} ${area}${id && "/id"}${what ? `/${what}` : ""}${file && "/id"}`) {
    case "POST tools": {
      const { tool, args } = await read<{ tool: string; args?: Record<string, unknown> }>();
      if (!Object.hasOwn(TOOLS, tool)) throw new Refused(404, `There is no tool "${tool}".`);
      return json(await run(shelf, tool as ToolName, args ?? {}));
    }
    case "GET comparisons":
      return json(shelf.list());
    case "POST comparisons":
      return json(shelf.create(String((await read<{ name?: string }>()).name ?? "Comparison")).meta);
    case "GET comparisons/id":
      return json(shelf.comparison(id).meta);
    case "PATCH comparisons/id": {
      const { name, base, labels } = await read<{ name?: string; base?: string; labels?: { drawing: string; label: string }[] }>();
      const it = shelf.comparison(id);
      if (typeof name === "string" && name.trim()) shelf.rename(id, name);
      if (typeof base === "string" || Array.isArray(labels)) it.edit({ ...(typeof base === "string" && { base }), ...(Array.isArray(labels) && { labels }) });
      return json(it.meta);
    }
    case "DELETE comparisons/id":
      shelf.remove(id);
      return json({});
    case "POST comparisons/id/drawings": {
      const it = shelf.comparison(id);
      await it.add(url.searchParams.get("name") ?? "drawing.dwg", await bodyOf(req));
      return json(it.meta);
    }
    case "GET comparisons/id/drawings/id": {
      if (!isFile(file)) throw new Refused(404, "There is no such drawing.");
      const it = shelf.comparison(id);
      it.drawing(file);
      // a drawing never changes once it is in; the page asks with the parser's number, so what a newer
      // parser reads is asked for anew
      if (url.searchParams.get("v") === String(PARSER)) res.setHeader("cache-control", "private, max-age=31536000, immutable");
      return json(await it.shapes(file));
    }
    case "DELETE comparisons/id/drawings/id": {
      if (!isFile(file)) throw new Refused(404, "There is no such drawing.");
      const it = shelf.comparison(id);
      it.remove(file);
      return json(it.meta);
    }
    case "GET comparisons/id/changes":
      return json(await shelf.comparison(id).changes());
    case "GET comparisons/id/summary": {
      const it = shelf.comparison(id);
      const changes = await it.changes().catch(() => undefined);
      return json({ id, name: it.meta.name, summary: summary(it, changes), cells: it.chosen, marks: changes ? marked(it, changes) : [] });
    }
    case "POST comparisons/id/marks": {
      const { what, row } = await read<{ what?: unknown; row?: unknown }>();
      const it = shelf.comparison(id);
      if (what === null) it.point(undefined);
      else if (typeof what === "string" && typeof row === "string" && what.length <= 200 && row.length <= 200) it.point({ what, label: mention(it.meta.name, what), row });
      else throw new Refused(400, "Nothing to point at.");
      return json({});
    }
    case "GET comparisons/id/events": {
      const it = shelf.comparison(id);
      const client: Client = (event) => void res.write(`data: ${JSON.stringify(event)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      client({ type: "changed", rev: it.rev });
      it.clients.add(client);
      // the page comes back by itself, if the person is still signed in
      const alive = setInterval(() => (Date.now() / 1000 > until ? res.end() : res.write(":\n\n")), 25_000);
      res.on("close", () => {
        clearInterval(alive);
        it.clients.delete(client);
      });
      return;
    }
  }
  throw new Refused(404, "Not found");
}

/** The API runs inside the page's own server, so one process and one port do it all. */
export function drawingsApi(): Plugin {
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname.startsWith(`${DRAWINGS_PATH}/`)) url.pathname = url.pathname.slice(DRAWINGS_PATH.length);
    if (!url.pathname.startsWith("/api/")) return next();
    handle(req, res, url).catch((error: unknown) => {
      if (res.headersSent) return res.end();
      res.statusCode = error instanceof Refused ? error.status : 400;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  };
  const start = (server: { middlewares: { use: (handler: typeof serve) => unknown } }) => void server.middlewares.use(serve);
  return { name: "drawings-api", configureServer: start, configurePreviewServer: start };
}
