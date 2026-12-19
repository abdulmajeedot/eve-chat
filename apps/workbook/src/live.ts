import { init, Model } from "@ironcalc/workbook";
import { api } from "../shared/page.ts";
import { cellsName } from "../shared/tools.ts";

export interface Meta {
  id: string;
  name: string;
  updated: string;
  /** what its .xlsx had that isn't kept */
  lost?: string[];
}
type State = Meta & { epoch: string; rev: number; bytes: string };
type Event =
  | { type: "hello"; epoch: string; rev: number }
  | { type: "diff"; rev: number; diff: string; sheet?: number }
  | { type: "reset"; rev: number }
  | { type: "name"; name: string }
  | { type: "deleted" };

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** How the cells look that a highlight rule picks out. */
const looksOf = (model: Model) =>
  new Set(model.getWorksheetsProperties().flatMap((_, sheet) => model.getConditionalFormattingList(sheet).map(({ index, cf_rule }) => JSON.stringify([cf_rule.type, model.getDxfForConditionalFormatting(sheet, index)]))));

/** Somebody is halfway through typing in a cell, the formula bar or a dialog: redrawing would throw that away. */
const typing = () => {
  const at = document.activeElement;
  return at instanceof HTMLElement && at.matches("textarea, input") && at.closest("[data-grid]") !== null;
};

/** They are looking around themselves, so don't turn to another sheet under their hands. */
export let touched = 0;
for (const event of ["pointerdown", "keydown", "wheel"]) addEventListener(event, () => (touched = Date.now()), { passive: true, capture: true });

/**
 * One open workbook. The server has the true copy and decides the order of changes; this is a copy
 * that follows it. Changes made here go out as diffs, others come in as diffs. When both happened at
 * once the two copies can differ, so then this one is fetched again.
 */
export class Live {
  readonly id: string;
  model: Model | undefined;
  meta: Meta | undefined;
  status: "loading" | "live" | "offline" | "gone" = "loading";
  error: string | undefined;
  /** edits of yours that the server refused, and why */
  dropped: string | undefined;
  /** goes up when the grid must be drawn again */
  drawn = 0;
  /** what you picked, such as "Sheet1!A1:B2" */
  cells: string | undefined;

