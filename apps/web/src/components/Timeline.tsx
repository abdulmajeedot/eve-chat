import type { TurnObservation } from "eve/events";
import type { useEveAgent } from "eve/react";
import { ChevronDownIcon, ChevronRightIcon, FileSpreadsheetIcon, PresentationIcon } from "lucide-react";
import { Fragment, memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { type ChatFiles, NamedFiles } from "~/components/ChatFiles";
import { CopyButton } from "~/components/CopyButton";
import { Markdown } from "~/components/Markdown";
import { Pictures } from "~/components/Pictures";
import { Compacted, Compacting, Thinking, WorkGroup, WorkRow } from "~/components/WorkRow";
import type { AgentKind } from "~/lib/agent";
import { isMark } from "~/lib/compacted";
import { APPS, sidePanel, toolAnswer, type Touched } from "~/lib/panel";
import { pictureOf } from "~/lib/pictures";
import { cn, duration } from "~/lib/utils";

export type Message = ReturnType<typeof useEveAgent>["messages"][number];
export type Part = Message["parts"][number];
export type WorkPart = Extract<Part, { type: "reasoning" | "tool" }>;
export type ToolPart = Extract<WorkPart, { type: "tool" }>;

function isWork(part: Part): part is WorkPart {
  if (part.type === "reasoning") return part.text.trim() !== "";
  return part.type === "tool" && part.kind !== "control" && !part.hidden;
}
export const textOfParts = (parts: readonly Part[]) =>
  parts.flatMap((x) => (x.type === "text" && x.text.trim() ? [x.text] : [])).join("\n\n");

export function Timeline(p: {
  /** the newest message comes last; older ones may be left out */
  messages: readonly Message[];
  /** the chat in the store, which has the pictures; null for one that started here */
  sessionId: string | null;
  turns: readonly TurnObservation[];
  running: boolean;
  /** the agent is waiting for an answer, so nothing is in progress */
  waiting: boolean;
  /** the agent sums the chat up before it goes on */
  compacting: boolean;
  files?: ChatFiles | undefined;
  /** the messages with which another agent took over */
  handovers: ReadonlyMap<string, AgentKind>;
  /** the agent that takes over with the open part, which starts with message `first` */
  next: AgentKind | undefined;
  first: string | undefined;
}) {
  const last = p.messages.findLast((m) => !isMark(m));
  const byId = useMemo(() => new Map(p.turns.map((t) => [t.turnId, t])), [p.turns]);
  const newest = p.turns.at(-1);
  // a message sent into a running reply splits it in two; how the turn ended belongs under the last part
  const ends = new Set(new Map(p.messages.flatMap((m) => (m.role === "user" || isMark(m) ? [] : [[m.metadata?.turnId, m.id] as const]))).values());
  return (
    <div className="flex flex-col gap-4" role="log" aria-label="Conversation">
      {p.messages.map((m) => {
        const taker = m.id === p.first ? p.next : p.handovers.get(m.id);
        const shown = isMark(m) ? (
          <Compacted />
        ) : m.role === "user" ? (
          <UserMessage message={m} sessionId={p.sessionId} />
        ) : (
          <AgentMessage message={m} live={p.running && m === last} waiting={(p.waiting || p.compacting) && m === last} files={p.files} {...outcome(ends.has(m.id) ? byId.get(m.metadata?.turnId ?? "") : undefined)} />
        );
        return (
          <Fragment key={m.id}>
            {taker && <Handover to={taker} />}
            {shown}
          </Fragment>
        );
      })}
      {p.next && !p.first && <Handover to={p.next} />}
      {/* sent, and nothing from the agent yet */}
      {p.running && last?.role === "user" && (
        <div>
          <Working since={newest?.status === "running" ? newest.startedAt : undefined} />
          {!p.waiting && !p.compacting && <Thinking />}
        </div>
      )}
      {p.running && p.compacting && <Compacting />}
    </div>
  );
}

/** From here on the other agent answers. */
const Handover = ({ to }: { to: AgentKind }) => (
  <p className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border/60 after:h-px after:flex-1 after:bg-border/60">
    {to === "browser" ? "Browser" : "Eve"} continues
  </p>
);

const reveal =
  "flex items-center opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100";

const UserMessage = memo(function UserMessage({ message, sessionId }: { message: Message; sessionId: string | null }) {
  const status = message.metadata?.status;
  const pictures = message.parts.flatMap((x) => (x.type === "file" ? [pictureOf(x, sessionId)] : []));
  const text = textOfParts(message.parts);
  return (
    <div data-turn={message.id} className="scroll-mt-6">
      <Pictures pictures={pictures} above={text !== ""} />
      {text && <UserBubble text={text} faded={status === "submitted"} note={status === "failed" ? "Not sent" : undefined} />}
    </div>
  );
});

export function UserBubble({ text, faded, note }: { text: string; faded?: boolean; note?: string }) {
  return (
    <div className="group flex flex-col items-end gap-1">
      <div className="relative max-w-[80%]">
        <div
          dir="auto"
          className={cn(
            "rounded-2xl bg-message p-3 transition-opacity",
            faded && "opacity-65",
          )}
        >
          <Markdown text={text} user />
        </div>
        {/* beside the bubble, so it doesn't hold an empty line open under it */}
        {!note && (
          <div className={cn(reveal, "absolute end-full top-1/2 me-2 -translate-y-1/2")}>
            <CopyButton text={text} />
          </div>
        )}
      </div>
      {note && <p className="pe-1 text-xs text-error-foreground">{note}</p>}
    </div>
  );
}

/** The line above the agent's work, while it works and after. */
const Header = ({ children }: { children: ReactNode }) => (
  <div className="mb-1.5 border-b border-border/60 pt-1 pb-2 text-sm leading-relaxed text-muted-foreground tabular-nums">
    {children}
  </div>
);

function Working({ since }: { since: string | undefined }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Header>
      <span className="px-1">{since ? `Working for ${duration(Math.max(0, now - Date.parse(since)))}` : "Working..."}</span>
    </Header>
  );
}

