import { afterEach, describe, expect, it, vi } from 'vitest';
import { REQUESTER_MACHINE_NOTICE_PREFIX } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { SCM_REVIEWED_MARKS_KV_PREFIX } from '@happier-dev/protocol/scm/reviewedMarks';
import { USAGE_COACH_SUPPRESSIONS_KV_KEY } from '@happier-dev/protocol/usage/coach/coachActions';
import { buildUsageSourceDismissalsKvKey } from '@happier-dev/protocol/usage/usageSources';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => { await disposeHome?.(); disposeHome = undefined; });

type WakeHarness = {
    handleUpdate: (update: unknown) => Promise<void>;
    changesCursor: number;
};

describe('syncEngine KV account-change wake suppression (B1 Root 2)', () => {
    it('suppresses redundant GET /v2/changes on already-pushed workspace KV updates without dropping unseen, non-workspace, or mixed wakes', async () => {
        const accountId = 'kv-wake-suppression';
        const requests: string[] = [];
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const restored = await restoreServerAccountForTest({
            serverUrl: 'https://kv-wake-suppression.test',
            accountId,
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (input, init) => {
                const path = new URL(String(input)).pathname;
                requests.push(path);
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                if (path === '/v2/cursor') return Response.json({ cursor: 5, changesFloor: 0 });
                if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 5 });
                return createEmptyAccountBootstrapHttpResponse(path, init);
            },
        });
        disposeHome = restored.dispose;
        const { sync } = await import('./syncEngine');
        await sync.awaitBootstrapForegroundAcquisition();
        const runtime = sync as unknown as WakeHarness;
        const durableCursor = runtime.changesCursor;
        const wakes: unknown[] = [];
        const unsubscribe = subscribeHomeAccountChange(event => wakes.push(event));

        try {
            requests.length = 0;

            // 1. Server pushes kv-batch-update for workspace:tabs:v1 at seq=20, followed by account-change wake at seq=20.
            await runtime.handleUpdate({
                id: 'kv-push-20', seq: 20, createdAt: 20,
                body: { t: 'kv-batch-update', changes: [{ key: 'workspace:tabs:v1', value: 'encoded', version: 2 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-20', seq: 20, createdAt: 20,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await new Promise(resolve => setTimeout(resolve, 60));
            expect(requests.filter(path => path === '/v2/changes')).toEqual([]);
            expect(wakes).toEqual([]);
            // Durable history cursor MUST NOT advance past unseen changes!
            expect(runtime.changesCursor).toBe(durableCursor);

            // 2. Unseen KV wake (seq=21 with NO prior kv-batch-update push) MUST trigger GET /v2/changes!
            await runtime.handleUpdate({
                id: 'kv-wake-21', seq: 21, createdAt: 21,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 3. Non-workspace KV batch (e.g., usage.coach or todo.index at seq=22) MUST still trigger GET /v2/changes!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-22', seq: 22, createdAt: 22,
                body: { t: 'kv-batch-update', changes: [{ key: 'todo.index', value: 'encoded', version: 1 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-22', seq: 22, createdAt: 22,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 4. Mixed changeKinds (['kv', 'account']) at seq=23 MUST NOT be suppressed even if kv-batch-update ran at seq=23!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-23', seq: 23, createdAt: 23,
                body: { t: 'kv-batch-update', changes: [{ key: 'workspace:tabs:v1', value: 'encoded', version: 3 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-23', seq: 23, createdAt: 23,
                body: { t: 'account-change', changeKinds: ['kv', 'account'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 5. Feed-only workspace keys (usage-coach suppressions) MUST still trigger GET /v2/changes!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-24', seq: 24, createdAt: 24,
                body: { t: 'kv-batch-update', changes: [{ key: USAGE_COACH_SUPPRESSIONS_KV_KEY, value: 'encoded', version: 1 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-24', seq: 24, createdAt: 24,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 6. Unknown future workspace:* keys MUST still trigger GET /v2/changes!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-25', seq: 25, createdAt: 25,
                body: { t: 'kv-batch-update', changes: [{ key: 'workspace:future-key', value: 'encoded', version: 1 }] },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-25', seq: 25, createdAt: 25,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 7. Partially malformed batch where readChanges drops an entry MUST still trigger GET /v2/changes!
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-26', seq: 26, createdAt: 26,
                body: {
                    t: 'kv-batch-update',
                    changes: [
                        { key: 'workspace:tabs:v1', value: 'encoded', version: 4 },
                        { key: USAGE_COACH_SUPPRESSIONS_KV_KEY, value: 123, version: 'bad' },
                    ],
                },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-26', seq: 26, createdAt: 26,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await waitForHomeGovernance(() => expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1));

            // 8. Explicitly allow-listed push-delivered workspace KV prefixes suppress redundant GET /v2/changes.
            requests.length = 0;
            await runtime.handleUpdate({
                id: 'kv-push-27', seq: 27, createdAt: 27,
                body: {
                    t: 'kv-batch-update',
                    changes: [
                        { key: 'workspace:handoff-tabs:v1:dev-1:win-1', value: 'encoded', version: 1 },
                        { key: `${REQUESTER_MACHINE_NOTICE_PREFIX}machine-1`, value: 'encoded', version: 1 },
                        { key: `${SCM_REVIEWED_MARKS_KV_PREFIX}scope-1`, value: 'encoded', version: 1 },
                        { key: buildUsageSourceDismissalsKvKey('machine-1'), value: 'encoded', version: 1 },
                    ],
                },
            });
            await runtime.handleUpdate({
                id: 'kv-wake-27', seq: 27, createdAt: 27,
                body: { t: 'account-change', changeKinds: ['kv'], entityIds: ['self'] },
            });
            await new Promise(resolve => setTimeout(resolve, 60));
            expect(requests.filter(path => path === '/v2/changes')).toEqual([]);
        } finally {
            unsubscribe();
        }
    });
});
