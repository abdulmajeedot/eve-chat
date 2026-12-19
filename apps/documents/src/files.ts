import { HEIGHT, WIDTH } from "../shared/tools.ts";
import { POLICY, type Source, unseen } from "./render.ts";

const escaped = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const PRINT_DECK = `@page { size: ${WIDTH}px ${HEIGHT}px; margin: 0 }
@media print { body { zoom: 1 !important } section[data-slide] { margin: 0 !important; break-after: page; break-inside: avoid } section[data-slide].last { break-after: auto } }`;
const PRINT_PAGE = `@page { size: A4; margin: 16mm 14mm }
@media print { body { max-width: none; padding: 0; font-size: 11pt } h1, h2, h3, h4 { break-after: avoid } tr, img, svg, .card, pre { break-inside: avoid } }`;

/** In the downloaded file: slides fill the window, and the arrow keys go through them. */
const PLAYER = `const slides = [...document.querySelectorAll("section[data-slide]")];
const size = () => { document.body.style.zoom = Math.min(document.documentElement.clientWidth / ${WIDTH}, innerHeight / ${HEIGHT}); };
const far = (slide) => Math.abs(slide.getBoundingClientRect().top);
const now = () => slides.reduce((best, slide, i) => (far(slide) < far(slides[best]) ? i : best), 0);
size();
addEventListener("resize", size);
addEventListener("keydown", (e) => {
  const by = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, " ": 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key];
  const to = e.key === "Home" ? 0 : e.key === "End" ? slides.length - 1 : by && now() + by;
  if (to === undefined) return;
  e.preventDefault();
  slides[to]?.scrollIntoView();
});`;
const WINDOW = "@media screen { html { background: #17191c !important; overflow: hidden scroll !important } section[data-slide].last { margin-bottom: 0 !important } }";

/** The whole document as one file that needs nothing else. */
const file = (name: string, source: Source, player: boolean) =>
  unseen(source, (page) => {
    const deck = source.kind === "presentation";
    const nonce = crypto.randomUUID();
    const plays = player && deck;
    [...page.querySelectorAll("section[data-slide]")].at(-1)?.classList.add("last");
    const css = `${page.querySelector("style")!.textContent}\n${deck ? `${PRINT_DECK}\n${WINDOW}` : PRINT_PAGE}`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${POLICY}${plays ? `; script-src 'nonce-${nonce}'` : ""}">
<title>${escaped(name)}</title>
<style>${css}</style>
</head>
${page.body.outerHTML}
${plays ? `<script nonce="${nonce}">${PLAYER}</script>\n` : ""}</html>
`;
  });

export type FileType = "pptx" | "pdf" | "html";

/** `print` turns a file of ours into a PDF. */
export async function makeFile(type: FileType, name: string, source: Source, print: (html: string) => Promise<Blob>): Promise<Blob> {
  if (type === "html") return new Blob([await file(name, source, true)], { type: "text/html" });
  if (type === "pdf") return print(await file(name, source, false));
  const { pptx } = await import("./pptx.ts");
  return unseen(source, (page) => pptx(name, page));
}

export function save(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  // what Windows doesn't allow in a file's name
  link.download = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-");
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export type Opened = Pick<Source, "kind" | "format" | "source"> & { name: string; style?: string };

/** A file you open here: what kind of document it is, and the document itself. */
export async function fromFile(file: File): Promise<Opened> {
  const { name } = file;
  const title = name.replace(/\.[^.]+$/, "");
  if (/\.pptx$/i.test(name)) return { name: title, ...(await (await import("./from-pptx.ts")).fromPptx(file)) };
  if (/\.docx$/i.test(name)) return { name: title, ...(await (await import("./from-docx.ts")).fromDocx(file)) };
  return fromText(name, title, await file.text());
}
function fromText(name: string, title: string, text: string): Opened {
  if (!/\.html?$/i.test(name)) {
    const source = text.replace(/\r\n/g, "\n");
    const deck = /^marp:\s*true/m.test(source) || (source.match(/\n\s*\n---[ \t]*\n/g)?.length ?? 0) >= 2;
    return { name: title, kind: deck ? "presentation" : "page", format: "markdown", source };
  }
  const page = new DOMParser().parseFromString(text, "text/html");
  const named = page.title.trim() || title;
  // many decks are made of <div class="slide">
  const slides = [...page.querySelectorAll(".slide")].filter((el) => !el.parentElement!.closest(".slide"));
  if (slides.length >= 2 && slides.some((el) => el.localName !== "section")) {
    for (const slide of slides) {
      const section = page.createElement("section");
      for (const { name, value } of [...slide.attributes]) section.setAttribute(name, value);
      section.append(...slide.childNodes);
      slide.replaceWith(section);
    }
    return { name: named, kind: "presentation", format: "html", source: `<!doctype html>\n${page.documentElement.outerHTML}` };
  }
  return { name: named, kind: slides.length >= 2 || page.querySelector(".reveal section") ? "presentation" : "page", format: "html", source: text };
}
