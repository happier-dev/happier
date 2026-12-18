import { describe, expect, it, vi } from 'vitest';

vi.mock('./nativeCredentials.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./nativeCredentials.js')>();
  return {
    ...actual,
    resolveKiroNativeAuthDatabase: () => '/tmp/fake-kiro.sqlite3',
    readKiroNativeCredential: () => ({
      accessToken: 'kiro-token-123',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      profileArn: 'arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX',
      provider: 'BuilderId' as const,
    }),
  };
});

import { kiroConnectedAccountRuntime, KIRO_NATIVE_IMPORT_MODE } from './runtime.js';

describe('Kiro connectedAccountRuntime W75 perf cost contract', () => {
  it('writes all 4 KIRO_CREDENTIAL_FIELDS concurrently during native-import', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const mode = kiroConnectedAccountRuntime.authentication.modes[KIRO_NATIVE_IMPORT_MODE]!;
    if (mode.kind !== 'manual') throw new Error('Expected manual mode');
    const result = await mode.complete(
      { fields: { source: 'native' } },
      {
        signal: new AbortController().signal,
        attemptCredentials: {
          async set() {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            await new Promise((r) => setTimeout(r, 15));
            inFlight -= 1;
          },
        },
      } as never,
    );
    expect(result.status).toBe('connected');
    // One write per stored key: the CLI's four fields and the numeric expiry.
    expect(maxInFlight).toBe(5);
  });

  it('stores the sign-in\'s end as epoch milliseconds, so a lent copy carries a bounded expiry', async () => {
    const stored = new Map<string, string>();
    const mode = kiroConnectedAccountRuntime.authentication.modes[KIRO_NATIVE_IMPORT_MODE]!;
    if (mode.kind !== 'manual') throw new Error('Expected manual mode');
    await mode.complete({ fields: { source: 'native' } }, {
      signal: new AbortController().signal,
      attemptCredentials: { async set(key: string, value: string) { stored.set(key, value); } },
    } as never);
    expect(stored.get('expiresAtMs')).toBe(String(Date.parse(stored.get('expiresAt') ?? '')));
  });
});
