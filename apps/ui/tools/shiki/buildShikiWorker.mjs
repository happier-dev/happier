import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildUiSourceWorker } from '../sourceAsset.mjs';

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function buildShikiWorker({
    uiDirectory = uiDir,
    outputFile = resolve(uiDirectory, 'public/happier-shiki-worker.js'),
    retainLastGreen = false,
} = {}) {
    return buildUiSourceWorker({
        entryPoint: resolve(uiDirectory, 'sources/components/ui/code/highlighting/shiki/shiki.worker.ts'),
        outputFile,
        retainLastGreen,
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    await buildShikiWorker();
}
