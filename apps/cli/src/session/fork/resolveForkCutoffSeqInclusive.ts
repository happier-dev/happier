import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { readMessageDisplayText } from '@happier-dev/session-core/messages';
import { resolveSelectedForkMessageBoundary } from '@happier-dev/protocol/sessions/forkPoint';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus, readServerRefusalCode } from '@/api/client/httpStatusError';
import type { StoredCredentials } from '@/persistence';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
  openSessionReadEncryptionContext,
  resolveSessionStoredContentEncryptionMode,
  type SessionStoredContentCryptoContext,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { decryptTranscriptRows } from '@/session/replay/decryptTranscriptRows';
import { throwIfSessionTranscriptStoredContentUnavailableResponse } from '@/api/session/sessionTranscriptStoredContentUnavailable';
import { fetchEarliestCommittedUserMessage } from '@/api/session/transcriptQueries';

type RawTranscriptRow = Readonly<{
  id?: unknown;
  seq?: unknown;
  localId?: unknown;
  createdAt?: unknown;
  content?: unknown;
}>;

export type SelectedForkDraft = Readonly<{ text: string; sourceMessageId?: string }>;

export async function resolveForkCutoffSeqInclusive(params: Readonly<{
  credentials: StoredCredentials;
  parentSessionId: string;
  parentRawSession: Readonly<{ encryptionMode?: unknown; dataEncryptionKey?: unknown }>;
  targetSeqInclusive: number;
  /** The fork's history lease, for a parent written before a recovery-key replacement. */
  history?: ResourceDataKeyHistory;
}>): Promise<Readonly<{ cutoffSeqInclusive: number; firstPrompt?: SelectedForkDraft; draftPrompt?: SelectedForkDraft }>> {
  const { targetSeqInclusive } = params;

  const serverUrl = resolveServerHttpBaseUrl();
  const response = await axios.get(`${serverUrl}/v1/sessions/${params.parentSessionId}/messages`, {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${params.credentials.token}`,
      'Content-Type': 'application/json',
    },
    params: { limit: 1, beforeSeq: targetSeqInclusive + 1 },
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
  });

  if (isAuthenticationStatus(response.status)) {
    throw createAuthenticationHttpStatusError(response.status, 'Authentication failed while resolving fork cutoff', response.data);
  }
  throwIfSessionTranscriptStoredContentUnavailableResponse(response.status, response.data);
  if (response.status !== 200) {
    throw createHttpStatusError(response.status, 'Unable to read the selected Fork message', readServerRefusalCode(response.data) ?? undefined);
  }

  const rowsValue = (() => {
    const data = response.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return (data as Record<string, unknown>).messages ?? null;
  })();
  const row = Array.isArray(rowsValue) && rowsValue.length > 0 ? (rowsValue[0] as RawTranscriptRow) : null;
  if (!row || row.seq !== targetSeqInclusive) {
    throw new RpcError('The selected Fork message was not returned', 'target_unavailable');
  }

  // Which row the fork cuts at is decided from authenticated content only: the
  // established mode travels with the key so the canonical opener refuses an
  // envelope kind this Session cannot have written. An e2ee parent this caller
  // holds no material for is unreadable, never plain.
  const mode = resolveSessionStoredContentEncryptionMode(params.parentRawSession, false, null);
  const ctx = mode === 'e2ee'
    ? await openSessionReadEncryptionContext(params.credentials, params.parentRawSession, params.history)
    : null;
  const crypto: SessionStoredContentCryptoContext | null = mode === 'e2ee'
    ? (ctx ? { mode: 'e2ee', ctx } : null)
    : { mode: 'plain', ctx: null };
  const decrypted = crypto ? decryptTranscriptRows({ crypto, rows: [row] })[0] : undefined;
  if (!crypto || !decrypted) {
    throw new RpcError('The selected Fork message could not be opened', 'target_unavailable');
  }

  let firstUserSequence = 1;
  if (decrypted.role === 'user' && targetSeqInclusive > 1) {
    const first = await fetchEarliestCommittedUserMessage({
      sessionId: params.parentSessionId,
      token: params.credentials.token,
      ...(crypto.mode === 'plain' ? { encryptionMode: 'plain' } : { encryptionMode: 'e2ee', ...crypto.ctx }),
    });
    if (!first || first.seq > targetSeqInclusive || (first.seq === targetSeqInclusive && first.id !== row.id)) {
      throw new RpcError('The first prompt could not be identified for the selected Fork message', 'target_unavailable');
    }
    firstUserSequence = first.seq;
  }
  const boundary = resolveSelectedForkMessageBoundary({ sequence: targetSeqInclusive, role: decrypted.role, firstUserSequence });
  const { cutoffSeqInclusive } = boundary;
  if (decrypted.role !== 'user') return { cutoffSeqInclusive };

  const body = decrypted.content;
  const meta = decrypted.meta;
  const text = readMessageDisplayText({
    text: body && typeof body === 'object' && 'text' in body ? body.text : undefined,
    displayText: meta && typeof meta === 'object' && 'displayText' in meta ? meta.displayText : undefined,
  });
  const selectedDraft = { text, ...(typeof row.id === 'string' ? { sourceMessageId: row.id } : {}) };
  if (boundary.firstPrompt) return { cutoffSeqInclusive, firstPrompt: selectedDraft };
  return text.trim() ? { cutoffSeqInclusive, draftPrompt: selectedDraft } : { cutoffSeqInclusive };
}
