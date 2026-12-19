import JSZip from "jszip";

/** What .pptx and .docx files have in common: a zip of XML files, with colours, relations and pictures. */

/** By its local name, because the prefixes are up to each file. */
export const kids = (el: Element | null | undefined, name?: string) => [...(el?.children ?? [])].filter((child) => !name || child.localName === name);
/** Goes down a path: kid(sp, "spPr", "xfrm"). */
export const kid = (el: Element | null | undefined, ...path: string[]): Element | undefined => path.reduce<Element | undefined>((at, name) => kids(at, name)[0], el ?? undefined);
export const all = (el: Element | Document | null | undefined, name: string) => [...(el?.getElementsByTagNameNS("*", name) ?? [])];
/** An attribute by its local name. */
export const attr = (el: Element | null | undefined, name: string) => el?.getAttribute(name) ?? [...(el?.attributes ?? [])].find((a) => a.localName === name)?.value;
export const num = (el: Element | null | undefined, name: string) => {
  const value = attr(el, name);
  const n = value === undefined || value === "" ? Number.NaN : Number(value);
  return Number.isFinite(n) ? n : undefined;
};
export const isOn = (value: string | undefined) => value !== undefined && !/^(?:0|false|off|none)$/i.test(value);
export const esc = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export const round = (n: number) => Math.round(n * 10) / 10;

const MOST_XML = 40_000_000;
const MOST_FILE = 200_000_000;

export interface Relation {
  type: string;
  /** a path in the file, or an address outside of it */
  target: string;
  outside: boolean;
}

export class Package {
  private readonly docs = new Map<string, Promise<Document | undefined>>();
  private readonly pictures = new Map<string, Promise<string | undefined>>();
  private readonly zip: JSZip;
  private constructor(zip: JSZip) {
    this.zip = zip;
  }

  static async open(file: File, main: string): Promise<Package> {
    if (file.size > MOST_FILE) throw new Error("This file is larger than 200 MB.");
    // an Office file with a password isn't a zip
    const zip = await JSZip.loadAsync(file).catch(() => {
      throw new Error("This file can't be read. It may be damaged or have a password.");
    });
    if (!zip.file(main)) throw new Error("This isn't a PowerPoint or Word file, whatever its name says.");
    return new Package(zip);
  }

  /** How large it is unpacked is written in the file, and a small file can become a huge one. */
  private entry(path: string, most: number) {
    const entry = this.zip.file(path) as (JSZip.JSZipObject & { _data?: { uncompressedSize?: number } }) | null;
    if (entry && (entry._data?.uncompressedSize ?? 0) > most) throw new Error(`A part of this file is too large: ${path}`);
    return entry;
  }

  xml(path: string): Promise<Document | undefined> {
    let found = this.docs.get(path);
    if (!found) {
      found = (async () => {
        const entry = this.entry(path, MOST_XML);
        const text = entry ? new TextDecoder().decode(await unpacked(entry, MOST_XML, path)) : undefined;
        if (text === undefined) return;
        const doc = new DOMParser().parseFromString(text, "application/xml");
        return doc.getElementsByTagName("parsererror").length ? undefined : doc;
      })();
      this.docs.set(path, found);
    }
    return found;
  }

  async relations(path: string): Promise<Map<string, Relation>> {
    const cut = path.lastIndexOf("/") + 1;
    const doc = await this.xml(`${path.slice(0, cut)}_rels/${path.slice(cut)}.rels`);
    return new Map(
      kids(doc?.documentElement).map((el) => {
        const outside = attr(el, "TargetMode") === "External";
        const target = attr(el, "Target") ?? "";
        return [attr(el, "Id") ?? "", { type: (attr(el, "Type") ?? "").split("/").at(-1)!, outside, target: outside ? target : new URL(target, `http://x/${path}`).pathname.slice(1).replace(/%20/g, " ") }];
      }),
    );
  }

