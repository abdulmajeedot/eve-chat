import { AppWindowIcon, BookOpenIcon, BrainIcon, CameraIcon, ClockIcon, CodeIcon, DatabaseIcon, FileSpreadsheetIcon, FileTextIcon, GlobeIcon, KeyboardIcon, LayersIcon, LinkIcon, ListChecksIcon, type LucideIcon, Minimize2Icon, MousePointerClickIcon, MoveVerticalIcon, PencilIcon, PresentationIcon, TableIcon, TerminalIcon, UndoIcon, WrenchIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Highlighted, Markdown } from "~/components/Markdown";
import type { ToolPart, WorkPart } from "~/components/Timeline";
import { appOf, toolAnswer } from "~/lib/panel";
import { cn } from "~/lib/utils";

/** Icons by tool name; a tool that isn't listed gets a wrench. */
const ICONS: Record<string, LucideIcon> = { web_fetch: GlobeIcon, get_time: ClockIcon, bash: TerminalIcon };

const times = (verb: string) => (n: number) => `${verb} ${n === 1 ? "once" : `${n} times`}`;
const counted = (verb: string, what: string) => (n: number) => `${verb} ${n} ${what}${n === 1 ? "" : "s"}`;
/** The browser agent's tools: an icon, and what several calls are together. Their rows are worded in browser/tools.ts. */
const BROWSER: Record<string, [LucideIcon, (n: number) => string]> = {
  windchill_query: [DatabaseIcon, (n) => `ran ${n} Windchill quer${n === 1 ? "y" : "ies"}`],
  windchill_schema: [BookOpenIcon, counted("looked up", "Windchill type")],
  windchill_change: [PencilIcon, counted("sent", "Windchill change")],
  run_js: [CodeIcon, counted("ran", "sandbox script")],
  list_tabs: [AppWindowIcon, () => "looked at your tabs"],
  open_tab: [AppWindowIcon, counted("opened", "tab")],
  switch_tab: [AppWindowIcon, times("switched tab")],
  close_tab: [AppWindowIcon, counted("closed", "tab")],
  navigate: [GlobeIcon, times("navigated")],
  read_page: [FileTextIcon, counted("read", "page")],
  click: [MousePointerClickIcon, times("clicked")],
  hover: [MousePointerClickIcon, times("hovered")],
  set_checked: [MousePointerClickIcon, counted("set", "checkbox")],
  select_option: [MousePointerClickIcon, counted("selected", "option")],
  type_text: [KeyboardIcon, times("typed")],
  press_key: [KeyboardIcon, counted("pressed", "key")],
  scroll: [MoveVerticalIcon, times("scrolled")],
  wait_for: [ClockIcon, times("waited")],
  screenshot: [CameraIcon, counted("took", "screenshot")],
  update_plan: [ListChecksIcon, () => "updated the plan"],
  load_skill: [BookOpenIcon, counted("read", "skill")],
  eve__skill: [BookOpenIcon, counted("read", "skill")],
  extract_table: [TableIcon, counted("extracted", "table")],
  extract_links: [LinkIcon, times("extracted links")],
  run_script: [CodeIcon, counted("ran", "page script")],
  // both agents have these
  list_workbooks: [FileSpreadsheetIcon, () => "looked at your workbooks"],
  create_workbook: [FileSpreadsheetIcon, counted("made", "workbook")],
  inspect_workbook: [FileSpreadsheetIcon, () => "looked at the workbook"],
  read_cells: [TableIcon, times("read cells")],
  write_cells: [PencilIcon, times("wrote cells")],
  copy_cells: [PencilIcon, times("copied cells")],
  format_cells: [PencilIcon, times("formatted cells")],
  highlight_cells: [PencilIcon, times("highlighted cells")],
  arrange_cells: [TableIcon, times("arranged rows")],
  change_sheet: [FileSpreadsheetIcon, times("changed sheets")],
  undo_changes: [UndoIcon, () => "undid changes"],
  list_documents: [PresentationIcon, () => "looked at your documents"],
  create_document: [PresentationIcon, counted("made", "document")],
  read_document: [PresentationIcon, () => "read the document"],
  write_slides: [PencilIcon, times("wrote slides")],
  edit_document: [PencilIcon, times("edited the document")],
  undo_document: [UndoIcon, () => "undid changes"],
  list_comparisons: [LayersIcon, () => "looked at your drawing comparisons"],
  read_comparison: [LayersIcon, counted("read", "comparison")],
  edit_comparison: [PencilIcon, times("changed a comparison")],
};

