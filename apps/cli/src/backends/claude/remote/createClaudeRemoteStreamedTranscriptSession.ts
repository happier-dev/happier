import { isStreamingSegmentSnapshotMeta, type StreamedTranscriptWriterSession } from '@/api/session/streamedTranscriptWriter';
import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import type { EphemeralSendResult } from '@/api/session/ephemeralSendOutcome';
import type { SessionTranscriptCommitOrder } from '@/api/session/sessionClient';
import type { SessionTranscriptObservationProvenanceV1 } from '@happier-dev/protocol';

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
    sendAgentMessage: (
        provider: ACPProvider,
        body: ACPMessageData,
        opts?: { localId?: string; meta?: Record<string, unknown> },
    ) => void;
    sendAgentMessageCommitted?: (
        provider: ACPProvider,
        body: ACPMessageData,
        opts: { localId: string; meta?: Record<string, unknown> },
    ) => Promise<void>;
    enqueueAgentMessageCommitted?: (
        provider: ACPProvider,
        body: ACPMessageData,
        opts: {
            localId: string;
            meta?: Record<string, unknown>;
            provenance: SessionTranscriptObservationProvenanceV1;
        },
    ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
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
    const readConnectionEpoch = client.getEphemeralStreamConnectionEpoch?.bind(client);
    // Streamed text is produced after SDK rows already queued, so a segment's first commit waits
    // behind them. Once it settles, the segment's later commits go at once: the relay updates the
    // row in place, and a retry's turn has passed while the rows still queued came after it. The
    // first replay on a new connection also starts the text still queued: pending input waits for
    // that replay, and rows sent on the old connection can wait for acknowledgements that never arrive.
    const queuedTextCommits = new Set<() => void>();
    // An id stays here from when its segment's first commit settles until its final snapshot
    // commits, so a segment whose final snapshot never commits keeps one entry.
    const startedTextLocalIds = new Set<string>();
    let replayedConnectionEpoch = readConnectionEpoch?.() ?? null;
    const commitText: NonNullable<StreamedTranscriptWriterSession['sendAgentMessageCommitted']> = (provider, body, opts) => {
        const commit = async () => {
            try {
                await client.sendAgentMessageCommitted?.(provider, body, opts);
            } catch (error) {
                startedTextLocalIds.add(opts.localId);
                throw error;
            }
            if (isStreamingSegmentSnapshotMeta(opts.meta)) startedTextLocalIds.add(opts.localId);
            else startedTextLocalIds.delete(opts.localId);
        };
        if (startedTextLocalIds.has(opts.localId)) return commit();
        return new Promise<void>((resolve, reject) => {
            let committed: Promise<void> | null = null;
            const start = () => {
                queuedTextCommits.delete(start);
                committed ??= commit().then(resolve, reject);
                return committed;
            };
            queuedTextCommits.add(start);
            transcriptOrder.runInOrder(start).catch(reject);
        });
    };
    return {
        ...(subscribeToReplayReady
            ? {
                subscribeToTranscriptReplayReady: (listener: (signal: AbortSignal) => Promise<void>) =>
                    subscribeToReplayReady((signal) => {
                        const connectionEpoch = readConnectionEpoch?.() ?? null;
                        if (connectionEpoch === null || connectionEpoch !== replayedConnectionEpoch) {
                            replayedConnectionEpoch = connectionEpoch;
                            for (const start of [...queuedTextCommits]) start();
                        }
                        return listener(signal);
                    }),
            }
            : {}),
        sendAgentMessage: (provider, body, opts) => client.sendAgentMessage(provider, body, opts),
        ...(typeof client.sendAgentMessageCommitted === 'function' ? { sendAgentMessageCommitted: commitText } : {}),
        ...(typeof client.enqueueAgentMessageCommitted === 'function'
            ? {
                enqueueAgentMessageCommitted: (provider, body, opts) =>
                    client.enqueueAgentMessageCommitted?.(provider, body, opts)
                    ?? Promise.resolve({ persisted: false, delivered: false }),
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