  /** As a data: address, not larger than a screen needs. `crop` has the parts to cut off at each side. */
  picture(path: string, crop?: [number, number, number, number]): Promise<string | undefined> {
    const key = `${path} ${crop ?? ""}`;
    let found = this.pictures.get(key);
    if (!found) {
      found = this.load(path, crop).catch(() => undefined);
      this.pictures.set(key, found);
    }
    return found;
  }
  private async load(path: string, crop?: [number, number, number, number]): Promise<string | undefined> {
    const type = TYPES[path.split(".").at(-1)!.toLowerCase()];
    const entry = type ? this.entry(path, 100_000_000) : null;
    const bytes = entry && (await unpacked(entry, 100_000_000, path));
    if (!bytes) return;
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
    const cuts = crop?.some((part) => Math.abs(part) > 0.001) ? crop : undefined;
    // an animation would stand still
    if (!cuts && (bytes.length < 150_000 || type === "image/svg+xml" || type === "image/gif")) return dataOf(blob);
    const image = await imageOf(blob);
    const [left, top, right, bottom] = cuts ?? [0, 0, 0, 0];
    const w = image.naturalWidth * (1 - left - right);
    const h = image.naturalHeight * (1 - top - bottom);
    if (!(w > 0.5 && h > 0.5)) return dataOf(blob);
    const scale = Math.min(1, 2000 / Math.max(w, h));
    const sheet = document.createElement("canvas");
    sheet.width = Math.max(1, Math.round(w * scale));
    sheet.height = Math.max(1, Math.round(h * scale));
    const pen = sheet.getContext("2d")!;
    pen.drawImage(image, -left * image.naturalWidth * scale, -top * image.naturalHeight * scale, image.naturalWidth * scale, image.naturalHeight * scale);
    const smaller = await new Promise<Blob | null>((done) => sheet.toBlob(done, "image/webp", 0.88));
    return dataOf(smaller && (cuts || smaller.size < blob.size) ? smaller : blob);
  }
}

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml" };
const dataOf = (blob: Blob) =>
  new Promise<string>((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => failed(reader.error);
    reader.readAsDataURL(blob);
  });
