// After T3 Code's TimelineMinimap (apps/web/src/components/chat/TimelineMinimap.tsx), MIT.
import { memo, type MouseEvent, type RefObject, useEffect, useMemo, useState } from "react";
import { cn } from "~/lib/utils";

export interface RailPreview {
  text: string;
  reply: string;
}

const SPACING = 8;

/** One mark per message you sent, in the left margin: hover to preview, click to jump. */
export const Rail = memo(function Rail({
  ids,
  from,
  scroller,
  preview: previewOf,
  onJump,
}: {
  /** your messages, one id per line */
  ids: string;
  /** the first message on the page; older ones load later */
  from: number;
  scroller: RefObject<HTMLDivElement | null>;
  preview: (id: string) => RailPreview;
  onJump: (id: string) => void;
}) {
  const items = useMemo(() => (ids ? ids.split("\n") : []), [ids]);
  const [active, setActive] = useState<number | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const visible = new Set<string>();
    const watch = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.turn!;
          if (e.isIntersecting) visible.add(id);
          else visible.delete(id);
        }
        setSeen(new Set(visible));
      },
      { root },
    );
    for (const el of root.querySelectorAll("[data-turn]")) watch.observe(el);
    return () => watch.disconnect();
  }, [ids, from, scroller]);

  if (items.length < 2) return null;

  const at = (e: MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
    return Math.round(share * (items.length - 1));
  };
  const jump = (index: number) => onJump(items[index]!);
  const top = (index: number) => `${(index / (items.length - 1)) * 100}%`;
  const preview = active === null || !items[active] ? undefined : previewOf(items[active]);

  return (
    // centred on the whole window's height, header included, as in T3
    <div className="pointer-events-none absolute top-[calc(-1*var(--workspace-topbar-height))] bottom-0 left-0 z-20 hidden w-18 select-none sm:block">
      <button
        type="button"
        aria-label={`Jump to message: ${preview?.text ?? "your messages"}`}
        className="pointer-events-auto absolute top-1/2 left-8 w-[min(2.5rem,var(--lane-start)-2rem)] -translate-y-1/2 cursor-pointer outline-none before:absolute before:inset-x-0 before:-inset-y-1 focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset"
        style={{ height: `min(${(items.length - 1) * SPACING}px, max(4rem, 100% - 14.75rem))` }}
        onMouseMove={(e) => setActive(at(e))}
        onMouseLeave={() => setActive(null)}
        onFocus={() => setActive((a) => a ?? items.length - 1)}
        onBlur={() => setActive(null)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          if (e.detail > 0) jump(at(e));
          else if (active !== null) jump(active);
        }}
        onKeyDown={(e) => {
          const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          setActive((a) => Math.max(0, Math.min(items.length - 1, (a ?? 0) + step)));
        }}
      >
        {items.map((id, i) => {
          const distance = active === null ? null : Math.abs(i - active);
          return (
            <span
              key={id}
              aria-hidden
              style={{ top: top(i) }}
              className={cn(
                "pointer-events-none absolute left-0 h-0.5 w-6 origin-left -translate-y-1/2 rounded-full transition-[scale,background-color] duration-150",
                seen.has(id) ? "bg-foreground/55" : distance === 0 ? "bg-muted-foreground/60" : "bg-muted-foreground/25",
                distance === 0
                  ? "scale-x-100"
                  : distance === 1
                    ? "scale-x-[0.667]"
                    : distance === 2
                      ? "scale-x-[0.417]"
                      : "scale-x-[0.333]",
              )}
            />
          );
        })}
        {preview && (
          <span className="pointer-events-none absolute left-8 w-80 -translate-y-1/2" style={{ top: top(active!) }}>
            <span className="dropdown-glass block rounded-xl p-3 text-left text-sm leading-5 text-popover-foreground shadow-xl shadow-black/25">
              <span className="block truncate font-medium">{preview.text}</span>
              {preview.reply && <span className="mt-1 line-clamp-3 text-muted-foreground">{preview.reply}</span>}
            </span>
          </span>
        )}
      </button>
    </div>
  );
});
