import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import * as actionSpecs from '@happier-dev/protocol/actions/actionSpecs';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { readOpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationSelectors } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { useActionOperationByRequestId } from '@/sync/domains/actionOperations/useActionOperations';
import { ActionOperationRows } from '@/components/inbox/actionOperations/ActionOperationLedger';
import {
    buildActionSettingsEntries,
    resolveActionSettingsTargetContext,
    type ActionSettingsAvailability,
} from '@/components/settings/actions/buildActionSettingsEntries';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const initialStorageState = storage.getState();

function makeOpenApprovalArtifact(id: string, summary = 'Spawn session'): Extract<DecryptedArtifact, { isDecrypted: true }> {
    const actionId = 'session.spawn_new' as const;
    const actionArgs = { directory: '/tmp/project' };
    const executionOriginV1 = buildApprovalExecutionOriginV1({
        actionId,
        input: actionArgs,
        targetSessionId: null,
        context: {
            surface: 'agent',
            authority: 'account_automation',
            serverId: 'home-1',
            runtimeAccountId: 'acct-1',
            actionRequestId: id,
            actionCaller: { kind: 'host' },
        },
    });
    const request = ApprovalRequestV2Schema.parse({
        v: 2,
        status: 'open',
        createdAtMs: 100,
        updatedAtMs: 100,
        createdBy: { surface: 'agent' },
        requestedSurface: 'agent',
        actionId,
        actionArgs,
        executionOriginV1,
        summary,
    });
    const header = buildApprovalRequestArtifactHeaderV1(request);
    return {
        id,
        header,
        title: header.title ?? null,
        sessions: Array.isArray(header.sessions) ? header.sessions as string[] : undefined,
        draft: typeof header.draft === 'boolean' ? header.draft : undefined,
        body: JSON.stringify(request),
        headerVersion: 1,
        bodyVersion: 1,
        seq: 1,
        createdAt: 100,
        updatedAt: 100,
        isDecrypted: true,
    };
}

