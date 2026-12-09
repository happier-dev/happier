import { describe, expect, it } from 'vitest';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CODEX_PLUGIN } from '../manifest.js';

const service = { pluginId: CODEX_PLUGIN.manifest.id, localId: 'openai-codex-access-token' };
const account = { service, accountId: 'fixture-codex-workspace' };
const fixtureToken = 'at-happier-lane-fixture-invalid';
const whoami = 'https://auth.openai.com/api/accounts/v1/user-auth-credential/whoami';

describe('Codex workspace access token', () => {
  it.each([
    { status: 403, result: 'rejected' },
    { status: 200, result: 'connected' },
    { status: 503, result: 'unavailable' },
  ] as const)('settles vendor response $status before staging the native credential', async ({ status, result }) => {
    const plugin = await createPluginTestkit({ manifest: CODEX_PLUGIN.manifest, module: { activate: CODEX_PLUGIN.activate } });
    try {
      const runtime = plugin.registration('connectedAccountDescriptors', service.localId);
      const mode = runtime?.authentication.modes.token;
      if (!runtime || mode?.kind !== 'manual') throw new Error('Workspace access token registration is unavailable');
      const credentials = new Map<string, string>();
      const store = {
        async get(key: string) { return credentials.get(key) ?? null; },
        async set(key: string, value: string) { credentials.set(key, value); },
        async delete(key: string) { credentials.delete(key); },
      };
      const signal = new AbortController().signal;
      const target = { kind: 'account' as const, account, modeId: 'token' };
      const services = new Proxy({} as ConnectedAccountReadContext['services'], {
        get(_target, key) {
          if (key !== 'http') throw new Error('Unexpected service');
          return createPluginHttpFixture({ async request(request) {
            expect({ url: request.url, method: request.method, redirect: request.redirect }).toEqual({ url: whoami, method: 'GET', redirect: 'error' });
            expect(new Headers(request.headers).get('authorization')).toBe(`Bearer ${fixtureToken}`);
            return { status, finalUrl: whoami, headers: {}, body: new TextEncoder().encode(JSON.stringify(status === 200
              ? { chatgpt_user_id: 'fixture-user', chatgpt_account_id: 'fixture-workspace', chatgpt_plan_type: 'enterprise', chatgpt_account_is_fedramp: false }
              : { error: { message: fixtureToken } })) };
          } });
        },
      });
      const context = {
        plugin: { id: service.pluginId, version: CODEX_PLUGIN.manifest.version },
        contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` },
        surface: 'background' as const, invokedAtMs: 1, signal, services,
        configuration: { target, revision: 'fixture', values: {}, async getSecret() { return null; } },
      };
      const completed = await mode.complete({ fields: { token: fixtureToken } }, {
        ...context, attemptCredentials: store,
        attempt: { kind: 'reconnect', attemptId: 'fixture-attempt', account },
      } as ConnectedAccountAuthenticationContext);
      expect(completed.status).toBe(result);
      expect(JSON.stringify(completed)).not.toContain(fixtureToken);
      if (result !== 'connected') {
        expect(completed).toMatchObject({
          diagnostic: { code: result === 'rejected' ? 'codex_access_token_invalid_token' : 'codex_access_token_unavailable' },
        });
        expect(credentials.size).toBe(0);
      } else {
        const materialized = await runtime.materialize({ kind: 'files', fileIds: ['auth.json'] }, {
          ...context, account, credentials: store,
        });
        expect(materialized.kind).toBe('files');
        if (materialized.kind !== 'files') throw new Error('Expected the native auth file');
        expect(JSON.parse(new TextDecoder().decode(materialized.files['auth.json']))).toEqual({ personal_access_token: fixtureToken });
        await expect(runtime.materialize({ kind: 'environment', keys: ['CODEX_ACCESS_TOKEN'] }, {
          ...context, account, credentials: store,
        })).rejects.toMatchObject({ code: 'credential_unavailable' });
      }
    } finally { await plugin.dispose(); }
  });
});
