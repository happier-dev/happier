import { afterEach, describe, expect, it, vi } from 'vitest';
import { slackConnectedAccountRuntime } from './connectedAccountRuntime.js';

const mode = slackConnectedAccountRuntime.authentication.modes['bot-tokens'];
if (!mode || mode.kind !== 'manual') throw new Error('Expected Slack manual bot-tokens authentication');
const complete = mode.complete;
type Context = Parameters<typeof complete>[1];
const service = { pluginId: 'happier.channel.slack', localId: 'slack-bot' };
const account = { service, accountId: 'team:T1:app:A1:bot:U1' };

function context(stored: Map<string, string>, appAccepted = true): Context {
  return {
    plugin: { id: service.pluginId, version: '0.0.0' },
    contribution: { id: service.localId, qualifiedId: `${service.pluginId}/connectedAccounts/${service.localId}` },
    surface: 'plugin', invokedAtMs: 1, service,
    attempt: { kind: 'connect', attemptId: 'slack-auth-fixture' },
    configuration: { target: { kind: 'attempt', attemptId: 'slack-auth-fixture', service, modeId: 'bot-tokens' },
      revision: '1', values: {}, async getSecret() { return null; } },
    signal: new AbortController().signal,
    // Slack HTTP is the only host service consumed by these credential probes.
    services: { http: { async request(input: Readonly<{ url: string }>) {
      const data = input.url.includes('auth.test')
        ? { ok: true, team_id: 'T1', user_id: 'U1', bot_id: 'B1' }
        : input.url.includes('bots.info')
          ? { ok: true, bot: { id: 'B1', user_id: 'U1', app_id: 'A1', name: 'Happier' } }
          : appAccepted ? { ok: true, url: 'wss://wss-primary.slack.com/link?ticket=secret' } : { ok: false, error: 'invalid_auth' };
      return { status: 200, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) };
    } } } as unknown as Context['services'],
    attemptCredentials: {
      async get(key: string) { return stored.get(key) ?? null; },
      async set(key: string, value: string) { stored.set(key, value); },
      async delete(key: string) { stored.delete(key); },
    },
  };
}

