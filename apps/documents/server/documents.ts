import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isSpace, LOCAL, type Space } from "@eve-chat/workbook/account";
import type { Format, Kind } from "../shared/tools.ts";

/**
 * Where the documents are: one folder each, with its source, its style, its earlier versions and its
 * name. Each account has its own folder of them under users/; those without accounts lie right here.
 */
const DATA = process.env.DOCUMENTS_DATA ?? join(import.meta.dirname, "..", "data");
const KEEP_VERSIONS = 20;
/** Its pictures don't count: they are files of their own. */
const MOST = 10_000_000;
/** After this long without typing, the next letter you type starts a new version. */
const PAUSE = 5 * 60_000;

export interface Meta {
  id: string;
  name: string;
  kind: Kind;
  format: Format;
  created: string;
  updated: string;
}
export interface Version {
  id: string;
  at: string;
  /** what came next */
  before: string;
}
/** What you typed: `old` was at `from`, and now there is `text`. */
export interface Patch {
  from: number;
  old: string;
  text: string;
}
/** Something you pointed at, as it is called in your message. */
export interface Mark {
  label: string;
  source: string;
}
interface Text {
  source: string;
  style: string;
  /** typing in a Markdown document makes it HTML */
  format?: Format;
}
export type Event = { type: "changed"; rev: number } | { type: "deleted" };
export type Client = (event: Event) => void;

export class Document {
  source: string;
  style: string;
  rev = 0;
  readonly clients = new Set<Client>();
  /** the slide you look at; only the page knows */
  slide: number | undefined;
  /** the latest last; `pointed` counts them, so a page that asks now and then sees a new one */
  readonly marks: Mark[] = [];
  pointed = 0;
  private typed = 0;
  private run: string | undefined;
  private undoable: { version: string; rev: number } | undefined;

  readonly meta: Meta;
  private readonly folder: string;
  private readonly shelf: Shelf;
  constructor(folder: string, meta: Meta, shelf: Shelf) {
    this.folder = folder;
    this.meta = meta;
    this.shelf = shelf;
    this.source = this.withPictures(readFileSync(this.file("source"), "utf8"));
    this.style = this.withPictures(readFileSync(this.file("style.css"), "utf8"));
  }

  /**
   * A picture is kept as a file, and the text only says picture:… with its name. So an agent never
   * reads a picture as letters, and the page loads each one only once.
   */
  private withPictures(text: string): string {
    return text.replace(INLINE, (data) => {
      const name = createHash("sha256").update(data).digest("hex").slice(0, 12);
      if (!existsSync(this.picture(name))) {
        mkdirSync(this.file("pictures"), { recursive: true });
        write(this.picture(name), data);
      }
      return `picture:${name}`;
    });
  }
  /** Where the picture is, as a data: address. */
  picture = (name: string) => this.file(`pictures/${name}`);
  /** An agent may take a picture over from another document, but not make one up. */
  private bringPictures(text: string) {
    for (const [, name] of text.matchAll(PICTURE)) {
      if (existsSync(this.picture(name!))) continue;
      const from = this.shelf.withPicture(name!);
      if (!from) throw new Error(`There is no picture:${name}. Copy such an address exactly from a document's source, or draw an <svg>.`);
      mkdirSync(this.file("pictures"), { recursive: true });
      copyFileSync(from, this.picture(name!));
    }
  }

  private file(name: string) {
    return join(this.folder, name);
  }

  tell(event: Event) {
    for (const client of this.clients) client(event);
  }

  private set({ source: given, style: look, format = this.meta.format }: Text) {
    const source = this.withPictures(given);
    const style = this.withPictures(look);
    if (source.length + style.length > MOST) throw new Error("The document would be larger than 10 MB.");
    if (source !== this.source) write(this.file("source"), source);
    if (style !== this.style) write(this.file("style.css"), style);
    this.source = source;
    this.style = style;
    this.meta.format = format;
    this.changed();
  }
  changed() {
    this.meta.updated = new Date().toISOString();
    write(this.file("meta.json"), JSON.stringify(this.meta));
    this.tell({ type: "changed", rev: ++this.rev });
  }

