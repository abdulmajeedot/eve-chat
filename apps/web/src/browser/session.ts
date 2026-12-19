import { Agent, type AgentEvent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, type ImageContent, type Model as PiModel, normalizeContext, type UserMessage } from "@earendil-works/pi-ai";
import { streamSimple as streamChat } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as streamResponses } from "@earendil-works/pi-ai/api/openai-responses";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { type Asked, TooLong } from "@eve-chat/workbook/compact";
import type { TurnObservation } from "eve/events";
import { addressesIn, outside, siteOf } from "@eve-chat/workbook/guard";
import type { Place, Servers } from "../../../extension/src/protocol";
import { extension } from "~/browser/bridge";
import { load, type Saved, save } from "~/browser/saved";
import type { Files } from "~/browser/sandbox";
import { describeCall } from "~/browser/calls";
import { applied, compact, type Compacted } from "~/browser/compact";
import { earlierFor, NOTE } from "~/browser/earlier";
import { type Access, type Grants, inTab, nothing, opens, type Question, questionFor, withGrant } from "~/browser/gate";
import { type Details, INSTRUCTIONS, toolsFor } from "~/browser/tools";
import type { Picture } from "~/components/Composer";
import type { Message, Part, ToolPart } from "~/components/Timeline";
import { type Answer, type Ask, type ChatAgent, inPanel, newBrowserId, runningChats } from "~/lib/agent";
import type { Model, StoredMessage } from "~/lib/chats";
import { marked } from "~/lib/compacted";
import type { Queued } from "~/lib/queue";
import { openNote } from "~/lib/panel";

type View = Pick<ChatAgent, "status" | "messages" | "turns" | "started" | "compacting" | "questions" | "gone" | "error" | "files"> & { access: Access };
type Draft = { text: string; pictures: Picture[]; model: string | null };

/** The chat this session goes on with, when the chat didn't begin with it. */
export interface Joined {
  chat: string;
  /** what was said in it before */
  before: StoredMessage[];
  /** the chat's last session with this agent; its files, skills and tab carry over */
  previous: string | undefined;
}

/** The last text of a message names the working tab. It is for the model, not for the chat. */
const TAB_NOTE = "\n\n[Working tab: ";
/** The page sets its own title, and could write orders into it: one line, cut short, and marked as the page's words. */
function tabLine(text: string, site: string | undefined) {
  const line = text.replace(/\s+/g, " ").trim();
  const at = line.lastIndexOf(" — ");
  const [title, address] = at < 0 ? [line, ""] : [line.slice(0, at), line.slice(at)];
  return outside(`the tab's title and address, which ${site || "the page"} sets`, `${title.length > 80 ? `${title.slice(0, 79)}…` : title}${address.slice(0, 300)}`);
}

/** What a model still has room for, in characters: about four to a token, a quarter left free. */
const room = (model: Model) => model.contextTokens * 3;

/**
 * One chat with the browser agent, or its part of a chat that Eve answers in too. pi's loop runs in this page: it calls the model through the
 * agent server (which holds the gateway key) and the tools through the extension. It goes on while
 * you look at another chat, and ends with the page.
 */
export class BrowserSession {
  readonly id: string;
  /** the chat as the store and the sidebar know it */
  private readonly chat: string;
  private readonly before: StoredMessage[];
  private ready: Promise<void> = Promise.resolve();
  private log: Saved["log"] = [];
  private turns: TurnObservation[] = [];
  private skills = new Set<string>();
  private tab: number | undefined;
  private refs: Record<number, string> = {};
  private files: Files = {};
  private compacted: Compacted | undefined;
  private summed: string[] = [];
  private compacting = false;
  /** the model has just refused the chat as too long */
  private tooLong = false;

  private agent: Agent | undefined;
  private model!: Model;
  private status: View["status"];
  private gone = false;
  private error: string | undefined;
  private access: Access;
  private grants: Grants = nothing();
  /** the site that the call which runs now was allowed for */
  private site: string | undefined;
  private ask: { ask: Ask; settle: (answer: "yes" | "always" | "no") => void } | undefined;
  /** sent, but not read by the model yet */
  private unread: { message: UserMessage; failed?: true }[] = [];
  private stopped = false;
  private later: { queue: Queued[]; held: boolean } = { queue: [], held: false };

  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private current: View;

  /** The models to pick from; the page fetches them, so they can come after the first message. */
  models: Model[] = [];

