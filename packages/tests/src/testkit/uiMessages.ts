import { randomUUID } from 'node:crypto';

import { encryptLegacyBase64 } from './messageCrypto';
import { encryptDataKeyBase64 } from './rpcCrypto';
import { fetchJson } from './http';

export async function postEncryptedUiTextMessage(params: {
  baseUrl: string;
  token: string;
  sessionId: string;
  secret: Uint8Array;
  encryptionVariant?: 'legacy' | 'dataKey';
  text: string;
  metaExtras?: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<void> {
  const localId = randomUUID();
  const endpoint = `${params.baseUrl}/v2/sessions/${params.sessionId}/messages`;
  const msg = {
    role: 'user',
    content: { type: 'text', text: params.text },
    localId,
    meta: { source: 'ui', sentFrom: 'e2e', ...(params.metaExtras ?? {}) },
  };
  const ciphertext = params.encryptionVariant === 'dataKey'
    ? encryptDataKeyBase64(msg, params.secret)
    : encryptLegacyBase64(msg, params.secret);
  try {
    const res = await fetchJson<unknown>(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ciphertext, localId }),
      timeoutMs: params.timeoutMs ?? 20_000,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Failed to post UI message to ${endpoint} (status=${res.status})`);
    }
  } catch (error) {
    const name = error && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name ?? '') : '';
    if (name === 'AbortError') {
      throw new Error(`Failed to post UI message to ${endpoint}: timeout`);
    }
    throw error;
  }
}
