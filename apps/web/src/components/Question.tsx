import { Menu } from "@base-ui/react/menu";
import { EllipsisIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { menuItem, menuPopup } from "~/components/ui/menu";
import { cn } from "~/lib/utils";
import type { Answer, Ask } from "~/lib/agent";

/** Something the agent needs from the person before it goes on: an approval or a question. */
export function Question(p: { question: Ask; disabled: boolean; onAnswer: (a: Answer) => void }) {
  const { interactionId, request, call } = p.question;
  const [text, setText] = useState("");
  if (request.options?.some((o) => o.id === "deny") && request.options.some((o) => o.id === "allow" || o.id === "approve")) return <Approval {...p} />;
  return (
    <section className="mt-4 rounded-2xl border border-border bg-card p-4" aria-label="The agent is asking">
      <p className="text-sm font-medium wrap-anywhere">{request.prompt}</p>
      {call && (
        <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-muted p-2 font-mono text-2xs whitespace-pre-wrap wrap-anywhere text-secondary-label">
          {call.name} {JSON.stringify(call.input ?? {}, null, 2)}
        </pre>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {request.options?.map((o) => (
          <Button
            key={o.id}
            size="sm"
            variant="outline"
            disabled={p.disabled}
            onClick={() => p.onAnswer({ interactionId, optionId: o.id })}
          >
            {o.label}
          </Button>
        ))}
        {!request.options?.length && (
          <form
            className="flex w-full gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) p.onAnswer({ interactionId, text: text.trim() });
            }}
          >
            <input
              value={text}
              onChange={(e) => setText(e.currentTarget.value)}
              aria-label="Your answer"
              className="h-8 min-w-0 flex-1 rounded-(--control-radius) border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            />
            <Button type="submit" disabled={p.disabled || !text.trim()}>
              Answer
            </Button>
          </form>
        )}
      </div>
    </section>
  );
}

/** The same small size in the side panel, where buttons would otherwise grow to fit a thumb. */
const small = "h-6 px-2 text-xs sm:h-6 sm:text-xs";

/** What will be sent or run: the script itself, the whole address, or the new values. The line above says the rest. */
function detailOf(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  if ("code" in input) return String(input.code).trim();
  if ("url" in input) return String(input.url);
  if ("text" in input) return String(input.text);
  return "body" in input ? JSON.stringify(input.body, null, 2) : null;
}

/** An agent's "may I?", as T3 asks it: one slim row, and allowing the rest behind the dots. */
function Approval({ question, disabled, onAnswer }: { question: Ask; disabled: boolean; onAnswer: (a: Answer) => void }) {
  const { interactionId, request, call } = question;
  const say = (optionId: string) => onAnswer({ interactionId, optionId });
  const detail = detailOf(call?.input);
  const yes = request.options!.find((o) => o.id === "allow" || o.id === "approve")!;
  const always = request.options!.find((o) => o.id === "always");
  return (
    <section className="mt-2 rounded-xl border border-border bg-card px-3 py-2" aria-label="The agent is asking">
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
        <p className="min-w-0 flex-1 basis-32 text-[13px] leading-snug wrap-anywhere">{request.prompt}</p>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="xs" variant="outline" className={small} disabled={disabled} onClick={() => say("deny")}>
            Decline
          </Button>
          <Button size="xs" className={small} disabled={disabled} onClick={() => say(yes.id)}>
            Approve
          </Button>
          {always && <Menu.Root>
            <Menu.Trigger disabled={disabled} render={<Button size="icon-xs" variant="outline" className="size-6" aria-label="More approval options" />}>
              <EllipsisIcon className="size-3.5" />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner side="top" align="end" sideOffset={6} className="z-60">
                <Menu.Popup className={menuPopup}>
                  <Menu.Item className={cn(menuItem, "min-h-7 text-[13px] sm:text-[13px]")} onClick={() => say("always")}>
                    {always.label}
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>}
        </div>
      </div>
      {detail && <pre className="mt-1.5 max-h-32 overflow-auto rounded-md bg-muted px-2 py-1.5 font-mono text-2xs whitespace-pre-wrap wrap-anywhere text-secondary-label">{detail}</pre>}
    </section>
  );
}
