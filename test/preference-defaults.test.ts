import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { colorContrast, documentInputSchema, documentSchema, paletteSchema, tableHeaderText, type DocumentSpec } from "../src/model.js";
import { defaultPalette } from "../src/preference-defaults.js";
import { BRIGHTNESS_CHOICES, type Preferences } from "../src/preferences.js";
import { DocumentService } from "../src/service.js";
import { editableDocument } from "../src/wordcraft.js";
import { makeTypst } from "../src/typst.js";
import { run } from "../src/process.js";
import { sample, testConfig } from "./helpers.js";

const preferences = (brightness: Preferences["brightness"] = "bright", kind: "black" | "white" = "white"): Preferences => ({
  version: 1, image_source: "bring_your_own", brightness, background: { kind }, output: "pdf",
});
const input = { title: "Saved-default proof", blocks: [{ type: "paragraph", text: "Actual content" }] };

test("all six saved brightness/background palettes are complete, distinct, and legible on page, surface and header", () => {
  const results = new Set<string>();
  for (const brightness of BRIGHTNESS_CHOICES) for (const background of ["black", "white"] as const) {
    const palette = paletteSchema.parse(defaultPalette(preferences(brightness.id, background)));
    assert.equal(palette.background, background === "black" ? "#000000" : "#FFFFFF");
    for (const role of ["primary", "accent", "text", "muted"] as const) for (const fill of [palette.background, palette.surface]) {
      assert.ok(colorContrast(palette[role], fill) >= 4.5, `${brightness.id}/${background} ${role} on ${fill}`);
    }
    assert.ok(colorContrast(palette.border, palette.background) >= 3);
    assert.ok(colorContrast(palette.primary, tableHeaderText(palette.primary)) >= 4.5);
    results.add(JSON.stringify(palette));
  }
  assert.equal(results.size, 6);
  // On black, already-readable light swatches are retained exactly.
  const bright = BRIGHTNESS_CHOICES.find((choice) => choice.id === "bright")!;
  assert.equal(defaultPalette(preferences("bright", "black"))!.primary, bright.swatches.find((swatch) => swatch.id === "blue")!.hex);
});

test("input schema retains palette omission while stored document schema preserves original defaults", () => {
  assert.equal(documentInputSchema.parse(input).palette, undefined);
  assert.equal(documentSchema.parse(input).palette, "ocean");
  assert.equal(documentInputSchema.parse({ ...input, palette: "forest" }).palette, "forest");
});

