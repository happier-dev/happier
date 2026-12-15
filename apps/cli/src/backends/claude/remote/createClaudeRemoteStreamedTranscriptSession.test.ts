import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import { createStreamedTranscriptWriter } from '@/api/session/streamedTranscriptWriter';
import { createDeferred } from '@/testkit/async/deferred';
import { OutgoingMessageQueue } from '../utils/OutgoingMessageQueue';
import { createClaudeRemoteStreamedTranscriptSession } from './createClaudeRemoteStreamedTranscriptSession';

const directTranscriptOrder = { runInOrder: <T,>(commit: () => Promise<T>) => commit() };

async function flushTranscriptCommitMicrotasks(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

describe('createClaudeRemoteStreamedTranscriptSession', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('proxies optional ephemeral agent messages when the session client supports them', () => {
        const ephemeralCalls: Array<{
            provider: ACPProvider;
            body: ACPMessageData;
            opts: {
                localId: string;
                createdAt: number;
                updatedAt?: number;
                meta?: Record<string, unknown>;
            };
        }> = [];

        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: () => {},
            sendAgentMessageCommitted: async () => {},
            sendAgentMessageEphemeral: (provider, body, opts) => {
                ephemeralCalls.push({ provider, body, opts });
                return { accepted: true, epoch: 0 };
            },
        }, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeral).toBeTypeOf('function');

        session.sendAgentMessageEphemeral?.(
            'claude',
            { type: 'message', message: 'Hello' },
            {
                localId: 'segment-1',
                createdAt: 10,
                updatedAt: 20,
                meta: {
                    happierStreamSegmentV1: {
                        v: 1,
                        segmentKind: 'assistant',
                        segmentLocalId: 'segment-1',
                        segmentState: 'streaming',
                        updatedAtMs: 20,
                    },
                },
            },
        );

        expect(ephemeralCalls).toEqual([
            {
                provider: 'claude',
                body: { type: 'message', message: 'Hello' },
                opts: {
                    localId: 'segment-1',
                    createdAt: 10,
                    updatedAt: 20,
                    meta: {
                        happierStreamSegmentV1: {
                            v: 1,
                            segmentKind: 'assistant',
                            segmentLocalId: 'segment-1',
                            segmentState: 'streaming',
                            updatedAtMs: 20,
                        },
                    },
                },
            },
        ]);
    });

    it('keeps ephemeral sends unavailable when the session client does not support them', () => {
        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: () => {},
            sendAgentMessageCommitted: async () => {},
        }, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeral).toBeUndefined();
    });

    it('keeps prompt-dependent streamed snapshots on the direct committed path', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(0));

        const enqueueAgentMessageCommitted = vi.fn(async () => ({ persisted: true as const, delivered: false }));
        const sendAgentMessageCommitted = vi.fn(async () => {});
        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: vi.fn(),
            sendAgentMessageCommitted,
            enqueueAgentMessageCommitted,
        } as any, directTranscriptOrder);
        const writer = createStreamedTranscriptWriter({
            provider: 'claude' as any,
            session,
            makeLocalId: () => 'segment-1',
            initialCheckpointDelayMs: 10_000,
            checkpointIntervalMs: 10_000,
            checkpointMinChars: 999,
        });

        writer.appendAssistantDelta('Claude final');
        await writer.flushAll({ reason: 'turn-end' });
        await flushTranscriptCommitMicrotasks();

        expect(sendAgentMessageCommitted).toHaveBeenCalledWith(
            'claude',
            { type: 'message', message: 'Claude final' },
            expect.objectContaining({ localId: 'segment-1' }),
        );
        expect(enqueueAgentMessageCommitted).not.toHaveBeenCalled();
    });

    it('commits streamed assistant text after Claude transcript rows queued before it', async () => {
        // Stand-in for the session commit lane: entry order is relay order, ACKs settle later.
        const relayOrder: string[] = [];
        const acks: Array<() => void> = [];
        const enterLane = (row: string) => {
            relayOrder.push(row);
            return new Promise<void>((resolve) => acks.push(resolve));
        };
        const messageQueue = new OutgoingMessageQueue((message: { uuid: string }) => enterLane(message.uuid));
        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: vi.fn(),
            sendAgentMessageCommitted: (_provider, body) =>
                enterLane(body.type === 'message' ? `text:${body.message}` : body.type),
        }, messageQueue);
        const writer = createStreamedTranscriptWriter({
            provider: 'claude' as any,
            session,
            makeLocalId: () => 'segment-1',
            initialCheckpointDelayMs: 10_000,
            checkpointIntervalMs: 10_000,
            checkpointMinChars: 999,
        });

        messageQueue.enqueue({ type: 'assistant', uuid: 'tool-call', message: { role: 'assistant', content: [] } });
        messageQueue.enqueue({ type: 'user', uuid: 'tool-result', message: { role: 'user', content: [] } });
        writer.appendAssistantDelta('final answer');
        let flushed = false;
        const flush = writer.flushAll({ reason: 'turn-end' }).then(() => {
            flushed = true;
        });
        while (!flushed) {
            for (const ack of acks.splice(0)) ack();
            // eslint-disable-next-line no-await-in-loop
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
        await flush;

        expect(relayOrder.slice(0, 2)).toEqual(['tool-call', 'tool-result']);
        expect(relayOrder.slice(2)).toContain('text:final answer');
    });

    it('replays text after reconnection without waiting behind transcript rows queued on the old connection', async () => {
        const relayOrder: string[] = [];
        const toolCallAck = createDeferred<void>();
        const messageQueue = new OutgoingMessageQueue(async (message: { uuid: string }) => {
            relayOrder.push(message.uuid);
            await toolCallAck.promise;
        });
        // The first text commit was in flight on the connection that dropped.
        const lostCommit = createDeferred<void>();
        let replayReady: ((signal: AbortSignal) => Promise<void>) | null = null;
        let connectionEpoch = 1;
        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: vi.fn(),
            sendAgentMessageCommitted: async (_provider, body) => {
                const row = `text:${body.type === 'message' ? body.message : body.type}`;
                relayOrder.push(row);
                if (row === 'text:first answer' && relayOrder.indexOf(row) === relayOrder.length - 1) {
                    await lostCommit.promise;
                }
            },
            // Streaming text goes live; only each segment's final snapshot is committed here.
            sendAgentMessageEphemeral: () => ({ accepted: true, epoch: connectionEpoch }),
            getEphemeralStreamConnectionEpoch: () => connectionEpoch,
            subscribeToTranscriptReplayReady: (listener) => {
                replayReady = listener;
                return () => {
                    replayReady = null;
                };
            },
        }, messageQueue);
        let segment = 0;
        const writer = createStreamedTranscriptWriter({
            provider: 'claude' as any,
            session,
            makeLocalId: () => `segment-${++segment}`,
            initialCheckpointDelayMs: 10_000,
            checkpointIntervalMs: 10_000,
            checkpointMinChars: 999,
        });

        writer.appendAssistantDelta('first answer');
        await writer.flushAllThroughDurableAdmission({ reason: 'tool-call-boundary' });
        messageQueue.enqueue({ type: 'assistant', uuid: 'tool-call', message: { role: 'assistant', content: [] } });
        writer.appendAssistantDelta('second answer');
        await writer.flushAllThroughDurableAdmission({ reason: 'tool-call-boundary' });
        await flushTranscriptCommitMicrotasks();
        if (!replayReady) throw new Error('the writer did not subscribe to reconnection replay');

        // The session reconnects, and pending input waits for this replay. The tool call row behind the
        // lost commit stays unacknowledged.
        connectionEpoch = 2;
        const replay = (replayReady as (signal: AbortSignal) => Promise<void>)(new AbortController().signal);
        lostCommit.reject(new Error('Socket not connected'));
        const outcome = await Promise.race([
            replay.then(() => 'replayed'),
            new Promise((resolve) => setTimeout(resolve, 200, 'waiting behind the tool call')),
        ]);

        expect(outcome).toBe('replayed');
        expect(relayOrder.filter((row) => row === 'text:first answer')).toHaveLength(2);
        expect(relayOrder).toContain('text:second answer');
        toolCallAck.resolve();
        await messageQueue.flush();
    });

    it('commits a final snapshot released by a replayed checkpoint without waiting behind old rows', async () => {
        const relayOrder: string[] = [];
        const toolCallAck = createDeferred<void>();
        const messageQueue = new OutgoingMessageQueue(async (message: { uuid: string }) => {
            relayOrder.push(message.uuid);
            await toolCallAck.promise;
        });
        let replayReady: ((signal: AbortSignal) => Promise<void>) | null = null;
        let connectionEpoch = 1;
        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: vi.fn(),
            sendAgentMessageCommitted: async (_provider, body) => {
                relayOrder.push(`text:${body.type === 'message' ? body.message : body.type}`);
            },
            sendAgentMessageEphemeral: () => ({ accepted: true, epoch: connectionEpoch }),
            getEphemeralStreamConnectionEpoch: () => connectionEpoch,
            subscribeToTranscriptReplayReady: (listener) => {
                replayReady = listener;
                return () => {
                    replayReady = null;
                };
            },
        }, messageQueue);
        const writer = createStreamedTranscriptWriter({
            provider: 'claude' as any,
            session,
            makeLocalId: () => 'segment-1',
            initialCheckpointDelayMs: 0,
            checkpointIntervalMs: 10_000,
            checkpointMinChars: 999,
        });

        messageQueue.enqueue({ type: 'assistant', uuid: 'tool-call', message: { role: 'assistant', content: [] } });
        await vi.waitFor(() => expect(relayOrder).toEqual(['tool-call']));
        // The checkpoint queues behind the tool call, so the final snapshot waits for the checkpoint.
        writer.appendAssistantDelta('partial');
        writer.appendAssistantDelta(' answer');
        const flush = writer.flushAll({ reason: 'turn-end' });
        await flushTranscriptCommitMicrotasks();
        if (!replayReady) throw new Error('the writer did not subscribe to reconnection replay');

        // The tool call's acknowledgement was lost with the old connection.
        connectionEpoch = 2;
        const replay = (replayReady as (signal: AbortSignal) => Promise<void>)(new AbortController().signal);
        const outcome = await Promise.race([
            replay.then(() => 'replayed'),
            new Promise((resolve) => setTimeout(resolve, 200, 'waiting behind the tool call')),
        ]);

        expect(outcome).toBe('replayed');
        expect(relayOrder).toEqual(['tool-call', 'text:partial', 'text:partial answer']);
        toolCallAck.resolve();
        await flush;
        await messageQueue.flush();
    });

    it('starts queued text when readiness is replayed on the same connection', async () => {
        const relayOrder: string[] = [];
        const toolCallAck = createDeferred<void>();
        const messageQueue = new OutgoingMessageQueue(async (message: { uuid: string }) => {
            relayOrder.push(message.uuid);
            if (message.uuid === 'tool-call') await toolCallAck.promise;
        });
        let replayReady: ((signal: AbortSignal) => Promise<void>) | null = null;
        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: vi.fn(),
            sendAgentMessageCommitted: async (_provider, body) => {
                relayOrder.push(`text:${body.type === 'message' ? body.message : body.type}`);
            },
            sendAgentMessageEphemeral: () => ({ accepted: true, epoch: 1 }),
            getEphemeralStreamConnectionEpoch: () => 1,
            subscribeToTranscriptReplayReady: (listener) => {
                replayReady = listener;
                return () => {
                    replayReady = null;
                };
            },
        }, messageQueue);
        const writer = createStreamedTranscriptWriter({
            provider: 'claude' as any,
            session,
            makeLocalId: () => 'segment-1',
            initialCheckpointDelayMs: 10_000,
            checkpointIntervalMs: 10_000,
            checkpointMinChars: 999,
        });

        messageQueue.enqueue({ type: 'assistant', uuid: 'tool-call', message: { role: 'assistant', content: [] } });
        messageQueue.enqueue({ type: 'user', uuid: 'tool-result', message: { role: 'user', content: [] } });
        writer.appendAssistantDelta('answer');
        await writer.flushAllThroughDurableAdmission({ reason: 'tool-call-boundary' });
        await vi.waitFor(() => expect(relayOrder).toEqual(['tool-call']));
        if (!replayReady) throw new Error('the writer did not subscribe to readiness replay');

        // Readiness converges again on the same connection after a transient feature-probe failure.
        // Pending input waits for this replay, so it must not wait for the tool call's acknowledgement.
        const replay = (replayReady as (signal: AbortSignal) => Promise<void>)(new AbortController().signal);
        const outcome = await Promise.race([
            replay.then(() => 'replayed'),
            new Promise((resolve) => setTimeout(resolve, 200, 'waiting behind the tool call')),
        ]);

        expect(outcome).toBe('replayed');
        expect(relayOrder).toEqual(['tool-call', 'text:answer']);
        toolCallAck.resolve();
        await messageQueue.flush();
    });

    it('proxies optional ephemeral delta sends and connection epochs when the session client supports them', () => {
        const acceptedOutcome = { accepted: true as const, epoch: 3 };
        const sendAgentMessageEphemeralDelta = vi.fn(() => acceptedOutcome);
        const getEphemeralStreamConnectionEpoch = vi.fn(() => 3);

        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: () => {},
            sendAgentMessageCommitted: async () => {},
            sendAgentMessageEphemeral: () => acceptedOutcome,
            sendAgentMessageEphemeralDelta,
            getEphemeralStreamConnectionEpoch,
        }, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeralDelta).toBeTypeOf('function');
        const outcome = session.sendAgentMessageEphemeralDelta?.(
            'claude',
            { type: 'message', message: ' delta' },
            { localId: 'segment-1', tick: 2, baseLength: 5, createdAt: 10, updatedAt: 20 },
        );

        expect(sendAgentMessageEphemeralDelta).toHaveBeenCalledWith(
            'claude',
            { type: 'message', message: ' delta' },
            { localId: 'segment-1', tick: 2, baseLength: 5, createdAt: 10, updatedAt: 20 },
        );
        expect(outcome).toEqual(acceptedOutcome);
        expect(session.getEphemeralStreamConnectionEpoch?.()).toBe(3);
    });

    it('preserves the underlying session receiver while returning ephemeral outcomes', () => {
        const expectedOutcome = { accepted: true as const, epoch: 6 };
        const client = {
            expectedOutcome,
            sendAgentMessage: () => {},
            sendAgentMessageCommitted: async () => {},
            sendAgentMessageEphemeral() {
                return this.expectedOutcome;
            },
            sendAgentMessageEphemeralDelta() {
                return this.expectedOutcome;
            },
        };
        const session = createClaudeRemoteStreamedTranscriptSession(client, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeral?.(
            'claude',
            { type: 'message', message: 'snapshot' },
            { localId: 'segment-1', createdAt: 10 },
        )).toEqual(expectedOutcome);
        expect(session.sendAgentMessageEphemeralDelta?.(
            'claude',
            { type: 'message', message: ' delta' },
            { localId: 'segment-1', tick: 2, baseLength: 8, createdAt: 10 },
        )).toEqual(expectedOutcome);
    });

    it('keeps delta sends unavailable when the session client does not support them', () => {
        const session = createClaudeRemoteStreamedTranscriptSession({
            sendAgentMessage: () => {},
            sendAgentMessageCommitted: async () => {},
            sendAgentMessageEphemeral: () => ({ accepted: true, epoch: 0 }),
        }, directTranscriptOrder);

        expect(session.sendAgentMessageEphemeralDelta).toBeUndefined();
        expect(session.getEphemeralStreamConnectionEpoch).toBeUndefined();
    });
});
