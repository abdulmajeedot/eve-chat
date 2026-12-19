import { useEffect, useState } from "react";
import { recall, remember } from "./utils";

export type Theme = "system" | "light" | "dark";

/** The built-in themes (themes.css, from T3 Code). "t3-code" is the stock black and white one; the ids stay as
 * they are, because a saved choice names them. */
export const PALETTES = [
  { id: "t3-code", label: "Mono" },
  { id: "t3-chat", label: "Plum" },
  { id: "grove", label: "Grove" },
  { id: "ocean", label: "Ocean" },
  { id: "ember", label: "Ember" },
  { id: "iris", label: "Iris" },
] as const;
export type Palette = (typeof PALETTES)[number]["id"];

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = recall("theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [palette, setPalette] = useState<Palette>(() => PALETTES.find((p) => p.id === recall("palette"))?.id ?? "ocean");

  useEffect(() => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && system.matches));
    apply();
    remember("theme", theme);
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    if (palette === "t3-code") delete root.dataset.themeId;
    else root.dataset.themeId = palette;
    remember("palette", palette);
  }, [palette]);

  return { theme, setTheme, palette, setPalette };
}

/** A theme colour as it is now, worked out, so a page that doesn't have the theme can use it. */
function resolved(at: Element, name: string): string {
  const probe = document.createElement("i");
  probe.style.cssText = `display:none;color:var(${name})`;
  at.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

/** The theme's colours and font, by the names the side apps' shell gives them (apps/workbook/shared/shell.css). */
export function themeColors(): Record<string, string> {
  const root = document.documentElement;
  const sidebar = document.querySelector("[data-app-sidebar]");
  const side = sidebar && getComputedStyle(sidebar).backgroundColor;
  return {
    page: resolved(root, "--background"),
    side: side && side !== "rgba(0, 0, 0, 0)" ? side : resolved(root, "--sidebar"),
    text: resolved(root, "--foreground"),
    soft: resolved(root, "--muted-foreground"),
    line: resolved(root, "--border"),
    hover: resolved(root, "--accent"),
    accent: resolved(root, "--primary"),
    "accent-text": resolved(root, "--primary-foreground"),
    font: getComputedStyle(document.body).fontFamily,
  };
}
