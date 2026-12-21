// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, accountChangeWake, changesResponse, domainHttp, jsonResponse, prepareAccountChangeWakeSchedulingHarness, sockets } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

describe('sync AccountChange catch-up projection · Workflow Runs', () => {
    it('settles an exact Run in detail and rail once after held catch-up without reading unrelated wakes', async () => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness();
        const { storage } = await import('./domains/state/storageStore');
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { workflowRunRowFromSummary } = await import('./store/domains/workflowRuns');
        const { useWorkflowRun, useWorkflowRunRows } = await import('./store/hooks');
        const { subscribeVisibleWorkflowRunListInvalidation } = await import('./domains/workflows/workflowRunListInvalidation');
        const { refreshWorkflowRunById } = await import('./engine/workflows/refreshWorkflowRun');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected restored Run Account lifetime');
        const running = createWorkflowRunSummaryFixture({ ownerAccountId: ACCOUNT_ID, origin: { kind: 'direct' } });
        const failed = createWorkflowRunSummaryFixture({ ...running, state: 'failed', revision: 11, workflowCustodyState: 'settled' });
        const response = await createWorkflowRunListStorageFixture({ runs: [failed], definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'confirm', document: { text: 'Continue', references: [], attachments: [] } }],
        }) });
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(running)], lifetime.scope);
        const hook = await renderHook(() => ({ detail: useWorkflowRun(running.id), rail: useWorkflowRunRows([running.id]) }));
        const reads: Promise<void>[] = [];
        const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({ lifetime, runId: running.id,
            isVisibleWindowLoaded: () => true,
            invalidate: ({ summaryCurrent }) => {
                if (!summaryCurrent) reads.push(refreshWorkflowRunById(running.id, { accountLifetime: lifetime, fence: lifetime }));
            },
        });
        let runReads = 0;
        domainHttp.mockImplementation(async ({ url }) => {
            if (new URL(url).pathname === '/v3/automations/runs/workflow-storage') {
                runReads++;
                return jsonResponse(response);
            }
            return Response.json({}, { status: 404 });
        });
        const gate = createDeferred<void>();
        let catchUpRequested = false;
        changesResponse.mockImplementationOnce(async () => {
            catchUpRequested = true;
            await gate.promise;
            return { changes: [{ cursor: 1, changedAt: 1, kind: 'account', entityId: `workflow-run:${running.id}`,
                hint: { revision: 11 } }], nextCursor: 1 };
        });
        try {
            await act(async () => runtime.handleUpdate(accountChangeWake('run-failed')));
            await vi.waitFor(() => expect(catchUpRequested).toBe(true));
            for (let index = 0; index < 100; index++) await runtime.handleUpdate(accountChangeWake(`unrelated-${index}`));
            expect(runReads).toBe(0);
            expect(hook.getCurrent().detail?.summary).toMatchObject({ state: 'running', revision: 1 });
            await act(async () => { gate.resolve(); await runtime.resumeInFlight; await Promise.all(reads); });
            expect(hook.getCurrent().detail?.summary).toMatchObject({ state: 'failed', revision: 11 });
            expect(hook.getCurrent().rail[0]?.summary).toMatchObject({ state: 'failed', revision: 11 });
            expect(runReads).toBe(1);
        } finally {
            gate.resolve(); await runtime.resumeInFlight; await Promise.allSettled(reads);
            unsubscribe(); await hook.unmount();
        }
    });

    it('removes a resolved Inbox hold through one qualified Account socket wake and durable catch-up', async () => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness();
        const { storage } = await import('./domains/state/storageStore');
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { workflowRunRowFromSummary, workflowRunStoreKey } = await import('./store/domains/workflowRuns');
        const { useWorkflowRun } = await import('./store/hooks');
        const { useWorkflowRunWindow } = await import('@/components/workflows/library/workflowLibraryReads');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected restored Inbox Account lifetime');
        const held = createWorkflowRunSummaryFixture({ ownerAccountId: ACCOUNT_ID, origin: { kind: 'direct' },
            state: 'waiting_for_review', revision: 6, attentionRequired: true, invocationAttentionRequired: true });
        const settled = createWorkflowRunSummaryFixture({ ...held, state: 'succeeded', revision: 11,
            attentionRequired: false, invocationAttentionRequired: false, workflowCustodyState: 'settled' });
        const definition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'confirm',
            document: { text: 'Continue', references: [], attachments: [] } }] });
        const heldResponse = await createWorkflowRunListStorageFixture({ runs: [held], definition });
        const settledResponse = await createWorkflowRunListStorageFixture({ runs: [settled], definition });
        const emptyResponse = await createWorkflowRunListStorageFixture({ runs: [], definition });
        let resolved = false;
        const runReads: unknown[] = [];
        domainHttp.mockImplementation(async ({ url, init }) => {
            if (new URL(url).pathname !== '/v3/automations/runs/workflow-storage') return Response.json({}, { status: 404 });
            const input = JSON.parse(String(init?.body));
            runReads.push(input);
            return jsonResponse(!resolved ? heldResponse : input.request?.attention === 'required' ? emptyResponse : settledResponse);
        });
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(held)], lifetime.scope);
        // Inbox consumes this same Account-scoped attention window; it has no separate loader.
        const hook = await renderHook(() => ({ detail: useWorkflowRun(held.id),
            inbox: useWorkflowRunWindow('attention', { accountLifetime: lifetime }) }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().inbox.runIds).toEqual([held.id]));
        runReads.length = 0;
        let summaryPublications = 0;
        const key = workflowRunStoreKey(held.id, lifetime.scope);
        const unsubscribe = storage.subscribe((state, previous) => {
            if (state.workflowRunsById[key] !== previous.workflowRunsById[key]) summaryPublications++;
        });
        const gate = createDeferred<void>();
        changesResponse.mockImplementationOnce(async () => {
            await gate.promise;
            return { changes: [{ cursor: 1, changedAt: 1, kind: 'account', entityId: `workflow-run:${held.id}`,
                hint: { revision: 11 } }], nextCursor: 1 };
        });
        const socket = sockets.findLast(candidate => candidate.listenersAny().length > 0);
        if (!socket) throw new Error('Expected focused Account socket listeners');
        const wake = { ...accountChangeWake('inbox-review-resolved'), body: {
            t: 'account-change', changeKinds: ['account'], entityIds: [`workflow-run:${held.id}`],
        } };
        try {
            resolved = true;
            await act(async () => { for (const listener of socket.listenersAny()) listener('update', wake); });
            await waitForHomeGovernance(() => expect(changesResponse).toHaveBeenCalledOnce());
            expect(runReads).toEqual([]);
            expect(hook.getCurrent().inbox.runIds).toEqual([held.id]);
            await act(async () => { gate.resolve(); await runtime.resumeInFlight; });
            await waitForHomeGovernance(() => expect(hook.getCurrent().inbox.runIds).toEqual([]));
            expect(hook.getCurrent().detail?.summary).toMatchObject({ state: 'succeeded', revision: 11, attentionRequired: false });
            expect(changesResponse).toHaveBeenCalledOnce();
            expect(summaryPublications).toBe(1);
            // The complete attention window removes the resolved row after its exact membership check.
            expect(runReads).toEqual([
                expect.objectContaining({ request: expect.objectContaining({ runIds: [held.id] }) }),
                expect.objectContaining({ request: expect.objectContaining({ attention: 'required', runIds: [held.id] }) }),
            ]);
        } finally {
            gate.resolve(); await runtime.resumeInFlight; unsubscribe(); await hook.unmount();
        }
    });

    it('defers workflow-storage reads on idle tabs with 0 workflow-run readers and refreshes deferred runs when a reader mounts', async () => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness();
        const { storage } = await import('./domains/state/storageStore');
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { workflowRunRowFromSummary } = await import('./store/domains/workflowRuns');
        const { useWorkflowRun } = await import('./store/hooks');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected restored Account lifetime');
        const running = createWorkflowRunSummaryFixture({ ownerAccountId: ACCOUNT_ID, origin: { kind: 'direct' } });
        const succeeded = createWorkflowRunSummaryFixture({ ...running, state: 'succeeded', revision: 7, workflowCustodyState: 'settled' });
        const response = await createWorkflowRunListStorageFixture({ runs: [succeeded], definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'confirm', document: { text: 'Continue', references: [], attachments: [] } }],
        }) });
        // Retain a previously loaded row while 0 readers are mounted (idle tab).
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(running)], lifetime.scope);
        let runReads = 0;
        domainHttp.mockImplementation(async ({ url }) => {
            if (new URL(url).pathname === '/v3/automations/runs/workflow-storage') {
                runReads++;
                return jsonResponse(response);
            }
            return Response.json({}, { status: 404 });
        });
        changesResponse.mockImplementationOnce(async () => ({
            changes: [{ cursor: 1, changedAt: 1, kind: 'account', entityId: `workflow-run:${running.id}`, hint: { revision: 7 } }],
            nextCursor: 1,
        }));
        await act(async () => runtime.handleUpdate(accountChangeWake('idle-tab-run-update')));
        await waitForHomeGovernance(() => expect(changesResponse).toHaveBeenCalledOnce());
        await act(async () => { await runtime.resumeInFlight; });
        // Idle tab with 0 active workflow-run readers must issue 0 workflow-storage POSTs.
        expect(runReads).toBe(0);
        // When a reader mounts for the deferred run, it catches up cleanly.
        const hook = await renderHook(() => useWorkflowRun(running.id));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent()?.summary).toMatchObject({ state: 'succeeded', revision: 7 }));
            expect(runReads).toBe(1);
        } finally {
            await hook.unmount();
        }
    });

    it('materializes a new Webhook occurrence while Events is the only Run reader', async () => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness();
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { useWorkflowActivityFeed } = await import('./domains/workflows/useWorkflowActivityFeed');
        const { AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/automationRunCause');
        const { deriveAutomationOccurrenceKeyV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
        const { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected restored Events Account lifetime');
        const triggerId = 'plugin-trigger';
        const evidence = {
            v: 1, kind: 'pluginEvent', eventRef: { pluginId: 'example.events', localId: 'received' },
            sourceSelectorId: '2d6d5bd7-6922-46ac-aaf1-0cd254a388ed',
            occurrenceId: 'webhook-delivery', occurredAt: Date.now(), payload: {},
        } as const;
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
        const cause = AutomationRunCauseSchema.parse({
            kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
            occurrenceKey, occurredAt: evidence.occurredAt,
            evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId },
        });
        const run = createWorkflowRunSummaryFixture({
            id: 'webhook-run', ownerAccountId: ACCOUNT_ID, state: 'succeeded', revision: 7, workflowCustodyState: 'settled',
            origin: { kind: 'automation', automationId: 'automation', cause },
        });
        const definition = createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'confirm', document: { text: 'Continue', references: [], attachments: [] } }],
        });
        const storageResponse = await createWorkflowRunListStorageFixture({ runs: [run], definition });
        const emptyResponse = await createWorkflowRunListStorageFixture({ runs: [], definition });
        const runReads: string[][] = [];
        domainHttp.mockImplementation(async ({ url, init }) => {
            if (new URL(url).pathname !== '/v3/automations/runs/workflow-storage') return Response.json({}, { status: 404 });
            const request = JSON.parse(String(init?.body)).request;
            if (request.projection === 'activity') return jsonResponse({ ...emptyResponse, projection: 'activity' });
            runReads.push(request.runIds ?? []);
            return jsonResponse(request.runIds?.includes(run.id) ? storageResponse : emptyResponse);
        });
        const hook = await renderHook((active: boolean) => useWorkflowActivityFeed({ lifetime, active }), { initialProps: true });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().retained?.runs).toEqual([]));
            changesResponse.mockResolvedValueOnce({
                changes: [{ cursor: 1, changedAt: 1, kind: 'account', entityId: `workflow-run:${run.id}`, hint: { revision: run.revision } }],
                nextCursor: 1,
            });
            await act(async () => runtime.handleUpdate(accountChangeWake('webhook-delivery')));
            await waitForHomeGovernance(() => expect(changesResponse).toHaveBeenCalledOnce());
            await act(async () => { await runtime.resumeInFlight; });
            await waitForHomeGovernance(() => expect(hook.getCurrent().getKeys()).toContain(`pluginEvent:${occurrenceKey}`));
            expect(hook.getCurrent().getRow(`pluginEvent:${occurrenceKey}`)).toMatchObject({
                kind: 'pluginEvent', runId: run.id, cause,
            });
            expect(runReads).toEqual([[run.id]]);

            await hook.rerender(false);
            changesResponse.mockResolvedValueOnce({
                changes: [{ cursor: 2, changedAt: 2, kind: 'account', entityId: 'workflow-run:later-delivery', hint: { revision: 1 } }],
                nextCursor: 2,
            });
            await act(async () => runtime.handleUpdate(accountChangeWake('later-webhook-delivery')));
            await waitForHomeGovernance(() => expect(changesResponse).toHaveBeenCalledTimes(2));
            await act(async () => { await runtime.resumeInFlight; });
            expect(runReads).toEqual([[run.id]]);
        } finally {
            await hook.unmount();
        }
    });

    it('keeps read demand false under the shell attention membership window and issues 0 workflow-storage POSTs on non-attention changes', async () => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness();
        const { storage } = await import('./domains/state/storageStore');
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { readWorkflowRunReadDemand } = await import('./domains/workflows/workflowRunReadDemand');
        const { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { workflowRunRowFromSummary } = await import('./store/domains/workflowRuns');
        const { useWorkflowRun, useWorkflowRunRows } = await import('./store/hooks');
        const { useWorkflowRunWindow } = await import('@/components/workflows/library/workflowLibraryReads');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected restored Account lifetime');
        const running = createWorkflowRunSummaryFixture({ ownerAccountId: ACCOUNT_ID, origin: { kind: 'direct' } });
        const succeeded = createWorkflowRunSummaryFixture({ ...running, state: 'succeeded', revision: 7, workflowCustodyState: 'settled' });
        const definition = createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'confirm', document: { text: 'Continue', references: [], attachments: [] } }],
        });
        const emptyMembershipResponse = { ...await createWorkflowRunListStorageFixture({ runs: [], definition }), projection: 'membership' as const };
        const succeededResponse = await createWorkflowRunListStorageFixture({ runs: [succeeded], definition });
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(running)], lifetime.scope);
        let runReads = 0;
        domainHttp.mockImplementation(async ({ url, init }) => {
            if (new URL(url).pathname === '/v3/automations/runs/workflow-storage') {
                runReads++;
                const input = JSON.parse(String(init?.body));
                return jsonResponse(input.request?.attention === 'required' ? emptyMembershipResponse : succeededResponse);
            }
            return Response.json({}, { status: 404 });
        });
        // Mount the exact shell attention membership window + a non-empty useWorkflowRunRows caller (as automationAttention does).
        const shellHook = await renderHook(() => ({
            attention: useWorkflowRunWindow('attention', { projection: 'membership' }),
            automationRows: useWorkflowRunRows([running.id]),
        }));
        try {
            await waitForHomeGovernance(() => expect(shellHook.getCurrent().attention.status).toBe('loaded'));
            runReads = 0;
            expect(readWorkflowRunReadDemand(lifetime)).toBe(false);
            changesResponse.mockImplementationOnce(async () => ({
                changes: [{
                    cursor: 1,
                    changedAt: 1,
                    kind: 'account',
                    entityId: `workflow-run:${running.id}`,
                    hint: { revision: 7, workflowRun: { summary: null, attentionChanged: false, previousCursor: null } },
                }],
                nextCursor: 1,
            }));
            await act(async () => runtime.handleUpdate(accountChangeWake('shell-idle-non-attention-run-update')));
            await waitForHomeGovernance(() => expect(changesResponse).toHaveBeenCalledOnce());
            await act(async () => { await runtime.resumeInFlight; });
            expect(runReads).toBe(0);
            // Mounting a full reader promotes demand and catches up the deferred row.
            const detailHook = await renderHook(() => useWorkflowRun(running.id));
            try {
                expect(readWorkflowRunReadDemand(lifetime)).toBe(true);
                await waitForHomeGovernance(() => expect(detailHook.getCurrent()?.summary).toMatchObject({ state: 'succeeded', revision: 7 }));
                expect(runReads).toBe(1);
            } finally {
                await detailHook.unmount();
            }
        } finally {
            await shellHook.unmount();
        }
    });

    it('retains deferred workflow-run ids across a failed catch-up read so a subsequent remount retries and succeeds', async () => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness();
        const { storage } = await import('./domains/state/storageStore');
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { workflowRunRowFromSummary } = await import('./store/domains/workflowRuns');
        const { useWorkflowRun } = await import('./store/hooks');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected restored Account lifetime');
        const running = createWorkflowRunSummaryFixture({ ownerAccountId: ACCOUNT_ID, origin: { kind: 'direct' } });
        const succeeded = createWorkflowRunSummaryFixture({ ...running, state: 'succeeded', revision: 7, workflowCustodyState: 'settled' });
        const response = await createWorkflowRunListStorageFixture({ runs: [succeeded], definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'confirm', document: { text: 'Continue', references: [], attachments: [] } }],
        }) });
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(running)], lifetime.scope);
        let runReads = 0;
        domainHttp.mockImplementation(async ({ url }) => {
            if (new URL(url).pathname === '/v3/automations/runs/workflow-storage') {
                runReads++;
                if (runReads === 1) return Response.json({ error: 'temporary_unavailable' }, { status: 503 });
                return jsonResponse(response);
            }
            return Response.json({}, { status: 404 });
        });
        changesResponse.mockImplementationOnce(async () => ({
            changes: [{ cursor: 1, changedAt: 1, kind: 'account', entityId: `workflow-run:${running.id}`, hint: { revision: 7 } }],
            nextCursor: 1,
        }));
        await act(async () => runtime.handleUpdate(accountChangeWake('idle-tab-run-update-for-retry')));
        await waitForHomeGovernance(() => expect(changesResponse).toHaveBeenCalledOnce());
        await act(async () => { await runtime.resumeInFlight; });
        expect(runReads).toBe(0);
        // First mount triggers catch-up which fails with 503.
        const firstMount = await renderHook(() => useWorkflowRun(running.id));
        try {
            await waitForHomeGovernance(() => expect(runReads).toBe(1));
            expect(firstMount.getCurrent()?.summary).toMatchObject({ state: 'running', revision: 1 });
        } finally {
            await firstMount.unmount();
        }
        // Subsequent remount must still see the deferred id and catch up cleanly.
        const secondMount = await renderHook(() => useWorkflowRun(running.id));
        try {
            await waitForHomeGovernance(() => expect(secondMount.getCurrent()?.summary).toMatchObject({ state: 'succeeded', revision: 7 }));
            expect(runReads).toBe(2);
        } finally {
            await secondMount.unmount();
        }
    });
});
