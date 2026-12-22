// OCR with tesseract.js: English LSTM recognition in a worker thread (see
// ocr-worker.ts), from the package's own wasm core and language data. Nothing is
// downloaded or cached outside the call. A session's worker is started on first
// use, stopped when the session closes and terminated when one image takes
// longer than the time limit.
import type { Config } from "./config.js";
import { ToolError } from "./process.js";

// Pages are rendered at 300 DPI for OCR, smaller when their longest side would
// pass MAX_OCR_SIDE pixels. Words under LOW_CONFIDENCE (of 100) are flagged.
export const OCR_DPI = 300, MAX_OCR_SIDE = 5000, LOW_CONFIDENCE = 70;
export const OCR_NOTE = "OCR text is recognized from the page image, not read from the file: words flagged low_confidence (and any name, number or date that matters) must be checked against a zoomed get_page_preview before they are used.";
// A recognized word in the image's pixels: x, y its box's top-left corner.
export interface OcrWord { text: string; x: number; y: number; width: number; height: number; confidence: number; line: number; low_confidence?: true }
// "page": a whole page's columns and paragraphs; "sparse": lettering scattered over artwork.
export type OcrLayout = "page" | "sparse";

export function checkLanguage(language?: string) {
  if (language === undefined || /^\s*(eng|en|english)\s*$/i.test(language)) return;
  throw new ToolError(`OCR reads English only in this version (language "eng"); "${language.slice(0, 40)}" is not bundled. Read text in other languages from zoomed page previews, and say so.`);
}
const MISSING_DATA = "OCR's English language data is missing from this installation; reinstall the plugin. Until then read the page from zoomed get_page_preview images.";
interface TesseractWorker { recognize(image: Buffer, options: object, output: object): Promise<{ data: { blocks: Block[] | null } }>; setParameters(params: Record<string, string>): Promise<unknown>; terminate(): Promise<unknown>; worker?: { on(event: string, fn: (...args: unknown[]) => void): void } }
interface Block { paragraphs: { lines: { words: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] }

export class Ocr {
  constructor(private readonly cfg: Config["ocr"], private readonly timeoutMs: number) {}
  // Before pages are rendered for OCR, so a missing language data file fails before that work.
  ready() { if (!this.cfg.data) throw new ToolError(MISSING_DATA); }
  session() { return new OcrSession(this.cfg, this.timeoutMs); }
}
export class OcrSession {
  private worker: Promise<TesseractWorker> | null = null;
  constructor(private readonly cfg: Config["ocr"], private readonly timeoutMs: number) {}
  private start(): Promise<TesseractWorker> {
    const { data, worker: workerPath, core } = this.cfg;
    if (!data) throw new ToolError(MISSING_DATA);
    return this.worker ??= (async () => {
      const { createWorker, OEM } = await import("tesseract.js");
      // langPath is a local folder: tesseract.js reads eng.traineddata.gz from it and never fetches or caches.
      const pending = createWorker("eng", OEM.LSTM_ONLY, { workerPath, corePath: core, langPath: data, gzip: true, cacheMethod: "none", workerBlobURL: false, logger: () => undefined, errorHandler: () => undefined }) as unknown as Promise<TesseractWorker>;
      const worker = await this.limited(pending, "Starting OCR", () => void pending.then((w) => w.terminate(), () => undefined));
      worker.worker?.on("error", () => undefined); // a crashed thread fails its job (by timeout), never the server
      return worker;
    })();
  }
  // Words in one image (PNG or JPEG bytes) rendered or drawn at dpi, in its pixels.
  async read(image: Buffer, dpi: number, layout: OcrLayout, label: string): Promise<OcrWord[]> {
    const worker = await this.start();
    await worker.setParameters({ tessedit_pageseg_mode: layout === "page" ? "3" : "11", user_defined_dpi: String(Math.round(dpi)) });
    const { data } = await this.limited(worker.recognize(image, {}, { blocks: true, text: false }), `OCR of ${label}`, () => void this.close());
    const words: OcrWord[] = [];
    let line = 0;
    for (const block of data.blocks ?? []) for (const paragraph of block.paragraphs) for (const l of paragraph.lines) {
      const found = l.words.filter((w) => w.text.trim());
      for (const w of found) {
        const confidence = Math.round(w.confidence * 10) / 10;
        words.push({ text: w.text.trim(), x: w.bbox.x0, y: w.bbox.y0, width: w.bbox.x1 - w.bbox.x0, height: w.bbox.y1 - w.bbox.y0, confidence, line, ...confidence < LOW_CONFIDENCE ? { low_confidence: true as const } : {} });
      }
      if (found.length) line++;
    }
    return words;
  }
  async close() {
    const worker = this.worker;
    this.worker = null;
    if (worker) await worker.then((w) => w.terminate(), () => undefined);
  }
  private async limited<T>(work: Promise<T>, what: string, onTimeout: () => void): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { onTimeout(); reject(new ToolError(`${what} exceeded the ${Math.round(this.timeoutMs / 1000)} s time limit.`)); }, this.timeoutMs); });
    try { return await Promise.race([work, timeout]); }
    catch (e) { throw e instanceof ToolError ? e : new ToolError(`${what} failed: ${String((e as Error)?.message ?? e).slice(0, 300)}`); }
    finally { clearTimeout(timer); }
  }
}
// The DPI a page of this size in points is rendered at for OCR.
export const ocrDpi = (width: number, height: number) => Math.max(50, Math.min(OCR_DPI, Math.floor(MAX_OCR_SIDE * 72 / Math.max(width, height, 1))));
// Recognized words as text: one line per line, words joined by spaces.
export function ocrText(words: OcrWord[]): string {
  const lines = new Map<number, string[]>();
  for (const w of words) lines.set(w.line, [...lines.get(w.line) ?? [], w.text]);
  return [...lines.values()].map((l) => l.join(" ")).join("\n");
}
export function meanConfidence(words: OcrWord[]) { return words.length ? Math.round(words.reduce((s, w) => s + w.confidence, 0) / words.length * 10) / 10 : null; }
