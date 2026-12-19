import { Menu } from "@base-ui/react/menu";
import { MENTION as THING } from "@eve-chat/documents/tools";
import { MENTION as CHANGE } from "@eve-chat/drawings/tools";
import { MENTION as CELLS } from "@eve-chat/workbook/tools";
import { BotIcon, CheckIcon, LayersIcon, ChevronDownIcon, FileSpreadsheetIcon, GlobeIcon, ListPlusIcon, PaperclipIcon, PlusIcon, XIcon } from "lucide-react";
import { memo, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ModelIcon } from "~/components/ModelMarks";
import { NightSky } from "~/components/NightSky";
import { Button } from "~/components/ui/button";
import { menuItem, menuPopup } from "~/components/ui/menu";
import type { AgentKind } from "~/lib/agent";
import type { Model } from "~/lib/chats";
import { cn } from "~/lib/utils";
import { pointed, sidePanel } from "~/lib/panel";

export interface Picture {
  filename: string;
  mediaType: string;
  /** a data: URL */
  data: string;
}

const MENTION = new RegExp(`${CELLS.source}|${THING.source}|${CHANGE.source}`, "gu");
const PICTURES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_PICTURES = 5;
const MAX_BYTES = 5 * 1024 * 1024;

const read = (file: File) =>
  new Promise<Picture>((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done({ filename: file.name || "image", mediaType: file.type, data: String(reader.result) });
    reader.onerror = () => failed(reader.error);
    reader.readAsDataURL(file);
  });

/** What isn't sent yet, per chat, so switching chats doesn't lose it. Gone on reload. */
export const drafts = new Map<string, { text: string; pictures: Picture[] }>();

