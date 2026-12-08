import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';

import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import * as homeAccountChange from '@/sync/runtime/orchestration/homeAccountChange';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await import('@/sync/ops/actions/defaultActionExecutor');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { retainMachinePresets } = await import('./machinePresetsResource');

describe('machinePresetsResource Home account-change subscription consolidation', () => {
    beforeEach(async () => {
        standardCleanup();
        await harness.reset();
    });

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
    });

    it('registers 1 live Home subscription (not 2) while active, preserves demand and retained-only invalidation, and retries failed reads on reconnect', async () => {
        const homeA = await harness.addHome({
            name: 'Home A',
            serverUrl: 'https://presets-sub-a.example',
            serverIdentityId: 'srv_presets_a',
            accountId: 'owner-a',
            currentAccount: true,
        });
        const homeB = await harness.addHome({
            name: 'Home B',
            serverUrl: 'https://presets-sub-b.example',
            serverIdentityId: 'srv_presets_b',
            accountId: 'owner-b',
            currentAccount: false,
        });
        harness.answer(homeA, '/v1/machines/presets/list', { body: { kind: 'count', count: 1 } });
        harness.answer(homeB, '/v1/machines/presets/list', { body: { kind: 'count', count: 2 } });

        const scopeA = await renderHook(() => useServerCredentialAccountScopeBinding(homeA));
        const scopeB = await renderHook(() => useServerCredentialAccountScopeBinding(homeB));
        await waitForHomeGovernance(() => {
            expect(scopeA.getCurrent().binding?.isCurrent()).toBe(true);
            expect(scopeB.getCurrent().binding?.isCurrent()).toBe(true);
        });

        let activeSubscriptions = 0;
        const originalSubscribe = homeAccountChange.subscribeHomeAccountChange;
        const subscribeSpy = vi.spyOn(homeAccountChange, 'subscribeHomeAccountChange').mockImplementation((observer, options) => {
            activeSubscriptions += 1;
            const release = originalSubscribe(observer, options);
            let released = false;
            return () => {
                if (released) return;
                released = true;
                activeSubscriptions -= 1;
                release();
            };
        });

        const releaseA = retainMachinePresets(scopeA.getCurrent().binding!, 'srv_presets_a', undefined, { projection: 'count' });
        try {
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(1));
            // Only ONE subscription should be active when all entries belong to demanded Homes.
            expect(activeSubscriptions).toBe(1);
            expect(homeAccountChange.getHomeAccountChangeDemandedServerIds()).toContain(
                'srv_presets_a',
            );

            // Preset change wakes and refreshes once.
            await act(async () => {
                homeAccountChange.publishHomeAccountChange(homeA, [MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                    feedPageConsumed: true,
                    changeKinds: ['account'],
                });
            });
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(2));

            // Settled reconnect stays quiet.
            await act(async () => {
                homeAccountChange.publishHomeAccountChange(homeA, undefined, { source: 'connected', changesCatchUp: true });
            });
            await flushHookEffects();
            expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(2);

            // Failed read retries on reconnect.
            harness.answer(homeA, '/v1/machines/presets/list', { status: 503, body: { error: 'unavailable' } });
            await act(async () => {
                homeAccountChange.publishHomeAccountChange(homeA, [MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                    feedPageConsumed: true,
                    changeKinds: ['account'],
                });
            });
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(3));
            await flushHookEffects();
            harness.answer(homeA, '/v1/machines/presets/list', { body: { kind: 'count', count: 3 } });
            await act(async () => {
                homeAccountChange.publishHomeAccountChange(homeA, undefined, { source: 'connected', changesCatchUp: true });
            });
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(4));

            // Retain Home B, then release Home B so it is retained-only (not demanded) while Home A stays active.
            const releaseB = retainMachinePresets(scopeB.getCurrent().binding!, 'srv_presets_b', undefined, { projection: 'count' });
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(5));
            expect(activeSubscriptions).toBe(1);
            releaseB();
            // Home B must no longer be demanded after release; Home A remains demanded.
            expect(homeAccountChange.getHomeAccountChangeDemandedServerIds()).toContain('srv_presets_a');
            expect(homeAccountChange.getHomeAccountChangeDemandedServerIds()).not.toContain('srv_presets_b');

            // Retained Home B still hears invalidation on an existing connection (marks stale for next open).
            await act(async () => {
                homeAccountChange.publishHomeAccountChange(homeB, [MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                    feedPageConsumed: true,
                    changeKinds: ['account'],
                });
            });
            await flushHookEffects();
            // No background fetch for idle Home B.
            expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(5);
            // Re-acquiring Home B reloads because retained invalidation marked it stale.
            const reopenB = retainMachinePresets(scopeB.getCurrent().binding!, 'srv_presets_b', undefined, { projection: 'count' });
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(6));
            expect(activeSubscriptions).toBe(1);
            reopenB();
        } finally {
            releaseA();
            subscribeSpy.mockRestore();
            await scopeA.unmount();
            await scopeB.unmount();
        }
    });
});
