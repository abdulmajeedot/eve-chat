import { difference, type Marks, type Patch } from "./marks.ts";
import { type Look, Mover } from "./move.ts";
import { type Built, fit, slidesIn } from "./render.ts";

/**
 * Typing in the document itself. The frame runs no scripts, so everything is done from out here: a
 * click puts the caret into a text, and what you type goes to the server as a small change of the
 * source. An agent can work on it at the same time.
 */
export interface Hooks {
  /** sends a change; it throws when the place isn't there any more */
  send: (patch: Patch) => Promise<unknown>;
  /** shows what the server has, whatever is on the screen */
  reload: () => void;
  /** you want to type in a Markdown document: it has to be HTML first */
  convert: () => Promise<unknown>;
  problem: (words: string) => void;
  /** how large the slides are drawn */
  scale: () => number;
  /** whether there is something to undo, and to do again */
  steps: (undo: boolean, redo: boolean) => void;
}

const WAIT = 400;
const LOOK = `
[contenteditable] { outline: none; cursor: text }
section [contenteditable]:focus { outline: 1px solid #4c8dff !important; outline-offset: 4px }
html:not([data-pointing], [data-moving]) [data-placed] { cursor: move }
html:not([data-pointing], [data-moving]) [data-placed]:hover { outline: 1px solid rgb(47 123 246 / 45%); outline-offset: 2px }
html:not([data-pointing], [data-moving]) [data-placed] :is(h1, h2, h3, h4, h5, h6, p, li, td, th, pre, blockquote) { cursor: text }
[data-pointing], [data-pointing] * { cursor: crosshair !important }
[data-moving], [data-moving] * { cursor: move !important; user-select: none !important }
`;
const BLOCKS = /^(?:P|H[1-6]|UL|OL|BLOCKQUOTE|PRE|BR)$/;
const SHORTCUTS: Record<string, string> = { b: "bold", i: "italic", u: "underline" };
const ALLOWED = /^(?:insertText|insertReplacementText|insertCompositionText|insertFromComposition|insertParagraph|insertLineBreak|delete|format(?:Bold|Italic|Underline|StrikeThrough|Superscript|Subscript|Remove))/;

const hasText = (el: Element) => Boolean(el.textContent?.trim());
const isBlock = (el: Element) => !/^(?:inline|contents|none|ruby)$/.test(el.ownerDocument.defaultView!.getComputedStyle(el).display);
/** Only texts below each other, so one caret can go through all of them. */
const isFlow = (el: Element) => el.childElementCount > 0 && [...el.children].every((child) => BLOCKS.test(child.tagName)) && [...el.childNodes].every((node) => node.nodeType !== 3 || !node.nodeValue!.trim());

interface Caret {
  host: number[];
  path: number[];
  offset: number;
}

export class Editor {
  private built: Built | undefined;
  private marks: Marks | undefined;
  /** what the server has, as far as this page knows */
  private sent = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending: Promise<void> = Promise.resolve();
  private readonly undone: Patch[] = [];
  private readonly done: Patch[] = [];
  private typing = false;
  private composing = false;
  private converting = false;
  private caret: Caret | undefined;
  private readonly mover: Mover;
  private selected: [number, number][] = [];
  private readonly watch: MutationObserver;
  private readonly ended = new AbortController();
  /** while you point at things, a click doesn't start typing */
  pointing = false;

  private readonly page: Document;
  private readonly hooks: Hooks;
  constructor(page: Document, hooks: Hooks) {
    this.page = page;
    this.hooks = hooks;
    const style = page.createElement("style");
    style.textContent = LOOK;
    page.head.append(style);
    page.execCommand("styleWithCSS", false, "false");
    page.execCommand("defaultParagraphSeparator", false, "p");
    this.mover = new Mover(page, {
      scale: () => hooks.scale(),
      write: (changes, now) => {
        for (const [el, look] of changes) this.restyle(el, look);
        this.changed();
        if (now) void this.save();
      },
      remove: (boxes) => {
        for (const el of boxes) el.remove();
        this.changed();
        void this.save();
      },
      notTyping: () => this.hostOf(page.activeElement)?.blur(),
    });
    this.watch = new MutationObserver((records) => this.marks?.changed(records));
    const on = <K extends keyof DocumentEventMap>(type: K, work: (e: DocumentEventMap[K]) => void) => page.addEventListener(type, work, { signal: this.ended.signal });
    on("pointerdown", (e) => this.press(e));
    on("click", (e) => this.click(e));
    on("focusout", () => setTimeout(() => this.left(), 0));
    on("keydown", (e) => this.key(e));
    on("beforeinput", (e) => this.before(e));
    on("input", () => this.changed());
    on("compositionstart", () => void (this.composing = true));
    on("compositionend", () => {
      this.composing = false;
      this.changed();
    });
    on("paste", (e) => {
      e.preventDefault();
      this.insert(e.clipboardData?.getData("text/plain") ?? "");
    });
  }