  /** An agent's change. The first one of each request keeps a copy from before it. */
  change(run: string, label: string, next: Partial<Text>) {
    this.bringPictures(`${next.source ?? ""}${next.style ?? ""}`);
    if (run !== this.run) {
      this.undoable = { version: this.keep(label), rev: this.rev };
      this.run = run;
    }
    const own = this.undoable !== undefined && this.undoable.rev === this.rev;
    this.set({ source: this.source, style: this.style, ...next });
    if (own) this.undoable!.rev = this.rev;
  }
  /** What you typed. An agent may have changed another part in the meantime; both stay. */
  type({ from, old, text }: Patch) {
    const at = this.source.startsWith(old, from) ? from : old ? this.source.indexOf(old) : -1;
    if (at < 0 || (at !== from && this.source.includes(old, at + 1))) throw new Error("An agent changed the same place just now, so your last words there weren't kept.");
    this.keepTyped();
    this.set({ source: this.source.slice(0, at) + text + this.source.slice(at + old.length), style: this.style });
  }
  /** Before you type in a Markdown document. */
  toHtml(rev: number, source: string) {
    if (rev !== this.rev) throw new Error("The document changed just now. Try again.");
    this.keepTyped();
    this.set({ source, style: this.style, format: "html" });
  }
  private keepTyped() {
    if (Date.now() - this.typed > PAUSE) this.keep("Your own changes");
    this.typed = Date.now();
  }
  point(mark: Mark) {
    const known = this.marks.findIndex((m) => m.label === mark.label);
    if (known >= 0) this.marks.splice(known, 1);
    this.marks.push(mark);
    if (this.marks.length > 30) this.marks.shift();
    this.pointed++;
  }

  /** Made just now by this request: there is nothing from before to keep. */
  madeBy(run: string) {
    this.run = run;
  }

  undoAgent() {
    if (!this.undoable) throw new Error("There is no change of yours to undo in it. The user can pick a version under History in the document.");
    if (this.undoable.rev !== this.rev) throw new Error("The user typed in it, renamed it or went to another version since then. They can pick a version under History in the document.");
    this.restore(this.undoable.version);
  }

  private keep(before: string): string {
    mkdirSync(this.file("versions"), { recursive: true });
    const id = `${Date.now()}-${randomBytes(3).toString("hex")}`;
    write(this.file(`versions/${id}.json`), JSON.stringify({ id, at: new Date().toISOString(), before: before.slice(0, 200), source: this.source, style: this.style, format: this.meta.format } satisfies Version & Text));
    for (const old of this.versionFiles().slice(KEEP_VERSIONS)) rmSync(this.file(`versions/${old}`), { force: true });
    return id;
  }
  private versionFiles = () => (existsSync(this.file("versions")) ? readdirSync(this.file("versions")).filter((f) => f.endsWith(".json")).sort().reverse() : []);
  private version = (file: string) => JSON.parse(readFileSync(this.file(`versions/${file}`), "utf8")) as Version & Text;

  /** A version's file never changes, so its id, time and label are read once, not its whole source each time. */
  private labels = new Map<string, Version>();
  versions = (): Version[] =>
    this.versionFiles().map((file) => {
      let it = this.labels.get(file);
      if (!it) {
        const { id, at, before } = this.version(file);
        this.labels.set(file, (it = { id, at, before }));
      }
      return it;
    });

  restore(id: string) {
    if (!/^[\w-]+$/.test(id) || !existsSync(this.file(`versions/${id}.json`))) throw new Error("That version is gone.");
    const old = this.version(`${id}.json`);
    this.keep("Going back to an earlier version");
    this.run = undefined;
    this.undoable = undefined;
    this.set(old);
  }
}

/** Whole or not at all, also when the power goes. */
function write(path: string, data: string) {
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
}

