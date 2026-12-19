import { slidesIn } from "./render.ts";

/**
 * Pointing at things. While it is on, what is under the mouse gets a frame with its name, and a click
 * hands it over, so that you can say "make this bigger" to an agent.
 */
const KINDS: Record<string, string> = { p: "text", li: "list item", ul: "list", ol: "list", dl: "list", table: "table", tr: "row", td: "cell", th: "cell", img: "picture", svg: "drawing", blockquote: "quote", pre: "code" };
const PARTS = /^(?:thead|tbody|tfoot|colgroup|col|caption|br|html|g|defs|tspan)$/;
/** A part of a text, which belongs to the text around it. */
const inline = (el: Element) => {
  if (el.matches("img, svg, .missing") || el.closest("svg")) return false;
  return /^(?:inline|contents|ruby)/.test(el.ownerDocument.defaultView!.getComputedStyle(el).display) && el.localName !== "section";
};

function kindOf(el: Element): string {
  if (el.matches(".missing")) return "picture";
  if (/^h[1-6]$/.test(el.localName)) return "heading";
  if (el.closest("svg") && el.localName !== "svg") return el.localName === "text" ? "label" : "shape";
  const known = KINDS[el.localName];
  if (known) return known;
  const view = el.ownerDocument.defaultView!;
  const alone = [...el.children].every((child) => /^inline/.test(view.getComputedStyle(child).display));
  return alone && el.textContent?.trim() ? "text" : "box";
}

const wordsOf = (el: Element) => {
  const text = (el.localName === "img" ? (el.getAttribute("alt") ?? "") : (el.textContent ?? "")).replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
  return text.length > 48 ? `${text.slice(0, 45).trimEnd()}…` : text;
};

/** "slide 3, heading “Results”" */
export function nameOf(el: Element): string {
  const slide = el.closest("section[data-slide]");
  const where = slide ? `slide ${slidesIn(el.ownerDocument).indexOf(slide as HTMLElement) + 1}` : "";
  if (el === slide) return where;
  const kind = kindOf(el);
  const words = wordsOf(el);
  const same = [...(slide ?? el.ownerDocument.body).querySelectorAll("*")].filter((other) => !PARTS.test(other.localName) && !inline(other) && kindOf(other) === kind);
  const number = same.length > 1 && (!words || same.filter((other) => wordsOf(other) === words).length > 1) ? ` ${same.indexOf(el) + 1}` : "";
  return `${where && `${where}, `}${kind}${number}${words && ` “${words}”`}`;
}

const COLOR = "#2f7bf6";

export class Picker {
  private readonly ended = new AbortController();
  private readonly frame: HTMLElement;
  private readonly tag: HTMLElement;
  private readonly kept: HTMLElement[] = [];
  private now: Element | undefined;

  private readonly page: Document;
  private readonly onPick: (el: Element, name: string) => void;
  /** how large the frame is drawn, so the label always has the same size */
  private readonly scale: () => number;
  constructor(page: Document, scale: () => number, onPick: (el: Element, name: string) => void, onEnd: () => void) {
    this.page = page;
    this.scale = scale;
    this.onPick = onPick;
    this.frame = this.box("rgb(47 123 246 / 14%)");
    this.tag = this.element(`padding: 2px 6px; border-radius: 4px; background: ${COLOR}; color: #fff; font: 500 12px/16px "Segoe UI", system-ui, sans-serif; white-space: nowrap; transform-origin: 0 0`);
    const on = <K extends keyof DocumentEventMap>(type: K, work: (e: DocumentEventMap[K]) => void) => page.addEventListener(type, work, { signal: this.ended.signal, capture: true });
    on("pointermove", (e) => this.over(e));
    on("pointerdown", (e) => e.preventDefault());
    on("mousedown", (e) => e.preventDefault());
    page.documentElement.addEventListener("pointerleave", () => this.hide(), { signal: this.ended.signal });
    on("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.over(e);
      if (!this.now) return;
      const keep = this.box("transparent");
      this.place(keep, this.now);
      this.kept.push(keep);
      this.onPick(this.now, nameOf(this.now));
    });
    for (const target of [page, document]) target.addEventListener("keydown", (e) => (e as KeyboardEvent).key === "Escape" && onEnd(), { signal: this.ended.signal });
  }
  end() {
    this.ended.abort();
    for (const el of [this.frame, this.tag, ...this.kept]) el.remove();
  }
  /** The document has been replaced, and with it what the frames were around. */
  clear() {
    this.hide();
    for (const el of this.kept.splice(0)) el.remove();
  }
  private hide() {
    this.now = undefined;
    this.frame.style.setProperty("display", "none", "important");
    this.tag.style.setProperty("display", "none", "important");
  }

  /** Beside the body, so it is never taken for a part of the document. */
  private element(css: string) {
    const el = this.page.createElement("eve-mark");
    el.style.cssText = `all: initial; position: absolute; left: 0; top: 0; z-index: 2147483647; pointer-events: none; display: none; box-sizing: border-box; ${css}`.replace(/;|$/g, " !important;");
    this.page.documentElement.append(el);
    return el;
  }
  private box = (fill: string) => this.element(`border: 2px solid ${COLOR}; border-radius: 3px; background: ${fill}`);

  private place(box: HTMLElement, el: Element) {
    const { scrollX, scrollY } = this.page.defaultView!;
    const { left, top, width, height } = el.getBoundingClientRect();
    const set = { display: "block", left: `${left + scrollX}px`, top: `${top + scrollY}px`, width: `${width}px`, height: `${height}px`, "border-width": `${2 / this.scale()}px` };
    for (const [name, value] of Object.entries(set)) box.style.setProperty(name, value, "important");
  }

  private over(e: MouseEvent) {
    let el = this.page.elementFromPoint(e.clientX, e.clientY);
    const { body } = this.page;
    while (el && el !== body && (PARTS.test(el.localName) || inline(el))) el = el.parentElement;
    if (!el || el === body || !body.contains(el) || el.hasAttribute("data-around")) return this.hide();
    if (el === this.now) return;
    this.now = el;
    this.place(this.frame, el);
    this.tag.textContent = nameOf(el);
    const { scrollX, scrollY } = this.page.defaultView!;
    const { left, top } = el.getBoundingClientRect();
    const scale = this.scale();
    // above it, or inside when there is no room
    const up = top * scale > 24 ? top - 22 / scale : top + 4 / scale;
    for (const [name, value] of Object.entries({ display: "block", left: `${left + scrollX}px`, top: `${up + scrollY}px`, transform: `scale(${1 / scale})` })) this.tag.style.setProperty(name, value, "important");
  }
}
