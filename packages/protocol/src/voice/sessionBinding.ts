import { readSystemSessionMetadataFromMetadata } from '../sessions/metadata/systemSessionV1.js';

export const HAPPIER_VOICE_BINDING_NONCE_DYNAMIC_VARIABLE = 'happier_voice_binding_nonce' as const;
export const HAPPIER_VOICE_LEASE_ID_DYNAMIC_VARIABLE = 'happier_voice_lease_id' as const;

export const VOICE_CONVERSATION_SYSTEM_SESSION_KEY = 'voice_conversation';
export const VOICE_CONVERSATION_RETIRED_SYSTEM_SESSION_KEY = 'voice_conversation_retired';
/** Legacy hidden carrier marker retained by the existing Voice lookup owner. */
export const VOICE_CONVERSATION_LEGACY_SYSTEM_SESSION_KEY = 'voice_carrier';

/** Retired carriers retain Activity custody, but never become reusable Voice sessions. */
export function isVoiceConversationCustodySessionMetadata(metadata: unknown): boolean {
  const systemSession = readSystemSessionMetadataFromMetadata({ metadata });
  const key = String(systemSession?.key ?? '').trim();
  return systemSession?.hidden === true && (
    key === VOICE_CONVERSATION_SYSTEM_SESSION_KEY
    || key === VOICE_CONVERSATION_LEGACY_SYSTEM_SESSION_KEY
    || key === VOICE_CONVERSATION_RETIRED_SYSTEM_SESSION_KEY
  );
}

export function isLegacyVoiceConversationCustodySessionMetadata(metadata: unknown): boolean {
  return typeof metadata === 'object' && metadata !== null
    && 'hiddenSystemSession' in metadata && metadata.hiddenSystemSession === true
    && 'systemSessionKind' in metadata && metadata.systemSessionKind === 'voice_custody';
}

export function isVoiceConversationSystemSessionMetadata(metadata: unknown): boolean {
  const systemSession = readSystemSessionMetadataFromMetadata({ metadata });
  const key = String(systemSession?.key ?? '').trim();
  return systemSession?.hidden === true && (
    key === VOICE_CONVERSATION_SYSTEM_SESSION_KEY
    || key === VOICE_CONVERSATION_LEGACY_SYSTEM_SESSION_KEY
  );
}

export const VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG =
  'system:voice-transcript-history:v1';
export const VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_KEY =
  'voice_transcript_history';

export function isVoiceTranscriptHistorySessionMetadata(metadata: unknown): boolean {
  const marker = readSystemSessionMetadataFromMetadata({ metadata });
  return marker?.v === 1 && marker.hidden === true && marker.key === VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_KEY;
}

/** The owner history includes retired carriers and targetless transcripts. */
export function isVoiceConversationHistorySessionMetadata(metadata: unknown): boolean {
  return readSystemSessionMetadataFromMetadata({ metadata })
    ? isVoiceConversationCustodySessionMetadata(metadata) || isVoiceTranscriptHistorySessionMetadata(metadata)
    : isLegacyVoiceConversationCustodySessionMetadata(metadata);
}
