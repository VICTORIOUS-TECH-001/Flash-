// pdf.js ships the worker entry without a declaration file. The Worker installs the
// module namespace on globalThis so pdf.js can use its in-thread fake worker.
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
