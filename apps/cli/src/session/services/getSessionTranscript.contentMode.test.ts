import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';

import { encodeBase64, encrypt } from '@/api/encryption';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { getSessionTranscript } from './getSessionTranscript';
import { getSessionEvents } from './getSessionEvents';

describe('Session semantic readers content mode', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['plain', 'e2ee'] as const)('reads %s transcript content on a Home without the currentness route', async mode => {
    const token = 'predecessor-fixture-token';
    const sessionId = 'c1234567890123456789012345';
    const secret = new Uint8Array(32).fill(7);
    const credentials = { token, encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: mode });
    const raw = { role: 'user', content: { type: 'text', text: 'synthetic retained message' } };
    const wrapContent = (payload: unknown) => mode === 'plain' ? { t: 'plain', v: payload }
      : { t: 'encrypted', c: encodeBase64(encrypt(secret, 'legacy', payload)) };
    let content = wrapContent(raw);
    let predecessor = false;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return predecessor
          ? { status: 404, data: { statusCode: 404, error: 'Not Found', message: 'Route not found' } }
          : { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
      }
      if (path === '/v1/account/encryption') {
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        return { status: 200, data: { mode, updatedAt: 1 } };
      }
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (path === `/v1/sessions/${sessionId}/messages`) {
        return { status: 200, data: { messages: [{ id: 'message-1', seq: 1, createdAt: 1, content }],
          hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
      }
      throw new Error(`Unexpected HTTP request: ${path}`);
    });
    const accountModeReads = () => get.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/account/encryption');
    const params = { credentials, idOrPrefix: sessionId, includeRaw: true,
      resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) };
    const expected = { ok: true, items: [{ id: 'message-1', raw }] };

    await expect(getSessionTranscript(params)).resolves.toMatchObject(expected);
    expect(accountModeReads()).toHaveLength(0);

    predecessor = true;
    await expect(getSessionTranscript(params)).resolves.toMatchObject(expected);
    expect(accountModeReads()).toHaveLength(1);
    const event = {
      role: 'agent',
      content: {
        type: 'codex',
        provider: 'codex',
        data: { type: 'tool-call', callId: 'call-1', name: 'Bash', input: { command: 'pwd' } },
      },
    };
    content = wrapContent(event);
    await expect(getSessionEvents({ ...params, format: 'raw' })).resolves.toMatchObject({
      ok: true,
      items: [{ kind: 'tool_call', raw: event }],
    });
    expect(accountModeReads()).toHaveLength(2);
    if (mode === 'e2ee') {
      await expect(getSessionTranscript({ ...params, credentials: { token, encryption: null } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
    }
  });

  it('does not replace a signed transcript request with an ordinary Account mode read', async () => {
    const token = 'predecessor-fixture-token';
    const sessionId = 'c1234567890123456789012345';
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 404, data: { statusCode: 404, error: 'Not Found' } };
      if (path === `/v2/sessions/${sessionId}`) {
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain' }) } };
      }
      throw new Error(`Unexpected HTTP request: ${path}`);
    });
    await expect(getSessionTranscript({
      credentials: { token, encryption: null },
      idOrPrefix: sessionId,
      resolveAuthorizationHeaders: () => ({
        Authorization: `Bearer ${token}`,
        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'fixture-signed-proof',
      }),
    })).rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
    expect(get.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/account/encryption')).toBe(false);
  });

  it.each(['plain', 'e2ee'] as const)('establishes the %s no-history tail without opening or publishing transcript content', async encryptionMode => {
    const sessionId = 'c1234567890123456789012345';
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode, seq: 4 }) } };
      throw new Error(`A tail acquisition must not read transcript rows: ${path}`);
    });
    const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
    const input = { idOrPrefix: sessionId, projection: 'externalShareableV1' as const, cursor: 'tail' };
    expect(await getSessionTranscript({ ...input, credentials })).toEqual({
      ok: true, sessionId, projection: 'externalShareableV1', items: [], nextCursor: '4', scannedThroughSeq: 4, hasMore: false,
    });
    if (encryptionMode === 'e2ee') {
      expect(await getSessionTranscript({ ...input, credentials: { token: 'token', encryption: null } }))
        .toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
    }
    expect(get.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith('/messages'))).toBe(false);
  });

  it.each(['plain', 'e2ee'] as const)('rejects mismatched %s transcript and event rows before semantic extraction', async (encryptionMode) => {
    const sessionId = 'c1234567890123456789012345';
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) };
      }
      if (path === `/v2/sessions/${sessionId}`) {
        expect(options?.headers?.['X-Happier-Request-Purpose']).toBe('session-detail:session-content');
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode }) } };
      }
      if (path === `/v1/sessions/${sessionId}/messages`) {
        return { status: 200, data: { messages: [{ id: 'message-1', seq: 1, createdAt: 1, content: encryptionMode === 'plain'
          ? { t: 'encrypted', c: 'unopenable' }
          : { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'do not disclose' } } },
        }], hasMore: false } };
      }
      throw new Error(`Unexpected HTTP request: ${path}`);
    });
    const params = {
      credentials: { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } },
      idOrPrefix: sessionId,
    };
    await expect(getSessionTranscript(params)).rejects.toMatchObject({ code: 'session_content_mode_mismatch' });
    await expect(getSessionTranscript({ ...params, messageId: 'message-1' })).rejects.toMatchObject({ code: 'session_content_mode_mismatch' });
    await expect(getSessionEvents(params)).rejects.toMatchObject({ code: 'session_content_mode_mismatch' });
  });
});
