import { afterAll } from 'vitest';
import 'fake-indexeddb/auto';
import { installVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';

// File identities belong to Node, not Vite's client asset URL transform.
const { URL: NodeURL } = getVitestNodeBuiltin<typeof import('node:url')>('node:url');

// Node's require cache survives Vitest's module resets. Retire the bridge from
// the same worker before installing another, including across fixture reloads.
const bridgeKey = Symbol.for('happier.vitest.syncSingletonBridge');
type SyncBridgeOwner = { dispose?: () => void };
const worker = globalThis as typeof globalThis & { [bridgeKey]?: SyncBridgeOwner };

function getSyncBridgeOwner(): SyncBridgeOwner {
    if (worker[bridgeKey]) return worker[bridgeKey];
    const owner: SyncBridgeOwner = {};
    worker[bridgeKey] = owner;
    afterAll(() => {
        owner.dispose?.();
        delete worker[bridgeKey];
    });
    return owner;
}

/** Import after installing transport boundaries; return the canonical cache restorer for per-test cleanup. */
export async function loadSyncSingletonForTests(): Promise<Readonly<{ dispose: () => void }>> {
    // No parameter: Vitest reads the first one of a hook such as `beforeAll(loadSyncSingletonForTests)` as fixtures.
    return await loadPreparedSyncSingletonForTests({});
}

export async function loadPreparedSyncSingletonForTests(
    options: Readonly<{ prepareSessionDrafts?: boolean }>,
): Promise<Readonly<{ dispose: () => void }>> {
    if (options.prepareSessionDrafts) {
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
    }
    await import('@/sync/syncEngine');
    // The front-door test boundary loads the Action executor on first use. Load it here, before the test's interaction,
    // so that first load is not charged to the interaction's own waits.
    await import('@/sync/ops/actions/defaultActionExecutor');
    const runtime = await import('@/sync/sync');
    const owner = getSyncBridgeOwner();
    owner.dispose?.();
    const { dispose } = installVitestModuleForNodeRequire(new NodeURL('../../../sync/sync.ts', import.meta.url), runtime);
    owner.dispose = dispose;
    // Before hooks treat returned functions as automatic cleanup; keep existing hook callers inert.
    return { dispose };
}
