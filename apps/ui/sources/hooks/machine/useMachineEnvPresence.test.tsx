import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderHook } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { PreviewEnvResponse } from '@/sync/ops/machines';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const REQUIRED_KEYS = ['OPENAI_API_KEY'];
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const presenceByOrigin = new Map<string, boolean>();
let heldPreview: ReturnType<typeof createDeferred<void>> | undefined;
let heldSignal: AbortSignal | undefined;
installSessionActionRpcBoundary(async (request, context) => {
    if (!request.method.endsWith('preview-env')) return {};
    if (!context.serverUrl) throw new Error('The scoped RPC boundary must identify its Home');
    const origin = new URL(context.serverUrl).origin;
    if (origin === originB && heldPreview) {
        heldSignal = context.signal;
        await heldPreview.promise;
    }
    const isSet = presenceByOrigin.get(origin) ?? false;
    return {
        policy: 'redacted',
        values: { OPENAI_API_KEY: { value: null, isSet, isSensitive: true,
            isForcedSensitive: true, sensitivitySource: 'forced', display: isSet ? 'redacted' : 'unset' } },
    } satisfies PreviewEnvResponse;
});

await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { invalidateMachineEnvPresence, useMachineEnvPresence } = await import('./useMachineEnvPresence');

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let serverA: string;
let serverB: string;
const originA = 'https://presence-a.test';
const originB = 'https://presence-b.test';

async function readPresence(serverId: string, isSet: boolean) {
    const hook = await renderHook(() => useMachineEnvPresence('m1', REQUIRED_KEYS, { ttlMs: 60_000, serverId }));
    try {
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
            isLoading: false, isPreviewEnvSupported: true,
            meta: { OPENAI_API_KEY: { isSet, display: isSet ? 'redacted' : 'unset' } },
            refreshedAt: expect.any(Number),
        }));
    } finally { await hook.unmount(); }
}

describe('useMachineEnvPresence', () => {
    beforeEach(async () => {
        invalidateMachineEnvPresence();
        presenceByOrigin.set(originA, true);
        presenceByOrigin.set(originB, false);
        serverA = await homes.addHome({ name: 'Presence A', serverUrl: originA, accountId: 'account-a' });
        serverB = await homes.addHome({ name: 'Presence B', serverUrl: originB, accountId: 'account-b' });
        homes.answer(serverA, '/v1/machines/m1', { body: { machine: createPlainMachineRowFixture({ id: 'm1', accountId: 'account-a' }) } });
        homes.answer(serverB, '/v1/machines/m1', { body: { machine: createPlainMachineRowFixture({ id: 'm1', accountId: 'account-b' }) } });
        account = await restoreServerAccountForTest({ serverUrl: originB, accountId: 'account-b', request: homes.request });
        installHomeGovernanceBoundaries(homes);
    });

    afterEach(async () => {
        (await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool')).serverScopedRpcSocketPool.resetForTests();
        (await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool')).resetScopedMachineTransportCacheForTests();
        await account?.dispose();
        account = undefined;
        await homes.reset();
        invalidateMachineEnvPresence();
        presenceByOrigin.clear();
        heldSignal = undefined;
        vi.restoreAllMocks();
    });

    it('withdraws the old Home’s credential presence while a different Home answers for the same Machine id', async () => {
        const hook = await renderHook((serverId: string) => useMachineEnvPresence('m1', REQUIRED_KEYS, { serverId }),
            { initialProps: serverA });
        heldPreview = createDeferred<void>();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().meta.OPENAI_API_KEY?.isSet).toBe(true));
            await hook.rerender(serverB);
            await vi.waitFor(() => expect(hook.getCurrent().isLoading).toBe(true));
            const pending = hook.getCurrent();
            heldPreview.resolve();
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
                isLoading: false, isPreviewEnvSupported: true, meta: { OPENAI_API_KEY: { isSet: false } },
            }));
            expect(pending).toMatchObject({ isPreviewEnvSupported: false, refreshedAt: null });
            expect(pending.meta.OPENAI_API_KEY).toBeUndefined();
        } finally {
            heldPreview.resolve();
            heldPreview = undefined;
            await hook.unmount();
        }
    });

    it('withdraws the full preview on a Home change and ignores the superseded Home reply', async () => {
        const { useEnvironmentVariables } = await import('../server/useEnvironmentVariables');
        const hook = await renderHook((serverId: string) => useEnvironmentVariables('m1', REQUIRED_KEYS, { serverId }),
            { initialProps: serverA });
        heldPreview = createDeferred<void>();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().meta.OPENAI_API_KEY?.isSet).toBe(true));
            await hook.rerender(serverB);
            await vi.waitFor(() => expect(heldSignal).toBeDefined());
            const pending = hook.getCurrent();

            await hook.rerender(serverA);
            await vi.waitFor(() => {
                expect(heldSignal?.aborted).toBe(true);
                expect(hook.getCurrent().meta.OPENAI_API_KEY?.isSet).toBe(true);
            });
            heldPreview.resolve();
            await flushHookEffects();
            expect(hook.getCurrent()).toMatchObject({ isLoading: false, meta: { OPENAI_API_KEY: { isSet: true } } });
            expect(pending).toEqual({ variables: {}, meta: {}, policy: null, isLoading: true, isPreviewEnvSupported: false });
        } finally {
            heldPreview.resolve();
            heldPreview = undefined;
            await hook.unmount();
        }
    });

    it('refreshes every Home cache entry for a Machine when invalidating by Machine id', async () => {
        await readPresence(serverA, true);
        await readPresence(serverB, false);
        presenceByOrigin.set(originA, false);
        presenceByOrigin.set(originB, true);

        invalidateMachineEnvPresence({ machineId: 'm1' });

        await readPresence(serverA, false);
        await readPresence(serverB, true);
    });

    it('refreshes only the invalidated Home while retaining another Home cache entry', async () => {
        await readPresence(serverA, true);
        await readPresence(serverB, false);
        presenceByOrigin.set(originA, false);
        presenceByOrigin.set(originB, true);

        invalidateMachineEnvPresence({ machineId: 'm1', serverId: serverA });

        await readPresence(serverB, false);
        await readPresence(serverA, false);
    });
});
