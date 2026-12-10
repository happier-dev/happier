import { describe, expect, it, vi } from 'vitest';
import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountCredentialStore,
  ConnectedAccountReadContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { GSC_API_ORIGIN, gscAccount } from './gscAccount.js';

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

describe('SEO Google Search Console credential concurrency cost contract (W73)', () => {
  it('stages OAuth credentials concurrently in complete() and reads concurrently in materialize()', async () => {
    const oauthMode = gscAccount.runtime.authentication.modes['oauth'];
    if (!oauthMode || oauthMode.kind !== 'oauthAuthorizationCode') throw new Error('Missing GSC oauth mode');
    const staged = delayedStore(15, { oauthClientId: 'client-1' });
    const exchangeConfidentialOAuth = vi.fn(async () => ({
      refreshToken: 'ref-1',
      accessToken: 'acc-1',
      expiresAtMs: Date.now() + 3_600_000,
    }));
    const authCtx = {
      accountId: 'acc-1',
      attempt: { attemptId: 'att-1', kind: 'connect' },
      attemptCredentials: staged.store,
      configuration: {
        target: { kind: 'service', service: { pluginId: 'happier.seo', localId: 'gsc' }, modeId: 'oauth' },
        values: {},
        exchangeConfidentialOAuth,
      },
      services: { http: { request: vi.fn() } },
      signal: new AbortController().signal,
    } as unknown as ConnectedAccountAuthenticationContext;

    const completed = await oauthMode.complete(
      { code: 'c', pkceVerifier: 'v', callbackUrl: 'http://127.0.0.1/cb' },
      authCtx,
    );
    expect(completed.status).toBe('connected');
    expect(staged.getStats().maxInFlightSet).toBeGreaterThanOrEqual(4);

    const readStore = delayedStore(15, Object.fromEntries(staged.values));
    const readCtx = {
      accountId: 'acc-1',
      credentials: readStore.store,
      configuration: {
        target: { kind: 'service', service: { pluginId: 'happier.seo', localId: 'gsc' }, modeId: 'oauth' },
        values: {},
        exchangeConfidentialOAuth,
      },
      services: { http: { request: vi.fn() } },
      signal: new AbortController().signal,
    } as unknown as ConnectedAccountReadContext;

    const materialized = await gscAccount.runtime.materialize(
      { kind: 'httpHeaders', origin: GSC_API_ORIGIN, headerNames: ['authorization'] },
      readCtx,
    );
    expect(materialized.kind).toBe('httpHeaders');
    expect(readStore.getStats().maxInFlightGet).toBeGreaterThanOrEqual(4);
  });
});
