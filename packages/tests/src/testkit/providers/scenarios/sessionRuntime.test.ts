import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import { encryptLegacyBase64 } from '../../messageCrypto';
import { extractAssistantCandidateTextsFromDecryptedRecord, waitForAssistantMessageContaining } from './sessionRuntime';

describe('sessionRuntime assistant text extraction', () => {
  it('extracts Claude output text nested in agent transcript records', () => {
    const texts = extractAssistantCandidateTextsFromDecryptedRecord({
      role: 'agent',
      content: {
        type: 'output',
        data: {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: 'FAKE_CLAUDE_OK_1' },
              { type: 'thinking', thinking: 'internal reasoning omitted' },
            ],
          },
        },
      },
    });

    expect(texts).toContain('FAKE_CLAUDE_OK_1');
  });
});

it('finds the end of a reply that grows in the row it was first read from', async () => {
  const secret = new Uint8Array(32).fill(7);
  const texts = ['The reply', 'The reply is done'];
  let reads = 0;
  const home = createServer((request, response) => {
    const afterSeq = Number(new URL(request.url ?? '/', 'http://home.test').searchParams.get('afterSeq'));
    const text = texts[Math.min(reads++, texts.length - 1)];
    const row = { id: 'reply', seq: 7, localId: null, createdAt: 1, updatedAt: 1, content: { t: 'encrypted', c: encryptLegacyBase64(
      { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } } } }, secret) } };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ messages: afterSeq < 7 ? [row] : [], nextAfterSeq: null }));
  });
  await new Promise<void>(listening => home.listen(0, '127.0.0.1', listening));
  try {
    await waitForAssistantMessageContaining({ baseUrl: `http://127.0.0.1:${(home.address() as AddressInfo).port}`, token: 'token',
      sessionId: 'session', secret, requiredSubstring: 'is done', timeoutMs: 3_000 });
    expect(reads).toBe(2);
  } finally {
    await new Promise(closed => home.close(closed));
  }
});
