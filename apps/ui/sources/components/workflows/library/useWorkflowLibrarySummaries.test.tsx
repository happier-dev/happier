import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { deriveAccountContentRootV2, deriveRepositoryWorkflowLookupKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@/encryption/base64';
import { createWorkflowAutomationLastRunSummaryFixture as lastRunSummary } from '@/dev/testkit/fixtures/workflowRunFixtures';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { resetWorkflowLibraryReadsForTests } = await import('./workflowLibraryReads');
const { useWorkflowLibrarySummaries, useWorkflowAutomationSummaries, useRepositoryWorkflowSummaries, repositoryWorkflowSummaryId } = await import('./useWorkflowLibrarySummaries');
const { WorkflowLastRun } = await import('../editor/WorkflowRecentRuns');
const { t } = await import('@/text');
/** Each answered Automation's last Run, as the summary owner reports it (null when it has none). */
function lastRuns(read: Readonly<{ summaries: ReadonlyMap<string, Readonly<{ lastRun: unknown }>> | null | undefined }>) {
    return Object.fromEntries([...(read.summaries ?? new Map())].map(([id, summary]) => [id, summary.lastRun]));
}

// These declarations script HTTP storage responses, never the Action executor.
const executeMock = vi.fn();
let serverId: string;
let previousState = storage.getState();
let previousApplied = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();
beforeEach(async () => {
    previousState = storage.getState();
    previousApplied = getAppliedActiveServerSnapshot();
    previousAvailable = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    serverId = await home.addHome({ name: 'Summaries Home', serverUrl: 'https://workflow-summaries-http.test', accountId: 'account-a' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' },
        isDataReady: true, machineListByServerId: {}, workflowRunsById: {}, workflowRunListWindows: {} });
    home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: async input => {
        if (input && typeof input === 'object' && 'operation' in input && input.operation === 'list') {
            return { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } };
        }
        if (!input || typeof input !== 'object' || !('operation' in input) || input.operation !== 'summaries'
            || !('request' in input)) throw new Error('Expected a Workflow summaries storage request');
        const response = await executeMock('workflow.run.summaries', input.request);
        return { body: response.result };
    } });
});
afterEach(async () => {
    await standardCleanup();
    resetWorkflowLibraryReadsForTests();
    retireActiveServerAccountScopeLifetime();
    await home.reset();
    executeMock.mockReset();
    storage.setState(previousState);
    publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
});

