import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import {
  SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1,
  SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1,
  SessionTranscriptObservationV2Schema,
} from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import { deliverTranscriptMessageMutation, deliverTranscriptMessageMutationBatch } from './deliverTranscriptMessageMutation';
import { createTranscriptMessageAppendMutation } from './sessionClientDurableMutationTypes';
import { resolveSessionClientConnectionContract } from '../sessionClientConnectionContract';

function serverContract(
  socket: Readonly<{ connected: boolean }>,
  mode: 'session_sync_v2_pending_input_v1' | 'released_server_v0_2_1' = 'session_sync_v2_pending_input_v1',
) {
  return {
    mode,
    runtimeActivity: mode === 'released_server_v0_2_1' ? 'legacy' : 'v2',
    pendingInput: mode === 'released_server_v0_2_1' ? 'released_server_v0_2_1' : 'v1',
    publisherAuthority: 'indeterminate',
    sessionConnectionEpoch: 1,
    socket,
  } as const;
}

describe('deliverTranscriptMessageMutation provenance boundary', () => {

  it('settles single and batched transcript writes from a newer Home', async () => {
    const mutation = (localId: string) => createTranscriptMessageAppendMutation({
      sessionId: 'session-1', localId, content: 'sealed', createdAt: 100,
      provenance: { kind: 'non_dependent', source: 'background' },
    });
    const first = mutation('first');
    const second = mutation('second');
    const ack = (localId: string, seq: number) => ({
      ok: true, status: 'observed', id: `row-${seq}`, seq, localId, didWrite: true, ingestedAt: 300, newerHomeField: true,
    });
    const socket = { connected: true, emit: vi.fn(), emitWithAck: vi.fn()
      .mockResolvedValueOnce(ack('first', 1))
      .mockResolvedValueOnce({ ok: true, acks: [ack('first', 1), ack('second', 2)], newerHomeField: true })
      .mockResolvedValueOnce({ ...ack('first', 1), status: 'unknown' }) };
    const connectionContract = { ...serverContract(socket), transcriptTransport: { mode: 'session_transcript_observation_v2' } } as const;
    await expect(deliverTranscriptMessageMutation({ token: 'token', socket, mutation: first, connectionContract }))
      .resolves.toMatchObject({ delivered: true, ack: { localId: 'first', seq: 1 } });
    await expect(deliverTranscriptMessageMutationBatch({ socket, mutations: [first, second], connectionContract }))
      .resolves.toMatchObject({ sent: 2, results: [{ delivered: true, ack: { seq: 1 } }, { delivered: true, ack: { seq: 2 } }] });
    await expect(deliverTranscriptMessageMutation({ token: 'token', socket, mutation: first, connectionContract }))
      .resolves.toMatchObject({ delivered: false });
  });

  it('delivers retained message timing beside ciphertext through the existing socket boundary', async () => {
    const usageTimingV1 = { v: 1 as const, minMs: 10, maxMs: 30 };
    const mutation = createTranscriptMessageAppendMutation({ sessionId: 'session-1', localId: 'timed-message',
      content: 'ciphertext-with-private-times', createdAt: 100,
      provenance: { kind: 'non_dependent', source: 'background' }, ...{ usageTimingV1 } });
    const observations: unknown[] = [];
    const socket = { connected: true, emit: vi.fn(), emitWithAck: async (_event: string, payload: unknown) => {
      observations.push(payload); return { ok: true, status: 'observed', id: 'message-1', seq: 1,
        localId: 'timed-message', didWrite: true, ingestedAt: 300 };
    } };
    await expect(deliverTranscriptMessageMutation({ token: 'token', socket, mutation,
      connectionContract: { ...serverContract(socket), transcriptTransport: { mode: 'session_transcript_observation_v2' } },
    })).resolves.toMatchObject({ delivered: true });
    expect(observations).toEqual([expect.objectContaining({ content: mutation.content, usageTimingV1 })]);
  });

  it('delivers the sealed tool-output part in the same authenticated observation as its shell', async () => {
    const toolOutputPart = { t: 'encrypted', c: 'c2VhbGVkLW9wYXF1ZS1wYXJ0' } as const;
    const mutation = createTranscriptMessageAppendMutation({
      sessionId: 'session-1', localId: 'terminal-result', content: 'sealed-tool-shell',
      toolOutputPart, createdAt: 100, provenance: { kind: 'non_dependent', source: 'background' },
    });
    const observations: unknown[] = [];
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: async (event: string, payload: unknown) => {
        expect(event).toBe(SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1);
        observations.push(SessionTranscriptObservationV2Schema.parse(payload));
        return { ok: true, status: 'observed', id: 'message-1', seq: 1,
          localId: 'terminal-result', didWrite: true, ingestedAt: 300 };
      },
    };
    await expect(deliverTranscriptMessageMutation({ token: 'token', socket, mutation,
      connectionContract: { ...serverContract(socket), transcriptTransport: { mode: 'session_transcript_observation_v2' } },
    })).resolves.toMatchObject({ delivered: true });
    expect(observations).toEqual([expect.objectContaining({
      v: 2, localId: 'terminal-result', content: 'sealed-tool-shell', toolOutputPart,
    })]);
  });

  it.each(['session_transcript_observation_v1', 'released_server_v0_2_1'] as const)(
    'awaits a delayed %s transcript commit until acknowledgement or disposal', async mode => {
      vi.useFakeTimers();
      try {
        const controller = new AbortController();
        const socket = { connected: true, emit: vi.fn(), emitWithAck: () => new Promise(() => {}) };
        const mutation = createTranscriptMessageAppendMutation({ sessionId: 'session-1', localId: 'delayed',
          content: 'sealed', createdAt: 100, provenance: { kind: 'non_dependent', source: 'background' } });
        let settled = false;
        const result = deliverTranscriptMessageMutation({ token: 'token', socket,
          connectionContract: { ...serverContract(socket, mode === 'released_server_v0_2_1'
            ? 'released_server_v0_2_1' : 'session_sync_v2_pending_input_v1'), transcriptTransport: { mode } }, mutation,
          signal: controller.signal }).then(value => { settled = true; return value; });
        await vi.advanceTimersByTimeAsync(10_001);
        expect(settled).toBe(false);
        controller.abort();
        expect(await result).toEqual({ delivered: false, reason: 'transcript_message_delivery_failed' });
      } finally { vi.useRealTimers(); }
    });
  const surfaceItemReference = {
    v: 1 as const,
    references: ['visual-1', 'visual-2'].map(itemId => ({ v: 1 as const, itemId,
    itemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
    sourceAddress: { serverId: 'home-1', sessionId: 'session-1' },
    sourceItemId: itemId, sourceItemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' })),
  };

  it('delivers an encrypted visual association only after v2 negotiation', async () => {
    const observations: unknown[] = [];
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async (event: string, payload: unknown) => {
        if (event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
          expect(payload).toEqual({ v: 2, sessionId: 'session-1' });
          return { ok: true, capability: 'session-transcript-observation-v2' };
        }
        observations.push(payload);
        return { ok: true, status: 'observed', id: 'message-1', seq: 1,
          localId: 'visual-result', didWrite: true, ingestedAt: 300 };
      }),
    };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket), sessionId: 'session-1', socket,
    });
    expect(connectionContract.transcriptTransport.mode).toBe('session_transcript_observation_v2');
    const mutation = createTranscriptMessageAppendMutation({
      sessionId: 'session-1', localId: 'visual-result', content: 'sealed-tool-result',
      createdAt: 100, provenance: { kind: 'non_dependent', source: 'background' },
      surfaceItemReference, approvalRequestArtifactId: 'approval-1',
    });
    await expect(deliverTranscriptMessageMutation({ token: 'token', socket, connectionContract, mutation }))
      .resolves.toMatchObject({ delivered: true });
    expect(observations).toEqual([expect.objectContaining({
      v: 2, content: 'sealed-tool-result', surfaceItemReference, approvalRequestArtifactId: 'approval-1',
    })]);
  });

  it.each(['invalid_session', 'unsupported'])('falls back to v1 text after an older server returns %s', async (error) => {
    const probes: unknown[] = [];
    const observations: unknown[] = [];
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async (event: string, payload: unknown) => {
        if (event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
          probes.push(payload);
          return probes.length === 1 ? { ok: false, error }
            : { ok: true, capability: 'session-transcript-observation-v1' };
        }
        observations.push(payload);
        return { ok: true, status: 'observed', id: 'message-1', seq: 1,
          localId: 'visual-result', didWrite: true, ingestedAt: 300 };
      }),
    };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket), sessionId: 'session-1', socket,
    });
    expect(probes).toEqual([{ v: 2, sessionId: 'session-1' }, { v: 1, sessionId: 'session-1' }]);
    const mutation = createTranscriptMessageAppendMutation({
      sessionId: 'session-1', localId: 'visual-result', content: 'sealed-tool-result',
      createdAt: 100, provenance: { kind: 'non_dependent', source: 'background' },
      surfaceItemReference,
    });
    await expect(deliverTranscriptMessageMutation({ token: 'token', socket, connectionContract, mutation }))
      .resolves.toMatchObject({ delivered: true });
    expect(observations).toEqual([expect.objectContaining({ v: 1, content: 'sealed-tool-result' })]);
    expect(observations[0]).not.toHaveProperty('surfaceItemReference');
    expect(mutation).toHaveProperty('surfaceItemReference', surfaceItemReference);
  });

  it('keeps a denied capability unavailable without downgrading its authority', async () => {
    const probes: unknown[] = [];
    const socket = { connected: true, emitWithAck: async (_event: string, payload: unknown) => {
      probes.push(payload);
      return { ok: false, error: 'forbidden' };
    } };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket), sessionId: 'session-1', socket,
    });
    expect(connectionContract.transcriptTransport.mode).toBe('unavailable');
    expect(probes).toEqual([{ v: 2, sessionId: 'session-1' }]);
  });

  it('fails closed before every transport for a recovered provenance-free mutation', async () => {
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async () => ({ ok: true, id: 'ordinary-message', seq: 1, localId: 'legacy-id' })),
    };
    const http = vi.spyOn(axios, 'post').mockResolvedValue({ data: { ok: true } });

    const result = await deliverTranscriptMessageMutation({
      token: 'token',
      socket,
      mutation: {
        v: 1,
        sessionId: 'session-1',
        mutationId: 'transcript:session-1:legacy-id',
        source: 'transcript_message_append',
        localId: 'legacy-id',
        content: 'legacy-ciphertext',
        createdAt: 100,
        updatedAt: 100,
      } as Parameters<typeof deliverTranscriptMessageMutation>[0]['mutation'],
    });

    expect(result).toEqual({ delivered: false, reason: 'transcript_message_provenance_missing_or_invalid' });
    expect(socket.emitWithAck).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
  });

  it('uses only the current-publisher observation contract for provenance-bearing mutations', async () => {
    const events: string[] = [];
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async (event: string, payload: unknown) => {
        events.push(event);
        if (event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
          expect(payload).toEqual({ v: 2, sessionId: 'session-1' });
          return { ok: true, capability: 'session-transcript-observation-v1' };
        }
        expect(event).toBe(SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1);
        expect(payload).toMatchObject({
          localId: ' historical-id ',
          createdAt: 100,
          updatedAt: 200,
          provenance: { kind: 'non_dependent', source: 'history' },
        });
        return {
          ok: true,
          status: 'observed',
          id: 'message-1',
          seq: 7,
          localId: ' historical-id ',
          didWrite: true,
          ingestedAt: 300,
        };
      }),
    };
    const http = vi.spyOn(axios, 'post');
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket),
      sessionId: 'session-1',
      socket,
    });

    const result = await deliverTranscriptMessageMutation({
      token: 'token',
      socket,
      connectionContract,
      mutation: createTranscriptMessageAppendMutation({
        sessionId: 'session-1',
        localId: ' historical-id ',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'old' } } },
        messageRole: 'agent',
        createdAt: 100,
        updatedAt: 200,
        provenance: { kind: 'non_dependent', source: 'history' },
      }),
    });

    expect(events).toEqual([
      SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1,
      SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1,
    ]);
    expect(result).toMatchObject({ delivered: true, path: 'socket', ack: { id: 'message-1', seq: 7 } });
    expect(http).not.toHaveBeenCalled();
  });

  it('keeps custody when the current observation ACK names a different localId', async () => {
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async (event: string) => (
        event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1
          ? { ok: true, capability: 'session-transcript-observation-v1' }
          : {
              ok: true,
              status: 'observed',
              id: 'message-for-another-row',
              seq: 7,
              localId: 'another-local-id',
              didWrite: true,
              ingestedAt: 300,
            }
      )),
    };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket),
      sessionId: 'session-1',
      socket,
    });

    const result = await deliverTranscriptMessageMutation({
      token: 'token',
      socket,
      connectionContract,
      mutation: createTranscriptMessageAppendMutation({
        sessionId: 'session-1',
        localId: 'expected-local-id',
        content: 'cipher',
        createdAt: 100,
        provenance: { kind: 'non_dependent', source: 'history' },
      }),
    });

    expect(result).toEqual({ delivered: false, reason: 'transcript_message_delivery_failed' });
  });

  it('negotiates transcript observation once for multiple durable rows in one connection epoch', async () => {
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async (event: string, payload: unknown) => {
        if (event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1) {
          return { ok: true, capability: 'session-transcript-observation-v1' };
        }
        const localId = typeof payload === 'object' && payload && 'localId' in payload
          ? String(payload.localId)
          : 'unknown';
        return {
          ok: true,
          status: 'observed',
          id: `message-${localId}`,
          seq: Number(localId.slice(-1)),
          localId,
          didWrite: true,
          ingestedAt: 300,
        };
      }),
    };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket),
      sessionId: 'session-1',
      socket,
    });

    for (const localId of ['queued-1', 'queued-2', 'queued-3']) {
      await expect(deliverTranscriptMessageMutation({
        token: 'token',
        socket,
        connectionContract,
        mutation: createTranscriptMessageAppendMutation({
          sessionId: 'session-1',
          localId,
          content: 'cipher',
          createdAt: 100,
          provenance: { kind: 'non_dependent', source: 'history' },
        }),
      })).resolves.toMatchObject({ delivered: true });
    }

    expect(socket.emitWithAck.mock.calls.filter(([event]) => (
      event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1
    ))).toHaveLength(1);
    expect(socket.emitWithAck.mock.calls.filter(([event]) => (
      event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1
    ))).toHaveLength(3);
  });

  it('never downgrades provenance to the ordinary HTTP writer', async () => {
    const http = vi.spyOn(axios, 'post');
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async () => ({ ok: false, error: 'unsupported' })),
    };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket),
      sessionId: 'session-1',
      socket,
    });

    const result = await deliverTranscriptMessageMutation({
      token: 'token',
      socket,
      connectionContract,
      mutation: createTranscriptMessageAppendMutation({
        sessionId: 'session-1',
        localId: 'history-id',
        content: 'cipher',
        createdAt: 100,
        provenance: { kind: 'non_dependent', source: 'history' },
      }),
    });

    expect(result).toEqual({ delivered: false, reason: 'transcript_message_transport_unavailable' });
    expect(http).not.toHaveBeenCalled();
  });

  it('distinguishes a post-capability delivery failure from unavailable transport', async () => {
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async (event: string) => (
        event === SESSION_TRANSCRIPT_OBSERVATION_CAPABILITY_EVENT_V1
          ? { ok: true, capability: 'session-transcript-observation-v1' }
          : { ok: false, error: 'invalid_observation' }
      )),
    };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket),
      sessionId: 'session-1',
      socket,
    });

    const result = await deliverTranscriptMessageMutation({
      token: 'token',
      socket,
      connectionContract,
      mutation: createTranscriptMessageAppendMutation({
        sessionId: 'session-1',
        localId: 'rejected-message',
        content: 'cipher',
        createdAt: 100,
        provenance: { kind: 'non_dependent', source: 'history' },
      }),
    });

    expect(result).toEqual({ delivered: false, reason: 'transcript_message_invalid_observation' });
    expect(socket.emitWithAck).toHaveBeenCalledTimes(2);
  });

  it('uses the exact released Gemini message seam only for server-v0.2.1', async () => {
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async () => ({
        ok: true,
        id: 'message-1',
        seq: 7,
        localId: 'gemini-segment',
        didWrite: true,
      })),
    };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket, 'released_server_v0_2_1'),
      sessionId: 'session-1',
      socket,
    });

    const result = await deliverTranscriptMessageMutation({
      token: 'token',
      socket,
      connectionContract,
      mutation: createTranscriptMessageAppendMutation({
        sessionId: 'session-1',
        localId: 'gemini-segment',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Gemini output' } } },
        messageRole: 'agent',
        createdAt: 100,
        updatedAt: 200,
        provenance: { kind: 'non_dependent', source: 'external' },
      }),
    });

    expect(result).toMatchObject({ delivered: true, path: 'socket' });
    expect(socket.emitWithAck).toHaveBeenCalledTimes(1);
    expect(socket.emitWithAck).toHaveBeenCalledWith('message', {
      sid: 'session-1',
      message: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Gemini output' } } },
      localId: 'gemini-segment',
      echoToSender: true,
      sidechainId: null,
      messageRole: 'agent',
    });
  });

  it('keeps custody when the released-v0.2.1 ACK names a different localId', async () => {
    const socket = {
      connected: true,
      emit: vi.fn(),
      emitWithAck: vi.fn(async () => ({
        ok: true,
        id: 'message-for-another-row',
        seq: 7,
        localId: 'another-local-id',
        didWrite: true,
      })),
    };
    const connectionContract = await resolveSessionClientConnectionContract({
      serverContract: serverContract(socket, 'released_server_v0_2_1'),
      sessionId: 'session-1',
      socket,
    });

    const result = await deliverTranscriptMessageMutation({
      token: 'token',
      socket,
      connectionContract,
      mutation: createTranscriptMessageAppendMutation({
        sessionId: 'session-1',
        localId: 'expected-local-id',
        content: 'cipher',
        createdAt: 100,
        provenance: { kind: 'non_dependent', source: 'external' },
      }),
    });

    expect(result).toEqual({ delivered: false, reason: 'transcript_message_delivery_failed' });
  });
});
