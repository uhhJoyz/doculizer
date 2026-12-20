import { colorContrast, type Palette } from "./model.js";
import { BRIGHTNESS_CHOICES, type Preferences } from "./preferences.js";

function mix(a: string, b: string, amount: number): string {
  return "#" + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - amount) + parseInt(b.slice(i, i + 2), 16) * amount).toString(16).padStart(2, "0")).join("").toUpperCase();
}

// Start with the exact shared swatches, adjusting toward ink only as needed for
// contrast on both the page and callout/table surfaces. No user prose is code.
export function defaultPalette(preferences: Preferences): Palette | null {
  if (preferences.background.kind === "custom") return null;
  const choice = BRIGHTNESS_CHOICES.find((candidate) => candidate.id === preferences.brightness)!;
  const blue = choice.swatches.find((swatch) => swatch.id === "blue")!.hex;
  const violet = choice.swatches.find((swatch) => swatch.id === "violet")!.hex;
  const cyan = choice.swatches.find((swatch) => swatch.id === "cyan")!.hex;
  const background = preferences.background.kind === "black" ? "#000000" : "#FFFFFF";
  const ink = preferences.background.kind === "black" ? "#FFFFFF" : "#000000";
  const surface = mix(background, blue, 0.10);
  const legible = (color: string, minimum = 4.5) => {
    for (let step = 0; step <= 100; step++) {
      const candidate = mix(color, ink, step / 100);
      if ([background, surface].every((fill) => colorContrast(candidate, fill) >= minimum)) return candidate;
    }
    return ink;
  };
  return {
    primary: legible(blue), accent: legible(violet),
    text: legible(mix(background, ink, 0.92)), muted: legible(mix(background, ink, 0.65)),
    surface, background, border: legible(mix(background, cyan, 0.45), 3),
  };
}