const ID = /^doc_[a-z0-9]{10}$/;
/** A picture written into the text. Small ones may stay. */
const INLINE = /data:image\/[\w.+-]+(?:;[\w=-]+)*,[\w+/=%.~!*-]{1000,}/g;
const PICTURE = /\bpicture:([0-9a-f]{12})\b/g;
export const isPicture = (name: string) => /^[0-9a-f]{12}$/.test(name);

/** One person's documents. All that the API and the tools do goes through one, so nobody reaches another's. */
export class Shelf {
  private readonly folder: string;
  private readonly open = new Map<string, Document>();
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
      this.metas = new Map(found.map((id) => [id, this.metas.get(id) ?? (JSON.parse(readFileSync(join(this.folder, id, "meta.json"), "utf8")) as Meta)]));
      this.read = changed;
    }
    return [...this.metas.values()].sort((a, b) => b.updated.localeCompare(a.updated));
  }

  /** Two documents never have the same name, so an agent can go by it. */
  private freeName(wanted: string, own?: string): string {
    const name = wanted.replace(/\s+/g, " ").trim().slice(0, 100) || "Document";
    const taken = new Set(this.list().flatMap((m) => (m.id === own ? [] : [m.name.toLowerCase()])));
    for (let n = 1; ; n++) {
      const tried = n === 1 ? name : `${name} ${n}`;
      if (!taken.has(tried.toLowerCase())) return tried;
    }
  }

  document(id: string): Document {
    const known = this.open.get(id);
    if (known) return known;
    const meta = this.list().find((m) => m.id === id);
    if (!meta) throw new Error("There is no such document. It may have been deleted.");
    const loaded = new Document(join(this.folder, id), meta, this);
    this.open.set(id, loaded);
    // the text is read again when needed; what is open or can still be undone stays
    for (const [other, { clients }] of this.open) if (this.open.size > 50 && other !== id && !clients.size) this.open.delete(other);
    return loaded;
  }

  /** By id or by name, as an agent gives it. */
  find(idOrName: string): Document {
    const all = this.list();
    const wanted = String(idOrName ?? "").trim().toLowerCase();
    const found = all.find((m) => m.id === wanted) ?? all.find((m) => m.name.toLowerCase() === wanted);
    if (found) return this.document(found.id);
    throw new Error(`There is no document "${idOrName}". ${all.length ? `The documents are: ${all.slice(0, 30).map((m) => `${m.name} (${m.id})`).join(", ")}.` : "There are none yet; make one with create_document."}`);
  }

  withPicture = (name: string) => this.list().map(({ id }) => join(this.folder, id, "pictures", name)).find((path) => existsSync(path));

  create({ name, kind, format, source, style }: { name: string; kind: Kind; format: Format } & Text): Document {
    if (`${source}${style}`.replace(INLINE, "").length > MOST) throw new Error("A document can be up to 10 MB without its pictures.");
    const id = `doc_${Array.from(randomBytes(10), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("")}`;
    const now = new Date().toISOString();
    const meta: Meta = { id, name: this.freeName(name), kind, format, created: now, updated: now };
    const folder = join(this.folder, id);
    mkdirSync(folder, { recursive: true });
    write(join(folder, "source"), source);
    write(join(folder, "style.css"), style);
    write(join(folder, "meta.json"), JSON.stringify(meta));
    this.list(); // what else is there, before this one counts as read
    this.metas.set(id, meta);
    return this.document(id);
  }

  rename(id: string, name: string): Document {
    const it = this.document(id);
    it.meta.name = this.freeName(name, id);
    it.changed();
    return it;
  }

  /** Moved aside, not erased. */
  remove(id: string) {
    this.document(id).tell({ type: "deleted" });
    this.open.delete(id);
    mkdirSync(join(this.folder, "deleted"), { recursive: true });
    renameSync(join(this.folder, id), join(this.folder, "deleted", `${id}-${Date.now()}`));
    this.metas.delete(id);
  }
}

const shelves = new Map<Space, Shelf>();
export function shelfOf(space: Space): Shelf {
  let shelf = shelves.get(space);
  if (!shelf) shelves.set(space, (shelf = new Shelf(space)));
  return shelf;
}
