// pdf.js ships no types for its worker module; it is only registered as the
// in-process worker (see pdf.ts).
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
