// Load the Account fixture before modules that depend on its platform boundaries.
import { type SyncAccountChangeWakeSchedulingHarness, accountChangeWake, changesResponse, domainHttp, jsonResponse, restoreTestAccount } from './accountChangeCatchUpTestFixture';
import { describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import React from 'react';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

describe('sync AccountChange catch-up projection · Follow demand', () => {
    it('keeps Follow and private-rule reads at zero for 1,000 unrelated Account arrivals, then refreshes a real Follow change', async () => {
        await restoreTestAccount({ followingEnabled: true });
        const { sync } = await import('./syncEngine');
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { InboxExecutionRunSourceBoundary, useInboxExecutionRunSource } = await import('@/hooks/inbox/useInboxExecutionRunSource');
        const { useSessionAutoFollowPreferences } = await import('@/components/sessions/follow/useSessionAutoFollowPreferences');
        const { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } = await import('@happier-dev/protocol/sessions/follow/changes');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const { publishHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const serverId = getActiveServerAccountScope()!.serverId;
        const reads = { follows: 0, rules: 0, preferences: 0 };
        const preferencesPath = resolveSessionFollowActionRequest('follow.preferences.get', {}).path;
        let assigned = true;
        domainHttp.mockImplementation(async ({ url }) => {
            const path = new URL(url).pathname;
            if (path === '/v1/auth/ping') return jsonResponse({});
            if (path === '/v2/account/session-follows') { reads.follows++; return jsonResponse({ follows: [] }); }
            if (path === '/v2/account/session-follow-rules') { reads.rules++; return jsonResponse({ rules: [] }); }
            if (path === preferencesPath) {
                reads.preferences++;
                return jsonResponse({ assigned, direct: false, team: false, group: false });
            }
            return Response.json({}, { status: 404 });
        });
        const hook = await renderHook(() => ({ runs: useInboxExecutionRunSource(), preferences: useSessionAutoFollowPreferences(serverId) }),
            { wrapper: ({ children }) => React.createElement(InboxExecutionRunSourceBoundary, { children }) });
        const releaseChanges = createDeferred<void>();
        const changesStarted = createDeferred<void>();
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().runs).toMatchObject({ loading: false, failed: false });
                expect(hook.getCurrent().preferences.displayed?.assigned).toBe(true);
            });
            const baseline = { ...reads };
            expect(baseline).toEqual({ follows: 1, rules: 0, preferences: 1 });
            changesResponse.mockResolvedValue({ changes: [], nextCursor: 1 }).mockImplementationOnce(async () => {
                changesStarted.resolve(); await releaseChanges.promise;
                return { changes: [{ cursor: 1, kind: 'machine', entityId: 'unrelated-machine', changedAt: 1, hint: null }], nextCursor: 1 };
            });
            await act(async () => runtime.handleUpdate(accountChangeWake('unrelated-first')));
            await waitForHomeGovernance(() => expect(changesResponse).toHaveBeenCalled());
            await changesStarted.promise;
            await act(async () => {
                for (let index = 1; index < 1_000; index++) await runtime.handleUpdate(accountChangeWake(`unrelated-${index}`));
            });
            expect(reads).toEqual(baseline);
            releaseChanges.resolve();
            await waitForHomeGovernance(() => expect(runtime.resumeInFlight).toBeNull());
            expect(reads).toEqual(baseline);

            assigned = false;
            changesResponse.mockResolvedValue({ changes: [], nextCursor: 2 }).mockResolvedValueOnce({ changes: [{
                cursor: 2, kind: 'account', entityId: ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID,
                changedAt: 2, hint: null,
            }], nextCursor: 2 });
            await act(async () => runtime.handleUpdate(accountChangeWake('follow-mutated')));
            await waitForHomeGovernance(() => {
                expect(runtime.resumeInFlight).toBeNull();
                expect(hook.getCurrent().runs).toMatchObject({ loading: false, failed: false });
                expect(hook.getCurrent().preferences.displayed?.assigned).toBe(false);
            });
            expect(reads).toEqual({ follows: baseline.follows + 1, rules: baseline.rules, preferences: baseline.preferences + 1 });

            // A truly unqualified or reconnect wake is not an unrelated fact.
            for (const detail of [{}, { source: 'connected' as const }]) {
                const before = { ...reads };
                await act(async () => publishHomeAccountChange(serverId, undefined, detail));
                await waitForHomeGovernance(() => expect(reads).toEqual({ follows: before.follows + 1,
                    rules: before.rules, preferences: before.preferences + 1 }));
                await waitForHomeGovernance(() => expect(hook.getCurrent().runs.loading).toBe(false));
            }
            // Another Session being shared changes neither the person's Follows nor their preferences.
            const beforeShare = { ...reads };
            await act(async () => publishHomeAccountChange(serverId, undefined, { changeKinds: ['share'] }));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            expect(reads).toEqual(beforeShare);
            const beforeRetirement = { ...reads };
            const { storage } = await import('./domains/state/storage');
            await act(async () => storage.getState().clearProfileScope());
            await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
            expect(hook.getCurrent().runs.entries).toEqual([]);
            expect(hook.getCurrent().preferences.displayed).toBeNull();
            expect(reads).toEqual(beforeRetirement);
        } finally {
            releaseChanges.resolve(); await runtime.resumeInFlight; await hook.unmount();
        }
    });
});
