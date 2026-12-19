import { marked } from "marked";
import { split } from "../shared/slides.ts";
import { type Format, HEIGHT, type Kind, WIDTH } from "../shared/tools.ts";
import { Marks } from "./marks.ts";

/**
 * How a document becomes a page. The viewer, the PDF, the .html file and the PowerPoint file all
 * start from what `mount` makes of it, so they look the same.
 *
 * A document is somebody else's HTML: its scripts are taken out, its frame runs none, and its policy
 * lets it load nothing from anywhere.
 */
export interface Source {
  kind: Kind;
  format: Format;
  source: string;
  style: string;
  /** what each picture:… in it stands for, as a data: address */
  pictures?: ReadonlyMap<string, string>;
}
export const PICTURE = /\bpicture:([0-9a-f]{12})\b/g;

/** Between two slides. */
export const GAP = 24;
export const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** What a document looks like before its own style. Everything here is easy to overrule. */
const LOOK = `
:root { --accent: #1f5fbf; --text: #1b2430; --soft: #5b6673; --page: #ffffff; --panel: #f2f4f7; --line: #d8dde4; --font: "Segoe UI", system-ui, sans-serif; color-scheme: light }
* { box-sizing: border-box }
body { margin: 0; background: var(--page); color: var(--text); font: 24px/1.4 var(--font); overflow-wrap: break-word }
h1, h2, h3, h4, h5, h6, p, ul, ol, dl, dd, figure, blockquote, pre, table { margin: 0 }
h1, h2, h3, h4, h5, h6 { line-height: 1.15; font-weight: 700; text-wrap: balance }
h1 { font-size: 60px } h2 { font-size: 44px } h3 { font-size: 28px } h4, h5, h6 { font-size: 24px }
ul, ol { padding-left: 32px } li + li, li > ul, li > ol { margin-top: 10px }
a { color: var(--accent) }
img, svg { max-width: 100% } img { max-height: 100%; object-fit: contain }
table { width: 100%; border-collapse: collapse; font-size: 20px }
th, td { padding: 10px 14px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top }
th { color: var(--soft); font-weight: 600; border-bottom: 2px solid var(--accent) }
code { font-family: Consolas, monospace; font-size: .9em } :not(pre) > code { padding: 1px 6px; border-radius: 5px; background: var(--panel) }
pre { padding: 20px 24px; border-radius: 10px; background: var(--panel); font-size: 18px; line-height: 1.45; white-space: pre-wrap }
blockquote { padding-left: 24px; border-left: 5px solid var(--accent); color: var(--soft) }
hr { width: 100%; margin: 0; border: 0; border-top: 1px solid var(--line) }
.columns { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 32px }
.card { padding: 28px; border-radius: 12px; background: var(--panel) }
.big { color: var(--accent); font-size: 72px; font-weight: 700; line-height: 1.1 }
.missing { display: inline-flex; align-items: center; justify-content: center; min-width: 120px; min-height: 60px; padding: 8px 14px; border: 1px dashed var(--line); color: var(--soft); font-size: 14px }
`;
const SLIDES = `
:where(section[data-slide]) { display: flex; flex-direction: column; gap: 24px; padding: 64px }
:where(section[data-slide].cover) { justify-content: center; background: var(--accent); color: #fff }
.cover :is(h1, h2) { font-size: 68px } .cover p { font-size: 28px } .cover a { color: inherit }
section[data-slide] > [data-placed] { position: absolute; max-width: none }
:where(section[data-slide]:not([data-exact]) > [data-placed]:has(> :is(h1, h2, h3, h4, p, ul, ol, div, table, blockquote, pre))) { display: flex; flex-direction: column; gap: 12px }
:where(section[data-exact] > [data-placed] > svg[viewBox]) { width: 100%; height: 100% }
:where(section[data-slide]:not([data-exact]) > [data-placed] > :is(svg, img):only-child) { display: block; width: 100%; height: 100%; min-height: 0 }
`;
const PAGE = `
body { max-width: 860px; margin: 0 auto; padding: 56px 48px 80px; font-size: 16px; line-height: 1.6 }
body > * + * { margin-top: 16px } body > :is(h2, h3) { margin-top: 32px } body > :is(h2, h3) + * { margin-top: 10px }
h1 { font-size: 34px } h2 { font-size: 24px } h3 { font-size: 19px } h4, h5, h6 { font-size: 16px }
ul, ol { padding-left: 24px } li + li, li > ul, li > ol { margin-top: 4px }
table, pre { font-size: 14px } th, td { padding: 7px 10px } pre { padding: 14px 16px } .card { padding: 20px } .big { font-size: 44px } .columns { gap: 20px }
section { margin-top: 24px }
`;
/** A slide stays a slide, whatever the document's own style says. */
const FIXED = `
* { print-color-adjust: exact !important; -webkit-print-color-adjust: exact !important }
aside.notes { display: none !important }
[data-around] { display: contents !important }
html { margin: 0 !important; padding: 0 !important; overflow: visible !important; height: auto !important }
body { display: block !important; position: static !important; width: ${WIDTH}px !important; max-width: none !important; min-height: 0 !important; height: auto !important; margin: 0 auto !important; padding: 0 !important; border: 0 !important; overflow: visible !important; transform: none !important }
body[data-ready] { background: none !important }
section[data-slide] { position: relative !important; inset: auto !important; float: none !important; transform: none !important; opacity: 1 !important; visibility: visible !important; width: ${WIDTH}px !important; min-width: 0 !important; max-width: none !important; height: ${HEIGHT}px !important; min-height: 0 !important; max-height: none !important; margin: 0 0 ${GAP}px !important; overflow: hidden !important; contain: layout paint; animation: none !important; transition: none !important }
`;
const PLAIN = `
* { print-color-adjust: exact !important; -webkit-print-color-adjust: exact !important }
aside.notes { display: none !important }
`;