  end() {
    this.watch.disconnect();
    this.ended.abort();
    this.mover.end();
    void this.save();
  }

  /** The frame shows a document, or a newer version of it. */
  mounted(built: Built) {
    this.watch.disconnect();
    this.built = built;
    this.marks = built.marks;
    this.sent = built.marks?.source ?? "";
    this.typing = false;
    const { body } = this.page;
    this.watch.observe(body, { subtree: true, childList: true, characterData: true });
    this.point(this.pointing);
    this.mover.recall(this.pointing ? [] : this.selected);
    this.selected = [];
    if (this.caret) this.back(this.caret);
    this.caret = undefined;
  }
  point(on: boolean) {
    this.pointing = on;
    if (!this.built) return;
    if (on) {
      (this.page.activeElement as HTMLElement | null)?.blur();
      this.mover.select([]);
    }
    const { documentElement, body } = this.page;
    documentElement.toggleAttribute("data-pointing", on);
    if (this.built.kind === "page") {
      body.toggleAttribute("contenteditable", !on);
      body.spellcheck = false;
    }
  }

  /** The slides are drawn at another size now, and the handles on them stay as large as they are. */
  rescaled = () => this.mover.draw();

  /** Nothing typed is waiting to be sent. */
  get settled() {
    return !this.typing && !this.composing && !this.mover.busy;
  }
  /** The server has this source now. Does the screen show it already? */
  shows = (source: string) => source === this.sent;
  /** Called before a newer version replaces what is there. */
  leave() {
    this.selected = this.mover.remember();
    const selection = this.page.getSelection();
    const host = this.hostOf(selection?.focusNode ?? null);
    if (!host || !selection?.focusNode || !this.page.hasFocus()) return;
    this.caret = { host: this.pathOf(host), path: this.pathOf(selection.focusNode), offset: selection.focusOffset };
  }

  private hostOf = (node: Node | null) => (node?.nodeType === 1 ? (node as Element) : node?.parentElement)?.closest<HTMLElement>("[contenteditable]:not([contenteditable=false])") ?? null;
  private pathOf(node: Node): number[] {
    const path: number[] = [];
    for (let up: Node = node; up !== this.page.body && up.parentNode; up = up.parentNode) path.unshift([...up.parentNode.childNodes].indexOf(up as ChildNode));
    return path;
  }
  private at(path: number[]): Node | undefined {
    let node: Node | undefined = this.page.body;
    for (const i of path) node = node?.childNodes[i];
    return node;
  }
  private back({ host, path, offset }: Caret) {
    const el = this.at(host);
    const node = this.at(path);
    if (!node || !(el?.nodeType === 1) || this.pointing) return;
    this.host(el as HTMLElement);
    (el as HTMLElement).focus({ preventScroll: true });
    this.page.getSelection()?.collapse(node, Math.min(offset, node.nodeType === 3 ? node.nodeValue!.length : node.childNodes.length));
  }

  private host(el: HTMLElement) {
    if (this.built?.kind === "page") return;
    for (const other of this.page.querySelectorAll("[contenteditable]:not(.missing)")) if (other !== el) other.removeAttribute("contenteditable");
    el.contentEditable = "true";
    el.spellcheck = false;
  }
  /** The text you pressed on, or the whole list or box of texts that it is in. */
  private textAt(target: Element): HTMLElement | undefined {
    if (target.closest("svg, .missing, img")) return;
    let el: Element = target;
    while (!isBlock(el) && el.parentElement) el = el.parentElement;
    const slide = el.closest("section[data-slide]");
    if (!slide || el === slide || !slide.contains(el)) return;
    const list = el.closest("ul, ol");
    if (list) {
      el = list;
      for (let up = el.parentElement?.closest("ul, ol"); up && slide.contains(up); up = up.parentElement?.closest("ul, ol")) el = up;
    } else if (![...el.childNodes].some((node) => (node.nodeType === 3 && node.nodeValue!.trim()) || (node.nodeType === 1 && !isBlock(node as Element) && hasText(node as Element)) || node.nodeName === "BR"))
      // the space around other things
      return isFlow(el) && hasText(el) ? (el as HTMLElement) : /^(?:P|H[1-6]|TD|TH)$/.test(el.tagName) && !el.childElementCount ? (el as HTMLElement) : undefined;
    const box = el.parentElement!;
    return (box !== slide && isFlow(box) ? box : el) as HTMLElement;
  }

