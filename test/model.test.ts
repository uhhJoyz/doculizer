import { test } from "node:test";
import assert from "node:assert/strict";
import { documentSchema, dimensions, resolvePalette } from "../src/model.js";
import { makeTypst, quote } from "../src/typst.js";
import { editableDocument, type NativePara } from "../src/wordcraft.js";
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

test("subscript and superscript spans render with Typst sub/super and WordCraft vertAlign", () => {
  const text = [{ text: "H" }, { text: "2", script: "sub" }, { text: "O, x" }, { text: "2", script: "super", bold: true }];
  assert.equal(documentSchema.safeParse({ ...sample(), blocks: [{ type: "paragraph", text: [{ text: "2", script: "subscript" }] }] }).success, false);
  const spec = documentSchema.parse({ ...sample(), blocks: [{ type: "paragraph", text }] });
  const typ = makeTypst(spec);
  assert.ok(typ.includes('text("H") + sub(text("2")) + text("O, x") + strong(super(text("2")))'), typ);
  const para = editableDocument(spec).body[1] as NativePara;
  assert.deepEqual(para.runs.map((r) => r.props?.vertAlign), [undefined, "subscript", undefined, "superscript"]);
  assert.equal(para.runs[3]!.props?.bold, true);
});

test("image blocks need a path and alt text, have bounded width and count, and render in Typst and Word", () => {
  const image = { type: "image", path: "/pictures/logo.svg", alt: "Library logo" };
  assert.deepEqual(documentSchema.parse({ ...sample(), blocks: [image] }).blocks[0], { ...image, width_pct: 100, align: "center" });
  for (const bad of [{ ...image, alt: "" }, { type: "image", path: "/x.png" }, { ...image, path: "" }, { ...image, width_pct: 5 }, { ...image, width_pct: 120 }, { ...image, align: "justify" }, { ...image, extra: 1 }]) {
    assert.equal(documentSchema.safeParse({ ...sample(), blocks: [bad] }).success, false, JSON.stringify(bad));
  }
  assert.equal(documentSchema.safeParse({ ...sample(), blocks: Array(31).fill(image) }).success, false);
  const spec = documentSchema.parse({ ...sample(), blocks: [{ ...image, caption: '"Quoted" #panic()', width_pct: 60, align: "right" }] });
  const typ = makeTypst(spec, ["image-1.svg"]);
  assert.ok(typ.includes('align(right, { image("image-1.svg", width: 60%, alt: "Library logo"); v(4pt);'));
  assert.ok(typ.includes(quote('"Quoted" #panic()')), "captions stay literal text");
  assert.throws(() => makeTypst(spec), /Missing image file/);
  const native = editableDocument(spec, [{ data: Buffer.from("png-bytes"), w: 200, h: 100 }]);
  const [, picture, caption] = native.body as NativePara[];
  assert.deepEqual(native.media, { "image-1.png": Buffer.from("png-bytes").toString("base64") });
  assert.deepEqual(picture!.objects, [{ type: "image", media: "image-1.png", w: 200, h: 100, alt: "Library logo" }]);
  assert.equal(picture!.props.align, "right"); assert.equal(picture!.props.keepNext, true);
  assert.equal(caption!.text, '"Quoted" #panic()');
  assert.throws(() => editableDocument(spec), /Missing raster/);
});
