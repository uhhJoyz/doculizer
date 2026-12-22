import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.js";
import type { DocumentSpec } from "./model.js";
import type { SourceInfo } from "./sources.js";
import type { Comparison } from "./recreate.js";
import type { Bounds, FillValue, FormLayout } from "./forms.js";
import type { Permissions } from "./qpdf.js";
import { ToolError } from "./process.js";

export interface ExportInfo {
  mode: "visual" | "editable"; file: string; warnings: string[]; page_count: number; verification: string;
  pages?: PageMatch[]; // an editable copy of a Typst design: each page's render check
  bookmarks?: true; // an editable export whose paragraphs carry their places in the spec (wordcraft.ts ANCHOR)
}
// One page of an editable Word copy compared with the PDF page it copies.
export interface PageMatch {
  page: number; pass: boolean; layout: "structured" | "lines";
  missing_pct?: number; extra_pct?: number; largest_patch_px?: number;
  differences?: { x: number; y: number; width: number; height: number }[]; // largest unmatched patches, in points
  notes?: string[];
}
// One job directory per design or opened source file, reached only through its
// secret key. pages stays 0 until the job is complete, so half-made jobs never open.
interface Job { id: string; keyHash: string; createdAt: number; expiresAt: number; pages: number }
interface Design extends Job {
  exports: Partial<Record<"visual" | "editable", ExportInfo>>;
  ancestors?: string[]; // the earlier revisions' ids, newest first (design_* revises / replaces)
  copies?: Partial<Record<"protected" | "optimized", PdfCopy>>; // made by protect_pdf and optimize_pdf; never kept by the ledger
}
// A copy of a design's PDF qpdf wrote: encrypted (protect_pdf) or optimized
// (optimize_pdf). Never a password.
export interface PdfCopy {
  file: string; bytes: number; made_at: string;
  from?: "pdf" | "optimized"; permissions?: Permissions; owner_password?: boolean; // protected
  original_bytes?: number; linearized?: boolean; compressed?: boolean; // optimized
}
// Where a block starts in the PDF: the page and the y (points from the top) of
// the marker Typst lays out just before it. Words between one start and the next
// belong to the first block.
export type BlockStart = [block: number | "title" | "subtitle", page: number, y: number];
export interface SavedDocument extends Design {
  kind?: undefined; // designs saved before sources existed have no kind either
  spec: DocumentSpec;
  images?: string[]; // job-local copies of the image blocks' files, in block order
  positions?: BlockStart[]; // in document order; absent for designs made before edit tracking
}
// A design written directly in Typst (design_typst). Its source and assets are in
// the job's typst/ folder, the only folder its Typst may read.
export interface SavedTypst extends Design {
  kind: "typst"; title: string; assets: string[];
  sizes: [width: number, height: number][]; // each page's size in points
  comparison?: Comparison; // the check against source pages, without its images
  form_source?: string; // a form's recreation that passed the strict form check: the SHA-256 of the form file it recreates
}
// A design that is a PDF itself: a form's recreation with the form's fields
// copied in, filled (fill_form) or written on (annotate_form), or an opened PDF
// as it is, unlocked or repaired (use_source_pdf). Its job holds document.pdf,
// the deliverable, view.pdf when the PDF has annotations (its fields) whose
// appearances previews must draw, and for a filled form base.pdf, the
// recreation with the fields before filling, which revisions fill again.
export interface SavedPdf extends Design {
  kind: "pdf"; title: string;
  sizes: [width: number, height: number][]; // each page's size in points, as displayed
  view: string | null;
  form: FormMade;
}
// How a PDF design was made, enough to make it again with changes: a form
// filled or written on, or an opened PDF taken as it is (unlocked or repaired).
export type FormMade = { tool: "fill_form"; source: string; values: FillValue[]; flatten: boolean } | { tool: "annotate_form"; source: string; fields: FormLayout; entries: { index: number; page: number; box: Bounds }[] }
  | { tool: "use_source_pdf"; source: string; unlocked?: true; repaired?: true };
