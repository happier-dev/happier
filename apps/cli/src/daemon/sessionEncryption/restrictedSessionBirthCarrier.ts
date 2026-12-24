import { createHash } from 'node:crypto';

import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { ExternalActionRequesterInvocationV1, RestrictedSessionBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

/** What this Machine opened for one Session start. Later steps read it here instead of opening the packet again. */
type OpenedRestrictedSessionStart = Readonly<{
  birth: RestrictedSessionBirthV1;
  startValues?: RestrictedSessionStartValuesV1 | undefined;
  invocation?: ExternalActionRequesterInvocationV1 | undefined;
  /** This computer started the Session itself, as a step of an encrypted guest's Run it holds the key of. */
  workflowStep?: Readonly<{ runId: string; workDepth: number; recipientFingerprint: string; publishKey(sessionId: string): Promise<void> }> | undefined;
}>;

const admittedStarts = new WeakMap<ExternalActionExecutionAuthorizationV1, OpenedRestrictedSessionStart & { birthRequest?: Readonly<Record<string, unknown>> }>();

/** The Session-only capsule belongs to this admitted in-process Action. */
export function retainRestrictedSessionBirthCarrier(
  authorization: ExternalActionExecutionAuthorizationV1,
  opened: OpenedRestrictedSessionStart,
): void {
  admittedStarts.set(authorization, { ...opened });
}

export function readRestrictedSessionBirthCarrier(authorization: ExternalActionExecutionAuthorizationV1) {
  return admittedStarts.get(authorization);
}

/** Names a Session's key without revealing it. */
export function digestScopedSessionKey(sessionId: string, key: Uint8Array): string {
  return createHash('sha256').update(JSON.stringify(['happier.scoped-session-key.v1', sessionId])).update(key).digest('hex');
}

/** The key the person's device sealed into this start. Only a Session under that key is theirs. */
export function readRestrictedSessionKeyDigest(authorization: ExternalActionExecutionAuthorizationV1): string | undefined {
  const birth = admittedStarts.get(authorization)?.birth;
  if (!birth?.sessionId) return undefined;
  const key = decodeBase64(birth.sessionDataKey);
  try {
    return digestScopedSessionKey(birth.sessionId, key);
  } finally { key.fill(0); }
}

/** The admitted frame retains ciphertext and wrap bytes until the Action is released. */
export function retainRestrictedSessionBirthRequest(
  authorization: ExternalActionExecutionAuthorizationV1,
  prepare: () => Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | undefined {
  const start = admittedStarts.get(authorization);
  if (!start) return undefined;
  return start.birthRequest ??= prepare();
}
