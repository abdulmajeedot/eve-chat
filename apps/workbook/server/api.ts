import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { HOSTS as OUR_HOSTS, ORIGINS as OUR_ORIGINS } from "../shared/hosts.ts";
import { cellsName, TOOLS, type ToolName, WORKBOOK_PATH } from "../shared/tools.ts";
import { type Client, saveAll, shelfOf } from "./books.ts";
import { Refused } from "./refused.ts";
import { run, summary } from "./run.ts";
import { whoIs } from "./who.ts";

/** As nginx passes it on: the workbooks share port 80 with Eve Chat. Straight to this port is refused. */
const HOSTS = new Set(OUR_HOSTS);
/** The workbook's own page and Eve Chat. Other websites you visit must not get at your workbooks. */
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

async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
  const { origin } = req.headers;
  // a wrong Host is a website whose name points at this machine
  if (!HOSTS.has(req.headers.host ?? "") || (origin ? !ORIGINS.has(origin) : req.headers["sec-fetch-site"] === "cross-site")) throw new Refused(403, "Not allowed");
  if (origin) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("vary", "origin");
  }
  const { method = "GET" } = req;
  if (method === "OPTIONS") {
    res.setHeader("access-control-allow-methods", "GET, POST, PATCH, DELETE");
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-max-age", "600");
    return res.writeHead(204).end();
  }
  res.setHeader("cache-control", "no-store");
  const { space, until } = whoIs(req);
  const shelf = shelfOf(space);
  const json = (value: unknown) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(value));
  };
  const read = async <T>() => JSON.parse((await bodyOf(req)).toString() || "{}") as T;
  const q = url.searchParams;
  const [, , area, id = "", what, version, act] = url.pathname.split("/");

  switch (`${method} ${area}${id && "/id"}${what ? `/${what}` : ""}`) {
    case "POST tools": {
      const { tool, args, run: turn, label } = await read<{ tool: string; args: never; run?: string; label?: string }>();
      if (!Object.hasOwn(TOOLS, tool)) throw new Refused(404, `There is no tool "${tool}".`);
      return json(run(shelf, tool as ToolName, args ?? {}, { run: String(turn ?? "agent"), label: String(label ?? "An agent's change") }));
    }
    case "GET workbooks":
      return json(shelf.list());
    case "POST workbooks":
      return json(shelf.create((await read<{ name?: string }>()).name ?? "Workbook").meta);
    case "POST import":
      return json(shelf.importXlsx(q.get("name") ?? "Workbook", await bodyOf(req)).meta);
    case "PATCH workbooks/id": {
      const { name = "" } = await read<{ name?: string }>();
      const it = shelf.book(id);
      if (name.trim()) it.rename(name);
      return json(it.meta);
    }
    case "DELETE workbooks/id":
      shelf.remove(id);
      return json({});
    case "GET workbooks/id/summary": {
      const it = shelf.book(id);
      const sheet = it.view?.picked ? it.model.getWorksheetsProperties()[it.view.sheet] : undefined;
      return json({ id, name: it.meta.name, summary: summary(it), cells: sheet && cellsName(sheet.name, it.view!.range) });
    }
    case "GET workbooks/id/state": {
      const it = shelf.book(id);
      return json({ ...it.meta, epoch: it.epoch, rev: it.rev, bytes: Buffer.from(it.model.toBytes()).toString("base64") });
    }
    case "GET workbooks/id/events": {
      const it = shelf.book(id);
      const client: Client = { id: q.get("client") ?? "", send: (event) => void res.write(`data: ${JSON.stringify(event)}\n\n`) };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ type: "hello", epoch: it.epoch, rev: it.rev })}\n\n`);
      it.clients.add(client);
      // the page comes back by itself, if the person is still signed in
      const alive = setInterval(() => (Date.now() / 1000 > until ? res.end() : res.write(":\n\n")), 25_000);
      res.on("close", () => {
        clearInterval(alive);
        it.clients.delete(client);
      });
      return;
    }
    case "POST workbooks/id/diffs": {
      const body = await bodyOf(req);
      const it = shelf.book(id);
      const change = q.has("whole") ? it.replace.bind(it) : it.apply.bind(it);
      try {
        return json({ ...change(body, q.get("client") ?? "", q.get("epoch") === it.epoch ? Number(q.get("rev")) : -1), epoch: it.epoch });
      } catch (error) {
        throw new Refused(409, `That change doesn't fit the workbook any more: ${error instanceof Error ? error.message : error}`);
      }
    }
    case "POST workbooks/id/view": {
      const view = await read<NonNullable<ReturnType<typeof shelf.book>["view"]>>();
      if (!Number.isInteger(view.sheet) || view.range?.length !== 4 || !view.range.every((n) => Number.isInteger(n) && n > 0)) throw new Refused(400, "Not a view");
      shelf.book(id).view = { sheet: view.sheet, range: view.range, picked: view.picked === true };
      return json({});
    }
    case "GET workbooks/id/versions":
      return json(shelf.book(id).versions());
    case "POST workbooks/id/versions":
      if (act !== "restore") break;
      shelf.book(id).restore(version ?? "");
      return json({});
    case "GET workbooks/id/xlsx": {
      const it = shelf.book(id);
      const file = it.xlsx();
      res.setHeader("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(`${it.meta.name}.xlsx`)}`);
      return res.end(file);
    }
  }
  throw new Refused(404, "Not found");
}

/** The API runs inside the page's own server, so one process and one port do it all. */
export function workbookApi(): Plugin {
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname.startsWith(`${WORKBOOK_PATH}/`)) url.pathname = url.pathname.slice(WORKBOOK_PATH.length);
    if (!url.pathname.startsWith("/api/")) return next();
    handle(req, res, url).catch((error: unknown) => {
      if (res.headersSent) return res.end();
      res.statusCode = error instanceof Refused ? error.status : 400;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    });
  };
  const start = (server: { middlewares: { use: (handler: typeof serve) => unknown }; httpServer: { once: (event: "close", done: () => void) => unknown } | null }) => {
    server.middlewares.use(serve);
    server.httpServer?.once("close", saveAll);
    process.once("exit", saveAll);
  };
  return { name: "workbook-api", configureServer: (server) => void start(server), configurePreviewServer: (server) => void start(server) };
}
