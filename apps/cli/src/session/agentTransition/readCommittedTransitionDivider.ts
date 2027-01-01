import {
  buildSessionAgentTransitionDividerLocalId,
  readSessionAgentTransitionDividerFromStoredRecordV1,
  type SessionAgentTransitionDividerV1,
} from '@happier-dev/protocol';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import {
  decryptStoredSessionPayload,
  type SessionEncryptionContext,
} from '@/session/transport/encryption/sessionEncryptionContext';

type CommittedTransitionDivider =
  | Readonly<{ status: 'present'; seq: number; divider: SessionAgentTransitionDividerV1 }>
  | Readonly<{ status: 'absent' | 'unknown' }>;

export async function readCommittedTransitionDivider(params: Readonly<{
  token: string;
  sessionId: string;
  localId: string;
  ctx: SessionEncryptionContext;
}>): Promise<CommittedTransitionDivider> {
  const localId = buildSessionAgentTransitionDividerLocalId(params.localId);
  const outcome = await findTranscriptEncryptedMessageByLocalIdV2({
    token: params.token,
    serverUrl: resolveServerHttpBaseUrl(),
    sessionId: params.sessionId,
    localId,
  }).catch(() => ({ type: 'protocol_error' as const }));
  if (outcome.type === 'not_found') return { status: 'absent' };
  if (outcome.type !== 'found' || outcome.message.localId !== localId) return { status: 'unknown' };

  const { content, seq } = outcome.message;
  let record: unknown;
  try {
    record = content.t === 'encrypted'
      ? decryptStoredSessionPayload({ mode: 'e2ee', ctx: params.ctx, value: content.c })
      : content.v;
  } catch {
    return { status: 'unknown' };
  }
  const divider = readSessionAgentTransitionDividerFromStoredRecordV1({ localId, record });
  return divider ? { status: 'present', seq, divider } : { status: 'unknown' };
}
