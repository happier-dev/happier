import { isRecord } from '@happier-dev/protocol/actions/happierActionToolResult';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import {
  createSessionToolOutputBindingV1,
  readSessionToolOutputBindingV1,
  restoreSessionToolOutputBodyV1,
  SessionToolOutputBodyV1Schema,
} from '@happier-dev/protocol/sessions/messages/sessionToolOutputBindingV1';

import { openSessionStoredContent, SessionStoredContentError, type SessionStoredContentCryptoContext } from './sessionStoredContentCodec';

/** Rejoin an opted-in result with its available body under the Session's admitted mode. */
export function openDetachedSessionToolOutput(params: Readonly<{
  sessionId: string;
  row: Pick<SessionMessageV1, 'toolOutputAvailability' | 'toolOutputPart'> & Readonly<{ localId?: unknown }>;
  shell: unknown;
  crypto: SessionStoredContentCryptoContext;
}>): unknown {
  const { sessionId, row, shell, crypto } = params;
  if (row.toolOutputAvailability?.status !== 'available' || !row.toolOutputPart || typeof row.localId !== 'string' || !row.localId) return shell;
  const binding = readSessionToolOutputBindingV1(shell);
  if (binding.status !== 'bound'
    || createSessionToolOutputBindingV1(sessionId, row.localId, row.toolOutputPart).digest !== binding.binding.digest) return shell;

  if (!isRecord(shell) || !isRecord(shell.content) || !isRecord(shell.content.data) || !isRecord(shell.content.data.output)) return shell;
  try {
    const body = SessionToolOutputBodyV1Schema.safeParse(openSessionStoredContent({ ...crypto, content: row.toolOutputPart }));
    if (!body.success) return shell;
    const output = restoreSessionToolOutputBodyV1(shell.content.data.output, body.data);
    return output ? { ...shell, content: { ...shell.content, data: { ...shell.content.data, output } } } : shell;
  } catch (error) {
    if (error instanceof SessionStoredContentError) return shell;
    throw error;
  }
}
