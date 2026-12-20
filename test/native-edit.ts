// Edits made to WordCraft's native JSON of a Word file, as a user's edits in Word
// would change it: replace text inside one run, format a word, add or remove a
// paragraph. WordCraft's own commands can't reach text in text boxes, so tests
// edit a Typst design's copy this way (convert to JSON, edit, convert back).
type Props = Record<string, unknown>;
interface Para { kind: "para"; text: string; runs: { len: number; props?: Props }[]; props?: Props; objects?: Props[] }
interface Doc { body: unknown[]; parts?: Record<string, { blocks: unknown[] }> }

// Every paragraph of the body, its tables' cells and its parts (text boxes, headers...).
export function paragraphs(doc: Doc): Para[] {
  const out: Para[] = [];
  const walk = (blocks: unknown[]) => {
    for (const b of blocks as { kind: string; rows?: { cells: { blocks: unknown[] }[] }[] }[]) {
      if (b.kind === "para") out.push(b as unknown as Para);
      else for (const row of b.rows ?? []) for (const cell of row.cells) walk(cell.blocks);
    }
  };
  walk(doc.body);
  for (const part of Object.values(doc.parts ?? {})) walk(part.blocks);
  return out;
}
// The run holding a stretch of a paragraph's text, by UTF-8 byte offsets.
function locate(p: Para, text: string) {
  const bytes = Buffer.from(p.text, "utf8"), at = bytes.indexOf(Buffer.from(text, "utf8"));
  if (at < 0) return null;
  let start = 0;
  for (const [k, run] of p.runs.entries()) { if (at >= start && at + Buffer.byteLength(text) <= start + run.len) return { k, at, start }; start += run.len; }
  return null;
}
export function replaceText(doc: Doc, from: string, to: string) {
  for (const p of paragraphs(doc)) {
    const found = locate(p, from);
    if (!found) continue;
    const bytes = Buffer.from(p.text, "utf8");
    p.text = Buffer.concat([bytes.subarray(0, found.at), Buffer.from(to), bytes.subarray(found.at + Buffer.byteLength(from))]).toString("utf8");
    p.runs[found.k]!.len += Buffer.byteLength(to) - Buffer.byteLength(from);
    return;
  }
  throw new Error(`"${from}" not found in one run`);
}
// Give a word its own run with extra properties (bold, italic...).
export function formatText(doc: Doc, word: string, props: Props) {
  for (const p of paragraphs(doc)) {
    const found = locate(p, word);
    if (!found) continue;
    const run = p.runs[found.k]!, before = found.at - found.start, len = Buffer.byteLength(word), after = run.len - before - len;
    p.runs.splice(found.k, 1, ...[{ len: before, props: run.props }, { len, props: { ...run.props, ...props } }, { len: after, props: run.props }].filter((r) => r.len > 0));
    return;
  }
  throw new Error(`"${word}" not found in one run`);
}
