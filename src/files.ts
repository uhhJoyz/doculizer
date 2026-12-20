import { join } from "node:path";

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
