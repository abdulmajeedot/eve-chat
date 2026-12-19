import { join, split, withoutSettings } from "../shared/slides.ts";
import type { Answer, Format, Kind, ToolName } from "../shared/tools.ts";
import type { Document, Shelf } from "./documents.ts";

interface Args {
  document: string;
  name?: string;
  kind?: Kind;
  format?: Format;
  style?: string;
  content?: string;
  from?: number;
  to?: number;
  at?: number;
  replace?: number;
  slides?: string[];
  edits?: { old_text: string; new_text: string }[];
}

/** What the model gets to read at most; it can ask for another part. */
const SHOWN = 60_000;
const cut = (text: string) => (text.length > SHOWN ? `${text.slice(0, SHOWN)}\n[… ${text.length - SHOWN} more characters]` : text);
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const slidesOf = (it: Document) => split(it.meta.format, it.source).slides;

/** One line about it, for the model. */
export function summary(it: Document): string {
  const { id, name, kind, format } = it.meta;
  if (kind === "page") return `${name} (${id}), a page in ${format}`;
  const { length } = slidesOf(it);
  return `${name} (${id}), a presentation in ${format} with ${count(length, "slide")}${it.slide && it.slide <= length ? `, looking at slide ${it.slide}` : ""}`;
}

const whole = (value: unknown, name: string): number | undefined => {
  if (value === undefined || value === null) return;
  if (!Number.isInteger(value) || (value as number) < 0) throw new Error(`${name} must be a whole number.`);
  return value as number;
};

/** HTML slides must be sections, or nobody would see where one ends. */
function slidesFrom(format: Format, given: unknown): string[] {
  if (given === undefined || given === null) return [];
  if (!Array.isArray(given) || given.some((s) => typeof s !== "string")) throw new Error("slides must be a list of texts.");
  return (given as string[]).flatMap((text) => {
    const { slides } = split(format, text);
    if (!slides.length && text.trim()) return [`<section>\n${text.trim()}\n</section>`];
    return slides;
  });
}

/** Said when the new one couldn't have the name that was asked for: else the agent goes on with that name, and changes the other one. */
const takenNote = (asked = "", given: string) =>
  / \d+$/.test(given) && given.replace(/ \d+$/, "") === asked.replace(/\s+/g, " ").trim().slice(0, 100) ? ` Another document is already called ${asked.trim()}, so this one is ${given}: use that name from now on.` : "";