describe('workflow library run summaries', () => {
    const sourceArtifactId = '00000000-0000-4000-8000-000000000001';
    const item = { sourceArtifactId, lastRun: null, recent: [], needsYouCount: 1, needsYouRunId: 'private-run-a' };
    const reply = { ok: true, result: { summaries: [item], remainingSourceArtifactIds: [] } };

    it.each([
        ['invocation draft', null, 12, [0, 0]],
        ['one source', { sourceArtifactId, automationId: null }, 12, [1, 0]],
        ['one Automation', { sourceArtifactId: null, automationId: 'automation-1' }, 12, [0, 1]],
        ['unconsumed predecessor', null, 11, [64, 48]],
        ['legacy Run wake', undefined, 12, [64, 48]],
        ['Team revocation', null, 12, [64, 48]],
        ['reconnect', null, 12, [64, 48]],
    ] as const)('reads the exact Library demand for %s', async (scenario, summary, afterCursor, [sourceReads, automationReads]) => {
        const sources = [sourceArtifactId, ...Array.from({ length: 63 }, (_, i) =>
            `00000000-0000-4000-8000-${String(i + 2).padStart(12, '0')}`)];
        const automations = Array.from({ length: 48 }, (_, i) => `automation-${i}`);
        executeMock.mockImplementation(async (_action, input) => ({ ok: true, result: {
            ...(input.sourceArtifactIds ? {
                summaries: input.sourceArtifactIds.map((id: string) => ({ ...item, sourceArtifactId: id })),
                remainingSourceArtifactIds: [],
            } : {}),
            ...(input.automationIds ? {
                automationSummaries: input.automationIds.map((automationId: string) => ({ automationId, lastRun: null })),
                remainingAutomationIds: [],
            } : {}),
        } }));
        const hook = await renderHook(() => [useWorkflowLibrarySummaries(sources), useWorkflowAutomationSummaries(automations)] as const);
        await waitForHomeGovernance(() => expect(hook.getCurrent().map(read => read.summaries?.size)).toEqual([64, 48]));
        expect(home.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(1);
        executeMock.mockClear();

        const { applyPlannedChangeActions } = await import('@/sync/runtime/orchestration/changesApplier');
        const { planSyncActionsFromChanges } = await import('@/sync/runtime/orchestration/changesPlanner');
        const changes = [{
            cursor: 13, changedAt: 1, kind: 'account' as const, entityId: 'workflow-run:changed',
            hint: summary === undefined ? undefined : { workflowRun: { summary, attentionChanged: true, previousCursor: 12 } },
        }];
        await act(async () => {
            if (scenario === 'reconnect') {
                publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true });
            } else if (scenario === 'Team revocation') {
                publishHomeAccountChange(serverId, ['teams'], { changeKinds: ['account'] });
            } else {
                await applyPlannedChangeActions({
                    planned: planSyncActionsFromChanges(changes, { afterCursor }), credentials: { token: 'fixture' },
                    refreshWorkflowRuns: async () => {}, isSessionMessagesLoaded: () => false, invalidate: {},
                    publishAccountChanges: (page, options) => publishHomeAccountChange(serverId, page.map(change => change.entityId), {
                        ...options, changeKinds: ['account'],
                    }),
                    invalidateMessagesForSession: async () => {}, invalidateScmStatusForSession: () => {},
                });
            }
        });
        await flushHookEffects({ cycles: 10 });
        expect(executeMock.mock.calls.map(([, input]) => ({
            ...(input.sourceArtifactIds ? { sourceArtifactIds: input.sourceArtifactIds } : {}),
            ...(input.automationIds ? { automationIds: input.automationIds } : {}),
        }))).toEqual(sourceReads > 0 && automationReads > 0 ? [{
            sourceArtifactIds: sources.slice(0, sourceReads),
            automationIds: automationReads === 1 ? ['automation-1'] : automations,
        }] : [
            ...(sourceReads ? [{ sourceArtifactIds: sources.slice(0, sourceReads) }] : []),
            ...(automationReads ? [{ automationIds: automationReads === 1 ? ['automation-1'] : automations }] : []),
        ]);
    });

    it('keeps a typed storage refusal distinct from unreadable content in the editor last Run', async () => {
        const route = '/v3/automations/runs/workflow-storage';
        home.answer(serverId, route, { status: 503, body: { error: 'storage_unavailable', failureCause: {
            phase: 'workflow.storage.summaries', errorClass: 'AxiosError',
            errorCode: 'database_transaction_timeout', httpStatus: 503,
        } } });
        const screen = await renderScreen(<WorkflowLastRun definitionId={sourceArtifactId} testID="last-run" />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain(t('common.loading')));
        expect(screen.getTextContent()).toContain(t('workflows.readState.storageBody'));
        expect(screen.getTextContent()).not.toContain(t('workflows.contentUnavailable'));

        home.answer(serverId, route, { body: reply.result });
        await act(async () => publishHomeAccountChange(serverId, ['workflow-run:recovered']));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('workflows.page.inspector.noRunsYet')));
    });

    it('reads the editor Home summaries without borrowing the focused Home', async () => {
        const serverB = await home.addHome({ name: 'B summaries', serverUrl: 'https://workflow-summaries-b.test',
            accountId: 'account-b', active: false, currentAccount: true });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        home.answer(serverB, '/v3/automations/runs/workflow-storage', { body: reply.result });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(serverB);
        try {
            const hook = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId], { accountLifetime: account.accountLifetime }));
            await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)).toEqual(item));
            expect(executeMock).not.toHaveBeenCalled();
            expect(home.requests.filter(request => request.serverId === serverB && request.path.includes('workflow-storage'))).toHaveLength(1);
        } finally { account.dispose(); }
    });

    it('Retry supersedes a held summary batch and the last borrower cancels its read', async () => {
        const held = createDeferred<void>();
        const signals: (AbortSignal | null | undefined)[] = [];
        const old = { automationId: 'habit-a', lastRun: null };
        const latest = lastRunSummary({ id: 'new-run', state: 'succeeded' });
        home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: (_input, request) => {
            signals.push(request.signal);
            return signals.length === 1
                ? { respondAfter: held.promise, body: { automationSummaries: [old], remainingAutomationIds: [] } }
                : { body: { automationSummaries: [{ ...old, lastRun: latest }], remainingAutomationIds: [] } };
        } });
        const hook = await renderHook(() => useWorkflowAutomationSummaries(['habit-a']));
        await waitForHomeGovernance(() => expect(signals).toHaveLength(1));
        await act(async () => hook.getCurrent().retry());
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get('habit-a')?.lastRun?.id).toBe('new-run'));
        expect(signals).toHaveLength(2);
        expect(signals[0]?.aborted).toBe(true);
        await act(async () => held.resolve());
        expect(hook.getCurrent().summaries?.get('habit-a')?.lastRun?.id).toBe('new-run');
        home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: (_input, request) => {
            signals.push(request.signal);
            return { respondAfter: createDeferred<void>().promise, body: { automationSummaries: [old], remainingAutomationIds: [] } };
        } });
        await act(async () => hook.getCurrent().retry());
        await waitForHomeGovernance(() => expect(signals).toHaveLength(3));
        await hook.unmount();
        expect(signals[2]?.aborted).toBe(true);
    });

    it('preserves opaque Automation ids containing the former demand delimiter', async () => {
        const automationId = 'habit\u0000x';
        executeMock.mockImplementation(async (_actionId, input) => ({ ok: true, result: {
            automationSummaries: input.automationIds.map((id: string) => ({ automationId: id, lastRun: null })),
            remainingAutomationIds: [],
        } }));
        const hook = await renderHook((props: { ids: readonly string[] }) => useWorkflowAutomationSummaries(props.ids), {
            initialProps: { ids: [automationId] },
        });
        await waitForHomeGovernance(() => expect(executeMock.mock.calls).toHaveLength(1));
        expect(executeMock.mock.calls[0]?.[1]).toEqual({ automationIds: [automationId] });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.has(automationId)).toBe(true));
        expect(hook.getCurrent().summaries?.size).toBe(1);
        await hook.rerender({ ids: ['habit', 'x'] });
        await waitForHomeGovernance(() => expect(executeMock.mock.calls).toHaveLength(2));
        expect(executeMock.mock.calls[1]?.[1]).toEqual({ automationIds: ['habit', 'x'] });
        await waitForHomeGovernance(() => expect([...hook.getCurrent().summaries?.keys() ?? []]).toEqual(['habit', 'x']));
        await hook.rerender({ ids: [] });
        expect(hook.getCurrent().summaries?.size).toBe(0);
        expect(executeMock.mock.calls).toHaveLength(2);
    });

    it('batches trigger-only latest statuses without acquiring full Runs or private content', async () => {
        const automationIds = ['habit-b', 'habit-a', 'habit-empty'];
        const succeeded = lastRunSummary({ id: 'run-a', state: 'succeeded', createdAt: '2026-10-21T03:00:00.000Z' });
        const blocked = lastRunSummary({ id: 'run-b', state: 'running', attentionRequired: true, invocationAttentionRequired: true, createdAt: '2026-10-21T02:00:00.000Z' });
        executeMock.mockResolvedValue({ ok: true, result: { automationSummaries: [
            { automationId: 'habit-a', lastRun: succeeded }, { automationId: 'habit-b', lastRun: blocked },
            { automationId: 'habit-empty', lastRun: null },
        ], remainingAutomationIds: [] } });
        const hook = await renderHook(() => useWorkflowAutomationSummaries(automationIds));
        await waitForHomeGovernance(() => expect(home.requestsFor('/v3/automations/runs/workflow-storage').length).toBeGreaterThan(0));
        expect(home.requestsFor('/v3/automations/runs/workflow-storage').map(({ input }) => input)).toMatchObject([
            { operation: 'summaries', request: { automationIds } },
        ]);
        expect(executeMock.mock.calls.map(([, input]) => input)).toEqual([{ automationIds }]);
        await waitForHomeGovernance(() => expect(lastRuns(hook.getCurrent())).toEqual({ 'habit-a': succeeded, 'habit-b': blocked, 'habit-empty': null }));
        expect(hook.getCurrent().failed).toBe(false);
        expect(home.requestsFor('/v3/automations/runs/workflow-storage').map(({ input }) => input)).toMatchObject([
            { operation: 'summaries', request: { automationIds } },
        ]);
        expect(storage.getState().workflowRunsById).toEqual({});
        expect(storage.getState().workflowRunListWindows).toEqual({});
    });

    it('keeps source and Automation identities separate across combined fetches and equal trigger refreshes', async () => {
        const lastRun = lastRunSummary({ id: 'run-trigger', state: 'failed', attentionRequired: true, failureUnseen: true, createdAt: '2026-10-21T03:00:00.000Z' });
        executeMock.mockImplementation(async (_actionId, input) => ({ ok: true, result: {
            ...('sourceArtifactIds' in input ? {
                summaries: input.sourceArtifactIds.map((id: string) => ({ ...item, sourceArtifactId: id })),
                remainingSourceArtifactIds: [],
            } : {}),
            ...('automationIds' in input ? {
                automationSummaries: input.automationIds.map((automationId: string) => ({ automationId, lastRun })),
                remainingAutomationIds: [],
            } : {}),
        } }));
        const hook = await renderHook(() => ({
            source: useWorkflowLibrarySummaries([sourceArtifactId]),
            first: useWorkflowAutomationSummaries([sourceArtifactId, 'habit-b']),
            second: useWorkflowAutomationSummaries(['habit-b']),
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().first.summaries?.get('habit-b')?.lastRun).toEqual(lastRun));
        expect(hook.getCurrent().source.summaries?.get(sourceArtifactId)).toEqual(item);
        expect(executeMock.mock.calls.map(([, input]) => input)).toHaveLength(1);
        expect(hook.getCurrent().first.summaries?.get('habit-b')?.lastRun).toBe(hook.getCurrent().second.summaries?.get('habit-b')?.lastRun);
        const before = hook.getCurrent();
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:equal-refresh']); });
        await waitForHomeGovernance(() => expect(executeMock.mock.calls).toHaveLength(2));
        expect(hook.getCurrent().source).toBe(before.source);
        expect(hook.getCurrent().first.summaries).toBe(before.first.summaries);
    });

    it('shares Automation continuations with overlapping mounts and preserves a known empty answer', async () => {
        const continuation = createDeferred<unknown>();
        executeMock.mockResolvedValueOnce({ ok: true, result: { automationSummaries: [{ automationId: 'habit-a', lastRun: null }], remainingAutomationIds: ['habit-b'] } });
        executeMock.mockReturnValueOnce(continuation.promise);
        const first = await renderHook(() => useWorkflowAutomationSummaries(['habit-a', 'habit-b']));
        const overlapping = await renderHook(() => useWorkflowAutomationSummaries(['habit-b']));
        await waitForHomeGovernance(() => expect(executeMock.mock.calls.map(([, input]) => input)).toEqual([
            { automationIds: ['habit-a', 'habit-b'] }, { automationIds: ['habit-b'] },
        ]));
        const lastRun = lastRunSummary({ id: 'run-b', state: 'running', createdAt: '2026-10-21T03:00:00.000Z' });
        await act(async () => { continuation.resolve({ ok: true, result: { automationSummaries: [{ automationId: 'habit-b', lastRun }], remainingAutomationIds: [] } }); await continuation.promise; });
        await waitForHomeGovernance(() => expect(first.getCurrent().summaries?.get('habit-b')?.lastRun).toEqual(lastRun));
        expect(first.getCurrent().summaries?.get('habit-b')?.lastRun).toBe(overlapping.getCurrent().summaries?.get('habit-b')?.lastRun);
        await renderHook(() => useWorkflowAutomationSummaries(['habit-a']));
        expect(executeMock.mock.calls).toHaveLength(2);
    });

    it('retains trigger statuses on failure, retries at the summary owner and drops retired replies', async () => {
        const lastRun = lastRunSummary({ id: 'run-a', state: 'succeeded', createdAt: '2026-10-21T03:00:00.000Z' });
        const result = { automationSummaries: [{ automationId: 'habit-a', lastRun }], remainingAutomationIds: [] };
        executeMock.mockResolvedValueOnce({ ok: true, result });
        const hook = await renderHook(() => useWorkflowAutomationSummaries(['habit-a']));
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get('habit-a')?.lastRun).toEqual(lastRun));
        const before = hook.getCurrent().summaries;
        executeMock.mockRejectedValueOnce(new Error('offline'));
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:failed-refresh']); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().failed).toBe(true));
        expect(hook.getCurrent().summaries).toBe(before);
        executeMock.mockResolvedValueOnce({ ok: true, result });
        await act(async () => { hook.getCurrent().retry(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().failed).toBe(false));
        expect(hook.getCurrent().summaries).toBe(before);
        const retired = createDeferred<unknown>();
        executeMock.mockReturnValueOnce(retired.promise);
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:late']); });
        await waitForHomeGovernance(() => expect(executeMock.mock.calls).toHaveLength(4));
        executeMock.mockResolvedValue({ ok: true, result: { automationSummaries: [{ automationId: 'habit-a', lastRun: null }], remainingAutomationIds: [] } });
        await act(async () => {
            await home.switchAccount(serverId, 'account-b');
            storage.setState({ profileScope: { serverId, accountId: 'account-b' }, settingsScope: { serverId, accountId: 'account-b' } });
        });
        await act(async () => { retired.resolve({ ok: true, result }); await retired.promise; });
        expect(hook.getCurrent().summaries?.get('habit-a')?.lastRun ?? null).toBeNull();
    });

    it('reports initial refusal and a failed continuation without answering missing Automations as empty', async () => {
        executeMock.mockRejectedValueOnce(new Error('denied'));
        const hook = await renderHook(() => useWorkflowAutomationSummaries(['habit-a', 'habit-b']));
        await waitForHomeGovernance(() => expect(hook.getCurrent().failed).toBe(true));
        expect(hook.getCurrent().summaries ?? null).toBeNull();
        executeMock.mockResolvedValueOnce({ ok: true, result: { automationSummaries: [{ automationId: 'habit-a', lastRun: null }], remainingAutomationIds: ['habit-b'] } });
        executeMock.mockRejectedValueOnce(new Error('continuation offline'));
        await act(async () => { hook.getCurrent().retry(); });
        await waitForHomeGovernance(() => expect(executeMock.mock.calls).toHaveLength(3));
        await waitForHomeGovernance(() => expect(hook.getCurrent().failed).toBe(true));
        const lastRun = lastRunSummary({ id: 'run-b', state: 'running', createdAt: '2026-10-21T03:00:00.000Z' });
        executeMock.mockResolvedValueOnce({ ok: true, result: { automationSummaries: [
            { automationId: 'habit-a', lastRun: null }, { automationId: 'habit-b', lastRun },
        ], remainingAutomationIds: [] } });
        await act(async () => { hook.getCurrent().retry(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().failed).toBe(false));
        expect(lastRuns(hook.getCurrent())).toEqual({ 'habit-a': null, 'habit-b': lastRun });
    });

    it('reports a non-progressing empty page as unavailable and distinguishes an answered null', async () => {
        executeMock.mockResolvedValueOnce({ ok: true, result: { automationSummaries: [], remainingAutomationIds: ['habit-a'] } });
        const hook = await renderHook(() => useWorkflowAutomationSummaries(['habit-a']));
        await waitForHomeGovernance(() => expect(hook.getCurrent().failed).toBe(true));
        expect(hook.getCurrent().summaries).toBeNull();
        executeMock.mockResolvedValueOnce({ ok: true, result: { automationSummaries: [{ automationId: 'habit-a', lastRun: null }], remainingAutomationIds: [] } });
        await act(async () => { hook.getCurrent().retry(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.has('habit-a')).toBe(true));
        expect(hook.getCurrent().failed).toBe(false);
        expect(hook.getCurrent().summaries?.get('habit-a')?.lastRun).toBeNull();
        await renderHook(() => useWorkflowAutomationSummaries(['habit-a']));
        expect(executeMock.mock.calls).toHaveLength(2);
    });

    it.each(['missing', 'failed'] as const)('settles a %s source independently of successful and pending neighbors and recovers on Retry', async failure => {
        const missingId = '00000000-0000-4000-8000-000000000002';
        const pendingId = '00000000-0000-4000-8000-000000000003';
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [item], remainingSourceArtifactIds: [missingId] } });
        if (failure === 'missing') executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [], remainingSourceArtifactIds: [] } });
        else executeMock.mockRejectedValueOnce(new Error('offline'));
        const failed = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId, missingId]));
        await waitForHomeGovernance(() => expect(failed.getCurrent()).toMatchObject({ failedIds: new Set([missingId]), failed: true }));
        const answered = failed.getCurrent().summaries?.get(sourceArtifactId);
        expect(answered).toEqual(item);
        expect(failed.getCurrent().summaries?.has(missingId)).toBe(false);
        const successful = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId]));
        const successfulRead = successful.getCurrent();
        const held = createDeferred<unknown>();
        executeMock.mockReturnValueOnce(held.promise);
        const pending = await renderHook(() => useWorkflowLibrarySummaries([pendingId]));
        const combined = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId, missingId, pendingId]));
        await waitForHomeGovernance(() => expect(executeMock.mock.calls).toHaveLength(3));
        expect(combined.getCurrent().failedIds).toEqual(new Set([missingId]));
        const failedIds = combined.getCurrent().failedIds;
        await flushHookEffects({ cycles: 2 });
        expect(combined.getCurrent().failedIds).toBe(failedIds);
        expect(pending.getCurrent()).toMatchObject({ summaries: null, failed: false, failedIds: new Set() });
        expect(successful.getCurrent()).toBe(successfulRead);
        expect(successfulRead.failed).toBe(false);
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [item, { ...item, sourceArtifactId: missingId }], remainingSourceArtifactIds: [] } });
        await act(async () => failed.getCurrent().retry());
        await waitForHomeGovernance(() => expect(failed.getCurrent().summaries?.has(missingId)).toBe(true));
        expect(failed.getCurrent().failedIds.size).toBe(0);
        expect(combined.getCurrent().failedIds.size).toBe(0);
        expect(combined.getCurrent().summaries?.get(sourceArtifactId)).toBe(answered);
        expect(pending.getCurrent()).toMatchObject({ summaries: null, failed: false, failedIds: new Set() });
        expect(successful.getCurrent()).toBe(successfulRead);
        expect(executeMock.mock.calls).toHaveLength(4);
    });

    it('renews mounted demand and wakes after the same Account becomes available again', async () => {
        executeMock.mockResolvedValue(reply);
        const hook = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId]));
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(1));
        await act(async () => { publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), false); });
        expect(hook.getCurrent().summaries).toBeNull();
        executeMock.mockResolvedValue({ ok: true, result: { summaries: [{ ...item, needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [] } });
        await act(async () => { publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(0));
        executeMock.mockResolvedValue(reply);
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:restored']); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(1));
    });

    it('batches overlapping chrome/library demands and one Account wake through one shared read', async () => {
        const second = '00000000-0000-4000-8000-000000000002';
        const third = '00000000-0000-4000-8000-000000000003';
        const summaries: Record<string, ReturnType<typeof useWorkflowLibrarySummaries>> = {};
        function SummaryProbe(props: { name: string; ids: readonly string[] }) {
            summaries[props.name] = useWorkflowLibrarySummaries(props.ids);
            return null;
        }
        executeMock.mockImplementation(async (actionId, input) => actionId === 'workflow.run.summaries'
            ? { ok: true, result: { summaries: input.sourceArtifactIds.map((id: string) => ({ ...item, sourceArtifactId: id })), remainingSourceArtifactIds: [] } }
            : { ok: false, errorCode: 'unexpected_action' });
        await renderScreen(<><SummaryProbe name="chrome" ids={[sourceArtifactId, second]} />
            <SummaryProbe name="library" ids={[second, third]} /></>);
        await act(async () => { await Promise.resolve(); });
        const requests = () => executeMock.mock.calls.filter(([id]) => id === 'workflow.run.summaries');
        await waitForHomeGovernance(() => expect(requests()).toHaveLength(1));
        expect(new Set(requests()[0]![1].sourceArtifactIds)).toEqual(new Set([sourceArtifactId, second, third]));
        await waitForHomeGovernance(() => expect(summaries.chrome?.summaries?.get(second)?.needsYouCount).toBe(1));
        expect(summaries.chrome?.summaries?.get(second)).toBe(summaries.library?.summaries?.get(second));
        const chrome = summaries.chrome;
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:updated']); });
        await waitForHomeGovernance(() => expect(requests()).toHaveLength(2));
        expect(summaries.chrome).toBe(chrome);
    });

    it('joins an overlapping in-flight id while reading only a new consumer’s missing id', async () => {
        const second = '00000000-0000-4000-8000-000000000002';
        const pending = createDeferred<unknown>();
        executeMock.mockReturnValueOnce(pending.promise);
        const first = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId]));
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [{ ...item, sourceArtifactId: second }], remainingSourceArtifactIds: [] } });
        const next = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId, second]));
        await waitForHomeGovernance(() => expect(executeMock.mock.calls.filter(([id]) => id === 'workflow.run.summaries').map(([, input]) => input.sourceArtifactIds))
            .toEqual([[sourceArtifactId], [second]]));
        await act(async () => { pending.resolve(reply); await pending.promise; });
        await waitForHomeGovernance(() => expect(next.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(1));
        expect(next.getCurrent().summaries?.get(sourceArtifactId)).toBe(first.getCurrent().summaries?.get(sourceArtifactId));
        await waitForHomeGovernance(() => expect(next.getCurrent().summaries?.get(second)?.sourceArtifactId).toBe(second));
    });

    it('keeps continuation ids in flight for overlapping consumers until the byte-budget read answers', async () => {
        const second = '00000000-0000-4000-8000-000000000002';
        const continuation = createDeferred<unknown>();
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [item], remainingSourceArtifactIds: [second] } });
        executeMock.mockReturnValueOnce(continuation.promise);
        const first = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId, second]));
        const overlapping = await renderHook(() => useWorkflowLibrarySummaries([second]));
        await waitForHomeGovernance(() => expect(executeMock.mock.calls.filter(([id]) => id === 'workflow.run.summaries').map(([, input]) => input.sourceArtifactIds))
            .toEqual([[sourceArtifactId, second], [second]]));
        await act(async () => { continuation.resolve({ ok: true, result: { summaries: [{ ...item, sourceArtifactId: second }], remainingSourceArtifactIds: [] } }); await continuation.promise; });
        await waitForHomeGovernance(() => expect(first.getCurrent().summaries?.get(second)?.needsYouCount).toBe(1));
        expect(first.getCurrent().summaries?.get(second)).toBe(overlapping.getCurrent().summaries?.get(second));
        await waitForHomeGovernance(() => expect(first.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(1));
    });

    it('keeps the last answer after a failed refresh and retries on the next shared wake', async () => {
        executeMock.mockResolvedValueOnce(reply);
        const hook = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId]));
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(1));
        const before = hook.getCurrent();
        executeMock.mockRejectedValueOnce(new Error('offline'));
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:failed-refresh']); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().failedIds).toEqual(new Set([sourceArtifactId])));
        expect(hook.getCurrent().summaries).toBe(before.summaries);
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [{ ...item, needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [] } });
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:recovered']); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(0));
        expect(hook.getCurrent().failedIds.size).toBe(0);
    });

    it('does not turn an unanswered continuation into known empty facts', async () => {
        const second = '00000000-0000-4000-8000-000000000002';
        executeMock.mockResolvedValueOnce(reply);
        const hook = await renderHook((props: { ids: readonly string[] }) => useWorkflowLibrarySummaries(props.ids), {
            initialProps: { ids: [sourceArtifactId] },
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(1));
        const retained = hook.getCurrent().summaries?.get(sourceArtifactId);
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [], remainingSourceArtifactIds: [second] } });
        await hook.rerender({ ids: [sourceArtifactId, second] });
        expect(hook.getCurrent().summaries?.get(sourceArtifactId)).toBe(retained);
        expect(hook.getCurrent().summaries?.has(second)).toBe(false);
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [item, { ...item, sourceArtifactId: second }], remainingSourceArtifactIds: [] } });
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:retry']); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(second)?.needsYouCount).toBe(1));
    });

    it('does not project summary publications for the unused controller of a loaned library', async () => {
        executeMock.mockResolvedValueOnce(reply);
        const live = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId]));
        await waitForHomeGovernance(() => expect(live.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(1));
        const options = { demanded: false, observed: false };
        let projections = 0;
        const unused = await renderHook(() => {
            projections++;
            return useWorkflowLibrarySummaries([sourceArtifactId], options);
        });
        projections = 0;
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [{ ...item, needsYouCount: 0, needsYouRunId: null }],
            remainingSourceArtifactIds: [] } });
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:loaned-refresh']); });
        await waitForHomeGovernance(() => expect(live.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(0));
        expect(projections).toBe(0);
        expect(unused.getCurrent().summaries?.has(sourceArtifactId)).toBe(false);
        expect(executeMock.mock.calls.filter(([id]) => id === 'workflow.run.summaries')).toHaveLength(2);
    });

    it('refreshes an idle summary owner when visible demand returns', async () => {
        executeMock.mockResolvedValueOnce(reply);
        const first = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId]));
        await waitForHomeGovernance(() => expect(first.getCurrent().summaries?.get(sourceArtifactId)?.needsYouRunId).toBe('private-run-a'));
        await first.unmount();
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [{ ...item,
            needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [] } });
        const returned = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId]));
        await waitForHomeGovernance(() => expect(returned.getCurrent().summaries?.get(sourceArtifactId)?.needsYouRunId).toBeNull());
    });

    it.each(['source', 'automation'] as const)('refreshes re-entering %s demand while another id stays visible', async kind => {
        const second = '00000000-0000-4000-8000-000000000002';
        const refreshed = createDeferred<unknown>();
        let completed = false;
        let holdReturningRead = false;
        const response = (ids: readonly string[]) => ({ ok: true, result: kind === 'source'
            ? { summaries: ids.map(id => ({ ...item, sourceArtifactId: id,
                needsYouCount: completed ? 0 : 1, needsYouRunId: completed ? null : 'private-run-a' })), remainingSourceArtifactIds: [] }
            : { automationSummaries: ids.map(automationId => ({ automationId, lastRun: lastRunSummary({
                id: `run-${automationId}`, state: completed ? 'succeeded' : 'running', workflowCustodyState: null,
                attentionRequired: !completed, invocationAttentionRequired: !completed, createdAt: '2026-10-21T03:00:00.000Z',
            }) })), remainingAutomationIds: [] },
        });
        executeMock.mockImplementation(async (_actionId, input) => {
            const ids: readonly string[] = kind === 'source' ? input.sourceArtifactIds : input.automationIds;
            return holdReturningRead && ids.includes(second) ? refreshed.promise : response(ids);
        });
        function useSummary(id: string) {
            return kind === 'source' ? useWorkflowLibrarySummaries([id]).summaries?.get(id)
                : useWorkflowAutomationSummaries([id]).summaries?.get(id);
        }
        const attention = (row: ReturnType<typeof useSummary>) => row && ('needsYouCount' in row
            ? row.needsYouCount : Number(row.lastRun?.attentionRequired ?? false));
        const first = await renderHook(() => useSummary(sourceArtifactId));
        const secondMount = await renderHook(() => useSummary(second));
        await waitForHomeGovernance(() => expect(attention(first.getCurrent())).toBe(1));
        await waitForHomeGovernance(() => expect(attention(secondMount.getCurrent())).toBe(1));
        const lastKnown = secondMount.getCurrent();
        expect(executeMock.mock.calls).toHaveLength(2);
        await secondMount.unmount();
        completed = true;
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:completed-while-hidden']); });
        await waitForHomeGovernance(() => expect(attention(first.getCurrent())).toBe(0));
        expect(executeMock.mock.calls).toHaveLength(3);
        holdReturningRead = true;
        const returned = await renderHook(() => useSummary(second));
        await flushHookEffects({ cycles: 10 });
        expect(executeMock.mock.calls).toHaveLength(4);
        expect(returned.getCurrent()).toBe(lastKnown);
        await act(async () => { refreshed.resolve(response([second])); await refreshed.promise; });
        await waitForHomeGovernance(() => expect(attention(returned.getCurrent())).toBe(0));
        expect(executeMock.mock.calls).toHaveLength(4);
    });

    it('retires summaries on Account changes and subscribes to the new Account wake', async () => {
        executeMock.mockResolvedValueOnce(reply);
        const hook = await renderHook(() => useWorkflowLibrarySummaries([sourceArtifactId]));
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouRunId).toBe('private-run-a'));
        const next = createDeferred<unknown>();
        executeMock.mockReturnValueOnce(next.promise);
        await act(async () => {
            await home.switchAccount(serverId, 'account-b');
            storage.setState({ profileScope: { serverId, accountId: 'account-b' }, settingsScope: { serverId, accountId: 'account-b' } });
        });
        expect(hook.getCurrent().summaries).toBeNull();
        await act(async () => { next.resolve({ ok: true, result: { summaries: [{ ...item, needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [] } }); await next.promise; });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouRunId).toBeNull());
        executeMock.mockResolvedValueOnce({ ok: true, result: { summaries: [{ ...item, needsYouRunId: 'run-b' }], remainingSourceArtifactIds: [] } });
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:run-b']); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouRunId).toBe('run-b'));
    });

    it('retains summaries across unchanged wakes and does not rerender for unrelated store updates', async () => {
        executeMock.mockImplementation(async () => structuredClone(reply));
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useWorkflowLibrarySummaries([sourceArtifactId]); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(1));
        const before = hook.getCurrent();
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:private-run-a']); });
        // Equal refreshes retain the selected map; unrelated store writes must not wake it.
        const afterWake = renders;
        expect(hook.getCurrent()).toBe(before);
        await act(async () => { storage.setState({ workflowRunsById: { ...storage.getState().workflowRunsById } }); });
        expect(renders).toBe(afterWake);

        executeMock.mockImplementation(async () => structuredClone({ ok: true, result: {
            summaries: [{ ...item, needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: [],
        } }));
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:private-run-a']); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries?.get(sourceArtifactId)?.needsYouCount).toBe(0));
        const changed = hook.getCurrent().summaries?.get(sourceArtifactId);
        expect(changed).not.toBe(before.summaries?.get(sourceArtifactId));
        expect(changed?.recent).toBe(before.summaries?.get(sourceArtifactId)?.recent);
        expect(renders - afterWake).toBe(1);
    });

    it('falls back to two single-mode POSTs when an older Home rejects combined summaries with HTTP 400 and stays cached per lifetime', async () => {
        const automationRun = lastRunSummary({ id: 'run-legacy-fallback', state: 'succeeded', createdAt: '2026-10-21T03:00:00.000Z' });
        const requests: Array<Readonly<Record<string, unknown>>> = [];
        home.answer(serverId, '/v3/automations/runs/workflow-storage', { select: input => {
            if (!input || typeof input !== 'object' || !('request' in input)) return { status: 400, body: { error: 'invalid-params' } };
            const request = input.request as Readonly<Record<string, unknown>>;
            requests.push(request);
            if ('sourceArtifactIds' in request && 'automationIds' in request) {
                return { status: 400, body: { error: 'invalid-params' } };
            }
            if ('sourceArtifactIds' in request) {
                return { body: { summaries: [item], remainingSourceArtifactIds: [] } };
            }
            return { body: { automationSummaries: [{ automationId: 'habit-a', lastRun: automationRun }], remainingAutomationIds: [] } };
        } });
        const hook = await renderHook(() => ({
            source: useWorkflowLibrarySummaries([sourceArtifactId]),
            automation: useWorkflowAutomationSummaries(['habit-a']),
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().source.summaries?.get(sourceArtifactId)).toEqual(item));
        await waitForHomeGovernance(() => expect(hook.getCurrent().automation.summaries?.get('habit-a')?.lastRun).toEqual(automationRun));
        expect(hook.getCurrent().source.failed).toBe(false);
        expect(hook.getCurrent().automation.failed).toBe(false);
        expect(requests).toHaveLength(3);
        expect(requests[0]).toMatchObject({ sourceArtifactIds: [sourceArtifactId], automationIds: ['habit-a'] });

        requests.length = 0;
        await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:legacy-refresh']); });
        await waitForHomeGovernance(() => expect(requests).toHaveLength(2));
        expect(requests.some(req => 'sourceArtifactIds' in req && 'automationIds' in req)).toBe(false);
    });

    it.each(['plain', 'e2ee'] as const)('answers every repository Workflow of a %s Account with one read per wake', async mode => {
        const secret = new Uint8Array(32).fill(7);
        const [homeId, accountId] = [`srv_repository-${mode}`, `repository-${mode}`];
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        const credentials = mode === 'plain' ? { token } : { token, secret: encodeBase64(secret, 'base64url') };
        const repositoryHome = await home.addHome({ name: 'Repository Home', serverUrl: `https://repository-${mode}.test`, accountId,
            serverIdentityId: homeId, active: false, currentAccount: true, accountEncryptionMode: mode, credentials });
        if (mode === 'e2ee') home.answer(repositoryHome, '/v1/account/encryption/currentness', {
            body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(repositoryHome);
        const onMain = { projectIdentity: 'shop', branch: 'main', normalizedRef: 'repo:.happier/workflows/checkout.yaml' };
        const onBranch = { ...onMain, branch: 'fix-cart' };
        const detached = { ...onMain, branch: null };
        const keyOf = (source: typeof onMain) => deriveRepositoryWorkflowLookupKeyV1({ homeId, accountId, ...source },
            mode === 'plain' ? { mode } : { mode, contentRoot: deriveAccountContentRootV2(secret) });
        const requests: string[][] = [];
        let branchRun: unknown = null;
        home.answer(repositoryHome, '/v3/automations/runs/workflow-storage', { select: input => {
            const { repositoryWorkflowLookupKeys: [first, ...rest] } = (input as { request: { repositoryWorkflowLookupKeys: string[] } }).request;
            requests.push([first!, ...rest]);
            // One row per page: the reader follows what is left.
            return { body: { repositorySummaries: [{ repositoryWorkflowLookupKey: first,
                lastRun: first === keyOf(onMain) ? { runId: 'run-main', state: 'failed', errorCode: 'workflow_tests_failed' } : branchRun }],
                remainingRepositoryWorkflowLookupKeys: rest } };
        } });
        const hook = await renderHook(() => useRepositoryWorkflowSummaries([onMain, onBranch, detached], { accountLifetime: account.accountLifetime }));
        const lastRunIds = () => [onMain, onBranch, detached].map(source => {
            const summary = hook.getCurrent().summaries?.get(repositoryWorkflowSummaryId(source));
            return summary ? summary.lastRun?.runId ?? null : undefined;
        });
        await waitForHomeGovernance(() => expect(lastRunIds()).toEqual(['run-main', null, null]));
        expect(requests).toEqual([[keyOf(onMain), keyOf(onBranch)], [keyOf(onBranch)]]);
        expect(hook.getCurrent().failed).toBe(false);

        const wake = (summary: { sourceArtifactId: string | null; automationId: string | null }) => act(async () => publishHomeAccountChange(repositoryHome,
            ['workflow-run:changed'], { changeKinds: ['account'], workflowRunChanges: new Map([['workflow-run:changed',
                { summary, attentionChanged: true, previousCursor: null }]]) }));
        requests.length = 0;
        await wake({ sourceArtifactId, automationId: null });
        await flushHookEffects({ cycles: 10 });
        expect(requests).toEqual([]);
        branchRun = { runId: 'run-branch', state: 'succeeded', errorCode: null };
        await wake({ sourceArtifactId: null, automationId: null });
        await waitForHomeGovernance(() => expect(lastRunIds()).toEqual(['run-main', 'run-branch', null]));
        expect(requests).toHaveLength(2);
        account.dispose();
    });

    it('continues partial combined summary pages cleanly across remaining sources and Automations', async () => {
        const secondSource = '00000000-0000-4000-8000-000000000002';
        const autoRun = lastRunSummary({ id: 'run-combined-cont', state: 'running', createdAt: '2026-10-21T03:00:00.000Z' });
        executeMock
            .mockResolvedValueOnce({ ok: true, result: {
                summaries: [item],
                remainingSourceArtifactIds: [secondSource],
                automationSummaries: [],
                remainingAutomationIds: ['habit-a'],
            } })
            .mockResolvedValueOnce({ ok: true, result: {
                summaries: [{ ...item, sourceArtifactId: secondSource }],
                remainingSourceArtifactIds: [],
                automationSummaries: [{ automationId: 'habit-a', lastRun: autoRun }],
                remainingAutomationIds: [],
            } });
        const hook = await renderHook(() => ({
            source: useWorkflowLibrarySummaries([sourceArtifactId, secondSource]),
            automation: useWorkflowAutomationSummaries(['habit-a']),
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().automation.summaries?.get('habit-a')?.lastRun).toEqual(autoRun));
        expect(hook.getCurrent().source.summaries?.size).toBe(2);
        expect(executeMock).toHaveBeenCalledTimes(2);
    });
});
