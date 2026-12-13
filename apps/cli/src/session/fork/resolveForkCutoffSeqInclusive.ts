import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { readMessageDisplayText } from '@happier-dev/session-core/messages';
import { isFirstPromptForkTarget } from '@happier-dev/protocol/sessions/forkPoint';

import { createAuthenticationHttpStatusError, isAuthenticationStatus } from '@/api/client/httpStatusError';
import type { StoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
  resolveSessionEncryptionContextFromCredentials,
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

export type FirstForkPrompt = Readonly<{ text: string; sourceMessageId?: string }>;

function normalizePositiveInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.trunc(value);
  return n >= 0 ? n : null;
}

export async function resolveForkCutoffSeqInclusive(params: Readonly<{
  credentials: StoredCredentials;
  parentSessionId: string;
  parentRawSession: Readonly<{ encryptionMode?: unknown; dataEncryptionKey?: unknown }>;
  targetSeqInclusive: number;
}>): Promise<Readonly<{ cutoffSeqInclusive: number; targetRole: 'user' | 'agent' | null; firstPrompt?: FirstForkPrompt }>> {
  const targetSeqInclusive = Math.max(0, Math.trunc(params.targetSeqInclusive));
  if (targetSeqInclusive <= 0) return { cutoffSeqInclusive: targetSeqInclusive, targetRole: null };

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
    throw new Error(`Unexpected status from /v1/sessions/:id/messages: ${response.status}`);
  }

  const rowsValue = (() => {
    const data = response.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return (data as Record<string, unknown>).messages ?? null;
  })();
  const row = Array.isArray(rowsValue) && rowsValue.length > 0 ? (rowsValue[0] as RawTranscriptRow) : null;
  if (!row) return { cutoffSeqInclusive: targetSeqInclusive, targetRole: null };
  const seq = normalizePositiveInt(row?.seq);
  if (seq === null) return { cutoffSeqInclusive: targetSeqInclusive, targetRole: null };

  const ctx = resolveSessionEncryptionContextFromCredentials(params.credentials, params.parentRawSession);
  // Which row the fork cuts at is decided from authenticated content only: the
  // established mode travels with the key so the canonical opener refuses an
  // envelope kind this Session cannot have written. An e2ee parent this caller
  // holds no material for is unreadable, never plain.
  const mode = resolveSessionStoredContentEncryptionMode(params.parentRawSession);
  const crypto: SessionStoredContentCryptoContext | null = mode === 'e2ee'
    ? (ctx ? { mode: 'e2ee', ctx } : null)
    : { mode: 'plain', ctx: null };
  if (!crypto) return { cutoffSeqInclusive: targetSeqInclusive, targetRole: null };
  const decrypted = decryptTranscriptRows({ crypto, rows: [row] })[0] ?? null;
  if (!decrypted) return { cutoffSeqInclusive: targetSeqInclusive, targetRole: null };

  let firstUserSequence: number | null = 1;
  if (decrypted.seq === targetSeqInclusive && decrypted.role === 'user' && targetSeqInclusive > 1) {
    const first = await fetchEarliestCommittedUserMessage({
      sessionId: params.parentSessionId,
      token: params.credentials.token,
      ...(crypto.mode === 'plain' ? { encryptionMode: 'plain' } : { encryptionMode: 'e2ee', ...crypto.ctx }),
    });
    firstUserSequence = first && first.id === row.id ? first.seq : null;
  }
  if (decrypted.seq === targetSeqInclusive && isFirstPromptForkTarget(targetSeqInclusive, decrypted.role, firstUserSequence)) {
    const body = decrypted.content;
    const meta = decrypted.meta;
    const text = readMessageDisplayText({
      text: body && typeof body === 'object' && 'text' in body ? body.text : undefined,
      displayText: meta && typeof meta === 'object' && 'displayText' in meta ? meta.displayText : undefined,
    });
    return { cutoffSeqInclusive: 0, targetRole: 'user', firstPrompt: {
      text, ...(typeof row.id === 'string' ? { sourceMessageId: row.id } : {}),
    } };
  }
  if (decrypted.role === 'user') {
    return { cutoffSeqInclusive: targetSeqInclusive >= 2 ? targetSeqInclusive - 1 : targetSeqInclusive, targetRole: 'user' };
  }
  return { cutoffSeqInclusive: targetSeqInclusive, targetRole: 'agent' };
}