async function imageOf(blob: Blob): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = URL.createObjectURL(blob);
  try {
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

// --- colours

export interface Color {
  rgb: [number, number, number];
  alpha: number;
}
export const css = ({ rgb, alpha }: Color) => (alpha >= 0.995 ? `#${rgb.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}` : `rgb(${rgb.map(Math.round).join(" ")} / ${Math.round(alpha * 100)}%)`);
export const hex = (text: string): [number, number, number] => [0, 2, 4].map((i) => Number.parseInt(text.slice(i, i + 2), 16) || 0) as [number, number, number];

function toHsl([r, g, b]: number[]): [number, number, number] {
  const [x, y, z] = [r! / 255, g! / 255, b! / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const h = max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h / 6, l > 0.5 ? d / (2 - max - min) : d / (max + min), l];
}
function fromHsl([h, s, l]: number[]): [number, number, number] {
  const part = (n: number) => {
    const k = (n + h! * 12) % 12;
    return 255 * (l! - s! * Math.min(l!, 1 - l!) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [part(0), part(8), part(4)];
}
const linear = (n: number) => ((n /= 255) <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
const curved = (n: number) => 255 * (n <= 0.0031308 ? n * 12.92 : 1.055 * n ** (1 / 2.4) - 0.055);
const limit = (n: number, most = 1) => Math.max(0, Math.min(most, n));

const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
function named(name: string): [number, number, number] {
  pen.fillStyle = "#000";
  pen.fillStyle = name.replace(/^dk/, "dark").replace(/^lt/, "light").replace(/^med(?!ium)/, "medium");
  return hex(String(pen.fillStyle).slice(1));
}

export type Scheme = (name: string) => [number, number, number] | undefined;

/** The colour in an element such as a:solidFill, with what is done to it. `own` is what phClr stands for. */
export function colorIn(el: Element | undefined, scheme: Scheme, own?: Color): Color | undefined {
  const node = kids(el).find((child) => /^(?:srgb|scheme|sys|prst|scrgb|hsl)Clr$/.test(child.localName));
  if (!node) return;
  const value = attr(node, "val") ?? "";
  let alpha = 1;
  let rgb: [number, number, number] | undefined;
  if (node.localName === "srgbClr") rgb = hex(value);
  else if (node.localName === "sysClr") rgb = hex(attr(node, "lastClr") ?? (value === "window" ? "FFFFFF" : "000000"));
  else if (node.localName === "prstClr") rgb = named(value);
  else if (node.localName === "scrgbClr") rgb = ["r", "g", "b"].map((name) => curved((num(node, name) ?? 0) / 100_000)) as [number, number, number];
  else if (node.localName === "hslClr") rgb = fromHsl([(num(node, "hue") ?? 0) / 21_600_000, (num(node, "sat") ?? 0) / 100_000, (num(node, "lum") ?? 0) / 100_000]);
  else if (value === "phClr") {
    rgb = own?.rgb;
    alpha = own?.alpha ?? 1;
  } else rgb = scheme(value);
  if (!rgb) return;
  for (const change of kids(node)) {
    const by = (num(change, "val") ?? 0) / 100_000;
    const name = change.localName;
    if (name === "alpha") alpha = by;
    else if (name === "alphaMod") alpha *= by;
    else if (name === "alphaOff") alpha += by;
    else if (name === "tint") rgb = rgb.map((n) => curved(limit(linear(n) * by + 1 - by))) as [number, number, number];
    else if (name === "shade") rgb = rgb.map((n) => curved(limit(linear(n) * by))) as [number, number, number];
    else if (name === "inv") rgb = rgb.map((n) => 255 - n) as [number, number, number];
    else if (name === "gray") rgb = Array(3).fill(0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) as [number, number, number];
    else {
      const at = { hue: 0, sat: 1, lum: 2 }[name.slice(0, 3)];
      if (at === undefined) continue;
      const hsl = toHsl(rgb);
      hsl[at] = name.endsWith("Mod") ? hsl[at]! * by : name.endsWith("Off") ? hsl[at]! + (at ? by : (num(change, "val") ?? 0) / 21_600_000) : by;
      rgb = fromHsl([((hsl[0]! % 1) + 1) % 1, limit(hsl[1]!), limit(hsl[2]!)]);
    }
  }
  return { rgb: rgb.map((n) => limit(n, 255)) as [number, number, number], alpha: limit(alpha) };
}

// --- styles

export type Look = Record<string, string>;
const SIDES = ["border-top", "border-right", "border-bottom", "border-left"];
/** Four equal borders are one. */
function boxed(look: Look): Look {
  const line = look[SIDES[0]!];
  if (!line || SIDES.some((side) => look[side] !== line)) return look;
  return { ...Object.fromEntries(Object.entries(look).filter(([name]) => !SIDES.includes(name))), border: line };
}
export const styled = (look: Look) =>
  Object.entries(boxed(look))
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ");
export const styleAttr = (look: Look) => {
  const said = styled(look);
  return said ? ` style="${said.replace(/&/g, "&amp;").replace(/"/g, "'")}"` : "";
};
/** What is left of a style when all of `base` applies already. */
export const without = (look: Look, base: Look): Look => Object.fromEntries(Object.entries(look).filter(([name, value]) => base[name] !== value));

/** Takes out what all of them have in common, so it is written once around them. */
export function shared(looks: Look[]): Look {
  const [first, ...rest] = looks;
  const common = Object.fromEntries(Object.entries(first ?? {}).filter(([name, value]) => rest.every((look) => look[name] === value)));
  for (const look of looks) for (const name of Object.keys(common)) delete look[name];
  return common;
}

const FALLBACK: [RegExp, string][] = [
  [/mono|consol|courier|code/i, "monospace"],
  [/times|georgia|garamond|cambria|serif|book|palatino|roman|minion|baskerville|constantia/i, "serif"],
];
export const fontStack = (name: string) => {
  const clean = name.replace(/["'\;{}<>]/g, "");
  return `'${clean}', ${/sans/i.test(clean) ? "sans-serif" : (FALLBACK.find(([like]) => like.test(clean))?.[1] ?? "sans-serif")}`;
};

export interface Run {
  text: string;
  look: Look;
  href?: string | undefined;
  /** already HTML, such as a picture or a line break */
  html?: string;
}

/** Runs as HTML. `base` is what holds around them; equal neighbours become one. */
export function runsHtml(runs: Run[], base: Look): string {
  const joined: Run[] = [];
  for (const run of runs) {
    const last = joined.at(-1);
    if (last && last.html === undefined && run.html === undefined && last.href === run.href && styled(last.look) === styled(run.look)) last.text += run.text;
    else joined.push({ ...run });
  }
  return joined
    .map(({ text, look, href, html }) => {
      const own = without(look, base);
      let out = html ?? esc(text).replace(/ {2,}/g, (s) => "&nbsp;".repeat(s.length - 1) + " ").replace(/\t/g, "&emsp;");
      if (!out) return "";
      const wrap = (name: string, value: string, tag: string) => {
        if (own[name] !== value) return;
        delete own[name];
        out = `<${tag}>${out}</${tag}>`;
      };
      if (html === undefined) {
        // a space has no weight of its own
        if (!text.trim()) for (const name of ["font-weight", "font-style", "color"]) delete own[name];
        // these are smaller by themselves
        if (own["vertical-align"]) delete own["font-size"];
        wrap("vertical-align", "super", "sup");
        wrap("vertical-align", "sub", "sub");
        wrap("text-decoration", "line-through", "s");
        wrap("text-decoration", "underline", "u");
        wrap("font-style", "italic", "i");
        wrap("font-weight", "700", "b");
        if (styled(own)) out = `<span${styleAttr(own)}>${out}</span>`;
      }
      return href ? `<a href="${esc(href)}">${out}</a>` : out;
    })
    .join("");
}

export const isWeb = (address: string | undefined): address is string => Boolean(address && /^(?:https?:|mailto:)/i.test(address));

/** Signs from picture fonts as letters that every PC has. */
const SIGNS: Record<string, string> = { "§": "▪", "ü": "✓", "Ø": "➢", "v": "❖", "q": "❑", "à": "→", "o": "○", "l": "●", "n": "■", "·": "•", "¨": "□" };
export function signOf(text: string, font = ""): string {
  const code = text.charCodeAt(0);
  // such fonts put their signs at F000 and after
  const own = code >= 0xf000 && code <= 0xf0ff ? String.fromCharCode(code - 0xf000) : undefined;
  return own || /wingdings|symbol|webdings/i.test(font) ? (SIGNS[own ?? text] ?? (own ? "•" : text)) : text;
}

/** "• " and the like as a CSS list style. */
export const bulletStyle = (sign: string) => (sign === "•" || sign === "●" ? "disc" : sign === "○" || sign === "o" ? "circle" : sign === "▪" || sign === "■" ? "square" : `'${sign.replace(/['"\\<>&]/g, "")} '`);

export interface Item {
  level: number;
  /** what the list looks like: "disc", "decimal", … */
  marker: string;
  ordered: boolean;
  /** its number */
  start: number;
  /** for the list itself */
  look: Look;
  item: Look;
  html: string;
}
/** List paragraphs that follow each other, one inside the other by their level. */
export function listHtml(items: Item[]): string {
  let i = 0;
  const list = (level: number): string => {
    const first = items[i]!;
    const tag = first.ordered ? "ol" : "ul";
    let last = first.start;
    const style = { ...(first.marker !== (first.ordered ? "decimal" : "disc") && { "list-style-type": first.marker }), ...first.look };
    let out = `<${tag}${first.ordered && first.start !== 1 ? ` start="${first.start}"` : ""}${styleAttr(style)}>`;
    while (i < items.length && items[i]!.level >= level) {
      const it = items[i]!;
      if (it.level === first.level && (it.ordered !== first.ordered || it.marker !== first.marker)) break;
      if (it.level < first.level) break;
      const number = it.ordered && it !== first && it.start !== last + 1 ? ` value="${it.start}"` : "";
      last = it.start;
      i++;
      out += `<li${number}${styleAttr(it.item)}>${it.html}`;
      while (i < items.length && items[i]!.level > it.level) out += list(it.level + 1);
      out += "</li>";
    }
    return `${out}</${tag}>`;
  };
  let out = "";
  while (i < items.length) out += list(0);
  return out;
}

interface Stream {
  on(event: "data", run: (chunk: Uint8Array) => void): Stream;
  on(event: "error", run: (error: Error) => void): Stream;
  on(event: "end", run: () => void): Stream;
  pause(): Stream;
  resume(): Stream;
}
/** Unpacks a part, and stops as soon as it is larger than `most`: the size in the zip's header can be a lie. */
function unpacked(entry: JSZip.JSZipObject, most: number, path: string): Promise<Uint8Array> {
  return new Promise((done, failed) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    // JSZip has it, but its typings don't list it
    const stream = (entry as JSZip.JSZipObject & { internalStream(type: "uint8array"): Stream }).internalStream("uint8array");
    stream
      .on("data", (chunk: Uint8Array) => {
        size += chunk.length;
        if (size > most) {
          stream.pause();
          failed(new Error(`A part of this file is too large: ${path}`));
        } else chunks.push(chunk);
      })
      .on("error", failed)
      .on("end", () => {
        const all = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
          all.set(c, at);
          at += c.length;
        }
        done(all);
      })
      .resume();
  });
}
