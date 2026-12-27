import type { SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';

import { decryptTranscriptRows } from '@/session/replay/decryptTranscriptRows';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import type { SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import type { DeepTranscriptPage } from '../deepIndex/syncDeepIndexForSessionsOnce';

export async function readIndexTranscriptPage(input: Readonly<{
  token: string;
  sessionId: string;
  afterSeq: number;
  limit: number;
  roles: readonly SessionMessageRole[];
  crypto: SessionStoredContentCryptoContext;
  signal?: AbortSignal;
}>): Promise<DeepTranscriptPage> {
  const { crypto, ...request } = input;
  const page = await fetchEncryptedTranscriptMessagesPage({ ...request, scope: 'main' });
  input.signal?.throwIfAborted();
  const rows = decryptTranscriptRows({ crypto, rows: page.messages });
  const exhausted = !page.hasMore && rows.length === page.messages.length;
  if (!input.roles.includes('event')) return { rows, exhausted };
  const eventSeqs = new Set(page.messages.filter(row => row.messageRole === 'event').map(row => row.seq));
  return {
    rows: rows.map(row => eventSeqs.has(row.seq) ? { ...row, messageRole: 'event' as const } : row),
    exhausted,
  };
}
