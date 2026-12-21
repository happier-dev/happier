import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentState, Metadata } from '@/api/types';
import { AgentStateRequestStore, type PermissionResponseClaim } from './agentStateRequestStore';
import {
    HOLDER_REPLAY_METADATA_KEY,
    readCommittedHolderReplayCoverage,
    type CommittedHolderReplayRow,
} from '@/api/session/streamedTranscriptWriter/holderReplayCoverage';
import {
    mergeLocallyConsumedUserMessageSeqsV1,
    readLocallyConsumedUserMessageSeqsV1,
} from '@/api/session/deliveredUserMessageSeq';
import type { HolderReplayRange } from '@happier-dev/agent-session-host/sessionHolderReplayPosition';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('agentStateRequestStore cost & stored-read contracts', () => {
    it('hoists requests/completedRequests cloning once and avoids JSON.stringify across K applied completions', async () => {
        const requests: NonNullable<AgentState['requests']> = Object.create(null);
        const completedRequests: NonNullable<AgentState['completedRequests']> = Object.create(null);
        const K = 40;
        const M = 200;

        for (let i = 0; i < M; i++) {
            requests[`req-${i}`] = {
                tool: 'Bash',
                kind: 'permission',
                arguments: { command: `echo ${i}` },
                createdAt: 1_000 + i,
            };
            completedRequests[`done-${i}`] = {
                tool: 'Bash',
                kind: 'permission',
                arguments: { command: `done ${i}` },
                createdAt: 500 + i,
                completedAt: 600 + i,
                status: 'approved',
                decision: 'approved',
            };
        }

        const state: AgentState = { requests, completedRequests };
        let rejectWrites = true;
        const store = new AgentStateRequestStore({
            session: {
                sessionId: 'sess-cost-1',
                getAgentStateSnapshot: () => state,
                updateAgentState: async (updater) => {
                    if (rejectWrites) throw new Error('deferred_offline');
                    updater(state);
                },
                updateAgentStateRequestSettlement: async () => {
                    throw new Error('deferred_offline');
                },
            },
            logPrefix: '[CostTest]',
        });

        for (let i = 0; i < K; i++) {
            const reqId = `req-${i}`;
            const application = store.captureRequestApplication(reqId);
            expect(application).not.toBeNull();
            await expect(store.completeRequest({
                requestId: reqId,
                status: 'approved',
                decision: 'approved',
                applicationAcknowledged: application!,
            })).rejects.toThrow('deferred_offline');
        }
        rejectWrites = false;

        // First: non-matching state must return exact state reference with 0 map clones.
        const unrelatedState: AgentState = {
            requests: { other: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: 1 } },
            completedRequests: {},
        };
        const createBeforeUnrelated = vi.spyOn(Object, 'create');
        const untouched = store.applyAppliedCompletions(unrelatedState);
        expect(untouched).toBe(unrelatedState);
        expect(createBeforeUnrelated.mock.calls.filter(([proto]) => proto === null).length).toBe(0);
        createBeforeUnrelated.mockRestore();

        // Second: apply K=40 completions on M=200 requests + M=200 completedRequests.
        // Also mutate pushNotifiedAt on req-0 to verify pushNotifiedAt is still ignored in pendingIdentity comparison.
        const stateWithNotified: AgentState = {
            requests: {
                ...requests,
                'req-0': { ...requests['req-0'], pushNotifiedAt: 99_999 },
            },
            completedRequests,
        };

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const objectCreateSpy = vi.spyOn(Object, 'create');

        const merged = store.applyAppliedCompletions(stateWithNotified);

        const stringifyCalls = stringifySpy.mock.calls.length;
        const nullProtoClones = objectCreateSpy.mock.calls.filter(([proto]) => proto === null).length;

        // Behavioral verification: all K matched requests moved to completedRequests, remaining M-K preserved.
        for (let i = 0; i < K; i++) {
            expect(merged.requests?.[`req-${i}`]).toBeUndefined();
            expect(merged.completedRequests?.[`req-${i}`]?.status).toBe('approved');
        }
        expect(Object.keys(merged.requests ?? {})).toHaveLength(M - K);
        expect(Object.keys(merged.completedRequests ?? {})).toHaveLength(M + K);

        // Cost contract: at most 2 null-proto record clones (1 for requests, 1 for completedRequests)
        // instead of 2*K + 2*K = 160+ clones, and 0 JSON.stringify calls instead of thousands!
        expect(nullProtoClones).toBeLessThanOrEqual(2);
        expect(stringifyCalls).toBe(0);
    });

    it('reuses hoisted stored-read schemas across repeated stored permission claim reads while failing closed on malformed claims', async () => {
        const requests: NonNullable<AgentState['requests']> = Object.create(null);
        const completedRequests: NonNullable<AgentState['completedRequests']> = Object.create(null);
        const state: AgentState = { requests, completedRequests };

        const store = new AgentStateRequestStore({
            session: {
                sessionId: 'sess-stored-schema-1',
                getAgentStateSnapshot: () => state,
                updateAgentState: (updater) => {
                    const next = updater(state);
                    state.requests = next.requests;
                    state.completedRequests = next.completedRequests;
                },
                updateAgentStateRequestSettlement: async (updater) => {
                    const next = updater(state);
                    state.requests = next.requests;
                    state.completedRequests = next.completedRequests;
                },
            },
            logPrefix: '[StoredSchemaTest]',
        });

        const claims: PermissionResponseClaim[] = [
            { version: 1, origin: 'approvalReviewer', turnId: 'turn-1', decision: 'approved', scope: 'request' },
            { version: 1, origin: 'presentUser', turnId: 'turn-1', actor: { kind: 'accountUser', accountId: 'acc-1', relationship: 'owner' }, decision: 'approved', scope: 'request' },
            { version: 1, origin: 'remoteMediation', turnId: 'turn-1', actor: { kind: 'externalHuman', assurance: 'pluginAsserted', namespace: 'slack', principalId: 'u-1', assertedBy: { pluginId: 'happier.channels', contributionLocalId: 'slack' } }, mediatorPluginId: 'happier.channels', sourceRef: 'ref:1', sourceRevisionOrEpoch: '1', idempotencyKey: 'k-1', decision: 'allow', scope: 'request' },
        ];

        for (let idx = 0; idx < claims.length; idx++) {
            const claim = claims[idx]!;
            const reqId = `claim-${idx}`;
            requests[reqId] = {
                tool: 'Bash',
                kind: 'permission',
                arguments: {},
                createdAt: 10 + idx,
                permissionResponseClaimV1: {
                    ...claim,
                    forwardCompatField: 'ignored',
                    ...('actor' in claim ? { actor: { ...claim.actor, forwardCompatActor: true } } : {}),
                },
            };
        }

        const presentActor = { kind: 'accountUser', accountId: 'acc-1', relationship: 'owner' } as const;
        completedRequests['done-claim'] = {
            tool: 'Bash',
            kind: 'permission',
            arguments: {},
            createdAt: 1,
            completedAt: 2,
            status: 'approved',
            decision: 'approved',
            permissionDecisionActorV1: { ...presentActor, forwardCompat: 1 },
        };

        for (let i = 0; i < 20; i++) {
            for (let idx = 0; idx < claims.length; idx++) {
                await expect(store.rejoinPermissionResponseClaim({ requestId: `claim-${idx}`, claim: claims[idx]! }))
                    .resolves.toEqual({ status: 'rejoined' });
            }
            expect(store.readCompletedPermissionResponseClaim({
                requestId: 'done-claim',
                claim: { version: 1, origin: 'presentUser', actor: presentActor, decision: 'approved', scope: 'request' },
            })).toEqual({ status: 'rejoined' });
        }

        // Malformed stored claim must still fail closed with conflict.
        requests['malformed'] = {
            tool: 'Bash',
            kind: 'permission',
            arguments: {},
            createdAt: 99,
            permissionResponseClaimV1: { version: 1, origin: 'presentUser', actor: { kind: 'bad' }, decision: 'approved', scope: 'request' },
        };
        await expect(store.acquirePermissionResponseClaim({
            requestId: 'malformed',
            claim: claims[1]!,
        })).resolves.toEqual({ status: 'conflict' });
    });
});

