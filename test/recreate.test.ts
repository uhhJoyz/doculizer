import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { DocumentService } from "../src/service.js";
import { BLOCKED_PROXY, offlineEnv } from "../src/process.js";
import { crop, FORM_MATCH, matchPages, matchPasses, MATCH, rotate } from "../src/raster.js";
import { compareDesign, compareSchema, packageImports, typstDesignSchema } from "../src/recreate.js";
import { makePdf, text } from "./pdf-fixture.js";
import { testConfig } from "./helpers.js";

// A synthetic page: words made of short strokes at seeded random places, so
// every call draws the same strokes, shifted, recolored or with a word left out.
function page({ dx = 0, dy = 0, color = [0, 0, 0], skip = -1, fill = [255, 255, 255], width = 300, height = 200 }: { dx?: number; dy?: number; color?: number[]; skip?: number; fill?: number[]; width?: number; height?: number } = {}) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([...fill, 255], i);
  const rect = (x: number, y: number, w: number, h: number) => {
    for (let v = y; v < y + h; v++) for (let u = x; u < x + w; u++) if (u >= 0 && v >= 0 && u < width && v < height) png.data.set([...color, 255], (v * width + u) * 4);
  };
  let seed = 7;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  for (let word = 0; word < 24; word++) {
    const x = 20 + word % 4 * 65, y = 20 + Math.floor(word / 4) * 28;
    for (let k = 0; k < 6; k++) {
      const vertical = random() < 0.5, u = x + Math.floor(random() * 40), v = y + Math.floor(random() * 12);
      if (word !== skip) rect(u + dx, v + dy, vertical ? 2 : 9, vertical ? 12 : 2);
    }
  }
  return png;
}

test("the recreation check passes identical and slightly shifted pages and fails moved, missing, recolored or unfilled content", () => {
  const source = page(), check = (design: PNG, radius = 3, regions = [] as Parameters<typeof matchPages>[3]) => matchPages(source, design, radius, regions);
  const same = check(page());
  assert.deepEqual([same.missing, same.extra, same.largest, matchPasses(same)], [0, 0, 0, true]);
  assert.ok(matchPasses(check(page({ dx: 2, dy: 2 }))), "a 2 px shift is within a 3 px tolerance");
  assert.ok(matchPasses(check(page({ dx: -2 }))));
  assert.equal(matchPasses(check(page({ dx: 2, dy: 2 }), 1)), false, "but not within 1 px");
  const moved = check(page({ dx: 6 }));
  assert.equal(matchPasses(moved), false, "a 6 px shift fails");
  assert.ok(moved.missing > 0.1 && moved.extra > 0.1);
  const missing = check(page({ skip: 9 }));
  assert.equal(matchPasses(missing), false, "a missing word fails");
  assert.equal(missing.extra, 0);
  assert.ok(missing.missing < MATCH.maxUnmatched * 10 && missing.largest > MATCH.maxPatch, "caught by its patch even where the page-wide fraction is small");
  const [patch] = missing.patches;
  assert.ok(patch!.x >= 85 && patch!.x + patch!.width <= 85 + 52 && patch!.y >= 76 && patch!.y + patch!.height <= 76 + 26, `the patch is the word's place: ${JSON.stringify(patch)}`);
  const recolored = check(page({ color: [0, 60, 220] }));
  assert.equal(matchPasses(recolored), false, "a color change fails");
  assert.ok(recolored.missing > 0.9 && recolored.extra > 0.9);
  assert.ok(matchPasses(check(page({ color: [40, 40, 40] }))), "near-black is still black");
  const unfilled = matchPages(page({ fill: [250, 240, 200] }), page(), 3);
  assert.ok(unfilled.extra > 0.9, "a missing page fill is extra ink everywhere");
  // Diff image: red where only the source has ink, matched ink grey.
  const at = (png: PNG, x: number, y: number) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3)];
  const red = missing.diff, cell = missing.patches[0]!;
  let reds = 0;
  for (let y = cell.y; y < cell.y + cell.height; y++) for (let x = cell.x; x < cell.x + cell.width; x++) if (at(red, x, y).join() === "230,0,0") reds++;
  assert.equal(reds, cell.pixels);
  const firstInk = (() => { const s = page(); for (let i = 0; ; i += 4) if (s.data[i] === 0) return i / 4; })();
  const grey = at(same.diff, firstInk % 300, Math.floor(firstInk / 300));
  assert.ok(grey[0] === grey[1] && grey[0]! > 100 && grey[0]! < 255, `matched ink is grey: ${grey}`);
});

