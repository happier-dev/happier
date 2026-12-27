import { randomUUID } from 'node:crypto';
import type { SessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { isSpawnSessionWebhookTimeout } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';

import {
  SPAWN_SESSION_ERROR_CODES,
  type SpawnSessionResult,
} from '@/session/shared/spawnSessionContract';
import { hashStableJsonIdentity } from '@/utils/stableJsonIdentity';

export function normalizeSpawnNonce(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function createStableSpawnNonce(namespace: string, identity: unknown): string {
  const normalizedNamespace = namespace.trim();
  if (!normalizedNamespace) {
    throw new Error('Spawn nonce namespace is required');
  }
  return `${normalizedNamespace}:${hashStableJsonIdentity(identity)}`;
}

/** Transport settlement identity for the canonical immutable Session birth. */
export function createSessionCreationSpawnNonce(sessionCreationTag: SessionCreationTagV1): string {
  return createStableSpawnNonce('session.spawn_new.creation', { sessionCreationTag });
}

export function createSessionHandoffTargetSpawnNonce(handoffId: string): string {
  return createStableSpawnNonce('session.handoff.target', { handoffId });
}

export function createRandomSpawnNonce(namespace: string): string {
  const normalizedNamespace = namespace.trim();
  if (!normalizedNamespace) {
    throw new Error('Spawn nonce namespace is required');
  }
  return `${normalizedNamespace}:${randomUUID()}`;
}

export function isAmbiguousSpawnSessionFailure(
  result: SpawnSessionResult,
): result is Extract<SpawnSessionResult, { type: 'error' }> & {
  errorCode: typeof SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT;
} {
  return result.type === 'error' && isSpawnSessionWebhookTimeout(result.errorCode);
}
