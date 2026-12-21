import { test } from "node:test";
import assert from "node:assert/strict";
import { documentFonts, documentSchema, dimensions, headingFonts, invertedColors, resolvePalette, wrappedBlocks, wrapSide, type Block } from "../src/model.js";
import { imageLayout, makeTypst, quote } from "../src/typst.js";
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
  assert.deepEqual(documentSchema.parse({ ...sample(), blocks: [image] }).blocks[0], { ...image, width_pct: 100, align: "center", wrap: "auto" });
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

test("wrapped images: wrap values, width bounds, auto wrap, heading-led runs, meander in Typst, anchored or floating pictures in Word", () => {
  const image = { type: "image", path: "/pictures/map.svg", alt: "Route map", width_pct: 40, wrap: "left" };
  for (const bad of [{ ...image, wrap: "both" }, { ...image, width_pct: 11 }, { ...image, width_pct: 61 }, { ...image, width_pct: undefined }]) {
    assert.equal(documentSchema.safeParse({ ...sample(), blocks: [bad] }).success, false, JSON.stringify(bad));
  }
  for (const ok of [{ ...image, wrap: "none", width_pct: 100 }, { ...image, wrap: "auto", width_pct: 10 }, { ...image, wrap: "auto", width_pct: 100 }, { ...image, width_pct: 12 }]) {
    assert.ok(documentSchema.safeParse({ ...sample(), blocks: [ok] }).success, `auto and none keep the full width range; wrapped images may be 12% (${JSON.stringify(ok)})`);
  }
  const spec = documentSchema.parse({ ...sample(), blocks: [
    { type: "paragraph", text: "Intro" },
    { ...image, caption: '"Map" #panic()' },
    { type: "paragraph", text: "Beside", align: "justify" }, { type: "list", items: ["a", "b"] },
    { type: "heading", level: 2, text: "Next" },
    { ...image, path: "/b.png", alt: "B", wrap: "right", width_pct: 30 }, { type: "paragraph", text: "Wraps too", align: "center" },
    { ...image, path: "/c.png", alt: "C", wrap: "right", width_pct: 30 }, { type: "heading", level: 2, text: "End" },
    { type: "image", path: "/d.svg", alt: "Step icon", width_pct: 15 }, { type: "heading", level: 3, text: "Step one" }, { type: "paragraph", text: "Step text" },
    { type: "image", path: "/e.png", alt: "Wide" }, { type: "paragraph", text: "After a wide image" },
  ] });
  // A run: one heading directly after the image (optional), then paragraphs and lists; a heading alone doesn't wrap.
  assert.deepEqual(spec.blocks.map((_, i) => wrappedBlocks(spec.blocks, i)), [0, 2, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 0]);
  assert.deepEqual(spec.blocks.map((_, i) => wrapSide(spec.blocks, i)).filter(Boolean), ["left", "right", "right"], "auto wraps on the right");
  const auto = (extra: object, after: Block[] = [{ type: "paragraph", text: "x" }]) => documentSchema.parse({ ...sample(), blocks: [{ type: "image", path: "/a.png", alt: "A", ...extra }, ...after] }).blocks;
  assert.equal(wrappedBlocks(auto({ width_pct: 60 }), 0), 1);
  for (const [extra, after] of [[{ width_pct: 61 }], [{ width_pct: 11 }], [{ width_pct: 30, wrap: "none" }], [{ width_pct: 30 }, [{ type: "heading", level: 2, text: "h" }, { type: "table", headers: ["a"], rows: [["b"]] }]], [{ width_pct: 30 }, [{ type: "callout", text: "c" }]]] as [object, Block[]?][]) {
    assert.equal(wrappedBlocks(auto(extra, after), 0), 0, JSON.stringify([extra, after]));
  }
  const legacy = { type: "image", path: "/old.png", alt: "Saved before wrapping existed", width_pct: 40, align: "left" } as unknown as Block;
  assert.equal(wrappedBlocks([legacy, { type: "paragraph", text: "x" }], 0), 0, "designs saved before wrapping existed keep their images unwrapped");

  const typ = makeTypst(spec, ["image-1.svg", "image-2.png", "image-3.png", "image-4.svg", "image-5.png"]);
  assert.ok(typ.startsWith('// Generated by Doculizer. Text is data, not executable markup.\n#import "@doculizer/meander:0.4.6"\n#let doculizer-wrap(id, pct, art, caption, head, flow, left: false) = context {\n  let column = 487.276pt\n'), typ);
  assert.ok(!makeTypst(sample()).includes("meander"), "documents without wrapped images import nothing");
  // A4 with 54 pt margins: a 487.276 pt column and 733.89 pt of page height for meander.
  assert.ok(typ.includes("size: (width: column, height: 733.89pt))"));
  assert.ok(typ.includes(`#doculizer-wrap(1, 40, image("image-1.svg", width: 100%, alt: "Route map"), text(size: 9.35pt, fill: rgb("#506975"), ${quote('"Map" #panic()')}), none, { par(justify: true, text("Beside")); list(tight: false, spacing: 8pt, text("a"), text("b")) }, left: true)`), typ);
  assert.ok(typ.includes('#doculizer-wrap(5, 30, image("image-2.png", width: 100%, alt: "B"), none, none, { align(center, par(text("Wraps too"))) })'), "a right-wrapped image");
  assert.ok(typ.includes('#doculizer-wrap(9, 15, image("image-4.svg", width: 100%, alt: "Step icon"), none, heading(level: 3, text("Step one")), { par(text("Step text")) })'), "the leading heading goes beside the image, never split");
  assert.equal(typ.split('text("Step one")').length, 2, "the heading is emitted once, beside its image");
  assert.ok(!/locate|here\(\)|state\(/.test(typ), "no introspection: any number of wrapped images converge in one layout pass");
  assert.ok(typ.includes('#context block(width: 100%, breakable: false, { [#metadata((block: 7, width: 146.183, height: measure(image("image-3.png", width: 146.183pt)).height.pt())) <doculizer-image>]; align(right, { image("image-3.png", width: 30%, alt: "C") }) })'), "no text to wrap: the image sits on its side, measured");
  assert.ok(typ.includes('align(center, { image("image-5.png", width: 100%, alt: "Wide") })'), "auto at full width: centered on its own line");
  assert.equal(typ.split('text("Beside")').length, 2, "wrapped blocks are emitted once, beside the image");
  assert.ok(typ.indexOf('text("Beside")') < typ.indexOf('#heading(level: 2, text("Next"))'));
  assert.ok(typ.includes("images: query(<doculizer-image>).map(m => m.value + (page: m.location().page()))"), "every image's measured layout comes back with its page");

  const raster = (w: number) => ({ data: Buffer.from(`png-${w}`), w, h: w / 2 });
  const body = editableDocument(spec, [raster(194.9), raster(146.2), raster(146.2), raster(73.1), raster(487.3)]).body;
  assert.deepEqual(body.map((b) => b.kind === "para" ? b.text.replace(/^\ufffc+/, "") : b.kind), ["Project brief", "Intro", "table", "Beside", "a", "b", "Next", "", "Wraps too", "", "End", "Step one", "Step text", "", "After a wide image"]);
  assert.deepEqual(body.map((b) => b.kind === "para" ? b.objects?.filter((o) => o.type === "bookmarkStart").map((o) => o.name).join(" ") : "table"), ["_Dz_title", "_Dz_0", "table", "_Dz_2", "_Dz_3_i0", "_Dz_3_i1", "_Dz_4", "_Dz_5", "_Dz_6", "_Dz_7", "_Dz_8", "_Dz_10 _Dz_9", "_Dz_11", "_Dz_12", "_Dz_13"], "every paragraph names its place in the spec; a leading heading holds its image's place too");
  const table = body[2] as NativeTable;
  assert.deepEqual(table.props.float, { hRel: "column", vRel: "paragraph", x: 0, y: 0, hAlign: "start", dist: [0, 0, 12, 6] });
  assert.deepEqual(table.grid, [194.9]);
  const [picture, caption] = table.rows[0]!.cells[0]!.blocks as NativePara[];
  assert.deepEqual(picture!.objects!.slice(2), [{ type: "image", media: "image-1.png", w: 194.9, h: 97.45, alt: "Route map" }]);
  assert.equal(caption!.text, '\ufffc\ufffc"Map" #panic()');
  const square = (media: string, w: number, alt: string) => ({ type: "image", media, w, h: w / 2, alt, float: { wrap: "square", wrapText: "left", hRel: "column", vRel: "paragraph", x: 0, y: 0, hAlign: "end", dist: 12, distTop: 0, distBottom: 6 } });
  assert.deepEqual((body[7] as NativePara).objects!.slice(2), [square("image-2.png", 146.2, "B")]);
  assert.equal((body[9] as NativePara).props.align, "right"); assert.equal((body[9] as NativePara).objects![2]!.float, undefined);
  // Heading-led run: the square-wrapped picture is anchored in the heading paragraph itself.
  const step = body[11] as NativePara;
  assert.equal(step.props.style, "Heading3");
  assert.equal(step.text, "\ufffc".repeat(5) + "Step one");
  assert.deepEqual(step.runs.slice(0, 3).map((r) => r.len), [6, 6, 3]);
  assert.deepEqual(step.objects![4], square("image-4.png", 73.1, "Step icon"));
  assert.equal((body[13] as NativePara).objects![2]!.float, undefined, "a full-width auto image is inline");
});

test("heading fonts: each level falls back to the one above, single-weight families stay regular, Typst and Word agree", () => {
  const d = sample();
  assert.deepEqual(headingFonts(d), { title: "Noto Sans", 1: "Noto Sans", 2: "Noto Sans", 3: "Noto Sans" });
  const spec = documentSchema.parse({ ...d, typography: { font: "Lora", heading_fonts: { title: "Abril Fatface", h1: "Montserrat", h3: "Lora" } }, blocks: [{ type: "heading", level: 2, text: "Two" }] });
  assert.deepEqual(headingFonts(spec), { title: "Abril Fatface", 1: "Montserrat", 2: "Montserrat", 3: "Lora" });
  assert.deepEqual(documentFonts(spec).sort(), ["Abril Fatface", "Lora", "Montserrat"]);
  assert.equal(documentSchema.safeParse({ ...d, typography: { ...d.typography, heading_fonts: { h4: "Lora" } } }).success, false);
  assert.equal(documentSchema.safeParse({ ...d, typography: { ...d.typography, heading_fonts: { h1: 'x"); read("y' } } }).success, false);
  const typ = makeTypst(spec);
  assert.ok(typ.includes('#show heading.where(level: 1): set text(font: "Montserrat", size: 18.15pt, weight: "bold", fill: rgb("#163B50"))'), typ);
  assert.ok(typ.includes('#show heading.where(level: 3): set text(font: "Lora", size: 12.1pt, weight: "bold", fill: rgb("#087E8B"))'), typ);
  assert.ok(typ.includes('text(font: "Abril Fatface", size: 27.5pt, weight: "regular", fill: rgb("#163B50"), "Project brief")'), "Abril Fatface has no bold face");
  const styles = (editableDocument(spec).styles!.styles as { id: string; chr: Record<string, unknown> }[]);
  const chr = (id: string) => styles.find((s) => s.id === id)!.chr;
  assert.deepEqual([chr("Title").font, chr("Title").bold, chr("Heading1").font, chr("Heading2").font, chr("Heading2").bold, chr("Heading3").font], ["Abril Fatface", false, "Montserrat", "Montserrat", true, undefined], "a heading in the body font inherits it");
  assert.deepEqual([editableDocument(spec).settings.majorFont, editableDocument(spec).settings.minorFont], ["Montserrat", "Lora"]);
});
test("inverted callouts swap the page's lightness; span colors give way to the block's text color", () => {
  const p = resolvePalette(sample());
  assert.deepEqual(invertedColors(p), { fill: "#163B50", ink: "#FFFFFF" });
  assert.deepEqual(invertedColors({ ...p, primary: "#EEEEEE" }), { fill: "#172B36", ink: "#FFFFFF" }, "a primary too close to the background gives way to the text color");
  assert.deepEqual(invertedColors({ ...p, primary: "#9AD0FF", text: "#F0F0F0", background: "#000000" }), { fill: "#9AD0FF", ink: "#000000" }, "light on a dark page");
  const text = [{ text: "Stop ", bold: true, color: "accent" }, { text: "here", link: "https://example.com" }];
  const spec = documentSchema.parse({ ...sample(), blocks: [{ type: "callout", inverted: true, title: "Before you start", text }, { type: "callout", text }] });
  const typ = makeTypst(spec);
  assert.ok(typ.includes('#block(width: 100%, inset: 12pt, fill: rgb("#163B50"), { set text(fill: rgb("#FFFFFF")); show link: set text(fill: rgb("#FFFFFF")); show link: underline; text(weight: "bold", size: 12.65pt, "Before you start"); parbreak(); strong(text("Stop ")) + link("https://example.com", text("here")) })'), typ);
  assert.ok(typ.includes('text(fill: rgb("#087E8B"), strong(text("Stop ")))'), "a standard callout keeps span colors");
  const [, inverted, , standard] = editableDocument(spec).body as NativeTable[];
  const cell = inverted!.rows[0]!.cells[0]!, [title, body] = cell.blocks as NativePara[];
  assert.deepEqual(cell.props, { span: 1, shading: "#163B50" });
  assert.deepEqual([title!.runs[1]!.props, body!.runs[1]!.props, body!.runs[2]!.props], [{ bold: true, size: 11 * 1.15, color: "#FFFFFF" }, { color: "#FFFFFF", bold: true }, { color: "#FFFFFF", link: "https://example.com", underline: "single" }]);
  assert.equal(standard!.rows[0]!.cells[0]!.props.shading, "#EAF4F5");
});
test("corners: square by default; rounded gives callouts, tables and images one radius in Typst", () => {
  assert.equal(sample().corners, "square");
  assert.equal(documentSchema.safeParse({ ...sample(), corners: "pill" }).success, false);
  const blocks = [{ type: "callout", text: "c" }, { type: "callout", inverted: true, text: "i" }, { type: "table", headers: ["a"], rows: [["b"]] }, { type: "divider" }, { type: "image", path: "/a.png", alt: "A", width_pct: 40, wrap: "none" }, { type: "image", path: "/b.png", alt: "B", width_pct: 30 }, { type: "paragraph", text: "beside" }];
  const square = makeTypst(documentSchema.parse({ ...sample(), blocks }), ["a.png", "b.png"]);
  assert.ok(!square.includes("radius"), "square designs have no radius");
  const rounded = makeTypst(documentSchema.parse({ ...sample(), corners: "rounded", blocks }), ["a.png", "b.png"]);
  assert.ok(rounded.includes('#block(width: 100%, inset: 10pt, radius: 8pt, fill: rgb("#EAF4F5"), stroke: (left: 3pt + rgb("#087E8B"))'), rounded);
  assert.ok(rounded.includes('#block(width: 100%, inset: 12pt, radius: 8pt, fill: rgb("#163B50")'));
  assert.ok(rounded.includes('#block(width: 100%, radius: 8pt, clip: true, stroke: 0.5pt + rgb("#BCD4D9"), table(columns: (1fr,), inset: 7pt, stroke: (x, y) => (left: if x > 0 { 0.5pt + rgb("#BCD4D9") }, top: if y > 0 { 0.5pt + rgb("#BCD4D9") })'), "the block draws the outer border and clips the header to its corners");
  assert.ok(rounded.includes('#line(length: 100%, stroke: (paint: rgb("#BCD4D9"), thickness: 0.6pt, cap: "round"))'));
  assert.ok(rounded.includes('align(center, { block(width: 40%, radius: 8pt, clip: true, image("a.png", width: 100%, alt: "A")) })'), rounded);
  assert.ok(rounded.includes('#doculizer-wrap(5, 30, block(width: 100%, radius: 8pt, clip: true, image("b.png", width: 100%, alt: "B")), none, none,'), "wrapped images too");
});

test("image_layout: sizes and sides, blank bands with suggested widths, narrow unwrapped images and wide strips", () => {
  const icon = (extra: object = {}) => ({ type: "image", path: "/i.svg", alt: "Icon", width_pct: 28, ...extra });
  const strip = { type: "image", path: "/s.svg", alt: "Strip", width_pct: 100 };
  const para = { type: "paragraph", text: "Text" }, head = (text: string) => ({ type: "heading", level: 2, text });
  const spec = documentSchema.parse({ ...sample(), blocks: [
    head("One"), icon(), para, // 0-2: heading, then image and paragraph: the image can rise above the heading
    icon(), head("Two"), para, // 3-5: heading-led run
    head("Three"), strip, para, head("Four"), strip, para, // 6-11: two wide strips between headings and their text
    icon({ wrap: "none" }), icon({ width_pct: 11, align: "left" }), // 12-13: narrow, not wrapped
    icon({ wrap: "left", width_pct: 20 }), para, // 14-15
  ] });
  const measured = [
    { block: 1, page: 1, width: 136.4, height: 136.4, picture: 136.4, text: 80.04, below: false, suggest: { width: 17, short: false } },
    { block: 3, page: 1, width: 136.4, height: 136.4, picture: 136.4, text: 40, below: false, suggest: { width: 12, short: true } },
    { block: 7, page: 1, width: 487.3, height: 74 }, { block: 10, page: 2, width: 487.3, height: 74 },
    { block: 12, page: 2, width: 136.4, height: 136.4 }, { block: 13, page: 2, width: 53.6, height: 53.6 },
    { block: 14, page: 2, width: 97.5, height: 97.5, picture: 97.5, text: 85, below: true, suggest: null },
    { block: 2, page: 1, width: 1, height: 1 }, { nonsense: true }, null,
  ];
  const { images, warnings } = imageLayout(spec, measured);
  assert.deepEqual(images.map((i) => [i.block, i.page, i.wrapped, i.side]), [[1, 1, true, "right"], [3, 1, true, "right"], [7, 1, false, "center"], [10, 2, false, "center"], [12, 2, false, "center"], [13, 2, false, "left"], [14, 2, true, "left"]], "entries only for image blocks");
  assert.deepEqual(images[0], { block: 1, page: 1, width_pct: 28, width_pt: 136.4, height_pt: 136.4, wrapped: true, side: "right", text_blocks: [2, 2], text_beside_pt: 80, blank_band_pt: 56.4, text_continues_below: false, suggested_width_pct: 17 });
  assert.deepEqual(images[1]!.text_blocks, [4, 5]);
  assert.equal(images[6]!.blank_band_pt, 12.5); assert.equal(images[6]!.suggested_width_pct, undefined);
  assert.deepEqual(warnings, [
    "Blank band of 56 pt beside the image at block 1: use width_pct 17 so it is about as tall as its text, add text beside it or move the image above the heading at block 0 so that heading sits beside it too.",
    "Blank band of 96 pt beside the image at block 3: its text is shorter than the image even at width_pct 12. Use width_pct 12 and add text beside it.",
    "The image at block 12 is narrow (28%) but not wrapped: it leaves blank space on both sides. Wrap text around it (set wrap to auto) unless it stands alone on purpose, such as a logo or signature.",
    "The image at block 13 is narrow (11%) but not wrapped: it leaves blank space beside it. Wrap text around it (make it at least 12% wide) unless it stands alone on purpose, such as a logo or signature.",
    "2 wide strips (3:1 or wider, across the column) sit between headings and their text (blocks 7, 10), leaving white space and no wrap: draw a square-ish spot illustration of each subject instead (1:1 to 4:3, no empty margins) and place it before its heading so the heading and text wrap beside it.",
  ]);
  // A band up to one line of body text (11 pt x 1.25) is fine; text that continues below gets its own advice.
  const below = imageLayout(spec, [{ block: 14, page: 2, width: 97.5, height: 97.5, picture: 97.5, text: 70, below: true, suggest: null }]).warnings;
  assert.deepEqual(below, ["Blank band of 28 pt beside the image at block 14, where its text breaks to continue below the image: change width_pct by a few points so whole lines fill the space beside it."]);
  assert.deepEqual(imageLayout(spec, "not a list"), { images: [], warnings: [] });
});