interface Outcome {
  since: string | undefined;
  ended: TurnObservation["outcome"];
  took: number | undefined;
  error: string | undefined;
}
/** Plain values, because eve makes new turn objects on every update and these messages are memoized. */
const outcome = (turn: TurnObservation | undefined): Outcome => ({
  since: turn?.startedAt,
  ended: turn?.outcome,
  took: turn?.startedAt && turn.endedAt ? Date.parse(turn.endedAt) - Date.parse(turn.startedAt) : undefined,
  error: turn?.error?.message,
});

const AgentMessage = memo(function AgentMessage(p: { message: Message; live: boolean; waiting: boolean; files: ChatFiles | undefined } & Outcome) {
  const { parts } = p.message;
  const [open, setOpen] = useState(false);
  const lastWork = parts.findLastIndex(isWork);

  // While it works, everything shows in order. Once done, the work folds away above the answer.
  const folded = !p.live && lastWork >= 0;
  const answer = folded ? parts.slice(lastWork + 1) : parts;
  const text = textOfParts(answer);

  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

  return (
    <div className="group min-w-0">
      {p.live && <Working since={p.since} />}
      {folded && (
        <Header>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="flex cursor-pointer items-center gap-1 rounded-md px-1 transition-colors outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset"
          >
            {p.took === undefined ? "Worked" : `Worked for ${duration(p.took)}`}
            <Chevron className="size-3.5 shrink-0" />
          </button>
        </Header>
      )}
      {folded && open && <Parts parts={parts.slice(0, lastWork + 1)} live={false} className="mb-2" />}
      <Parts parts={answer} live={p.live && !p.waiting} />
      {!p.live && <Made parts={parts} />}
      {!p.live && p.files && <NamedFiles text={text} files={p.files} />}
      {!p.live && p.ended === "cancelled" && <p className="mt-2 px-1 text-sm text-muted-foreground">Stopped</p>}
      {!p.live && p.ended === "failed" && (
        <p role="alert" className="mt-2 rounded-lg bg-error-surface px-3 py-2 text-sm wrap-anywhere text-error-foreground">
          {p.error ?? "The reply failed."}
        </p>
      )}
      {!p.live && text && (
        // reaches into the gap below, so it adds little height while hidden
        <div className={cn(reveal, "mt-0.5 -mb-3")}>
          <CopyButton text={text} />
        </div>
      )}
    </div>
  );
});

const LOOKED = new Set(["read_cells", "inspect_workbook", "read_document"]);
/** The workbooks and documents it made or changed, to open beside the chat. */
function Made({ parts }: { parts: readonly Part[] }) {
  const changed = new Map<string, Touched>();
  for (const part of parts) {
    if (part.type !== "tool" || LOOKED.has(part.name)) continue;
    const { touched } = toolAnswer(part);
    if (touched) changed.set(touched.id, touched);
  }
  if (!changed.size) return null;
  return (
    <ul aria-label="Made or changed" className="mt-2 flex flex-col gap-1.5 px-1">
      {[...changed.values()].map(({ app, id, name }) => (
        <li key={id}>
          <button
            type="button"
            title={`Open ${name}`}
            onClick={() => sidePanel.show(app, id)}
            className="flex h-9 max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            {app === "workbook" ? <FileSpreadsheetIcon aria-hidden className="size-4 shrink-0 text-icon-muted" /> : <PresentationIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />}
            <span className="min-w-0 truncate font-medium">{name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{APPS[app].one}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Work between two pieces of text belongs together, thoughts included, as in T3. */
function grouped(parts: readonly Part[]): (Part | WorkPart[])[] {
  const out: (Part | WorkPart[])[] = [];
  for (const part of parts) {
    if (isWork(part)) {
      const last = out.at(-1);
      if (Array.isArray(last)) last.push(part);
      else out.push([part]);
    } else if (part.type === "text" && part.text.trim()) out.push(part);
  }
  return out;
}

function Parts({ parts, live, className }: { parts: readonly Part[]; live: boolean; className?: string }) {
  const items = grouped(parts);
  const last = items.at(-1);
  // running steps say what goes on themselves, and so does text being written
  const quiet = live && !Array.isArray(last) && !(last?.type === "text" && last.state === "streaming");
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {items.map((item, i) => {
        const current = live && i === items.length - 1;
        if (Array.isArray(item))
          // a lone thought or call says more than "1 command" would
          return current || (item.length > 1 && item.some((x) => x.type === "tool")) ? (
            <WorkGroup key={i} parts={item} live={current} />
          ) : (
            <div key={i} className="flex flex-col">
              {item.map((x, n) => (
                <WorkRow key={n} part={x} live={false} />
              ))}
            </div>
          );
        if (item.type !== "text") return null;
        return (
          <div key={item.id ?? i} className="min-w-0 px-1 py-0.5">
            <Markdown text={item.text} streaming={live && item.state === "streaming"} />
          </div>
        );
      })}
      {quiet && <Thinking />}
    </div>
  );
}
