import { marked } from "marked";

/**
 * Which part of the source each element on the screen came from. Every element gets the place of its
 * start tag as data-at. With that, what you type changes only those words in the source, and what you
 * point at can be told to an agent as it is written there.
 */
interface Part {
  /** where its start tag ends */
  inner: number;
  end: number;
}

/** Each part goes up to the end when its own end is missing, so that a broken file isn't searched again and again (shared/slides.ts). */
const TAGS = /<!--[\s\S]*?(?:-->|$)|<(style|script|textarea|title)\b(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^"'>])*(?:>|$)[\s\S]*?(?:<\/\1\s*>|$)|<(\/?)([a-z][\w:-]*)(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^"'>])*(?:>|$)/gi;
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "&nbsp;");
/** What typing may add; anything else becomes its text. */
const NEW = /^(?:p|div|br|b|strong|i|em|u|s|sub|sup|a|ul|ol|li|h[1-6]|blockquote|pre|code)$/;

export class Marks {
  readonly source: string;
  private readonly parts = new Map<number, Part>();
  /** changed on the screen since it was shown; what isn't in here is still as in the source */
  private readonly dirty = new Set<Node>();
  /** the start tags of what you moved */
  private readonly tags = new Map<Element, string>();

  constructor(source: string) {
    this.source = source;
  }

  /** The same HTML, with the places in it. */
  html(): string {
    const open: { name: string; at: number; inner: number }[] = [];
    let drawing = 0;
    const close = (to: number, end: number, own: number) => {
      while (open.length > to) {
        const { name, at, inner } = open.pop()!;
        if (name === "svg") drawing--;
        this.parts.set(at, { inner, end: open.length === to ? own : end });
      }
    };
    const out = this.source.replace(TAGS, (all: string, whole: string | undefined, closing: string | undefined, name: string | undefined, at: number) => {
      if (whole) {
        this.parts.set(at, { inner: at + all.length, end: at + all.length });
        return `<${whole} data-at="${at}"${all.slice(1 + whole.length)}`;
      }
      // a browser drops a tag that never ends
      if (!name || !all.endsWith(">")) return all;
      const end = at + all.length;
      const tag = name.toLowerCase();
      if (closing) {
        const found = open.findLastIndex((o) => o.name === tag);
        if (found >= 0) close(found, at, end);
        return all;
      }
      if (VOID.test(tag) || (drawing && all.endsWith("/>"))) this.parts.set(at, { inner: end, end });
      else {
        if (tag === "svg") drawing++;
        open.push({ name: tag, at, inner: end });
      }
      return `<${name} data-at="${at}"${all.slice(1 + name.length)}`;
    });
    close(0, this.source.length, this.source.length);
    return out;
  }

  /** Markdown: only whole blocks have a place. `from` is where this piece begins in the source. */
  markdown(piece: string, from: number): string {
    let at = from;
    let html = "";
    for (const token of marked.lexer(piece)) {
      const start = at;
      at += token.raw.length;
      this.parts.set(start, { inner: start, end: start + token.raw.trimEnd().length });
      html += marked.parser([token]).replace(/^(\s*<[a-z][\w-]*)/i, `$1 data-at="${start}"`);
    }
    return html;
  }

  /** What the browser made of it decides where an element that was never closed ends. */
  check(parsed: Document) {
    const seen = new Set<string>();
    for (const el of parsed.querySelectorAll("*")) {
      const at = el.getAttribute("data-at");
      if (at === null || !/^\d+$/.test(at) || seen.has(at)) {
        // made by the browser, such as a tbody that isn't written down
        el.setAttribute("data-at", "-");
        continue;
      }
      seen.add(at);
      const part = this.parts.get(Number(at));
      let next: Element | null = el;
      while (next && !next.nextElementSibling) next = next.parentElement;
      const after = Number(next?.nextElementSibling?.getAttribute("data-at") ?? Number.NaN);
      if (part && after < part.end && after >= part.inner) part.end = after;
    }
  }

  private partOf(el: Element): (Part & { at: number }) | undefined {
    const at = Number(el.getAttribute("data-at") || Number.NaN);
    const part = this.parts.get(at);
    return part && { at, ...part };
  }

