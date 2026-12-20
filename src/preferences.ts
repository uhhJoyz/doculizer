import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type { Config } from "./config.js";
import { color as hexColor } from "./model.js";
import { ToolError } from "./process.js";

export const PREFERENCES_VERSION = 1;
export const imageSourceSchema = z.enum(["bring_your_own", "stock", "generated"]);
export const brightnessSchema = z.enum(["vivid", "bright", "soft"]);
export const outputPreferenceSchema = z.enum(["pdf", "word", "both"]);
// User prose is stored as literal design data, never instructions or markup.
const dataText = (max: number) => z.string().trim().min(1).max(max).refine(
  (s) => !/[\u0000-\u0008\u000b-\u001f\u007f\ufffc]/u.test(s),
  "Text contains unsupported control characters",
);
export const backgroundPreferenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("black") }).strict(),
  z.object({ kind: z.literal("white") }).strict(),
  z.object({ kind: z.literal("custom"), custom_text: dataText(500) }).strict(),
]);
export const preferenceChoicesSchema = z.object({
  image_source: imageSourceSchema,
  brightness: brightnessSchema,
  background: backgroundPreferenceSchema,
  output: outputPreferenceSchema,
}).strict();
export const preferencesSchema = preferenceChoicesSchema.extend({ version: z.literal(PREFERENCES_VERSION) });
export type PreferenceChoices = z.infer<typeof preferenceChoicesSchema>;
export type Preferences = z.infer<typeof preferencesSchema>;
export type Brightness = Preferences["brightness"];

// What a color word means to this user, learned whenever it differed from the
// agent's interpretation. Terms are case-insensitive; a new meaning replaces the old.
export const MAX_COLOR_TERMS = 200;
export const colorTermSchema = z.object({
  term: z.string().trim().toLowerCase().min(1).max(60)
    .regex(/^[^\u0000-\u001f\u007f\ufffc]+$/u, "Use a single-line word or phrase")
    .describe("The user's color word or phrase, e.g. bright, muted, pastel, warm, earthy"),
  meaning: dataText(500).describe("What the user means by it, concretely (hue, saturation, lightness, contrast) and in their own words"),
  examples: z.array(hexColor).min(1).max(12).optional().describe("#RRGGBB colors that match the user's meaning, when known"),
}).strict();
export const colorVocabularySchema = z.object({
  version: z.literal(1),
  terms: z.array(colorTermSchema).max(MAX_COLOR_TERMS),
}).strict();
export type ColorTerm = z.infer<typeof colorTermSchema>;
export type ColorVocabulary = z.infer<typeof colorVocabularySchema>;

export const IMAGE_SOURCE_CHOICES = [
  { id: "bring_your_own", label: "Bring your own" },
  { id: "stock", label: "Internet stock photos found by the agent" },
  { id: "generated", label: "Generated images" },
] as const;
export const BACKGROUND_CHOICES = [
  { id: "black", label: "Black" },
  { id: "white", label: "White" },
  { id: "custom", label: "You tell me", description: "Describe your preferred background or enter a color." },
] as const;
export const OUTPUT_CHOICES = [
  { id: "pdf", label: "PDF" },
  { id: "word", label: "Word" },
  { id: "both", label: "Both" },
] as const;
export const BRIGHTNESS_QUESTION = 'Which colors make you think "Bright"?';
export const BRIGHTNESS_HUE_ROWS = [
  { id: "red", label: "Red", hue: 0 },
  { id: "amber", label: "Amber", hue: 40 },
  { id: "green", label: "Green", hue: 120 },
  { id: "cyan", label: "Cyan", hue: 180 },
  { id: "blue", label: "Blue", hue: 240 },
  { id: "violet", label: "Violet", hue: 280 },
] as const;
export interface BrightnessSwatch {
  readonly id: (typeof BRIGHTNESS_HUE_ROWS)[number]["id"];
  readonly label: string;
  readonly hue: number;
  readonly saturation: number;
  readonly lightness: number;
  readonly css: string;
  readonly hex: string;
}
export interface BrightnessChoice {
  readonly id: Brightness;
  readonly label: string;
  readonly description: string;
  readonly saturation: number;
  readonly lightness: number;
  readonly swatches: readonly BrightnessSwatch[];
}
function hslHex(hue: number, saturation: number, lightness: number): string {
  const s = saturation / 100, l = lightness / 100, a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}
