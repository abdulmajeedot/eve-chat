import { ArrowUpIcon, ChevronDownIcon, PencilIcon, XIcon } from "lucide-react";
import { memo, useState } from "react";
import { Viewer } from "~/components/Pictures";
import { Button } from "~/components/ui/button";
import type { Queued } from "~/lib/queue";
import { cn } from "~/lib/utils";

/** T3 shows this many; a longer queue gets a button for the rest. */
const ROWS = 3;

/** The messages that go out after this reply, at the end of the conversation as in T3. */
export const Queue = memo(function Queue(p: {
  queue: Queued[];
  /** the one open in the composer */
  editing?: string | null;
  /** the reply was stopped or failed, so nothing goes out by itself */
  held?: boolean;
  running: boolean;
  /** eve has these already, so they can't be changed any more */
  taken?: boolean;
  onSendNow?: (id: string) => void;
  onEdit?: (id: string) => void;
  onCancelEdit?: () => void;
  onRemove?: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const n = p.queue.length;
  if (n === 0) return null;
  const long = n > ROWS;
  const shown = long && !all ? p.queue.slice(0, ROWS - 1) : p.queue;
  return (
    <section aria-label={`${n} queued ${n === 1 ? "message" : "messages"}`} className="relative flex flex-col gap-2 pt-4">
      <ol className="flex flex-col items-end gap-3">
        {shown.map((q, i) => (
          <Message
            key={q.id}
            queued={q}
            first={i === 0}
            taken={p.taken}
            editing={q.id === p.editing}
            hint={p.running ? "Send into the current reply" : "Start a reply with this message"}
            onSendNow={() => p.onSendNow?.(q.id)}
            onEdit={() => p.onEdit?.(q.id)}
            onCancelEdit={p.onCancelEdit}
            onRemove={() => p.onRemove?.(q.id)}
          />
        ))}
      </ol>
      {long && (
        <button
          type="button"
          aria-expanded={all}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => setAll(!all)}
          className="inline-flex cursor-pointer items-center gap-0.5 self-end pe-1 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {all ? "Show fewer" : `Show all ${n} queued`}
          <ChevronDownIcon aria-hidden className={cn("size-3.5 transition-transform duration-150", all && "rotate-180")} />
        </button>
      )}
      {p.held && !p.running && <p className="self-end pe-1 text-xs text-muted-foreground">Queue paused. Send one to continue.</p>}
    </section>
  );
});

function Message(p: {
  queued: Queued;
  first: boolean;
  taken: boolean | undefined;
  editing: boolean;
  hint: string;
  onSendNow: () => void;
  onEdit: () => void;
  onCancelEdit: (() => void) | undefined;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const { text, pictures } = p.queued;
  return (
    <li aria-current={p.editing || undefined} className="flex w-full flex-col items-end gap-1">
      {/* dashed and unfilled: it hasn't been sent yet */}
      <div
        className={cn(
          "flex max-w-[80%] min-w-0 flex-col gap-2 rounded-2xl border border-dashed px-3 py-2 text-sm",
          p.editing ? "border-primary/60 text-foreground" : "border-muted-foreground/40 text-muted-foreground",
        )}
      >
        {pictures.length > 0 && (
          <span className="flex flex-wrap items-center gap-1">
            {pictures.map((x, i) => (
              <button
                key={i}
                type="button"
                aria-label={`Preview ${x.filename}`}
                onClick={() => setOpen(i)}
                className="size-8 cursor-zoom-in overflow-hidden rounded-md border border-border/70 bg-background"
              >
                <img src={x.data} alt={x.filename} className="size-full object-cover" />
              </button>
            ))}
            <Viewer pictures={pictures.map((x) => ({ name: x.filename, src: x.data }))} index={open} onIndex={setOpen} />
          </span>
        )}
        {text && (
          <p className="wrap-anywhere whitespace-pre-wrap" dir="auto">
            {text}
          </p>
        )}
      </div>
      <div className="flex items-center gap-0.5 pe-1 text-xs text-muted-foreground">
        {p.taken ? (
          <span className="px-1">Goes out after this reply</span>
        ) : p.editing ? (
          <>
            <span className="px-1 text-foreground">Editing in the composer</span>
            <Button size="xs" variant="ghost" aria-label="Cancel editing queued message" onClick={p.onCancelEdit}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button size="xs" variant="ghost-muted" title={p.first ? `${p.hint} (Ctrl+Enter)` : p.hint} onClick={p.onSendNow}>
              <ArrowUpIcon />
              Send now
              {p.first && (
                <span aria-hidden className="inline-flex items-center gap-1 pointer-coarse:hidden">
                  {["Ctrl", "↵"].map((k) => (
                    <kbd key={k} className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-foreground/[0.07] px-1 font-sans text-xs font-medium text-muted-foreground">
                      {k}
                    </kbd>
                  ))}
                </span>
              )}
            </Button>
            <Button size="icon-xs" variant="ghost-muted" aria-label="Edit queued message" title="Edit in the composer" onClick={p.onEdit}>
              <PencilIcon />
            </Button>
            <Button size="icon-xs" variant="ghost-muted" aria-label="Remove queued message" title="Remove from queue" onClick={p.onRemove}>
              <XIcon />
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
