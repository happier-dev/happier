import { describe, expect, it, vi } from 'vitest';
import { resolveExternalShareableTranscriptTurnSettlementBlockedFromSeq } from './sessionTranscriptPublicationPolicy';
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from './access/sessionRecipients';

describe('W28-G Pass 3 Server Hop cost contracts (transcript settlement & recipient fanout)', () => {
    it('resolveExternalShareableTranscriptTurnSettlementBlockedFromSeq parses each turn anchor once (O(T + M log T)), not O(M * T)', () => {
        const turnCount = 80;
        const messageCount = 160;
        let anchorJsonReads = 0;

        const turns = Array.from({ length: turnCount }, (_, i) => {
            const start = i * 2 + 1;
            const end = start + 1;
            const anchors = JSON.stringify({
                v: 1,
                startSeqInclusive: start,
                endSeqInclusive: end,
                startUserMessageSeq: start,
                userMessageSeqs: [start],
                finalAssistantMessageSeq: end,
            });
            return {
                turnId: `turn-${i}`,
                status: 'completed',
                startedAt: start,
                updatedAt: end,
                get transcriptAnchorsJson() {
                    anchorJsonReads += 1;
                    return anchors;
                },
            };
        });

        const messages = Array.from({ length: messageCount }, (_, i) => ({
            seq: i + 1,
            inputAdmissionReceipt: {
                v: 1,
                issuer: 'authenticatedAccount',
                actorAccountId: 'acc-1',
                sessionRelationship: 'owner',
            },
            deliveryResolution: null,
        }));

        const blocked = resolveExternalShareableTranscriptTurnSettlementBlockedFromSeq({
            messages,
            turns,
            hasLegacyTurnProjection: false,
            turnSnapshotExhausted: false,
            hasInconsistentTurnProjection: false,
        });

        expect(blocked).toBeNull();
        // Pre-indexing terminal turns reads transcriptAnchorsJson at most once per turn (80) instead of O(M*T) (~6,400+).
        expect(anchorJsonReads).toBeLessThanOrEqual(turnCount);
    });

    it('resolveCurrentSessionRecipientAccountIdsBySessionInTx resolves pre-read sessions in O(S + N), not O(S * N)', async () => {
        const count = 200;
        let sessionIdReads = 0;
        const sessionIds = Array.from({ length: count }, (_, i) => `sess-${i}`);
        const sessions = sessionIds.map((id, i) => ({
            get id() {
                sessionIdReads += 1;
                return id;
            },
            accountId: `acc-${i}`,
            currentStorageState: 'hosted' as const,
            seq: 1,
            acceptedThroughServerSeq: null,
            materializationPublicationId: null,
            materializedThroughSourceAt: null,
            publishedThroughServerSeq: null,
            account: { status: 'active' },
        }));

        const fakeTx = {
            sessionGrant: {
                findMany: vi.fn(async () => []),
            },
        } as any;

        const recipients = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(fakeTx, {
            sessionIds,
            sessions,
        });

        expect(recipients.size).toBe(count);
        expect(recipients.get('sess-0')).toEqual(['acc-0']);
        // Linear Map indexing reads each session.id a small constant number of times (<= 5*N), not O(N^2) (~40,000+).
        expect(sessionIdReads).toBeLessThan(count * 8);
    });
});
