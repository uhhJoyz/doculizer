import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  BACKGROUND_CHOICES, BRIGHTNESS_CHOICES, BRIGHTNESS_HUE_ROWS, BRIGHTNESS_QUESTION,
  ColorTermsStore, IMAGE_SOURCE_CHOICES, MAX_COLOR_TERMS, OUTPUT_CHOICES, PREFERENCES_VERSION, PreferencesStore,
  colorTermSchema, preferenceChoicesSchema, preferencesSchema, type Preferences,
} from "../src/preferences.js";
import { ToolError } from "../src/process.js";
import { config } from "../src/config.js";
import { Store } from "../src/store.js";
import { sample } from "./helpers.js";

const choices = () => ({
  image_source: "bring_your_own" as const,
  brightness: "vivid" as const,
  background: { kind: "white" as const },
  output: "pdf" as const,
});
const preferences = (): Preferences => ({ version: PREFERENCES_VERSION, ...choices() });
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), "doculizer-preferences-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, "data"), store = new PreferencesStore({ dataDir });
  return { root, dataDir, store };
}

test("preferences require exactly four choices and a supported explicit version", () => {
  assert.deepEqual(preferenceChoicesSchema.parse(choices()), choices());
  assert.deepEqual(preferencesSchema.parse(preferences()), preferences());
  for (const key of Object.keys(preferences())) {
    const input: Record<string, unknown> = { ...preferences() };
    delete input[key];
    assert.equal(preferencesSchema.safeParse(input).success, false, `missing ${key}`);
  }
  for (const input of [
    {}, null, { ...preferences(), version: 0 }, { ...preferences(), version: 2 },
    { ...preferences(), version: "1" }, { ...preferences(), extra: true },
    { ...preferences(), image_source: "anything" }, { ...preferences(), brightness: "anything" },
    { ...preferences(), output: "docx" }, { ...preferences(), background: "white" },
    { ...preferences(), background: { kind: "anything" } },
  ]) assert.equal(preferencesSchema.safeParse(input).success, false);
});

test("every offered option is valid, with no implicit choice defaults", () => {
  for (const image of IMAGE_SOURCE_CHOICES) for (const brightness of BRIGHTNESS_CHOICES) {
    for (const background of BACKGROUND_CHOICES) for (const output of OUTPUT_CHOICES) {
      assert.equal(preferencesSchema.safeParse({
        version: 1, image_source: image.id, brightness: brightness.id, output: output.id,
        background: background.id === "custom" ? { kind: "custom", custom_text: "Warm ivory" } : { kind: background.id },
      }).success, true);
    }
  }
});

test("custom background is trimmed, bounded and required only for custom selections", () => {
  const custom = { ...preferences(), background: { kind: "custom", custom_text: " \n  warm ivory / #FFF8E7  \t" } };
  assert.deepEqual(preferencesSchema.parse(custom).background, { kind: "custom", custom_text: "warm ivory / #FFF8E7" });
  for (const background of [
    { kind: "custom" }, { kind: "custom", custom_text: " \n\t " },
    { kind: "custom", custom_text: "x".repeat(501) }, { kind: "custom", custom_text: "bad\u0000text" },
    { kind: "custom", custom_text: "bad\u007ftext" }, { kind: "custom", custom_text: 123 },
    { kind: "custom", custom_text: "ivory", extra: true },
    { kind: "black", custom_text: "stale ivory" }, { kind: "white", custom_text: "" },
  ]) assert.equal(preferencesSchema.safeParse({ ...preferences(), background }).success, false);
});