const show = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

const commandOf = (part: ToolPart): string | null => {
  const input: unknown = part.input;
  return part.name === "bash" && input && typeof input === "object" && "command" in input ? String(input.command).trim() : null;
};

/** A command can finish and still have failed. */
const exitCodeOf = (part: ToolPart): number => {
  const out: unknown = part.output;
  return out && typeof out === "object" && "exitCode" in out && typeof out.exitCode === "number" ? out.exitCode : 0;
};

/** "Web fetch · https://example.com": the tool, then the first text argument. */
function toolLabel(part: ToolPart): string {
  // a command speaks for itself, as in T3
  const command = commandOf(part);
  if (command) return command.replace(/\s+/g, " ");
  if (appOf(part.name)) {
    const { range, cell, name, workbook, document } = (part.input ?? {}) as Record<string, string | undefined>;
    const words = part.name.replace(/_/g, " ");
    const on = range ?? cell ?? name ?? workbook ?? document;
    return toolAnswer(part).summary ?? words.charAt(0).toUpperCase() + words.slice(1) + (on ? ` · ${on}` : "");
  }
  if (part.name in BROWSER) return part.label;
  const name = (part.label || part.name).replace(/_/g, " ");
  const label = name.charAt(0).toUpperCase() + name.slice(1);
  const input: unknown = part.input;
  const arg = input && typeof input === "object" ? Object.values(input).find((v) => typeof v === "string" && v) : undefined;
  return typeof arg === "string" && !label.includes(arg) ? `${label} · ${arg}` : label;
}

/** A thought as one line, without its Markdown marks; the row cuts it off where it ends. */
const thoughtLine = (text: string) => text.slice(0, 2048).replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim() || "Thought";

/** While it works, as in T3: a thought's heading, or else its first sentence. */
const thoughtNow = (text: string) =>
  thoughtLine(/^\s*\*\*([^*\n]+)\*\*\s*(?:\n|$)/.exec(text)?.[1] ?? text).replace(/^(.*?[.?!])\s.*$/, "$1");

const failedTool = (part: ToolPart) =>
  part.state === "failed" || part.state === "rejected" || exitCodeOf(part) !== 0;

