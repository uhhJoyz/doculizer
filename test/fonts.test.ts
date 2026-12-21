import { test } from "node:test";
import assert from "node:assert/strict";
import { BUNDLED_FONTS, bundledFont, fontFile, hasBold } from "../src/fonts.js";
import { documentSchema } from "../src/model.js";
import { editableDocument, embedFonts, usedFonts, type NativeDocument } from "../src/wordcraft.js";
import { sample } from "./helpers.js";

test("bundled fonts: pinned, uniquely named files, a regular face each, roles and a description", () => {
  const files = BUNDLED_FONTS.flatMap((f) => Object.values(f.faces).map(([path]) => fontFile(path)));
  assert.equal(new Set(files).size, files.length, "every face keeps its own file name in fonts/");
  assert.equal(new Set(BUNDLED_FONTS.map((f) => f.family)).size, BUNDLED_FONTS.length);
  for (const font of BUNDLED_FONTS) {
    assert.ok(font.faces.regular, font.family);
    assert.match(font.source, /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[0-9a-f]{40}(\/|$)/, `${font.family} is pinned by commit`);
    for (const [path, digest] of [...Object.values(font.faces), font.license]) { assert.match(digest, /^[0-9a-f]{64}$/); assert.doesNotMatch(path, /^\/|\.\./); }
    assert.ok(Object.values(font.faces).every(([path]) => /\.ttf$/.test(path)), `${font.family}: static TrueType faces only`);
    assert.ok(font.roles.length && font.character.length > 20, font.family);
  }
  assert.equal(bundledFont("Noto Sans")?.category, "sans");
  assert.deepEqual([hasBold("Lora"), hasBold("Bebas Neue"), hasBold("DM Serif Display"), hasBold("Arial")], [true, false, false, true], "installed families are assumed to have bold");
});

test("used fonts: families from styles, runs and list markers; bold and italic anywhere", () => {
  const spec = documentSchema.parse({ ...sample(), typography: { font: "Lora", heading_fonts: { h1: "Montserrat" } }, blocks: [{ type: "heading", level: 1, text: "One" }, { type: "list", items: [[{ text: "code", code: true }]] }] });
  const used = usedFonts(editableDocument(spec));
  assert.deepEqual([[...used.families].sort(), used.bold, used.italic], [["DejaVu Sans Mono", "Lora", "Montserrat"], true, false]);
  assert.deepEqual(usedFonts({ body: [], lastSection: {}, core: {}, settings: { majorFont: "Lora" } }), { families: new Set(), bold: false, italic: false }, "theme fonts alone (a visual export) need nothing embedded");
});

test("embedded fonts: obfuscated per ECMA-376 with keys from their bytes, listed in the font table in face order", () => {
  const face = (seed: number) => Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 7 + seed) % 256));
  const doc: NativeDocument = { body: [], lastSection: {}, core: {}, settings: {} };
  embedFonts(doc, []);
  assert.equal(doc.passthrough, undefined, "nothing to embed leaves the document alone");
  const faces = [{ family: "Lora", face: "bold" as const, data: face(1) }, { family: "Bebas & Co", face: "regular" as const, data: face(2) }, { family: "Lora", face: "regular" as const, data: face(3) }];
  embedFonts(doc, faces);
  const parts = doc.passthrough!, text = (name: string) => Buffer.from(parts[name]!, "base64").toString("utf8");
  const table = text("word/fontTable.xml");
  assert.match(table, /<w:font w:name="Bebas &amp; Co"><w:embedRegular r:id="rIdFont1" w:fontKey="\{[0-9A-F-]{36}\}"\/><\/w:font><w:font w:name="Lora"><w:embedRegular r:id="rIdFont2" [^>]+\/><w:embedBold r:id="rIdFont3" [^>]+\/><\/w:font>/);
  // Undo the obfuscation as Word does: XOR the first 32 bytes with the key's bytes read from its end.
  for (const [i, original] of [[1, faces[1]!.data], [2, faces[2]!.data], [3, faces[0]!.data]] as const) {
    const key = new RegExp(`r:id="rIdFont${i}" w:fontKey="\\{([0-9A-F-]+)\\}"`).exec(table)![1]!, mask = Buffer.from(key.replace(/-/g, ""), "hex").reverse();
    const stored = Buffer.from(parts[`word/fonts/font${i}.odttf`]!, "base64");
    assert.notDeepEqual(stored.subarray(0, 32), original.subarray(0, 32));
    for (let k = 0; k < 32; k++) stored[k]! ^= mask[k % 16]!;
    assert.deepEqual(stored, original, `font${i}.odttf`);
  }
  assert.deepEqual(text("wordcraft:embedded.parts").trimEnd().split("\n").map((l) => l.split("\t").slice(0, 3).join(" ")), [
    "P word/fontTable.xml application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml",
    ...[1, 2, 3].map((i) => `P word/fonts/font${i}.odttf application/vnd.openxmlformats-officedocument.obfuscatedFont`),
    ...[1, 2, 3].map((i) => `R word/fontTable.xml rIdFont${i}`),
  ]);
  assert.match(text("wordcraft:settings.orig"), /<w:embedTrueTypeFonts\/>/, "Word keeps embedding them when the user saves the file");
});
