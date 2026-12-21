import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { ascii85, asciiHex, contentText, decodeStream, entries, hexDump, literal, lzw, objectStream, pageResources, parseCMap, parseObject, runLength, scanObjects } from "../src/raw.js";

const latin = (s: string) => Buffer.from(s, "latin1");
test("objects are found by scanning, with their dictionaries' keys, streams and damage", () => {
  const content = deflateSync(latin("BT /F1 12 Tf 72 700 Td (Hello) Tj ET"));
  const pdf = Buffer.concat([latin("%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj << /Type/Pages /Kids [3 0 R] /Count 1 >> endobj\n"),
    latin(`3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /MediaBox [0 0 612 792] >>\nendobj\n4 0 obj\n<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`), content,
    latin("\nendstream\nendobj\n5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n6 0 obj << /Length 99 >>\nstream\nshort\nendstream\nendobj\n7 0 obj << /Name (a ) paren \\) here) /Nested << /Deep [1 2 << /X /Y#20Z >>] >> >>\nxref garbage")]);
  const { objects, truncated } = scanObjects(pdf);
  assert.equal(truncated, false);
  assert.deepEqual(objects.map((o) => [o.number, o.type, o.subtype]), [[1, "Catalog", null], [2, "Pages", null], [3, "Page", null], [4, null, null], [5, "Font", "Type1"], [6, null, null], [7, null, null]]);
  assert.deepEqual(objects[2]!.keys, ["Type", "Parent", "Contents", "Resources", "MediaBox"]);
  assert.deepEqual(objects[3]!.stream, { offset: objects[3]!.stream!.offset, length: content.length, filters: ["FlateDecode"] });
  assert.equal(objects[5]!.stream!.length, 5, "a wrong /Length falls back to the endstream keyword");
  assert.equal(objects[6]!.unterminated, true);
  const text = pdf.toString("latin1"), seven = parseObject(text, text.indexOf("7 0 obj") + 7, text.length);
  assert.deepEqual([...seven.dict.keys()], ["Name", "Nested"], "strings with parentheses and nested dictionaries are skipped whole");
  assert.deepEqual(entries("<< /A 12 0 R /B [1 2] /C#20D (x) >>"), [["A", "12 0 R"], ["B", "[1 2]"], ["C D", "(x)"]]);
});

test("stream filters decode, also cut-short Flate data, and image filters stop decoding", () => {
  const data = latin("BT (Recovered text) Tj ET ".repeat(50));
  const flate = deflateSync(data);
  assert.ok(decodeStream(flate, ["FlateDecode"]).bytes.equals(data));
  const cut = decodeStream(flate.subarray(0, Math.floor(flate.length * 0.6)), ["Fl"]);
  assert.ok(cut.bytes.length > 0 && data.toString("latin1").startsWith(cut.bytes.toString("latin1")), "a truncated stream decodes as far as it goes");
  assert.match(cut.notes.join(" "), /cut short/);
  assert.equal(asciiHex(latin("48 65 6c6C 6f 7>")).toString("latin1"), "Hello\x70");
  assert.equal(ascii85(latin("<~87cURD]i,\"Ebo7~>")).toString("latin1"), "Hello World");
  assert.equal(ascii85(latin("z~>")).length, 4);
  assert.equal(runLength(Buffer.from([2, 65, 66, 67, 254, 68, 128])).toString("latin1"), "ABCDDD");
  // "-----A---B" LZW-encoded, as in the PDF specification's example (early change).
  assert.equal(lzw(Buffer.from([0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01])).toString("latin1"), "-----A---B");
  assert.equal(decodeStream(latin("87cURD]i,\"Ebo80~>"), ["ASCII85Decode"]).bytes.toString("latin1"), "Hello World!");
  const jpeg = decodeStream(Buffer.from([0xff, 0xd8, 0xff]), ["DCTDecode"]);
  assert.equal(jpeg.stopped, "DCTDecode"); assert.deepEqual(jpeg.applied, []);
  // PNG predictors (Up) undone, as in cross-reference streams.
  const rows = Buffer.from([2, 1, 2, 3, 2, 1, 1, 1]), predicted = decodeStream(deflateSync(rows), ["FlateDecode"], ["<< /Predictor 12 /Columns 3 >>"]);
  assert.deepEqual([...predicted.bytes], [1, 2, 3, 2, 3, 4]);
  assert.equal(decodeStream(latin("x"), ["Crypt"]).stopped, "Crypt");
});