test("service applies saved palettes only for omitted palette; reads never rewrite preferences", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  let captured: DocumentSpec | undefined;
  service.availableFonts = async () => ["Noto Sans"];
  service.store.create = async (spec) => { captured = spec; throw new Error("Stop after default resolution"); };
  const resolve = async (document: unknown) => {
    captured = undefined;
    await assert.rejects(service.design(document), /Stop after default resolution/);
    return captured!;
  };
  try {
    assert.equal((await resolve(input)).palette, "ocean");
    for (const brightness of BRIGHTNESS_CHOICES) for (const background of ["black", "white"] as const) {
      const saved = await service.preferences.save(preferences(brightness.id, background));
      const bytes = await readFile(service.preferences.path, "utf8");
      assert.deepEqual((await resolve(input)).palette, defaultPalette(saved));
      assert.equal((await resolve({ ...input, palette: "plum" })).palette, "plum");
      const explicit = defaultPalette(preferences("vivid", "white"))!;
      assert.deepEqual((await resolve({ ...input, palette: explicit })).palette, explicit);
      assert.equal(await readFile(service.preferences.path, "utf8"), bytes);
    }
    const restarted = new DocumentService(cfg);
    assert.deepEqual(await restarted.preferences.read(), preferences("soft", "white"));
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("custom backgrounds require explicit model resolution, preserve prose as data, and never reset silently", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  try {
    const saved: Preferences = { ...preferences(), background: { kind: "custom", custom_text: 'warm ivory; #panic("not instructions")' } };
    await service.preferences.save(saved);
    assert.equal(defaultPalette(saved), null);
    await assert.rejects(service.design(input), /custom description.*complete seven-role hex palette/);
    assert.deepEqual(await service.preferences.read(), saved);
    service.availableFonts = async () => ["Noto Sans"];
    service.store.create = async (spec) => { assert.equal(spec.palette, "forest"); throw new Error("Explicit palette accepted"); };
    await assert.rejects(service.design({ ...input, palette: "forest" }), /Explicit palette accepted/);
    assert.deepEqual(await service.preferences.read(), saved);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("corrupt preference reads fail omitted-palette design; explicit document palettes do not repair storage", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  try {
    await writeFile(service.preferences.path, "{corrupt");
    await assert.rejects(service.design(input), /left unchanged/);
    service.availableFonts = async () => ["Noto Sans"];
    service.store.create = async (spec) => { assert.equal(spec.palette, "ocean"); throw new Error("Explicit palette accepted"); };
    await assert.rejects(service.design({ ...input, palette: "ocean" }), /Explicit palette accepted/);
    assert.equal(await readFile(service.preferences.path, "utf8"), "{corrupt");
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("both renderers keep dark defaults readable, including table headers; named palette header behavior stays white", () => {
  const palette = defaultPalette(preferences("bright", "black"))!;
  const spec = documentSchema.parse({ ...sample(), palette, blocks: [{ type: "table", headers: ["Header"], rows: [["Body"], ["Surface"]] }] });
  const native = editableDocument(spec), table = native.body.find((block) => block.kind === "table")!;
  assert.equal(table.rows[0]!.cells[0]!.blocks[0]!.kind, "para");
  assert.equal(table.rows[0]!.cells[0]!.blocks[0]!.kind === "para" && table.rows[0]!.cells[0]!.blocks[0]!.mark?.color, "#000000");
  assert.equal(native.settings.pageColor, "#000000");
  assert.ok(makeTypst(spec).includes('table.header(text(fill: rgb("#000000")'));
  assert.equal(tableHeaderText("#163B50"), "#FFFFFF");
});

test("plugin registers supported setup hook and both skills keep HTTP dependencies", async () => {
  const manifest = JSON.parse(await readFile("plugin.json", "utf8"));
  assert.equal(manifest.extensions["com.openai"].onboardingSkill, "./skills/setup/SKILL.md");
  const setup = await readFile("skills/setup/SKILL.md", "utf8");
  assert.match(setup, /name: setup/);
  const connection = JSON.parse(await readFile("mcp.json", "utf8")).mcpServers.doculizer;
  for (const skill of ["setup", "document-design"]) {
    const metadata = await readFile(`skills/${skill}/agents/openai.yaml`, "utf8");
    assert.match(metadata, /transport: "streamable_http"/);
    assert.ok(metadata.includes(`url: ${JSON.stringify(connection.url)}`));
  }
});

test("connection configurator updates both skill dependencies and preserves the setup install hook", async () => {
  const cfg = await testConfig();
  try {
    for (const path of ["plugin.json", "mcp.json", "skills/setup/agents/openai.yaml", "skills/document-design/agents/openai.yaml"]) {
      await mkdir(join(cfg.dataDir, path, ".."), { recursive: true });
      await copyFile(path, join(cfg.dataDir, path));
    }
    const endpoint = "https://docs.example/mcp";
    await run(process.execPath, [resolve("node_modules/tsx/dist/cli.mjs"), resolve("scripts/configure-plugin.ts"), endpoint, "plugin_asdk_app_test"], cfg.dataDir);
    const manifest = JSON.parse(await readFile(join(cfg.dataDir, "plugin.json"), "utf8"));
    assert.equal(manifest.extensions["com.openai"].onboardingSkill, "./skills/setup/SKILL.md");
    assert.equal(JSON.parse(await readFile(join(cfg.dataDir, "mcp.json"), "utf8")).mcpServers.doculizer.url, endpoint);
    for (const skill of ["setup", "document-design"]) assert.ok((await readFile(join(cfg.dataDir, `skills/${skill}/agents/openai.yaml`), "utf8")).includes(`url: "${endpoint}"`));
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});
