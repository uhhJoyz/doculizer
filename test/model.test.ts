import { test } from "node:test";
import assert from "node:assert/strict";
import { documentSchema, dimensions, resolvePalette } from "../src/model.js";
import { makeTypst, quote } from "../src/typst.js";
import { editableDocument } from "../src/wordcraft.js";
import { sample } from "./helpers.js";

test("schema supplies portable defaults and both page orientations", () => {
  const d = sample();
  assert.equal(d.typography.font, "Noto Sans");
  assert.equal(d.palette, "ocean");
  assert.deepEqual(dimensions({ ...d, page: { ...d.page, size: "letter", orientation: "landscape" } }), { w: 792, h: 612 });
});
test("rejects malformed tables, colors, links, programs and excessive documents", () => {
  const cases = [
    { ...sample(), palette: { primary: "red" } },
    { ...sample(), source: "#read(\"/etc/passwd\")" },
    { ...sample(), blocks: [{ type: "table", headers: ["a", "b"], rows: [["one"]] }] },
    { ...sample(), blocks: [{ type: "table", headers: ["a", "b"], rows: [["a", "b"]], widths: [1] }] },
    { ...sample(), blocks: [{ type: "paragraph", text: [{ text: "x", link: "file:///etc/passwd" }] }] },
    { ...sample(), blocks: [{ type: "paragraph", text: "\u0000bad" }] },
    { ...sample(), typography: { ...sample().typography, font: 'bad"); read("x")' } },
    { ...sample(), blocks: Array.from({ length: 30 }, () => ({ type: "paragraph", text: "x".repeat(10000) })) },
  ];
  for (const input of cases) assert.equal(documentSchema.safeParse(input).success, false);
});
test("Typst text, quotes and escape sequences stay quoted data", () => {
  const payload = '#read("/etc/passwd") [*hello*] \\ #panic("oops")\n👋';
  const source = makeTypst(documentSchema.parse({ ...sample(), blocks: [{ type: "paragraph", text: payload }] }));
  assert.ok(source.includes(`text(${quote(payload)})`));
  assert.ok(source.includes("<doculizer-pages>"));
  assert.ok(source.includes('fill: rgb("#163B50")'));
});
test("custom palette and rich text map to native WordCraft properties; runs use UTF-8 byte counts", () => {
  const d = sample(), p = { ...resolvePalette(d), primary: "#123456", accent: "#ABCD00" };
  const doc = editableDocument(documentSchema.parse({ ...d, palette: p, blocks: [{ type: "paragraph", text: [{ text: "café 👋", bold: true, color: "accent" }, { text: " link", link: "https://example.com" }] }] }));
  const para = doc.body[1]!;
  assert.equal(para.kind, "para");
  if (para.kind !== "para") throw new Error();
  assert.equal(para.runs[0]!.len, Buffer.byteLength("café 👋"));
  assert.equal(para.runs[0]!.props?.bold, true);
  assert.equal(para.runs[0]!.props?.color, "#ABCD00");
  assert.equal(para.runs[1]!.props?.link, "https://example.com");
});
