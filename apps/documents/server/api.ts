import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import type { Plugin } from "vite";
import { HOSTS as OUR_HOSTS, ORIGINS as OUR_ORIGINS } from "@eve-chat/workbook/hosts";
import { Refused, whoIs } from "@eve-chat/workbook/server";
import { withoutSettings } from "../shared/slides.ts";
import { DOCUMENTS_PATH, type Format, type Kind, TOOLS, type ToolName } from "../shared/tools.ts";
import { type Client, isPicture, type Mark, type Patch, type Shelf, shelfOf } from "./documents.ts";
import { checking, checkLayout, found } from "./check.ts";
import { pdf, PRINT_POLICY, printed } from "./pdf.ts";
import { run, summary } from "./run.ts";

/** As nginx passes it on: the documents share port 80 with Eve Chat. Straight to this port is refused. */
const HOSTS = new Set(OUR_HOSTS);
/** The documents' own page and Eve Chat. A document itself has no origin, so it can't call this. */
const ORIGINS = new Set(OUR_ORIGINS);
const MAX_BODY = 60 * 1024 * 1024;

async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY) throw new Refused(413, "That is more than 60 MB.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** How a presentation is before a tool changes it; undefined when there is no layout to check. */
function lookOf(shelf: Shelf, tool: string, args: { document?: string; slides?: unknown }): "new" | { source: string; style: string } | undefined {
  if (tool === "create_document") return "new";
  if (tool !== "edit_document" && !(tool === "write_slides" && args.slides)) return;
  const { source, style } = shelf.find(args.document ?? "");
  return { source, style };
}

async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
  const { origin } = req.headers;
  // a wrong Host is a website whose name points at this machine
  if (!HOSTS.has(req.headers.host ?? "") || (origin ? !ORIGINS.has(origin) : req.headers["sec-fetch-site"] === "cross-site")) throw new Refused(403, "Not allowed");
  const { method = "GET" } = req;
  const [, area0, area, id = "", what, version, act] = url.pathname.split("/");
  res.setHeader("cache-control", "no-store");

  if (area0 === "print") {
    const html = method === "GET" ? printed(area ?? "") : undefined;
    if (html === undefined) throw new Refused(404, "Not found");
    res.setHeader("content-security-policy", PRINT_POLICY);
    res.setHeader("content-type", "text/html; charset=utf-8");
    return res.end(html);
  }

  // what the layout check has to look at, and what it found
  if (area0 === "check") {
    const token = area ?? "";
    const work = checking(token);
    if (!work) throw new Refused(404, "Not found");
    if (method === "POST") found(token, JSON.parse((await bodyOf(req)).toString()));
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify(method === "POST" ? {} : work));
  }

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

  switch (`${method} ${area}${id && "/id"}${what ? `/${what}` : ""}`) {
    case "POST tools": {
      const { tool, args, run: turn, label } = await read<{ tool: string; args: never; run?: string; label?: string }>();
      if (!Object.hasOwn(TOOLS, tool)) throw new Refused(404, `There is no tool "${tool}".`);
      const before = lookOf(shelf, tool, args ?? {});
      const answer = run(shelf, tool as ToolName, args ?? {}, { run: String(turn ?? "agent"), label: String(label ?? "An agent's change") });
      if (before) answer.text += await checkLayout(before === "new" ? undefined : before, shelf.document(answer.document!.id));
      return json(answer);
    }
    case "GET documents":
      return json(shelf.list());
    case "POST documents": {
      const { name, kind, format, source, style = "" } = await read<{ name?: string; kind?: Kind; format?: Format; source?: string; style?: string }>();
      if ((kind !== "presentation" && kind !== "page") || (format !== "html" && format !== "markdown") || typeof source !== "string" || !source.trim()) throw new Refused(400, "There is nothing in this file.");
      return json(shelf.create({ name: String(name ?? "Document"), kind, format, source: format === "markdown" ? withoutSettings(source) : source, style: String(style) }).meta);
    }
    case "GET documents/id": {
      const it = shelf.document(id);
      return json({ ...it.meta, rev: it.rev, source: it.source, style: it.style });
    }
    case "PATCH documents/id": {
      const { name = "" } = await read<{ name?: string }>();
      return json((name.trim() ? shelf.rename(id, name) : shelf.document(id)).meta);
    }
    case "DELETE documents/id":
      shelf.remove(id);
      return json({});
    case "GET documents/id/summary": {
      const it = shelf.document(id);
      return json({ id, name: it.meta.name, summary: summary(it), marks: it.marks, pointed: it.pointed });
    }
    case "POST documents/id/view": {
      const { slide } = await read<{ slide?: number }>();
      shelf.document(id).slide = Number.isInteger(slide) && slide! > 0 ? slide : undefined;
      return json({});
    }
    case "GET documents/id/pictures": {
      const it = shelf.document(id);
      const name = version ?? "";
      if (!isPicture(name) || !existsSync(it.picture(name))) throw new Refused(404, "There is no such picture.");
      // text, so that opening the address shows nothing
      res.setHeader("content-type", "text/plain");
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("cache-control", "private, max-age=31536000, immutable");
      return res.end(readFileSync(it.picture(name)));
    }
    case "POST documents/id/type": {
      const { from, old, text } = await read<Partial<Patch>>();
      if (!Number.isInteger(from) || from! < 0 || typeof old !== "string" || typeof text !== "string") throw new Refused(400, "Nothing to change.");
      const it = shelf.document(id);
      it.type({ from: from!, old, text });
      return json({ rev: it.rev });
    }
    case "POST documents/id/html": {
      const { rev, source } = await read<{ rev?: number; source?: string }>();
      if (typeof source !== "string" || !source.trim()) throw new Refused(400, "Nothing to change.");
      const it = shelf.document(id);
      it.toHtml(Number(rev), source);
      return json({ rev: it.rev });
    }
    case "POST documents/id/marks": {
      const { label, source } = await read<Partial<Mark>>();
      if (typeof label !== "string" || typeof source !== "string" || label.length > 300) throw new Refused(400, "Nothing to point at.");
      shelf.document(id).point({ label, source: source.length > 2000 ? `${source.slice(0, 1500)}\n[… ${source.length - 1500} more characters, see read_document]` : source });
      return json({});
    }
    case "GET documents/id/events": {
      const it = shelf.document(id);
      const client: Client = (event) => void res.write(`data: ${JSON.stringify(event)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      // it may have changed since the page last asked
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
    case "GET documents/id/versions":
      return json(shelf.document(id).versions());
    case "POST documents/id/versions":
      if (act !== "restore") break;
      shelf.document(id).restore(version ?? "");
      return json({});
    case "POST pdf": {
      const file = await pdf((await bodyOf(req)).toString());
      res.setHeader("content-type", "application/pdf");
      return res.end(file);
    }
  }
  throw new Refused(404, "Not found");
}

/** The API runs inside the page's own server, so one process and one port do it all. */
export function documentsApi(): Plugin {
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname.startsWith(`${DOCUMENTS_PATH}/`)) url.pathname = url.pathname.slice(DOCUMENTS_PATH.length);
    if (!/^\/(?:api|print|check)\//.test(url.pathname)) return next();
    handle(req, res, url).catch((error: unknown) => {
      if (res.headersSent) return res.end();
      res.statusCode = error instanceof Refused ? error.status : 400;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  };
  const start = (server: { middlewares: { use: (handler: typeof serve) => unknown } }) => void server.middlewares.use(serve);
  return { name: "documents-api", configureServer: start, configurePreviewServer: start };
}
