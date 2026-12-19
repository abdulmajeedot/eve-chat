import { BotIcon, ExternalLinkIcon, GlobeIcon } from "lucide-react";
import { useEffect } from "react";
import { ModelIcon, PlaceIcon } from "~/components/ModelMarks";
import { agentOf, type Chat, type Model } from "~/lib/chats";

const row = "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-foreground/80 [&_svg]:size-4";

/**
 * T3's thread details card, with what the gateway knows about this chat. Where it doesn't fit
 * beside the conversation, `onClose` makes it a pop-up over it: Escape or a click elsewhere closes it.
 */
export function Details({ chat, model, onClose }: { chat: Chat; model: Model | undefined; onClose?: () => void }) {
  useEffect(() => {
    if (!onClose) return;
    const press = (e: PointerEvent) => {
      // the button that opens it closes it by itself
      if (e.target instanceof Element && !e.target.closest("[data-chat-details]")) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("pointerdown", press);
    addEventListener("keydown", key);
    return () => {
      removeEventListener("pointerdown", press);
      removeEventListener("keydown", key);
    };
  }, [onClose]);
  const facts = [
    ["Messages", chat.message_count.toLocaleString()],
    ["Tokens in", chat.total_prompt_tokens.toLocaleString()],
    ["Tokens out", chat.total_completion_tokens.toLocaleString()],
    ["Started", new Date(chat.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })],
  ];
  return (
    <aside
      aria-label="Chat details"
      data-chat-details
      className="dropdown-glass absolute top-3 right-3 z-20 max-h-[calc(100%-1.5rem)] w-(--thread-details-panel-width) max-w-[calc(100%-1.5rem)] overflow-x-hidden overflow-y-auto rounded-2xl"
    >
      <section className="p-2">
        <p className={row}>
          {agentOf(chat) === "browser" ? <GlobeIcon className="shrink-0 text-icon-muted" /> : <BotIcon className="shrink-0 text-icon-muted" />}
          <span className="truncate">{agentOf(chat) === "browser" ? "Browser agent" : "Eve agent"}</span>
        </p>
        <p className={row}>
          <PlaceIcon model={model} />
          <span className="truncate text-muted-foreground">{model?.hint ?? "Unknown"}</span>
        </p>
        <p className={row}>
          <ModelIcon model={model} />
          <span className="truncate">{model?.label ?? chat.model ?? "Unknown model"}</span>
        </p>
        <a
          href="/eve/v1/chats/dashboard"
          target="_blank"
          rel="noreferrer"
          className={`${row} outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset dark:hover:bg-white/[0.08]`}
        >
          <ExternalLinkIcon className="shrink-0 text-muted-foreground" />
          Open LLM gateway
        </a>
      </section>
      <dl className="border-t border-border/65 p-2 text-[13px]">
        {facts.map(([name, value]) => (
          <div key={name} className="flex h-6 items-center justify-between gap-3 px-2.5">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="truncate font-medium text-foreground/80 tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
