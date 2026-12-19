import { activeTurn, activity, openInteractions, session, turns } from "eve/events";
import { useEveAgent } from "eve/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { extension } from "~/browser/bridge";
import { type AgentPaneProps, ChatView } from "~/components/Chat";
import { inPanel } from "~/lib/agent";
import { marked } from "~/lib/compacted";
import { FROM_HEADER, handOver, MODEL_HEADER, messageOf, paused, taken, tooBigToLeave } from "~/lib/queue";
import { openNote } from "~/lib/panel";

/** What goes with a message for this turn only: the open workbook or document, also when it is the page beside the side panel. */
async function context(message: string) {
  const tab = inPanel ? await extension.call("working_tab", {}).catch(() => undefined) : undefined;
  const note = await openNote(tab?.text, message);
  return note ? { clientContext: note, headers: { "x-eve-chat-beside": "yes" } } : {};
}

/** A chat with the eve agent, which runs on the server. */
export function EveChat(p: AgentPaneProps) {
  const modelRef = useRef<string | undefined>(undefined);
  modelRef.current = p.model?.id;

  // what was said before this session, which the agent reads from the store
  const { chatId, part } = p;
  const from: Record<string, string> = chatId && part.after ? { [FROM_HEADER]: `${chatId}/${part.after}` } : {};

  const sessionRef = useRef(p.sessionId);
  const agent = useEveAgent({
    ...(p.sessionId ? { initialSession: { sessionId: p.sessionId, streamIndex: 0 }, resume: true } : {}),
    // read before every request, so a switch applies to the next message
    headers: (): Record<string, string> => ({ ...from, ...(modelRef.current && { [MODEL_HEADER]: modelRef.current }) }),
    onSessionChange: (s) => {
      if (!s?.sessionId) return;
      sessionRef.current = s.sessionId;
      p.onSession(s.sessionId);
    },
  });

  // the turns in which eve summed the chat up
  const { events } = agent;
  const read = useRef({ events: 0, started: new Map<string, string>(), turns: new Set<string>() });
  const summed = useMemo(() => {
    const now = read.current;
    if (events.length < now.events) read.current = { events: 0, started: new Map(), turns: new Set() };
    const { started } = read.current;
    for (const event of events.slice(read.current.events)) {
      if (event.type === "context.started" && event.data.kind === "compaction" && event.data.turnId) started.set(event.data.changeId, event.data.turnId);
      else if (event.type === "context.settled" && event.data.outcome === "completed" && started.has(event.data.changeId))
        read.current.turns = new Set([...read.current.turns, started.get(event.data.changeId)!]);
    }
    read.current.events = events.length;
    return read.current.turns;
  }, [events]);
  const messages = useMemo(() => marked(agent.messages, summed), [agent.messages, summed]);

  // eve retries a missing session for a while, so ask once whether it's there at all
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!p.sessionId) return;
    const abort = new AbortController();
    fetch(`/eve/v1/session/${encodeURIComponent(p.sessionId)}/stream`, { signal: abort.signal }).then(
      (res) => {
        setGone(res.status === 404);
        abort.abort(); // only the status matters
      },
      () => {},
    );
    return () => abort.abort();
  }, [p.sessionId]);

  return (
    <ChatView
      {...p}
      kind="eve"
      agent={{
        status: agent.status === "resuming" || agent.status === "busy" ? agent.status : "ready",
        messages,
        compacting: activity(agent.view).kind === "compacting",
        turns: turns(agent.view),
        started: activeTurn(agent.view) !== undefined,
        questions: openInteractions(agent.view).filter((i) => i.answer === undefined),
        ended: session(agent.view).status === "ended",
        gone,
        error: agent.error?.message,
        // eve steers a running reply with it, or starts one; a failure shows in agent.error and on the message
        send: ({ text, pictures, model }) =>
          void context(text)
            .then((more) => agent.send(messageOf({ text, pictures }), { ...more, ...((model || more.headers) && { headers: { ...from, ...(model && { [MODEL_HEADER]: model }), ...more.headers } }) }))
            .catch(() => {}),
        answer: (answer) => void agent.respond([answer]).catch(() => {}),
        stop: () => void agent.cancel().catch(() => {}),
        waiting: () => (p.sessionId && paused.get(p.sessionId)) || [],
        enter: () => {},
        // eve takes the queue over, so it still goes out
        leave: (queue, held, closing) => {
          const id = sessionRef.current;
          if (!id) return;
          paused.delete(id);
          if (!queue.length) return;
          if (held) paused.set(id, queue);
          else {
            taken.set(id, { queue, after: agent.messages.filter((m) => m.role === "user").length });
            handOver(id, queue, closing, from);
          }
        },
        // what can't be handed over in time would be lost
        losesOnClose: (queue, held) => held || tooBigToLeave(queue),
      }}
    />
  );
}