test("object streams, ToUnicode maps and text operators give back the text a page shows", () => {
  const stored = objectStream(latin("10 0 11 18 << /Type /Font >> (eleven)"), new Map([["First", "11"], ["N", "2"]]));
  assert.deepEqual([...stored], [[10, "<< /Type /Font >>"], [11, "(eleven)"]]);
  const cmap = parseCMap("begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0048> <0002> <0069> endbfchar 1 beginbfrange <0003> <0005> <0041> endbfrange beginbfrange <0006> <0007> [<00660069> <00E9>] endbfrange");
  assert.deepEqual(cmap.widths, [2]);
  assert.deepEqual([cmap.map.get("0001"), cmap.map.get("0004"), cmap.map.get("0006"), cmap.map.get("0007")], ["H", "B", "fi", "é"]);
  const stream = latin("q 1 0 0 -1 20 170 cm BT /F1 14 Tf 1 0 0 -1 0 0 Tm [(\\000\\001)20(\\000\\002\\000\\003)-300(\\000\\006)] TJ ET Q BT /F2 10 Tf 72 700 Td (Caf\\351 \\(1\\)) Tj 0 -12 Td <414243> Tj T* (next) ' ET /Im1 Do BI /W 1 ID xx EI");
  const { runs, xobjects } = contentText(stream, { F1: cmap });
  assert.deepEqual(runs.map((r) => [r.font, r.size, r.x, r.y, r.text]), [["F1", 14, 20, 170, "HiA fi"], ["F2", 10, 72, 700, "Café (1)"], ["F2", 10, 72, 688, "ABC"], ["F2", 10, 72, 688, "next"]]);
  assert.deepEqual(xobjects, ["Im1"]);
  const unmapped = contentText(latin("BT /F3 9 Tf <00410042> Tj ET")).runs[0]!;
  assert.equal(unmapped.hex, "00410042", "two-byte codes without a ToUnicode map come with their hex");
  assert.equal(literal("(a\\101\\nb\\\r\nc)").toString("latin1"), "aA\nbc");
});

test("a page's contents, fonts and XObjects are found through its resources, inherited ones too", () => {
  const objects: Record<number, string> = { 2: "<< /Type /Pages /Resources 9 0 R >>", 9: "<< /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >>", 5: "<< /Type /Font /BaseFont /ABCDEF+Noto#20Sans /ToUnicode 7 0 R >>" };
  const lookup = (n: number) => objects[n] ? { raw: objects[n]!, dict: new Map(entries(objects[n]!)), data: null } : null;
  const page = pageResources(new Map(entries("<< /Type /Page /Parent 2 0 R /Contents [3 0 R 4 0 R] /MediaBox [0 0 595 842] >>")), lookup);
  assert.deepEqual(page, { contents: [3, 4], fonts: { F1: { object: 5, base_font: "ABCDEF+Noto Sans", to_unicode: 7 } }, xobjects: { Im1: 6 }, media_box: "[0 0 595 842]", missing: [] });
  assert.deepEqual(pageResources(new Map(entries("<< /Contents 3 0 R >>")), () => null).missing, ["resources"]);
});

test("hex dumps show offsets, bytes and printable Latin-1", () => {
  assert.equal(hexDump(latin("%PDF-1.7\n%\xe2\xe3 obj"), 16), "00000010  25 50 44 46 2d 31 2e 37 0a 25 e2 e3 20 6f 62 6a  |%PDF-1.7.%.. obj|");
});