/** "Ran 3 commands, read 1 page". */
function summary(parts: ToolPart[]): string {
  const counts = new Map<string, number>();
  for (const part of parts) counts.set(part.name, (counts.get(part.name) ?? 0) + 1);
  const said = [...counts].map(([name, n]) => {
    if (name in BROWSER) return BROWSER[name]![1](n);
    const s = n === 1 ? "" : "s";
    if (name === "bash") return `ran ${n} command${s}`;
    if (name === "web_fetch") return `read ${n} page${s}`;
    if (name === "get_time") return n === 1 ? "checked the time" : `checked the time ${n} times`;
    return `used ${name.replace(/_/g, " ")} ${n} time${s}`;
  });
  const line = said.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

const iconOf = (part: WorkPart) => (part.type === "tool" ? (ICONS[part.name] ?? BROWSER[part.name]?.[0] ?? WrenchIcon) : BrainIcon);
const labelOf = (part: WorkPart) => (part.type === "tool" ? toolLabel(part) : thoughtLine(part.text));

const ROW = 28;

/** The model is busy and there is nothing newer to show. */
export const Thinking = () => <Line icon={BrainIcon} label="Thinking" live />;

/** The chat got too long for the model, so everything but its newest messages is summed up. */
export const Compacting = () => <Line icon={Minimize2Icon} label="Compacting context" live />;
export const Compacted = () => <Line icon={Minimize2Icon} label="Context compacted" />;

/**
 * Several steps in a row, as one line. While they run, that line names what runs now, and the
 * latest thought stays above it.
 */
export function WorkGroup({ parts, live }: { parts: WorkPart[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const tools = parts.filter((x) => x.type === "tool");
  const newest = parts.at(-1)!;
  const toggle = { open, onToggle: () => setOpen((v) => !v) };
  const thought = parts.findLast((x) => x.type === "reasoning");
  // after a thought or a failed call, the next thing is the model thinking
  const now = newest.type === "tool" && !failedTool(newest) ? newest : null;
  return (
    <div>
      {live && !open && thought && <Line icon={BrainIcon} label={thoughtNow(thought.text)} {...toggle} />}
      {live ? (
        <Line icon={now ? iconOf(now) : BrainIcon} label={now ? labelOf(now) : "Thinking"} live {...toggle} />
      ) : (
        <Line icon={iconOf(tools[0]!)} label={summary(tools)} {...toggle} />
      )}
      {open && (
        <GroupRows rows={parts.length} live={live}>
          {parts.map((part, i) => (
            <WorkRow key={part.type === "tool" ? part.callId : i} part={part} live={live && part === now} nested />
          ))}
        </GroupRows>
      )}
    </div>
  );
}

/** The open group: it grows to about ten rows, plus whatever you open inside it, then scrolls. */
function GroupRows({ rows, live, children }: { rows: number; live: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(live);
  const [extra, setExtra] = useState(0);
  const [fade, setFade] = useState({ top: false, bottom: false });

  const measure = () => {
    const el = box.current;
    if (!el) return;
    const left = el.scrollHeight - el.clientHeight - el.scrollTop;
    atEnd.current = left < ROW;
    const next = { top: el.scrollTop > 1, bottom: left > 1 };
    setFade((now) => (now.top === next.top && now.bottom === next.bottom ? now : next));
  };

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const read = () => {
      setExtra(Math.max(0, el.offsetHeight - rows * ROW));
      if (live && atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
      measure();
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    if (box.current) watch.observe(box.current);
    return () => watch.disconnect();
  }, [rows, live]);

  const mask = `linear-gradient(to bottom, ${fade.top ? "transparent" : "black"}, black 1.5rem, black calc(100% - 1.5rem), ${fade.bottom ? "transparent" : "black"})`;
  return (
    <div
      ref={box}
      onScroll={measure}
      tabIndex={fade.top || fade.bottom ? 0 : -1}
      role="region"
      aria-label="Tool calls"
      style={{
        maxHeight: `calc(min(18rem, 50dvh) + ${extra}px)`,
        ...(fade.top || fade.bottom ? { maskImage: mask } : {}),
      }}
      className="ms-4 overflow-x-hidden overflow-y-auto rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset"
    >
      <div ref={list} className="flex min-w-0 flex-col">
        {children}
      </div>
    </div>
  );
}

/** An icon and one line of text, cut off where it doesn't fit. With `onToggle` it opens something. */
function Line(p: { icon: LucideIcon; label: ReactNode; live?: boolean; open?: boolean; failed?: boolean; nested?: boolean; onToggle?: () => void }) {
  const look = cn(
    "flex w-full min-w-0 items-center gap-1.5 rounded-md px-0.5 text-left text-sm leading-relaxed text-secondary-label",
    p.nested ? "min-h-7" : "py-0.5",
  );
  const inside = (
    <>
      <span className="flex size-6 shrink-0 items-center justify-center">
        <p.icon className={cn("size-4 stroke-2", p.failed ? "text-tool-error-icon/40" : "text-icon-muted")} />
      </span>
      <span className={cn("min-w-0 truncate", p.live && "live-tool-shine")}>{p.label}</span>
      {p.failed && <span className="sr-only">Failed</span>}
    </>
  );
  if (!p.onToggle) return <div className={look}>{inside}</div>;
  return (
    <button
      type="button"
      aria-expanded={p.open}
      onClick={p.onToggle}
      className={cn(
        look,
        "cursor-pointer transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset",
      )}
    >
      {inside}
    </button>
  );
}

/** One step of the agent's work: a line that opens to its details. */
export function WorkRow({ part, live, nested }: { part: WorkPart; live: boolean; nested?: boolean }) {
  const [open, setOpen] = useState(false);
  const tool = part.type === "tool" ? part : null;
  const failed = tool !== null && failedTool(tool);
  const label = open && !tool ? "Thought" : labelOf(part);

  return (
    <div>
      <Line icon={iconOf(part)} label={label} live={live} open={open} failed={failed} nested={nested ?? false} onToggle={() => setOpen((v) => !v)} />
      {open && (
        <div className="ms-8 mt-0.5 mb-1.5">
          {tool ? (
            commandOf(tool) ? (
              <CommandDetails command={commandOf(tool)!} part={tool} />
            ) : (
              <ToolDetails part={tool} />
            )
          ) : (
            part.type === "reasoning" && <Markdown text={part.text} />
          )}
        </div>
      )}
    </div>
  );
}

/** Everything inside an opened call. */
const DETAILS =
  "space-y-1.5 font-mono text-(length:--font-size-code) leading-relaxed break-words whitespace-pre-wrap select-text";

/** The whole command, then what it printed, then the exit code if it failed. */
function CommandDetails({ command, part }: { command: string; part: ToolPart }) {
  const out = part.output && typeof part.output === "object" ? (part.output as Record<string, unknown>) : null;
  const text = out ? [out.stdout, out.stderr].filter((s) => typeof s === "string" && s).join("\n").trimEnd() : "";
  const exit = exitCodeOf(part);
  return (
    <div className={DETAILS}>
      <div className="text-foreground/85">
        <Highlighted source={command} language="shellscript" />
      </div>
      {text ? (
        <div className="max-h-80 overflow-auto text-muted-foreground">
          {out?.truncated === true && <div className="italic">Some output not shown</div>}
          {text}
        </div>
      ) : part.error ? (
        <div className="max-h-80 overflow-auto text-destructive">{part.error.message}</div>
      ) : (
        out && <div className="text-muted-foreground italic">No output.</div>
      )}
      {exit !== 0 && <div className="text-destructive">exit {exit}</div>}
    </div>
  );
}

/** Each argument as "name value", then what came back: all in the code font, as in T3. */
function ToolDetails({ part }: { part: ToolPart }) {
  const input: unknown = part.input;
  const args = input && typeof input === "object" && !Array.isArray(input) ? Object.entries(input) : [];
  const image = part.output && typeof part.output === "object" && "image" in part.output ? String(part.output.image) : null;
  const output = part.output === undefined || image ? "" : (toolAnswer(part).text ?? show(part.output));
  return (
    <div className={DETAILS}>
      {part.state === "streaming" ? (
        <div className="text-muted-foreground">{part.inputText}</div>
      ) : (
        args.map(([name, value]) => (
          <div key={name} className="text-foreground/85">
            <span className="text-muted-foreground">{name} </span>
            {name === "code" ? <Highlighted source={String(value)} language="javascript" /> : typeof value === "string" ? value : JSON.stringify(value)}
          </div>
        ))
      )}
      {image && <img src={image} alt="Screenshot" className="max-h-80 rounded-md border border-border" />}
      {part.error ? (
        <div className="max-h-80 overflow-auto text-destructive">{part.error.message}</div>
      ) : (
        output && (
          <div className="max-h-80 overflow-auto text-muted-foreground">
            {/^\s*[{[]/.test(output) ? <Highlighted source={output} language="json" /> : output}
          </div>
        )
      )}
    </div>
  );
}
