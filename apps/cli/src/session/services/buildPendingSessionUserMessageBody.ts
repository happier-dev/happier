import type { PendingRequestedActionV1 } from '@happier-dev/protocol';

import type { PendingQueueWriteBody } from '@/api/session/pendingQueueV2Transport';
import {
  encryptSessionPayload,
  type SessionEncryptionContext,
  type SessionStoredContentEncryptionMode,
} from '@/session/transport/encryption/sessionEncryptionContext';

/** Prepares a user Pending write in the session's storage mode, optionally stable across admissions. */
export function buildPendingSessionUserMessageBody(params: Readonly<{
  mode: SessionStoredContentEncryptionMode;
  ctx: SessionEncryptionContext;
  localId: string;
  record: unknown;
  requestedAction: PendingRequestedActionV1;
  idempotent: boolean;
  deliveryMode?: PendingQueueWriteBody['deliveryMode'];
}>): PendingQueueWriteBody {
  const base = {
    localId: params.localId,
    messageRole: 'user' as const,
    requestedAction: params.requestedAction,
    ...(params.deliveryMode ? { deliveryMode: params.deliveryMode } : {}),
  };
  if (params.mode === 'plain') return { ...base, content: { t: 'plain', v: params.record } };
  return {
    ...base,
    ciphertext: encryptSessionPayload({
      ctx: params.ctx,
      payload: params.record,
      ...(params.idempotent ? { idempotencyKey: params.localId } : {}),
    }),
  };
}
