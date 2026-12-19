import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserModel } from "@ironcalc/nodejs";
import { isSpace, LOCAL, type Space } from "../shared/account.ts";

/**
 * Where the workbooks are: one folder each, with the file, its earlier versions and its name. Each
 * account has its own folder of them under users/; those of this machine without accounts lie right here.
 */
const DATA = process.env.WORKBOOK_DATA ?? join(import.meta.dirname, "..", "data");
const KEEP_VERSIONS = 20;
const IDLE = 10 * 60_000;

interface Meta {
  id: string;
  name: string;
  created: string;
  updated: string;
  /** what its .xlsx had that IronCalc doesn't keep */
  lost?: string[];
}
export interface Version {
  id: string;
  at: string;
  /** what came next */
  before: string;
}
export type Event =
  | { type: "diff"; rev: number; diff: string; /** where the agent works */ sheet?: number }
  | { type: "reset"; rev: number }
  | { type: "name"; name: string }
  | { type: "deleted" };

/** One open page. */
export interface Client {
  id: string;
  send: (event: Event) => void;
}

/** A change made with it is a change in every open grid. */
export class Book {
  model: UserModel;
  rev = 0;
  /** a server that started again counts from 0, so pages must know which count this is */
  readonly epoch = randomUUID();
  readonly clients = new Set<Client>();
  /** what you have selected; only the page knows */
  view: { sheet: number; range: [number, number, number, number]; /** by hand, not just where it opened */ picked: boolean } | undefined;
  used = Date.now();
  private dirty: NodeJS.Timeout | undefined;
  private run: string | undefined;
  private undoable: { version: string; rev: number } | undefined;

  readonly meta: Meta;
  private readonly shelf: Shelf;
  constructor(shelf: Shelf, meta: Meta) {
    this.shelf = shelf;
    this.meta = meta;
    this.model = UserModel.fromBytes(readFileSync(this.file("book.ic")), "en");
  }

  file(name: string) {
    return join(this.shelf.folder, this.meta.id, name);
  }

  private tell(event: Event, except?: string) {
    for (const client of this.clients) if (client.id !== except) client.send(event);
  }

  /** What the model just did, for the open pages. */
  private publish(rules: boolean) {
    const diff = this.model.flushSendQueue();
    this.rev++;
    // a diff has a highlight rule but not its colours, so then the pages fetch everything
    if (rules) this.tell({ type: "reset", rev: this.rev });
    else this.tell({ type: "diff", rev: this.rev, diff: Buffer.from(diff).toString("base64"), sheet: this.model.getSelectedSheet() });
    this.touch();
  }

  private touch() {
    this.used = Date.now();
    this.meta.updated = new Date().toISOString();
    this.dirty ??= setTimeout(() => {
      try {
        this.save();
      } catch (error) {
        console.error(`Couldn't save ${this.meta.name}`, error); // the next change tries again
      }
    }, 400);
  }

  save() {
    if (!this.dirty) return;
    clearTimeout(this.dirty);
    this.dirty = undefined;
    if (!existsSync(this.file(""))) return; // deleted meanwhile
    write(this.file("book.ic"), this.model.toBytes());
    write(this.file("meta.json"), JSON.stringify(this.meta));
  }

  /** An edit made in a page. The order in which they arrive here is the order that counts. */
  apply(diff: Uint8Array, client: string, base: number): { rev: number; stale: boolean } {
    this.model.applyExternalDiffs(diff);
    const stale = base !== this.rev; // it hadn't seen the newest change, so its copy can differ now
    this.rev++;
    this.tell({ type: "diff", rev: this.rev, diff: Buffer.from(diff).toString("base64") }, client);
    this.touch();
    return { rev: this.rev, stale };
  }

  /** A page added a highlight rule: the same gap in the other direction, so it sends its whole copy. */
  replace(bytes: Uint8Array, client: string, base: number): { rev: number; stale: boolean } {
    if (base !== this.rev) throw new Error("Something else changed at the same moment.");
    this.model = UserModel.fromBytes(bytes, "en");
    this.rev++;
    this.tell({ type: "reset", rev: this.rev }, client);
    this.touch();
    return { rev: this.rev, stale: false };
  }

