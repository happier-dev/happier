import type { SessionInputRecoveryV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingQueueWriteBody } from '@/api/session/pendingQueueV2Transport';

/** Immutable authored intent, before target defaults or protected-authority substitution. */
export function buildImmutableSessionInputEqualityEnvelopeV1(params: Readonly<{
  localId: string;
  record: Readonly<Record<string, unknown>>;
  pendingAdmissionMode?: PendingQueueWriteBody['deliveryMode'];
  recovery?: SessionInputRecoveryV1;
}>): Record<string, unknown> {
  return {
    v: 1,
    kind: 'sessionInputRequest',
    localId: params.localId,
    content: { t: 'plain', v: params.record },
    ...(params.pendingAdmissionMode ? { pendingAdmissionMode: params.pendingAdmissionMode } : {}),
    ...(params.recovery ? { recovery: params.recovery } : {}),
  };
}
