import { describe, expect, it, vi } from 'vitest';
import { SessionTranscriptObservationAckV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { deliverTranscriptMessageMutationBatch } from './deliverTranscriptMessageMutation';
import { createTranscriptMessageAppendMutation } from './sessionClientDurableMutationTypes';

function makeConnectionContract(socket: Readonly<{ connected: boolean }>) {
    return {
        mode: 'session_sync_v2_pending_input_v1',
        runtimeActivity: 'v2',
        pendingInput: 'v1',
        publisherAuthority: 'indeterminate',
        sessionConnectionEpoch: 1,
        socket,
        transcriptTransport: { mode: 'session_transcript_observation_v2' as const },
    } as const;
}

describe('W28-G Pass 3 CLI Hop cost contracts (durable transcript batch delivery)', () => {
    it('returns null for a single-message outbox flush with ZERO JSON.stringify work', async () => {
        const socket = {
            connected: true,
            emit: vi.fn(),
            emitWithAck: vi.fn(),
        };
        const mutation = createTranscriptMessageAppendMutation({
            sessionId: 'sess-1',
            localId: 'loc-single',
            content: 'x'.repeat(32_000),
            createdAt: 1_000,
            provenance: { kind: 'non_dependent', source: 'background' },
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const result = await deliverTranscriptMessageMutationBatch({
                socket,
                connectionContract: makeConnectionContract(socket),
                mutations: [mutation],
            });
            expect(result).toBeNull();
            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(socket.emitWithAck).toHaveBeenCalledTimes(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('validates batch acks once through SessionTranscriptObservationBatchAckV1Schema without re-parsing each ack individually', async () => {
        const batchSize = 10;
        const mutations = Array.from({ length: batchSize }, (_, i) =>
            createTranscriptMessageAppendMutation({
                sessionId: 'sess-1',
                localId: `loc-${i}`,
                content: `ciphertext-${i}`,
                createdAt: 1_000 + i,
                provenance: { kind: 'non_dependent', source: 'background' },
            }),
        );
        const socket = {
            connected: true,
            emit: vi.fn(),
            emitWithAck: vi.fn(async () => ({
                ok: true,
                acks: mutations.map((m, i) => ({
                    ok: true,
                    status: 'observed',
                    id: `msg-${i}`,
                    seq: i + 1,
                    localId: m.localId,
                    didWrite: true,
                    ingestedAt: 2_000 + i,
                })),
            })),
        };

        const perAckSafeParseSpy = vi.spyOn(SessionTranscriptObservationAckV1Schema, 'safeParse');
        try {
            const result = await deliverTranscriptMessageMutationBatch({
                socket,
                connectionContract: makeConnectionContract(socket),
                mutations,
            });
            expect(result?.sent).toBe(batchSize);
            expect(result?.results.every((r) => r.delivered)).toBe(true);
            // Batch schema already validated every ack; per-ack safeParse must not run a second time.
            expect(perAckSafeParseSpy).toHaveBeenCalledTimes(0);
        } finally {
            perAckSafeParseSpy.mockRestore();
        }
    });
});
