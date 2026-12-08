import { expect, it, vi } from 'vitest';
import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import { loadSyncSingletonForTests } from './syncSingletonLoader';

await import('@/sync/syncEngine');

it('releases the previous Sync runtime when Vitest reloads the fixture', async () => {
    const { createRequire } = getVitestNodeBuiltin<typeof import('node:module')>('node:module');
    const nodeRequire = createRequire(import.meta.url);
    const syncPath = nodeRequire.resolve('../../../sync/sync.ts');
    const first = await loadSyncSingletonForTests();
    let second: typeof first | undefined;
    try {
        const firstRuntime: unknown = nodeRequire(syncPath);
        vi.resetModules();
        const reloaded = await import('./syncSingletonLoader');
        second = await reloaded.loadSyncSingletonForTests();
        const nextRuntime = await import('@/sync/sync');
        expect(nextRuntime).not.toBe(firstRuntime);
        first.dispose();
        expect(nodeRequire(syncPath)).toBe(nextRuntime);

        second.dispose();
        expect(Object.hasOwn(nodeRequire.cache, syncPath)).toBe(false);
    } finally {
        second?.dispose();
        first.dispose();
    }
});
