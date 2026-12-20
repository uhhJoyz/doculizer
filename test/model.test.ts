import { test } from "node:test";
import assert from "node:assert/strict";
import { documentSchema, dimensions, resolvePalette, wrappedBlocks, type Block } from "../src/model.js";
import { makeTypst, quote } from "../src/typst.js";
import { editableDocument, type NativePara, type NativeTable } from "../src/wordcraft.js";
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
  // A hidden bookmark naming the block comes first: two object placeholders of three bytes each.
  assert.deepEqual([para.runs[0], para.objects], [{ len: 6 }, [{ type: "bookmarkStart", name: "_Dz_0" }, { type: "bookmarkEnd", name: "_Dz_0" }]]);
  assert.equal(para.text, "\ufffc\ufffccafé 👋 link");
  assert.equal(para.runs[1]!.len, Buffer.byteLength("café 👋"));
  assert.equal(para.runs[1]!.props?.bold, true);
  assert.equal(para.runs[1]!.props?.color, "#ABCD00");
  assert.equal(para.runs[2]!.props?.link, "https://example.com");
});

test("list items with several spans stay code, never markup with literal operators", () => {
  const typ = makeTypst(documentSchema.parse({ ...sample(), blocks: [{ type: "list", ordered: true, items: ["One", [{ text: "Bold ", bold: true }, { text: "italic", italic: true }]] }] }));
  assert.ok(typ.includes('#enum(tight: false, text("One"), strong(text("Bold ")) + emph(text("italic")))'), typ);
});
test("subscript and superscript spans render with Typst sub/super and WordCraft vertAlign", () => {
  const text = [{ text: "H" }, { text: "2", script: "sub" }, { text: "O, x" }, { text: "2", script: "super", bold: true }];
  assert.equal(documentSchema.safeParse({ ...sample(), blocks: [{ type: "paragraph", text: [{ text: "2", script: "subscript" }] }] }).success, false);
  const spec = documentSchema.parse({ ...sample(), blocks: [{ type: "paragraph", text }] });
  const typ = makeTypst(spec);
  assert.ok(typ.includes('text("H") + sub(text("2")) + text("O, x") + strong(super(text("2")))'), typ);
  const para = editableDocument(spec).body[1] as NativePara;
  assert.deepEqual(para.runs.slice(1).map((r) => r.props?.vertAlign), [undefined, "subscript", undefined, "superscript"]);
  assert.equal(para.runs[4]!.props?.bold, true);
});

test("image blocks need a path and alt text, have bounded width and count, and render in Typst and Word", () => {
  const image = { type: "image", path: "/pictures/logo.svg", alt: "Library logo" };
  assert.deepEqual(documentSchema.parse({ ...sample(), blocks: [image] }).blocks[0], { ...image, width_pct: 100, align: "center", wrap: "none" });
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
  assert.deepEqual(picture!.objects, [{ type: "bookmarkStart", name: "_Dz_0" }, { type: "bookmarkEnd", name: "_Dz_0" }, { type: "image", media: "image-1.png", w: 200, h: 100, alt: "Library logo" }]);
  assert.equal(picture!.props.align, "right"); assert.equal(picture!.props.keepNext, true);
  assert.equal(caption!.text, '\ufffc\ufffc"Quoted" #panic()');
  assert.deepEqual(caption!.objects!.map((o) => o.name), ["_Dz_0_cap", "_Dz_0_cap"]);
  assert.throws(() => editableDocument(spec), /Missing raster/);
});

