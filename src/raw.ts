// A PDF's raw bytes, for files too damaged for pdf.js and qpdf: the objects found
// by scanning for "n g obj … endobj", one object's dictionary and decoded stream,
// the strings its text operators show, and hex dumps. Pure functions over the
// file's bytes; everything they return is the file's content, untrusted data.
import { inflateRawSync, inflateSync, constants as zlib } from "node:zlib";

// Bounds: objects indexed per file, bytes of one decoded stream, characters of a dictionary shown.
export const MAX_INDEXED = 500_000, MAX_DECODED = 16 * 1024 * 1024, MAX_DICTIONARY = 8000;
export interface RawObject {
  number: number; generation: number; offset: number;
  type: string | null; subtype: string | null; keys: string[];
  stream: { offset: number; length: number; filters: string[] } | null;
  in_stream?: number; // an object stored inside this object stream (PDF 1.5), not at its own offset
  contains?: number; // an object stream: how many objects it holds
  unterminated?: true; // no endobj before the next object or the end of the file
}

// Every "n g obj" in the file, with its dictionary's keys and its stream's place.
// Later definitions of the same number (incremental updates) come later.
export function scanObjects(bytes: Buffer): { objects: RawObject[]; truncated: boolean } {
  const text = bytes.toString("latin1"), header = /(?<![0-9])(\d{1,10})[ \t\r\n\f\0]+(\d{1,5})[ \t\r\n\f\0]+obj(?![A-Za-z])/g;
  const starts: { number: number; generation: number; offset: number; body: number }[] = [];
  let truncated = false;
  for (let m; (m = header.exec(text));) {
    if (starts.length >= MAX_INDEXED) { truncated = true; break; }
    starts.push({ number: Number(m[1]), generation: Number(m[2]), offset: m.index, body: m.index + m[0].length });
  }
  return { objects: describe(starts, text), truncated };
}
function describe(starts: { number: number; generation: number; offset: number; body: number }[], text: string): RawObject[] {
  return starts.map((s, i) => {
    const limit = starts[i + 1]?.offset ?? text.length, parsed = parseObject(text, s.body, limit);
    return {
      number: s.number, generation: s.generation, offset: s.offset, type: name(parsed.dict.get("Type")), subtype: name(parsed.dict.get("Subtype")), keys: [...parsed.dict.keys()],
      stream: parsed.stream ? { offset: parsed.stream.start, length: parsed.stream.end - parsed.stream.start, filters: filters(parsed.dict) } : null,
      ...name(parsed.dict.get("Type")) === "ObjStm" ? { contains: Number(parsed.dict.get("N")) || 0 } : {},
      ...parsed.terminated ? {} : { unterminated: true as const },
    };
  });
}
// One object's body between its "obj" (at start) and limit: its dictionary's
// top-level entries as raw text, and its stream data's place.
export function parseObject(text: string, start: number, limit: number) {
  const i = skipSpace(text, start), dict = new Map<string, string>();
  let dictEnd = i, raw: string;
  if (text.startsWith("<<", i)) {
    dictEnd = skipValue(text, i, limit);
    raw = text.slice(i, dictEnd);
    for (const [key, value] of entries(raw)) dict.set(key, value);
  } else { const e = text.indexOf("endobj", i); raw = text.slice(i, Math.min(e >= 0 && e < limit ? e : limit, i + MAX_DICTIONARY)).trim(); }
  let stream: { start: number; end: number } | null = null, tail = dictEnd;
  const after = skipSpace(text, dictEnd);
  if (dictEnd > i && text.startsWith("stream", after)) {
    let data = after + 6;
    if (text[data] === "\r") data++;
    if (text[data] === "\n") data++;
    // The declared length when "endstream" follows it; else up to the next "endstream".
    const length = Number(dict.get("Length"));
    let end = Number.isInteger(length) && length >= 0 && data + length <= limit && /^\s*endstream/.test(text.slice(data + length, data + length + 20)) ? data + length : -1;
    if (end < 0) {
      const e = text.indexOf("endstream", data);
      end = e >= 0 && e < limit ? e : limit;
      while (end > data && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
    }
    stream = { start: data, end }; tail = end;
  }
  const endobj = text.indexOf("endobj", tail);
  return { dict, raw, stream, terminated: endobj >= 0 && endobj < limit };
}
// Top-level "/Key value" pairs of a dictionary's text, values as raw PDF syntax.
export function entries(raw: string): [string, string][] {
  const out: [string, string][] = [];
  let i = 2;
  const end = raw.endsWith(">>") ? raw.length - 2 : raw.length;
  while (i < end) {
    i = skipSpace(raw, i);
    if (i >= end || raw[i] !== "/") { i = skipValue(raw, i, end); continue; }
    const key = /^\/([^\s/<>[\]()%{}]*)/.exec(raw.slice(i, i + 200))![1]!;
    i = skipSpace(raw, i + key.length + 1);
    const start = i;
    i = skipValue(raw, i, end);
    // A reference "12 0 R" is three tokens.
    const ref = /^[ \t\r\n\f\0]+\d+[ \t\r\n\f\0]+R(?![A-Za-z])/.exec(raw.slice(i, i + 30));
    if (/^\d+$/.test(raw.slice(start, i)) && ref) i += ref[0].length;
    out.push([decodeName(key), raw.slice(start, i).trim()]);
  }
  return out;
}
function skipSpace(s: string, i: number) {
  for (;;) {
    while (i < s.length && " \t\r\n\f\0".includes(s[i]!)) i++;
    if (s[i] !== "%") return i;
    while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++;
  }
}
// The index after one value starting at i: a dictionary, array, string, name, number or keyword.
function skipValue(s: string, i: number, end: number): number {
  const c = s[i];
  if (c === "<" && s[i + 1] === "<") {
    i += 2;
    while (i < end) { i = skipSpace(s, i); if (s.startsWith(">>", i)) return i + 2; i = skipValue(s, i, end); }
    return end;
  }
  if (c === "[") { i++; while (i < end) { i = skipSpace(s, i); if (s[i] === "]") return i + 1; i = skipValue(s, i, end); } return end; }
  if (c === "(") {
    let depth = 0;
    for (; i < end; i++) {
      if (s[i] === "\\") { i++; continue; }
      if (s[i] === "(") depth++;
      else if (s[i] === ")" && --depth === 0) return i + 1;
    }
    return end;
  }
  if (c === "<") { const close = s.indexOf(">", i); return close < 0 || close > end ? end : close + 1; }
  if (c === "/") { i++; while (i < end && !" \t\r\n\f\0/<>[]()%{}".includes(s[i]!)) i++; return i; }
  if (c === ">" || c === "]" || c === ")") return i + 1; // stray delimiter in damaged data
  const start = i;
  while (i < end && !" \t\r\n\f\0/<>[]()%{}".includes(s[i]!)) i++;
  return i === start ? i + 1 : i;
}
const decodeName = (n: string) => n.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
export const name = (value: string | undefined) => value && /^\/[^\s]/.test(value) ? decodeName(value.slice(1)) : null;
export function filters(dict: Map<string, string>): string[] {
  const f = dict.get("Filter") ?? dict.get("F");
  if (!f) return [];
  return f.startsWith("[") ? [...f.matchAll(/\/([^\s/\]]+)/g)].map((m) => decodeName(m[1]!)) : name(f) ? [name(f)!] : [];
}
const ref = (value: string | undefined) => { const m = /^(\d+)\s+\d+\s+R$/.exec(value?.trim() ?? ""); return m ? Number(m[1]) : null; };