  constructor(id: string | null, access: Access, joined: Joined | undefined) {
    this.id = id ?? newBrowserId();
    this.chat = joined?.chat ?? this.id;
    this.before = joined?.before ?? [];
    this.access = access;
    this.status = id ? "resuming" : "ready";
    this.current = this.draw();
    if (id)
      void load(id).then((saved) => {
        this.gone = !saved;
        if (saved) {
          this.restore(saved);
        }
        this.status = "ready";
        this.show();
      });
    else if (joined?.previous)
      this.ready = load(joined.previous).then((saved) => {
        if (!saved) return;
        this.skills = new Set(saved.skills);
        this.tab = saved.tab;
        this.files = saved.files ?? {};
        this.grants = withGrant(saved.grants ?? nothing(), this.grants);
        this.show();
      });
  }

  private restore(saved: Saved) {
    this.log = saved.log;
    // the page was closed during this one
    this.turns = saved.turns.map((t) => (t.status === "running" ? { ...t, status: "settled", outcome: "cancelled" } : t));
    this.skills = new Set(saved.skills);
    this.tab = saved.tab;
    this.files = saved.files ?? {};
    this.grants = saved.grants ?? nothing();
    this.compacted = saved.compacted;
    this.summed = saved.summed ?? [];
    this.agent = undefined; // made again from the log
  }

  /** The side panel and the full page can have the same chat open, and it goes on from the longer copy. */
  sync = async () => {
    if (this.status !== "ready" || this.gone) return;
    const saved = await load(this.id);
    if (!saved || saved.log.length <= this.log.length || this.status !== "ready") return;
    this.restore(saved);
    this.show();
  };

  // --- for React