  private readonly client = crypto.randomUUID();
  private epoch = "";
  private rev = 0;
  /** what a flush returns when there is nothing in it */
  private empty = 1;
  private out: { diff: Uint8Array; base: number; whole?: true }[] = [];
  /** the looks of the highlight rules that the server knows */
  private looks = new Set<string>();
  private waiting: Event[] = [];
  private busy = false;
  private stale = true;
  /** after a failure, the time to try again */
  private notBefore = 0;
  private redraw = false;
  private view = "";
  /** a click that opened the workbook picks no cells */
  private opened = Infinity;
  private events: EventSource | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private again: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(id: string) {
    this.id = id;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.stop();
    };
  };
  snapshot = () => this.version;
  private tell() {
    this.version++;
    for (const listener of this.listeners) listener();
  }
  private set(status: Live["status"]) {
    if (this.status === status || this.status === "gone") return;
    this.status = status;
    this.tell();
  }

  /** Coming back to a tab keeps its model, and so its Undo, unless the server says something changed. */
  private start() {
    this.stale = !this.model;
    this.view = "";
    this.listen();
    this.timer = setInterval(() => void this.tick(), 150);
    addEventListener("pagehide", this.away);
    addEventListener("pageshow", this.back);
    void this.tick();
  }
  private listen = () => {
    this.events = new EventSource(`${import.meta.env.BASE_URL}api/workbooks/${this.id}/events?client=${this.client}`);
    this.events.onmessage = (e) => this.receive(JSON.parse(e.data as string) as Event);
    this.events.onerror = () => {
      if (this.model) this.set("offline");
      // it tries again by itself, but not after a refusal, such as an ended sign-in
      if (this.events?.readyState === EventSource.CLOSED) this.again = setTimeout(this.retry, 3000);
    };
  };
  private retry = async () => {
    const back = await api(`workbooks/${this.id}/summary`).then(
      () => true,
      () => false,
    );
    if (!this.listeners.size) return;
    if (back) this.listen();
    else this.again = setTimeout(this.retry, 3000);
  };
  private stop() {
    this.last();
    this.events?.close();
    clearInterval(this.timer);
    clearTimeout(this.again);
    removeEventListener("pagehide", this.away);
    removeEventListener("pageshow", this.back);
  }
  /** A page the browser keeps for its back button would keep its connection too, and there are only six. */
  private away = () => {
    this.last();
    this.events?.close();
  };
  private back = (e: PageTransitionEvent) => {
    if (e.persisted) this.listen();
  };
  /** The page goes away: send what was typed in the last moment. */
  private last = () => {
    this.collect();
    for (const change of this.out.splice(0)) void this.post(change, true).catch(() => {});
  };

  private post({ diff, base, whole }: Live["out"][number], keepalive = false) {
    return api<{ rev: number; stale: boolean; epoch: string }>(`workbooks/${this.id}/diffs?client=${this.client}&epoch=${this.epoch}&rev=${base}${whole ? "&whole" : ""}`, { method: "POST", body: diff as BodyInit, keepalive });
  }

  /** Takes what was changed here since the last time. */
  private collect() {
    const diff = this.model?.flushSendQueue();
    if (!this.model || !diff || diff.length <= this.empty) return;
    const looks = looksOf(this.model);
    // IronCalc's diff has a new highlight rule but not its colours, so then everything goes, this included
    if ([...looks].some((look) => !this.looks.has(look))) this.out = [{ diff: this.model.toBytes(), base: this.out[0]?.base ?? this.rev, whole: true }];
    else this.out.push({ diff, base: this.rev });
    this.looks = looks;
  }

  private async tick() {
    if (this.busy || this.status === "gone" || Date.now() < this.notBefore) return;
    this.collect();
    this.busy = true;
    try {
      while (this.out.length) await this.sendFirst();
      if (this.stale && !typing()) await this.fetch();
    } catch (error) {
      if (error instanceof Error && "refused" in error) {
        this.error = error.message;
        this.set("gone");
        this.tell();
      } else {
        this.notBefore = Date.now() + 2000;
        this.set("offline");
      }
    } finally {
      this.busy = false;
    }
    for (const event of this.waiting.splice(0)) this.receive(event);
    if (this.redraw && !typing()) {
      this.redraw = false;
      this.drawn++;
      this.tell();
    }
    this.report();
  }

  private async sendFirst() {
    const first = this.out[0]!;
    const { base } = first;
    try {
      const { rev, stale, epoch } = await this.post(first);
      this.out = this.out.filter((change) => change !== first);
      if (stale || epoch !== this.epoch) this.stale = true;
      else for (const later of this.out) if (later.base === base) later.base = rev;
      this.rev = rev;
      this.set("live");
    } catch (error) {
      if (!(error instanceof Error && "refused" in error)) throw error; // no connection: try again later
      // what came after it was made on top of it, so it can't go alone: the workbook is read again,
      // and you are told what was lost and why
      const lost = this.out.length;
      this.out = [];
      this.stale = true;
      this.dropped = `${lost === 1 ? "Your last change wasn't" : `Your last ${lost} changes weren't`} saved: ${error.message} The workbook now shows what was saved.`;
      this.tell();
    }
  }

  forgetDropped() {
    this.dropped = undefined;
    this.tell();
  }

  private receive(event: Event) {
    if (event.type === "name") {
      if (this.meta) this.meta = { ...this.meta, name: event.name };
      return this.tell();
    }
    if (event.type === "deleted") {
      this.error = "This workbook was deleted.";
      return this.set("gone");
    }
    if (this.busy) return void this.waiting.push(event);
    if (event.type === "hello") {
      if (this.model) this.set("live");
      if (event.epoch !== this.epoch || event.rev !== this.rev) this.stale = true;
      return;
    }
    if (event.type === "reset") {
      this.stale = true;
      return;
    }
    if (!this.model || this.stale || event.rev <= this.rev) return;
    this.collect(); // made before this one arrived, so it must say so
    if (event.rev !== this.rev + 1) {
      this.stale = true; // one is missing
      return;
    }
    try {
      this.model.applyExternalDiffs(bytesOf(event.diff));
      this.model.flushSendQueue();
    } catch {
      this.stale = true;
      return;
    }
    this.rev = event.rev;
    const sheets = this.model.getWorksheetsProperties().length;
    if (this.model.getSelectedSheet() >= sheets) this.model.setSelectedSheet(sheets - 1);
    else if (event.sheet !== undefined && event.sheet < sheets && Date.now() - touched > 8000) this.model.setSelectedSheet(event.sheet);
    this.redraw = true;
  }

  private async fetch() {
    await init();
    this.stale = false;
    const { epoch, rev, bytes, ...meta } = await api<State>(`workbooks/${this.id}/state`).catch((error: unknown) => {
      this.stale = true;
      throw error;
    });
    const before = this.model?.getSelectedView();
    this.collect(); // typed while it was on its way
    const model = Model.fromBytes(bytesOf(bytes), "en");
    this.empty = model.flushSendQueue().length;
    this.looks = looksOf(model);
    if (before && before.sheet < model.getWorksheetsProperties().length) {
      const [row, column, lastRow, lastColumn] = before.range;
      model.setSelectedSheet(before.sheet);
      model.setSelectedCell(before.row, before.column);
      model.setSelectedRange(row, column, lastRow, lastColumn);
      model.setTopLeftVisibleCell(before.top_row, before.left_column);
    }
    this.model = model;
    this.meta = meta;
    this.epoch = epoch;
    this.rev = rev;
    if (this.out.length) this.stale = true;
    this.drawn++;
    if (this.opened === Infinity) this.opened = Date.now();
    this.status = "live";
    this.tell();
  }

  /** The agents know what "this" is from the selection. */
  private report() {
    if (!this.model || this.status !== "live") return;
    const { sheet, range } = this.model.getSelectedView();
    const [a, b, c, d] = range;
    const block = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
    const picked = touched > this.opened;
    const cells = picked ? cellsName(this.model.getWorksheetsProperties()[sheet]!.name, block) : undefined;
    if (cells !== this.cells) {
      this.cells = cells;
      this.tell();
    }
    const view = JSON.stringify({ sheet, range: block, picked });
    if (view === this.view) return;
    this.view = view;
    void fetch(`${import.meta.env.BASE_URL}api/workbooks/${this.id}/view`, { method: "POST", headers: { "content-type": "application/json" }, body: view }).catch(() => {});
  }
}