describe('holderReplayCoverage O(log N) / O(1) lookup cost & correctness', () => {
    it('indexes ranges per holder so lookups avoid O(N^2) linear scans while preserving exact coverage semantics', () => {
        const N = 1_000;
        const rows: CommittedHolderReplayRow[] = [];
        for (let i = 0; i < N; i++) {
            rows.push({
                seq: i + 1,
                meta: {
                    [HOLDER_REPLAY_METADATA_KEY]: {
                        v: 1,
                        ranges: [{
                            holderInstanceId: 'holder-a',
                            start: { sequence: i + 1, byteOffset: 0 },
                            end: { sequence: i + 1, byteOffset: 100 },
                        }],
                    },
                },
            });
        }
        // Invalid row with one bad range must be rejected atomically.
        rows.push({
            seq: 9_999,
            meta: {
                [HOLDER_REPLAY_METADATA_KEY]: {
                    v: 1,
                    ranges: [
                        { holderInstanceId: 'holder-invalid', start: { sequence: 1, byteOffset: 0 }, end: { sequence: 1, byteOffset: 10 } },
                        { holderInstanceId: '', start: { sequence: 1, byteOffset: 0 }, end: { sequence: 1, byteOffset: 10 } },
                    ],
                },
            },
        });
        // Overlapping ranges on holder-overlap.
        rows.push(
            {
                seq: 10,
                meta: {
                    [HOLDER_REPLAY_METADATA_KEY]: {
                        v: 1,
                        ranges: [{ holderInstanceId: 'holder-overlap', start: { sequence: 1, byteOffset: 0 }, end: { sequence: 1, byteOffset: 500 } }],
                    },
                },
            },
            {
                seq: 11,
                meta: {
                    [HOLDER_REPLAY_METADATA_KEY]: {
                        v: 1,
                        ranges: [{ holderInstanceId: 'holder-overlap', start: { sequence: 1, byteOffset: 50 }, end: { sequence: 1, byteOffset: 200 } }],
                    },
                },
            },
        );

        const findCommitted = readCommittedHolderReplayCoverage(rows);

        // Behavioral checks.
        expect(findCommitted({
            holderInstanceId: 'holder-invalid',
            start: { sequence: 1, byteOffset: 0 },
            end: { sequence: 1, byteOffset: 10 },
        })).toBeUndefined();
        expect(findCommitted({
            holderInstanceId: 'holder-overlap',
            start: { sequence: 1, byteOffset: 100 },
            end: { sequence: 1, byteOffset: 450 },
        })?.seq).toBe(10);
        expect(findCommitted({
            holderInstanceId: 'holder-overlap',
            start: { sequence: 1, byteOffset: 100 },
            end: { sequence: 1, byteOffset: 600 },
        })).toBeUndefined();

        // Cost contract: count query.start.sequence reads across N=1,000 exact + sub-range lookups.
        // O(N^2) linear .find() reads query.start.sequence ~500,500 times for exact and ~500,500 for sub-range!
        // Indexed lookup reads it <= 2 per exact hit and <= 25 per sub-range lookup.
        let exactStartReads = 0;
        for (let i = 0; i < N; i++) {
            const seq = i + 1;
            const query: HolderReplayRange = {
                holderInstanceId: 'holder-a',
                start: {
                    get sequence() {
                        exactStartReads += 1;
                        return seq;
                    },
                    byteOffset: 0,
                },
                end: { sequence: seq, byteOffset: 100 },
            };
            const hit = findCommitted(query);
            expect(hit?.seq).toBe(seq);
        }

        let subRangeStartReads = 0;
        for (let i = 0; i < N; i++) {
            const seq = i + 1;
            const query: HolderReplayRange = {
                holderInstanceId: 'holder-a',
                start: {
                    get sequence() {
                        subRangeStartReads += 1;
                        return seq;
                    },
                    byteOffset: 10,
                },
                end: { sequence: seq, byteOffset: 90 },
            };
            const hit = findCommitted(query);
            expect(hit?.seq).toBe(seq);
        }

        expect(exactStartReads).toBeLessThanOrEqual(N * 2);
        expect(subRangeStartReads).toBeLessThanOrEqual(N * 25);
    });
});