  view = () => this.current;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private show() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.current = this.draw();
    for (const listener of this.listeners) listener();
  }
  /** A reply streams in faster than it needs to be drawn. */
  private showSoon() {
    this.timer ??= setTimeout(() => this.show(), 40);
  }

  // --- what you do

  send = (draft: Draft) => {
    if (this.status === "resuming" || this.gone) return;
    this.grants = withGrant(this.grants, { typed: addressesIn(draft.text) });
    const message: UserMessage = {
      role: "user",
      timestamp: Date.now(),
      content: [
        ...(draft.text ? [{ type: "text" as const, text: draft.text }] : []),
        ...draft.pictures.map((p) => ({ type: "image" as const, mimeType: p.mediaType, data: p.data.slice(p.data.indexOf(",") + 1) })),
      ],
    };
    this.unread = [...this.unread.filter((u) => !u.failed), { message }];
    if (this.status === "busy" && this.agent?.state.isStreaming) {
      // pi reads it after the tool that is running now
      this.agent.steer(message);
      this.show();
    } else if (this.status === "ready") void this.run(message, draft.model);
  };

  stop = () => {
    this.stopped = true;
    this.ask?.settle("no");
    this.agent?.clearAllQueues();
    this.agent?.abort();
  };

  answer = (answer: Answer) => {
    if (!this.ask || this.ask.ask.interactionId !== answer.interactionId || !("optionId" in answer)) return;
    this.ask.settle(answer.optionId === "always" ? "always" : answer.optionId === "allow" ? "yes" : "no");
  };

  setAccess = (access: Access) => {
    this.access = access;
    this.show();
  };

  waiting = () => this.later.queue;
  enter = () => {
    this.later = { queue: [], held: false };
  };
  leave = (queue: Queued[], held: boolean) => {
    this.later = { queue, held };
    this.next();
  };

  // --- the loop

  private async run(message: UserMessage, modelId: string | null) {
    const turnId = crypto.randomUUID();
    this.turns = [...this.turns, { turnId, status: "running", startedAt: new Date().toISOString() }];
    this.error = undefined;
    this.stopped = false;
    this.status = "busy";
    runningChats.set(this.chat, true);
    this.show();
    await this.ready;

    // in the side panel a message is about the page beside it, whatever the agent did last
    const tab = await extension.call("working_tab", inPanel ? {} : { tab_id: this.tab }).catch(() => undefined);
    this.tab = tab?.tab;
    if (tab?.site) this.grants = withGrant(this.grants, { read: [tab.site] }); // the page you look at is what you ask about
    const said = typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
    const open = await openNote(tab?.text, said);
    if (Array.isArray(message.content))
      message.content.push({ type: "text", text: `${TAB_NOTE}${tab ? `${tabLine(tab.text, tab.site)}${tab.text.includes(this.chat) ? " (this same chat)" : ""}` : "none is open"}]${open ? `\n${open}` : ""}` });

    for (let i = 0; i < 100 && !this.models.length && !this.stopped; i++) await new Promise((done) => setTimeout(done, 100));
    const model = this.models.find((m) => m.id === modelId) ?? this.models[0];
    if (model) this.model = model;

    const agent = model ? this.prepared() : undefined;
    try {
      if (!agent) throw new Error("The list of models didn't load. Is the agent server running?");
      if (!this.stopped) await agent.prompt(message);
      for (let i = 0; i < 2 && !this.stopped && this.refused(agent); i++) await agent.continue();
      // sent in the last moment of the reply, after pi's last look
      while (!this.stopped && agent.hasQueuedMessages()) {
        await agent.continue();
        if (this.refused(agent)) await agent.continue();
      }
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }

    const last = agent?.state.messages.at(-1);
    const failure = this.error ?? (last?.role === "assistant" && last.stopReason === "error" ? (last.errorMessage ?? "The reply failed.") : undefined);
    this.turns = this.turns.map((t) =>
      t.turnId !== turnId
        ? t
        : {
            ...t,
            status: "settled",
            endedAt: new Date().toISOString(),
            outcome: this.stopped ? "cancelled" : failure ? "failed" : "completed",
            ...(!this.stopped && failure && { error: { code: "browser_agent", message: failure } }),
          },
    );
    if (this.stopped || failure) this.unread = this.unread.map((u) => ({ ...u, failed: true }));
    this.error = undefined; // the turn shows it
    this.compacting = this.tooLong = false;
    this.status = "ready";
    this.save();
    runningChats.set(this.chat, false);
    this.show();
    if (this.stopped || failure) this.later.held = true;
    this.next();
  }

  /** A request that was too long is taken back, and goes out again after a summary. */
  private refused(agent: Agent): boolean {
    const last = agent.state.messages.at(-1);
    if (last?.role !== "assistant" || last.stopReason !== "error" || !isContextOverflow(last)) return false;
    agent.state.messages = agent.state.messages.slice(0, -1);
    if (this.log.at(-1)?.message === last) this.log = this.log.slice(0, -1);
    return (this.tooLong = true);
  }

  /** Before each request: sums the chat up when it is about to outgrow the model. */
  private async fitted(messages: AgentMessage[], signal: AbortSignal | undefined): Promise<AgentMessage[]> {
    const { tools } = this.agent!.state;
    try {
      const done = await compact({
        all: messages,
        done: this.compacted,
        window: this.model.contextTokens,
        fixed: INSTRUCTIONS.length + JSON.stringify(tools.map((t) => [t.name, t.description, t.parameters])).length,
        tooLong: this.tooLong,
        onStart: () => {
          this.compacting = true;
          this.show();
        },
        ask: (system, text) => this.summary(system, text, signal),
        signal,
      });
      if (done) {
        this.compacted = done;
        const turn = this.turns.at(-1)?.turnId;
        if (turn && !this.summed.includes(turn)) this.summed = [...this.summed, turn];
        this.save();
      }
    } catch (e) {
      if (!signal?.aborted) throw e; // you pressed Stop; the request after this ends right away
    }
    this.tooLong = false;
    if (this.compacting) {
      this.compacting = false;
      this.show();
    }
    return applied(messages, this.compacted);
  }

  private async summary(system: string, text: string, signal: AbortSignal | undefined): Promise<Asked> {
    const model = { ...this.piModel(), maxTokens: Math.min(16_384, this.model.contextTokens >> 2) };
    const options = { apiKey: "none", maxRetries: 2, signal, headers: { "x-eve-chat-id": this.chat, "x-eve-summary": "1" }, ...(this.model.thinks && { reasoning: "minimal" as const }) };
    const context = normalizeContext({ systemPrompt: system, messages: [{ role: "user", content: text, timestamp: Date.now() }] });
    const answer = await (model.api === "openai-responses" ? streamResponses(model as PiModel<"openai-responses">, context, options) : streamChat(model as PiModel<"openai-completions">, context, options)).result();
    if (answer.stopReason === "error" || answer.stopReason === "aborted") throw isContextOverflow(answer) ? new TooLong() : new Error(answer.errorMessage ?? "The request for a summary failed.");
    return { text: answer.content.map((c) => (c.type === "text" ? c.text : "")).join(""), cut: answer.stopReason === "length" };
  }

  /** The queue of a chat you are not looking at goes out one by one, as it would on screen. */
  private next() {
    const [first, ...queue] = this.later.queue;
    if (!first || this.later.held || this.status !== "ready") return;
    this.later.queue = queue;
    this.send(first);
  }

  private piModel(): PiModel<"openai-responses" | "openai-completions"> {
    const { id, label, contextTokens, images, thinks } = this.model;
    return {
      id,
      name: label,
      // only this way does a model that thinks tell its reasoning; see the agent's lib/gateway.ts
      api: thinks ? "openai-responses" : "openai-completions",
      provider: "llm-gateway",
      baseUrl: `${location.origin}/eve/v1/browser`,
      input: images ? ["text", "image"] : ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: thinks,
      contextWindow: contextTokens,
      maxTokens: Math.min(16_384, contextTokens >> 2),
      // the plain dialect that the gateway's models share
      compat: thinks ? { supportsDeveloperRole: false } : { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false },
    };
  }

  private prepared(): Agent {
    const { thinks } = this.model;
    const model = this.piModel();
    const tools = () => toolsFor({ sees: () => this.model.images, call: this.call, files: () => this.files, setFiles: (files) => void (this.files = files), turn: () => this.turns.at(-1)?.turnId ?? this.id, asked: () => this.asked() }, this.skills);
    if (this.agent) {
      this.agent.state.model = model;
      this.agent.state.thinkingLevel = thinks ? "medium" : "off";
      this.agent.state.tools = tools();
      return this.agent;
    }
    this.agent = new Agent({
      initialState: {
        systemPrompt: this.before.length ? `${INSTRUCTIONS}\n\n${NOTE}` : INSTRUCTIONS,
        model,
        thinkingLevel: thinks ? "medium" : "off",
        tools: tools(),
        messages: [...earlierFor(this.before), ...this.log.map((l) => l.message)],
      },
      sessionId: this.id,
      identity: { attribution: null },
      streamFn: (m, context, options) => {
        const settings = { ...options, apiKey: "none", maxRetries: 2, headers: { "x-eve-chat-id": this.chat } };
        return m.api === "openai-responses"
          ? streamResponses(m as PiModel<"openai-responses">, context, settings)
          : streamChat(m as PiModel<"openai-completions">, context, settings);
      },
      transformContext: (messages, signal) => this.fitted(messages, signal),
      // a skill read during a run unlocks its tools for the next step
      prepareNextTurnWithContext: ({ context }) => ({ context: { ...context, tools: tools() } }),
      beforeToolCall: async ({ toolCall, args }) => {
        const reason = await this.refusal(toolCall.id, toolCall.name, args as Record<string, unknown>);
        return reason === undefined ? undefined : { block: true, reason };
      },
      // a later action usually depends on the page an earlier one left behind
      toolExecution: "sequential",
    });
    this.agent.subscribe((event) => this.follow(event));
    return this.agent;
  }

  /** What you asked last, in your words. */
  private asked(): string {
    const last = this.log.findLast((l) => l.message.role === "user")?.message as UserMessage | undefined;
    const first = Array.isArray(last?.content) ? last.content.find((c) => c.type === "text") : undefined;
    return first?.type === "text" && !first.text.startsWith(TAB_NOTE) ? first.text : "The Browser agent's changes";
  }

  private call: Parameters<typeof toolsFor>[0]["call"] = async (tool, params, signal) => {
    const limit = tool === "read_page" && room(this.model) < 100_000 ? { max_text: 5_000, max_elements: 60 } : {};
    const reply = await extension.call(tool, { ...limit, ...params, tab_id: params.tab_id ?? this.tab, ...(this.site !== undefined && inTab(tool, params) && { site: this.site }) }, signal);
    // a yes to an address is none to the site that it leads on to
    if (opens(tool, params) && reply.site && reply.site !== siteOf(String(params.url).replace(/^(?![a-z][a-z0-9+.-]*:\/\/)/i, "https://"))) reply.text += " That is another site than the one asked for.";
    if (reply.tab !== undefined) this.tab = reply.tab;
    else if (tool === "close_tab" && (params.tab_id ?? this.tab) === this.tab) this.tab = undefined;
    if (reply.refs) this.refs = reply.refs;
    return reply;
  };

  /** Asks you where gate.ts says so. The answer is why a call may not go ahead, or nothing. */
  private async refusal(id: string, name: string, input: Record<string, unknown>): Promise<string | undefined> {
    const declined = "The user declined this action. Don't try it another way. Ask what to do instead.";
    this.site = undefined;
    if (name.startsWith("windchill_") || (name === "run_js" && /\bwc\b/.test(String(input.code)))) {
      const servers = await extension.call("windchill_servers", {}).then((r) => JSON.parse(r.text) as Servers, () => undefined);
      if (servers?.found) {
        const { found } = servers;
        const answer = await this.asking(`${id}-windchill`, { prompt: `Use ${found} as your Windchill? Say yes only if you know this address: the agent will trust what it reads there.` });
        if (answer === "no") return "The user says that this isn't their Windchill. Ask them to open theirs.";
        await extension.call("windchill_servers", { trust: found });
      }
    }
    let place: Place | undefined;
    if (inTab(name, input)) {
      try {
        const enter = input.submit === true || input.key === "Enter";
        place = JSON.parse((await extension.call("place", { tool: name, ref: input.ref, enter, tab_id: (input.tab_id as number | undefined) ?? this.tab })).text) as Place;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    }
    const question = questionFor(name, input, place, this.grants, this.access, describeCall(name, input, this.refs));
    if (question) {
      const answer = await this.asking(id, question, { name, input });
      if (answer === "no") return declined;
      this.grants = withGrant(this.grants, question.yes ?? {});
      if (answer === "always" && question.always) this.grants = withGrant(this.grants, { act: [question.always] });
    }
    this.site = place?.site;
  }

  private asking(interactionId: string, { prompt, whole, always }: Question, call?: Ask["call"]): Promise<"yes" | "always" | "no"> {
    if (this.stopped) return Promise.resolve("no");
    return new Promise((done) => {
      const settle = (answer: "yes" | "always" | "no") => {
        this.ask = undefined;
        this.show();
        done(answer);
      };
      const options = [{ id: "allow", label: "Approve" }, ...(always ? [{ id: "always", label: `Always allow on ${always} in this chat` }] : []), { id: "deny", label: "Decline" }];
      this.ask = { ask: { interactionId, request: { prompt, options }, ...(whole && call && { call }) }, settle };
      this.show();
    });
  }

  private follow(event: AgentEvent) {
    if (event.type === "message_end" && event.message.role !== "system") {
      const { message } = event;
      this.unread = this.unread.filter((u) => u.message !== message);
      this.log = [...this.log, { turnId: this.turns.at(-1)!.turnId, message }];
      this.save();
      this.show();
    } else if (event.type === "message_update") this.showSoon();
    else if (event.type === "message_start" || event.type === "tool_execution_start" || event.type === "tool_execution_end") this.show();
  }

  /** A long chat is a big record, so messages that come close together are saved once, and before the page goes. */
  private saving: ReturnType<typeof setTimeout> | undefined;
  private readonly flush = () => {
    clearTimeout(this.saving);
    this.saving = undefined;
    removeEventListener("pagehide", this.flush);
    save({ id: this.id, log: this.log, turns: this.turns, skills: [...this.skills], tab: this.tab, files: this.files, compacted: this.compacted, summed: this.summed, grants: this.grants });
  };
  private save() {
    if (this.saving !== undefined) return;
    addEventListener("pagehide", this.flush);
    this.saving = setTimeout(this.flush, this.status === "busy" ? 1500 : 300);
  }

  // --- pi's messages as the chat draws them

  /** Finished turns never change, and the page skips messages it has already drawn. */
  private drawn = new Map<string, { size: number; messages: Message[] }>();
  private users = new WeakMap<AgentMessage, Message>();
  /** what a running call was about to do; refs mean something else after the next read */
  private labels = new Map<string, string>();

  private draw(): View {
    const messages: Message[] = [];
    for (let i = 0; i < this.log.length; ) {
      const { turnId } = this.log[i]!;
      let end = i;
      while (this.log[end]?.turnId === turnId) end++;
      const live = this.status === "busy" && end === this.log.length && this.turns.at(-1)?.turnId === turnId;
      const kept = this.drawn.get(turnId);
      if (!live && kept?.size === end - i) messages.push(...kept.messages);
      else {
        const entries = this.log.slice(i, end).map((l) => l.message);
        const partial = live ? this.agent?.state.streamingMessage : undefined;
        const turn = this.drawTurn(turnId, i, partial?.role === "assistant" ? [...entries, partial] : entries, live);
        if (!live) this.drawn.set(turnId, { size: end - i, messages: turn });
        messages.push(...turn);
      }
      i = end;
    }
    // turns compacted away are not drawn again
    if (this.drawn.size > 0) {
      const now = new Set(this.log.map((l) => l.turnId));
      for (const turnId of this.drawn.keys()) if (!now.has(turnId)) this.drawn.delete(turnId);
    }
    this.unread.forEach((u, i) => messages.push(this.drawUser(`unread-${u.message.timestamp}-${i}`, undefined, u.message, u.failed ? "failed" : "submitted")));
    return {
      status: this.status,
      messages: marked(messages, new Set(this.summed)) as Message[],
      compacting: this.compacting,
      turns: this.turns,
      started: this.agent?.state.isStreaming ?? false,
      questions: this.ask ? [this.ask.ask] : [],
      gone: this.gone,
      error: this.error,
      access: this.access,
      files: this.files,
    };
  }

  private drawTurn(turnId: string, from: number, entries: AgentMessage[], live: boolean): Message[] {
    const out: Message[] = [];
    let parts: Part[] = [];
    const tools = new Map<string, number>();
    entries.forEach((message, n) => {
      const id = `${from + n}`;
      if (message.role === "user") {
        let drawn = this.users.get(message);
        if (!drawn) this.users.set(message, (drawn = this.drawUser(id, turnId, message, "complete")));
        out.push(drawn);
        parts = [];
        tools.clear();
      } else if (message.role === "assistant") {
        const streaming = live && n === entries.length - 1;
        const more = this.drawReply(id, message, streaming);
        if (!more.length) return;
        if (!parts.length) out.push({ id: `a${id}`, role: "assistant", metadata: { turnId, status: live ? "streaming" : "complete" }, parts });
        for (const part of more) {
          if (part.type === "tool") tools.set(part.callId, parts.length);
          parts.push(part);
        }
      } else if (message.role === "toolResult") {
        const at = tools.get(message.toolCallId);
        if (at === undefined) return;
        const text = message.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
        const image = message.content.find((c): c is ImageContent => c.type === "image");
        const { summary, output } = (message.details ?? {}) as Partial<Details>;
        const { stepIndex, kind, name, label, input, callId } = parts[at] as ToolPart;
        parts[at] = {
          type: "tool",
          stepIndex,
          kind,
          name,
          input,
          callId,
          label: (!message.isError && summary) || label,
          ...(message.isError
            ? { state: "failed", error: { code: "tool", message: text } }
            : { state: "completed", output: image ? { image: `data:${image.mimeType};base64,${image.data}` } : (output ?? text) }),
        };
      }
    });
    return out;
  }

  private drawReply(id: string, message: AssistantMessage, streaming: boolean): Part[] {
    return message.content.flatMap((c, i): Part[] => {
      const state = streaming && i === message.content.length - 1 ? "streaming" : "done";
      if (c.type === "text") return c.text ? [{ type: "text", id: `${id}.${i}`, text: c.text, state }] : [];
      if (c.type === "thinking") return c.thinking.trim() ? [{ type: "reasoning", id: `${id}.${i}`, text: c.thinking, state }] : [];
      const label = this.labels.get(c.id) ?? describeCall(c.name, c.arguments, this.refs);
      if (state === "done") this.labels.set(c.id, label);
      return [{ type: "tool", kind: "tool", stepIndex: 0, callId: c.id, name: c.name, label, input: c.arguments, state: "running" }];
    });
  }

  private drawUser(id: string, turnId: string | undefined, message: UserMessage, status: "complete" | "failed" | "submitted"): Message {
    const content = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    const parts = content.flatMap((c, i): Part[] =>
      c.type === "image"
        ? [{ type: "file", mediaType: c.mimeType, filename: "Picture", url: `data:${c.mimeType};base64,${c.data}` }]
        : c.text.startsWith(TAB_NOTE)
          ? []
          : [{ type: "text", id: `${id}.${i}`, text: c.text, state: "done" }],
    );
    return { id, role: "user", metadata: { turnId, status }, parts };
  }
}

/** Chats stay here while the page is open, so a running one goes on when you look at another. */
const sessions = new Map<string, BrowserSession>();
export function sessionFor(id: string | null, access: Access, joined: Joined | undefined): BrowserSession {
  const known = id && sessions.get(id);
  if (known) return known;
  const session = new BrowserSession(id, access, joined);
  sessions.set(session.id, session);
  return session;
}

// closing the page ends every run, so ask first
addEventListener("beforeunload", (e) => {
  if (runningChats.get().size) e.preventDefault();
});