/** A slide is not a window, so shares of the window become pixels. */
const inPixels = (css: string) =>
  css.replace(/url\([^)]*\)|(-?\d*\.?\d+)([sld]?v(?:w|h|min|max))\b/gi, (all, n: string | undefined, unit: string) => n === undefined ? all : `${Math.round(Number(n) * (/w$|max$/i.test(unit) ? WIDTH : HEIGHT)) / 100}px`);

export interface Built {
  kind: Kind;
  format: Format;
  css: string;
  body: HTMLElement;
  /** only when asked for: where everything is in the source, and where the text of a page is */
  marks?: Marks;
  region?: [number, number];
}

const UNWANTED = "script, noscript, iframe, frame, frameset, object, embed, applet, base, meta, link, template, title, audio, video, dialog, portal, animate, set, animateMotion, animateTransform, discard";
const DROPPED = new Set(["srcset", "srcdoc", "ping", "action", "formaction", "background", "autofocus", "xlink:href"]);

export function build({ kind, format, source, style, pictures }: Source, marking = false): Built {
  const deck = kind === "presentation";
  const marks = marking ? new Marks(source) : undefined;
  let from = 0;
  const markdown = (text: string) => {
    from = source.indexOf(text, from);
    const html = marks ? marks.markdown(text, from) : marked.parse(text, { async: false });
    from += text.length;
    return html;
  };
  const html = format === "html" ? (marks?.html() ?? source) : deck ? split(format, source).slides.map((slide) => `<section>\n${markdown(slide)}\n</section>`).join("\n") : markdown(source);
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const { body } = parsed;
  marks?.check(parsed);
  const region = deck || format === "markdown" ? undefined : marks?.bodyOf(parsed);
  /** Typing next to it must not lose what isn't shown. */
  const leave = (el: Element) => {
    const at = el.getAttribute("data-at");
    if (at && at !== "-" && body.contains(el)) el.replaceWith(parsed.createComment(`at:${at}`));
    else el.remove();
  };
  const withPictures = (text: string) => text.replace(PICTURE, (all, name: string) => pictures?.get(name) ?? all);

  const own: string[] = [];
  for (const el of parsed.querySelectorAll("style")) {
    own.push(el.textContent);
    leave(el);
  }
  for (const el of parsed.querySelectorAll(UNWANTED)) if (parsed.contains(el)) leave(el);
  for (const el of parsed.querySelectorAll("*")) {
    const link = el.getAttribute("href") ?? el.getAttribute("xlink:href");
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || DROPPED.has(name.toLowerCase())) el.removeAttribute(name);
      else if (name === "style") el.setAttribute(name, withPictures(deck ? inPixels(value) : value));
      else if (value.startsWith("picture:")) el.setAttribute(name, withPictures(value));
    }
    if (el.localName === "a") {
      if (link && /^(?:https?:|mailto:)/i.test(link)) {
        el.setAttribute("href", link);
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      } else if (!link?.startsWith("#")) el.removeAttribute("href");
    } else if (link && /^(?:#|data:image\/|picture:)/.test(link)) el.setAttribute("href", withPictures(link)); // <use> and <image> in a drawing
    if (el.localName === "img" && !(pictures ? /^data:image\//i : /^(?:data:image\/|picture:)/i).test(el.getAttribute("src") ?? "")) {
      const missing = parsed.createElement("span");
      missing.className = "missing";
      if (marks) {
        for (const [name, value] of [["data-at", el.getAttribute("data-at") ?? "-"], ["data-whole", ""], ["contenteditable", "false"]]) missing.setAttribute(name!, value!);
      }
      missing.textContent = el.getAttribute("alt") || "Picture not included";
      el.replaceWith(missing);
    }
  }

  if (deck) {
    const slides = [...body.querySelectorAll("section")].filter((el) => !el.parentElement!.closest("section"));
    if (!slides.length) {
      const only = parsed.createElement("section");
      only.append(...body.childNodes);
      body.append(only);
      slides.push(only);
    }
    const around = new Set<Element>();
    for (const slide of slides) {
      slide.setAttribute("data-slide", "");
      for (const child of slide.children) if (isPlaced(child)) child.setAttribute("data-placed", "");
      for (let up = slide.parentElement!; up !== body; up = up.parentElement!) around.add(up);
    }
    // buttons and counters that the document had for going through its slides
    for (const el of [body, ...around]) {
      if (el !== body) el.setAttribute("data-around", "");
      for (const child of [...el.childNodes]) if (!(child instanceof Element) || !(child.hasAttribute("data-slide") || around.has(child))) child.remove();
    }
    const first = slides[0]!;
    if (format === "markdown" && first.querySelector("h1") && !first.querySelector("h2, ul, ol, table")) first.classList.add("cover");
  }
  const its = [...own, style]
    .join("\n")
    .replace(/<\/?style[^>]*>/gi, "")
    .replace(/<\//g, "<\\/"); // it must not end the <style> it is put into
  return { kind, format, css: `${LOOK}${deck ? SLIDES : PAGE}\n${withPictures(deck ? inPixels(its) : its)}\n${deck ? FIXED : PLAIN}`, body, ...(marks && { marks }), ...(region && { region }) };
}

/** A Markdown document as HTML, for when you type in it. */
export function asHtml(source: Source): string {
  const { body } = build({ kind: source.kind, format: source.format, source: source.source, style: source.style });
  for (const el of body.querySelectorAll("[data-slide]")) el.removeAttribute("data-slide");
  return body.innerHTML.trim();
}

/** The frame's empty page. Scripts are off in it, so whatever happens there is done from here. */
export const SHELL = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style></style></head><body></body></html>`;
/** No scripts; a link opens a tab of its own. */
export const SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

/** A box: a thing on a slide with a place and a size of its own. The others flow below each other. */
const isPlaced = (el: Element) => {
  const { left, top, width } = (el as HTMLElement).style ?? {};
  return Boolean(left && top && width) && !el.matches("aside.notes");
};
export const boxesOf = (slide: Element) => [...slide.children].filter((el): el is HTMLElement => el.hasAttribute("data-placed"));

export const slidesIn = (page: Document) => [...page.querySelectorAll<HTMLElement>("section[data-slide]")];

/** Puts a document into a frame, or a newer version of it into the same one, without it flashing. */
export function mount(page: Document, built: Built) {
  const { body } = page;
  page.querySelector("style")!.textContent = built.css;
  for (const { name } of [...body.attributes]) body.removeAttribute(name);
  for (const { name, value } of [...built.body.attributes]) body.setAttribute(name, value);
  body.replaceChildren(...[...built.body.childNodes].map((node) => page.importNode(node, true)));
  if (built.kind === "page") return;

  // the body's background belongs to each slide, not to the space between them
  const view = page.defaultView!;
  const { backgroundColor, backgroundImage, backgroundSize, backgroundPosition, backgroundRepeat } = view.getComputedStyle(body);
  for (const slide of slidesIn(page)) {
    const style = view.getComputedStyle(slide);
    // the script that would have shown it is gone
    if (style.display === "none") slide.style.setProperty("display", "flex", "important");
    if (/^rgba\(.*, 0\)$|^transparent$/.test(style.backgroundColor) && style.backgroundImage === "none") Object.assign(slide.style, { backgroundColor, backgroundImage, backgroundSize, backgroundPosition, backgroundRepeat });
    for (const label of slide.querySelectorAll<HTMLElement>(":not([data-exact]) > [data-placed] > :is(span, a, b, strong, em, small, code)")) {
      // a label is as wide as its words, where the box would stretch it
      const box = view.getComputedStyle(label.parentElement!);
      if (box.display === "flex" && box.flexDirection === "column" && box.alignItems === "normal" && view.getComputedStyle(label).alignSelf === "auto") label.style.alignSelf = { center: "center", right: "flex-end", end: "flex-end" }[box.textAlign] ?? "flex-start";
    }
    fit(slide);
  }
  body.setAttribute("data-ready", "");
}

/**
 * Text that runs over the edge would be cut off, so the slide gets more room and is drawn smaller.
 * Not where things have their own places: there the layout is what somebody made it.
 */
export function fit(slide: HTMLElement) {
  if (slide.hasAttribute("data-exact") || boxesOf(slide).length) return;
  const page = slide.ownerDocument;
  const over = () => {
    const edge = slide.getBoundingClientRect();
    const walker = page.createTreeWalker(slide, 5); // elements and text
    const range = page.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 3 ? !node.nodeValue!.trim() : !/^(?:table|img)$/i.test(node.nodeName)) continue;
      range.selectNode(node);
      const at = range.getBoundingClientRect();
      if (at.width && at.height && (at.bottom > edge.bottom - 8 || at.right > edge.right + 1 || at.top < edge.top - 1)) return true;
    }
    return false;
  };
  for (let zoom = 1; zoom > 0.5 && over(); ) {
    zoom = Math.round((zoom - 0.05) * 100) / 100;
    slide.style.setProperty("zoom", String(zoom), "important");
    slide.style.setProperty("width", `${WIDTH / zoom}px`, "important");
    slide.style.setProperty("height", `${HEIGHT / zoom}px`, "important");
    slide.style.setProperty("margin-bottom", `${GAP / zoom}px`, "important");
  }
}

/** The document in a frame nobody sees, to make a file from. */
export async function unseen<T>(source: Source, work: (page: Document) => Promise<T> | T): Promise<T> {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.style.cssText = `position: fixed; left: -99999px; top: 0; width: ${WIDTH}px; height: ${HEIGHT}px; border: 0`;
  frame.srcdoc = SHELL;
  const loaded = new Promise((done) => frame.addEventListener("load", done, { once: true }));
  document.body.append(frame);
  try {
    await loaded;
    const page = frame.contentDocument!;
    mount(page, build(source));
    await Promise.all([page.fonts.ready, ...[...page.images].map((img) => img.decode().catch(() => {}))]);
    return await work(page);
  } finally {
    frame.remove();
  }
}
