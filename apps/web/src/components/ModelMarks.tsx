import { CloudIcon, CpuIcon, InfinityIcon, ServerIcon } from "lucide-react";
import type { Model } from "~/lib/chats";
import { cn } from "~/lib/utils";

const COLORS = ["text-blue-600 dark:text-blue-400", "text-orange-600 dark:text-orange-400", "text-purple-600 dark:text-purple-400", "text-teal-600 dark:text-teal-400", "text-pink-600 dark:text-pink-400"];

const hosted = (model: Model | undefined) => model !== undefined && !model.local;

/** T3's project tile, showing a model's initials. */
export function ModelTile({ model, models, className }: { model: Model | undefined; models: Model[]; className?: string }) {
  const words = (model?.label ?? "?").split(/[\s-]+/);
  const initials = ((words[0]?.[0] ?? "?") + (/^[a-z]/i.test(words[1] ?? "") ? words[1]![0] : (words[0]?.[1] ?? ""))).toUpperCase();
  const index = model ? models.findIndex((m) => m.id === model.id) : 0;
  return (
    <span aria-hidden className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}>
      <svg
        viewBox="0 0 16 16"
        className={cn("size-full overflow-hidden rounded-[25%] select-none", COLORS[Math.max(0, index) % COLORS.length])}
        style={{ backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)" }}
      >
        <text
          x="8"
          y="10.8"
          textAnchor="middle"
          fill="currentColor"
          className="font-mono"
          fontSize="8.25"
          fontWeight="700"
          textLength={initials.length === 1 ? 6 : 12}
          lengthAdjust="spacingAndGlyphs"
        >
          {initials}
        </text>
      </svg>
    </span>
  );
}

/** Who runs the model, in the place T3 puts the provider's logo. */
export function ModelIcon({ model, className }: { model: Model | undefined; className?: string }) {
  const Icon = hosted(model) ? InfinityIcon : CpuIcon;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", hosted(model) ? "text-blue-500" : "text-emerald-500", className)} />;
}

/** Where it runs, in the place T3 puts the machine. */
export function PlaceIcon({ model, className }: { model: Model | undefined; className?: string }) {
  const Icon = hosted(model) ? CloudIcon : ServerIcon;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0 text-icon-muted", className)} />;
}
