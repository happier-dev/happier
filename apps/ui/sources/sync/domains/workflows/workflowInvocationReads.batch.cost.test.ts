import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareWorkflowGoalCandidatesV1, type WorkflowGoalVersionV1 } from '@happier-dev/protocol/workflows/workflowGoalComparisonV1';
import type { WorkflowGoalConditionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRevisionAddressedReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import {
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { WorkflowProgressEnvelopeV1, WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { selectWorkflowInvocationCurrentOpened, selectWorkflowRunWindowInvocations, workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
const { readWorkflowRunInvocationProgress, refreshWorkflowRunInvocationHistory } = await import('./workflowInvocationReads');

const { projectExperimentRun } = await import('./experimentRun');

const route = '/v3/automations/runs/workflow-storage';
let serverId: string;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();

function createPlainCensus(runId: string, accountId: string) {
    return WorkflowRunRecipientCensusResponseV1Schema.parse({
        runId,
        ownerAccountId: accountId,
        access: 'owner',
        encryptionMode: 'plain',
        dataEncryptionKey: null,
        callerDataEncryptionKey: null,
        visibleTeamId: null,
        recipients: [],
        ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
}

function createSealedProgressRow(params: Readonly<{
    accountId: string;
    runId: string;
    id: string;
    ordinal: number;
    lifecycle?: WorkflowInvocationLifecycleV1;
    parentRecordId?: string;
    progress?: Partial<WorkflowProgressEnvelopeV1>;
}>) {
    const index = createWorkflowInvocationIndexFixture({
        id: params.id,
        runId: params.runId,
        sequence: String(params.ordinal),
        memberOrdinal: String(params.ordinal),
        lifecycle: params.lifecycle ?? 'completed',
        ...(params.parentRecordId === undefined ? {} : { parentRecordId: params.parentRecordId }),
    });
    const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: {
            v: 1,
            purpose: 'invocation_progress',
            accountId: params.accountId,
            runId: params.runId,
            recordId: params.id,
            sequence: index.sequence,
            parentRecordId: index.parentRecordId,
            memberOrdinal: index.memberOrdinal,
            attempt: index.attempt,
        },
        progress: WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1',
            blockKind: 'step',
            attempt: index.attempt,
            logicalInvocationRecordId: params.id,
            invocationPath: { blockId: params.id, scope: [] },
            ...(params.progress ?? { result: `result:${params.id}` }),
        }),
    }));
    return { index, envelope };
}

beforeEach(async () => {
    previous = storage.getState();
    applied = getAppliedActiveServerSnapshot();
    available = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    serverId = await home.addHome({
        name: 'Workflow Batch Home',
        serverUrl: 'https://workflow-batch-reads.test',
        serverIdentityId: 'srv_workflow_batch',
        accountId: 'batch-owner',
        currentAccount: true,
    });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId: 'batch-owner' } });
    home.answer(serverId, '/v1/account/encryption/currentness', {
        body: createPlainAccountEncryptionCurrentnessFixture(),
    });
});

