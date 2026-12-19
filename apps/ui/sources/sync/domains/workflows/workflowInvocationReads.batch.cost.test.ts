import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import {
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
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
const { workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
const { readWorkflowRunInvocationProgress } = await import('./workflowInvocationReads');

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
}>) {
    const index = createWorkflowInvocationIndexFixture({
        id: params.id,
        runId: params.runId,
        sequence: String(params.ordinal),
        memberOrdinal: String(params.ordinal),
        lifecycle: 'completed',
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
            result: `result:${params.id}`,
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
