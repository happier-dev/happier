import { randomUUID } from 'node:crypto';
import {
  buildSessionStopHoldV1,
  clearSessionExplicitStopV1FromMetadata,
  readSessionExplicitStopV1FromMetadata,
  recordSessionStopHoldV1,
  type SessionExplicitStopV1,
  type SessionStopIntent,
} from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import type { StoredCredentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import type { ActionExecutorContext } from '@happier-dev/protocol';

export { resolveSessionExplicitControlIntent, resolveSessionResumeControlIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

type SessionStopHoldWriterInput = Readonly<{
  credentials: StoredCredentials;
  rawSession: RawSessionRecord;
  sessionId: string;
  resolveAuthorizationHeaders?: Parameters<typeof updateSessionMetadataWithRetry>[0]['resolveAuthorizationHeaders'];
  accountEncryptionCurrentness?: Parameters<typeof updateSessionMetadataWithRetry>[0]['accountEncryptionCurrentness'];
  currentness?: Parameters<typeof updateSessionMetadataWithRetry>[0]['currentness'];
  signal?: AbortSignal;
}>;

export async function recordSessionStopIntent(input: SessionStopHoldWriterInput & Readonly<{
  requestId?: string;
  actionContext?: ActionExecutorContext;
  stopIntent: SessionStopIntent;
}>): Promise<void> {
  const hold = buildSessionStopHoldV1({ ...input, requestId: input.requestId ?? randomUUID(), requestedAtMs: Date.now() });
  if (hold.kind === 'refused') throw new Error('Explicit Stop caller unavailable');
  // A lifecycle Stop never writes or clears a hold, including an existing
  // person's hold. Physical Stop/currentness remains with the caller's owner.
  if (hold.kind === 'no_hold') return;
  await persistSessionStopHold(input, hold.stop);
}

export async function persistSessionStopHold(input: SessionStopHoldWriterInput, hold: SessionExplicitStopV1): Promise<void> {
  await updateSessionMetadataWithRetry({
    token: input.credentials.token,
    credentials: input.credentials,
    sessionId: input.sessionId,
    rawSession: input.rawSession,
    ...(input.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: (
      request: Parameters<NonNullable<Parameters<typeof updateSessionMetadataWithRetry>[0]['resolveAuthorizationHeaders']>>[0],
    ) => {
      const headers = input.resolveAuthorizationHeaders?.(request);
      if (!headers) throw new Error('Explicit Stop metadata authorization unavailable');
      return headers;
    } } : {}),
    ...(input.accountEncryptionCurrentness ? { accountEncryptionCurrentness: input.accountEncryptionCurrentness } : {}),
    ...(input.currentness || input.signal ? { currentness: { ...input.currentness,
      ...(input.signal ? { signal: input.signal } : {}),
    } } : {}),
    updater: (metadata) => {
      const current = readSessionExplicitStopV1FromMetadata(metadata);
      if (current && !('status' in current)
        && (current.requestId === hold.requestId || current.requestedAtMs > hold.requestedAtMs)) return metadata;
      return recordSessionStopHoldV1(metadata, hold);
    },
  });
}

export async function clearSessionExplicitStopIntentAfterResume(input: Readonly<{
  credentials: StoredCredentials;
  rawSession?: RawSessionRecord;
  sessionId: string;
  metadata: Record<string, unknown>;
  resolveAuthorizationHeaders?: Parameters<typeof updateSessionMetadataWithRetry>[0]['resolveAuthorizationHeaders'];
  currentness?: Parameters<typeof updateSessionMetadataWithRetry>[0]['currentness'];
}>): Promise<void> {
  const stop = readSessionExplicitStopV1FromMetadata(input.metadata);
  if (!stop || 'status' in stop) return;
  const rawSession = input.rawSession ?? await fetchSessionByIdCompat({
    reason: 'session-control',
    token: input.credentials.token,
    sessionId: input.sessionId,
    ...(input.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: input.resolveAuthorizationHeaders } : {}),
    ...(input.currentness?.signal ? { signal: input.currentness.signal } : {}),
  });
  if (!rawSession || rawSession.id !== input.sessionId) throw new Error('Exact resumed Session metadata is unavailable');
  await updateSessionMetadataWithRetry({
    token: input.credentials.token,
    credentials: input.credentials,
    sessionId: input.sessionId,
    rawSession,
    ...(input.currentness ? { currentness: input.currentness } : {}),
    ...(input.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: (
      request: Parameters<NonNullable<Parameters<typeof updateSessionMetadataWithRetry>[0]['resolveAuthorizationHeaders']>>[0],
    ) => {
      const headers = input.resolveAuthorizationHeaders?.(request);
      if (!headers) throw new Error('Explicit Stop metadata authorization unavailable');
      return headers;
    } } : {}),
    updater: metadata => clearSessionExplicitStopV1FromMetadata(metadata, stop.requestId),
  });
}
