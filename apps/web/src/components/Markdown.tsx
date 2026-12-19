import { WrapTextIcon } from "lucide-react";
import { type ComponentProps, memo, useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { siteOf } from "@eve-chat/workbook/guard";
import { CopyButton } from "~/components/CopyButton";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

interface TextNode {
  type: string;
  value?: string;
  children?: TextNode[];
}

/** What a person types: every new line counts, and an indent is an indent, not a code block. */
function remarkTyped(this: { data(): Record<string, unknown> }) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  (data.micromarkExtensions ??= []).push({ disable: { null: ["codeIndented"] } });
  const breaks = (node: TextNode) => {
    node.children = node.children?.flatMap((child) => {
      if (child.type !== "text") return (breaks(child), [child]);
      return (child.value ?? "")
        .split("\n")
        .flatMap((value, i) => [...(i ? [{ type: "break" }] : []), { type: "text", value }]);
    });
  };
  return breaks;
}

/** Chat text, the agent's or (`user`) the person's. Raw HTML in it stays text (react-markdown's default). */
export const Markdown = memo(function Markdown(p: { text: string; streaming?: boolean; user?: boolean }) {
  const blocks = useMemo(() => split(p.text), [p.text]);
  return (
    <div dir="auto" className={cn(
        "chat-markdown min-w-0 text-sm leading-relaxed wrap-anywhere",
        p.user ? "user-message-markdown text-message-foreground" : "w-full text-foreground",
      )}
    >
      {blocks.map((text, i) => (
        <Block key={i} text={text} user={p.user ?? false} growing={(p.streaming ?? false) && i === blocks.length - 1} />
      ))}
    </div>
  );
});

/** Parsed once: while a reply streams, only its last block changes. */
const Block = memo(function Block(p: { text: string; user: boolean; growing: boolean }) {
  return (
    <ReactMarkdown remarkPlugins={p.user ? TYPED : WRITTEN} components={p.user ? MINE : p.growing ? LIVE : DONE}>
      {p.text}
    </ReactMarkdown>
  );
});

/**
 * Cuts Markdown at blank lines where what follows can't belong to what came before. Lists, indented
 * lines and open code fences stay whole, and so does a text with raw HTML
 * or with links defined elsewhere in it.
 */
