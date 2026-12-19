import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isSpace, LOCAL, type Space } from "@eve-chat/workbook/account";
import type { Compared, Drawing, Drawn, Meta, Parsed } from "../shared/model.ts";
import { PARSER } from "./parse.ts";
import { compareAway, readDrawing } from "./read.ts";

/**
 * Where the comparisons are: one folder each, with its uploaded files as they came, what was read
 * from them, and its name. Each account has its own folder of them under users/; those without
 * accounts lie right here.
 */
const DATA = process.env.DRAWINGS_DATA ?? join(import.meta.dirname, "..", "data");
export const MOST_BYTES = 60 * 1024 * 1024;
const MOST_DRAWINGS = 12;

export type Event = { type: "changed"; rev: number } | { type: "deleted" };
export type Client = (event: Event) => void;

const ID = /^cmp_[a-z0-9]{10}$/;
const FILE = /^d[a-z0-9]{8}$/;
const random = (n: number) => Array.from(randomBytes(n), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");

/** Whole or not at all, also when the power goes. */
function write(path: string, data: string | Buffer) {
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
}

/**
 * What was read from drawings, kept for all comparisons together, the least lately used going first
 * once they take more than about 300 MB (counted as the size of what is stored for them).
 */
const MEMORY = 300 * 1024 * 1024;
const kept = new Map<string, { parsed: Promise<Parsed>; weight: number }>();
let weight = 0;
function keep(path: string, parsed: Promise<Parsed>, size: number) {
  forget(path);
  kept.set(path, { parsed, weight: size });
  weight += size;
  for (const [other, { weight: w }] of kept) {
    if (weight <= MEMORY || other === path) break;
    kept.delete(other);
    weight -= w;
  }
  // a file that couldn't be read is tried again next time
  parsed.catch(() => kept.get(path)?.parsed === parsed && forget(path));
}
/** All of a comparison that is gone. */
function forgetIn(folder: string) {
  for (const path of [...kept.keys()]) if (path.startsWith(folder)) forget(path);
}
function forget(path: string) {
  const was = kept.get(path);
  if (!was) return;
  kept.delete(path);
  weight -= was.weight;
}

export class Comparison {
  rev = 0;
  readonly clients = new Set<Client>();
  private compared: { rev: number; list: Promise<Compared[]> } | undefined;

  readonly meta: Meta;
  private readonly folder: string;
  constructor(folder: string, meta: Meta) {
    this.folder = folder;
    this.meta = meta;
  }
  private file = (name: string) => join(this.folder, name);

  tell(event: Event) {
    for (const client of this.clients) client(event);
  }

  /** The change chosen on the page now, and the last ones pointed at: how a message names them, and their row. */
  chosen: string | undefined;
  readonly marks: { label: string; row: string }[] = [];
  point(mark: { what: string; label: string; row: string } | undefined) {
    this.chosen = mark?.what;
    if (!mark) return;
    const known = this.marks.findIndex((m) => m.label === mark.label);
    if (known >= 0) this.marks.splice(known, 1);
    this.marks.push(mark);
    if (this.marks.length > 30) this.marks.shift();
  }
  changed() {
    this.meta.updated = new Date().toISOString();
    write(this.file("meta.json"), JSON.stringify(this.meta));
    this.compared = undefined;
    this.tell({ type: "changed", rev: ++this.rev });
  }

  /**
   * What was read from a drawing; read again when the parser has learnt more since. Asked for twice at
   * once, such as by the page's shapes and changes, it is read once.
   */
  parts(id: string): Promise<Parsed> {
    const drawing = this.drawing(id);
    const path = this.file(`drawings/${id}.json`);
    const known = kept.get(path);
    if (known) {
      // the most lately used go last
      kept.delete(path);
      kept.set(path, known);
      return known.parsed;
    }
    const size = existsSync(path) ? statSync(path).size : drawing.size * 4;
    const parsed = (async () => {
      const stored = existsSync(path) ? (JSON.parse(await readFile(path, "utf8")) as Parsed) : undefined;
      if (stored?.v === PARSER) return stored;
      const fresh = await readDrawing(await readFile(this.file(`drawings/${id}.src`)), /\.dxf$/i.test(drawing.file));
      write(path, JSON.stringify(fresh));
      return fresh;
    })();
    keep(path, parsed, size);
    return parsed;
  }
  /** For the page: what to draw, without what is only compared, and the layers. */
  async shapes(id: string): Promise<Drawn> {
    const { parts, layers } = await this.parts(id);
    return { shapes: parts.map(({ h, k, layer, d, t, fill, box, label }) => ({ h, k, layer, d, ...(t && { t }), ...(fill && { fill }), box, label })), layers };
  }

  drawing(idOrName: string): Drawing {
    const wanted = String(idOrName ?? "").trim().toLowerCase();
    const found = this.meta.drawings.find((d) => d.id === wanted) ?? this.meta.drawings.find((d) => d.label.toLowerCase() === wanted || d.file.toLowerCase() === wanted) ?? this.meta.drawings.find((d) => d.file.toLowerCase().replace(/\.(dwg|dxf)$/, "") === wanted);
    if (found) return found;
    throw new Error(`There is no drawing "${idOrName}" in ${this.meta.name}. Its drawings are: ${this.meta.drawings.map((d) => `${d.label} (${d.file})`).join(", ") || "none yet"}.`);
  }

  async add(file: string, bytes: Buffer): Promise<Drawing> {
    if (this.meta.drawings.length >= MOST_DRAWINGS) throw new Error(`A comparison can have up to ${MOST_DRAWINGS} drawings. Start another one for more.`);
    const name = file.replace(/[\\/]/g, "_").slice(-150) || "drawing.dwg";
    const dxf = /\.dxf$/i.test(name);
    if (!dxf && !/\.dwg$/i.test(name)) throw new Error("Only .dwg and .dxf files can be compared.");
    if (!dxf && bytes.subarray(0, 4).toString("latin1") !== "AC10") throw new Error(`${name} isn't a DWG file.`);
    const parsed = await readDrawing(bytes, dxf);
    // another upload may have finished while this one was read
    if (this.meta.drawings.length >= MOST_DRAWINGS) throw new Error(`A comparison can have up to ${MOST_DRAWINGS} drawings. Start another one for more.`);
    const id = `d${random(8)}`;
    mkdirSync(this.file("drawings"), { recursive: true });
    write(this.file(`drawings/${id}.src`), bytes);
    const json = JSON.stringify(parsed);
    write(this.file(`drawings/${id}.json`), json);
    keep(this.file(`drawings/${id}.json`), Promise.resolve(parsed), json.length);
    const drawing: Drawing = {
      id,
      file: name,
      label: this.freeLabel(name.replace(/\.(dwg|dxf)$/i, "")),
      size: bytes.length,
      count: parsed.parts.length,
      box: parsed.box,
      skipped: parsed.skipped,
      ...(parsed.cut && { cut: parsed.cut }),
      ...(parsed.units && { units: parsed.units }),
      added: new Date().toISOString(),
    };
    this.meta.drawings.push(drawing);
    this.meta.base ??= id;
    this.changed();
    return drawing;
  }

  private freeLabel(wanted: string, own?: string): string {
    const label = wanted.replace(/\s+/g, " ").trim().slice(0, 60) || "Drawing";
    const taken = new Set(this.meta.drawings.flatMap((d) => (d.id === own ? [] : [d.label.toLowerCase()])));
    for (let n = 1; ; n++) {
      const tried = n === 1 ? label : `${label} ${n}`;
      if (!taken.has(tried.toLowerCase())) return tried;
    }
  }

  edit({ base, labels = [] }: { base?: string; labels?: { drawing: string; label: string }[] }) {
    const next = base === undefined ? this.meta.base : this.drawing(base).id;
    const named = labels.map(({ drawing, label }) => [this.drawing(drawing), String(label ?? "")] as const);
    this.meta.base = next;
    for (const [drawing, label] of named) if (label.trim()) drawing.label = this.freeLabel(label, drawing.id);
    this.changed();
  }

  remove(id: string) {
    const drawing = this.drawing(id);
    this.meta.drawings = this.meta.drawings.filter((d) => d !== drawing);
    if (this.meta.base === drawing.id) this.meta.base = this.meta.drawings[0]?.id ?? null;
    forget(this.file(`drawings/${drawing.id}.json`));
    // moved aside, not erased
    mkdirSync(this.file("removed"), { recursive: true });
    for (const end of ["src", "json"]) if (existsSync(this.file(`drawings/${drawing.id}.${end}`))) renameSync(this.file(`drawings/${drawing.id}.${end}`), this.file(`removed/${drawing.id}-${Date.now()}.${end}`));
    this.changed();
  }

  /** Each drawing but the base against the base; worked out once for each state of the comparison. */
  changes(): Promise<Compared[]> {
    if (this.compared?.rev === this.rev) return this.compared.list;
    const { base } = this.meta;
    if (!base) return Promise.resolve([]);
    const others = this.meta.drawings.filter((d) => d.id !== base);
    const list = (async () => {
      const [from, ...each] = await Promise.all([this.parts(base), ...others.map((d) => this.parts(d.id))]);
      return compareAway(from!, each.map((parsed, i) => ({ parsed, id: others[i]!.id })));
    })();
    const rev = this.rev;
    this.compared = { rev, list };
    list.catch(() => this.compared?.list === list && (this.compared = undefined));
    return list;
  }
}

/** One person's comparisons. All that the API and the tools do goes through one, so nobody reaches another's. */
export class Shelf {
  private readonly folder: string;
  private readonly open = new Map<string, Comparison>();
  private metas = new Map<string, Meta>();
  private read = 0;

  constructor(space: Space) {
    if (!isSpace(space)) throw new Error("Not an account");
    this.folder = space === LOCAL ? DATA : join(DATA, "users", space);
  }

  list(): Meta[] {
    if (!existsSync(this.folder)) return [];
    // a folder's time changes when something in it comes or goes, also by hand
    const changed = statSync(this.folder).mtimeMs;
    if (changed !== this.read) {
      const found = readdirSync(this.folder).filter((id) => ID.test(id) && existsSync(join(this.folder, id, "meta.json")));
      this.metas = new Map(found.map((id) => [id, this.open.get(id)?.meta ?? this.metas.get(id) ?? (JSON.parse(readFileSync(join(this.folder, id, "meta.json"), "utf8")) as Meta)]));
      this.read = changed;
    }
    return [...this.metas.values()].map((m) => this.open.get(m.id)?.meta ?? m).sort((a, b) => b.updated.localeCompare(a.updated));
  }

  /** Two comparisons never have the same name, so an agent can go by it. */
  private freeName(wanted: string, own?: string): string {
    const name = wanted.replace(/\s+/g, " ").trim().slice(0, 100) || "Comparison";
    const taken = new Set(this.list().flatMap((m) => (m.id === own ? [] : [m.name.toLowerCase()])));
    for (let n = 1; ; n++) {
      const tried = n === 1 ? name : `${name} ${n}`;
      if (!taken.has(tried.toLowerCase())) return tried;
    }
  }

  comparison(id: string): Comparison {
    const known = this.open.get(id);
    if (known) return known;
    const meta = this.list().find((m) => m.id === id);
    if (!meta) throw new Error("There is no such comparison. It may have been deleted.");
    const loaded = new Comparison(join(this.folder, id), meta);
    this.open.set(id, loaded);
    for (const [other, { clients }] of this.open) if (this.open.size > 20 && other !== id && !clients.size) this.open.delete(other);
    return loaded;
  }

  /** By id or by name, as an agent gives it. */
  find(idOrName: string): Comparison {
    const all = this.list();
    const wanted = String(idOrName ?? "").trim().toLowerCase();
    const found = all.find((m) => m.id === wanted) ?? all.find((m) => m.name.toLowerCase() === wanted);
    if (found) return this.comparison(found.id);
    throw new Error(`There is no comparison "${idOrName}". ${all.length ? `The comparisons are: ${all.slice(0, 30).map((m) => `${m.name} (${m.id})`).join(", ")}.` : "There are none yet; the user makes one by dropping drawings into the drawing comparisons."}`);
  }

  create(name: string): Comparison {
    const id = `cmp_${random(10)}`;
    const now = new Date().toISOString();
    const meta: Meta = { id, name: this.freeName(name), created: now, updated: now, base: null, drawings: [] };
    const folder = join(this.folder, id);
    mkdirSync(folder, { recursive: true });
    write(join(folder, "meta.json"), JSON.stringify(meta));
    this.list(); // what else is there, before this one counts as read
    this.metas.set(id, meta);
    return this.comparison(id);
  }

  rename(id: string, name: string): Comparison {
    const it = this.comparison(id);
    it.meta.name = this.freeName(name, id);
    it.changed();
    return it;
  }

  /** Moved aside, not erased. */
  remove(id: string) {
    this.comparison(id).tell({ type: "deleted" });
    forgetIn(join(this.folder, id));
    this.open.delete(id);
    mkdirSync(join(this.folder, "deleted"), { recursive: true });
    renameSync(join(this.folder, id), join(this.folder, "deleted", `${id}-${Date.now()}`));
    this.metas.delete(id);
  }
}

export const isFile = (id: string) => FILE.test(id);

const shelves = new Map<Space, Shelf>();
export function shelfOf(space: Space): Shelf {
  let shelf = shelves.get(space);
  if (!shelf) shelves.set(space, (shelf = new Shelf(space)));
  return shelf;
}
