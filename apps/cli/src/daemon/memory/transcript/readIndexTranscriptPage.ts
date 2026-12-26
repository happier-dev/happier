import { SESSION_MEMORY_TRANSCRIPT_ROLES } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';

import { decryptTranscriptRows } from '@/session/replay/decryptTranscriptRows';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import type { SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import type { DeepTranscriptPage } from '../deepIndex/syncDeepIndexForSessionsOnce';

export async function readIndexTranscriptPage(input: Readonly<{
  token: string;
  sessionId: string;
  afterSeq: number;
  limit: number;
  crypto: SessionStoredContentCryptoContext;
  signal?: AbortSignal;
}>): Promise<DeepTranscriptPage> {
  const { crypto, ...request } = input;
  const page = await fetchEncryptedTranscriptMessagesPage({ ...request, roles: SESSION_MEMORY_TRANSCRIPT_ROLES, scope: 'main' });
  input.signal?.throwIfAborted();
  const rows = decryptTranscriptRows({ crypto, rows: page.messages });
  return { rows, exhausted: !page.hasMore && rows.length === page.messages.length };
}
