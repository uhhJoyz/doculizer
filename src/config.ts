import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The bundled server runs from <root>/server and sources from <root>/src, so the
// package root holding tools/ and fonts/ is one level up in both cases.
export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface Config {
  dataDir: string; imageDir: string; outputDir: string; typst: string; wordcraft: string; vectorcraft: string; qpdf: string; fontPaths: string[];
  typstPackages: string | null; pdfjsData: string;
  // OCR (tesseract.js): its worker thread script, the folder holding its wasm
  // core, and the folder holding eng.traineddata.gz (null: OCR unavailable).
  ocr: { worker: string; core: string; data: string | null };
  ttlMs: number; maxDocuments: number; maxPages: number; dpi: number;
  concurrency: number; timeoutMs: number;
}
// A stable per-user location outside the plugin install, which is replaced on update.
function defaultDataDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string) {
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Doculizer");
  if (platform === "darwin") return join(home, "Library", "Application Support", "Doculizer");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "doculizer");
}
export function config(env: NodeJS.ProcessEnv = process.env, root = packageRoot, platform = process.platform): Config {
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
    return value;
  };
  const home = homedir(), exe = platform === "win32" ? ".exe" : "";
  // An explicit override wins, then the binary bundled in this package, then PATH.
  const binary = (override: string | undefined, name: string, folder = "") => {
    if (override) return /[/\\]/.test(override) ? resolve(override) : override;
    const bundled = join(root, "tools", folder, name + exe);
    return existsSync(bundled) ? bundled : name;
  };
  const fonts = join(root, "fonts"), packages = join(root, "typst-packages"), dataDir = resolve(env.DATA_DIR || defaultDataDir(env, platform, home));
  // The package holds the OCR worker bundled beside the server, its wasm core in
  // tesseract/ and the English data in tessdata/; from source, the npm packages and
  // the worker's TypeScript, with the data from DOCULIZER_TESSDATA.
  const tesseract = join(root, "tesseract"), packaged = existsSync(join(root, "server", "ocr-worker.mjs"));
  const tessdata = env.DOCULIZER_TESSDATA ? resolve(env.DOCULIZER_TESSDATA) : existsSync(join(root, "tessdata", "eng.traineddata.gz")) ? join(root, "tessdata") : null;
  return {
    // VectorCraft may read and write only the image folder; documents may place images from anywhere.
    dataDir, imageDir: join(dataDir, "images"),
    outputDir: resolve(env.DOCULIZER_OUTPUT_DIR || join(home, "Documents", "Doculizer")),
    typst: binary(env.TYPST_BIN, "typst"), wordcraft: binary(env.WORDCRAFT_BIN, "wordcraft-cli"),
    vectorcraft: binary(env.VECTORCRAFT_BIN, "vectorcraft-cli"),
    // qpdf's release keeps its libraries in ../lib beside bin/, so it has a folder of its own.
    qpdf: binary(env.QPDF_BIN, "qpdf", join("qpdf", "bin")),
    ocr: {
      worker: packaged ? join(root, "server", "ocr-worker.mjs") : join(root, "src", "ocr-worker.ts"),
      core: existsSync(tesseract) ? tesseract : join(root, "node_modules", "tesseract.js-core"), data: tessdata,
    },
    fontPaths: existsSync(fonts) ? [fonts] : [],
    // Vetted Typst packages bundled with the plugin; Typst never downloads any.
    typstPackages: env.DOCULIZER_TYPST_PACKAGES ? resolve(env.DOCULIZER_TYPST_PACKAGES) : existsSync(packages) ? packages : null,
    // pdf.js font, CMap, ICC and wasm data: copied into the package, else the npm package's own.
    pdfjsData: existsSync(join(root, "pdfjs")) ? join(root, "pdfjs") : join(root, "node_modules", "pdfjs-dist"),
    ttlMs: integer("DOCUMENT_TTL_HOURS", 168, 1, 720) * 3600000,
    maxDocuments: integer("MAX_DOCUMENTS", 100, 1, 10000), maxPages: integer("MAX_PAGES", 20, 1, 50),
    dpi: integer("RENDER_DPI", 144, 72, 300), concurrency: integer("MAX_CONCURRENT_JOBS", 2, 1, 8),
    timeoutMs: integer("PROCESS_TIMEOUT_MS", 60000, 1000, 180000),
  };
}