// ---------------------------------------------------------------------------
// Stream filters. Unknown or image-only filters stop decoding and say so.
const ABBREVIATIONS: Record<string, string> = { Fl: "FlateDecode", AHx: "ASCIIHexDecode", A85: "ASCII85Decode", LZW: "LZWDecode", RL: "RunLengthDecode", DCT: "DCTDecode", CCF: "CCITTFaxDecode" };
export const IMAGE_FILTERS = ["DCTDecode", "JPXDecode", "CCITTFaxDecode", "JBIG2Decode"];
export function decodeStream(data: Buffer, list: string[], parms: (string | undefined)[] = []): { bytes: Buffer; applied: string[]; stopped?: string; notes: string[] } {
  let bytes = data;
  const applied: string[] = [], notes: string[] = [];
  for (const [k, raw] of list.entries()) {
    const filter = ABBREVIATIONS[raw] ?? raw;
    if (IMAGE_FILTERS.includes(filter)) return { bytes, applied, stopped: filter, notes };
    try {
      if (filter === "FlateDecode") ({ bytes } = inflate(bytes, notes));
      else if (filter === "ASCIIHexDecode") bytes = asciiHex(bytes);
      else if (filter === "ASCII85Decode") bytes = ascii85(bytes);
      else if (filter === "LZWDecode") bytes = lzw(bytes, !/\/EarlyChange\s+0/.test(parms[k] ?? ""));
      else if (filter === "RunLengthDecode") bytes = runLength(bytes);
      else return { bytes, applied, stopped: filter, notes: [...notes, `${filter} is not decoded here.`] };
    } catch (e) { return { bytes, applied, stopped: filter, notes: [...notes, `${filter} failed: ${(e as Error).message.slice(0, 120)}`] }; }
    if (bytes.length > MAX_DECODED) return { bytes: bytes.subarray(0, MAX_DECODED), applied: [...applied, filter], stopped: "size", notes: [...notes, `Decoded data cut at ${MAX_DECODED / 1048576} MB.`] };
    const predictor = Number(/\/Predictor\s+(\d+)/.exec(parms[k] ?? "")?.[1] ?? 1);
    if ((filter === "FlateDecode" || filter === "LZWDecode") && predictor >= 10) bytes = unpredict(bytes, parms[k]!);
    else if (predictor === 2) notes.push("TIFF predictor 2 is not undone.");
    applied.push(filter);
  }
  return { bytes, applied, notes };
}
// zlib data, also when it is cut short (a truncated file) or lacks its header.
function inflate(data: Buffer, notes: string[]) {
  const options = { maxOutputLength: MAX_DECODED };
  try { return { bytes: inflateSync(data, options) }; } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw new Error(`more than ${MAX_DECODED / 1048576} MB decoded`);
    for (const attempt of [() => inflateSync(data, { ...options, finishFlush: zlib.Z_SYNC_FLUSH }), () => inflateRawSync(data, { ...options, finishFlush: zlib.Z_SYNC_FLUSH })]) {
      try { const bytes = attempt(); if (bytes.length) { notes.push("The compressed data is damaged or cut short: what could be decoded is shown."); return { bytes }; } } catch { /* next attempt */ }
    }
    throw e;
  }
}
export function asciiHex(data: Buffer): Buffer {
  let hex = data.toString("latin1");
  const end = hex.indexOf(">");
  hex = (end >= 0 ? hex.slice(0, end) : hex).replace(/[^0-9a-fA-F]/g, "");
  if (hex.length % 2) hex += "0";
  return Buffer.from(hex, "hex");
}
export function ascii85(data: Buffer): Buffer {
  let s = data.toString("latin1").replace(/\s/g, "");
  if (s.startsWith("<~")) s = s.slice(2);
  const end = s.indexOf("~>");
  if (end >= 0) s = s.slice(0, end);
  const out: number[] = [];
  let group: number[] = [];
  const flush = (count: number) => {
    let n = 0;
    for (let k = 0; k < 5; k++) n = n * 85 + (group[k] ?? 84);
    for (let k = 0; k < count - 1; k++) out.push((n >>> (24 - 8 * k)) & 255);
    group = [];
  };
  for (const c of s) {
    if (c === "z" && !group.length) { out.push(0, 0, 0, 0); continue; }
    const v = c.charCodeAt(0) - 33;
    if (v < 0 || v > 84) throw new Error("not ASCII85 data");
    group.push(v);
    if (group.length === 5) flush(5);
  }
  if (group.length) flush(group.length);
  return Buffer.from(out);
}
export function lzw(data: Buffer, early = true): Buffer {
  const out: number[] = [];
  let dict: number[][] = [], width = 9, bits = 0, buffer = 0, previous: number[] | null = null;
  const reset = () => { dict = Array.from({ length: 258 }, (_, i) => i < 256 ? [i] : []); width = 9; previous = null; };
  reset();
  for (const byte of data) {
    buffer = (buffer << 8) | byte; bits += 8;
    while (bits >= width) {
      const code = (buffer >>> (bits - width)) & ((1 << width) - 1);
      bits -= width; buffer &= (1 << bits) - 1;
      if (code === 256) { reset(); continue; }
      if (code === 257) return Buffer.from(out);
      let entry: number[];
      if (code < dict.length && dict[code]!.length) entry = dict[code]!;
      else if (previous && code === dict.length) entry = [...previous, previous[0]!];
      else throw new Error("bad LZW code");
      out.push(...entry);
      if (out.length > MAX_DECODED) return Buffer.from(out.slice(0, MAX_DECODED));
      if (previous) dict.push([...previous, entry[0]!]);
      previous = entry;
      if (dict.length + (early ? 1 : 0) >= 1 << width && width < 12) width++;
    }
  }
  return Buffer.from(out);
}
export function runLength(data: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < data.length;) {
    const n = data[i++]!;
    if (n === 128) break;
    if (n < 128) { for (let k = 0; k <= n && i < data.length; k++) out.push(data[i++]!); }
    else { const b = data[i++] ?? 0; for (let k = 0; k < 257 - n; k++) out.push(b); }
  }
  return Buffer.from(out);
}
// PNG predictors (DecodeParms /Predictor 10-15), as cross-reference streams and many images use.
function unpredict(data: Buffer, parms: string): Buffer {
  const get = (key: string, fallback: number) => Number(new RegExp(`/${key}\\s+(\\d+)`).exec(parms)?.[1] ?? fallback);
  const colors = get("Colors", 1), bpc = get("BitsPerComponent", 8), columns = get("Columns", 1);
  const bpp = Math.max(1, Math.ceil(colors * bpc / 8)), row = Math.ceil(columns * colors * bpc / 8), out = Buffer.alloc(Math.floor(data.length / (row + 1)) * row);
  for (let r = 0, i = 0; i + row < data.length + 1 && r * row < out.length; r++) {
    const type = data[i++]!, at = r * row;
    for (let x = 0; x < row; x++, i++) {
      const raw = data[i] ?? 0, left = x >= bpp ? out[at + x - bpp]! : 0, up = r ? out[at - row + x]! : 0, ul = r && x >= bpp ? out[at - row + x - bpp]! : 0;
      const p = left + up - ul, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
      out[at + x] = (raw + (type === 1 ? left : type === 2 ? up : type === 3 ? (left + up) >> 1 : type === 4 ? (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul) : 0)) & 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Object streams: the objects stored inside one (/Type /ObjStm), by number.
export function objectStream(decoded: Buffer, dict: Map<string, string>): Map<number, string> {
  const text = decoded.toString("latin1"), first = Number(dict.get("First")), count = Number(dict.get("N")), out = new Map<number, string>();
  if (!Number.isInteger(first) || !Number.isInteger(count)) return out;
  const header = text.slice(0, first).trim().split(/\s+/).map(Number), places: [number, number][] = [];
  for (let k = 0; k + 1 < header.length && places.length < count; k += 2) places.push([header[k]!, header[k + 1]!]);
  places.forEach(([number, offset], k) => out.set(number, text.slice(first + offset, k + 1 < places.length ? first + places[k + 1]![1] : text.length).trim()));
  return out;
}

// ---------------------------------------------------------------------------
// ToUnicode CMaps: character codes (hex) to the text they stand for.
export interface CMap { widths: number[]; map: Map<string, string> }
export function parseCMap(text: string): CMap {
  const map = new Map<string, string>(), widths = new Set<number>();
  const hexText = (h: string) => { const b = Buffer.from(h.length % 4 ? h.padStart(h.length + 4 - (h.length % 4), "0") : h, "hex"); return b.swap16().toString("utf16le"); };
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>/g)) widths.add(m[1]!.length / 2);
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(m[1]!.toUpperCase(), hexText(m[2]!));
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const low = parseInt(m[1]!, 16), high = parseInt(m[2]!, 16), size = m[1]!.length;
      if (!(high >= low) || high - low > 65535) continue;
      const targets = m[3]!.startsWith("[") ? [...m[3]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((t) => t[1]!) : null;
      for (let code = low; code <= high; code++) {
        const key = code.toString(16).toUpperCase().padStart(size, "0");
        if (targets) { if (targets[code - low] !== undefined) map.set(key, hexText(targets[code - low]!)); }
        else {
          const base = m[3]!.slice(1, -1), last = parseInt(base.slice(-4) || "0", 16) + code - low;
          map.set(key, hexText(base.slice(0, -4) + (last & 0xffff).toString(16).padStart(4, "0")));
        }
      }
    }
  }
  return { widths: widths.size ? [...widths].sort((a, b) => b - a) : [1, 2], map };
}
function mapCodes(bytes: Buffer, cmap: CMap): string {
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const width = cmap.widths.find((w) => i + w <= bytes.length && cmap.map.has(bytes.subarray(i, i + w).toString("hex").toUpperCase())) ?? cmap.widths.at(-1)!;
    out += cmap.map.get(bytes.subarray(i, i + width).toString("hex").toUpperCase()) ?? "�";
    i += width;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Content streams: the strings Tj, TJ, ' and " show, with the font, size and
// where each run starts on the page (PDF units from the bottom left: the text
// matrix through the transformations q, Q and cm set).
export interface TextRun { font: string | null; size: number | null; x: number; y: number; text: string; hex?: string }
export interface ContentSummary { runs: TextRun[]; xobjects: string[]; operators: number }
export function contentText(stream: Buffer, cmaps: Record<string, CMap> = {}): ContentSummary {
  const s = stream.toString("latin1"), runs: TextRun[] = [], xobjects = new Set<string>(), stack: (number | string | Buffer | (number | Buffer)[])[] = [];
  let font: string | null = null, size: number | null = null, leading = 0, operators = 0;
  let tm = [1, 0, 0, 1, 0, 0], tlm = [1, 0, 0, 1, 0, 0], ctm = [1, 0, 0, 1, 0, 0];
  const saved: number[][] = [];
  const move = (tx: number, ty: number) => { tlm = [tlm[0]!, tlm[1]!, tlm[2]!, tlm[3]!, tx * tlm[0]! + ty * tlm[2]! + tlm[4]!, tx * tlm[1]! + ty * tlm[3]! + tlm[5]!]; tm = [...tlm]; };
  const show = (parts: (number | Buffer)[]) => {
    const cmap = font ? cmaps[font] : undefined;
    let text = "", raw = Buffer.alloc(0);
    for (const part of parts) {
      if (typeof part === "number") { if (part < -200) text += " "; continue; }
      raw = Buffer.concat([raw, part]);
      text += cmap ? mapCodes(part, cmap) : part.toString("latin1");
    }
    const unreadable = !cmap && /[\u0000-\u0008\u000e-\u001f]/.test(text);
    const [a, b, c, d, e, f] = ctm as [number, number, number, number, number, number], x = tm[4]!, y = tm[5]!;
    if (text.trim() || unreadable) runs.push({ font, size, x: round(a * x + c * y + e), y: round(b * x + d * y + f), text: unreadable ? text.replace(/[\u0000-\u001f]/g, "�") : text, ...unreadable ? { hex: raw.toString("hex").slice(0, 400) } : {} });
  };
  for (let i = 0; i < s.length;) {
    i = skipSpace(s, i);
    if (i >= s.length) break;
    const c = s[i]!;
    if (c === "(" ) { const end = skipValue(s, i, s.length); stack.push(literal(s.slice(i, end))); i = end; continue; }
    if (c === "<" && s[i + 1] !== "<") { const end = skipValue(s, i, s.length); stack.push(asciiHex(Buffer.from(s.slice(i + 1, end), "latin1"))); i = end; continue; }
    if (c === "[") {
      const end = skipValue(s, i, s.length), parts: (number | Buffer)[] = [];
      for (let k = i + 1; k < end - 1;) {
        k = skipSpace(s, k);
        if (k >= end - 1) break;
        const e = skipValue(s, k, end - 1), token = s.slice(k, e);
        if (token.startsWith("(")) parts.push(literal(token)); else if (token.startsWith("<")) parts.push(asciiHex(Buffer.from(token.slice(1), "latin1"))); else if (!Number.isNaN(Number(token))) parts.push(Number(token));
        k = e;
      }
      stack.push(parts); i = end; continue;
    }
    if (c === "<" || c === "/" || c === "{" || c === "}" || c === ")" || c === ">" || c === "]") { const end = skipValue(s, i, s.length); if (c === "/") stack.push(s.slice(i, end)); i = end; continue; }
    const end = skipValue(s, i, s.length), token = s.slice(i, end);
    i = end;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(token)) { stack.push(Number(token)); continue; }
    operators++;
    if (token === "BI") { const ei = s.indexOf("EI", i); i = ei < 0 ? s.length : ei + 2; stack.length = 0; continue; } // inline image data
    const nums = stack.filter((v): v is number => typeof v === "number");
    if (token === "BT") { tm = [1, 0, 0, 1, 0, 0]; tlm = [1, 0, 0, 1, 0, 0]; }
    else if (token === "q") saved.push([...ctm]);
    else if (token === "Q") ctm = saved.pop() ?? ctm;
    else if (token === "cm" && nums.length >= 6) {
      const [a, b, c, d, e, f] = nums.slice(-6) as [number, number, number, number, number, number], [A, B, C, D, E, F] = ctm as [number, number, number, number, number, number];
      ctm = [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
    }
    else if (token === "Tf") { const f = stack.find((v) => typeof v === "string"); font = typeof f === "string" ? decodeName(f.slice(1)) : font; size = nums.at(-1) ?? size; }
    else if (token === "Td" && nums.length >= 2) move(nums.at(-2)!, nums.at(-1)!);
    else if (token === "TD" && nums.length >= 2) { leading = -nums.at(-1)!; move(nums.at(-2)!, nums.at(-1)!); }
    else if (token === "TL" && nums.length) leading = nums.at(-1)!;
    else if (token === "Tm" && nums.length >= 6) { tlm = nums.slice(-6); tm = [...tlm]; }
    else if (token === "T*") move(0, -leading);
    else if (token === "Tj" || token === "'" || token === '"') {
      if (token !== "Tj") move(0, -leading);
      const str = stack.findLast((v) => Buffer.isBuffer(v));
      if (Buffer.isBuffer(str)) show([str]);
    } else if (token === "TJ") { const arr = stack.findLast((v) => Array.isArray(v)); if (Array.isArray(arr)) show(arr); }
    else if (token === "Do") { const n = stack.findLast((v) => typeof v === "string"); if (typeof n === "string") xobjects.add(decodeName(n.slice(1))); }
    stack.length = 0;
  }
  return { runs, xobjects: [...xobjects], operators };
}
const round = (v: number) => Math.round(v * 100) / 100;
// A literal string's bytes, escapes resolved.
export function literal(token: string): Buffer {
  const body = token.slice(1, token.endsWith(")") ? -1 : undefined), out: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    if (c !== 92) { out.push(c & 255); continue; }
    const n = body[++i];
    if (n === undefined) break;
    const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
    if (n in escapes) out.push(escapes[n]!);
    else if (/[0-7]/.test(n)) { const oct = /^[0-7]{1,3}/.exec(body.slice(i))![0]; out.push(parseInt(oct, 8) & 255); i += oct.length - 1; }
    else if (n === "\r") { if (body[i + 1] === "\n") i++; }
    else if (n !== "\n") out.push(n.charCodeAt(0) & 255);
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// A page object's content streams and font encodings, through a lookup of
// objects by number. The pieces it can't find are listed instead.
export interface Lookup { (n: number): { raw: string; dict: Map<string, string>; data: Buffer | null } | null }
export function pageResources(dict: Map<string, string>, lookup: Lookup) {
  const resolve = (value: string | undefined): Map<string, string> | null => {
    const n = ref(value);
    if (n !== null) { const o = lookup(n); return o ? o.dict : null; }
    return value?.startsWith("<<") ? new Map(entries(value)) : null;
  };
  const missing: string[] = [], contents = dict.get("Contents"), refs = contents?.startsWith("[") ? [...contents.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1])) : ref(contents) !== null ? [ref(contents)!] : [];
  let resources = resolve(dict.get("Resources"));
  // Resources may be inherited from the page tree.
  for (let parent = dict.get("Parent"), depth = 0; !resources && parent && depth < 20; depth++) {
    const p = resolve(parent);
    if (!p) break;
    resources = resolve(p.get("Resources")); parent = p.get("Parent");
  }
  const fonts: Record<string, { object: number | null; base_font: string | null; to_unicode: number | null }> = {}, xobjects: Record<string, number | null> = {};
  for (const [key, value] of resolve(resources?.get("Font")) ?? []) {
    const n = ref(value), font = n !== null ? lookup(n)?.dict ?? null : value.startsWith("<<") ? new Map(entries(value)) : null;
    if (!font) missing.push(`font ${key}`);
    fonts[key] = { object: n, base_font: name(font?.get("BaseFont")), to_unicode: ref(font?.get("ToUnicode")) };
  }
  for (const [key, value] of resolve(resources?.get("XObject")) ?? []) xobjects[key] = ref(value);
  if (!resources) missing.push("resources");
  return { contents: refs, fonts, xobjects, media_box: dict.get("MediaBox") ?? null, missing };
}

// ---------------------------------------------------------------------------
// A hex dump: offset, 16 bytes in hex, and the same bytes as Latin-1 with
// anything unprintable shown as a dot.
export function hexDump(bytes: Buffer, offset: number): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16), hex = [...row].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    lines.push(`${(offset + i).toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  |${[...row].map((b) => b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".").join("")}|`);
  }
  return lines.join("\n");
}
// Mostly printable: decoded data worth showing as text.
export const textual = (bytes: Buffer) => { const head = bytes.subarray(0, 4096); let ok = 0; for (const b of head) if ((b >= 0x20 && b < 0x7f) || b === 9 || b === 10 || b === 13) ok++; return head.length > 0 && ok / head.length >= 0.9; };