export type SavedDesign = SavedDocument | SavedTypst | SavedPdf;
export interface SavedSource extends Job { kind: "source"; source: SourceInfo }
type Saved = SavedDesign | SavedSource;
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function equal(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const validId = /^[a-f0-9]{32}$/;
// No job for this key: never made, expired or removed. A design's saved files may
// still be in the edit ledger, which can restore it (DocumentService.authorize).
export class UnknownKey extends ToolError {}
export class Store {
  constructor(readonly cfg: Config) {}
  dir(id: string) { if (!validId.test(id)) throw new ToolError("Invalid document identifier"); return join(this.cfg.dataDir, id); }
  async init() { await mkdir(this.cfg.dataDir, { recursive: true, mode: 0o700 }); await this.cleanup(); }
  async cleanup() {
    for (const id of await readdir(this.cfg.dataDir)) {
      if (!validId.test(id)) continue;
      // Only remove generated job directories; don't follow symlinks.
      if (!(await lstat(this.dir(id))).isDirectory()) continue;
      try { if ((await this.read(id)).expiresAt <= Date.now()) await rm(this.dir(id), { recursive: true }); } catch { /* Leave unfamiliar/corrupt data for the user to inspect. */ }
    }
  }
  async create(spec: DocumentSpec) { const { record, key } = await this.job<SavedDocument>({ spec, exports: {} }); return { record, documentKey: key }; }
  async createTypst(title: string) { const { record, key } = await this.job<SavedTypst>({ kind: "typst", title, assets: [], sizes: [], exports: {} }); return { record, documentKey: key }; }
  async createPdf(title: string, form: FormMade) { const { record, key } = await this.job<SavedPdf>({ kind: "pdf", title, sizes: [], view: null, form, exports: {} }); return { record, documentKey: key }; }
  async createSource(source: SourceInfo) { const { record, key } = await this.job<SavedSource>({ kind: "source", source }); return { record, sourceKey: key }; }
  private async job<T extends Saved>(fields: Omit<T, keyof Job>) {
    await this.room();
    const id = randomBytes(16).toString("hex"), key = randomBytes(32).toString("hex");
    await mkdir(this.dir(id), { mode: 0o700 });
    const record = { ...fields, id, keyHash: hash(key), createdAt: Date.now(), expiresAt: Date.now() + this.cfg.ttlMs, pages: 0 } as T;
    await this.save(record);
    return { record, key: `${id}.${key}` };
  }
  private async room(except?: string) {
    await this.cleanup();
    const dirs = (await readdir(this.cfg.dataDir)).filter((id) => validId.test(id) && id !== except);
    if (dirs.length >= this.cfg.maxDocuments) throw new ToolError(`Document storage is full (${this.cfg.maxDocuments} designs and opened files); wait for older ones to expire or delete old job folders in ${this.cfg.dataDir}`);
  }
  // A design brought back under its own id and key (from the edit ledger): an
  // empty job folder for its files, and the record with a fresh expiry, kept
  // incomplete (pages 0) until the caller has restored and rendered the files.
  async reopen(record: SavedDesign) {
    await this.room(record.id);
    await rm(this.dir(record.id), { recursive: true, force: true });
    await mkdir(this.dir(record.id), { mode: 0o700 });
    const reopened: SavedDesign = { ...record, expiresAt: Date.now() + this.cfg.ttlMs, pages: 0 };
    await this.save(reopened);
    return { ...reopened, pages: record.pages };
  }
  async remove(id: string) { await rm(this.dir(id), { recursive: true, force: true }); }
  async save(record: Saved) {
    const path = join(this.dir(record.id), "record.json"), temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    await writeFile(temp, JSON.stringify(record), { mode: 0o600 }); await rename(temp, path);
  }
  async read(id: string): Promise<Saved> { return JSON.parse(await readFile(join(this.dir(id), "record.json"), "utf8")) as Saved; }
  // Every complete, unexpired design's record.
  async designs(): Promise<SavedDesign[]> {
    const out: SavedDesign[] = [];
    for (const id of (await readdir(this.cfg.dataDir)).filter((id) => validId.test(id))) {
      const record = await this.read(id).catch(() => null);
      if (record && record.kind !== "source" && record.pages >= 1 && record.expiresAt > Date.now()) out.push(record);
    }
    return out;
  }
  async authorize(key: string) { return this.open(key, "design") as Promise<SavedDesign>; }
  async authorizeSource(key: string) { return this.open(key, "source") as Promise<SavedSource>; }
  private async open(key: string, kind: "design" | "source") {
    const unknown = new UnknownKey(kind === "design" ? "Unknown or expired document" : "Unknown or expired source file; open it again with open_source");
    const match = /^([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(key);
    if (!match) throw unknown;
    let record: Saved;
    try { record = await this.read(match[1]!); } catch { throw unknown; }
    // A damaged PDF opened raw is complete with no pages (sources.ts).
    const complete = record.pages >= 1 || (record.kind === "source" && record.source.raw !== undefined);
    if (!equal(record.keyHash, hash(match[2]!)) || record.expiresAt <= Date.now() || !complete) throw unknown;
    // Both keys look alike; say which parameter takes this one.
    if ((record.kind === "source" ? "source" : "design") !== kind) throw new ToolError(kind === "design" ? "That is a source_key from open_source, not a document_key." : "That is a document_key from a design, not a source_key.");
    return record;
  }
}