function split(text: string): string[] {
  if (/^ {0,3}\[[^\]]+\]:/m.test(text)) return [text];
  const blocks: string[] = [];
  let start = 0;
  let at = 0;
  let fence = "";
  let blank = false;
  let list = false;
  for (const line of text.split("\n")) {
    if (!fence && /^ {0,3}<[a-z/!?]/i.test(line)) return [text]; // raw HTML has its own rules
    const item = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(line);
    if (!fence && blank && line.trim() && !/^\s/.test(line) && !(list && item)) {
      blocks.push(text.slice(start, at));
      start = at;
      list = false;
    }
    if (!fence && item) list = true;
    // a fence may open on a list item's own line; four spaces outside a list are indented code
    const open = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}(?!.*`)|~{3,})/.exec(line);
    const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
    if (fence) fence = close?.[1]!.startsWith(fence) ? "" : fence;
    else if (open && (list || !/^ {4}|^ {0,3}\t/.test(line))) fence = open[1]!;
    blank = !line.trim();
    at += line.length + 1;
  }
  blocks.push(text.slice(start));
  return blocks;
}

const WRITTEN = [remarkGfm];
const TYPED = [remarkGfm, remarkTyped] as ComponentProps<typeof ReactMarkdown>["remarkPlugins"];

interface CodeNode {
  children?: { properties?: { className?: unknown }; children?: { value?: string }[] }[];
}

const shared: Components = {
  // loading a picture tells its address to whoever owns it, and the text may come from a web page
  // that wants just that; so it is a link, which a person must click
  img: ({ src, alt }: ComponentProps<"img">) =>
    typeof src !== "string" || !src ? (alt ?? "") : (
      <Link href={src}>{alt || src}</Link>
    ),
  a: ({ node: _node, ...props }: ComponentProps<"a"> & { node?: unknown }) => (
    <a {...props} title={props.href} target="_blank" rel="noreferrer noopener" />
  ),
  table: ({ node: _node, ...props }: ComponentProps<"table"> & { node?: unknown }) => (
    <div className="chat-markdown-table-container overflow-x-auto">
      <table {...props} />
    </div>
  ),
};

/** In an agent's answer. What it read can make it write a link that carries your data away, so its address stands behind it. */
function Link({ node: _node, children, ...props }: ComponentProps<"a"> & { node?: unknown }) {
  const { href = "" } = props;
  const where = whereTo(href, typeof children === "string" ? children : "");
  return (
    <>
      <a {...props} title={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
      {where && <span className="text-xs text-muted-foreground"> ({where})</span>}
    </>
  );
}
/** The site, and what is sent along to it. Nothing where the text of the link says it already, or it stays on this machine. */
function whereTo(href: string, text: string): string | undefined {
  if (!/^https?:/i.test(href) || text === href) return;
  const site = siteOf(href);
  if (/^(?:127\.0\.0\.1|localhost)(?::|$)/.test(site)) return;
  const sent = /[?#].+$/s.exec(href)?.[0];
  if (!sent) return text.includes(site) ? undefined : site;
  return `${site}/…${sent.length > 80 ? `${sent.slice(0, 80)}…` : sent}`;
}

const withCode = (highlight: boolean): Components => ({
  ...shared,
  a: Link,
  pre: ({ node }: { node?: unknown }) => {
    const code = (node as CodeNode | undefined)?.children?.[0];
    const classes = code?.properties?.className;
    const language = (Array.isArray(classes) ? classes.map(String) : []).find((c) => c.startsWith("language-"));
    const source = (code?.children ?? []).map((c) => c.value ?? "").join("").replace(/\n$/, "");
    return <CodeBlock source={source} language={language?.slice("language-".length) ?? ""} highlight={highlight} />;
  },
});
// colours wait until the text is complete: re-highlighting a growing block on every token is slow
const LIVE = withCode(false);
const DONE = withCode(true);
/** You know where your own links go. */
const MINE: Components = { ...DONE, a: shared.a! };

/** Coloured code by language and source, so reopening a chat shows it at once. */
const coloured = new Map<string, string>();
const KEEP = 500;

/** Shiki's coloured HTML for some code, or null until it's ready. */
function useHighlight(source: string, language: string, highlight: boolean) {
  const key = `${language}\n${source}`;
  const [html, setHtml] = useState(() => coloured.get(key) ?? null);
  useEffect(() => {
    if (!highlight || !language) return;
    const known = coloured.get(key);
    if (known !== undefined) return setHtml(known);
    let stale = false;
    import("shiki")
      .then(({ codeToHtml }) =>
        codeToHtml(source, {
          lang: language,
          themes: { light: "github-light", dark: "github-dark" },
          defaultColor: false,
        }),
      )
      .then((out) => {
        if (coloured.size >= KEEP) coloured.delete(coloured.keys().next().value!);
        coloured.set(key, out);
        if (!stale) setHtml(out);
      })
      .catch(() => {}); // a language shiki doesn't know stays plain
    return () => {
      stale = true;
    };
  }, [key, source, language, highlight]);
  return html;
}

/** Coloured code with no box around it, for a command in a tool row. */
export function Highlighted({ source, language }: { source: string; language: string }) {
  const html = useHighlight(source, language, true);
  // shiki escapes the code it highlights
  return html ? <div className="inline-shiki" dangerouslySetInnerHTML={{ __html: html }} /> : source;
}

function CodeBlock({ source, language, highlight }: { source: string; language: string; highlight: boolean }) {
  const html = useHighlight(source, language, highlight);
  const [wrapped, setWrapped] = useState(true);
  const wrapLabel = wrapped ? "Disable line wrap" : "Wrap lines";

  return (
    <div
      className="chat-markdown-codeblock my-[0.65rem] overflow-hidden rounded-lg border border-border/70 bg-secondary leading-snug first:mt-0 last:mb-0 dark:border-transparent dark:bg-input/32"
      data-language={language || "text"}
      data-wrap={wrapped}
    >
      <div className="chat-markdown-codeblock-header flex items-center justify-between gap-2 ps-3 pe-1.5 pt-1.5 pb-0 select-none">
        <span className="font-mono text-2xs">{language || "text"}</span>
        <span className="flex items-center gap-0.5">
          <Button
            variant={wrapped ? "secondary" : "ghost-muted"}
            size="icon-xs"
            aria-pressed={wrapped}
            aria-label={wrapLabel}
            title={wrapLabel}
            onClick={() => setWrapped(!wrapped)}
          >
            <WrapTextIcon className="size-3" />
          </Button>
          <CopyButton text={source} />
        </span>
      </div>
      {html ? (
        // shiki escapes the code it highlights
        <div className="chat-markdown-shiki" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre>
          <code>{source}</code>
        </pre>
      )}
    </div>
  );
}