export function run(shelf: Shelf, tool: ToolName, args: Args, who: { run: string; label: string }): Answer {
  const about = ({ meta: { id, name } }: Document) => ({ document: { id, name } });

  switch (tool) {
    case "list_documents": {
      const all = shelf.list();
      return {
        text: all.length ? all.slice(0, 100).map((m) => `${m.name} (${m.id}), a ${m.kind} in ${m.format}, changed ${m.updated.slice(0, 16).replace("T", " ")}`).join("\n") : "There are no documents yet.",
        summary: `Found ${count(all.length, "document")}`,
      };
    }
    case "create_document": {
      const { name = "", kind = "presentation", format = "html", style = "", content = "" } = args;
      if (!["presentation", "page"].includes(kind) || !["html", "markdown"].includes(format)) throw new Error("kind is presentation or page, and format is html or markdown.");
      if (!content.trim()) throw new Error("Give content.");
      const source = format === "markdown" ? withoutSettings(content) : content;
      if (kind === "presentation" && format === "html" && !split(format, source).slides.length) throw new Error("Each slide must be a <section>…</section>, and there is none.");
      const it = shelf.create({ name, kind, format, style, source });
      it.madeBy(who.run);
      const { length } = slidesOf(it);
      return {
        text: `Made the document ${it.meta.name} (${it.meta.id})${kind === "presentation" ? ` with ${count(length, "slide")}. Add more with write_slides` : ""}. The user sees it beside the chat.${takenNote(args.name, it.meta.name)}`,
        summary: `Made ${it.meta.name}`,
        ...about(it),
      };
    }
  }

  const it = shelf.find(args.document);
  const named = `document ${it.meta.name} (${it.meta.id})`;
  const { format, kind } = it.meta;
  switch (tool) {
    case "read_document": {
      const style = it.style.trim() ? `<style>\n${it.style.trim()}\n</style>\n\n` : "";
      if (kind === "page") return { text: cut(`The ${named}, a page in ${format}:\n\n${style}${it.source}`), summary: `Read ${it.meta.name}`, ...about(it) };
      const { before, slides } = split(format, it.source);
      const from = Math.max(1, whole(args.from, "from") ?? 1);
      const to = Math.min(slides.length, whole(args.to, "to") ?? slides.length);
      if (from > to) throw new Error(`It has ${count(slides.length, "slide")}.`);
      const part = slides.slice(from - 1, to).map((text, i) => `Slide ${from + i}:\n${text}`);
      return {
        text: cut(`The ${named}, a presentation in ${format} with ${count(slides.length, "slide")}:\n\n${style}${from === 1 && before.trim() ? `${before.trim()}\n\n` : ""}${part.join("\n\n")}`),
        summary: from === to ? `Read slide ${from} of ${it.meta.name}` : `Read ${it.meta.name}`,
        ...about(it),
      };
    }
    case "write_slides": {
      if (kind === "page") throw new Error("This document is a page, not a presentation. Use edit_document.");
      const pieces = split(format, it.source);
      const { length } = pieces.slides;
      const at = whole(args.at, "at") ?? length + 1;
      const replace = whole(args.replace, "replace") ?? 0;
      if (at < 1 || at > length + 1) throw new Error(`It has ${count(length, "slide")}, so at can be 1 to ${length + 1}.`);
      if (at - 1 + replace > length) throw new Error(`From slide ${at} on there are only ${count(length - at + 1, "slide")} to replace.`);
      const slides = slidesFrom(format, args.slides);
      if (!slides.length && !replace) throw new Error("Give slides, or replace to delete some.");
      if (slides.length === 0 && replace === length) throw new Error("A presentation needs at least one slide.");
      pieces.slides.splice(at - 1, replace, ...slides);
      it.change(who.run, who.label, { source: join(format, pieces) });
      const numbers = (n: number) => (n === 1 ? `slide ${at}` : `slides ${at} to ${at + n - 1}`);
      const did = !slides.length ? `Deleted ${numbers(replace)}` : replace ? `Replaced ${numbers(replace)}${slides.length === replace ? "" : ` with ${count(slides.length, "slide")}`}` : `Added ${numbers(slides.length)}`;
      return { text: `${did} in the ${named}. It has ${count(pieces.slides.length, "slide")} now.`, summary: did, ...about(it) };
    }
    case "edit_document": {
      const { edits = [], style, content, name } = args;
      if (!Array.isArray(edits)) throw new Error("edits must be a list.");
      if (!edits.length && style === undefined && content === undefined && !name?.trim()) throw new Error("Give edits, style, content or name.");
      let source = content ?? it.source;
      let css = style ?? it.style;
      for (const { old_text, new_text } of edits) {
        if (!old_text || typeof new_text !== "string") throw new Error("Each edit needs old_text and new_text.");
        const inSource = source.split(old_text).length - 1;
        const inStyle = style === undefined ? css.split(old_text).length - 1 : 0;
        if (inSource + inStyle !== 1) throw new Error(`${inSource + inStyle ? `This occurs ${inSource + inStyle} times` : "This isn't in the document"}, so nothing was changed: ${old_text.slice(0, 200)}`);
        if (inSource) source = source.replace(old_text, () => new_text);
        else css = css.replace(old_text, () => new_text);
      }
      if (!source.trim()) throw new Error("That would leave the document empty.");
      if (kind === "presentation" && !split(format, source).slides.length) throw new Error("That would leave no slides.");
      if (source !== it.source || css !== it.style) it.change(who.run, who.label, { source, style: css });
      if (name?.trim()) shelf.rename(it.meta.id, name);
      const only = !edits.length && content === undefined && style === undefined;
      return { text: `${only ? "Renamed" : "Changed"} the document ${it.meta.name} (${it.meta.id}).`, summary: `${only ? "Renamed to" : "Changed"} ${it.meta.name}`, ...about(it) };
    }
    case "undo_document":
      it.undoAgent();
      return { text: `Undid your latest changes in the ${named}.`, summary: `Undid the changes in ${it.meta.name}`, ...about(it) };
    default:
      throw new Error(`There is no tool "${tool}".`);
  }
}
