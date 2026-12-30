import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions';
import { readConversationTurnOriginV1FromMessageMeta } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import type { PrepareVoiceConversationReplay, VoiceReplayTextTurn } from '@happier-dev/plugin-sdk/voice/client';
import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import type { Metadata } from '@happier-dev/session-core/state';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readCanonicalVoiceTranscriptAttemptKey } from '@/voice/transcript/canonicalProjector';
import { hasVoiceTranscriptNoteMeta } from '@/voice/transcript/voiceTranscriptNoteMeta';
import { isSameVoiceReplayRecipient, readVoiceReplayStretch, writeVoiceReplayStretch } from './voiceProviderConversationMetadata';

export function prepareVoiceConversationReplay(input: Readonly<{
  providerId: string;
  sessionId: string;
  sequence: number;
  metadata: Record<string, unknown> | null;
  scope: ServerAccountScope;
  attemptId: string;
  isNew: boolean;
  recentMessagesCount: number;
  maxSeedChars: number;
  isCurrent(): boolean;
  signal: AbortSignal;
  readEpoch(): Promise<number | null>;
  readCredentialIdentity(account?: 'home_hosted' | 'provider_connection'): Promise<string | null>;
  writeMetadata(update: (metadata: Metadata) => Metadata): Promise<unknown>;
  onResult?: (result: Readonly<{ hadEarlierWords: boolean; replayed: boolean }>) => void;
}>) {
  let prior = readVoiceReplayStretch(input.metadata);
  const scopeIsCurrent = () => !input.signal.aborted && input.isCurrent();
  const explicitlyOff = (metadata: Record<string, unknown> | null) => {
    const work = metadata?.work;
    return work !== null && typeof work === 'object' && Reflect.get(work, 'memoryEnabled') === false;
  };
  let memoryOff = explicitlyOff(input.metadata);
  let sequence = input.sequence;
  let hadEarlierWords = false;
  let transcriptReadable = false;
  let replayed = false;
  let eligibleTurns: readonly VoiceReplayTextTurn[] = [];
  let persistence: Promise<unknown> = Promise.resolve();
  let recorded = false;
  const report = () => input.onResult?.({ hadEarlierWords, replayed });
  // Run the existing exact-Home read alongside credential and transport preparation.
  const page = !input.isNew
    ? readSessionTranscriptForAction({
      sessionId: input.sessionId, signal: input.signal, roles: ['user', 'assistant'],
      limit: SESSION_TRANSCRIPT_GET_MAX_LIMIT, includeRaw: true,
    }, input.scope, {
      includeLocalIds: true,
      onSession(session) {
        sequence = Math.max(sequence, session.seq);
        const metadata = readSessionOwnerMetadataView(session);
        prior = readVoiceReplayStretch(metadata);
        memoryOff ||= explicitlyOff(metadata);
      },
    }).then(transcript => {
      if (!scopeIsCurrent()) return [];
      if (!transcript.ok) {
        hadEarlierWords = transcript.errorCode === 'session_transcript_content_unavailable'
          || (prior !== null && sequence > prior.afterSeq);
        report();
        return [];
      }
      transcriptReadable = true;
      const words = transcript.items.flatMap(item => {
        const { raw, role, text } = item;
        if ((role !== 'user' && role !== 'assistant') || !text || !raw || typeof raw !== 'object') return [];
        const meta = Reflect.get(raw, 'meta');
        return hasVoiceTranscriptNoteMeta(meta) ? [] : [{ ...item, role, text, meta }];
      });
      hadEarlierWords = words.length > 0;
      report();
      return words;
    }) : null;
  const epoch = input.readEpoch().catch(() => null);

  const prepare: PrepareVoiceConversationReplay = ({ endpoint, account }) => {
    recorded = true;
    const credential = input.readCredentialIdentity(account).catch(() => null);
    const admitted = Promise.all([epoch, credential]).then(([transcriptEpoch, credentialIdentity]) =>
      !memoryOff && transcriptEpoch !== null && credentialIdentity && endpoint
        ? { providerId: input.providerId, endpoint, credentialIdentity, transcriptEpoch } : null,
    );
    persistence = admitted.then(async recipient => {
      // The admitted call owns its recorded boundary even if Stop retires
      // its transport before the Home finishes the metadata update.
      if (!input.isCurrent() || (!recipient && !prior)) return;
      await input.writeMetadata(metadata => {
        if (!input.isCurrent()) return metadata;
        const current = readVoiceReplayStretch(metadata);
        if (!recipient) return current ? writeVoiceReplayStretch(metadata, null) : metadata;
        const continuing = !input.isNew && isSameVoiceReplayRecipient(current, recipient) ? current : null;
        // A retired call can still finish persisting a previously accepted turn.
        // Its canonical transcript id carries its publishing attempt.
        const attemptIds = [...continuing?.attemptIds ?? [], input.attemptId].slice(-SESSION_TRANSCRIPT_GET_MAX_LIMIT);
        return writeVoiceReplayStretch(metadata, { ...recipient, afterSeq: continuing?.afterSeq ?? input.sequence, attemptIds });
      });
    }).catch(() => undefined);

    if (page && !memoryOff) void Promise.all([page, admitted]).then(([words, recipient]) => {
      const stretch = prior;
      if (memoryOff || !stretch || !recipient || !isSameVoiceReplayRecipient(stretch, recipient) || !scopeIsCurrent()) return;
      const attemptIds = new Set(stretch.attemptIds);
      const newest = [...words].sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
      const turns: VoiceReplayTextTurn[] = [];
      let seedChars = 0;
      for (const { seq, localId, role, text, meta } of newest) {
        if ((seq ?? 0) <= stretch.afterSeq) break;
        const attempt = readCanonicalVoiceTranscriptAttemptKey(localId, role);
        const origin = readConversationTurnOriginV1FromMessageMeta(meta);
        if (!attempt || !attemptIds.has(attempt) || origin?.channel !== 'realtime_conversation' || !origin.source
          || `${origin.source.pluginId}/${origin.source.contributionId}` !== input.providerId) continue;
        seedChars += text.length;
        if (seedChars > input.maxSeedChars || turns.length >= input.recentMessagesCount) break;
        turns.push({ role, text });
      }
      eligibleTurns = turns.reverse();
    }).catch(() => undefined);

    return accept => {
      const turns = !memoryOff && scopeIsCurrent() && eligibleTurns.length
        && (!accept || accept(eligibleTurns, input.maxSeedChars)) ? eligibleTurns : [];
      replayed = turns.length > 0;
      report();
      return turns;
    };
  };

  return {
    prepare,
    canResumeNative(attemptId: string | undefined, reconnectMetadata?: Record<string, unknown> | null) {
      if (attemptId === undefined || memoryOff) return false;
      if (reconnectMetadata !== undefined) {
        if (explicitlyOff(reconnectMetadata)) return false;
        if (attemptId === input.attemptId) return true;
      }
      return transcriptReadable && prior?.providerId === input.providerId && prior.attemptIds.includes(attemptId);
    },
    recordUnrecognizedRecipient() {
      if (!recorded && prior && scopeIsCurrent()) {
        // An admitted call without a replay ingress still ends the previous stretch.
        persistence = input.writeMetadata(metadata => scopeIsCurrent() && readVoiceReplayStretch(metadata)
          ? writeVoiceReplayStretch(metadata, null) : metadata).catch(() => undefined);
      }
    },
    settled: () => persistence,
  };
}
