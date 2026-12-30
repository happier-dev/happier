import type { ACPProvider } from '../sessionMessageTypes.js';
import type { HolderReplayCommit } from '../sessionHolderReplayPosition.js';
import type { CommittedTranscriptAdmission } from '../transcriptPort.js';

import type { CreateStreamedTranscriptWriterInput } from './createStreamedTranscriptWriter.js';
import type { CommittedHolderReplayRow } from './holderReplayCoverage.js';
import type { StreamedTranscriptCheckpoint, StreamedTranscriptFlushSummary, StreamedTranscriptWriter, StreamedTranscriptWriterSession } from './types.js';

type FlushReason = Parameters<StreamedTranscriptWriter['flushAll']>[0]['reason'];
type Delta = Readonly<{ deltaText: string; holderReplay?: HolderReplayCommit; streamMessageId?: string }>;
type CommittedHolderMetadata = readonly CommittedHolderReplayRow[];

export type KeyedStreamArgs = Readonly<{
  streamKey: string;
  sidechainId: string | null;
  messageId?: string;
  foregroundTurnId?: string;
  phase?: 'commentary';
}>;

export type KeyedStreamedTranscriptBridgeParams<TArgs extends KeyedStreamArgs> = Readonly<{
  provider: ACPProvider;
  createSessionForStream: (args: TArgs) => StreamedTranscriptWriterSession;
  loadCommittedHolderReplayMetadata?: () => Promise<CommittedHolderMetadata>;
  initialCheckpointDelayMs?: number | null;
  checkpointIntervalMs?: number | null;
  checkpointMinChars?: number | null;
  liveSnapshotIntervalMs?: number | null;
  liveSnapshotMinChars?: number | null;
  durableCommitsRequireExplicitEnable?: boolean | ((args: TArgs) => boolean);
}>;

