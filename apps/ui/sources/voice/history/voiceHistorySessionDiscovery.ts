import type { EnsureSessionVisibleForRouteResult } from '@/sync/domains/session/sessionRouteHydrationState';
import type { Session } from '@/sync/domains/state/storageTypes';
import {
  isVoiceTranscriptHistorySession,
  VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
} from '@/voice/persistence/voiceTranscriptHistorySession';

export type VoiceHistorySessionDiscoveryDeps = Readonly<{
  lookupByTags(tags: readonly string[]): Promise<readonly Readonly<{ id: string }>[]>;
  hydrateSession(sessionId: string): Promise<EnsureSessionVisibleForRouteResult>;
  readHydratedSession(sessionId: string): Session | null;
}>;

export async function discoverVoiceHistorySession(
  deps: VoiceHistorySessionDiscoveryDeps,
): Promise<string | null> {
  const candidates = await deps.lookupByTags([
    VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
  ]);
  let unresolved: Exclude<EnsureSessionVisibleForRouteResult, { kind: 'available' }> | undefined;
  for (const candidate of candidates) {
    const sessionId = String(candidate.id ?? '').trim();
    if (!sessionId) continue;
    const hydration = await deps.hydrateSession(sessionId);
    if (hydration.kind !== 'available') {
      if (hydration.kind !== 'missing' || hydration.cause !== 'not_found') unresolved ??= hydration;
      continue;
    }
    if (hydration.sessionId !== sessionId) continue;
    const session = deps.readHydratedSession(sessionId);
    if (isVoiceTranscriptHistorySession(session)) return sessionId;
  }
  if (unresolved) {
    const code = unresolved.kind === 'awaiting_push' ? unresolved.errorCode : unresolved.errorCode ?? unresolved.cause;
    throw new Error(code, { cause: unresolved });
  }
  return null;
}
