import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions';
import { readConversationTurnOriginV1FromMessageMeta } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import type { PrepareVoiceConversationReplay, VoiceReplayTextTurn } from '@happier-dev/plugin-sdk/voice/client';
import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import type { Metadata } from '@happier-dev/session-core/state';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readCanonicalVoiceTranscriptAttemptKey } from '@/voice/transcript/canonicalProjector';
import { hasVoiceTranscriptNoteMeta } from '@/voice/transcript/voiceTranscriptNoteMeta';
import { isSameVoiceReplayRecipient, readVoiceReplayStretch, writeVoiceReplayStretch, type VoiceReplayRecipient, type VoiceReplayStretch } from './voiceProviderConversationMetadata';

type VoiceReplayCarrier = Readonly<{
  sequence: number;
  attemptId: string;
  isNew: boolean;
  isCurrent(): boolean;
  writeMetadata(update: (metadata: Metadata) => Metadata): Promise<unknown>;
}>;

export function prepareVoiceConversationReplay(input: VoiceReplayCarrier & Readonly<{
  providerId: string;
  sessionId: string;
  metadata: Record<string, unknown> | null;
  scope: ServerAccountScope;
  readEarlierTurns?: boolean;
  recentMessagesCount: number;
  maxSeedChars: number;
  signal: AbortSignal;
  readEpoch(): Promise<number | null>;
  readCredentialIdentity(account?: 'home_hosted' | 'provider_connection'): Promise<string | null>;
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
  let latestSpokenAttemptId: string | undefined;
  let replayed = false;
  let eligibleTurns: readonly VoiceReplayTextTurn[] = [];
  let persistence: Promise<unknown> = Promise.resolve();
  let recorded = false;
  const report = () => input.onResult?.({ hadEarlierWords, replayed });
  // Run the existing exact-Home read alongside credential and transport preparation.
  const page = !input.isNew && input.readEarlierTurns !== false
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
      const stretch = prior;
      if (!stretch || stretch.providerId !== input.providerId) return [];

      const attemptIndexes = new Map(stretch.attemptIds.map((id, index) => [id, index]));
      let latestSpokenIndex = -1;
      const matchingWords = words.filter(({ seq, localId, role, meta }) => {
        if ((seq ?? 0) <= stretch.afterSeq) return false;
        const attemptId = readCanonicalVoiceTranscriptAttemptKey(localId, role);
        const index = attemptId ? attemptIndexes.get(attemptId) : undefined;
        if (index === undefined) return false;
        const origin = readConversationTurnOriginV1FromMessageMeta(meta);
        if (origin?.channel !== 'realtime_conversation' || !origin.source
          || `${origin.source.pluginId}/${origin.source.contributionId}` !== input.providerId) return false;
        latestSpokenIndex = Math.max(latestSpokenIndex, index);
        return true;
      });
      latestSpokenAttemptId = stretch.attemptIds[latestSpokenIndex];
      return matchingWords;
    }) : null;
  const epoch = input.readEpoch().catch(() => null);

  let admitted: Promise<VoiceReplayRecipient | null> | undefined;
  const recordCarrier = async (carrier: VoiceReplayCarrier, recipient: VoiceReplayRecipient | null) => {
    // The admitted call owns its recorded boundary even if Stop retires
    // its transport before the Home finishes the metadata update.
    if (!carrier.isCurrent() || (!recipient && (carrier.isNew || !prior))) return;
    await carrier.writeMetadata(metadata => {
      if (!carrier.isCurrent()) return metadata;
      const current = readVoiceReplayStretch(metadata);
      if (!recipient || explicitlyOff(metadata)) return current ? writeVoiceReplayStretch(metadata, null) : metadata;
      const continuing = !carrier.isNew && isSameVoiceReplayRecipient(current, recipient) ? current : null;
      // The canonical transcript id carries the publishing attempt of each turn.
      const attemptIds = [...new Set([...(continuing?.attemptIds ?? []), carrier.attemptId])].slice(-SESSION_TRANSCRIPT_GET_MAX_LIMIT);
      return writeVoiceReplayStretch(metadata, { ...recipient, afterSeq: continuing?.afterSeq ?? carrier.sequence, attemptIds });
    });
  };

  const prepare: PrepareVoiceConversationReplay = ({ endpoint, account }) => {
    recorded = true;
    const credential = input.readCredentialIdentity(account).catch(() => null);
    const admission = Promise.all([epoch, credential]).then(([transcriptEpoch, credentialIdentity]) =>
      !memoryOff && transcriptEpoch !== null && credentialIdentity && endpoint
        ? { providerId: input.providerId, endpoint, credentialIdentity, transcriptEpoch } : null,
    );
    admitted = admission;
    persistence = admission.then(recipient => recordCarrier(input, recipient)).catch(() => undefined);

    if (page && !memoryOff) void Promise.all([page, admission]).then(([words, recipient]) => {
      const stretch = prior;
      if (memoryOff || !stretch || !recipient || !isSameVoiceReplayRecipient(stretch, recipient) || !scopeIsCurrent()) return;
      const newest = [...words].sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
      const turns: VoiceReplayTextTurn[] = [];
      let seedChars = 0;
      for (const { role, text } of newest) {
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

  const coversEarlierTurns = (stretch: VoiceReplayStretch | null, attemptId: string): boolean => {
    if (!stretch || stretch.providerId !== input.providerId) return false;
    const savedIndex = stretch.attemptIds.indexOf(attemptId);
    if (savedIndex < 0) return false;
    // A native handle can span silent calls. Later words need evidence of a
    // newer handle before native resumption can stand in for transcript replay.
    return latestSpokenAttemptId === undefined
      || savedIndex >= stretch.attemptIds.indexOf(latestSpokenAttemptId);
  };

  return {
    prepare,
    rebind(carrier: VoiceReplayCarrier, readEpoch: () => Promise<number | null>) {
      if (!admitted) return;
      persistence = Promise.all([persistence, admitted, readEpoch()]).then(([, recipient, transcriptEpoch]) =>
        recipient && transcriptEpoch !== null ? recordCarrier(carrier, { ...recipient, transcriptEpoch }) : undefined,
      ).catch(() => undefined);
      return persistence;
    },
    canResumeNative(attemptId: string | undefined, reconnectMetadata?: Record<string, unknown> | null) {
      if (attemptId === undefined || memoryOff) return false;
      if (reconnectMetadata !== undefined) {
        if (explicitlyOff(reconnectMetadata)) return false;
        if (attemptId === input.attemptId) return true;
        if (coversEarlierTurns(readVoiceReplayStretch(reconnectMetadata), attemptId)) return true;
      }
      return transcriptReadable && coversEarlierTurns(prior, attemptId);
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