test("the strict form check: a smaller radius and tighter limits fail what the default check lets through", () => {
  const source = page(), check = (design: PNG, radius: number) => matchPages(source, design, radius);
  assert.ok(matchPasses(check(page({ dx: 2 }), FORM_MATCH.tolerance), 1, FORM_MATCH), "a 2 px shift is within the form tolerance");
  const three = check(page({ dx: 3 }), FORM_MATCH.tolerance);
  assert.ok(matchPasses(check(page({ dx: 3 }), 3)) && !matchPasses(three, 1, FORM_MATCH), "a 3 px shift passes the default check, not the form check");
  // A dense page missing one small mark: under the default limits, over the form's patch limit.
  const ink = (dot: boolean) => { const png = page(); for (let y = 150; y < 195; y++) for (let x = 20; x < 280; x++) png.data.set([0, 0, 0, 255], (y * 300 + x) * 4); if (dot) for (let y = 135; y < 140; y++) for (let x = 200; x < 205; x++) png.data.set([0, 0, 0, 255], (y * 300 + x) * 4); return png; };
  const dot = matchPages(ink(true), ink(false), FORM_MATCH.tolerance);
  assert.equal(dot.largest, 25);
  assert.ok(matchPasses(dot) && !matchPasses(dot, 1, FORM_MATCH), JSON.stringify({ ...dot, diff: undefined, patches: undefined }));
  assert.ok(FORM_MATCH.tolerance < 3 && FORM_MATCH.maxUnmatched < MATCH.maxUnmatched && FORM_MATCH.maxPatch < MATCH.maxPatch);
});

test("regions let a recreation add a watermark or change an area while the rest is still checked", () => {
  const source = page(), marked = page();
  for (let y = 90; y < 110; y++) for (let x = 100; x < 200; x++) if ((x + y) % 3 === 0) marked.data.set([255, 180, 180, 255], (y * 300 + x) * 4);
  assert.equal(matchPasses(matchPages(source, marked, 3)), false, "an unannounced watermark is extra ink");
  const added = matchPages(source, marked, 3, [{ x: 95, y: 85, width: 110, height: 30, allow: "added" }]);
  assert.ok(matchPasses(added), JSON.stringify({ ...added, diff: undefined }));
  // "added" still needs the source's ink: a word missing under the watermark fails.
  const both = page({ skip: 9 });
  for (let y = 70; y < 110; y++) for (let x = 80; x < 200; x++) if ((x + y) % 3 === 0) both.data.set([255, 180, 180, 255], (y * 300 + x) * 4);
  assert.equal(matchPasses(matchPages(source, both, 3, [{ x: 75, y: 65, width: 130, height: 50, allow: "added" }])), false);
  assert.ok(matchPasses(matchPages(source, both, 3, [{ x: 75, y: 65, width: 130, height: 50, allow: "changed" }])), "changed ignores both directions");
});

test("raster helpers crop and turn page images clockwise", () => {
  const png = new PNG({ width: 3, height: 2 });
  for (let i = 0; i < 6; i++) png.data.set([i, 0, 0, 255], i * 4); // pixel value = its index
  const values = (p: PNG) => Array.from({ length: p.width * p.height }, (_, i) => p.data[i * 4]);
  assert.deepEqual([rotate(png, 90).width, rotate(png, 90).height], [2, 3]);
  assert.deepEqual(values(rotate(png, 90)), [3, 0, 4, 1, 5, 2], "the bottom-left pixel ends up top left");
  assert.deepEqual(values(rotate(png, 180)), [5, 4, 3, 2, 1, 0]);
  assert.deepEqual(values(rotate(png, 270)), [2, 5, 1, 4, 0, 3]);
  assert.equal(rotate(png, 0), png);
  assert.deepEqual(values(crop(png, { x: 1, y: 0, width: 2, height: 2 })), [1, 2, 4, 5]);
});

