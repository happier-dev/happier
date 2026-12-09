import { describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountCredentialStore, ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  CODERABBIT_ACCOUNT_RUNTIME,
  CODERABBIT_NATIVE_AUTH_CONTENT_KEY,
  stageCodeRabbitNativeAuth,
} from './connectedAccount.js';
import { CODERABBIT_AUTH_FILE } from './connectedAccountDeclarations.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

describe('review-coderabbit connectedAccount perf cost contracts', () => {
  it('stages nativeAuth, content, and all 5 extracted tokens concurrently in 1 wave instead of 7 serial writes', async () => {
    const authPayload = JSON.stringify({
      accessToken: 'acc-1',
      refreshToken: 'ref-1',
      idToken: 'id-1',
      apiKey: 'key-1',
      token: 'tok-1',
    });
    const written = new Map<string, string>();
    let inFlight = 0;
    let peakInFlight = 0;
    const store: ConnectedAccountCredentialStore = {
      async get(key) { return written.get(key) ?? null; },
      async set(key, value) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await tick();
        inFlight -= 1;
        written.set(key, value);
      },
      async delete(key) { written.delete(key); },
    };

    const bytes = new TextEncoder().encode(authPayload);
    await stageCodeRabbitNativeAuth(store, bytes);

    expect(written.get('nativeAuth')).toBe(Buffer.from(bytes).toString('base64'));
    expect(written.get(CODERABBIT_NATIVE_AUTH_CONTENT_KEY)).toBe(authPayload);
    expect(written.get('accessToken')).toBe('acc-1');
    expect(written.get('refreshToken')).toBe('ref-1');
    expect(written.get('idToken')).toBe('id-1');
    expect(written.get('apiKey')).toBe('key-1');
    expect(written.get('token')).toBe('tok-1');
    // All 7 writes execute in 1 concurrent wave (BEFORE: peakInFlight === 1, 7 serial waves).
    expect(peakInFlight).toBe(7);
  });

  it('decodes stored base64 nativeAuth once per materialize call instead of twice', async () => {
    const rawAuth = '{"accessToken":"tok-abc"}\n';
    const encodedAuth = Buffer.from(rawAuth, 'utf8').toString('base64');
    const context = {
      signal: new AbortController().signal,
      credentials: {
        async get(key: string) { return key === 'nativeAuth' ? encodedAuth : null; },
        async set() {},
        async delete() {},
      },
    } as unknown as ConnectedAccountReadContext;

    const bufferFromSpy = vi.spyOn(Buffer, 'from');
    try {
      const result = await CODERABBIT_ACCOUNT_RUNTIME.materialize!(
        { kind: 'files', fileIds: [CODERABBIT_AUTH_FILE] },
        context,
      );
      expect(result.kind).toBe('files');
      if (result.kind !== 'files') throw new Error('Expected files materialization');
      expect(new TextDecoder().decode(result.files[CODERABBIT_AUTH_FILE])).toBe(rawAuth);
      expect(result.secretValues).toEqual([rawAuth, 'tok-abc']);
      const base64Decodes = bufferFromSpy.mock.calls.filter(
        call => call[0] === encodedAuth && call[1] === 'base64',
      );
      // BEFORE: 2 duplicate Buffer.from(auth, 'base64') decodes.
      expect(base64Decodes).toHaveLength(1);
    } finally {
      bufferFromSpy.mockRestore();
    }
  });
});
