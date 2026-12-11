import { installShikiWorker, type ShikiWorkerPort } from './shikiWorkerRuntime';

// This module is a dedicated public Worker entry (`public/happier-shiki-worker.js`).
// Keep the worker DOM boundary local instead of adding WebWorker libs to the app.
installShikiWorker(globalThis as unknown as ShikiWorkerPort);