test("Typst design input: package imports, asset names and compare_to are checked before anything runs", async () => {
  assert.deepEqual(packageImports('#import "@preview/cetz:0.3.4": canvas\n#import "@doculizer/meander:0.4.6"\n#include "@local/x:1.0.0"'), ["@preview/cetz:0.3.4", "@local/x:1.0.0"]);
  assert.deepEqual(packageImports("Email me at ada@example.org"), []);
  const valid = { title: "Recreation", typst: "Hello", assets: [{ name: "p1-logo.png", path: "/x/logo.png" }] };
  assert.equal(typstDesignSchema.parse(valid).assets.length, 1);
  assert.deepEqual(typstDesignSchema.parse({ title: "T", typst: "x" }).assets, []);
  for (const invalid of [
    { ...valid, assets: [{ name: "../escape.png", path: "/x" }] }, { ...valid, assets: [{ name: "sub/dir.png", path: "/x" }] },
    { ...valid, assets: [{ name: "source.pdf", path: "/x" }] }, { ...valid, assets: [{ name: "font.ttf", path: "/x" }] },
    { ...valid, assets: [{ name: "a.png", path: "/x" }, { name: "A.PNG", path: "/y" }] },
    { ...valid, typst: "x".repeat(400 * 1024 + 1) }, { ...valid, typst: "\u0000" }, { ...valid, extra: 1 },
    { ...valid, compare_to: { sources: [] } }, { ...valid, compare_to: { sources: [{ source_key: "nope" }] } },
    { ...valid, compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }], pages: [{ page: 1, rotate: 45 }] } },
    { ...valid, compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }], pages: [{ page: 1 }, { page: 1, skip: true }] } },
    { ...valid, compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }], tolerance_px: 7 } },
    // A form recreation pairs one form's pages in order, with no page options.
    { ...valid, compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }, { source_key: `${"c".repeat(32)}.${"d".repeat(64)}` }], form: true } },
    { ...valid, compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}`, pages: [2] }], form: true } },
    { ...valid, compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }], pages: [{ page: 1, regions: [{ x: 0, y: 0, width: 10, height: 10, allow: "changed" }] }], form: true } },
  ]) assert.equal(typstDesignSchema.safeParse(invalid).success, false, JSON.stringify(invalid).slice(0, 120));
  assert.equal(compareSchema.parse({ sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }] }).tolerance_px, 3);
  assert.equal(typstDesignSchema.safeParse({ ...valid, compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }], form: true } }).success, true);

  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    const typst = (extra: Record<string, unknown>) => service.designTypst({ title: "Checked", typst: "Hello", ...extra });
    await assert.rejects(typst({ typst: '#import "@preview/cetz:0.3.4"' }), /@preview\/cetz:0\.3\.4: Typst designs can import only the packages bundled with Doculizer/);
    await writeFile(join(cfg.dataDir, "original.pdf"), makePdf({ pages: [{ width: 100, height: 100, content: "" }] }));
    await writeFile(join(cfg.dataDir, "photo.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]));
    await assert.rejects(typst({ assets: [{ name: "page.png", path: join(cfg.dataDir, "original.pdf") }] }), /is a PDF\. A recreation rebuilds pages in Typst and never embeds the original/);
    await assert.rejects(typst({ assets: [{ name: "photo.png", path: join(cfg.dataDir, "photo.jpg") }] }), /holds a JPEG image; give it a \.jpg name/);
    await assert.rejects(typst({ assets: [{ name: "a.png", path: "relative.png" }] }), /must be absolute/);
    // Doculizer's own job folders are off limits, even through a link; the image folder is not.
    const job = join(cfg.dataDir, "0".repeat(32));
    await mkdir(job); await mkdir(cfg.imageDir);
    await writeFile(join(job, "page-1.png"), PNG.sync.write(page()));
    await writeFile(join(cfg.imageDir, "logo.png"), PNG.sync.write(page()));
    await symlink(join(job, "page-1.png"), join(cfg.imageDir, "linked.png"));
    await assert.rejects(typst({ assets: [{ name: "page.png", path: join(job, "page-1.png") }] }), /internal storage/);
    await assert.rejects(typst({ assets: [{ name: "page.png", path: join(cfg.imageDir, "linked.png") }] }), /internal storage/);
    await assert.rejects(typst({ assets: [{ name: "logo.png", path: join(cfg.imageDir, "logo.png") }], compare_to: { sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }] } }), /Unknown or expired source file/);
    // A form recreation places only images read_source exported from that form.
    const form = await service.store.createSource({ path: "/form.pdf", name: "form.pdf", kind: "pdf", bytes: 1, file: "source.pdf", pdf: "source.pdf", metadata: {} as never, encrypted: false, has_form_fields: false });
    await writeFile(join(service.store.dir(form.record.id), "source.pdf"), makePdf({ pages: [{ width: 100, height: 100, content: "" }] }));
    await service.store.save({ ...form.record, pages: 1 });
    await assert.rejects(typst({ assets: [{ name: "logo.png", path: join(cfg.imageDir, "logo.png") }], compare_to: { sources: [{ source_key: form.sourceKey }], form: true } }), /Asset logo\.png is not an image read_source exported from this form[\s\S]*copied from it exactly/);
    assert.deepEqual((await readdir(cfg.dataDir)).filter((d) => d !== form.record.id).sort(), ["0".repeat(32), "images", "original.pdf", "photo.jpg"], "no design job was created");
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});

test("Typst subprocesses get a closed proxy and none of the user's Typst or proxy settings", () => {
  const env = offlineEnv({ PATH: "/bin", TYPST_PACKAGE_CACHE_PATH: "/cache", TYPST_PACKAGE_PATH: "/pkgs", Typst_Root: "/", NO_PROXY: "*", no_proxy: "*", HTTPS_PROXY: "http://corp:8080", All_Proxy: "socks5://x" });
  assert.deepEqual(env, { PATH: "/bin", HTTPS_PROXY: BLOCKED_PROXY, https_proxy: BLOCKED_PROXY, HTTP_PROXY: BLOCKED_PROXY, http_proxy: BLOCKED_PROXY, ALL_PROXY: BLOCKED_PROXY, all_proxy: BLOCKED_PROXY });
  assert.match(BLOCKED_PROXY, /^http:\/\/127\.0\.0\.1:\d+$/);
});

test("compare_to pairs design pages with source pages across files, with skip, rotate, crop, regions and the text check", async () => {
  const cfg = await testConfig(), service = new DocumentService(cfg);
  await service.init();
  try {
    // Two sources at 144 DPI: A has two 150 x 100 pt pages, B one 100 x 150 pt page.
    const line = `${text(5, 80, "Real text kept", "F1", 8)}\n${text(5, 60, "as text, not images", "F1", 8)}`;
    const a = await service.store.createSource({ path: "/a.pdf", name: "a.pdf", kind: "pdf", bytes: 1, file: "source.pdf", pdf: "source.pdf", metadata: {} as never, encrypted: false, has_form_fields: false });
    const b = await service.store.createSource({ path: "/b.pdf", name: "b.pdf", kind: "pdf", bytes: 1, file: "source.pdf", pdf: "source.pdf", metadata: {} as never, encrypted: false, has_form_fields: false });
    const [dirA, dirB] = [service.store.dir(a.record.id), service.store.dir(b.record.id)];
    await writeFile(join(dirA, "source.pdf"), makePdf({ pages: [{ width: 150, height: 100, content: line }, { width: 150, height: 100, content: line }] }));
    await writeFile(join(dirB, "source.pdf"), makePdf({ pages: [{ width: 100, height: 150, content: "" }] }));
    const pageA2 = page({ skip: 3 }), pageB = rotate(page(), 90);
    await writeFile(join(dirA, "page-1.png"), PNG.sync.write(page()));
    await writeFile(join(dirA, "page-2.png"), PNG.sync.write(pageA2));
    await writeFile(join(dirB, "page-1.png"), PNG.sync.write(pageB));
    const design = join(cfg.dataDir, "design");
    await mkdir(design);
    const watermarked = rotate(page(), 90);
    for (let y = 100; y < 200; y++) for (let x = 50; x < 150; x++) if ((x + y) % 4 === 0) watermarked.data.set([255, 200, 200, 255], (y * 200 + x) * 4);
    const designPages = [page(), page(), rotate(pageA2, 90), watermarked, page()];
    for (const [i, png] of designPages.entries()) await writeFile(join(design, `page-${i + 1}.png`), PNG.sync.write(png));
    const rendered: number[][] = [];
    const sources = [{ record: a.record, dir: dirA, pages: [1, 2] }, { record: b.record, dir: dirB, pages: [1] }];
    const compare = (options: Record<string, unknown>, sizes: [number, number][], chars = sizes.map(() => 100), list = sources) => compareDesign({
      dir: design, sizes, chars, dpi: 144, pdfjsData: cfg.pdfjsData, options: compareSchema.parse({ sources: list.map(() => ({ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` })), ...options }), sources: list,
      render: async (record, pages) => { rendered.push(pages); return "page"; },
    });
    const { comparison, diffs } = await compare({ pages: [{ page: 2, skip: true }, { page: 3, rotate: 90 }, { page: 4, regions: [{ x: 25, y: 50, width: 50, height: 50, allow: "added" }] }] }, [[150, 100], [150, 100], [100, 150], [100, 150], [150, 100]]);
    assert.deepEqual(rendered, [[1, 2], [1]], "each file's needed pages render in one run");
    const pages = comparison.pages;
    assert.deepEqual(pages.map((p) => [p.page, p.source, p.source_page, p.pass]), [[1, 1, 1, true], [2, undefined, undefined, true], [3, 1, 2, true], [4, 2, 1, true], [5, undefined, undefined, false]]);
    assert.equal(pages[1]!.skipped, true); assert.equal(pages[2]!.rotate, 90);
    assert.deepEqual(pages[0]!.text_chars, { source: 28, design: 100 });
    assert.match(pages[4]!.note!, /No source page is left/);
    assert.equal(comparison.pass, false); assert.equal(diffs.length, 0, "no diff for a page with nothing to compare");

    // Fewer design pages than source pages, a size mismatch, a crop and a failing page with its diff.
    const failing = await compare({ pages: [{ page: 2, crop: { x: 0, y: 0, width: 75, height: 50 } }] }, [[150, 100], [75, 50]], [0, 100], [{ record: a.record, dir: dirA, pages: [2, 1] }, { record: b.record, dir: dirB, pages: [1] }]);
    const [first, second] = failing.comparison.pages;
    assert.equal(first!.pass, false); assert.ok(first!.largest_patch_px! > MATCH.maxPatch, "A2 lacks a word page 1 has");
    assert.ok(first!.differences!.length >= 1 && first!.differences![0]!.x >= 0);
    assert.match(first!.note!, /far less real text/); assert.deepEqual(first!.text_chars, { source: 28, design: 0 });
    assert.equal(second!.size_match, true); assert.equal(second!.pass, true, "the crop of A1 matches the top-left quarter of the design's (larger) page 2 image");
    assert.deepEqual(failing.comparison.unused_source_pages, { count: 1, first: [{ source: 2, page: 1 }] });
    assert.deepEqual(failing.diffs.map((d) => d.page), [1]);
    assert.ok(PNG.sync.read(failing.diffs[0]!.png).width === 300);
    const sized = await compare({}, [[149.5, 100]], [100], [{ record: a.record, dir: dirA, pages: [1] }]);
    assert.equal(sized.comparison.pass, true, "within 1 pt");
    const wrong = await compare({}, [[612, 792]], [100], [{ record: a.record, dir: dirA, pages: [1] }]);
    assert.deepEqual([wrong.comparison.pages[0]!.size_match, wrong.comparison.pages[0]!.size_pt], [false, { design: [612, 792], source: [150, 100] }]);
    const outside = await compare({ pages: [{ page: 1, crop: { x: 100, y: 0, width: 100, height: 50 } }] }, [[100, 50]], [100], [{ record: a.record, dir: dirA, pages: [1] }]);
    assert.match(outside.comparison.pages[0]!.note!, /crop reaches outside the source page/);
    // A poster-sized source page is never rendered for comparison.
    const poster = await service.store.createSource({ path: "/p.pdf", name: "p.pdf", kind: "pdf", bytes: 1, file: "source.pdf", pdf: "source.pdf", metadata: {} as never, encrypted: false, has_form_fields: false });
    await writeFile(join(service.store.dir(poster.record.id), "source.pdf"), makePdf({ pages: [{ width: 4000, height: 100, content: "" }] }));
    rendered.length = 0;
    const huge = await compare({ pages: [{ page: 1, crop: { x: 0, y: 0, width: 150, height: 100 } }] }, [[150, 100]], [100], [{ record: poster.record, dir: service.store.dir(poster.record.id), pages: [1] }]);
    assert.match(huge.comparison.pages[0]!.note!, /4000 x 100 pt, too large to compare/);
    assert.deepEqual(rendered, []);

    // The form check: its own tolerance and limits, against the pages the renderer names (the form without its fields).
    await writeFile(join(dirA, "printed-1.png"), PNG.sync.write(page({ dx: 2 })));
    const strict = async (png: PNG, tolerance_px?: number) => {
      await writeFile(join(design, "page-1.png"), PNG.sync.write(png));
      return compareDesign({
        dir: design, sizes: [[150, 100]], chars: [100], dpi: 144, pdfjsData: cfg.pdfjsData, options: compareSchema.parse({ sources: [{ source_key: `${"a".repeat(32)}.${"b".repeat(64)}` }], form: true, ...tolerance_px === undefined ? {} : { tolerance_px } }),
        sources: [{ record: a.record, dir: dirA, pages: [1] }], render: async () => "printed",
      });
    };
    const form = await strict(page());
    assert.deepEqual([form.comparison.form, form.comparison.tolerance_px, form.comparison.pass], [true, 2, true], "compared with printed-1.png, 2 px away");
    assert.equal((await strict(page(), 1)).comparison.tolerance_px, 1, "a smaller tolerance is kept");
    const shifted = await strict(page({ dx: -1 }));
    assert.equal(shifted.comparison.pass, false, "3 px from the form's page: fails the form check");
    assert.equal((await compare({}, [[150, 100]], [100], [{ record: a.record, dir: dirA, pages: [1] }])).comparison.form, undefined);
  } finally { await rm(cfg.dataDir, { recursive: true, force: true }); }
});
