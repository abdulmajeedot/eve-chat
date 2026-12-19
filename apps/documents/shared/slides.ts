import type { Format } from "./tools.ts";

/** A presentation's source in pieces. Put together again they are the same text. */
export interface Pieces {
  before: string;
  slides: string[];
  after: string;
}

/**
 * HTML: each outermost <section> is a slide. Comments, styles and quoted attributes may contain "<section".
 * A tag that never ends is taken up to the end of the text. Otherwise a file with many of them would be
 * searched to its end for each, and that takes minutes.
 */
function sections(source: string): Pieces {
  const found: [number, number][] = [];
  let depth = 0;
  let start = 0;
  for (const m of source.matchAll(/<!--[\s\S]*?(?:-->|$)|<style\b[\s\S]*?(?:<\/style\s*>|$)|<(\/?)section\b(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^"'>])*(?:>|$)/gi)) {
    if (m[1] === undefined || !m[0].endsWith(">")) continue;
    if (!m[1]) {
      if (depth++ === 0) start = m.index;
    } else if (depth && --depth === 0) found.push([start, m.index + m[0].length]);
  }
  // one that was never closed goes on to the end, as in a browser
  if (depth) found.push([start, source.length]);
  if (!found.length) return { before: source, slides: [], after: "" };
  return { before: source.slice(0, found[0]![0]), slides: found.map(([from, to]) => source.slice(from, to)), after: source.slice(found.at(-1)![1]) };
}

/** Markdown: a line --- after an empty one separates slides, but not inside a code block. */
function rules(source: string): Pieces {
  const slides: string[][] = [[]];
  let fence = "";
  let empty = true;
  for (const line of source.split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = "";
    if (!fence && empty && /^ {0,3}(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})$/.test(line)) slides.push([]);
    else slides.at(-1)!.push(line);
    empty = !line.trim();
  }
  return { before: "", slides: slides.map((lines) => lines.join("\n").trim()).filter(Boolean), after: "" };
}

export const split = (format: Format, source: string): Pieces => (format === "html" ? sections(source) : rules(source));
export const join = (format: Format, { before, slides, after }: Pieces): string =>
  format === "html" ? [before.trim(), ...slides, after.trim()].filter(Boolean).join("\n\n") : slides.join("\n\n---\n\n");

/** Marp and others begin with settings between two lines of ---. */
export const withoutSettings = (source: string) => source.replace(/^\s*---\r?\n(?:[\w$-]+ *:.*\r?\n|[ \t].*\r?\n|\s*\r?\n)+---[ \t]*(?:\r?\n|$)/, "");
