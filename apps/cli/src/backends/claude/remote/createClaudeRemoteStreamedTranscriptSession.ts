import type { StreamedTranscriptWriterSession } from '@/api/session/streamedTranscriptWriter';
import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import type { EphemeralSendResult } from '@/api/session/ephemeralSendOutcome';
import type { SessionTranscriptCommitOrder } from '@/api/session/sessionClient';

export type ClaudeRemoteStreamedTranscriptEphemeralOptions = Readonly<{
    localId: string;
    createdAt: number;
    updatedAt?: number;
    meta?: Record<string, unknown>;
    tick?: number;
}>;

export type ClaudeRemoteStreamedTranscriptEphemeralDeltaOptions = Readonly<{
    localId: string;
    tick: number;
    baseLength: number;
    createdAt: number;
    updatedAt?: number;
    meta?: Record<string, unknown>;
}>;

export type ClaudeRemoteStreamedTranscriptClient = Readonly<{
    subscribeToTranscriptReplayReady?: StreamedTranscriptWriterSession['subscribeToTranscriptReplayReady'];
    enqueueAgentMessageCommitted?: StreamedTranscriptWriterSession['enqueueAgentMessageCommitted'];
    sendAgentMessageEphemeral?: (
        provider: ACPProvider,
        body: ACPMessageData,
        opts: ClaudeRemoteStreamedTranscriptEphemeralOptions,
    ) => EphemeralSendResult;
    sendAgentMessageEphemeralDelta?: (
        provider: ACPProvider,
        body: ACPMessageData,
        opts: ClaudeRemoteStreamedTranscriptEphemeralDeltaOptions,
    ) => EphemeralSendResult;
    getEphemeralStreamConnectionEpoch?: () => number;
}>;

export type ClaudeRemoteStreamedTranscriptSession = StreamedTranscriptWriterSession & Readonly<{
    sendAgentMessageEphemeral?: (
        provider: ACPProvider,
        body: ACPMessageData,
        opts: ClaudeRemoteStreamedTranscriptEphemeralOptions,
    ) => EphemeralSendResult;
}>;

export function createClaudeRemoteStreamedTranscriptSession(
    client: ClaudeRemoteStreamedTranscriptClient,
    transcriptOrder: SessionTranscriptCommitOrder,
): ClaudeRemoteStreamedTranscriptSession {
    const sendEphemeral = client.sendAgentMessageEphemeral?.bind(client);
    const sendEphemeralDelta = client.sendAgentMessageEphemeralDelta?.bind(client);
    const subscribeToReplayReady = client.subscribeToTranscriptReplayReady?.bind(client);
    const enqueue = client.enqueueAgentMessageCommitted?.bind(client);
    return {
        ...(subscribeToReplayReady ? { subscribeToTranscriptReplayReady: subscribeToReplayReady } : {}),
        ...(enqueue
            ? {
                enqueueAgentMessageCommitted: (provider, body, opts) =>
                    transcriptOrder.runInOrder(() => enqueue(provider, body, { ...opts, awaitDelivery: false })),
            }
            : {}),
        ...(typeof sendEphemeral === 'function'
            ? {
                sendAgentMessageEphemeral: (provider, body, opts) =>
                    sendEphemeral(provider, body, opts),
            }
            : {}),
        ...(typeof sendEphemeralDelta === 'function'
            ? {
                sendAgentMessageEphemeralDelta: (
                    provider: ACPProvider,
                    body: ACPMessageData,
                    opts: ClaudeRemoteStreamedTranscriptEphemeralDeltaOptions,
                ) => sendEphemeralDelta(provider, body, opts),
            }
            : {}),
        ...(typeof client.getEphemeralStreamConnectionEpoch === 'function'
            ? {
                getEphemeralStreamConnectionEpoch: () => client.getEphemeralStreamConnectionEpoch?.() ?? 0,
            }
            : {}),
    };
}
