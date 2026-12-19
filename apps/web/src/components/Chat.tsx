import { ArrowDownIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { Composer, drafts, type Picture } from "~/components/Composer";
import { Question } from "~/components/Question";
import { Queue } from "~/components/Queue";
import { Rail } from "~/components/Rail";
import { Skeleton } from "~/components/Skeleton";
import { Ended, NotOpened } from "~/components/Ended";
import { textOfParts, Timeline } from "~/components/Timeline";
import { isMark } from "~/lib/compacted";
import { EveChat } from "~/components/EveChat";
import { Button } from "~/components/ui/button";
import { type AgentKind, type ChatAgent, inPanel } from "~/lib/agent";
import { chatAgent, chatMessages, joinChat, type Joined, type Model } from "~/lib/chats";
import { type ChatPart, handovers, newPart, nextPart, openPart } from "~/lib/history";
import { keepSent } from "~/lib/pictures";
import { type Queued, taken } from "~/lib/queue";
import { recall, remember } from "~/lib/utils";
import { offer, toolAnswer, type Touched } from "~/lib/panel";

/** How many messages to show at first, and how many to add each time the reader nears the oldest. */
const PAGE = 24;
const STEP = 8;
/** Load older messages this many pixels before they are needed. */
const AHEAD = 1200;

/** Loaded when it is first used: it brings pi along. */
const BrowserChat = lazy(() => import("~/components/BrowserChat"));

export interface ChatProps {
  /** reopen this chat; null starts a new one with the first message */
  sessionId: string | null;
  models: Model[];
  onSession: (id: string) => void;
  onBusy: (busy: boolean) => void;
  onFirstMessage: (text: string, model: Model | undefined) => void;
  /** the user sent a message or answered a question */
  onActivity: () => void;
  onNew: () => void;
}
export interface AgentPaneProps extends ChatProps {
  /** the chat, which can have begun with the other agent; null before the first message */
  chatId: string | null;
  /** this agent's part of it; `sessionId` is the session to resume */
  part: ChatPart;
  draftKey: string;
  model: Model | undefined;
  onModel: (id: string) => void;
  /** go on with this agent. `seen` is how many of your messages are on screen, `finished` whether the last one was answered */
  onKind: (kind: AgentKind, seen: number, finished: boolean) => void;
  /** go on with the same agent in a new session, because it no longer has this one */
  onContinue: () => void;
}

/** The side panel is there for the page beside it, so it opens with the browser agent every time. */
let panelKind: AgentKind = "browser";

/**
 * A chat is one conversation in the gateway's store. The agent you pick answers the next message,
 * and gets everything that was said before from there.
 */
export function Chat(p: ChatProps) {
  const [model, setModel] = useState(() => recall("model"));
  const onModel = useCallback((id: string) => {
    setModel(id);
    remember("model", id);
  }, []);
  const [open, setOpen] = useState<{ key: number; part: ChatPart } | null>(() =>
    p.sessionId ? null : { key: 0, part: newPart(inPanel ? panelKind : recall("agent") === "browser" ? "browser" : "eve") },
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [, switching] = useTransition();
  const chat = useRef(p.sessionId);
  /** the open part's session, which begins with its first message */
  const session = useRef<string | null>(null);
  const busy = useRef(false);
  /** counts requests to show a part, so only the newest one does */
  const turn = useRef(0);

  const show = useCallback((part: ChatPart) => {
    session.current = part.session;
    setFailure(null);
    switching(() => setOpen((o) => ({ key: (o?.key ?? 0) + 1, part }))); // the old composer stays until the new one is there
  }, []);
  /** Loads a part and shows it, unless something else happened in the meantime. */
  const load = useCallback(
    async (loading: () => Promise<ChatPart | undefined>, quiet = false) => {
      const mine = ++turn.current;
      const stale = () => mine !== turn.current || busy.current;
      try {
        const part = await loading();
        if (part && !stale()) show(part);
      } catch (e) {
        if (!stale() && !quiet) setFailure(e instanceof Error ? e.message : String(e));
      }
    },
    [show],
  );
  const reopen = useCallback(() => void load(() => openPart(chat.current!)), [load]);
  useEffect(() => {
    if (chat.current) reopen();
    return () => void turn.current++;
  }, [reopen]);

  // the same chat can be open in the side panel and go on there with the other agent
  const part = open?.part;
  useEffect(() => {
    const check = () => {
      const id = chat.current;
      if (!id || !part || busy.current) return;
      void load(async () => {
        if (session.current) {
          const agent = await chatAgent(id);
          return agent && agent.session !== session.current && !part.past.some((x) => x.session === agent.session) ? openPart(id) : undefined;
        }
        if ((await chatMessages(id)).at(-1)?.id === part.after) return;
        const now = await openPart(id);
        if (now.kind === part.kind) return now;
        const found = await nextPart(id, now, part.kind, 0, false);
        return found && { ...found, back: now };
      }, true);
    };
    addEventListener("focus", check);
    return () => removeEventListener("focus", check);
  }, [part, load]);

  const next = (kind: AgentKind, seen: number, finished: boolean, gone = false) => {
    const id = chat.current;
    if (!part) return;
    if (!id) return switching(() => setOpen((o) => ({ key: o!.key + 1, part: newPart(kind) })));
    const from = { ...part, session: session.current };
    if (!from.session && from.back?.kind === kind) return show(from.back);
    void load(async () => {
      const found = await nextPart(id, from, kind, seen, finished);
      if (found) return { ...found, back: gone ? undefined : from };
      if (gone) throw new Error("This chat isn't in the gateway's store.");
      p.onNew(); // nothing was stored, so there is nothing to go on with
    });
  };

  if (failure && !part) return <NotOpened message={failure} onRetry={reopen} onNew={p.onNew} />;
  if (!open || !part) return <Loading />;
  const Pane = part.kind === "browser" ? BrowserChat : EveChat;
  return (
    <Suspense fallback={<Loading />}>
      <Pane
        {...p}
        key={open.key}
        sessionId={part.session}
        chatId={chat.current}
        part={part}
        draftKey={p.sessionId ?? "new"}
        model={p.models.find((m) => m.id === model) ?? p.models[0]}
        onModel={onModel}
        onSession={(id) => {
          if (session.current === id) return;
          session.current = id;
          if (chat.current && part.after) void join(chat.current, { kind: part.kind, session: id, after: part.after, past: part.past });
          else {
            chat.current = id;
            p.onSession(id);
          }
        }}
        onBusy={(now) => {
          busy.current = now;
          p.onBusy(now);
        }}
        onKind={(kind, seen, finished) => {
          if (kind === part.kind) return;
          if (inPanel) panelKind = kind;
          else remember("agent", kind);
          next(kind, seen, finished);
        }}
        onContinue={() => next(part.kind, 0, false, true)}
      />
      {failure && <ErrorLine message={failure} />}
    </Suspense>
  );
}

/** Notes in the store who has the chat now; without it the chat would open with the agent before. */
async function join(chat: string, agent: Joined) {
  for (let tries = 0; tries < 4; tries++) {
    try {
      return await joinChat(chat, agent);
    } catch (e) {
      console.warn("The gateway didn't note which agent has this chat", e);
      await new Promise((done) => setTimeout(done, 1500));
    }
  }
}

const Loading = () => (
  <div className="min-h-0 flex-1 overflow-hidden chat-lane-scroll pt-6">
    <div className="mx-auto w-full max-w-(--chat-content-max-width)">
      <Skeleton />
    </div>
  </div>
);

/** The conversation and the composer, whichever agent answers. */
export function ChatView(p: AgentPaneProps & { agent: ChatAgent; kind: AgentKind; /** more choices beside the model */ controls?: ReactNode; /** nothing can be sent, and this says why */ blocked?: ReactNode }) {
  const { models, agent, model: chosen, onModel } = p;
  const resuming = agent.status === "resuming";
  const running = agent.status === "busy";
  const { questions, ended } = agent;
  const { earlier } = p.part;
  const messages = useMemo(() => (earlier.length ? [...earlier, ...agent.messages] : agent.messages), [earlier, agent.messages]);
  const taking = useMemo(() => handovers(p.part), [p.part]);
  const empty = messages.length === 0;
  // the timeline already shows this one under the turn it ended
  const newest = agent.turns.at(-1);
  const failure = newest?.error?.message;

  const { onBusy } = p;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current !== running) onBusy(running);
    wasRunning.current = running;
  }, [running, onBusy]);

  // a workbook or document that the agent works on opens beside the chat
  const newestMessage = agent.messages.at(-1);
  const { app: touchedApp, id: touchedId } = (running && newestMessage ? newestMessage.parts.reduce<Touched | undefined>((last, x) => (x.type === "tool" ? (toolAnswer(x).touched ?? last) : last), undefined) : undefined) ?? {};
  useEffect(() => {
    if (touchedApp && touchedId) offer(touchedApp, touchedId);
  }, [touchedApp, touchedId]);

  // Follow the reply while the reader is at the bottom, and leave them alone once they scroll up.
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const toEnd = useCallback((behavior: ScrollBehavior = "instant") => {
    stick.current = true;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior });
  }, []);
  useLayoutEffect(() => {
    const view = scroller.current;
    if (!content.current || !view) return;
    // new text, and also zooming or resizing the window, which re-wraps all of it
    const resized = new ResizeObserver(() => {
      view.style.setProperty("--scroll-gutter", `${(view.offsetWidth - view.clientWidth) / 2}px`);
      if (stick.current) toEnd();
    });
    resized.observe(content.current);
    resized.observe(view);
    return () => resized.disconnect();
  }, [toEnd, empty]);

  // A long chat shows its newest messages; older ones join as the reader scrolls up. While they
  // follow the end the window moves along, and once they scroll up its start stays put.
  const count = messages.length;
  const [size, setSize] = useState(PAGE);
  const [pinned, setPinned] = useState<number | null>(null);
  const start = Math.min(pinned ?? Infinity, Math.max(0, count - size));
  const anchor = useRef<{ el: Element; top: number } | null>(null);
  const older = () => {
    const el = content.current?.querySelector("[role=log]")?.firstElementChild;
    if (!el || anchor.current) return;
    anchor.current = { el, top: el.getBoundingClientRect().top };
    setPinned(Math.max(0, start - STEP));
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    const from = anchor.current;
    anchor.current = null;
    // what was on screen stays where it was
    if (el && from) el.scrollTop += from.el.getBoundingClientRect().top - from.top;
    // too short to scroll, so the reader could never ask for more
    else if (el && start > 0 && el.scrollHeight < el.clientHeight + AHEAD) setSize((n) => n + PAGE);
  }, [start, count]);

  const scrolled = useRef({ top: 0, height: 0 });
  const onScroll = () => {
    const el = scroller.current!;
    const { top, height } = scrolled.current;
    scrolled.current = { top: el.scrollTop, height: el.scrollHeight };
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    // Only moving up is leaving: a fast reply can also outgrow the view between two scroll events.
    if (atEnd) stick.current = true;
    else if (el.scrollTop < top - 1 && el.scrollHeight >= height) stick.current = false;
    setAway(!stick.current);
    if (stick.current) setPinned(null);
    else if (start > 0 && el.scrollTop < AHEAD) older();
    else setPinned(start);
  };

  const deliver = ({ text, pictures, model: used }: Omit<Queued, "id">) => {
    if (empty) p.onFirstMessage(text.split("\n")[0]!.slice(0, 120) || pictures[0]?.filename || "New chat", chosen);
    p.onActivity();
    stick.current = true;
    pictures.forEach(keepSent);
    agent.send({ text, pictures, model: used });
  };

  // Messages sent while the agent works wait for the reply to end, or for "Send now".
  const [queue, setQueue] = useState<Queued[]>(agent.waiting);
  const [editing, setEditing] = useState<string | null>(null);
  // T3: after a stop or a failure the queue waits until you send something yourself
  const held = newest?.outcome === "cancelled" || newest?.outcome === "failed" || agent.error !== undefined;
  const idle = !running && !resuming && !ended && questions.length === 0;
  useEffect(() => {
    if (!idle || held || editing || !queue[0]) return;
    setQueue(queue.slice(1));
    deliver(queue[0]);
  });

  const send = (text: string, pictures: Picture[], sendNow: boolean) => {
    const item = { text, pictures, model: chosen?.id ?? null };
    if (editing) {
      setQueue((all) => all.map((q) => (q.id === editing ? { ...item, id: q.id } : q)));
      setEditing(null);
    } else if (running && !sendNow) {
      stick.current = true;
      setQueue((all) => [...all, { ...item, id: crypto.randomUUID() }]);
    } else deliver(item);
  };
  const sendNow = (id: string | undefined) => {
    const item = queue.find((q) => q.id === id);
    if (!item || resuming || ended) return;
    setQueue(queue.filter((q) => q !== item));
    deliver(item);
  };
  const edit = (id: string | undefined) => {
    const item = queue.find((q) => q.id === id);
    if (!item) return;
    drafts.set(`queued:${item.id}`, item);
    setEditing(item.id);
  };

  // Leaving the chat or closing the page: the agent takes the queue over.
  useEffect(() => {
    now.current.agent.enter();
    const hide = () => {
      const { agent, queue, held } = now.current;
      agent.leave(queue, held, true);
      if (!held) setQueue([]);
    };
    const ask = (e: BeforeUnloadEvent) => {
      const { agent, queue, held } = now.current;
      if (queue.length && agent.losesOnClose(queue, held)) e.preventDefault();
    };
    addEventListener("pagehide", hide);
    addEventListener("beforeunload", ask);
    return () => {
      removeEventListener("pagehide", hide);
      removeEventListener("beforeunload", ask);
      const { agent, queue, held } = now.current;
      agent.leave(queue, held, false);
    };
  }, []);

  // the composer and the rail are memoized, so give them functions that never change
  const latest = { send, sendNow, edit, queue, held, agent, messages, start, onKind: p.onKind };
  const now = useRef(latest);
  now.current = latest;
  const onSend = useCallback((text: string, pictures: Picture[], at: boolean) => now.current.send(text, pictures, at), []);
  const onSendNow = useCallback((id: string) => now.current.sendNow(id), []);
  const onSendNext = useCallback(() => now.current.sendNow(now.current.queue[0]?.id), []);
  const onEdit = useCallback((id: string) => now.current.edit(id), []);
  const onEditLast = useCallback(() => now.current.edit(now.current.queue.at(-1)?.id), []);
  const onCancelEdit = useCallback(() => setEditing(null), []);
  const onRemove = useCallback((id: string) => setQueue((all) => all.filter((q) => q.id !== id)), []);
  const onStop = useCallback(() => now.current.agent.stop(), []);
  const onKind = useCallback((kind: AgentKind) => {
    const { agent, messages, onKind } = now.current;
    onKind(kind, messages.filter((m) => m.role === "user").length, agent.turns.at(-1)?.outcome === "completed");
  }, []);
  const preview = useCallback((id: string) => {
    const { messages } = now.current;
    const i = messages.findIndex((m) => m.id === id);
    const reply = messages.slice(i + 1, i + 3).find((m) => !isMark(m));
    return {
      text: (messages[i] && textOfParts(messages[i].parts)) || "Picture",
      reply: reply?.role === "assistant" ? plain(textOfParts(reply.parts)) : "",
    };
  }, []);
  const onJump = useCallback((id: string) => {
    const i = now.current.messages.findIndex((m) => m.id === id);
    const far = i < now.current.start;
    stick.current = false;
    flushSync(() => {
      setAway(true);
      setPinned(Math.max(0, Math.min(now.current.start, i - 2)));
    });
    const el = scroller.current?.querySelector(`[data-turn="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ block: "start", behavior: far ? "instant" : "smooth" });
  }, []);

  // The agent no longer has its part, after a restart for example. The gateway still has the
  // conversation, so the agent gets it from there and goes on in a new session.
  const { gone } = agent;
  const { onContinue } = p;
  const lost = useRef(onContinue);
  lost.current = onContinue;
  useEffect(() => {
    if (gone) lost.current();
  }, [gone]);
  const unanswered = p.sessionId !== null && agent.messages.length === 0;

  const composer = ended ? (
    <Ended action="Continue" onAction={onContinue}>
      This session has ended. You can go on in a new one.
    </Ended>
  ) : (
    <Composer
      key={editing ?? "new"}
      draftKey={editing ? `queued:${editing}` : p.draftKey}
      editing={editing !== null}
      onCancelEdit={onCancelEdit}
      onSendNext={onSendNext}
      onEditLast={onEditLast}
      disabled={resuming || gone || p.blocked !== undefined}
      running={running && agent.started}
      starting={running && !agent.started}
      models={models}
      model={chosen}
      onModel={onModel}
      kind={p.kind}
      onKind={onKind}
      settled={!running && !resuming && !gone && queue.length === 0 && questions.length === 0}
      controls={p.controls}
      onSend={onSend}
      onStop={onStop}
    />
  );

  const asked = messages.flatMap((m) => (m.role === "user" ? [m.id] : [])).join("\n");

  const waiting = p.sessionId ? taken.get(p.sessionId) : undefined;
  const stillWaiting = running && waiting && agent.messages.filter((m) => m.role === "user").length <= waiting.after;

  if (empty && !p.chatId) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-10 chat-lane pb-[18vh]">
        <h2 className="w-full text-center text-2xl font-normal tracking-tight text-foreground sm:text-3xl">
          What should we work on?
        </h2>
        {p.blocked}
        {composer}
        {agent.error && <ErrorLine message={agent.error} />}
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Rail scroller={scroller} ids={asked} from={start} preview={preview} onJump={onJump} />
      <div
        ref={scroller}
        onScroll={onScroll}
        className="topbar-scroll-fade min-h-0 flex-1 overflow-y-auto chat-lane-scroll [scrollbar-gutter:stable_both-edges]"
      >
        <div ref={content} className="mx-auto w-full max-w-(--chat-content-max-width) pt-6 pb-10">
          {(resuming || gone) && unanswered ? (
            <Skeleton />
          ) : (
            <Timeline messages={start ? messages.slice(start) : messages} sessionId={p.chatId} handovers={taking.at} next={taking.now} first={agent.messages[0]?.id} turns={agent.turns} running={running} waiting={questions.length > 0} compacting={agent.compacting} files={agent.files} />
          )}
          {questions.map((q) => (
            <Question
              key={q.interactionId}
              question={q}
              disabled={resuming}
              onAnswer={(a) => {
                p.onActivity();
                agent.answer(a);
              }}
            />
          ))}
          {agent.error && agent.error !== failure && <ErrorLine message={agent.error} />}
          {stillWaiting && <Queue taken queue={waiting.queue} running={running} />}
          <Queue
            queue={queue}
            editing={editing}
            held={held}
            running={running}
            onSendNow={onSendNow}
            onEdit={onEdit}
            onCancelEdit={onCancelEdit}
            onRemove={onRemove}
          />
        </div>
      </div>
      <div className="relative shrink-0 chat-lane pb-5">
        {away && (
          <div className="pointer-events-none absolute inset-x-0 -top-11 z-10 flex justify-center chat-lane *:pointer-events-auto">
            <Button variant="glass" size="sm-pill" onClick={() => toEnd("smooth")}>
              <ArrowDownIcon /> Scroll to end
            </Button>
          </div>
        )}
        {p.blocked && <div className="mb-3">{p.blocked}</div>}
        {composer}
      </div>
    </div>
  );
}

/** Markdown without its marks, for the rail's short previews. */
const plain = (text: string) =>
  text
    .slice(0, 600)
    .replace(/```\w*|[*`]+|^\s*(?:#+|>|[-+])\s+/gm, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");

function ErrorLine({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="mx-auto mt-3 w-full max-w-(--chat-content-max-width) rounded-lg bg-error-surface px-3 py-2 text-sm wrap-anywhere text-error-foreground"
    >
      {message}
    </p>
  );
}