afterEach(async () => {
    await home.reset();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

describe('readWorkflowRunInvocationProgress microtask batching cost contract', () => {
    it('coalesces 10 concurrent single-step progress reads into 1 batched invocations.list HTTP request and 1 store write', async () => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected active test Account lifetime');
        const runId = 'test-run-10-steps';
        const { accountId } = accountLifetime.scope;
        const keyCensus = createPlainCensus(runId, accountId);
        const rows = Array.from({ length: 10 }, (_, ordinal) =>
            createSealedProgressRow({ accountId, runId, id: `step-${ordinal}`, ordinal }),
        );
        const rowsById = new Map(rows.map((row) => [row.index.id, row]));

        home.answer(serverId, route, {
            select: (raw) => {
                const input = raw as { invocationId?: string; invocationIds?: string[] };
                const ids = input.invocationIds ?? (input.invocationId ? [input.invocationId] : []);
                const selected = ids.map((id) => {
                    const row = rowsById.get(id);
                    if (!row) throw new Error(`Unexpected invocationId:${id}`);
                    return row;
                });
                return {
                    body: {
                        invocations: selected.map((row) => row.index),
                        parentRevision: 10,
                        keyCensus,
                        progressEnvelopesByInvocationId: Object.fromEntries(
                            selected.map((row) => [row.index.id, row.envelope]),
                        ),
                    },
                };
            },
        });

        let storeWrites = 0;
        const unsubscribe = storage.subscribe(() => {
            storeWrites += 1;
        });
        try {
            await Promise.all(
                rows.map((row) =>
                    readWorkflowRunInvocationProgress({
                        runId,
                        invocationId: row.index.id,
                        accountLifetime,
                        signal: new AbortController().signal,
                    }),
                ),
            );
        } finally {
            unsubscribe();
        }

        const requests = home.requestsFor(route);
        expect(requests).toHaveLength(1);
        expect(requests[0]!.input).toMatchObject({
            operation: 'invocations.list',
            runId,
            invocationIds: rows.map((row) => row.index.id),
            progressEnvelopes: true,
        });
        expect(storeWrites).toBe(1);

        const facts = storage.getState().workflowRunInvocationsByRunId[
            workflowRunStoreKey(runId, accountLifetime.scope)
        ]?.factsById;
        for (const row of rows) {
            expect(facts?.[row.index.id]?.opened?.progress.result).toBe(`result:${row.index.id}`);
        }
    });

    it('deduplicates repeated same-tick reads of one unopened ancestor into 1 single-ID request', async () => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected active test Account lifetime');
        const runId = 'test-run-shared-ancestor';
        const { accountId } = accountLifetime.scope;
        const keyCensus = createPlainCensus(runId, accountId);
        const ancestor = createSealedProgressRow({ accountId, runId, id: 'if-ancestor', ordinal: 0 });

        home.answer(serverId, route, {
            body: {
                invocations: [ancestor.index],
                parentRevision: 2,
                keyCensus,
                progressEnvelopesByInvocationId: { [ancestor.index.id]: ancestor.envelope },
            },
        });

        let storeWrites = 0;
        const unsubscribe = storage.subscribe(() => {
            storeWrites += 1;
        });
        try {
            await Promise.all(
                Array.from({ length: 5 }, () =>
                    readWorkflowRunInvocationProgress({
                        runId,
                        invocationId: ancestor.index.id,
                        accountLifetime,
                        signal: new AbortController().signal,
                    }),
                ),
            );
        } finally {
            unsubscribe();
        }

        const requests = home.requestsFor(route);
        expect(requests).toHaveLength(1);
        expect(requests[0]!.input).toMatchObject({
            operation: 'invocations.list',
            runId,
            invocationId: ancestor.index.id,
            progressEnvelopes: true,
        });
        expect('invocationIds' in (requests[0]!.input as Record<string, unknown>)).toBe(false);
        expect(storeWrites).toBe(1);
    });

    it('isolates an unreadable invocation failure to only its caller while resolving readable siblings', async () => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected active test Account lifetime');
        const runId = 'test-run-partial-failure';
        const { accountId } = accountLifetime.scope;
        const keyCensus = createPlainCensus(runId, accountId);
        const readableA = createSealedProgressRow({ accountId, runId, id: 'readable-a', ordinal: 0 });
        const readableC = createSealedProgressRow({ accountId, runId, id: 'readable-c', ordinal: 2 });

        home.answer(serverId, route, {
            select: (raw) => {
                const input = raw as { invocationId?: string; invocationIds?: string[] };
                if (input.invocationIds || input.invocationId === 'unreadable-b') {
                    return { status: 422, body: { error: 'content_unavailable' } };
                }
                const row = input.invocationId === 'readable-a' ? readableA : readableC;
                return {
                    body: {
                        invocations: [row.index],
                        parentRevision: 3,
                        keyCensus,
                        progressEnvelopesByInvocationId: { [row.index.id]: row.envelope },
                    },
                };
            },
        });

        const [outcomeA, outcomeB, outcomeC] = await Promise.allSettled([
            readWorkflowRunInvocationProgress({
                runId,
                invocationId: 'readable-a',
                accountLifetime,
                signal: new AbortController().signal,
            }),
            readWorkflowRunInvocationProgress({
                runId,
                invocationId: 'unreadable-b',
                accountLifetime,
                signal: new AbortController().signal,
            }),
            readWorkflowRunInvocationProgress({
                runId,
                invocationId: 'readable-c',
                accountLifetime,
                signal: new AbortController().signal,
            }),
        ]);

        expect(outcomeA.status).toBe('fulfilled');
        expect(outcomeC.status).toBe('fulfilled');
        expect(outcomeB.status).toBe('rejected');
        if (outcomeB.status === 'rejected') {
            expect(outcomeB.reason).toMatchObject({
                code: 'content_unavailable',
                failureCause: { httpStatus: 422 },
            });
        }
        const facts = storage.getState().workflowRunInvocationsByRunId[
            workflowRunStoreKey(runId, accountLifetime.scope)
        ]?.factsById;
        expect(facts?.['readable-a']?.opened?.progress.result).toBe('result:readable-a');
        expect(facts?.['readable-c']?.opened?.progress.result).toBe('result:readable-c');
        expect(facts?.['unreadable-b']?.opened).toBeUndefined();
    });

    it('drops callers that abort before microtask flush and never mixes distinct runs', async () => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected active test Account lifetime');
        const { accountId } = accountLifetime.scope;
        const runAlpha = 'run-alpha';
        const runBeta = 'run-beta';
        const alphaLive = createSealedProgressRow({ accountId, runId: runAlpha, id: 'alpha-live', ordinal: 0 });
        const betaLive = createSealedProgressRow({ accountId, runId: runBeta, id: 'beta-live', ordinal: 0 });

        home.answer(serverId, route, {
            select: (raw) => {
                const input = raw as { runId: string; invocationId?: string };
                const row = input.runId === runAlpha ? alphaLive : betaLive;
                return {
                    body: {
                        invocations: [row.index],
                        parentRevision: 1,
                        keyCensus: createPlainCensus(input.runId, accountId),
                        progressEnvelopesByInvocationId: { [row.index.id]: row.envelope },
                    },
                };
            },
        });

        const abortedController = new AbortController();
        const abortedPromise = readWorkflowRunInvocationProgress({
            runId: runAlpha,
            invocationId: 'alpha-aborted',
            accountLifetime,
            signal: abortedController.signal,
        });
        abortedController.abort();

        await Promise.all([
            abortedPromise,
            readWorkflowRunInvocationProgress({
                runId: runAlpha,
                invocationId: 'alpha-live',
                accountLifetime,
                signal: new AbortController().signal,
            }),
            readWorkflowRunInvocationProgress({
                runId: runBeta,
                invocationId: 'beta-live',
                accountLifetime,
                signal: new AbortController().signal,
            }),
        ]);

        const requests = home.requestsFor(route);
        expect(requests).toHaveLength(2);
        expect(requests.map((req) => req.input)).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ runId: runAlpha, invocationId: 'alpha-live' }),
                expect.objectContaining({ runId: runBeta, invocationId: 'beta-live' }),
            ]),
        );
    });
});

