import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.js";
import type { DocumentSpec } from "./model.js";
import { ToolError } from "./process.js";

export interface ExportInfo { mode: "visual" | "editable"; file: string; warnings: string[]; page_count: number; verification: string }
export interface SavedDocument {
  id: string; keyHash: string; createdAt: number; expiresAt: number;
  spec: DocumentSpec; pages: number; exports: Partial<Record<"visual" | "editable", ExportInfo>>;
}
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function equal(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const validId = /^[a-f0-9]{32}$/;
export function validArtifact(file: string) {
  return /^(document\.(pdf|typ|json)|page-[1-9]\d*\.png|document-(visual|editable)\.docx)$/.test(file);
}
export class Store {
  constructor(readonly cfg: Config) {}
  dir(id: string) { if (!validId.test(id)) throw new ToolError("Invalid document identifier"); return join(this.cfg.dataDir, id); }
  async init() { await mkdir(this.cfg.dataDir, { recursive: true, mode: 0o700 }); await this.cleanup(); }
  async cleanup() {
    for (const id of await readdir(this.cfg.dataDir)) {
      if (!validId.test(id)) continue;
      // Only remove generated job directories; don't follow symlinks.
      if (!(await lstat(this.dir(id))).isDirectory()) continue;
      try { if ((await this.read(id)).expiresAt <= Date.now()) await rm(this.dir(id), { recursive: true }); } catch { /* Leave unfamiliar/corrupt data for the operator. */ }
    }
  }
  async create(spec: DocumentSpec) {
    await this.cleanup();
    const dirs = (await readdir(this.cfg.dataDir)).filter((id) => validId.test(id));
    if (dirs.length >= this.cfg.maxDocuments) throw new ToolError("Document storage is full; wait for expiry or ask the operator to remove old jobs");
    const id = randomBytes(16).toString("hex"), key = randomBytes(32).toString("hex");
    await mkdir(this.dir(id), { mode: 0o700 });
    const record: SavedDocument = { id, keyHash: hash(key), createdAt: Date.now(), expiresAt: Date.now() + this.cfg.ttlMs, spec, pages: 0, exports: {} };
    await this.save(record);
    return { record, documentKey: `${id}.${key}` };
  }
  async save(record: SavedDocument) {
    const path = join(this.dir(record.id), "record.json"), temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    await writeFile(temp, JSON.stringify(record), { mode: 0o600 }); await rename(temp, path);
  }
  async read(id: string): Promise<SavedDocument> { return JSON.parse(await readFile(join(this.dir(id), "record.json"), "utf8")) as SavedDocument; }
  async authorize(key: string) {
    const match = /^([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(key);
    if (!match) throw new ToolError("Unknown or expired document");
    try {
      const r = await this.read(match[1]!);
      if (!equal(r.keyHash, hash(match[2]!)) || r.expiresAt <= Date.now() || r.pages < 1) throw new Error();
      return r;
    } catch { throw new ToolError("Unknown or expired document"); }
  }
  sign(id: string, file: string, expires: number) {
    return createHmac("sha256", this.cfg.downloadSecret).update(`${id}\n${file}\n${expires}`).digest("hex");
  }
  url(r: SavedDocument, file: string) {
    if (!validArtifact(file)) throw new ToolError("Invalid artifact");
    const expires = Math.min(r.expiresAt, Date.now() + 3600000);
    return `${this.cfg.publicBaseUrl}/files/${r.id}/${file}?expires=${expires}&signature=${this.sign(r.id, file, expires)}`;
  }
  async download(id: string, file: string, expires: string, signature: string) {
    if (!validId.test(id) || !validArtifact(file) || !/^\d{13}$/.test(expires) || !/^[a-f0-9]{64}$/.test(signature)) throw new ToolError("Invalid download link");
    const exp = Number(expires);
    if (exp <= Date.now() || !equal(signature, this.sign(id, file, exp))) throw new ToolError("Invalid or expired download link");
    const r = await this.read(id);
    if (r.expiresAt <= Date.now() || exp > r.expiresAt || r.pages < 1) throw new ToolError("Expired document");
    const path = join(this.dir(id), file), stat = await lstat(path);
    if (!stat.isFile()) throw new ToolError("Missing artifact");
    return path;
  }
}
