import type { ExecutionRunReplaySeedRequest } from '@happier-dev/protocol';
import type { ExecutionRunIntentProfile } from '../ExecutionRunIntentProfile';
import { configuration } from '@/configuration';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { VoiceAgentError } from '@/agent/voice/agent/voiceAgentTypes';
import { readAuthenticationStatus } from '@/api/client/httpStatusError';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

const UNREADABLE_HISTORY_CONTEXT = 'The earlier Voice conversation could not be read. If the person refers to it, say so once and carry on. Otherwise don\'t mention it.';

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
  prepareStartParams: async ({ request, cwd, promptCredentials: credentials, readReplaySummaryCandidates }) => {
    if (!isVoiceSessionReplay(request.replay)) {
      return undefined;
    }
    const replay = request.replay;

    const home = credentials?.requesterSessionCredentialScope;
    if (!credentials || !home) {
      throw new VoiceAgentError('requester_account_context_unavailable', 'Voice replay requires the asking Account');
    }

    // Catalog registration remains cold; replay reaches Session runtime only
    // when this profile prepares an authenticated continuation.
    const { resolveReplaySeedDraft } = await import('@/session/replay/resolveReplaySeedDraft');
    const replayStrategy =
      replay.strategy === 'summary_plus_recent' ? 'summary_plus_recent' : 'recent_messages';
    const replaySeed = await runWithServerHttpBaseUrl(home.serverHttpBaseUrl, () => resolveReplaySeedDraft({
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
      summaryExecution: { credentials,
        ...(readReplaySummaryCandidates ? { deps: { readCandidates: readReplaySummaryCandidates } } : {}) },
    })).catch((error: unknown) => {
      // Voice starts without its history; only a sign-in the Home rejects outright stops it.
      if (readAuthenticationStatus(error) === 403) return { status: 'unavailable' } as const;
      throw error;
    });

    if (replaySeed.status === 'summary_refused') {
      throw new VoiceAgentError(replaySeed.code, replaySeed.message);
    }

    // A new or cleared conversation has nothing to carry over and nothing to mention.
    if (replaySeed.status === 'no_source_dialog') {
      return undefined;
    }

    const history = replaySeed.status === 'seeded' ? replaySeed.seedDraft : UNREADABLE_HISTORY_CONTEXT;
    const initialContext = [String(request.initialContext ?? '').trim(), history]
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
