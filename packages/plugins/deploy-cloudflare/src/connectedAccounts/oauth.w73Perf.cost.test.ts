import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountCredentialStore,
  ConnectedAccountReadContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import * as entry from '../index.js';
import { cloudflareOAuthStatus } from './oauth.js';

const accountId = 'a'.repeat(32);
const service = { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' };
const kits: PluginTestkit[] = [];
afterEach(async () => {
  await Promise.all(kits.splice(0).map((kit) => kit.dispose()));
});

function delayedStore(delayMs: number) {
  const values = new Map<string, string>();
  let inFlightSet = 0;
  let maxInFlightSet = 0;
  let inFlightGet = 0;
  let maxInFlightGet = 0;
  const store: ConnectedAccountCredentialStore = {
    async get(key, options) {
      options?.signal?.throwIfAborted();
      inFlightGet += 1;
      maxInFlightGet = Math.max(maxInFlightGet, inFlightGet);
      await new Promise((r) => setTimeout(r, delayMs));
      inFlightGet -= 1;
      return values.get(key) ?? null;
    },
    async set(key, value, options) {
      options?.signal?.throwIfAborted();
      inFlightSet += 1;
      maxInFlightSet = Math.max(maxInFlightSet, inFlightSet);
      await new Promise((r) => setTimeout(r, delayMs));
      inFlightSet -= 1;
      values.set(key, value);
    },
    async delete(key, options) {
      options?.signal?.throwIfAborted();
      values.delete(key);
    },
  };
  return { values, store, getStats: () => ({ maxInFlightSet, maxInFlightGet }) };
}

describe('Cloudflare OAuth verification and credential staging cost contract (W73)', () => {
  it('stages OAuth credentials concurrently and indexes scope catalog in O(C + P) instead of O(P * C)', async () => {
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry });
    kits.push(kit);
    const runtime = kit.registration('connectedAccountDescriptors', 'cloudflare');
    const mode = runtime?.authentication.modes['oauth'];
    if (!mode || mode.kind !== 'oauthAuthorizationCode') throw new Error('Missing oauth mode');

    const baseCatalog = [
      { id: 'account-settings.read', name: 'Account Settings Read', scopes: ['com.cloudflare.api.account'] },
      { id: 'workers-scripts.write', name: 'Workers Scripts Write', scopes: ['com.cloudflare.api.account'] },
      { id: 'workers-ci.write', name: 'Workers CI Write', scopes: ['com.cloudflare.api.account'] },
      ...Array.from({ length: 247 }, (_, i) => ({
        id: `extra.scope.${i}`,
        name: `Extra Scope ${i}`,
        scopes: ['com.cloudflare.api.account'],
      })),
    ];
    const registeredScopes = 'account-settings.read workers-scripts.write workers-ci.write';
    const scopes = `openid offline_access ${registeredScopes}`;

    const staged = delayedStore(15);
    const controller = new AbortController();
    const request = vi.fn(async (input: HttpRequest) => {
      const body = input.url.endsWith('/oauth2/token')
        ? { token_type: 'Bearer', access_token: 'access-w73', refresh_token: 'refresh-w73', expires_in: 3600, scope: scopes }
        : input.url.endsWith('/oauth2/userinfo')
          ? { sub: 'user-w73' }
          : input.url.endsWith('/oauth/scopes')
            ? { success: true, result: baseCatalog }
            : { success: true, result: { id: accountId, name: 'Test account', role: 'read-only' } };
      return { status: 200, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    });

    const configuration = {
      target: { kind: 'service' as const, service, modeId: 'oauth' },
      revision: 'config-1',
      values: { accountId, clientId: 'registered-client', registeredScopes },
      async getSecret() { return null; },
      async getPublicOAuthClient() { return null; },
    };

    const authContext: ConnectedAccountAuthenticationContext = {
      plugin: { id: service.pluginId, version: '0.0.0' },
      contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` },
      surface: 'ui',
      invokedAtMs: Date.now(),
      service,
      attempt: { attemptId: 'att-1', kind: 'connect' },
      attemptCredentials: staged.store,
      configuration,
      services: { http: createPluginHttpFixture({ request }) } as ConnectedAccountAuthenticationContext['services'],
      signal: controller.signal,
    };

    const filterSpy = vi.spyOn(Array.prototype, 'filter');
    try {
      const result = await mode.complete(
        { code: 'code-1', state: 'att-1.nonce', pkceVerifier: 'v'.repeat(43), callbackUrl: 'http://happier-qa.localhost:19364/oauth/connected-account/callback' },
        authContext,
        { signal: controller.signal },
      );
      expect(result.status).toBe('connected');
      expect(staged.getStats().maxInFlightSet).toBeGreaterThanOrEqual(5);
    } finally {
      const recorded = [...filterSpy.mock.calls];
      filterSpy.mockRestore();
      expect(recorded.filter(([fn]) => String(fn).includes('item.name')).length).toBe(0);
    }

    const retained = delayedStore(15);
    retained.values.set('token', 'access-w73');
    retained.values.set('expiresAtMs', String(Date.now() + 3_600_000));
    retained.values.set('scopes', JSON.stringify(scopes.split(' ')));
    const readContext: ConnectedAccountReadContext = {
      ...authContext,
      account: { service, accountId: 'host-account' },
      credentials: retained.store,
    };
    const status = await cloudflareOAuthStatus(readContext, { signal: controller.signal });
    expect(status.status).toBe('connected');
    expect(retained.getStats().maxInFlightGet).toBeGreaterThanOrEqual(3);
  });
});
