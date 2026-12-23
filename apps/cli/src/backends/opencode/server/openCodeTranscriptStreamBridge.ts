import { createKeyedStreamedTranscriptBridge } from '@/api/session/createKeyedStreamedTranscriptBridge';
import type { ACPProvider } from '@/api/session/sessionMessageTypes';
import {
  createOpenCodeTranscriptStreamSession,
  type OpenCodeTranscriptStreamSessionSource,
} from './createOpenCodeTranscriptStreamSession';

type FlushReason = 'tool-call-boundary' | 'turn-end' | 'abort';

type StreamArgs = {
  streamKey: string;
  remoteSessionId: string;
  messageId: string;
  sidechainId: string | null;
};

function buildSidechainMeta(params: {
  streamKey: string;
  remoteSessionId: string;
  messageId: string;
  sidechainId: string | null;
}): Record<string, unknown> {
  if (!params.sidechainId) {
    return {
      happierStreamKey: params.streamKey,
      opencodeMessageId: params.messageId,
      opencodeRemoteSessionId: params.remoteSessionId,
    };
  }

  return {
    happierStreamKey: params.streamKey,
    opencodeMessageId: params.messageId,
    opencodeRemoteSessionId: params.remoteSessionId,
    importedFrom: 'acp-sidechain',
    remoteSessionId: params.remoteSessionId,
    sidechainId: params.sidechainId,
    happierSidechainStreamKey: params.streamKey,
  };
}

