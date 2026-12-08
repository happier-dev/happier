import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';
import { serializeFollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import {
    buildSessionFollowRulePhysicalKeyV1,
    type SessionFollowRuleStoredRowV1,
} from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';

const mockState = vi.hoisted(() => ({
    ruleRows: [] as Array<{ physicalKey: string; revision: number; envelope: SessionFollowRuleStoredRowV1 | null }>,
    changes: [] as Array<{ entityId: string; cursor: number; changedAt: Date }>,
    sessions: [] as Array<{ id: string; seq: number; archivedAt: null }>,
    admittedSourceIds: new Set<string>(),
    discussionContextOk: true,
    discussionMessageSeq: 10,
}));

vi.mock('@/storage/captureReadSnapshot', () => ({
    captureReadSnapshot: async <T>(fn: (tx: Tx) => Promise<T>) => {
        const fakeTx = {
            account: {
                findUnique: vi.fn(async () => ({ status: 'active' })),
                findUniqueOrThrow: vi.fn(async () => ({ changesFloor: 0 })),
            },
            session: {
                findUnique: vi.fn(async () => ({ accountId: 'acct-1', archivedAt: null })),
                findMany: vi.fn(async () => mockState.sessions),
            },
            accountChange: {
                findMany: vi.fn(async () => mockState.changes),
            },
        } as unknown as Tx;
        return await fn(fakeTx);
    },
}));

vi.mock('@/app/kv/reservedAccountScopedKvRow', () => ({
    listReservedAccountScopedKvRowsInTx: vi.fn(async () => ({
        status: 'listed' as const,
        mode: 'plain' as const,
        rows: mockState.ruleRows,
        nextCursor: null,
        complete: true,
        diagnostics: [],
    })),
    readReservedAccountScopedKvRowInTx: vi.fn(),
    mutateReservedAccountScopedKvRowInTx: vi.fn(),
}));

vi.mock('@/app/session/access/sessionContextInjection', () => ({
    mayInjectSessionContextForSourcesInTx: vi.fn(async (_tx: unknown, input: { sourceSessionIds: readonly string[] }) =>
        new Map(input.sourceSessionIds.map((id) => [id, { ok: mockState.admittedSourceIds.has(id) }])),
    ),
}));

vi.mock('@/app/session/messages/readSessionMessageSeqBeforeInTx', () => ({
    readSessionMessageSeqBeforeInTx: vi.fn(async () => new Map<string, number>()),
}));

vi.mock('@/app/discussions/access', () => ({
    resolveDiscussionContextInTx: vi.fn(async () =>
        mockState.discussionContextOk ? { keyReadiness: true, storageMode: 'plain' } : null,
    ),
}));

vi.mock('./accountFollowService', () => ({
    readAccountOtherFollowInTx: vi.fn(async () => ({
        deliveredDiscussionSeq: 10,
        policy: { v: 1, mode: 'all_messages' },
    })),
}));

import {
    observeAccountDiscussionFollowOccurrenceInTx,
    observeDiscussionFollowSourcesInTx,
} from './discussionFollowSource';
import { listAccountFollowRules } from './accountFollowRuleService';

describe('follow Pass 3 W21-C cost contracts', () => {
    it('observeDiscussionFollowSourcesInTx skips discussionMessage.findMany for caught-up followed discussions (21 -> 1)', async () => {
        const policyJson = serializeFollowPolicyV1({ preset: 'everything' });
        const caughtUpEdges = Array.from({ length: 20 }, (_, i) => ({
            sourceDiscussionId: `disc-caught-up-${String(i).padStart(2, '0')}`,
            deliveredTranscriptSeq: 15,
            policyJson,
            sourceDiscussion: { messageSeq: 15 },
        }));
        const dirtyEdge = {
            sourceDiscussionId: 'disc-dirty-99',
            deliveredTranscriptSeq: 10,
            policyJson,
            sourceDiscussion: { messageSeq: 12 },
        };

        let messageFindManyCalls = 0;
        const tx = {
            sessionFollowEdge: {
                findMany: vi.fn(async () => [...caughtUpEdges, dirtyEdge]),
            },
            discussionMessage: {
                findMany: vi.fn(async () => {
                    messageFindManyCalls += 1;
                    return [];
                }),
            },
        } as unknown as Tx;

        const observations = await observeDiscussionFollowSourcesInTx(
            tx,
            { destinationSessionId: 'sess-dest', destinationRuntimeAccountId: 'acct-1' },
            async () => false,
        );

        expect(observations).toEqual([]);
        expect(messageFindManyCalls).toBe(1);
    });

    it('observeAccountDiscussionFollowOccurrenceInTx skips discussionMessage.findMany when messageSeq <= deliveredSeq', async () => {
        let messageFindManyCalls = 0;
        const tx = {
            discussion: {
                findUnique: vi.fn(async () => ({
                    archivedAt: null,
                    anchorV1: null,
                    messageSeq: 10,
                })),
            },
            discussionMessage: {
                findMany: vi.fn(async () => {
                    messageFindManyCalls += 1;
                    return [];
                }),
            },
        } as unknown as Tx;

        let unavailableCode: string | null = null;
        const result = await observeAccountDiscussionFollowOccurrenceInTx(tx, {
            accountId: 'acct-1',
            authentication: createPresentUserSessionAccessAuthentication(),
            request: { v: 1, source: { kind: 'discussion', discussionId: 'disc-1' } },
            onUnavailable: (code) => {
                unavailableCode = code;
            },
        });

        expect(result).toBeNull();
        expect(unavailableCode).toBe('occurrence_absent');
        expect(messageFindManyCalls).toBe(0);
    });

    it('listAccountFollowRules readRuleSourceRangesInTx avoids O(R^2*C) and O(S*R*|sources|) linear scans', async () => {
        const R = 80;
        const S = 80;
        let sourceElementReads = 0;

        const sourceIds = Array.from({ length: S }, (_, i) => `src-${i}`);
        mockState.admittedSourceIds = new Set(sourceIds);
        mockState.sessions = sourceIds.map((id) => ({ id, seq: 10, archivedAt: null }));
        mockState.changes = sourceIds.map((entityId, i) => ({
            entityId,
            cursor: 100 + i,
            changedAt: new Date(1_700_000_000_000 + i * 1_000),
        }));

        mockState.ruleRows = Array.from({ length: R }, (_, r) => {
            const rawSources = sourceIds.map((sourceSessionId) => ({
                sourceSessionId,
                delivered: {
                    transcriptSeq: 5,
                    readyEventSeq: 0,
                    agentStateVersion: 0,
                    turn: null,
                },
            }));
            const countedSources = new Proxy(rawSources, {
                get(target, prop, receiver) {
                    if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                        sourceElementReads += 1;
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });
            return {
                physicalKey: buildSessionFollowRulePhysicalKeyV1(`rule-${r}`),
                revision: 1,
                envelope: {
                    version: 1,
                    receiver: { kind: 'session', sessionId: 'dest-session' },
                    inception: { createdAt: 1_700_000_000_000, accountChangeCursor: 1 },
                    sources: countedSources,
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            enabled: true,
                            selector: { kind: 'all' },
                            policy: { v: 1, mode: 'all_messages' },
                        },
                    },
                } as unknown as SessionFollowRuleStoredRowV1,
            };
        });

        const result = await listAccountFollowRules({
            accountId: 'acct-1',
            authentication: createPresentUserSessionAccessAuthentication(),
            destinationSessionId: 'dest-session',
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.sourceRanges?.status).toBe('available');
            expect(result.value.sourceRanges?.sources).toHaveLength(S);
        }
        // Before: R*S initial scan (6,400) + R*S*S/2 .find() scans (~256,000) = ~262,400+ reads
        // After: R*S single indexing pass (~6,400 reads)
        expect(sourceElementReads).toBeLessThanOrEqual(R * S * 2);
    });
});