export function createKeyedStreamedTranscriptBridge<TArgs extends KeyedStreamArgs>(
  params: KeyedStreamedTranscriptBridgeParams<TArgs>,
  createStreamedTranscriptWriter: (input: CreateStreamedTranscriptWriterInput) => StreamedTranscriptWriter,
) {
  const writerByStreamKey = new Map<string, Readonly<{ writer: StreamedTranscriptWriter; args: TArgs }>>();

  let holderMetadata: Promise<CommittedHolderMetadata> | undefined;
  const getOrCreateWriter = (args: TArgs, committedHolderReplayMetadata?: CommittedHolderMetadata): StreamedTranscriptWriter => {
    const existing = writerByStreamKey.get(args.streamKey);
    if (existing) return existing.writer;

    const durableCommitsRequireExplicitEnable = typeof params.durableCommitsRequireExplicitEnable === 'function'
      ? params.durableCommitsRequireExplicitEnable(args)
      : params.durableCommitsRequireExplicitEnable;
    const messageId = args.messageId;
    const writer = createStreamedTranscriptWriter({
      provider: params.provider,
      session: params.createSessionForStream(args),
      ...(committedHolderReplayMetadata ? { committedHolderReplayMetadata } : {}),
      runtimeTurnId: args.foregroundTurnId ?? null,
      ...(messageId ? { namedMessageId: messageId, makeLocalId: () => messageId } : {}),
      initialCheckpointDelayMs: params.initialCheckpointDelayMs,
      checkpointIntervalMs: params.checkpointIntervalMs,
      checkpointMinChars: params.checkpointMinChars,
      liveSnapshotIntervalMs: params.liveSnapshotIntervalMs,
      liveSnapshotMinChars: params.liveSnapshotMinChars,
      durableCommitsRequireExplicitEnable,
    });
    writerByStreamKey.set(args.streamKey, { writer, args });
    return writer;
  };

  const loadHolderMetadata = () => {
    if (!params.loadCommittedHolderReplayMetadata) throw new Error('Missing committed holder replay baseline');
    holderMetadata ??= params.loadCommittedHolderReplayMetadata().catch(error => {
      holderMetadata = undefined;
      throw error;
    });
    return holderMetadata;
  };

  const append = (kind: 'appendAssistantDelta' | 'appendThinkingDelta', args: TArgs & Delta): void | Promise<void> => {
    const write = (metadata?: CommittedHolderMetadata) => {
      getOrCreateWriter(args, metadata)[kind](args.deltaText, {
        sidechainId: args.sidechainId,
        ...(kind === 'appendAssistantDelta' && args.phase === 'commentary' ? { meta: { phase: args.phase } } : {}),
        ...(kind === 'appendAssistantDelta' && args.streamMessageId ? { streamMessageId: args.streamMessageId } : {}),
        ...(args.holderReplay ? { holderReplay: args.holderReplay } : {}),
      });
    };
    if (!args.holderReplay?.adopted) return write();
    return loadHolderMetadata().then(write);
  };

  return {
    restoreCheckpoint(args: TArgs & Readonly<{
      kind: 'assistant' | 'thinking';
      checkpoint: StreamedTranscriptCheckpoint;
      streamMessageId?: string;
    }>) {
      getOrCreateWriter(args).restoreCheckpoint(args.kind, args.checkpoint, args.streamMessageId);
    },

    appendAssistantDelta(args: TArgs & Delta) {
      return append('appendAssistantDelta', args);
    },

    appendThinkingDelta(args: TArgs & Delta) {
      return append('appendThinkingDelta', args);
    },

    overrideAssistantText(args: TArgs & Readonly<{ text: string }>) {
      getOrCreateWriter(args).overrideAssistantText(args.text, { sidechainId: args.sidechainId });
    },

    overrideThinkingText(args: TArgs & Readonly<{ text: string }>) {
      getOrCreateWriter(args).overrideThinkingText(args.text, { sidechainId: args.sidechainId });
    },

    enableDurableCommitsForStream(args: TArgs) {
      getOrCreateWriter(args).enableDurableCommits();
    },

    async finalizeSegment(args: TArgs & Readonly<{
      channel: 'assistant' | 'reasoning';
      text: string | undefined;
      sourceMessageId: string;
      holderReplay?: HolderReplayCommit;
      unnamedStreamKey?: string;
      withdrawn?: true;
      admission?: CommittedTranscriptAdmission;
    }>) {
      if (args.holderReplay?.adopted && args.holderReplay.finishFromStream && !writerByStreamKey.has(args.streamKey)) {
        getOrCreateWriter(args, await loadHolderMetadata());
      }
      // A native identity takes precedence over the foreground unnamed handoff.
      // Both paths finalize through the same writer, including empty corrections.
      const streamKey = writerByStreamKey.has(args.streamKey)
        ? args.streamKey
        : args.unnamedStreamKey;
      if (streamKey === undefined) return null;
      const entry = writerByStreamKey.get(streamKey);
      if (!entry || (streamKey !== args.streamKey && entry.args.messageId)) return null;
      const summary = await entry.writer.finalizeSegment({
        kind: args.channel === 'assistant' ? 'assistant' : 'thinking',
        sidechainId: args.sidechainId,
        text: args.text,
        sourceMessageId: args.sourceMessageId,
        holderReplay: args.holderReplay,
        admission: args.admission,
        // The final source fact can omit turn scope while naming an already
        // foreground-owned message. Its exact receipt still belongs to that turn.
        retainForTurnEnd: entry.args.foregroundTurnId !== undefined,
        withdrawn: args.withdrawn,
      });
      if (!entry.writer.hasPendingSegments()) {
        writerByStreamKey.delete(streamKey);
      } else if (summary && streamKey !== args.streamKey) {
        // The native commit names this row without changing its durable local ID.
        writerByStreamKey.delete(streamKey);
        writerByStreamKey.set(args.streamKey, {
          writer: entry.writer,
          args: { ...entry.args, streamKey: args.streamKey, messageId: args.sourceMessageId },
        });
      }
      return summary;
    },

    async flushAll(args: Readonly<{ reason: FlushReason; interruptedReason?: string; selectStream?: (stream: TArgs) => boolean }>) {
      const summaries: readonly StreamedTranscriptFlushSummary[] = await Promise.all(
        Array.from(writerByStreamKey.values())
          .filter((entry) => !args.selectStream || args.selectStream(entry.args))
          .map((entry) => entry.writer.flushAll({
            ...args,
            // Save text before the tool while the named native message still owns
            // this row and its source timestamps.
            keepOpen: args.reason === 'tool-call-boundary' && entry.args.messageId !== undefined,
          })),
      );
      for (const [streamKey, { writer }] of writerByStreamKey) {
        if (!writer.hasPendingSegments()) writerByStreamKey.delete(streamKey);
      }
      return summaries;
    },

    hasStream(streamKey: string) {
      return writerByStreamKey.has(streamKey);
    },

    clear() {
      for (const { writer } of writerByStreamKey.values()) {
        writer.discard();
      }
      writerByStreamKey.clear();
    },
  };
}