  private press(e: PointerEvent) {
    if (this.pointing || e.button) return;
    const target = e.target as Element;
    if (this.built?.kind === "page") return;
    const host = this.hostOf(target);
    const el = host ?? (target.localName === "eve-mark" ? undefined : this.textAt(target));
    if (this.built?.format === "html" && this.mover.press(e, Boolean(el), this.hostOf(this.page.activeElement))) {
      // the mouse would begin to select text
      this.page.addEventListener("mousedown", (down) => down.preventDefault(), { once: true, capture: true });
      if (this.hostOf(this.page.activeElement)) (this.page.activeElement as HTMLElement).blur();
      this.page.defaultView!.focus();
      return;
    }
    if (el && !host) this.host(el);
  }
  private click(e: MouseEvent) {
    const link = (e.target as Element).closest?.("a[href]");
    if (!link || this.pointing) return;
    // as in other editors, a plain click only puts the caret there
    e.preventDefault();
    const href = link.getAttribute("href")!;
    if (href.startsWith("#")) this.page.getElementById(href.slice(1))?.scrollIntoView();
    else if (e.ctrlKey || e.metaKey) window.open(href, "_blank", "noopener,noreferrer");
  }
  private left() {
    if (this.page.hasFocus() && this.hostOf(this.page.activeElement)) return;
    if (this.built?.kind === "presentation" && !this.page.hasFocus()) for (const el of this.page.querySelectorAll("[contenteditable]:not(.missing)")) el.removeAttribute("contenteditable");
    void this.save();
  }