describe('reopening experiment outcomes through Workflow invocation history', () => {
    it('opens 2 and 20 tries in one request each and keeps a contradictory confirmation beside the original measure', async () => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected active test Account lifetime');
        const { accountId } = accountLifetime.scope;
        const signal = new AbortController().signal;

        const reopen = async (count: number, moved: boolean) => {
            const runId = `experiment-${count}`;
            const settled = count - 2;
            const best = { runId, invocationRecordId: `measure-${settled}`, invocationAttempt: '0' };
            const rows = [
                ...Array.from({ length: count }, (_, iteration) => {
                    const frameId = `trial-${iteration}`;
                    const scope = [{ kind: 'iteration' as const, blockId: 'trials', index: iteration }];
                    const row = { accountId, runId };
                    const isQueued = iteration === count - 1;
                    const frame = createSealedProgressRow({
                        ...row, id: frameId, ordinal: iteration * 3,
                        lifecycle: isQueued ? 'waiting_for_capacity' : 'completed',
                        progress: {
                            blockKind: 'loop', invocationPath: { blockId: 'trials', scope },
                            frame: { ownerBlockId: 'trials', source: { kind: 'iteration', index: String(iteration) } },
                            container: { kind: 'body', nextBlockOrdinal: isQueued ? '0' : moved ? '1' : '2',
                                ...(moved && !isQueued && { sequenceCursor: { revision: 1, passed: ['evaluate', 'measure'], ahead: [] } }) },
                        },
                    });
                    if (isQueued) return [frame];
                    return [frame, createSealedProgressRow({
                        ...row, id: `measure-${iteration}`, ordinal: iteration * 3 + 1, parentRecordId: frameId,
                        progress: {
                            invocationPath: { blockId: 'measure', scope },
                            execution: { kind: 'session_ready', sessionId: 'measurement-session' },
                            usage: { costUsd: 2 },
                            result: { readings: [iteration === settled ? 7 : 12] },
                        },
                    }), createSealedProgressRow({
                        ...row, id: `evaluate-${iteration}`, ordinal: iteration * 3 + 2, parentRecordId: frameId,
                        progress: {
                            invocationPath: { blockId: 'evaluate', scope },
                            result: { best: iteration === settled ? best : null },
                        },
                    })];
                }).flat(),
                createSealedProgressRow({
                    accountId, runId, id: 'confirm-result', ordinal: count * 3,
                    progress: {
                        invocationPath: { blockId: 'confirm', scope: [] },
                        result: { readings: [11], verdict: 'not_met' },
                    },
                }),
            ];
            home.answer(serverId, route, {
                body: {
                    invocations: rows.map((row) => row.index),
                    parentRevision: 1,
                    keyCensus: createPlainCensus(runId, accountId),
                    progressEnvelopesByInvocationId: Object.fromEntries(rows.map((row) => [row.index.id, row.envelope])),
                },
            });
            const before = home.requestsFor(route).length;
            await refreshWorkflowRunInvocationHistory({ runId, accountLifetime, signal, includeContent: true });
            expect(home.requestsFor(route).length - before).toBe(1);
            const history = storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId, accountLifetime.scope)];
            const invocations = selectWorkflowRunWindowInvocations(history, 'history').map((index) => ({
                index,
                progress: selectWorkflowInvocationCurrentOpened(history, index.id)?.progress,
            }));
            return projectExperimentRun(createWorkflowRunSummaryFixture({ id: runId }), invocations);
        };

        for (const [count, moved] of [[2, false], [20, true]] as const) {
            const result = await reopen(count, moved);
            expect(result.attempts).toHaveLength(count);
            expect(result.attempts.at(-2)).toMatchObject({ measurement: { result: { readings: [7] } },
                usage: { costUsd: 2 }, usageCoverage: 'complete' });
            expect(result.best).toBeUndefined();
            expect(result.keptVersion).toEqual({ status: 'pending' });
            expect(result.attempts.at(-1)).toMatchObject({ state: 'queued' });
            expect(result.attempts.at(-1)?.measurement?.result).toBeUndefined();
            expect(result.confirmation?.result).toEqual({ readings: [11], verdict: 'not_met' });
        }
    });

    it('reopens every compared reading and the retained payment judgment, with a contradictory confirmation', async () => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected active test Account lifetime');
        const { accountId } = accountLifetime.scope;
        const runId = 'experiment-payment-comparison';
        const period = { from: 0, to: 300_000 };
        const subject = 'pricing page';
        function reading(id: string, revision: string, measure: string, unit: string, value: number) {
            return {
                reading: { kind: 'value', measure, unit, value, subject, period, coverage: 'complete' },
                source: { invocation: { runId, invocationRecordId: id, invocationAttempt: '0' }, revision, runner: 'bench', environment: 'pricing' },
            } satisfies WorkflowRevisionAddressedReadingV1;
        }
        const baseline = reading('baseline-price', 'original', 'load', 's', 3.4);
        const baselinePayments = reading('baseline-payments', 'original', 'payment-success', '%', 100);
        const first = reading('first-price', 'first-version', 'load', 's', 1.8);
        const firstPayments = reading('first-payments', 'first-version', 'payment-success', '%', 100);
        const second = reading('second-price', 'second-version', 'load', 's', 1.2);
        const secondPayments = reading('second-payments', 'second-version', 'payment-success', '%', 0);
        const confirmed = reading('fresh-price', 'first-version', 'load', 's', 2.2);
        const conditions = [
            { id: 'speed', name: 'Load time', kind: 'measure', measure: 'load', subject, unit: 's',
                comparator: 'lte', target: '2', precision: 1, proof: 'self', mustStay: false },
            { id: 'payments', name: 'Payments work', kind: 'measure', measure: 'payment-success', subject, unit: '%',
                comparator: 'gte', target: '100', precision: 0, proof: 'self', mustStay: true },
        ] satisfies WorkflowGoalConditionV1[];
        function version(load: ReturnType<typeof reading>, payments: ReturnType<typeof reading>): WorkflowGoalVersionV1 {
            const { source } = load;
            const selected = [['speed', load], ['payments', payments]] as const;
            const revision = 'pricing-goal';
            return {
                id: source.invocation.invocationRecordId,
                expected: { revision, basis: source, selections: selected.map(([conditionId, value]) => ({
                    conditionId, invocation: value.source.invocation, period,
                })) },
                evidence: selected.map(([conditionId, value]) => ({ conditionId, revision, reading: value })),
            };
        }
        const comparison = compareWorkflowGoalCandidatesV1({
            conditions,
            baseline: version(baseline, baselinePayments),
            candidates: [version(first, firstPayments), version(second, secondPayments)],
            repeat: { count: 1 },
        });
        expect(comparison.bestCandidateIds).toEqual(['first-price']);
        expect(comparison.candidates[1]).toMatchObject({ comparison: 'worse', reason: 'guard_failed' });
        const coordinate = (blockId: string, index: number) => ({ kind: 'iteration' as const, blockId, index });
        const compareFirst = coordinate('compare-trials', 0);
        const compareSecond = coordinate('compare-trials', 1);
        const row = { accountId, runId };
        function report(accepted: WorkflowRevisionAddressedReadingV1, blockId: string, scope: ReturnType<typeof coordinate>[], ordinal: number) {
            return createSealedProgressRow({ ...row, ordinal, id: accepted.source.invocation.invocationRecordId,
                progress: { invocationPath: { blockId, scope }, reading: accepted } });
        }
        const rows = [
            report(baseline, 'baseline', [coordinate('baseline-repeats', 0)], 0),
            report(baselinePayments, 'baseline', [coordinate('baseline-repeats', 1)], 1),
            report(first, 'measure', [compareFirst, coordinate('repeat-measure', 0)], 2),
            report(firstPayments, 'measure', [compareFirst, coordinate('repeat-measure', 1)], 3),
            report(second, 'measure', [compareSecond, coordinate('repeat-measure', 0)], 4),
            report(secondPayments, 'measure', [compareSecond, coordinate('repeat-measure', 1)], 5),
            createSealedProgressRow({ ...row, id: 'evaluate-compared', ordinal: 6, progress: {
                invocationPath: { blockId: 'evaluate-compared', scope: [] },
                result: StrictJsonValueSchema.parse({ mode: 'compare', best: first.source.invocation, bestRound: 0, candidates: [
                    { index: 0, revision: first.source.revision, name: 'Checkout ready', readings: [first, firstPayments], verdict: comparison.candidates[0] },
                    { index: 1, revision: second.source.revision, readings: [second, secondPayments], verdict: comparison.candidates[1] },
                ] }),
            } }),
            report(confirmed, 'confirm-independent-after-reset', [coordinate('confirmation-repeats', 0)], 7),
            createSealedProgressRow({ ...row, id: 'confirm-result', ordinal: 8, progress: {
                invocationPath: { blockId: 'confirm', scope: [] },
                result: StrictJsonValueSchema.parse({ status: 'did_not_hold', measurementSource: 'independent',
                    chosen: first, reading: confirmed, chosenReadings: [first, firstPayments], readings: [confirmed] }),
            } }),
            createSealedProgressRow({ ...row, id: 'experiment-result', ordinal: 9, progress: {
                invocationPath: { blockId: 'experiment-result', scope: [] },
                result: { keptVersion: { status: 'none' } },
            } }),
        ];
        home.answer(serverId, route, { body: {
            invocations: rows.map((item) => item.index),
            parentRevision: 1,
            keyCensus: createPlainCensus(runId, accountId),
            progressEnvelopesByInvocationId: Object.fromEntries(rows.map((item) => [item.index.id, item.envelope])),
        } });
        await refreshWorkflowRunInvocationHistory({ runId, accountLifetime, signal: new AbortController().signal, includeContent: true });
        const history = storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId, accountLifetime.scope)];
        const invocations = selectWorkflowRunWindowInvocations(history, 'history').map((index) => ({
            index, progress: selectWorkflowInvocationCurrentOpened(history, index.id)?.progress,
        }));
        const run = createWorkflowRunSummaryFixture({ id: runId });
        const pending = projectExperimentRun(run, invocations.filter(({ index }) =>
            index.id !== 'confirm-result' && index.id !== 'experiment-result'));
        expect(pending.keptVersion).toEqual({ status: 'pending' });
        expect(pending.confirmation).toMatchObject({
            address: confirmed.source.invocation, status: 'not_known', reading: confirmed, readings: [confirmed],
        });
        expect(pending.confirmation?.result).toBeUndefined();
        expect(pending.confirmation?.measurementSource).toBeUndefined();

        const result = projectExperimentRun(run, invocations);
        expect(result.best).toBeUndefined();
        expect(result).toMatchObject({
            mode: 'compare', baselineReadings: [baseline, baselinePayments], keptVersion: { status: 'none' },
            attempts: [
                { revision: 'first-version', name: 'Checkout ready', readings: [first, firstPayments], conditions: [
                    { id: 'speed', result: { status: 'met', value: 1.8 } },
                    { id: 'payments', result: { status: 'met', value: 100 } },
                ] },
                { revision: 'second-version', readings: [second, secondPayments], conditions: [
                    { id: 'speed', result: { status: 'met', value: 1.2 } },
                    { id: 'payments', address: { runId, invocationRecordId: 'evaluate-compared', invocationAttempt: '0' },
                        result: { status: 'not_met', value: 0 } },
                ] },
            ],
            confirmation: { status: 'did_not_hold', measurementSource: 'independent', chosen: first, reading: confirmed,
                chosenReadings: [first, firstPayments], readings: [confirmed] },
        });

        const reusedOnly = invocations.filter(({ progress }) => progress?.invocationPath.scope.length === 0);
        const fromSettledEvidence = projectExperimentRun(run, reusedOnly);
        expect(fromSettledEvidence.baselineReadings).toEqual([first, firstPayments]);
        expect(fromSettledEvidence.attempts.map(({ state, readings }) => ({ state, readings }))).toEqual([
            { state: 'completed', readings: [first, firstPayments] },
            { state: 'completed', readings: [second, secondPayments] },
        ]);
    });
});
