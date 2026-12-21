// tesseract.js ships no types for its worker script; src/ocr-worker.ts runs it
// with Doculizer's own adapter.
declare module "tesseract.js/src/worker-script/index.js" {
  const worker: { setAdapter(adapter: Record<string, unknown>): void; dispatchHandlers(packet: unknown, send: (message: unknown) => void): void };
  export default worker;
}
declare module "tesseract.js/src/worker-script/node/gunzip.js" {
  const gunzip: (data: Uint8Array) => Buffer;
  export default gunzip;
}
declare module "tesseract.js/src/worker-script/node/cache.js" {
  const cache: Record<string, (...args: never[]) => Promise<unknown>>;
  export default cache;
}