  /** An agent's change. The first one of each request keeps a copy from before it. */
  change<T>(run: string, label: string, work: (model: UserModel) => T): T {
    const before = this.model.toBytes();
    if (run !== this.run) {
      this.undoable = { version: this.keep(label, before), rev: this.rev };
      this.run = run;
    }
    const rules = ruleCount(this.model);
    const own = this.undoable!.rev === this.rev;
    try {
      const result = work(this.model);
      this.publish(ruleCount(this.model) > rules);
      if (own) this.undoable!.rev = this.rev;
      return result;
    } catch (error) {
      // half of it may be done, and the pages must not be left with another half
      this.model = UserModel.fromBytes(before, "en");
      throw error;
    }
  }

  /** Back to before the agent's last request, unless you changed something since. */
  undoAgent() {
    if (!this.undoable) throw new Error("There is no agent change to undo.");
    if (this.undoable.rev !== this.rev) throw new Error("The user also edited the workbook since then, so undoing would lose that. They can pick a version under History in the workbook.");
    this.restore(this.undoable.version);
    this.undoable = undefined;
  }

  private keep(before: string, bytes = this.model.toBytes()): string {
    mkdirSync(this.file("versions"), { recursive: true });
    const id = `${Date.now()}-${randomBytes(3).toString("hex")}`;
    write(this.file(`versions/${id}.ic`), bytes);
    write(this.file(`versions/${id}.json`), JSON.stringify({ id, at: new Date().toISOString(), before: before.slice(0, 200) } satisfies Version));
    for (const old of this.versions().slice(KEEP_VERSIONS)) for (const kind of ["ic", "json"]) rmSync(this.file(`versions/${old.id}.${kind}`), { force: true });
    return id;
  }

  versions(): Version[] {
    if (!existsSync(this.file("versions"))) return [];
    return readdirSync(this.file("versions"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(this.file(`versions/${f}`), "utf8")) as Version)
      .sort((a, b) => b.id.localeCompare(a.id));
  }

  restore(id: string) {
    if (!/^[\w-]+$/.test(id) || !existsSync(this.file(`versions/${id}.ic`))) throw new Error("That version is gone.");
    const model = UserModel.fromBytes(readFileSync(this.file(`versions/${id}.ic`)), "en");
    this.keep("Going back to an earlier version");
    this.model = model;
    this.run = undefined;
    this.rev++;
    this.tell({ type: "reset", rev: this.rev });
    this.touch();
  }

  rename(name: string) {
    this.meta.name = this.shelf.freeName(name, this.meta.id);
    this.tell({ type: "name", name: this.meta.name });
    this.touch();
  }

  xlsx(): Buffer {
    const path = join(tmpdir(), `workbook-${randomUUID()}.xlsx`);
    try {
      this.model.saveToXlsx(path);
      return readFileSync(path);
    } finally {
      rmSync(path, { force: true });
    }
  }

  gone() {
    clearTimeout(this.dirty);
    this.dirty = undefined;
    this.tell({ type: "deleted" });
  }
}

const ruleCount = (model: UserModel) => model.getWorksheetsProperties().reduce((n, _, sheet) => n + model.getConditionalFormattingList(sheet).length, 0);

/** Whole or not at all, also when the power goes. */
function write(path: string, data: Uint8Array | string) {
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
}

const ID = /^wb_[a-z0-9]{10}$/;

