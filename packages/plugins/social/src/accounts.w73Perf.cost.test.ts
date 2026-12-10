import { describe, expect, it, vi } from 'vitest';
import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountCredentialStore,
  ConnectedAccountReadContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { connectedAccounts } from './accounts.js';

function delayedStore(delayMs: number, initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial));
  let inFlightGet = 0;
  let maxInFlightGet = 0;
  let inFlightSet = 0;
  let maxInFlightSet = 0;
  const store: ConnectedAccountCredentialStore = {
    async get(key) {
      inFlightGet += 1;
      maxInFlightGet = Math.max(maxInFlightGet, inFlightGet);
      await new Promise((r) => setTimeout(r, delayMs));
      inFlightGet -= 1;
      return values.get(key) ?? null;
    },
    async set(key, value) {
      inFlightSet += 1;
      maxInFlightSet = Math.max(maxInFlightSet, inFlightSet);
      await new Promise((r) => setTimeout(r, delayMs));
      inFlightSet -= 1;
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
  };
  return { values, store, getStats: () => ({ maxInFlightGet, maxInFlightSet }) };
}

describe('Social connected account credential reads and staging concurrency cost contract (W73)', () => {
  it('reads retained OAuth credentials concurrently in status()', async () => {
    const xRuntime = connectedAccounts['x']!.runtime;
    const retained = delayedStore(15, {
      token: 'tok-1',
      providerId: 'user-1',
      handle: 'alice',
      displayName: 'Alice',
      profileUrl: 'https://x.com/alice',
      expiresAtMs: String(Date.now() + 3_600_000),
      scopes: 'tweet.read tweet.write',
    });

    const context = {
      accountId: 'acc-1',
      credentials: retained.store,
      configuration: { values: {} },
      services: { http: { request: vi.fn() } },
      signal: new AbortController().signal,
    } as unknown as ConnectedAccountReadContext;

    const status = await xRuntime.status(context);
    expect(status.status).toBe('connected');
    expect(retained.getStats().maxInFlightGet).toBeGreaterThanOrEqual(5);
  });

  it('stages manual token credentials concurrently in complete()', async () => {
    const devtoRuntime = connectedAccounts['devto']!.runtime;
    const mode = devtoRuntime.authentication.modes['token'];
    if (!mode || mode.kind !== 'manual') throw new Error('Missing manual token mode');
    const staged = delayedStore(15);
    const context = {
      accountId: 'acc-1',
      attempt: { attemptId: 'att-1', kind: 'connect' },
      attemptCredentials: staged.store,
      configuration: { values: {} },
      services: {
        http: {
          request: vi.fn(async (req: { url: string }) => ({
            status: 200,
            finalUrl: req.url,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({ id: 42, username: 'alice', name: 'Alice' })),
          })),
        },
      },
      signal: new AbortController().signal,
    } as unknown as ConnectedAccountAuthenticationContext;

    const result = await mode.complete({ fields: { token: 'devto-key-123' } }, context);
    expect(result.status).toBe('connected');
    expect(staged.getStats().maxInFlightSet).toBeGreaterThanOrEqual(4);
  });
});
