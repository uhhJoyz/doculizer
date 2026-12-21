// The OCR worker thread: tesseract.js's own worker script, with its wasm core
// loaded from the folder Doculizer passes as corePath (the package's tesseract/
// folder) and its English data read from local files only. fetch is refused, so
// OCR never touches the network. Bundled as server/ocr-worker.mjs.
import { createRequire } from "node:module";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import { relaxedSimd, simd } from "wasm-feature-detect";
import worker from "tesseract.js/src/worker-script/index.js";
import gunzip from "tesseract.js/src/worker-script/node/gunzip.js";
import cache from "tesseract.js/src/worker-script/node/cache.js";

// The server's stdout carries the MCP stream: whatever the core prints goes to stderr.
console.log = console.info = console.debug = console.error;
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
// A failure outside a job ends this thread, never the server; the caller's timeout reports it.
process.on("uncaughtException", (e) => { console.error(`OCR worker failed: ${e instanceof Error ? e.message : e}`); process.exit(1); });

const load = createRequire(import.meta.url);
let core: unknown = null;
// The LSTM-only core tesseract.js itself would pick for this CPU.
async function getCore(_lstmOnly: boolean, corePath: string) {
  const file = join(corePath, `tesseract-core-${await relaxedSimd() ? "relaxedsimd-lstm" : await simd() ? "simd-lstm" : "lstm"}.js`);
  core ??= load(file);
  if (typeof core !== "function") throw new Error(`the OCR engine in ${file} did not load; reinstall the plugin`);
  return core;
}
worker.setAdapter({ getCore, gunzip, ...cache, fetch: async () => { throw new Error("OCR reads only the bundled language data; nothing is downloaded."); } });
parentPort!.on("message", (packet: unknown) => worker.dispatchHandlers(packet, (message: unknown) => parentPort!.postMessage(message)));