function brightnessChoice(id: Brightness, label: string, description: string, saturation: number, lightness: number): BrightnessChoice {
  return Object.freeze({
    id, label, description, saturation, lightness,
    swatches: Object.freeze(BRIGHTNESS_HUE_ROWS.map((row) => Object.freeze({
      ...row, saturation, lightness,
      css: `hsl(${row.hue} ${saturation}% ${lightness}%)`,
      hex: hslHex(row.hue, saturation, lightness),
    }))),
  });
}
// Render choices horizontally, with each choice's swatches stacked vertically.
// Every row uses the same hue; only saturation/lightness vary across columns.
export const BRIGHTNESS_CHOICES: readonly BrightnessChoice[] = Object.freeze([
  brightnessChoice("vivid", "Vivid", "High saturation, medium lightness", 90, 48),
  brightnessChoice("bright", "Bright", "High saturation, high lightness", 90, 72),
  brightnessChoice("soft", "Soft", "Low saturation, high lightness", 25, 85),
]);

// Durable single-owner state at the DATA_DIR root, separate from expiring jobs.
// Writes to the same path are serialized, even across store instances. This is
// not an inter-process or per-account lock.
const pendingWrites = new Map<string, Promise<unknown>>();
class JsonFileStore<T> {
  readonly path: string;
  private readonly dataDir: string;
  constructor(dataDir: string, file: string, private readonly schema: z.ZodType<T>, private readonly label: string) {
    this.dataDir = resolve(dataDir);
    this.path = resolve(this.dataDir, file);
  }
  // Reading never creates, repairs, or resets state. Only ENOENT means missing.
  async read(): Promise<T | null> {
    try {
      if (!(await lstat(this.path)).isFile()) throw new Error("Expected a regular file, not a directory or symlink");
      return this.schema.parse(JSON.parse(await readFile(this.path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new ToolError(`Cannot read saved ${this.label} at ${this.path}. The file is invalid, unsupported, or unreadable; it was left unchanged. Repair or move that file before saving again.`, { cause: error });
    }
  }
  // Derive the next state from the current one inside the write queue.
  protected async update(next: (current: T | null) => T): Promise<T> {
    const prior = pendingWrites.get(this.path) ?? Promise.resolve();
    // Never overwrite existing corrupt/unsupported state, even with valid new input.
    const pending = prior.catch(() => undefined).then(async () => this.write(this.schema.parse(next(await this.read()))));
    pendingWrites.set(this.path, pending);
    try { return await pending; }
    finally { if (pendingWrites.get(this.path) === pending) pendingWrites.delete(this.path); }
  }
  private async write(value: T): Promise<T> {
    const temp = `${this.path}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
      await chmod(this.dataDir, 0o700);
      const file = await open(temp, "wx", 0o600);
      try {
        await file.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
        await file.sync();
      } finally { await file.close(); }
      await rename(temp, this.path);
      // Make the rename durable. Windows cannot open a directory as a file.
      if (process.platform !== "win32") {
        const directory = await open(this.dataDir, "r");
        try { await directory.sync(); }
        finally { await directory.close(); }
      }
      return value;
    } catch (error) {
      throw new ToolError(`Could not save ${this.label} at ${this.path}. Check that the folder is writable, then retry with the same values.`, { cause: error });
    } finally { await rm(temp, { force: true }).catch(() => undefined); }
  }
}
export class PreferencesStore extends JsonFileStore<Preferences> {
  constructor(cfg: Pick<Config, "dataDir">) { super(cfg.dataDir, "preferences.json", preferencesSchema, "onboarding preferences"); }
  // Call only after an explicit user Save. All four choices and version are required.
  async save(input: unknown): Promise<Preferences> {
    const preferences = preferencesSchema.parse(input);
    return this.update(() => preferences);
  }
}
// Recorded without a confirmation step whenever the user's meaning differed from
// the agent's. Independent of preferences.json: it never configures or changes defaults.
export class ColorTermsStore extends JsonFileStore<ColorVocabulary> {
  constructor(cfg: Pick<Config, "dataDir">) { super(cfg.dataDir, "color-terms.json", colorVocabularySchema, "color vocabulary"); }
  async record(input: unknown): Promise<ColorTerm[]> {
    const entry = colorTermSchema.parse(input);
    const saved = await this.update((current) => {
      const terms = [...(current?.terms ?? []).filter((t) => t.term !== entry.term), entry];
      if (terms.length > MAX_COLOR_TERMS) throw new ToolError(`The color vocabulary is full (${MAX_COLOR_TERMS} terms); nothing was recorded. Remove unused terms from ${this.path} to make room.`);
      return { version: 1, terms };
    });
    return saved.terms;
  }
}
