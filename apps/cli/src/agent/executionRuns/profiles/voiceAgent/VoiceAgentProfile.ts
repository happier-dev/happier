import type { ExecutionRunReplaySeedRequest } from '@happier-dev/protocol';
import type { ExecutionRunIntentProfile } from '../ExecutionRunIntentProfile';
import { configuration } from '@/configuration';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { VoiceAgentError } from '@/agent/voice/agent/voiceAgentTypes';
import { readStoredCredentials } from '@/persistence';
import type { ReplaySeedDraftResolution } from '@/session/replay/resolveReplaySeedDraft';

function isVoiceSessionReplay(value: unknown): value is Extract<ExecutionRunReplaySeedRequest, { kind: 'voice_session.v1' }> {
  return Boolean(
    value
    && typeof value === 'object'
    && 'kind' in value
    && value.kind === 'voice_session.v1',
  );
}

export const VoiceAgentProfile: ExecutionRunIntentProfile = {
  intent: 'voice_agent',
  transcriptMaterialization: 'none',
  buildPrompt: (params) => params.instructions,
  prepareStartParams: async ({ request, cwd }) => {
    if (!isVoiceSessionReplay(request.replay)) {
      return undefined;
    }
    const replay = request.replay;

    const credentials = await readStoredCredentials().catch(() => null);
    if (!credentials) {
      return undefined;
    }

    // Catalog registration remains cold; replay reaches Session runtime only
    // when this profile prepares an authenticated continuation.
    const { resolveReplaySeedDraft } = await import('@/session/replay/resolveReplaySeedDraft');
    const replayStrategy =
      replay.strategy === 'summary_plus_recent' ? 'summary_plus_recent' : 'recent_messages';
    const replaySeed = await resolveReplaySeedDraft({
      credentials,
      cwd,
      source: {
        kind: 'voice_session.v1',
        previousSessionId: replay.previousSessionId,
        transcriptEpoch: replay.transcriptEpoch,
      },
      strategy: replayStrategy,
      recentMessagesCount: replay.recentMessagesCount ?? 16,
      maxSeedChars:
        typeof replay.maxSeedChars === 'number'
          ? replay.maxSeedChars
          : configuration.replaySeedMaxChars,
      candidateLimit: configuration.replaySeedCandidateLimit,
      summaryRunner: replay.summaryRunner ?? null,
    }).catch((): ReplaySeedDraftResolution => ({ status: 'unavailable' }));

    if (replaySeed.status === 'summary_refused') {
      throw new VoiceAgentError(replaySeed.code, replaySeed.message);
    }

    // A voice run seeds when there is something to seed with. Both an empty
    // source and a failed retrieval leave the run unseeded here; only the
    // Agent transition needs to tell them apart.
    if (replaySeed.status !== 'seeded') {
      return undefined;
    }

    const initialContext = [String(request.initialContext ?? '').trim(), replaySeed.seedDraft]
      .filter((value) => value.length > 0)
      .join('\n\n');

    return {
      initialContext,
      ...(
        request.bootstrapMode === 'ready_handshake'
        && typeof request.initialContextMode !== 'string'
          ? { initialContextMode: 'first_turn' as const }
          : {}
      ),
    };
  },
  computeSidechainStreamText: ({ fullText }) => fullText,
  listAvailableActionIds: ({ controllerKind }) =>
    controllerKind === 'voice_agent'
      ? ['voice_agent.welcome', 'voice_agent.commit']
      : [],
  onBoundedComplete: ({ start, rawText, finishedAtMs }) => {
    const summary = rawText.trim().length > 0 ? redactTranscriptSecrets(rawText.trim()) : 'Voice agent completed.';
    return {
      status: 'succeeded',
      summary,
      toolResultOutput: {
        status: 'succeeded',
        summary,
        runId: start.runId,
        callId: start.callId,
        sidechainId: start.sidechainId,
        backendId: start.backendId,
        intent: start.intent,
        startedAtMs: start.startedAtMs,
        finishedAtMs,
      },
    };
  },
};