function readContext(auth: Context): Parameters<typeof slackConnectedAccountRuntime.status>[0] {
  return {
    plugin: auth.plugin, contribution: auth.contribution, surface: auth.surface, invokedAtMs: auth.invokedAtMs,
    signal: auth.signal, services: auth.services, account,
    configuration: { ...auth.configuration, target: { kind: 'account', account, modeId: 'bot-tokens' } },
    credentials: auth.attemptCredentials,
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('Slack Connected Account runtime', () => {
  it('stores both credentials only after bot identity and Socket Mode credential verification', async () => {
    const stored = new Map<string, string>();
    await expect(complete({ fields: { botToken: ' xoxb-test ', appToken: ' xapp-test ' } }, context(stored))).resolves.toEqual({
      status: 'connected', credentialKind: 'token', accountId: 'team:T1:app:A1:bot:U1',
      providerIdentity: { accountId: 'T1:A1:U1' }, displayName: 'Happier', scopes: [],
    });
    expect(stored).toEqual(new Map([['botToken', 'xoxb-test'], ['appToken', 'xapp-test']]));
  });

  it('connects from a browser, which may not send Slack an Authorization header', async () => {
    vi.stubGlobal('document', {});
    const stored = new Map<string, string>();
    const ctx = context(stored);
    const request = ctx.services.http.request;
    ctx.services.http.request = async (input, options) => {
      if (new Headers(input.headers).has('authorization')) throw new TypeError('Failed to fetch');
      expect(new URLSearchParams(new TextDecoder().decode(input.body as Uint8Array)).get('token')).toBe('xoxb-test');
      return await request(input, options);
    };
    await expect(complete({ fields: { botToken: 'xoxb-test', appToken: 'xapp-test' } }, ctx))
      .resolves.toMatchObject({ status: 'connected', accountId: 'team:T1:app:A1:bot:U1' });
    expect(stored).toEqual(new Map([['botToken', 'xoxb-test'], ['appToken', 'xapp-test']]));
  });

  it.each([401, 503, 'no answer'] as const)('does not save credentials on a computer when the app-level token gets %s', async (status) => {
    const stored = new Map<string, string>();
    const ctx = context(stored);
    const request = ctx.services.http.request;
    ctx.services.http.request = async (input, options) => {
      if (!input.url.includes('apps.connections.open')) return await request(input, options);
      if (status === 'no answer') throw new TypeError('fetch failed');
      return { status, finalUrl: input.url, headers: {}, body: new Uint8Array() };
    };
    const rejected = status === 401;
    const diagnostic = { code: rejected ? 'slack_credentials_rejected' : 'slack_identity_unavailable' };
    await expect(complete({ fields: { botToken: 'xoxb-test', appToken: 'xapp-test' } }, ctx))
      .resolves.toMatchObject({ status: rejected ? 'rejected' : 'unavailable', diagnostic });
    expect(stored.size).toBe(0);
    stored.set('botToken', 'xoxb-test');
    stored.set('appToken', 'xapp-test');
    await expect(slackConnectedAccountRuntime.status(readContext(ctx)))
      .resolves.toMatchObject({ status: rejected ? 'reconnectRequired' : 'unavailable', diagnostic });
  });

  it('does not retain a valid bot token when the app credential is rejected', async () => {
    const stored = new Map<string, string>();
    await expect(complete({ fields: { botToken: 'xoxb-test', appToken: 'xapp-test' } }, context(stored, false)))
      .resolves.toMatchObject({ status: 'rejected' });
    expect(stored.size).toBe(0);
  });

  it('does not retain credentials after cancellation during the final provider probe', async () => {
    const stored = new Map<string, string>();
    const controller = new AbortController();
    const ctx = { ...context(stored), signal: controller.signal };
    const request = ctx.services.http.request;
    ctx.services.http.request = async (input, options) => {
      const result = await request(input, options);
      if (input.url.includes('apps.connections.open')) controller.abort();
      return result;
    };
    await expect(complete({ fields: { botToken: 'xoxb-test', appToken: 'xapp-test' } }, ctx))
      .resolves.toMatchObject({ status: 'unavailable' });
    expect(stored.size).toBe(0);
  });

  it('rejects the wrong token families before making an authenticated request', async () => {
    const stored = new Map<string, string>();
    const ctx = context(stored);
    ctx.services.http.request = async () => { throw new Error('Must not send invalid token families'); };
    await expect(complete({ fields: { botToken: 'xapp-wrong', appToken: 'xoxb-wrong' } }, ctx))
      .resolves.toMatchObject({ status: 'rejected' });
    expect(stored.size).toBe(0);
  });

  it('materializes only explicitly requested credential environment keys', async () => {
    const ctx = readContext(context(new Map([['botToken', 'xoxb-test'], ['appToken', 'xapp-test']])));
    await expect(slackConnectedAccountRuntime.materialize({ kind: 'environment', keys: ['SLACK_BOT_TOKEN', 'UNRELATED'] }, ctx))
      .resolves.toEqual({ kind: 'environment', env: { SLACK_BOT_TOKEN: 'xoxb-test' } });
    await expect(slackConnectedAccountRuntime.materialize({ kind: 'environment', keys: ['SLACK_APP_TOKEN'] }, ctx))
      .resolves.toEqual({ kind: 'environment', env: { SLACK_APP_TOKEN: 'xapp-test' } });
  });

  it('rechecks both credentials for health and exposes revoked credentials as reconnect-required', async () => {
    const stored = new Map([['botToken', 'xoxb-test'], ['appToken', 'xapp-test']]);
    const authContext = context(stored);
    const current = readContext(authContext);
    await expect(slackConnectedAccountRuntime.status(current)).resolves.toMatchObject({ status: 'connected', displayName: 'Happier' });
    const rejected = context(stored, false);
    await expect(slackConnectedAccountRuntime.status({ ...current, services: rejected.services }))
      .resolves.toMatchObject({ status: 'reconnectRequired' });
  });

  it('does not materialize an incomplete credential pair', async () => {
    const ctx = readContext(context(new Map([['botToken', 'xoxb-test']])));
    await expect(slackConnectedAccountRuntime.materialize({ kind: 'environment', keys: ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'] }, ctx))
      .rejects.toThrow();
  });
});
