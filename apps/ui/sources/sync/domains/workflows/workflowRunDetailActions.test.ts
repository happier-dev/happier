import { DEPLOYMENT_VERSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { WorkflowInvocationListResultV1Reader } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

// Home HTTP and external Machine Actions are the replaced system boundaries.
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { workflowRunDetailActions: actions } = await import('./workflowRunDetailActions');
const { WorkflowActionError } = await import('./workflowActionError');
const route = '/v3/automations/runs/workflow-storage';
let serverId: string;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();
beforeEach(async () => {
    previous = storage.getState(); applied = getAppliedActiveServerSnapshot(); available = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    serverId = await home.addHome({ name: 'Run detail Home', serverUrl: 'https://workflow-run-detail.test',
        serverIdentityId: 'srv_workflow_detail', accountId: 'detail-owner', currentAccount: true });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId: 'detail-owner' } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
});
afterEach(async () => { await home.reset(); storage.setState(previous); publishAppliedActiveServerSnapshot(applied, available); });

describe('workflow Run detail Actions through Account HTTP and native RPC', () => {
    it.each([
        { code: 'action_disabled' },
        { code: 'credential_scope_denied', details: { error: 'credential_scope_denied', authorizationRefusal: 'workflow_run_purpose' } },
    ] as const)('preserves the managed Run refusal $code through Workflow presentation', async ({ code, ...extra }) => {
        const { callWorkflowAction } = await import('./callWorkflowAction');
        const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
        const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const failure = {
            ok: false, errorCode: code, error: code, requestId: 'refused-pause', ...extra,
            failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: code, httpStatus: 403 },
        } as const;
        const error = await callWorkflowAction({
            actionId: 'workflow.run.pause', input: { runId: 'run-1', expectedRevision: 2 },
            execute: createFrontDoorActionExecute({ execute: async () => failure }),
            parseResult: () => { throw new Error('Expected refusal'); },
        }).catch((refusal: unknown) => refusal);
        expect(error).toMatchObject({ rawCode: failure.errorCode, requestId: failure.requestId, failureCause: failure.failureCause });
        const action = presentActionExecutionFailure(failure);
        expect(resolveWorkflowProblemPresentation(error, 'run')).toMatchObject({
            message: action.reason, repair: 'none', repairLabel: null, technicalDetails: action.technicalDetails,
        });
    });

    it('acknowledges the observed failure through the real front door and rejects stale observations', async () => {
        const input = { runId: 'run-1', revision: 2, failedAt: '2026-10-23T10:00:00.000Z' };
        home.answer(serverId, route, { body: { runId: input.runId, attentionSeenFailureAt: input.failedAt } });
        expect(await actions.markFailureSeen(input)).toEqual({ runId: input.runId, attentionSeenFailureAt: input.failedAt });
        expect(home.requestsFor(route).map(request => request.input)).toEqual([{ operation: 'read_state.set', ...input }]);
        home.answer(serverId, route, { status: 409, body: { error: 'currentness_conflict' } });
        await expect(actions.markFailureSeen(input)).rejects.toMatchObject({ code: 'currentness_conflict' });
    });
    it('opens only the selected Run and its 500-block frozen definition with one detail and one invocation-page read', async () => {
        const run = createWorkflowRunSummaryFixture({ id: 'run-1', ownerAccountId: 'detail-owner', origin: { kind: 'direct' } });
        const event = { pluginId: 'example.events', localId: 'ready' };
        // Match the daemon's existing practical 500-item Run scale; this is evidence, not a product cap.
        const definition = createWorkflowDefinitionFixture({ blocks: Array.from({ length: 500 }, (_, index) => ({
            kind: 'wait', id: `wait-${index}`, document: { text: `Continue ${index}`, references: [], attachments: [] },
            ...(index === 0 ? { onlyWhen: { kind: 'exists' as const,
                value: { kind: 'trigger_event' as const, event, path: ['readiness'] } } } : {}),
        })) });
        const machineId = run.machineId;
        if (!machineId) throw new Error('Expected the accepted Run fixture to have a Machine');
        const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
            admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('unexpected_leaf_admission'); },
                eventOccurrence: { event, payload: { readiness: 'accepted-ready', privateNotes: 'unreferenced' } } },
            effects: { resolveTargetAvailability: async () => true }, context: { source: { kind: 'inline' }, inputs: {}, machineId,
                executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
        if (!accepted.ok) throw new Error(`fixture_materialization_failed:${accepted.error.code}`);
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: run.ownerAccountId, runId: run.id }, acceptedSnapshot: accepted.snapshot }));
        const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: run.id, ownerAccountId: run.ownerAccountId,
            access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
        home.answer(serverId, route, { select: input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected the real storage request');
            if (input.operation === 'get') return { body: { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus } };
            if (input.operation === 'invocations.list') return { body: { invocations: [], parentRevision: run.revision, keyCensus, progressEnvelopesByInvocationId: {} } };
            if (input.operation === 'run-key.census') return { body: keyCensus };
            throw new Error(`Unexpected storage operation:${input.operation}`);
        } });
        expect(home.requestsFor(route)).toHaveLength(0);
        const result = await actions.getRun(run.id);
        expect(result.run).toMatchObject(run);
        expect(result.definition).toEqual(accepted.snapshot.definition);
        expect(result.authoredDefinition).toEqual(definition);
        expect(result.acceptedContext).toMatchObject({ source: { kind: 'inline' }, machineId: run.machineId, executionTarget: { kind: 'session' }, startedBy: 'trigger' });
        expect(result.triggerEventValues).toEqual([{ event, path: ['readiness'], value: 'accepted-ready' }]);
        expect(result.callerAccess).toEqual({ canEdit: true });
        expect(result.definition.blocks).toHaveLength(500);
        // Omitted usageSummary falls back cleanly to client invocation-page usage aggregation.
        const inputs = home.requestsFor(route).map(request => request.input);
        expect(inputs).toHaveLength(2);
        expect(inputs).toEqual([
            { operation: 'get', runId: run.id, includeUsage: true, retainedHistory: true },
            expect.objectContaining({ operation: 'invocations.list', runId: run.id, progressEnvelopes: true }),
        ]);

        // Server-provided usageSummary avoids invocations.list completely.
        const runWithSummary = { ...run, usageSummary: { inputTokens: 120, outputTokens: 30, costUsd: 0.04 } };
        home.answer(serverId, route, { select: input => {
            if (input && typeof input === 'object' && 'operation' in input && input.operation === 'get') {
                return { body: { run: runWithSummary, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus } };
            }
            throw new Error(`Unexpected storage operation:${JSON.stringify(input)}`);
        } });
        const fromSummary = await actions.getRun(run.id);
        expect(fromSummary.usage).toEqual({ inputTokens: 120, outputTokens: 30, costUsd: 0.04 });
        expect(fromSummary.run.usageSummary).toEqual({ inputTokens: 120, outputTokens: 30, costUsd: 0.04 });
        const summaryStart = inputs.length;
        expect(home.requestsFor(route).slice(summaryStart).map(request => request.input)).toEqual([
            { operation: 'get', runId: run.id, includeUsage: true, retainedHistory: true },
        ]);

        // UI summary_only skips client invocation pagination when usageSummary is omitted (E2EE / older Home).
        home.answer(serverId, route, { select: input => {
            if (input && typeof input === 'object' && 'operation' in input && input.operation === 'get') {
                return { body: { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus } };
            }
            throw new Error(`Unexpected storage operation:${JSON.stringify(input)}`);
        } });
        const summaryOnly = await actions.getRun(run.id, undefined, undefined, { workflowRunUsageMode: 'summary_only' });
        expect(summaryOnly.usage).toBeUndefined();
        expect(home.requestsFor(route).slice(summaryStart + 1).map(request => request.input)).toEqual([
            { operation: 'get', runId: run.id, includeUsage: true, retainedHistory: true },
        ]);

        const withoutUsage = await actions.getRun(run.id, undefined, { includeUsage: false });
        expect(withoutUsage.run).toMatchObject(run);
        expect(withoutUsage.usage).toBeUndefined();
        expect(withoutUsage.triggerEventValues).toEqual(result.triggerEventValues);
        expect(home.requestsFor(route).slice(summaryStart + 2).map(request => request.input)).toEqual([
            { operation: 'get', runId: run.id, retainedHistory: true },
        ]);
    });

    it('asks the server index for actionable invocations without paging full detail history', async () => {
        home.answer(serverId, route, { body: { invocations: [createWorkflowInvocationIndexFixture({ id: 'inv-1', lifecycle: 'waiting_for_approval' })],
            nextCursor: 'page-2', parentRevision: 7 } });
        const result = await actions.listInvocations({ runId: 'run-1', lifecycles: ['waiting_for_approval', 'needs_attention'], cursor: 'page-1' });
        expect(home.requestsFor(route).map(request => request.input)).toEqual([expect.objectContaining({ operation: 'invocations.list',
            runId: 'run-1', cursor: 'page-1', lifecycles: ['waiting_for_approval', 'needs_attention'] })]);
        expect(result.invocations[0]?.lifecycle).toBe('waiting_for_approval');
        expect(result.parentRevision).toBe(7);
    });

    it('FIN selected hold reads the exact off-page sibling slot through the Account Action', async () => {
        home.answer(serverId, route, { body: { invocations: [createWorkflowInvocationIndexFixture({
            id: 'opinion', parentRecordId: 'root', memberOrdinal: '0', lifecycle: 'completed',
        })], parentRevision: 7 } });
        const result = await actions.listInvocations({ runId: 'run-1', parentRecordId: 'root', memberOrdinal: '0' });
        expect(home.requestsFor(route).map(request => request.input)).toEqual([expect.objectContaining({
            operation: 'invocations.list', runId: 'run-1', parentRecordId: 'root', memberOrdinal: '0',
        })]);
        expect(result.invocations[0]?.id).toBe('opinion');
    });

    it('refreshes current Plugin Workflow invocation content after the exact Run changes', async () => {
        const { PluginUiHostReadReferenceV1Schema } = await import('@happier-dev/protocol/plugins/ui/client');
        const { getAccountPluginHostReadEntry } = await import('@/components/plugins/surfaces/accountPluginHostReadResources');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { refreshWorkflowRunInvocationHistory } = await import('./workflowInvocationReads');

        const runId = 'plugin-run';
        const first = createWorkflowInvocationIndexFixture({ runId, id: 'plugin-invocation', lifecycle: 'completed', contentRevision: '1' });
        const updated = { ...first, contentRevision: '2' };
        const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
            runId, ownerAccountId: 'detail-owner', access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
        function answerProgress(index: typeof first, parentRevision: number, result: string) {
            const progress = WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'step-1', scope: [] },
                logicalInvocationRecordId: index.id, attempt: index.attempt, result,
            });
            const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', progress,
                binding: { v: 1, purpose: 'invocation_progress', accountId: keyCensus.ownerAccountId,
                    runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                    memberOrdinal: index.memberOrdinal, attempt: index.attempt },
            }));
            home.answer(serverId, route, { select: input => {
                expect(input).toMatchObject({ operation: 'invocations.list', runId, progressEnvelopes: true });
                return { body: { invocations: [index], parentRevision, keyCensus,
                    progressEnvelopesByInvocationId: { [index.id]: envelope } } };
            } });
        }

        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the mounted Account lifetime');
        const reference = PluginUiHostReadReferenceV1Schema.parse({ hostRead: 'workflow.run.invocations.list',
            input: { runId, includeContent: true } });
        const entry = getAccountPluginHostReadEntry(accountLifetime, reference);
        if (!entry) throw new Error('Expected the mounted Workflow host read');
        const expectContent = (parentRevision: number, contentRevision: string, result: string) => {
            const bytes = entry.getSnapshot().value?.bytes;
            expect(bytes && WorkflowInvocationListResultV1Reader.parse(JSON.parse(new TextDecoder().decode(bytes))))
                .toMatchObject({ parentRevision, invocationDetails: [{ index: { id: first.id, contentRevision }, progress: { result } }] });
        };

        answerProgress(first, 1, 'first committed content');
        const unsubscribe = entry.subscribe(() => undefined, true);
        try {
            await vi.waitFor(() => expectContent(1, '1', 'first committed content'));

            // A real index-only Run reader learns the revision before private content is opened.
            home.answer(serverId, route, { body: { invocations: [updated], parentRevision: 2 } });
            await refreshWorkflowRunInvocationHistory({ runId, accountLifetime, signal: new AbortController().signal });
            const readsBeforeWake = home.requestsFor(route).length;
            answerProgress(updated, 2, 'new committed content');
            publishHomeAccountChange(serverId, ['workflow-run:unrelated']);
            publishHomeAccountChange('another-home', [`workflow-run:${runId}`]);
            publishHomeAccountChange(serverId, [`workflow-run:${runId}`]);
            await vi.waitFor(() => expectContent(2, '2', 'new committed content'));
            expect(home.requestsFor(route).slice(readsBeforeWake).map(request => request.input)).toEqual([
                expect.objectContaining({ operation: 'invocations.list', runId, progressEnvelopes: true, knownContentRevisions: {} }),
            ]);
        } finally {
            unsubscribe();
        }
    });

    it('rejects a response the canonical result schema cannot accept', async () => {
        home.answer(serverId, route, { body: { invocations: [{ id: 'inv-1' }], parentRevision: 1 } });
        await expect(actions.listInvocations({ runId: 'run-1' })).rejects.toThrow();
    });

    it.each([1, 2])('reads %s changed Run page(s) after a scoped wake and keeps the opened revision frontier', async pageCount => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { workflowRunStoreKey, selectWorkflowInvocationOpened } = await import('@/sync/store/domains/workflowRuns');
        const { refreshWorkflowRunInvocationHistory } = await import('./workflowInvocationReads');
        const { subscribeVisibleWorkflowRunListInvalidation } = await import('./workflowRunListInvalidation');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the active test Account');
        const runId = `run-history-${pageCount}`;
        const { accountId } = accountLifetime.scope;
        const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
            runId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
        const stable = createWorkflowInvocationIndexFixture({ id: 'retained', runId, sequence: '1', lifecycle: 'completed', contentRevision: '1' });
        const changed = createWorkflowInvocationIndexFixture({ id: 'changed', runId, sequence: '2', lifecycle: 'completed', contentRevision: '2' });
        const later = createWorkflowInvocationIndexFixture({ id: 'later', runId, sequence: '3', lifecycle: 'completed', contentRevision: '1' });
        function page(index: typeof stable, parentRevision: number, content: string, nextCursor?: string) {
            const progress = WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'draft', scope: [] },
                logicalInvocationRecordId: index.id, attempt: index.attempt, result: content,
            });
            const progressEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', progress,
                binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
                    parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
            }));
            return { body: { invocations: [index], parentRevision, keyCensus,
                progressEnvelopesByInvocationId: { [index.id]: progressEnvelope },
                ...(nextCursor === undefined ? {} : { nextCursor }) } };
        }
        const refresh = () => refreshWorkflowRunInvocationHistory({ runId, accountLifetime, includeContent: true,
            signal: new AbortController().signal });
        const key = workflowRunStoreKey(runId, accountLifetime.scope);
        const opened = (id: string) => selectWorkflowInvocationOpened(storage.getState().workflowRunInvocationsByRunId[key], id);
        home.answer(serverId, route, page(stable, 1, 'Retained content'));
        await refresh();
        expect(opened(stable.id)?.progress.result).toBe('Retained content');

        home.answer(serverId, route, { select: raw => {
            if (raw && typeof raw === 'object' && 'cursor' in raw) return page(later, 2, 'Second changed page');
            return page(changed, 2, 'First changed page', pageCount === 2 ? 'remaining-delta' : undefined);
        } });
        const requestsBeforeWake = home.requestsFor(route).length;
        const refreshes: Promise<void>[] = [];
        const dispose = subscribeVisibleWorkflowRunListInvalidation({
            lifetime: accountLifetime, runId, isVisibleWindowLoaded: () => true,
            invalidate: () => { refreshes.push(refresh()); },
        });
        try {
            publishHomeAccountChange(serverId, ['workflow-run:another-run']);
            publishHomeAccountChange('another-home', [`workflow-run:${runId}`]);
            publishHomeAccountChange(serverId, [`workflow-run:${runId}`]);
            await Promise.all(refreshes);
            expect(refreshes).toHaveLength(1);
            const delta = { operation: 'invocations.list', runId, progressEnvelopes: true,
                knownContentRevisions: { [stable.id]: stable.contentRevision } };
            expect(home.requestsFor(route).slice(requestsBeforeWake).map(request => request.input)).toEqual([
                expect.objectContaining(delta),
                ...(pageCount === 2 ? [expect.objectContaining({ ...delta, cursor: 'remaining-delta' })] : []),
            ]);
            expect(opened(stable.id)?.progress.result).toBe('Retained content');
            expect(opened(changed.id)?.progress.result).toBe('First changed page');
            expect(opened(later.id)?.progress.result).toBe(pageCount === 2 ? 'Second changed page' : undefined);
        } finally {
            dispose();
        }
    });

    it.each([
        { code: 'content_unavailable', failurePage: 'first page' },
        { code: 'content_unavailable', failurePage: 'continuation' },
        { code: 'invalid_input', failurePage: 'first page' },
        { code: 'invalid_input', failurePage: 'continuation' },
    ] as const)('retains readable exact progress when $code occurs on the $failurePage', async ({ code, failurePage }) => {
        const { readWorkflowRunInvocationProgress } = await import('./workflowInvocationReads');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the active test Account');
        const runId = 'progress-run';
        const { accountId } = accountLifetime.scope;
        const invocationIds = ['first-readable', 'unreadable', 'last-readable'];
        const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
            runId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: null, callerDataEncryptionKey: null, visibleTeamId: null, recipients: [],
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
        const rows = invocationIds.map((id, ordinal) => {
            const index = createWorkflowInvocationIndexFixture({
                id, runId, sequence: String(ordinal), memberOrdinal: String(ordinal), lifecycle: 'completed',
            });
            const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain',
                binding: {
                    v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
                    sequence: index.sequence, parentRecordId: index.parentRecordId,
                    memberOrdinal: index.memberOrdinal, attempt: index.attempt,
                },
                progress: WorkflowProgressEnvelopeV1Schema.parse({
                    kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: index.attempt,
                    logicalInvocationRecordId: id, invocationPath: { blockId: id, scope: [] }, result: id,
                }),
            }));
            return { index, envelope };
        });
        const unreadableMember = { status: 422, body: { error: code } };
        const page = (row: typeof rows[number], nextCursor?: string) => ({
            body: {
                invocations: [row.index], parentRevision: 1, keyCensus,
                progressEnvelopesByInvocationId: { [row.index.id]: row.envelope },
                ...(nextCursor === undefined ? {} : { nextCursor }),
            },
        });
        home.answer(serverId, route, { select: raw => {
            const input = raw as { invocationId?: string; invocationIds?: string[]; cursor?: string };
            if (input.invocationIds) {
                if (failurePage === 'continuation' && input.cursor === undefined) return page(rows[0]!, 'progress-page-2');
                return unreadableMember;
            }
            if (input.invocationId === 'unreadable') return unreadableMember;
            const row = rows.find(row => row.index.id === input.invocationId);
            if (!row) throw new Error('Expected an exact invocation selection');
            return page(row);
        } });

        await expect(readWorkflowRunInvocationProgress({
            runId, invocationIds, accountLifetime, signal: new AbortController().signal,
        })).rejects.toMatchObject({ code, failureCause: { httpStatus: 422 } });
        const facts = storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId, accountLifetime.scope)]?.factsById;
        expect(facts?.['first-readable']?.opened?.progress.result).toBe('first-readable');
        expect(facts?.['last-readable']?.opened?.progress.result).toBe('last-readable');
        expect(facts?.unreadable?.opened).toBeUndefined();

        const requests = home.requestsFor(route);
        expect(requests).toHaveLength(4);
        for (const request of requests) {
            expect(request).toMatchObject({ method: 'POST', serverId, token: expect.any(String),
                input: { operation: 'invocations.list', runId, progressEnvelopes: true } });
        }
        expect(requests[0]!.input).toMatchObject({ invocationIds });
        if (failurePage === 'continuation') {
            expect(requests[1]!.input).toMatchObject({ invocationIds, cursor: 'progress-page-2' });
        }
        const individualIds = requests.flatMap(({ input }) => {
            const { invocationId } = input as { invocationId?: string };
            return invocationId === undefined ? [] : [invocationId];
        });
        expect(individualIds.sort()).toEqual(failurePage === 'continuation'
            ? ['last-readable', 'unreadable'] : ['first-readable', 'last-readable', 'unreadable']);
    });

    it('reopens the same retained experiment for a viewer and preserves the refusal for each exact reading', async () => {
        const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
        const { renderHook, act } = await import('@/dev/testkit/hooks/renderHook');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useExperimentRunView } = await import('@/components/experiments/useExperimentRunView');
        const { useExperimentTryDetail } = await import('@/components/experiments/useExperimentTryDetail');
        const owner = 'detail-owner';
        const viewer = 'detail-viewer';
        const ownerToken = createAccountTokenForTests(owner, { currentAccount: true });
        const viewerToken = createAccountTokenForTests(viewer, { currentAccount: true });
        const run = createWorkflowRunSummaryFixture({ id: 'shared-comparison', ownerAccountId: owner, state: 'succeeded' });
        const sourceRun = 'private-measurements';
        const reading = (id: string, runId: string, value: number, revision: string) => ({
            source: { invocation: { runId, invocationRecordId: id, invocationAttempt: '0' }, environment: 'bench', runner: 'bench-machine', revision },
            reading: { kind: 'value', measure: 'p95', subject: 'checkout', unit: 'ms',
                period: { from: 100, to: 200 }, value, coverage: 'complete' },
        });
        const before = reading('today', run.id, 24, 'a'.repeat(40));
        const first = reading('private-one', sourceRun, 11, 'b'.repeat(40));
        const second = reading('private-two', sourceRun, 13, 'b'.repeat(40));
        const own = reading('measured-here', run.id, 30, 'c'.repeat(40));
        function storedRow(runId: string, id: string, sequence: string, progressFields: object) {
            const index = createWorkflowInvocationIndexFixture({ id, runId, sequence, lifecycle: 'completed' });
            const progress = WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: index.attempt,
                logicalInvocationRecordId: id, invocationPath: { blockId: id, scope: [] }, ...progressFields,
            });
            return { index, envelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner, runId,
                    recordId: id, sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
                progress,
            })) };
        }
        const retained = storedRow(run.id, 'evaluate-compared', '0', { result: {
            mode: 'compare', candidates: [
                { index: 0, name: 'Today', revision: before.source.revision, readings: [before] },
                { index: 1, name: 'Kept candidate', revision: first.source.revision, readings: [first, second] },
                { index: 2, name: 'Measured here', revision: own.source.revision, readings: [own] },
            ], comparison: { candidates: [{ id: 'private-one', comparison: 'better' }] },
        } });
        const sourceRows = [first, second].map((item, index) =>
            storedRow(sourceRun, item.source.invocation.invocationRecordId, String(index), { reading: item, result: { privateNote: `owner-only-${index}` } }));
        function page(runId: string, access: 'owner' | 'view', rows: readonly ReturnType<typeof storedRow>[]) {
            return { body: { invocations: rows.map(row => row.index), parentRevision: 1,
                progressEnvelopesByInvocationId: Object.fromEntries(rows.map(row => [row.index.id, row.envelope])),
                keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({
                    runId, ownerAccountId: owner, access, encryptionMode: 'plain',
                    dataEncryptionKey: null, callerDataEncryptionKey: null, visibleTeamId: null, recipients: [],
                    ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
                }),
            } };
        }
        // Only the Home HTTP boundary is replaced. Both account lifetimes, retained opening,
        // try projection, exact batching and translation of the refusal run as shipped.
        home.answer(serverId, route, { select: (raw, { init }) => {
            const bearer = new Headers(init?.headers).get('authorization');
            const access = bearer === `Bearer ${ownerToken}` ? 'owner' : bearer === `Bearer ${viewerToken}` ? 'view' : null;
            if (access === null) throw new Error('Expected the credential of one of the two test Accounts');
            const input = raw as { operation: string; runId: string };
            if (input.operation !== 'invocations.list') throw new Error(`Unexpected storage operation: ${input.operation}`);
            if (input.runId === run.id) return page(run.id, access, [retained]);
            if (input.runId !== sourceRun) throw new Error('Expected only the addressed source Run');
            return access === 'owner' ? page(sourceRun, access, sourceRows) : { status: 404, body: { error: 'run_not_found' } };
        } });

        const open = async () => {
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected an active test Account');
            const initialProps: { openId: string | null } = { openId: null };
            const hook = await renderHook(({ openId }) => {
                const { view, experiment } = useExperimentRunView({ run, accountLifetime, title: 'Checkout', maxTries: null });
                const tryEvidence = { accountLifetime, experiment };
                return { view, tryEvidence, detail: useExperimentTryDetail(view, openId, tryEvidence) };
            }, { initialProps });
            await act(async () => vi.waitFor(() => expect(hook.getCurrent().view?.tries[0]).toMatchObject({
                id: 'compare-trials:1', name: 'Kept candidate', value: 12,
            })));
            return hook;
        };
        const exactRequests = () => home.requestsFor(route).filter(request =>
            (request.input as { runId?: string }).runId === sourceRun);

        const ownerPage = await open();
        expect(exactRequests()).toHaveLength(0);
        await ownerPage.rerender({ openId: 'compare-trials:1' });
        await act(async () => vi.waitFor(() => expect(ownerPage.getCurrent().detail.evidence).toMatchObject([
            { kind: 'opened', reading: first, progress: { result: { privateNote: 'owner-only-0' } } },
            { kind: 'opened', reading: second, progress: { result: { privateNote: 'owner-only-1' } } },
        ])));
        // What this Run measured itself is on the page already: opening it asks for nothing.
        const asked = home.requestsFor(route).length;
        await ownerPage.rerender({ openId: 'compare-trials:2' });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
        expect(ownerPage.getCurrent().detail).toMatchObject({ item: { name: 'Measured here', value: 30 }, evidence: [] });
        expect(home.requestsFor(route)).toHaveLength(asked);
        await ownerPage.unmount();

        await home.switchAccount(serverId, viewer, { token: viewerToken });
        // Publish the test Account's profile scope as in the owner setup. The Home
        // selects the evidence response using the real request's stored bearer.
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.getState().activateProfileScope({ serverId, accountId: viewer });
        const viewerPage = await open();
        expect(exactRequests()).toHaveLength(1);
        await viewerPage.rerender({ openId: 'compare-trials:1' });
        await act(async () => vi.waitFor(() => {
            const { item, evidence } = viewerPage.getCurrent().detail;
            expect(item).toMatchObject({ name: 'Kept candidate', value: 12 });
            expect(evidence.some(item => 'progress' in item)).toBe(false);
            expect(evidence).toMatchObject([
                { kind: 'refused', reading: first, error: { code: 'run_not_found', rawCode: 'run_not_found', failureCause: { httpStatus: 404 } } },
                { kind: 'refused', reading: second, error: { code: 'run_not_found', rawCode: 'run_not_found', failureCause: { httpStatus: 404 } } },
            ]);
        }));
        // The retained numbers stay, and the reason stands once under both readings.
        const { ExperimentTryDetails } = await import('@/components/experiments/ExperimentTryDetails');
        const { renderScreen } = await import('@/dev/testkit');
        const { createElement } = await import('react');
        const { view, tryEvidence } = viewerPage.getCurrent();
        const shown = await renderScreen(createElement(ExperimentTryDetails, { view: view!, openId: 'compare-trials:1', tryEvidence }));
        await act(async () => vi.waitFor(() => expect(shown.getTextContent()).toContain('you don’t have access to it')));
        expect(shown.getTextContent().split('you don’t have access to it')).toHaveLength(2);
        expect(shown.getTextContent()).toContain('12');
        await shown.unmount();
        await viewerPage.unmount();
        expect(exactRequests()).toMatchObject([ownerToken, viewerToken, viewerToken].map(token => ({
            token, input: { operation: 'invocations.list', runId: sourceRun, progressEnvelopes: true, invocationIds: ['private-one', 'private-two'] },
        })));
    });

    it('does not split an exact progress request when the Run refuses access', async () => {
        const { readWorkflowRunInvocationProgress } = await import('./workflowInvocationReads');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the active test Account');
        home.answer(serverId, route, { status: 403, body: { error: 'run_access_denied' } });
        const invocationIds = ['first', 'second'];
        await expect(readWorkflowRunInvocationProgress({
            runId: 'refused-run', invocationIds, accountLifetime, signal: new AbortController().signal,
        })).rejects.toMatchObject({ code: 'run_access_denied' });
        expect(home.requestsFor(route)).toEqual([
            expect.objectContaining({ input: expect.objectContaining({ invocationIds }) }),
        ]);
    });

    it('W3-08: decodes the Workflow invocation page once in the Workflow owner and rejects malformed injected results', async () => {
        const index = createWorkflowInvocationIndexFixture({ runId: 'run-1', id: 'inv-1', lifecycle: 'completed', contentRevision: '1' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1',
            blockKind: 'step',
            attempt: index.attempt,
            logicalInvocationRecordId: index.id,
            invocationPath: { blockId: 'step-1', scope: [] },
            result: 'ok',
        });
        const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain',
            binding: {
                v: 1,
                purpose: 'invocation_progress',
                accountId: 'detail-owner',
                runId: 'run-1',
                recordId: index.id,
                sequence: index.sequence,
                parentRecordId: index.parentRecordId,
                memberOrdinal: index.memberOrdinal,
                attempt: index.attempt,
            },
            progress,
        }));
        const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
            runId: 'run-1',
            ownerAccountId: 'detail-owner',
            access: 'owner',
            encryptionMode: 'plain',
            dataEncryptionKey: null,
            callerDataEncryptionKey: null,
            recipients: [],
            visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
        home.answer(serverId, route, {
            body: {
                invocations: [index],
                parentRevision: 2,
                keyCensus,
                progressEnvelopesByInvocationId: { [index.id]: envelope },
            },
        });

        const parseSpy = vi.spyOn(WorkflowInvocationListResultV1Reader, 'parse');
        try {
            const result = await actions.listInvocations({ runId: 'run-1', includeContent: true });
            expect(result.invocations).toHaveLength(1);
            expect(result.invocationDetails).toHaveLength(1);
            expect(parseSpy).toHaveBeenCalledTimes(1);
        } finally {
            parseSpy.mockRestore();
        }

        const { createWorkflowRunDetailActions } = await import('./workflowRunDetailActions');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const customActions = createWorkflowRunDetailActions({
            execute: createFrontDoorActionExecute({
                execute: async () => ({ ok: true, result: { invocations: [{ id: 'bad' }], parentRevision: 1 } }),
            }),
        });
        await expect(customActions.listInvocations({ runId: 'run-1' })).rejects.toThrow();
    });

    it('surfaces a closed currentness error a control caller can branch on', async () => {
        home.answer(serverId, route, { status: 409, body: { error: 'currentness_conflict' } });
        const failure = await actions.pauseRun({ runId: 'run-1', expectedRevision: 3 }).catch((value: unknown) => value);
        expect(failure).toBeInstanceOf(WorkflowActionError);
        expect((failure as InstanceType<typeof WorkflowActionError>).code).toBe('currentness_conflict');
    });

    it.each([
        { newest: 'still runs', pause: true, asked: [3, 9] },
        { newest: 'was paused or ended meanwhile', pause: false, asked: [3] },
    ])('pauses at the newest revision once more only while the Run $newest', async ({ pause, asked }) => {
        const run = createWorkflowRunSummaryFixture({ id: 'run-1', ownerAccountId: 'detail-owner', origin: { kind: 'direct' }, revision: 9, availability: { pause } });
        const stored = await createWorkflowRunListStorageFixture({ runs: [run], definition: createWorkflowDefinitionFixture({
            blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }] }) });
        const revisions: unknown[] = [];
        home.answer(serverId, route, { select: input => {
            if (!input || typeof input !== 'object' || !('operation' in input)) throw new Error('Expected the real storage request');
            if (input.operation === 'get') return { body: { run, acceptedEnvelope: stored.acceptedEnvelopesByRunId[run.id],
                checkpointEnvelope: null, resultEnvelope: null, keyCensus: stored.keyCensusByRunId[run.id] } };
            if (input.operation !== 'pause' || !('expectedRevision' in input)) throw new Error(`Unexpected storage operation:${input.operation}`);
            revisions.push(input.expectedRevision);
            return input.expectedRevision === 9 ? { body: { run, intent: 'pause_requested' } } : { status: 409, body: { error: 'currentness_conflict' } };
        } });
        const pressed = actions.pauseCurrentRun({ runId: 'run-1', expectedRevision: 3 }, () => true);
        await (pause ? expect(pressed).resolves.toMatchObject({ intent: 'pause_requested' })
            : expect(pressed).rejects.toMatchObject({ code: 'currentness_conflict' }));
        expect(revisions).toEqual(asked);
    });

    it('preserves the front-door policy refusal without fabricating a Workflow failure', async () => {
        const actionsSettingsV1 = normalizeActionsSettingsV1({ v: 1, actions: { 'workflow.run.get': { enabled: false } } });
        home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1 } });
        const failure = await actions.getRun('run-1').catch((value: unknown) => value);
        expect(failure).toBeInstanceOf(WorkflowActionError);
        expect((failure as InstanceType<typeof WorkflowActionError>).code).toBe('action_disabled');
        expect((failure as InstanceType<typeof WorkflowActionError>).failure).toBeNull();
        expect((failure as InstanceType<typeof WorkflowActionError>).rawCode).toBe('action_disabled');
    });

    it('sends the expected control revision and returns durable intent rather than a stop receipt', async () => {
        const run = createWorkflowRunSummaryFixture({ id: 'run-1' });
        home.answer(serverId, route, { body: { run, intent: 'cancel_requested' } });
        const result = await actions.cancelRun({ runId: 'run-1', expectedRevision: 4 });
        expect(home.requestsFor(route).map(request => request.input)).toEqual([{ operation: 'cancel', runId: 'run-1', expectedRevision: 4 }]);
        expect(result.intent).toBe('cancel_requested');
    });

    it('keeps the Home’s typed deployment refusal when stopping a Run', async () => {
        const run = createWorkflowRunSummaryFixture({ id: 'run-1' });
        const onStop = { actionId: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, status: 'refused',
            result: { error: 'deployment_conflict', details: { reason: 'deployment_version_allocation_changed' } } };
        home.answer(serverId, route, { body: { run, intent: 'cancelled', onStop } });
        await expect(actions.cancelCurrentRun({ runId: 'run-1', expectedRevision: 4 }, () => true))
            .resolves.toMatchObject({ intent: 'cancelled', onStop });
    });

    it('targets workspace restoration at the exact Run Machine over the native relay', async () => {
        const received: unknown[] = [];
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://workflow-run-detail.test',
            serverIdentityId: 'srv_workflow_detail', accountId: 'detail-owner', machineId: 'machine-1',
            actionId: 'workflow.run.resume', tokenEpoch: 0, execute: (input, context) => {
                received.push({ input, target: context.target });
                return { run: createWorkflowRunSummaryFixture({ id: 'run-1', state: 'queued', revision: 5 }),
                    intent: 'resumed', createdByRequest: true };
            } });
        setRuntimeFetch(async (url, init) => await boundary.handle(new URL(String(url)), init) ?? home.request(url, init));
        const input = { mode: 'recover' as const, runId: 'run-1', expectedRevision: 4, invocations: [{ kind: 'restore_workspace' as const,
            invocation: { recordId: 'inv-1' }, conversation: 'fresh_agent' as const, input: { kind: 'original' as const } }] };
        await expect(actions.restoreWorkspace(input, 'machine-1')).resolves.toMatchObject({
            intent: 'resumed', run: { id: 'run-1', state: 'queued', revision: 5 },
        });
        expect(received).toEqual([{ input, target: { kind: 'machine', machineId: 'machine-1' } }]);
        expect(home.requestsFor(route)).toEqual([]);
    });
});