export const Composer = memo(function Composer(p: {
  draftKey: string;
  disabled: boolean;
  running: boolean;
  /** sent, but the agent hasn't picked it up yet */
  starting: boolean;
  models: Model[];
  model: Model | undefined;
  onModel: (id: string) => void;
  kind: AgentKind;
  onKind: (kind: AgentKind) => void;
  /** nothing is running or waiting, so the other agent can take over */
  settled: boolean;
  /** choices only this agent has */
  controls?: ReactNode;
  /** this holds a queued message, and sending puts it back */
  editing: boolean;
  /** `now` sends into a running reply instead of queueing */
  onSend: (text: string, pictures: Picture[], now: boolean) => void;
  onStop: () => void;
  onCancelEdit: () => void;
  /** send the first queued message now */
  onSendNext: () => void;
  onEditLast: () => void;
}) {
  const [text, setText] = useState(() => drafts.get(p.draftKey)?.text ?? "");
  const [pictures, setPictures] = useState<Picture[]>(() => drafts.get(p.draftKey)?.pictures ?? []);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const hasContent = text.trim().length > 0 || pictures.length > 0;
  const seesPictures = p.model?.images ?? false;
  const blind = pictures.length > 0 && !seesPictures;

  useEffect(() => {
    if (text || pictures.length) drafts.set(p.draftKey, { text, pictures });
    else drafts.delete(p.draftKey);
  }, [p.draftKey, text, pictures]);

  const attach = async (files: Iterable<File>) => {
    const all = [...files];
    const good = all.filter((f) => PICTURES.includes(f.type) && f.size <= MAX_BYTES).slice(0, MAX_PICTURES - pictures.length);
    setProblem(good.length < all.length ? `Up to ${MAX_PICTURES} PNG, JPEG, WebP or GIF pictures of 5 MB each.` : null);
    try {
      const added = await Promise.all(good.map(read));
      setPictures((now) => [...now, ...added].slice(0, MAX_PICTURES));
    } catch {
      setProblem("That picture couldn't be read.");
    }
    input.current?.focus();
  };

  useEffect(() => {
    const el = input.current;
    if (p.disabled || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [p.disabled]);

  // Typing while nothing has focus lands in the composer.
  useEffect(() => {
    const type = (e: KeyboardEvent) => {
      if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.activeElement && document.activeElement !== document.body) return;
      input.current?.focus();
    };
    addEventListener("keydown", type);
    return () => removeEventListener("keydown", type);
  }, []);

  const picked = useSyncExternalStore(sidePanel.subscribe, sidePanel.picked);
  const mentions = [...text.matchAll(MENTION)];
  const marks = useRef<HTMLDivElement>(null);
  const point = (at: string | null) => {
    const el = input.current;
    if (!el || !at || el.disabled) return;
    el.focus();
    const before = el.value.slice(0, el.selectionStart);
    // as if typed, so Ctrl+Z takes it back
    document.execCommand("insertText", false, `${before && !/\s$/.test(before) ? " " : ""}${at} `);
  };
  useEffect(() => pointed.subscribe(point), []);

  const submit = (sendNow = false) => {
    if (!hasContent || p.disabled || blind) return;
    // before sending: the first message moves the composer, and the new one starts from the draft
    drafts.delete(p.draftKey);
    p.onSend(text.trim(), pictures, sendNow);
    setText("");
    setPictures([]);
    setProblem(null);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      // T3's composer shell: glass behind, outline on top
      className={cn(
        // its labels give way to icons by its own width: beside a side app the chat is narrow on a wide screen
        "@container/composer relative isolate mx-auto w-full max-w-(--chat-content-max-width) rounded-2xl shadow-composer dark:shadow-none",
        "[--composer-outline:rgb(0_0_0/8%)] [--composer-surface:var(--card)]",
        "dark:[--composer-highlight:rgb(255_255_255/3%)] dark:[--composer-outline:color-mix(in_srgb,var(--color-white)_5%,transparent)] dark:[--composer-surface:var(--surface-raised)]",
        "[html[data-theme-id]_&]:[--composer-outline:var(--app-theme-toolbar-border)] [html[data-theme-id]_&]:[--composer-surface:var(--app-theme-surface-raised)]",
        "dark:[html[data-theme-id]_&]:[--composer-highlight:color-mix(in_srgb,var(--app-theme-input)_12%,transparent)] dark:[html[data-theme-id]_&]:[--composer-outline:color-mix(in_srgb,var(--app-theme-input)_30%,var(--background))]",
        "before:pointer-events-none before:absolute before:inset-0 before:-z-1 before:rounded-2xl before:bg-(--composer-surface)/(--glass-opacity) before:backdrop-blur-(--glass-blur) before:backdrop-saturate-(--glass-saturation)",
        "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border after:border-(--composer-outline) dark:after:inset-shadow-2xs dark:after:inset-shadow-(color:--composer-highlight)",
      )}
    >
      {picked && !p.disabled && !mentions.some(([all]) => all === picked) && (
        <button
          type="button"
          title={`Point at ${picked.slice(1)} in your message`}
          aria-label={`Add ${picked} to the message`}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => point(picked)}
          className="absolute bottom-full left-1 mb-1.5 flex h-7 max-w-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-xs font-medium text-foreground/80 shadow-xs outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {picked.includes("!") ? <FileSpreadsheetIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" /> : <LayersIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />}
          <span className="truncate">{picked.includes("!") ? picked.slice(picked.lastIndexOf("!") + 1) : picked.endsWith("]") ? picked.slice(2, -1) : picked.slice(picked.indexOf("]") + 1)}</span>
          <PlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      )}
      <div className="px-4 pt-3.5 pb-2 sm:pt-4">
        {pictures.length > 0 && (
          <ul className="mb-3 flex flex-wrap gap-2">
            {pictures.map((picture, i) => (
              <li key={`${picture.filename}-${i}`} className="relative">
                <img src={picture.data} alt={picture.filename} className="size-16 rounded-lg border border-border object-cover" />
                <button
                  type="button"
                  aria-label={`Remove ${picture.filename}`}
                  onClick={() => setPictures((all) => all.filter((_, n) => n !== i))}
                  className="absolute -top-1.5 -right-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full bg-foreground text-background"
                >
                  <XIcon className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="relative">
          {/* a text field can't colour a part of its text, so the marks lie behind it */}
          {mentions.length > 0 && (
            <div ref={marks} aria-hidden dir="auto" className="pointer-events-none absolute inset-0 overflow-hidden text-sm leading-relaxed pointer-coarse:text-[16px] wrap-break-word whitespace-pre-wrap text-transparent">
              {mentions.map((m, i) => {
                const end = i ? mentions[i - 1]!.index + mentions[i - 1]![0].length : 0;
                return (
                  <span key={m.index}>
                    {text.slice(end, m.index)}
                    <mark className="rounded-sm bg-primary/25 text-transparent">{m[0]}</mark>
                  </span>
                );
              })}
              {text.slice(mentions.at(-1)!.index + mentions.at(-1)![0].length)}
            </div>
          )}
          <textarea
            ref={input}
            onScroll={(e) => marks.current && (marks.current.scrollTop = e.currentTarget.scrollTop)}
            rows={2}
            value={text}
            disabled={p.disabled}
            aria-label="Message"
            placeholder="Ask anything"
            dir="auto"
            onChange={(e) => setText(e.currentTarget.value)}
            onPaste={(e) => {
              const files = [...e.clipboardData.files];
              if (!files.length || !seesPictures) return;
              e.preventDefault();
              void attach(files);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                const modified = e.ctrlKey || e.metaKey;
                if (modified && !hasContent && !p.editing) p.onSendNext();
                else submit(modified);
              }
              if (e.key === "ArrowUp" && e.altKey && !p.editing && e.currentTarget.selectionEnd === 0) {
                e.preventDefault();
                p.onEditLast();
              }
              if (e.key === "Escape" && p.editing) p.onCancelEdit();
              else if (e.key === "Escape" && p.running && !hasContent) p.onStop();
            }}
            className="relative field-sizing-content block max-h-60 min-h-12 w-full resize-none bg-transparent text-sm leading-relaxed pointer-coarse:text-[16px] text-foreground outline-none placeholder:text-placeholder"
          />
        </div>
        {(blind || problem) && (
          <p role="alert" className="mt-1 text-xs text-warning-foreground">
            {blind ? `${p.model?.label ?? "This model"} can't read pictures. Pick another model or remove them.` : problem}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 px-2 pb-2">
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept={PICTURES.join(",")}
          onChange={(e) => {
            void attach(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
          }}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Attach pictures"
          title={seesPictures ? "Attach pictures" : `${p.model?.label ?? "This model"} can't read pictures`}
          disabled={!seesPictures || p.disabled}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => picker.current?.click()}
        >
          <PaperclipIcon className="translate-y-px" />
        </Button>
        <AgentSwitch kind={p.kind} onKind={p.onKind} settled={p.settled} />
        {p.controls}
        <div className="flex min-w-0 flex-1 justify-end">
          <ModelPicker models={p.models} model={p.model} onModel={p.onModel} />
        </div>
        {p.running && !hasContent && !p.editing ? (
          <button
            type="button"
            onClick={p.onStop}
            aria-label="Stop"
            title="Stop (Esc)"
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-destructive/90 text-white shadow-xs shadow-destructive/24 inset-shadow-control-highlight transition-colors duration-150 hover:bg-destructive focus-visible:ring-2 focus-visible:ring-ring active:shadow-none active:inset-shadow-control-pressed pointer-coarse:size-9"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
              <rect x="2" y="2" width="8" height="8" rx="1.5" />
            </svg>
          </button>
        ) : (
          <button
            type="submit"
            onClick={(e) => {
              if (!e.ctrlKey && !e.metaKey) return;
              e.preventDefault();
              submit(true);
            }}
            disabled={!hasContent || p.disabled || blind}
            aria-label={p.editing ? "Update queued message" : p.running ? "Queue message" : "Send"}
            title={p.editing ? "Update queued message (Enter)" : p.running ? "Click to queue, Ctrl-click or Ctrl+Enter to steer" : "Send (Enter)"}
            className="relative isolate flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full text-white shadow-xs transition-all duration-150 hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring enabled:cursor-pointer enabled:shadow-black/24 enabled:inset-shadow-control-highlight enabled:hover:brightness-110 active:shadow-none active:inset-shadow-control-pressed disabled:pointer-events-none disabled:opacity-64 disabled:shadow-none pointer-coarse:size-9"
          >
            <span className="pointer-events-none absolute inset-0 -z-10" aria-hidden="true">
              <NightSky compact />
            </span>
            {p.starting && !hasContent ? (
              <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
            ) : p.editing ? (
              <CheckIcon className="size-4" />
            ) : p.running ? (
              <ListPlusIcon className="size-4" />
            ) : (
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path
                  d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>
        )}
      </div>
    </form>
  );
});

const AGENTS = [
  { id: "eve", label: "Eve", hint: "Eve: runs on the server, with a sandbox for commands", Icon: BotIcon },
  { id: "browser", label: "Browser", hint: "Browser: works in your tabs with your own sign-ins, such as Windchill", Icon: GlobeIcon },
] as const;

/** Who answers the next message. The other agent goes on with the same chat. */
function AgentSwitch(p: { kind: AgentKind; onKind: (kind: AgentKind) => void; settled: boolean }) {
  return (
    <div role="radiogroup" aria-label="Agent" className="flex h-7 shrink-0 items-center rounded-(--control-radius) bg-muted p-0.5">
      {AGENTS.map(({ id, label, hint, Icon }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={p.kind === id}
          title={p.settled || p.kind === id ? hint : `${label} can take over when this reply is done`}
          disabled={!p.settled && p.kind !== id}
          onClick={() => p.onKind(id)}
          className="flex h-6 cursor-pointer items-center gap-1.5 rounded-[calc(var(--control-radius)-2px)] px-2 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-xs disabled:cursor-default disabled:opacity-50 disabled:hover:text-muted-foreground"
        >
          <Icon aria-hidden className="size-3.5" />
          <span className="@max-lg/composer:sr-only">{label}</span>
        </button>
      ))}
    </div>
  );
}

function ModelPicker(p: { models: Model[]; model: Model | undefined; onModel: (id: string) => void }) {
  if (!p.model) return null;
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={`Model: ${p.model.label}`}
        className="relative inline-flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-(--control-radius) px-2 text-sm font-medium whitespace-nowrap text-foreground/80 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-accent"
      >
        <ModelIcon model={p.model} className="size-4" />
        <span className="truncate @max-sm/composer:sr-only">{p.model.label}</span>
        <ChevronDownIcon aria-hidden className="-mr-0.5 size-3.5 shrink-0 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="end" sideOffset={6} className="z-60">
          <Menu.Popup className={cn(menuPopup, "min-w-64")}>
            <Menu.RadioGroup value={p.model.id} onValueChange={(id) => p.onModel(String(id))}>
              {p.models.map((m) => (
                <Menu.RadioItem key={m.id} value={m.id} className={menuItem} closeOnClick>
                  <ModelIcon model={m} className="size-4" />
                  <span className="flex-1">{m.label}</span>
                  <span className="text-xs text-muted-foreground">{m.hint}</span>
                  <span className="flex size-4 items-center justify-center">
                    <Menu.RadioItemIndicator render={<CheckIcon className="size-4" />} />
                  </span>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