export function createOpenCodeTranscriptStreamBridge(params: {
  provider: ACPProvider;
  session: OpenCodeTranscriptStreamSessionSource;
  checkpointIntervalMs?: number | null;
  checkpointMinChars?: number | null;
}) {
  const bridge = createKeyedStreamedTranscriptBridge<StreamArgs>({
    provider: params.provider,
    checkpointIntervalMs: params.checkpointIntervalMs,
    checkpointMinChars: params.checkpointMinChars,
    durableCommitsRequireExplicitEnable: (args) => args.sidechainId === null,
    createSessionForStream: (args) => {
      const baseMeta = buildSidechainMeta(args);
      return createOpenCodeTranscriptStreamSession({
        session: params.session,
        baseMeta,
      });
    },
  });

  // OpenCode allocates a message per reasoning step. Keep its message-scoped
  // projection admission, but publish consecutive steps as one Thinking segment.
  type ThinkingRun = {
    args: StreamArgs;
    parts: Map<string, string>;
    publishedText: string;
    tailStreamKey?: string;
  };
  const admittedStreams = new Map<string, StreamArgs>();
  const runs = new Set<ThinkingRun>();
  const activeRuns = new Map<string, ThinkingRun>();
  let nextRun = 0;
  const scopeKey = (args: StreamArgs) => JSON.stringify([args.remoteSessionId, args.sidechainId]);
  const isAdmitted = (args: StreamArgs, streamKey: string) => args.sidechainId !== null || admittedStreams.has(streamKey);

  const clearProjection = (matches: (args: StreamArgs) => boolean): void => {
    for (const [streamKey, args] of admittedStreams) {
      if (matches(args)) admittedStreams.delete(streamKey);
    }
    for (const run of runs) {
      if (!matches(run.args)) continue;
      runs.delete(run);
      const scope = scopeKey(run.args);
      if (activeRuns.get(scope) === run) activeRuns.delete(scope);
    }
  };

  const publishRun = (run: ThinkingRun) => {
    const text = Array.from(run.parts)
      .filter(([key]) => isAdmitted(run.args, key))
      .map(([, text]) => text)
      .filter(Boolean)
      .join('\n\n');
    if (text === run.publishedText) return;
    bridge.enableDurableCommitsForStream(run.args);
    if (text.startsWith(run.publishedText)) {
      bridge.appendThinkingDelta({ ...run.args, deltaText: text.slice(run.publishedText.length) });
    } else {
      bridge.overrideThinkingText({ ...run.args, text });
    }
    run.publishedText = text;
  };

  const appendThinking = (args: StreamArgs, text: string) => {
    if (!text) return;
    const scope = scopeKey(args);
    let run = activeRuns.get(scope);
    if (!run) {
      run = { args: { ...args, streamKey: `${args.streamKey}:thinking:${nextRun++}` }, parts: new Map(), publishedText: '' };
      runs.add(run);
      activeRuns.set(scope, run);
    }
    const previousText = run.parts.get(args.streamKey);
    if (previousText === undefined) run.tailStreamKey = args.streamKey;
    run.parts.set(args.streamKey, (previousText ?? '') + text);
    // The normal delta path appends only the new bytes; rebuild the run only
    // for snapshot corrections, delayed role admission, or interleaved messages.
    if (isAdmitted(args, args.streamKey) && run.tailStreamKey === args.streamKey) {
      const deltaText = !previousText && run.publishedText ? `\n\n${text}` : text;
      bridge.enableDurableCommitsForStream(run.args);
      bridge.appendThinkingDelta({ ...run.args, deltaText });
      run.publishedText += deltaText;
      return;
    }
    publishRun(run);
  };

  return {
    mergeAssistantMeta: bridge.mergeAssistantMeta,
    appendThinkingDelta(args: StreamArgs & { deltaText: string }) {
      appendThinking(args, args.deltaText);
    },
    overrideThinkingText(args: StreamArgs & { text: string }) {
      if (!args.text) return;
      // The snapshot corrects an existing part. A reply can close the run
      // to new parts, and a tool can settle it before the snapshot arrives.
      let owningRun: ThinkingRun | undefined;
      for (const run of runs) {
        if (run.parts.has(args.streamKey)) owningRun = run;
      }
      if (!owningRun) return;
      owningRun.parts.set(args.streamKey, args.text);
      publishRun(owningRun);
    },
    appendAssistantDelta(args: StreamArgs & { deltaText: string }) {
      if (args.deltaText) activeRuns.delete(scopeKey(args));
      bridge.appendAssistantDelta(args);
    },
    overrideAssistantText(args: StreamArgs & { text: string }) {
      if (args.text) activeRuns.delete(scopeKey(args));
      bridge.overrideAssistantText(args);
    },
    enableDurableCommitsForStream(args: StreamArgs) {
      if (args.sidechainId === null) admittedStreams.set(args.streamKey, args);
      bridge.enableDurableCommitsForStream(args);
      for (const run of runs) {
        if (run.parts.has(args.streamKey)) publishRun(run);
      }
    },
    discardStream(args: StreamArgs) {
      admittedStreams.delete(args.streamKey);
      bridge.discardStream(args);
      for (const run of runs) {
        if (!run.parts.delete(args.streamKey)) continue;
        if (run.tailStreamKey === args.streamKey) run.tailStreamKey = Array.from(run.parts.keys()).at(-1);
        publishRun(run);
      }
    },
    flushStreamsMatching(args: { reason: FlushReason; interruptedReason?: string; matches: (args: StreamArgs) => boolean }) {
      if (args.reason === 'tool-call-boundary') {
        for (const run of runs) {
          if (!args.matches(run.args)) continue;
          const scope = scopeKey(run.args);
          if (activeRuns.get(scope) === run) activeRuns.delete(scope);
          // Keep unresolved reasoning so role confirmation can publish it
          // without replaying the admitted prefix or joining the next run.
          for (const key of run.parts.keys()) {
            if (isAdmitted(run.args, key)) run.parts.delete(key);
          }
          run.publishedText = '';
          if (run.parts.size === 0) runs.delete(run);
        }
      } else {
        clearProjection(args.matches);
      }
      return bridge.flushStreamsMatching(args);
    },
    clear(matches: (stream: StreamArgs) => boolean) {
      clearProjection(matches);
      bridge.clear(matches);
    },
  };
}
