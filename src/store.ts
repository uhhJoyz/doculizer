import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.js";
import type { DocumentSpec } from "./model.js";
import type { SourceInfo } from "./sources.js";
import { ToolError } from "./process.js";

export interface ExportInfo { mode: "visual" | "editable"; file: string; warnings: string[]; page_count: number; verification: string }
// One job directory per design or opened source file, reached only through its
// secret key. pages stays 0 until the job is complete, so half-made jobs never open.
interface Job { id: string; keyHash: string; createdAt: number; expiresAt: number; pages: number }
export interface SavedDocument extends Job {
  kind?: undefined; // designs saved before sources existed have no kind either
  spec: DocumentSpec; exports: Partial<Record<"visual" | "editable", ExportInfo>>;
  images?: string[]; // job-local copies of the image blocks' files, in block order
}
export interface SavedSource extends Job { kind: "source"; source: SourceInfo }
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function equal(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const validId = /^[a-f0-9]{32}$/;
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
  async createSource(source: SourceInfo) { const { record, key } = await this.job<SavedSource>({ kind: "source", source }); return { record, sourceKey: key }; }
  private async job<T extends SavedDocument | SavedSource>(fields: Omit<T, keyof Job>) {
    await this.cleanup();
    const dirs = (await readdir(this.cfg.dataDir)).filter((id) => validId.test(id));
    if (dirs.length >= this.cfg.maxDocuments) throw new ToolError(`Document storage is full (${this.cfg.maxDocuments} designs and opened files); wait for older ones to expire or delete old job folders in ${this.cfg.dataDir}`);
    const id = randomBytes(16).toString("hex"), key = randomBytes(32).toString("hex");
    await mkdir(this.dir(id), { mode: 0o700 });
    const record = { ...fields, id, keyHash: hash(key), createdAt: Date.now(), expiresAt: Date.now() + this.cfg.ttlMs, pages: 0 } as T;
    await this.save(record);
    return { record, key: `${id}.${key}` };
  }
  async save(record: SavedDocument | SavedSource) {
    const path = join(this.dir(record.id), "record.json"), temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    await writeFile(temp, JSON.stringify(record), { mode: 0o600 }); await rename(temp, path);
  }
  async read(id: string): Promise<SavedDocument | SavedSource> { return JSON.parse(await readFile(join(this.dir(id), "record.json"), "utf8")) as SavedDocument | SavedSource; }
  async authorize(key: string) { return this.open(key, "design") as Promise<SavedDocument>; }
  async authorizeSource(key: string) { return this.open(key, "source") as Promise<SavedSource>; }
  private async open(key: string, kind: "design" | "source") {
    const unknown = new ToolError(kind === "design" ? "Unknown or expired document" : "Unknown or expired source file; open it again with open_source");
    const match = /^([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(key);
    if (!match) throw unknown;
    let record: SavedDocument | SavedSource;
    try { record = await this.read(match[1]!); } catch { throw unknown; }
    if (!equal(record.keyHash, hash(match[2]!)) || record.expiresAt <= Date.now() || !(record.pages >= 1)) throw unknown;
    // Both keys look alike; say which parameter takes this one.
    if ((record.kind ?? "design") !== kind) throw new ToolError(kind === "design" ? "That is a source_key from open_source, not a document_key." : "That is a document_key from design_document, not a source_key.");
    return record;
  }
}