describe('W27-H cost contract: core UI Approvals & Actions runtime hotpaths', () => {
    beforeEach(() => {
        storage.setState(initialStorageState, true);
        actionOperationStore.reset();
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialStorageState, true);
        actionOperationStore.reset();
        vi.restoreAllMocks();
    });

    it('caches strict ApprovalRequestV2Schema parsing inside readOpenApprovalInboxEntry per (header, body)', () => {
        const artifact = makeOpenApprovalArtifact('approval-cache-1');
        const parseSpy = vi.spyOn(ApprovalRequestV2Schema, 'safeParse');

        const first = readOpenApprovalInboxEntry(artifact);
        expect(first?.strictReviewRequest?.actionId).toBe('session.spawn_new');

        for (let i = 0; i < 20; i += 1) {
            const repeated = readOpenApprovalInboxEntry(artifact);
            expect(repeated?.strictReviewRequest).toBe(first?.strictReviewRequest);
        }

        // Before fix: 21 calls to ApprovalRequestV2Schema.safeParse.
        // After fix: 1 parse for unchanged (header, body).
        expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(1);

        // Mutating body must invalidate and re-parse cleanly.
        const updated = makeOpenApprovalArtifact('approval-cache-1', 'Updated summary');
        const next = readOpenApprovalInboxEntry(updated);
        expect(next?.strictReviewRequest?.summary).toBe('Updated summary');
    });

    it('narrows ActionOperationRow homeObservation subscription so unrelated Home updates cause 0 re-renders', async () => {
        const homeA = (await upsertServerProfile({ serverUrl: 'https://w27h-a.example.test', name: 'Home A' })).id;
        const homeB = (await upsertServerProfile({ serverUrl: 'https://w27h-b.example.test', name: 'Home B' })).id;
        try {
            const snapshot = ActionOperationSnapshotV1Schema.parse({
                version: 1,
                operationId: 'op-home-a',
                revision: 1,
                actionId: 'session.spawn_new',
                state: 'running',
                scope: { accountId: 'acct-1', machineId: 'machine-a' },
                title: 'Start session',
                createdAt: 1,
                startedAt: 1,
                cancellation: 'supported',
            });
            const operations = [{
                serverId: homeA,
                snapshot,
                observation: 'available' as const,
                isUnavailableProjection: false,
            }];

            const itemRenderSpy = vi.fn();
            const originalGetState = storage.getState;
            expect(originalGetState).toBeDefined();

            // Observe re-renders of ActionOperationRow via onOpenOperation stability + profiler
            let rowCommitCount = 0;
            const onOpen = vi.fn();
            const screen = await renderScreen(
                <React.Profiler id="ledger" onRender={() => { rowCommitCount += 1; }}>
                    <ActionOperationRows operations={operations} onOpenOperation={onOpen} />
                </React.Profiler>,
            );
            expect(screen.findByTestId('inbox.action-operation.op-home-a')).not.toBeNull();
            const baselineCommits = rowCommitCount;

            for (let i = 1; i <= 5; i += 1) {
                await act(async () => {
                    storage.setState((prev) => ({
                        ...prev,
                        concurrentSessionListCacheByServerId: {
                            ...prev.concurrentSessionListCacheByServerId,
                            [homeB]: {
                                ...(prev.concurrentSessionListCacheByServerId[homeB] ?? { sessions: {}, sessionListViewData: null }),
                                listObservation: {
                                    phase: 'refreshing',
                                    lastAttemptAt: 1000 + i,
                                    lastSuccessAt: 900 + i,
                                    lastErrorAt: null,
                                },
                            } as never,
                        },
                    }));
                });
            }

            // Before fix: ActionOperationRow subscribed to useSessionListHomeObservations() (whole map) -> 5 commits.
            // After fix: key-scoped selector for homeA -> 0 commits on unrelated homeB updates.
            expect(rowCommitCount - baselineCommits).toBe(0);
            expect(itemRenderSpy).toHaveBeenCalledTimes(0);
        } finally {
            await removeServerProfile(homeA);
            await removeServerProfile(homeB);
        }
    });

    it('scopes useActionOperationByRequestId notifications and indexes selectSnapshotByRequestId in O(1)', async () => {
        const selectSpy = vi.spyOn(actionOperationSelectors, 'selectSnapshotByRequestId');

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useActionOperationByRequestId('req-target', 'home-1', 'acct-1');
        });
        expect(hook.getCurrent()).toBeNull();
        const baselineRenders = renders;
        selectSpy.mockClear();

        // Merge 40 unrelated operations on the same Home and Account.
        for (let i = 0; i < 40; i += 1) {
            await act(async () => {
                actionOperationStore.mergeSnapshots({
                    serverId: 'home-1',
                    snapshots: [ActionOperationSnapshotV1Schema.parse({
                        version: 1,
                        operationId: `op-other-${i}`,
                        revision: 1,
                        requestId: `req-other-${i}`,
                        actionId: 'session.spawn_new',
                        state: 'running',
                        scope: { accountId: 'acct-1', machineId: 'machine-1' },
                        title: `Other ${i}`,
                        createdAt: 10 + i,
                        startedAt: 10 + i,
                        cancellation: 'supported',
                    })],
                });
            });
        }

        // Before fix: global actionOperationStore.subscribe woke the hook 40 times (40 selector runs).
        // After fix: subscribeRequest wakes 0 times for unrelated requestIds.
        expect(selectSpy.mock.calls.length).toBe(0);
        expect(renders).toBe(baselineRenders);

        // Matching requestId still delivers immediately.
        await act(async () => {
            actionOperationStore.mergeSnapshots({
                serverId: 'home-1',
                snapshots: [ActionOperationSnapshotV1Schema.parse({
                    version: 1,
                    operationId: 'op-target',
                    revision: 1,
                    requestId: 'req-target',
                    actionId: 'session.spawn_new',
                    state: 'succeeded',
                    scope: { accountId: 'acct-1', machineId: 'machine-1' },
                    title: 'Target',
                    createdAt: 999,
                    startedAt: 999,
                    settledAt: 1000,
                    cancellation: 'supported',
                })],
            });
        });
        expect(hook.getCurrent()?.operationId).toBe('op-target');
    });

    it('avoids JSON.stringify over full resolved option arrays in useInputFieldOptions on re-renders', async () => {
        const staticOptions = Array.from({ length: 150 }, (_, index) => ({
            value: `opt-${index}`,
            label: `Option ${index} with detailed description payload`,
        }));
        const requests = [{
            field: {
                path: 'target',
                options: staticOptions,
            },
            actionId: 'session.spawn_new',
            draftInput: { title: 'hello' },
        }] as const;

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const hook = await renderHook(
            (props: { tick: number }) => useInputFieldOptions({
                requests,
                enabled: true,
                serverId: 'home-1',
                machineId: 'machine-1',
                refreshKey: `k-${props.tick}`,
            }),
            { initialProps: { tick: 0 } },
        );

        stringifySpy.mockClear();
        await hook.rerender({ tick: 1 });
        await hook.rerender({ tick: 2 });

        // Check that no JSON.stringify call serialized the 150-option payload string.
        const serializedOptionsCalls = stringifySpy.mock.calls.filter((call) => {
            try {
                return JSON.stringify(call[0]).includes('Option 149 with detailed description payload');
            } catch {
                return false;
            }
        });
        expect(serializedOptionsCalls.length).toBe(0);
        expect(hook.getCurrent().resolveOptions.pickerContext?.contextKey).toBeTruthy();
    });

    it('avoids scanning listActionSpecs linearly in resolveActionSettingsTargetContext and caches host descriptors', () => {
        const availability: ActionSettingsAvailability = {
            executionRunsEnabled: true,
            memorySearchEnabled: true,
            voiceEnabled: true,
            sessionHandoffEnabled: true,
            voiceShareDeviceInventory: true,
        };
        const settings = { v: 1 as const, actions: {} };

        // Warm once
        const initial = buildActionSettingsEntries({ settings, availability, query: '' });
        expect(initial.length).toBeGreaterThan(0);

        const listSpy = vi.spyOn(actionSpecs, 'listActionSpecs');
        for (const query of ['session', 'spawn', 'git', 'review', 'approval']) {
            buildActionSettingsEntries({ settings, availability, query });
        }
        const ctx = resolveActionSettingsTargetContext('session.spawn_new', 'agent');
        expect(ctx).toBeTruthy();

        const listCalls = listSpy.mock.calls.length;
        listSpy.mockRestore();
        // Before fix: 5 calls from buildActionSettingsEntries + 1 from resolveActionSettingsTargetContext = 6.
        // After fix: 0 calls (memoized host descriptors + findActionSpec O(1) lookup).
        expect(listCalls).toBe(0);
    });
});
