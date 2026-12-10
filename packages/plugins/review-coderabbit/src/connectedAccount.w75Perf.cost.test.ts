import { describe, expect, it } from 'vitest';
import { CODERABBIT_ACCOUNT_RUNTIME } from './connectedAccount.js';

describe('Review-CodeRabbit connectedAccount W75 perf cost contract', () => {
  it('reads nativeAuth and credentialKind concurrently in status()', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const creds = {
      async get(key: string) {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return key === 'nativeAuth' ? Buffer.from('{}').toString('base64') : 'token';
      },
    };
    const status = await CODERABBIT_ACCOUNT_RUNTIME.status({ credentials: creds } as never);
    expect(status).toEqual({ status: 'connected', displayName: 'CodeRabbit', credentialKind: 'token' });
    expect(maxInFlight).toBe(2);
  });
});