  private key(e: KeyboardEvent) {
    const host = this.hostOf(this.page.activeElement);
    const letter = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (letter === "z" || letter === "y") {
        e.preventDefault();
        void this.undo(letter === "y" || e.shiftKey);
      } else if (letter === "s") {
        e.preventDefault();
        void this.save();
      } else if (host && SHORTCUTS[letter]) {
        e.preventDefault();
        if (this.ready(undefined)) this.page.execCommand(SHORTCUTS[letter]);
      }
      return;
    }
    if (!host && !this.pointing && this.mover.key(e)) return e.preventDefault();
    if (!host || host === this.page.body) return;
    if (e.key === "Escape") return host.blur();
    const selection = this.page.getSelection();
    if (e.key === "Backspace" && host.tagName === "P" && selection?.isCollapsed && this.atStart(host, selection)) {
      // into the text before it, which is its own box on a slide
      const last = host.previousElementSibling as HTMLElement | null;
      if (last?.tagName !== "P") return;
      e.preventDefault();
      if (!this.ready(undefined)) return;
      const node = last.lastChild;
      const offset = node?.nodeType === 3 ? node.nodeValue!.length : last.childNodes.length;
      if (hasText(host)) last.append(...host.childNodes);
      host.remove();
      this.host(last);
      last.focus();
      selection.collapse(node?.nodeType === 3 ? node : last, offset);
      this.changed();
    }
  }
  private atStart(host: Element, { focusNode, focusOffset }: Selection) {
    const range = this.page.createRange();
    range.selectNodeContents(host);
    range.setEnd(focusNode!, focusOffset);
    return !range.toString();
  }

  /** Markdown becomes HTML with the first letter you type, which is put in afterwards. */
  private ready(text: string | undefined): boolean {
    if (this.built?.format === "html") return true;
    if (!this.converting) {
      this.converting = true;
      void this.hooks
        .convert()
        .then(() => text && setTimeout(() => this.page.execCommand("insertText", false, text), 50))
        .catch((e: Error) => this.hooks.problem(e.message))
        .finally(() => (this.converting = false));
    }
    return false;
  }
  private before(e: InputEvent) {
    const host = this.hostOf(e.target as Node);
    if (!host) return;
    if (!ALLOWED.test(e.inputType)) return e.preventDefault();
    if (!this.ready(e.inputType === "insertText" ? (e.data ?? undefined) : undefined)) return e.preventDefault();
    if (e.inputType !== "insertParagraph" || host === this.page.body || isFlow(host) || /^[UO]L$/.test(host.tagName)) return;
    e.preventDefault();
    if (host.tagName === "P") this.split(host);
    else this.page.execCommand("insertLineBreak");
  }
  /** Enter in a paragraph that is its own box: the rest goes into a new one below. */
  private split(host: HTMLElement) {
    const selection = this.page.getSelection()!;
    selection.deleteFromDocument();
    const range = this.page.createRange();
    range.setStart(selection.focusNode!, selection.focusOffset);
    range.setEnd(host, host.childNodes.length);
    const next = host.cloneNode(false) as HTMLElement;
    next.removeAttribute("id");
    next.append(range.extractContents());
    for (const el of [host, next]) if (!el.textContent) el.replaceChildren(this.page.createElement("br"));
    host.after(next);
    this.host(next);
    next.focus();
    selection.collapse(next, 0);
    this.changed();
  }
  private insert(text: string) {
    if (!text || !this.hostOf(this.page.activeElement) || !this.ready(text)) return;
    const host = this.hostOf(this.page.activeElement)!;
    const flows = host === this.page.body || isFlow(host) || /^[UO]L$/.test(host.tagName);
    text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split(flows ? /\n+/ : "\n").forEach((line, i) => {
      if (i) this.page.execCommand(flows ? "insertParagraph" : "insertLineBreak");
      if (line) this.page.execCommand("insertText", false, line);
    });
  }

  private restyle(el: HTMLElement, look: Look) {
    this.marks?.restyle(el, look);
  }

  private changed() {
    this.typing = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), WAIT);
  }

  /** The whole source as it is on the screen. */
  private text(): string {
    const { marks, built, page } = this;
    if (!marks || !built || built.format !== "html") return this.sent;
    marks.changed(this.watch.takeRecords());
    const { source } = marks;
    if (built.region) {
      if (!marks.isChanged(page.body)) return source;
      const inside = marks.inside(page.body);
      // the space around it, which a browser drops
      const [from, to] = built.region;
      const old = source.slice(from, to);
      return source.slice(0, from) + /^\s*/.exec(old)![0] + inside.trim() + (old.trim() ? /\s*$/.exec(old)![0] : "") + source.slice(to);
    }
    let out = "";
    let at = 0;
    for (const slide of slidesIn(page)) {
      const place = marks.placeOf(slide);
      if (!place || !marks.isChanged(slide)) continue;
      out += source.slice(at, place[0]) + marks.print(slide);
      at = place[1];
    }
    return out + source.slice(at);
  }
  private keepInside() {
    if (this.built?.kind === "presentation") for (const slide of slidesIn(this.page)) if (this.marks?.isChanged(slide)) fit(slide);
    // a text that grew may have made its box larger
    if (this.mover.any && !this.mover.busy) this.mover.draw();
  }

  save(): Promise<void> {
    clearTimeout(this.timer);
    if (this.composing) return this.sending;
    return (this.sending = this.sending.then(async () => {
      if (!this.typing) return;
      const { marks } = this;
      const text = this.text();
      const patch = difference(this.sent, text);
      this.typing = false;
      if (!patch) return;
      try {
        await this.hooks.send(patch);
      } catch (e) {
        if (!("refused" in (e as object))) {
          // no connection: it is still on the screen
          this.typing = true;
          this.timer = setTimeout(() => void this.save(), 3000);
          return;
        }
        this.hooks.problem((e as Error).message);
        this.leave();
        this.hooks.reload();
        return;
      }
      if (marks !== this.marks) return;
      this.sent = text;
      this.done.push(patch);
      if (this.done.length > 200) this.done.shift();
      this.undone.length = 0;
      this.tell();
      this.keepInside();
    }));
  }

  private tell = () => this.hooks.steps(this.done.length > 0, this.undone.length > 0);

  /** Takes back your own last step, or does it again. */
  async undo(again: boolean) {
    await this.save();
    const patch = (again ? this.undone : this.done).pop();
    if (!patch) return;
    const back = { from: patch.from, old: patch.text, text: patch.old };
    try {
      await this.hooks.send(back);
      (again ? this.done : this.undone).push(back);
    } catch (e) {
      this.hooks.problem((e as Error).message);
    }
    this.tell();
  }

  /** An element as it is in the source. */
  excerpt = (el: Element) => {
    this.marks?.changed(this.watch.takeRecords());
    return this.marks?.excerpt(el) ?? "";
  };
}