/** One person's workbooks. All that the API and the tools do goes through one, so nobody reaches another's. */
export class Shelf {
  readonly folder: string;
  readonly open = new Map<string, Book>();
  /** every meta.json, so that a tool call by name doesn't read them all again */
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
    return [...this.metas.values()].sort((a, b) => b.updated.localeCompare(a.updated));
  }

  /** Two workbooks never have the same name, so an agent can go by it. */
  freeName(wanted: string, own?: string): string {
    const name = wanted.replace(/\s+/g, " ").trim().slice(0, 100) || "Workbook";
    const taken = new Set(this.list().flatMap((m) => (m.id === own ? [] : [m.name.toLowerCase()])));
    for (let n = 1; ; n++) {
      const tried = n === 1 ? name : `${name} ${n}`;
      if (!taken.has(tried.toLowerCase())) return tried;
    }
  }

  book(id: string): Book {
    const known = this.open.get(id);
    if (known) {
      known.used = Date.now();
      return known;
    }
    const meta = this.list().find((m) => m.id === id);
    if (!meta) throw new Error("There is no such workbook. It may have been deleted.");
    const loaded = new Book(this, meta);
    this.open.set(id, loaded);
    return loaded;
  }

  /** By id or by name, as an agent gives it. */
  find(idOrName: string): Book {
    const all = this.list();
    const wanted = idOrName.trim().toLowerCase();
    const found = all.find((m) => m.id === wanted) ?? all.find((m) => m.name.toLowerCase() === wanted);
    if (found) return this.book(found.id);
    throw new Error(`There is no workbook "${idOrName}". ${all.length ? `The workbooks are: ${all.slice(0, 30).map((m) => `${m.name} (${m.id})`).join(", ")}.` : "There are none yet; make one with create_workbook."}`);
  }

  private add(name: string, model: UserModel, lost: string[] = [], original?: Uint8Array): Book {
    const id = `wb_${Array.from(randomBytes(10), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("")}`;
    const now = new Date().toISOString();
    const meta: Meta = { id, name: this.freeName(name), created: now, updated: now, ...(lost.length && { lost }) };
    const folder = join(this.folder, id);
    mkdirSync(folder, { recursive: true });
    write(join(folder, "book.ic"), model.toBytes());
    if (original) write(join(folder, "original.xlsx"), original);
    write(join(folder, "meta.json"), JSON.stringify(meta));
    this.metas.set(id, meta);
    this.read = statSync(this.folder).mtimeMs;
    return this.book(id);
  }

  create(name: string, sheets: string[] = []): Book {
    const model = emptyModel();
    sheets.forEach((sheet, i) => {
      if (i) model.newSheet();
      model.renameSheet(i, sheet);
    });
    return this.add(name, model);
  }

  importXlsx(name: string, bytes: Buffer): Book {
    if (bytes.subarray(0, 2).toString() !== "PK") throw new Error("That isn't an .xlsx file.");
    const path = join(tmpdir(), `workbook-${randomUUID()}.xlsx`);
    try {
      writeFileSync(path, bytes);
      let model: UserModel;
      try {
        model = UserModel.fromXlsx(path, "en", zone, "en");
      } catch (error) {
        throw new Error(`This .xlsx couldn't be read: ${error instanceof Error ? error.message : error}`);
      }
      return this.add(name.replace(/\.xlsx$/i, ""), model, LOSES.flatMap(([part, what]) => (bytes.includes(part) ? [what] : [])), bytes);
    } finally {
      rmSync(path, { force: true });
    }
  }

  /** Moved aside, not erased. */
  remove(id: string) {
    const it = this.book(id);
    it.gone();
    this.open.delete(id);
    mkdirSync(join(this.folder, "deleted"), { recursive: true });
    renameSync(join(this.folder, id), join(this.folder, "deleted", `${id}-${Date.now()}`));
    this.metas.delete(id);
  }
}

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
function emptyModel(): UserModel {
  try {
    return new UserModel("Workbook", "en", zone, "en");
  } catch {
    return new UserModel("Workbook", "en", "UTC", "en");
  }
}
/** File names stand uncompressed in an .xlsx, which is enough to see what is in it. */
const LOSES: [string, string][] = [
  ["xl/pivotTables/", "PivotTables (their last numbers stay as plain cells)"],
  ["xl/charts/", "charts"],
  ["xl/slicers/", "slicers"],
  ["xl/media/", "pictures"],
  ["xl/comments", "cell notes"],
  ["xl/vbaProject", "macros"],
  ["xl/externalLinks/", "links to other workbooks"],
];

const shelves = new Map<Space, Shelf>();
export function shelfOf(space: Space): Shelf {
  let shelf = shelves.get(space);
  if (!shelf) shelves.set(space, (shelf = new Shelf(space)));
  return shelf;
}

export function saveAll() {
  for (const shelf of shelves.values()) for (const it of shelf.open.values()) it.save();
}
setInterval(() => {
  for (const { open } of shelves.values())
    for (const [id, it] of open) {
      if (it.clients.size || Date.now() - it.used < IDLE) continue;
      it.save();
      open.delete(id);
    }
}, 60_000).unref();
