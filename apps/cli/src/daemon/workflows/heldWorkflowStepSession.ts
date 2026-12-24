import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveWorkflowStepSessionSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { listSessionMarkers } from '@/daemon/sessionRegistry';
import type { StoredCredentials } from '@/persistence';

/** The one Session a step of an encrypted guest's Run can have. Its id comes from the Run key, so the Home can't name another. */
export function deriveHeldWorkflowStepSessionId(runDataKey: Uint8Array, creationKey: string): string {
  const id = Buffer.from(deriveWorkflowStepSessionSeedV1(runDataKey, creationKey, 'session-id', 16)).toString('hex');
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

/**
 * Where a running step Session of an encrypted guest's Run works. Once the guest's App has taken over the Session's
 * private facts only the guest can open them, so this computer reads what it recorded itself when it started the Session.
 */
export async function readHeldWorkflowStepSessionMetadata(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  /** The step that must have started the Session. Without it, only a caller that opened the Session with a key derived from the Run key may ask. */
  creationKey?: string;
}>): Promise<Record<string, unknown> | null> {
  const { credentials: { heldWorkflowRun, token }, sessionId, creationKey } = input;
  if (!heldWorkflowRun) return null;
  if (creationKey !== undefined) {
    const runDataKey = decodeBase64(heldWorkflowRun.birth.runDataKey);
    const expected = deriveHeldWorkflowStepSessionId(runDataKey, creationKey);
    runDataKey.fill(0);
    if (expected !== sessionId) return null;
  }
  const accountId = readAccountIdFromToken(token);
  const marker = (await listSessionMarkers()).find(({ happySessionId, scopedSessionRequester }) => happySessionId === sessionId
    && scopedSessionRequester !== undefined && scopedSessionRequester.attribution.accountId === accountId);
  const metadata: unknown = marker?.metadata;
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : null;
}
