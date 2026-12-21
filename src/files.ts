import { randomBytes } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Secrets (a password, an argument file holding passwords) for a program run:
// each written as a file in dir that only this user can read, named at random,
// passed to fn by name, and deleted as soon as fn is done, whatever happens.
export async function withSecrets<T>(dir: string, secrets: string[], fn: (names: string[]) => Promise<T>): Promise<T> {
  const names = secrets.map(() => `.secret-${randomBytes(12).toString("hex")}`);
  try {
    for (const [i, text] of secrets.entries()) await writeFile(join(dir, names[i]!), `${text}\n`, { mode: 0o600, flag: "wx" });
    return await fn(names);
  } finally {
    for (const name of names) await rm(join(dir, name), { force: true });
  }
}

// A portable file name from the title: no separators, reserved characters,
// trailing dots or Windows device names, and never empty.
export function fileStem(title: string): string {
  const cleaned = Array.from(title.normalize("NFC").replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "")).slice(0, 80).join("").trim();
  return !cleaned || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(cleaned) ? "Document" : cleaned;
}
// Write a new file in a folder, never overwriting: name(1) first, then name(2)...
// write must fail with EEXIST when the path exists (COPYFILE_EXCL, flag "wx").
export async function writeNew(directory: string, name: (n: number) => string, write: (path: string) => Promise<void>): Promise<string> {
  for (let n = 1; ; n++) {
    const path = join(directory, name(n));
    try { await write(path); return path; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST" || n >= 999) throw e; }
  }
}
export const numbered = (stem: string, extension: string) => (n: number) => `${stem}${n > 1 ? ` (${n})` : ""}${extension}`;