test("three swatch columns have matching vertical hue rows and intended saturation/lightness", () => {
  assert.equal(BRIGHTNESS_QUESTION, 'Which colors make you think "Bright"?');
  assert.deepEqual(BRIGHTNESS_CHOICES.map((choice) => choice.id), ["vivid", "bright", "soft"]);
  assert.deepEqual(BRIGHTNESS_CHOICES.map(({ saturation, lightness }) => [saturation, lightness]), [[90, 48], [90, 72], [25, 85]]);
  assert.equal(new Set(BRIGHTNESS_HUE_ROWS.map((row) => row.hue)).size, BRIGHTNESS_HUE_ROWS.length);
  for (const choice of BRIGHTNESS_CHOICES) {
    assert.ok(choice.label && choice.description);
    assert.equal(choice.swatches.length, BRIGHTNESS_HUE_ROWS.length);
    choice.swatches.forEach((swatch, i) => {
      const row = BRIGHTNESS_HUE_ROWS[i]!;
      assert.equal(swatch.id, row.id);
      assert.equal(swatch.hue, row.hue);
      assert.equal(swatch.saturation, choice.saturation);
      assert.equal(swatch.lightness, choice.lightness);
      assert.equal(swatch.css, `hsl(${row.hue} ${choice.saturation}% ${choice.lightness}%)`);
      assert.match(swatch.hex, /^#[0-9A-F]{6}$/);
    });
  }
  assert.deepEqual(BRIGHTNESS_CHOICES.map((choice) => choice.swatches[0]!.hex), ["#E90C0C", "#F87777", "#E2CFCF"]);
});

test("missing preferences are distinct from saved state and reads have no filesystem side effects", async (t) => {
  const { root, dataDir, store } = await fixture(t);
  assert.equal(await store.read(), null);
  assert.equal(await new PreferencesStore({ dataDir }).read(), null);
  assert.deepEqual(await readdir(root), []);
});

test("explicit save is restart-safe, trimmed, private and leaves no temporary files", async (t) => {
  const { dataDir, store } = await fixture(t);
  const input = { ...preferences(), background: { kind: "custom", custom_text: "  navy  " } };
  const expected = preferencesSchema.parse(input);
  assert.deepEqual(await store.save(input), expected);
  assert.deepEqual(await new PreferencesStore({ dataDir }).read(), expected);
  assert.deepEqual(JSON.parse(await readFile(store.path, "utf8")), expected);
  assert.equal((await lstat(dataDir)).mode & 0o777, 0o700);
  assert.equal((await lstat(store.path)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dataDir), ["preferences.json"]);
});

test("replacement is private, removes stale custom text, and restricts an existing data directory", async (t) => {
  const { dataDir, store } = await fixture(t);
  await store.save({ ...preferences(), background: { kind: "custom", custom_text: "ivory" } });
  await chmod(dataDir, 0o755);
  await chmod(store.path, 0o644);
  const saved = await store.save({ ...preferences(), background: { kind: "black" }, output: "both" });
  assert.deepEqual(saved.background, { kind: "black" });
  assert.equal((await lstat(dataDir)).mode & 0o777, 0o700);
  assert.equal((await lstat(store.path)).mode & 0o777, 0o600);
  assert.deepEqual(await store.read(), saved);
  assert.deepEqual(await readdir(dataDir), ["preferences.json"]);
});

test("invalid saves do not create storage or alter saved preferences", async (t) => {
  const { root, store } = await fixture(t);
  await assert.rejects(store.save({}), /Invalid/);
  assert.deepEqual(await readdir(root), []);
  await store.save(preferences());
  const original = await readFile(store.path, "utf8");
  await assert.rejects(store.save({ ...preferences(), background: { kind: "custom" } }));
  assert.equal(await readFile(store.path, "utf8"), original);
});

test("malformed, partial and unsupported existing files fail visibly and cannot be silently overwritten", async (t) => {
  const { dataDir, store } = await fixture(t);
  await mkdir(dataDir);
  for (const content of [
    "{not json", "", "null", "{}", JSON.stringify(choices()),
    JSON.stringify({ ...preferences(), version: 2 }),
    JSON.stringify({ ...preferences(), extra: true }),
    JSON.stringify({ ...preferences(), background: { kind: "white", custom_text: "stale" } }),
  ]) {
    await writeFile(store.path, content);
    await assert.rejects(store.read(), (error) => error instanceof ToolError && /left unchanged/.test(error.message));
    await assert.rejects(store.save(preferences()), /left unchanged/);
    assert.equal(await readFile(store.path, "utf8"), content);
    assert.deepEqual(await readdir(dataDir), ["preferences.json"]);
  }
  // A rejected write must not poison the queue after an operator repairs the file.
  await rm(store.path);
  assert.deepEqual(await store.save(preferences()), preferences());
});

test("an existing directory or symlink is not treated as missing or overwritten", async (t) => {
  const { root, dataDir, store } = await fixture(t);
  await mkdir(store.path, { recursive: true });
  await assert.rejects(store.read(), /left unchanged/);
  await assert.rejects(store.save(preferences()), /left unchanged/);
  assert.equal((await lstat(store.path)).isDirectory(), true);
  await rm(store.path, { recursive: true });
  const target = join(root, "other.json"), content = JSON.stringify(preferences());
  await writeFile(target, content);
  await symlink(target, store.path);
  await assert.rejects(store.read(), /left unchanged/);
  await assert.rejects(store.save(preferences()), /left unchanged/);
  assert.equal((await lstat(store.path)).isSymbolicLink(), true);
  assert.equal(await readFile(target, "utf8"), content);
  assert.deepEqual(await readdir(dataDir), ["preferences.json"]);
});

test("saves are serialized across fresh store instances for the same path", async (t) => {
  const { dataDir } = await fixture(t);
  let active = 0, maxActive = 0;
  class ObservedStore extends PreferencesStore {
    override async read() {
      active++;
      maxActive = Math.max(maxActive, active);
      try { await setImmediate(); return await super.read(); }
      finally { active--; }
    }
  }
  const inputs = Array.from({ length: 24 }, (_, i) => ({
    ...preferences(), background: { kind: "custom", custom_text: `save ${i}` },
  }));
  const results = await Promise.all(inputs.map((input) => new ObservedStore({ dataDir }).save(input)));
  assert.equal(maxActive, 1);
  assert.deepEqual(results, inputs);
  assert.deepEqual(await new PreferencesStore({ dataDir }).read(), inputs.at(-1));
  assert.deepEqual(await readdir(dataDir), ["preferences.json"]);
});

test("save snapshots input before it is queued and concurrent readers only see complete records", async (t) => {
  const { dataDir, store } = await fixture(t);
  await store.save(preferences());
  const input = { ...preferences(), background: { kind: "custom", custom_text: "original" } };
  const pending = store.save(input);
  input.background.custom_text = "changed after Save";
  assert.deepEqual((await pending).background, { kind: "custom", custom_text: "original" });
  const writes = Promise.all(Array.from({ length: 12 }, (_, i) => store.save({
    ...preferences(), background: { kind: "custom", custom_text: `complete ${i}` },
  })));
  const reader = new PreferencesStore({ dataDir });
  for (let i = 0; i < 30; i++) assert.equal(preferencesSchema.safeParse(await reader.read()).success, true);
  await writes;
  assert.deepEqual(await readdir(dataDir), ["preferences.json"]);
});

test("preferences outlive expired document cleanup and fresh document/preference store instances", async (t) => {
  const { dataDir, store } = await fixture(t);
  const cfg = config({ DATA_DIR: dataDir, ALLOW_ANONYMOUS_LOCAL: "true" });
  const documents = new Store(cfg);
  await documents.init();
  const { record } = await documents.create(sample());
  record.expiresAt = Date.now() - 1;
  await documents.save(record);
  await store.save(preferences());
  await new Store(cfg).init();
  assert.deepEqual(await readdir(dataDir), ["preferences.json"]);
  assert.deepEqual(await new PreferencesStore(cfg).read(), preferences());
});

test("color terms are normalized, bounded data with optional concrete examples", () => {
  assert.deepEqual(
    colorTermSchema.parse({ term: "  Bright ", meaning: " pastel: low saturation, high lightness \n", examples: ["#F8C8DC"] }),
    { term: "bright", meaning: "pastel: low saturation, high lightness", examples: ["#F8C8DC"] },
  );
  for (const input of [
    {}, { term: "bright" }, { meaning: "pastel" }, { term: " ", meaning: "pastel" },
    { term: "x".repeat(61), meaning: "pastel" }, { term: "bright\nred", meaning: "pastel" },
    { term: "bright", meaning: " " }, { term: "bright", meaning: "x".repeat(501) },
    { term: "bright", meaning: "pastel", examples: [] }, { term: "bright", meaning: "pastel", examples: ["pink"] },
    { term: "bright", meaning: "pastel", examples: Array(13).fill("#FFFFFF") },
    { term: "bright", meaning: "pastel", extra: true },
  ]) assert.equal(colorTermSchema.safeParse(input).success, false);
});

test("color terms record privately, replace a term case-insensitively and never touch saved defaults", async (t) => {
  const { root, dataDir } = await fixture(t);
  const terms = new ColorTermsStore({ dataDir });
  assert.equal(await terms.read(), null);
  assert.deepEqual(await readdir(root), []);
  await terms.record({ term: "Bright", meaning: "pastel", examples: ["#F8C8DC"] });
  await terms.record({ term: "earthy", meaning: "olive and clay browns" });
  const latest = await terms.record({ term: " BRIGHT ", meaning: "medium saturation, 75% lightness" });
  assert.deepEqual(latest, [
    { term: "earthy", meaning: "olive and clay browns" },
    { term: "bright", meaning: "medium saturation, 75% lightness" },
  ]);
  assert.deepEqual(await new ColorTermsStore({ dataDir }).read(), { version: 1, terms: latest });
  assert.equal((await lstat(dataDir)).mode & 0o777, 0o700);
  assert.equal((await lstat(terms.path)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dataDir), ["color-terms.json"]);
  assert.equal(await new PreferencesStore({ dataDir }).read(), null);
});

test("invalid, full or unreadable color vocabularies are never overwritten", async (t) => {
  const { root, dataDir } = await fixture(t);
  const terms = new ColorTermsStore({ dataDir });
  await assert.rejects(terms.record({ term: "bright" }), /Invalid/);
  assert.deepEqual(await readdir(root), []);
  await mkdir(dataDir);
  const full = JSON.stringify({ version: 1, terms: Array.from({ length: MAX_COLOR_TERMS }, (_, i) => ({ term: `term ${i}`, meaning: "meaning" })) });
  await writeFile(terms.path, full);
  await assert.rejects(terms.record({ term: "new", meaning: "pastel" }), /full/);
  assert.equal(await readFile(terms.path, "utf8"), full);
  assert.equal((await terms.record({ term: "term 0", meaning: "replaced" })).length, MAX_COLOR_TERMS);
  for (const content of ["{broken", JSON.stringify({ version: 2, terms: [] }), JSON.stringify({ version: 1, terms: [{ term: "bright" }] })]) {
    await writeFile(terms.path, content);
    await assert.rejects(terms.read(), (error) => error instanceof ToolError && /color vocabulary.*left unchanged/.test(error.message));
    await assert.rejects(terms.record({ term: "bright", meaning: "pastel" }), /left unchanged/);
    assert.equal(await readFile(terms.path, "utf8"), content);
  }
});