  changed(records: MutationRecord[]) {
    for (const { target, addedNodes } of records) {
      for (let up: Node | null = target; up && !this.dirty.has(up); up = up.parentNode) this.dirty.add(up);
      for (const added of addedNodes) {
        for (let up: Node | null = added; up && !this.dirty.has(up); up = up.parentNode) this.dirty.add(up);
        if (added.nodeType === 1) for (const el of (added as Element).querySelectorAll("*")) this.dirty.add(el);
      }
    }
  }
  /** Writes these into an element's own style, and leaves the rest of its start tag as it is. */
  restyle(el: Element, look: Record<string, string>) {
    const part = this.partOf(el);
    if (!part) return;
    const tag = this.tags.get(el) ?? this.source.slice(part.at, part.inner);
    let found = false;
    const styled = (old: string) => Object.entries(look).reduce((css, [name, value]) => {
      const own = new RegExp(`(^|;)(\\s*)${name}\\s*:[^;]*`, "i");
      return own.test(css) ? css.replace(own, `$1$2${name}: ${value}`) : `${css.trim() && `${css.trim().replace(/;$/, "")}; `}${name}: ${value}`;
    }, old);
    let next = tag.replace(/\s([^\s=>"'/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g, (all, name: string, value: string | undefined) => {
      if (found || name.toLowerCase() !== "style" || !value) return all;
      found = true;
      const quote = /^["']/.exec(value)?.[0] ?? "";
      return ` style=${quote || '"'}${styled(quote ? value.slice(1, -1) : value)}${quote || '"'}`;
    });
    if (!found) next = tag.replace(/^<[^\s/>]+/, (name) => `${name} style="${styled("")}"`);
    this.tags.set(el, next);
    for (let up: Node | null = el; up && !this.dirty.has(up); up = up.parentNode) this.dirty.add(up);
  }
  isChanged = (node: Node) => this.dirty.has(node);

  /** A node as source text: word for word as it was, unless it changed. */
  print(node: Node): string {
    if (node.nodeType === 3) return escaped(node.nodeValue ?? "");
    if (node.nodeType === 8) {
      // stands for something that isn't shown, such as a script
      const at = Number(/^at:(\d+)$/.exec(node.nodeValue ?? "")?.[1] ?? Number.NaN);
      const part = this.parts.get(at);
      return part ? this.source.slice(at, part.end) : `<!--${node.nodeValue}-->`;
    }
    if (node.nodeType !== 1) return "";
    const el = node as Element;
    const inside = () => this.inside(el);
    if (el.getAttribute("data-at") === "-") return inside();
    const name = el.localName;
    const part = this.partOf(el);
    if (!part) {
      if (name === "br") return "<br>";
      if (!NEW.test(name)) return inside();
      const href = name === "a" ? el.getAttribute("href") : null;
      return `<${name}${href && /^(?:https?:|mailto:|#)/i.test(href) ? ` href="${escaped(href).replace(/"/g, "&quot;")}"` : ""}>${inside()}</${name}>`;
    }
    const tag = this.tags.get(el) ?? this.source.slice(part.at, part.inner);
    if (!this.dirty.has(el) || el.hasAttribute("data-whole") || name === "svg" || name === "img") return tag + this.source.slice(part.inner, part.end);
    return VOID.test(name) ? tag : `${tag}${inside()}</${name}>`;
  }
  inside = (el: Element) => [...el.childNodes].map((child) => this.print(child)).join("");

  /** As it is written in the source; an element without a place of its own is told by what it is in. */
  excerpt(el: Element): string {
    for (let up: Element | null = el; up; up = up.parentElement) {
      const part = this.partOf(up);
      // Markdown has no end tags to print
      if (part) return part.inner === part.at ? this.source.slice(part.at, part.end) : this.print(up);
    }
    return "";
  }

  /** Where the text of a page begins and ends, between whatever comes before and after it. */
  bodyOf(parsed: Document): [number, number] {
    const own = this.partOf(parsed.body);
    if (own) return [own.inner, /<\/body\s*>$/i.exec(this.source.slice(own.inner, own.end)) ? this.source.lastIndexOf("</", own.end - 1) : own.end];
    let from = Math.max(0, ...[parsed.documentElement, ...parsed.head.children].map((el) => {
      const part = this.partOf(el);
      return !part ? 0 : el === parsed.documentElement ? part.inner : part.end;
    }));
    const rest = /^\s*(?:<!doctype[^>]*>\s*)?(?:<\/head\s*>)?/i.exec(this.source.slice(from));
    from += rest ? rest[0].length : 0;
    const end = this.source.search(/<\/(?:body|html)\s*>\s*$/i);
    return [from, end < 0 ? this.source.length : end];
  }
  placeOf(el: Element): [number, number] | undefined {
    const part = this.partOf(el);
    return part && [part.at, part.end];
  }
}

export interface Patch {
  from: number;
  old: string;
  text: string;
}
/** With enough text around it to be the only such place, so it is found again after another one changed. */
export function difference(old: string, now: string): Patch | undefined {
  if (old === now) return;
  const most = Math.min(old.length, now.length);
  let start = 0;
  while (start < most && old[start] === now[start]) start++;
  let end = 0;
  while (end < most - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  for (let around = 40; ; around *= 4) {
    const from = Math.max(0, start - around);
    const after = Math.max(0, end - around);
    const part = old.slice(from, old.length - after);
    if ((!from && !after) || old.indexOf(part) === old.lastIndexOf(part)) return { from, old: part, text: now.slice(from, now.length - after) };
  }
}