test("wrapped images: wrap values, width bounds, which blocks wrap, meander in Typst, anchored or floating pictures in Word", () => {
  const image = { type: "image", path: "/pictures/map.svg", alt: "Route map", width_pct: 40, wrap: "left" };
  for (const bad of [{ ...image, wrap: "both" }, { ...image, width_pct: 19 }, { ...image, width_pct: 61 }, { ...image, width_pct: undefined }]) {
    assert.equal(documentSchema.safeParse({ ...sample(), blocks: [bad] }).success, false, JSON.stringify(bad));
  }
  assert.ok(documentSchema.safeParse({ ...sample(), blocks: [{ ...image, wrap: "none", width_pct: 100 }] }).success, "unwrapped images keep the full width range");
  const spec = documentSchema.parse({ ...sample(), blocks: [
    { type: "paragraph", text: "Intro" },
    { ...image, caption: '"Map" #panic()' },
    { type: "paragraph", text: "Beside", align: "justify" }, { type: "list", items: ["a", "b"] },
    { type: "heading", level: 2, text: "Next" },
    { ...image, path: "/b.png", alt: "B", wrap: "right", width_pct: 30 }, { type: "paragraph", text: "Wraps too", align: "center" },
    { ...image, path: "/c.png", alt: "C", wrap: "right", width_pct: 30 }, { type: "heading", level: 2, text: "End" },
  ] });
  assert.deepEqual(spec.blocks.map((_, i) => wrappedBlocks(spec.blocks, i)), [0, 2, 0, 0, 0, 1, 0, 0, 0]);
  const legacy = { type: "image", path: "/old.png", alt: "Saved before wrapping existed", width_pct: 40, align: "left" } as unknown as Block;
  assert.equal(wrappedBlocks([legacy, { type: "paragraph", text: "x" }], 0), 0);

  const typ = makeTypst(spec, ["image-1.svg", "image-2.png", "image-3.png"]);
  assert.ok(typ.startsWith('// Generated by Doculizer. Text is data, not executable markup.\n#import "@doculizer/meander:0.4.6"\n'));
  assert.ok(!makeTypst(sample()).includes("meander"), "documents without wrapped images import nothing");
  // A4 with 54 pt margins: a 487.276 pt column; 40% is 194.91 pt, leaving 280.366 pt beside it after the 12 pt gap.
  assert.ok(typ.includes(`let picture = block(width: 194.91pt, { image("image-1.svg", width: 100%, alt: "Route map"); v(4pt); text(size: 9.35pt, fill: rgb("#506975"), ${quote('"Map" #panic()')}) })`), typ);
  assert.ok(typ.includes('meander.internals.fill-box((width: 280.366pt, height: (measure(picture).height + 0.5em).to-absolute()), { set par(spacing: 1.2em); par(justify: true, text("Beside")); list(tight: false, spacing: 8pt, text("a"), text("b")) }, size: (width: 487.276pt, height: 733.89pt))'), typ);
  assert.ok(typ.includes("block(breakable: false, grid(columns: (194.91pt, 12pt, 280.366pt), picture, [], beside))\n  below"));
  assert.ok(typ.includes('{ set par(spacing: 1.2em); align(center, par(text("Wraps too"))) }'));
  assert.ok(/block\(breakable: false, grid\(columns: \([\d.]+pt, 12pt, [\d.]+pt\), beside, \[\], picture\)\)/.test(typ), "a right-wrapped image is the last column");
  assert.ok(!/locate|here\(\)|state\(/.test(typ), "no introspection: any number of wrapped images converge in one layout pass");
  assert.ok(typ.includes('#block(width: 100%, breakable: false, align(right, { image("image-3.png", width: 30%, alt: "C") }))'), "no text to wrap: the image sits on its side");
  assert.equal(typ.split('text("Beside")').length, 2, "wrapped blocks are emitted once, beside the image");
  assert.ok(typ.indexOf('text("Beside")') < typ.indexOf('#heading(level: 2, text("Next"))'));

  const raster = (w: number) => ({ data: Buffer.from(`png-${w}`), w, h: w / 2 });
  const body = editableDocument(spec, [raster(194.9), raster(146.2), raster(146.2)]).body;
  assert.deepEqual(body.map((b) => b.kind === "para" ? b.text.replace(/^\ufffc\ufffc/, "") : b.kind), ["Project brief", "Intro", "table", "Beside", "a", "b", "Next", "\ufffc", "Wraps too", "\ufffc", "End"]);
  assert.deepEqual(body.map((b) => b.kind === "para" ? b.objects?.[0]?.name : "table"), ["_Dz_title", "_Dz_0", "table", "_Dz_2", "_Dz_3_i0", "_Dz_3_i1", "_Dz_4", "_Dz_5", "_Dz_6", "_Dz_7", "_Dz_8"], "every paragraph names its place in the spec");
  const table = body[2] as NativeTable;
  assert.deepEqual(table.props.float, { hRel: "column", vRel: "paragraph", x: 0, y: 0, hAlign: "start", dist: [0, 0, 12, 6] });
  assert.deepEqual(table.grid, [194.9]);
  const [picture, caption] = table.rows[0]!.cells[0]!.blocks as NativePara[];
  assert.deepEqual(picture!.objects!.slice(2), [{ type: "image", media: "image-1.png", w: 194.9, h: 97.45, alt: "Route map" }]);
  assert.equal(caption!.text, '\ufffc\ufffc"Map" #panic()');
  assert.deepEqual((body[7] as NativePara).objects!.slice(2), [{ type: "image", media: "image-2.png", w: 146.2, h: 73.1, alt: "B", float: { wrap: "square", wrapText: "left", hRel: "column", vRel: "paragraph", x: 0, y: 0, hAlign: "end", dist: 12, distTop: 0, distBottom: 6 } }]);
  assert.equal((body[9] as NativePara).props.align, "right"); assert.equal((body[9] as NativePara).objects![2]!.float, undefined);
});
