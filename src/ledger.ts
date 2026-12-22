// The edit ledger: what save_files delivered and the designs it came from, kept
// in the data folder apart from the expiring design jobs. A user may edit a saved
// file long after its design expired, so per design with saved files the ledger
// keeps its record, its canonical source (the spec, or the Typst with its images
// or assets; a filled form's record says how it was filled, and its unfilled base what), its PDF and the Word exports that were saved, laid out as in the job
// folder, plus one entry per saved file (path, SHA-256, size, mtime, time).
// check_user_edits compares saved files with exactly what was delivered, and an
// expired design is restored from here under its own key. Private (0700 folders,
// 0600 files) and pruned on its own schedule: a design LEDGER.days after its last
// save, then the least recently saved first beyond LEDGER.designs designs or
// LEDGER.bytes in all.
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import type { Config } from "./config.js";
import type { SavedDesign } from "./store.js";

export const LEDGER = { days: 365, designs: 300, bytes: 1024 ** 3 };
export interface SavedEntry { kind: string; path: string; sha256: string; size: number; mtime: number; saved_at: string }
export interface Kept { record: SavedDesign; saved: SavedEntry[] }
const validId = /^[a-f0-9]{32}$/;

export class Ledger {
  readonly root: string;
  constructor(cfg: Config) { this.root = join(cfg.dataDir, "ledger"); }
  dir(id: string) { if (!validId.test(id)) throw new Error("Invalid design identifier"); return join(this.root, id); }
  // The files a design's canonical version and renderings come from, relative to its job folder.
  static files(record: SavedDesign): string[] {
    return record.kind === "typst" ? ["document.pdf", join("typst", "document.typ"), ...record.assets.map((a) => join("typst", a))]
      : record.kind === "pdf" ? ["document.pdf", ...record.form.tool === "use_source_pdf" ? [] : ["base.pdf"]] // a filled form: its record says how it was filled, base.pdf what
      : ["document.pdf", "document.json", "document.typ", ...record.images ?? []];
  }
  // Keep a design's files (copied once; they never change in a job), the saved
  // exports' files and its current record, then one entry per saved file. Files
  // a design doesn't have (designs from older versions) are skipped.
  async record(job: string, record: SavedDesign, exports: string[], saved: SavedEntry[]) {
    const dir = this.dir(record.id);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await mkdir(join(dir, "saved"), { recursive: true, mode: 0o700 });
    for (const file of new Set([...Ledger.files(record), ...exports])) {
      await mkdir(dirname(join(dir, file)), { recursive: true, mode: 0o700 });
      try { await copyFile(join(job, file), join(dir, file), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE); }
      catch (e) { if (!["EEXIST", "ENOENT"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e; }
    }
    const path = join(dir, "record.json"), temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    await writeFile(temp, JSON.stringify(record), { mode: 0o600 }); await rename(temp, path);
    // One file per entry, created exclusively: concurrent saves never lose one.
    for (const [k, entry] of saved.entries()) await writeFile(join(dir, "saved", `${Date.now()}-${String(k).padStart(2, "0")}-${randomBytes(6).toString("hex")}.json`), JSON.stringify(entry), { flag: "wx", mode: 0o600 });
    await this.prune(record.id);
  }
  async read(id: string): Promise<Kept | null> {
    try {
      const dir = this.dir(id), record = JSON.parse(await readFile(join(dir, "record.json"), "utf8")) as SavedDesign, saved: SavedEntry[] = [];
      for (const name of (await readdir(join(dir, "saved"))).sort()) saved.push(JSON.parse(await readFile(join(dir, "saved", name), "utf8")) as SavedEntry);
      return { record, saved };
    } catch { return null; }
  }
  async ids(): Promise<string[]> { return (await readdir(this.root).catch(() => [] as string[])).filter((id) => validId.test(id)); }
  // Put a kept design's files back into its (new, empty) job folder. Rendering
  // them again reports any file that is missing.
  async restore(record: SavedDesign, job: string) {
    const dir = this.dir(record.id), exports = Object.values(record.exports).map((e) => e!.file);
    for (const file of [...Ledger.files(record), ...exports]) {
      await mkdir(dirname(join(job, file)), { recursive: true, mode: 0o700 });
      try { await copyFile(join(dir, file), join(job, file)); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    }
    // Exports that were never saved were not kept: they are made again on request.
    const kept = new Set<string>();
    for (const file of exports) if (await stat(join(job, file)).catch(() => null)) kept.add(file);
    return kept;
  }
  async prune(keep?: string) {
    const designs: { id: string; last: number; bytes: number }[] = [];
    for (const id of await this.ids()) {
      const kept = await this.read(id), last = Math.max(0, ...(kept?.saved ?? []).map((s) => Date.parse(s.saved_at) || 0));
      designs.push({ id, last, bytes: await size(this.dir(id)) });
    }
    designs.sort((a, b) => b.last - a.last);
    let bytes = 0, count = 0;
    for (const d of designs) {
      bytes += d.bytes; count++;
      const expired = d.last < Date.now() - LEDGER.days * 86400000;
      if (d.id !== keep && (expired || count > LEDGER.designs || bytes > LEDGER.bytes)) { await rm(this.dir(d.id), { recursive: true, force: true }); bytes -= d.bytes; count--; }
    }
  }
}
async function size(path: string): Promise<number> {
  const info = await stat(path).catch(() => null);
  if (!info) return 0;
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const name of await readdir(path)) total += await size(join(path, name));
  return total;
}
