import { describe, expect, it } from 'vitest';
import type { ConnectedAccountCredentialStore } from '@happier-dev/plugin-sdk/connected-accounts';
import { writeCodexConnectedAccountTokens } from './openAiCodexRuntime.js';

describe('Codex connected account token staging concurrency cost contract (W73)', () => {
  it('writes all Codex OAuth token fields concurrently via Promise.all', async () => {
    const values = new Map<string, string>();
    let inFlight = 0;
    let maxInFlight = 0;
    const store: ConnectedAccountCredentialStore = {
      async get(key) { return values.get(key) ?? null; },
      async set(key, value) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        values.set(key, value);
      },
      async delete(key) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        values.delete(key);
      },
    };

    await writeCodexConnectedAccountTokens(store, {
      accessToken: 'acc-1',
      refreshToken: 'ref-1',
      idToken: 'id-1',
      providerAccountId: 'acct-1',
      expiresAtMs: Date.now() + 3_600_000,
    });

    expect(values.size).toBe(6);
    expect(maxInFlight).toBeGreaterThanOrEqual(5);
  });
});