describe('deliveredUserMessageSeq O(N) Set dedup & no-op short-circuit', () => {
    it('uses Set-based dedup with zero Array.prototype.includes scans and short-circuits unchanged merges', () => {
        const N = 1_000;
        const existingSeqs = Array.from({ length: N }, (_, i) => i * 2);
        const metadata = {
            path: '/tmp/project',
            host: 'test-host',
            locallyConsumedUserMessageSeqsV1: existingSeqs,
        } as unknown as Metadata;

        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        const sortSpy = vi.spyOn(Array.prototype, 'sort');

        // 1. Read already-sorted list: 0 includes, 0 sorts.
        const read = readLocallyConsumedUserMessageSeqsV1(metadata as unknown as Record<string, unknown>);
        // 2. Merge seqs already present: short-circuits with changed=false and exact metadata ref!
        const noOp = mergeLocallyConsumedUserMessageSeqsV1(metadata, [0, 100, 1_998]);
        // 3. Merge new ascending seqs: 0 includes, 0 sorts!
        const appended = mergeLocallyConsumedUserMessageSeqsV1(metadata, [2_000, 2_002, 2_000]);

        const includesCalls = includesSpy.mock.calls.length;
        const sortCalls = sortSpy.mock.calls.length;
        includesSpy.mockRestore();
        sortSpy.mockRestore();

        expect(read).toHaveLength(N);
        expect(read[0]).toBe(0);
        expect(read[N - 1]).toBe((N - 1) * 2);
        expect(noOp.changed).toBe(false);
        expect(noOp.metadata).toBe(metadata);
        expect(appended.changed).toBe(true);
        expect((appended.metadata as unknown as Record<string, unknown>).locallyConsumedUserMessageSeqsV1)
            .toHaveLength(N + 2);

        expect(includesCalls).toBe(0);
        expect(sortCalls).toBe(0);

        // 4. Unsorted + invalid entries still normalize cleanly.
        const unsorted = readLocallyConsumedUserMessageSeqsV1({
            locallyConsumedUserMessageSeqsV1: [5, -1, 1.5, Number.NaN, '3', 2, 5, 0],
        });
        expect(unsorted).toEqual([0, 2, 5]);
    });
});
