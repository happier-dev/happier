import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { BIREFNET_LITE_MODEL_PACK_ID } from '@happier-dev/protocol/modelPacks/catalog';
import { parseModelPackManifest } from '@happier-dev/protocol/modelPacks/manifest';
import { BACKGROUND_REMOVAL_TRANSFORMERS_LAYOUT_V1 } from '@happier-dev/protocol/modelPacks/artifactRolesV1';
import { createVoiceInferenceWorkerLifecycle } from '@/daemon/voiceInference/voiceInferenceWorker.lifecycle';
import type { VoiceInferenceRuntime } from '@/daemon/voiceInference/voiceInferenceRuntimeTypes';
import { createLocalInferenceService } from './createLocalInferenceService';
import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import { resolveInstalledOptionalRuntime } from '@/packagedRuntime/installables/optionalRuntimes';

export const BACKGROUND_REMOVAL_INPUT_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
export const BACKGROUND_REMOVAL_OUTPUT_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DQAAAEgQGALFXOsAAAAABJRU5ErkJggg==', 'base64');

/**
 * HTTP model publication + third-party inference engine are the only substituted
 * boundaries. The lifecycle fetches/verifies/materializes the model itself. The
 * service still resolves/ensures its optional runtime through the real owner.
 * Fixture model bytes implement the injected engine's contract, not ONNX: this
 * proves cancellation/persistence, not neural-network accuracy or native loading.
 * The executor's normal source preparation supplies the installed ML dependency.
 */
export async function createHeldBackgroundRemovalBoundary() {
    // Fail fixture preparation explicitly instead of reaching a release download.
    // The real service still calls ensureOptionalRuntime at actual invocation.
    if (!await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.LOCAL_EMBEDDINGS)) {
        throw new Error('fixture_requires_prepared_local_embeddings_runtime');
    }
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<void>();
    let executionSignal: AbortSignal | undefined;
    const files = new Map<string, Buffer>([
        [BACKGROUND_REMOVAL_TRANSFORMERS_LAYOUT_V1.model, Buffer.from('external-engine-fixture-model')],
        [BACKGROUND_REMOVAL_TRANSFORMERS_LAYOUT_V1.config, Buffer.from('{}')],
        [BACKGROUND_REMOVAL_TRANSFORMERS_LAYOUT_V1.processor, Buffer.from('{}')],
    ]);
    const server = createServer((request, response) => {
        if (request.url === '/manifest.json') {
            response.setHeader('content-type', 'application/json');
            response.end(JSON.stringify({ packId: BIREFNET_LITE_MODEL_PACK_ID, kind: 'transformers_onnx',
                task: 'background-removal', model: 'birefnet-lite-512', version: 'cancel-fixture-1',
                files: [...files].map(([path, bytes]) => ({ path,
                    url: `http://127.0.0.1:${port}/${path}`, sizeBytes: bytes.length,
                    sha256: createHash('sha256').update(bytes).digest('hex') })) }));
            return;
        }
        const bytes = files.get((request.url ?? '').slice(1));
        response.writeHead(bytes ? 200 : 404, bytes ? { 'content-length': bytes.length } : {});
        response.end(bytes);
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing model HTTP port');
    const port = address.port;
    const engine: VoiceInferenceRuntime = {
        // These are external engine methods, not replacements of worker/service logic.
        async synthesizeTts() { throw new Error('Unexpected speech request'); },
        async transcribeAudio() { throw new Error('Unexpected speech request'); },
        async warmModel({ packDir, manifest }) {
            for (const file of manifest.files) await readFile(join(packDir, file.path));
        },
        async runBackgroundRemoval({ inputPath, outputPath, signal }) {
            executionSignal = signal;
            const bytes = await readFile(inputPath);
            if (!bytes.equals(BACKGROUND_REMOVAL_INPUT_PNG)) throw new Error('Unexpected model input bytes');
            entered.resolve();
            const aborted = Promise.withResolvers<void>();
            const onAbort = () => aborted.resolve();
            if (signal.aborted) onAbort();
            else signal.addEventListener('abort', onAbort, { once: true });
            try {
                await Promise.race([release.promise, aborted.promise]);
                signal.throwIfAborted();
                await writeFile(outputPath, BACKGROUND_REMOVAL_OUTPUT_PNG);
            } finally { signal.removeEventListener('abort', onAbort); exited.resolve(); }
        },
    };
    const worker = createVoiceInferenceWorkerLifecycle({ visionRuntime: engine,
        installerOps: { async fetchManifest({ signal }) {
            const response = await fetch(`http://127.0.0.1:${port}/manifest.json`, { signal });
            if (!response.ok) throw new Error('Fixture model manifest publication failed');
            return parseModelPackManifest(await response.json());
        } },
        // The injected external engine owns these fixture bytes, as in the
        // worker's existing explicit-runtime fixtures; all installer checks stay real.
        enforceCatalogRuntimeManifest: false });
    return { worker, service: createLocalInferenceService(() => worker), entered: entered.promise,
        exited: exited.promise, release: () => release.resolve(), signal: () => executionSignal,
        async dispose() {
            release.resolve();
            try { await worker.stop(); }
            finally {
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
        } };
}
