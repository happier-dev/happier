import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_VERSION,
  CONNECTED_ACCOUNT_REQUEST_AUTH_FAILURE_PATH,
  CONNECTED_ACCOUNT_REQUEST_AUTH_LOOKUP_PATH,
  CONNECTED_ACCOUNT_REQUEST_AUTH_QUOTA_FAILURE_PATH,
  type RequestAuthHeadersV1,
} from '@happier-dev/protocol/connect/connected-account-request-auth';

import {
  buildConnectedAccountRequestAuthClientSource,
  CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';

import {
  buildOpenCodeRequestAuthPluginSource,
  buildOpenCodeRequestAuthV2PluginSource,
} from './source.js';

type RequestAuthTestState = {
  lookup: ReturnType<typeof vi.fn>;
  reportAuth: ReturnType<typeof vi.fn>;
  reportQuota: ReturnType<typeof vi.fn>;
};

type RequestAuthReporter = (
  input: Readonly<Record<string, unknown>>,
) => Promise<Readonly<{ status: string }>>;

declare global {
  // Test-only boundary consumed by the generated plugin fixture.
  // eslint-disable-next-line no-var
  var __happierOpenCodeRequestAuthTest: RequestAuthTestState | undefined;
}

const CLIENT_SOURCE = `
  ${buildConnectedAccountRequestAuthClientSource({
    capabilityPathEnv: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
  })}
lookupConnectedAccountRequestAuth = async function (input) {
  return globalThis.__happierOpenCodeRequestAuthTest.lookup(input);
};
reportConnectedAccountAuthFailure = async function (input) {
  return globalThis.__happierOpenCodeRequestAuthTest.reportAuth(input);
};
reportConnectedAccountQuotaFailure = async function (input) {
  return globalThis.__happierOpenCodeRequestAuthTest.reportQuota(input);
};
`;

async function loadWithOpenCodeV1_14_41PluginSemantics(path: string): Promise<Readonly<{
  exportNames: readonly string[];
  contributions: readonly unknown[];
}>> {
  const pluginModule = await import(`${pathToFileURL(path).href}?${Math.random()}`) as Readonly<
    Record<string, unknown>
  >;
  const seen = new Set<unknown>();
  const factories: Array<(input: unknown) => unknown> = [];
  for (const exported of Object.values(pluginModule)) {
    if (seen.has(exported)) continue;
    seen.add(exported);
    const factory = typeof exported === 'function'
      ? exported as (input: unknown) => unknown
      : exported !== null
        && typeof exported === 'object'
        && 'server' in exported
        && typeof exported.server === 'function'
        ? exported.server as (input: unknown) => unknown
        : null;
    if (!factory) throw new TypeError('Plugin export is not a function');
    factories.push(factory);
  }
  return Object.freeze({
    exportNames: Object.freeze(Object.keys(pluginModule)),
    contributions: Object.freeze(
      await Promise.all(factories.map(async (factory) => await factory(Object.freeze({})))),
    ),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete globalThis.__happierOpenCodeRequestAuthTest;
});

describe('OpenCode request-auth plugin source', () => {
  it.each(['openai', 'anthropic'] as const)('applies the canonical header material through the real SDK transport for $0', async (provider) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-headers-'));
    const path = join(root, 'plugin.mjs');
    const capabilityPath = join(root, 'capability.json');
    const purpose = {
      consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
      purpose: provider === 'openai' ? 'openai-codex-model-request' : 'anthropic-model-request',
    };
    await writeFile(capabilityPath, JSON.stringify({
      v: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_VERSION,
      materializationId: 'fixture', subjectScopeDigest: 'a'.repeat(64),
      capability: 'b'.repeat(43), httpPort: 41111,
    }));
    vi.stubEnv(CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV, capabilityPath);
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider, purpose,
      requestAuthClientSource: buildConnectedAccountRequestAuthClientSource({
        capabilityPathEnv: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
      }),
    }));
    const material = {
      headers: {
        Authorization: 'Bearer canonical-token',
        ...(provider === 'openai' ? { 'ChatGPT-Account-Id': 'canonical-account' } : {}),
      },
      facts: {},
      credentialContext: {
        account: {
          service: provider === 'openai'
            ? { pluginId: 'happier.agent.codex', localId: 'openai-codex' }
            : { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
          accountId: 'fixture',
        },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      },
    } satisfies RequestAuthHeadersV1;
    const upstream = vi.fn<typeof fetch>(async () => new Response('ok'));
    // HTTP transport is the boundary; the generated SDK parser and native adapter stay real.
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith('http://127.0.0.1:41111/')) {
        expect(JSON.parse(String(init?.body))).toEqual({ purpose });
        return Response.json({ ok: true, value: material });
      }
      return upstream(input, init);
    });
    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api', key: `happier-request-auth:${provider}:1`,
    }));
    await loaded.fetch(provider === 'openai'
      ? 'https://chatgpt.com/backend-api/responses'
      : 'https://api.anthropic.com/v1/messages', {
      method: 'POST', body: '{}',
      headers: { authorization: 'stale', 'chatgpt-account-id': 'stale', 'x-api-key': 'stale' },
    });
    const headers = new Headers(upstream.mock.calls[0]?.[1]?.headers);
    expect(headers.get('authorization')).toBe('Bearer canonical-token');
    expect(headers.get('chatgpt-account-id')).toBe(provider === 'openai' ? 'canonical-account' : null);
    expect(headers.get('x-api-key')).toBeNull();
  });

  it.each([
    { status: 401, retainBody: true }, { status: 429, retainBody: true }, { status: 401, retainBody: false },
  ])('handles HTTP $status with retained request body $retainBody', async ({ status, retainBody }) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-v2-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const capabilityPath = join(root, 'capability.json');
    await writeFile(capabilityPath, JSON.stringify({
      v: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_VERSION,
      materializationId: 'fixture', subjectScopeDigest: 'a'.repeat(64),
      capability: 'b'.repeat(43), httpPort: 41111,
    }));
    const purpose = {
      consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
      purpose: 'openai-codex-model-request',
    };
    const source = buildOpenCodeRequestAuthV2PluginSource({
      provider: 'openai',
      purpose,
      requestAuthClientSource: buildConnectedAccountRequestAuthClientSource({
        capabilityPathEnv: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
        capabilityPath,
      }),
    });
    const materials = ['first', 'second'].map((accountId, index) => ({
      headers: { authorization: `Bearer fixture-${accountId}`, 'ChatGPT-Account-Id': accountId },
      facts: {},
      credentialContext: {
        account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId },
        credentialRevision: `csr_${String(index).repeat(22)}`,
      },
    } satisfies RequestAuthHeadersV1));
    const refusal = () => Response.json({ error: { type: 'usage_limit_reached' } }, { status });
    const upstream = vi.fn(async (input: Request) => ({ response: refusal(), body: Buffer.from(await input.arrayBuffer()) }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => { warn.mockRestore(); });
    const reportPath = status === 401 ? CONNECTED_ACCOUNT_REQUEST_AUTH_FAILURE_PATH : CONNECTED_ACCOUNT_REQUEST_AUTH_QUOTA_FAILURE_PATH;
    const reports: unknown[] = [];
    let lookups = 0;
    vi.stubGlobal('fetch', async (input: string | Request, init?: RequestInit) => {
      if (input instanceof Request) return (await upstream(input)).response;
      const url = new URL(input);
      expect(url.origin).toBe('http://127.0.0.1:41111');
      const body: unknown = JSON.parse(String(init?.body));
      if (url.pathname === CONNECTED_ACCOUNT_REQUEST_AUTH_LOOKUP_PATH) {
        expect(body).toEqual({ purpose });
        return Response.json({ ok: true, value: materials[lookups++] });
      }
      expect(url.pathname).toBe(reportPath);
      reports.push(body);
      return Response.json({ ok: true, value: { status: 'current_changed' } });
    });
    const hooks = new Map<string, (event: Record<string, unknown>) => Promise<void>>();
    const plugin = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    expect(plugin.default.id).toBe('happier-request-auth-openai');
    await plugin.default.setup({
      session: {
        hook: async (name: string, handler: (event: Record<string, unknown>) => Promise<void>) => {
          hooks.set(name, handler);
        },
      },
    });
    const event = {
      request: new Request('https://chatgpt.com/backend-api/responses', {
        method: 'POST',
        headers: { authorization: 'Bearer fixture-native' },
        body: JSON.stringify({ model: 'gpt-5', input: 'Une réponse ☕' }),
      }),
    };
    // A locked stream cannot be read through Request.clone().
    const reader = retainBody ? undefined : event.request.body!.getReader();
    try { await hooks.get('http.request')!(event); }
    finally { reader?.releaseLock(); }
    const destination = 'https://chatgpt.com/backend-api/codex/responses';
    expect(event.request.url).toBe(destination);
    expect(event.request.headers.get('authorization')).toBe('Bearer fixture-first');
    expect(event.request.headers.get('chatgpt-account-id')).toBe('first');

    // The native transport consumes this exact Request before invoking the response hook.
    const sentBody = Buffer.from(await event.request.arrayBuffer());
    const rejected = refusal();
    const responseEvent = { request: event.request, response: rejected };
    await hooks.get('http.response')!(responseEvent);

    expect(reports).toEqual(materials.slice(0, retainBody ? 2 : 1).map(({ credentialContext }) => ({
      credentialContext,
      normalizedFailure: { class: status === 401 ? 'authentication' : 'quota', evidence: {
        httpStatus: status, evidenceSource: { kind: 'structured' },
        ...(status === 401 ? { limitCategory: 'auth_invalid', quotaScope: 'unknown' }
          : { limitCategory: 'usage_limit', quotaScope: 'account', providerCode: 'usage_limit_reached' }),
      } },
    })));
    if (!retainBody) {
      expect(upstream).not.toHaveBeenCalled();
      expect(lookups).toBe(1);
      expect(responseEvent.response).toBe(rejected);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('body'));
      return;
    }
    expect(lookups).toBe(2);
    expect(upstream).toHaveBeenCalledOnce();
    const retried = upstream.mock.calls[0]?.[0];
    expect(retried?.url).toBe(destination);
    expect(retried?.headers.get('authorization')).toBe('Bearer fixture-second');
    const replay = await upstream.mock.results[0]?.value;
    expect(sentBody.length).toBeGreaterThan(0);
    expect(replay?.body).toEqual(sentBody);
    expect(responseEvent.response).toBe(replay?.response);
  });

  it('loads the real generated asset through pinned OpenCode 1.14.41 export semantics', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-loader-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      requestAuthClientSource: buildConnectedAccountRequestAuthClientSource({
        capabilityPathEnv: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
      }),
    }), 'utf8');

    const loaded = await loadWithOpenCodeV1_14_41PluginSemantics(path);

    expect(loaded.exportNames).toEqual(['default']);
    expect(loaded.contributions).toHaveLength(1);
    expect(loaded.contributions[0]).toMatchObject({
      auth: {
        provider: 'openai',
        methods: [],
        loader: expect.any(Function),
      },
    });
  });

  it('is actionful only for the exact provider marker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-marker-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn();
    const reportAuth = vi.fn();
    const reportQuota = vi.fn();
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    for (const key of [
      'happier-request-auth:openai:1-stale',
      'prefix-happier-request-auth:openai:1',
      'happier-request-auth:anthropic:1',
    ]) {
      await expect(contribution.auth.loader(async () => ({
        type: 'api',
        key,
      }))).resolves.toEqual({});
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
    expect(reportAuth).not.toHaveBeenCalled();
    expect(reportQuota).not.toHaveBeenCalled();
  });

  it.each([
    {
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      url: 'https://api.openai.com/v1/responses',
    },
    {
      provider: 'anthropic',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'anthropic-model-request',
      },
      url: 'http://api.anthropic.com/v1/messages',
    },
    {
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      url: 'https://credentials@chatgpt.com/backend-api/responses',
    },
  ])('rejects an unauthorized $provider request before lease lookup or upstream effect', async ({
    provider,
    purpose,
    url,
  }) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-origin-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider,
      purpose,
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn(async () => ({
      headers: { authorization: 'Bearer must-not-leak' },
      facts: {},
      credentialContext: { credentialRevision: 'current-revision' },
    }));
    const reportAuth = vi.fn();
    const reportQuota = vi.fn();
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>(async () => new Response('unexpected', { status: 200 }));
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: `happier-request-auth:${provider}:1`,
    }));

    await expect(loaded.fetch(url, {
      method: 'POST',
      body: JSON.stringify({ model: 'test', messages: [] }),
    })).rejects.toThrow('happier_opencode_request_auth_destination_mismatch');
    expect(lookup).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
    expect(reportAuth).not.toHaveBeenCalled();
    expect(reportQuota).not.toHaveBeenCalled();
  });

  it.each([
    {
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      url: 'https://chatgpt.com/backend-api/responses',
    },
    {
      provider: 'anthropic',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'anthropic-model-request',
      },
      url: 'https://api.anthropic.com/v1/messages',
    },
  ])('authorizes an exact HTTPS $provider origin', async ({ provider, purpose, url }) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-origin-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider,
      purpose,
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn(async () => ({
      headers: { authorization: 'Bearer current-token' },
      facts: {},
      credentialContext: { credentialRevision: 'current-revision' },
    }));
    const reportAuth = vi.fn();
    const reportQuota = vi.fn();
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: `happier-request-auth:${provider}:1`,
    }));
    const response = await loaded.fetch(url, {
      method: 'POST',
      body: JSON.stringify({ model: 'test', messages: [] }),
    });

    expect(response.status).toBe(200);
    expect(lookup).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledOnce();
  });

  it('rejects an off-origin redirect before it can cause a second credential-bearing request', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-redirect-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn(async () => ({
      headers: { authorization: 'Bearer current-token' },
      facts: {},
      credentialContext: { credentialRevision: 'current-revision' },
    }));
    const reportAuth = vi.fn();
    const reportQuota = vi.fn();
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>(async () => new Response(null, {
      status: 307,
      headers: { location: 'https://untrusted.example/v1/responses' },
    }));
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: 'happier-request-auth:openai:1',
    }));

    await expect(loaded.fetch('https://chatgpt.com/backend-api/responses', {
      method: 'POST',
      body: JSON.stringify({ model: 'test', input: [] }),
    })).rejects.toThrow('happier_opencode_request_auth_redirect_rejected');

    expect(lookup).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledWith(
      'https://chatgpt.com/backend-api/codex/responses',
      expect.objectContaining({ redirect: 'manual' }),
    );
    expect(upstream.mock.calls.some(([url]) => url === 'https://untrusted.example/v1/responses')).toBe(false);
    expect(reportAuth).not.toHaveBeenCalled();
    expect(reportQuota).not.toHaveBeenCalled();
  });

  it('cancels a retryable streaming 401 before one fresh replay of the reconstructible request', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn()
      .mockResolvedValueOnce({
        headers: { authorization: 'Bearer attempt-one', 'ChatGPT-Account-Id': 'account-one' },
        facts: {},
        credentialContext: { credentialRevision: 'revision-one' },
      })
      .mockResolvedValueOnce({
        headers: { authorization: 'Bearer attempt-two', 'ChatGPT-Account-Id': 'account-two' },
        facts: {},
        credentialContext: { credentialRevision: 'revision-two' },
      });
    const reportAuth = vi.fn<RequestAuthReporter>(async () => ({ status: 'current_changed' }));
    const reportQuota = vi.fn(async () => ({ status: 'current_unchanged' }));
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const retryLifecycle: string[] = [];
    const firstResponse = new Response(new ReadableStream<Uint8Array>({
      async cancel() {
        await Promise.resolve();
        retryLifecycle.push('first-response-cancelled');
      },
    }), { status: 401 });
    let upstreamAttempt = 0;
    const upstream = vi.fn<typeof fetch>(async () => {
      upstreamAttempt += 1;
      retryLifecycle.push(`upstream-attempt-${upstreamAttempt}`);
      return upstreamAttempt === 1
        ? firstResponse
        : new Response('ok', { status: 200 });
    });
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: 'happier-request-auth:openai:1',
    }));
    const response = await loaded.fetch('https://chatgpt.com/backend-api/responses', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-5', input: [] }),
    });

    expect(response.status).toBe(200);
    expect(retryLifecycle).toEqual([
      'upstream-attempt-1',
      'first-response-cancelled',
      'upstream-attempt-2',
    ]);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(reportAuth).toHaveBeenCalledOnce();
    expect(reportAuth.mock.calls[0]?.[0]).toMatchObject({
      credentialContext: { credentialRevision: 'revision-one' },
      normalizedFailure: {
        class: 'authentication',
        evidence: {
          httpStatus: 401,
          limitCategory: 'auth_invalid',
          quotaScope: 'unknown',
          evidenceSource: { kind: 'structured' },
        },
      },
    });
    const firstHeaders = new Headers(upstream.mock.calls[0]?.[1]?.headers);
    const secondHeaders = new Headers(upstream.mock.calls[1]?.[1]?.headers);
    expect(firstHeaders.get('authorization')).toBe('Bearer attempt-one');
    expect(firstHeaders.get('chatgpt-account-id')).toBe('account-one');
    expect(secondHeaders.get('authorization')).toBe('Bearer attempt-two');
    expect(secondHeaders.get('chatgpt-account-id')).toBe('account-two');
  });

  it('removes stale Anthropic credential headers that are absent from the current lease', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'anthropic',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'anthropic-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn(async () => ({
      headers: { authorization: 'Bearer current-token' },
      facts: {},
      credentialContext: { credentialRevision: 'current-revision' },
    }));
    const reportAuth = vi.fn();
    const reportQuota = vi.fn();
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: 'happier-request-auth:anthropic:1',
    }));
    await loaded.fetch('https://api.anthropic.com/v1/messages', {
      headers: {
        authorization: 'Bearer stale-token',
        'chatgpt-account-id': 'stale-account-id',
        'x-api-key': 'stale-api-key',
        'x-claude-code-session-id': 'stale-session-id',
      },
    });

    const headers = new Headers(upstream.mock.calls[0]?.[1]?.headers);
    expect(headers.get('authorization')).toBe('Bearer current-token');
    expect(headers.get('chatgpt-account-id')).toBeNull();
    expect(headers.get('x-api-key')).toBeNull();
    expect(headers.get('x-claude-code-session-id')).toBeNull();
  });

  it('reports every exact 429 context but never exceeds one leaf-owned retry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'anthropic',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'anthropic-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn()
      .mockResolvedValueOnce({
        headers: { authorization: 'Bearer attempt-one' },
        facts: {},
        credentialContext: { credentialRevision: 'revision-one' },
      })
      .mockResolvedValueOnce({
        headers: { authorization: 'Bearer attempt-two' },
        facts: {},
        credentialContext: { credentialRevision: 'revision-two' },
      });
    const reportAuth = vi.fn(async () => ({ status: 'current_unchanged' }));
    const reportQuota = vi.fn<RequestAuthReporter>(async () => ({ status: 'current_changed' }));
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>(async () => new Response('rate limited', { status: 429 }));
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: 'happier-request-auth:anthropic:1',
    }));
    const response = await loaded.fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'claude', messages: [] }),
    });

    expect(response.status).toBe(429);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(reportQuota).toHaveBeenCalledTimes(2);
    expect(reportQuota.mock.calls.map((call) => call[0])).toEqual([
      expect.objectContaining({
        credentialContext: { credentialRevision: 'revision-one' },
        normalizedFailure: {
          class: 'quota',
          evidence: {
            httpStatus: 429,
            limitCategory: 'rate_limit',
            quotaScope: 'unknown',
            evidenceSource: { kind: 'structured' },
          },
        },
      }),
      expect.objectContaining({
        credentialContext: { credentialRevision: 'revision-two' },
      }),
    ]);
  });

  it('reports but does not retry when currentness is unchanged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn(async () => ({
      headers: { authorization: 'Bearer current-token' },
      facts: {},
      credentialContext: { credentialRevision: 'current-revision' },
    }));
    const reportAuth = vi.fn(async () => ({ status: 'current_unchanged' }));
    const reportQuota = vi.fn(async () => ({ status: 'current_unchanged' }));
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>(async () => new Response('unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: 'happier-request-auth:openai:1',
    }));
    const response = await loaded.fetch('https://chatgpt.com/backend-api/responses', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-5', input: [] }),
    });

    expect(response.status).toBe(401);
    await expect(response.text()).resolves.toBe('unauthorized');
    expect(lookup).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledOnce();
    expect(reportAuth).toHaveBeenCalledOnce();
  });

  it('reports but does not retry a body whose bytes cannot be reconstructed exactly', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn(async () => ({
      headers: { authorization: 'Bearer current-token' },
      facts: {},
      credentialContext: { credentialRevision: 'current-revision' },
    }));
    const reportAuth = vi.fn(async () => ({ status: 'current_changed' }));
    const reportQuota = vi.fn(async () => ({ status: 'current_unchanged' }));
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>(async () => new Response('unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', upstream);
    const streamBody = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('request'));
        controller.close();
      },
    });

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: 'happier-request-auth:openai:1',
    }));
    const response = await loaded.fetch('https://chatgpt.com/backend-api/responses', {
      method: 'POST',
      body: streamBody,
      duplex: 'half',
    });

    expect(response.status).toBe(401);
    expect(lookup).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledOnce();
    expect(reportAuth).toHaveBeenCalledOnce();
  });

  it('does not retry when cancellation arrives during recovery reporting', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const abortController = new AbortController();
    const lookup = vi.fn(async () => ({
      headers: { authorization: 'Bearer current-token' },
      facts: {},
      credentialContext: { credentialRevision: 'current-revision' },
    }));
    const reportAuth = vi.fn(async () => {
      abortController.abort();
      return { status: 'current_changed' };
    });
    const reportQuota = vi.fn(async () => ({ status: 'current_unchanged' }));
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    const upstream = vi.fn<typeof fetch>(async () => new Response('unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: 'happier-request-auth:openai:1',
    }));
    const response = await loaded.fetch('https://chatgpt.com/backend-api/responses', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-5', input: [] }),
      signal: abortController.signal,
    });

    expect(response.status).toBe(401);
    expect(abortController.signal.aborted).toBe(true);
    expect(lookup).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledOnce();
    expect(reportAuth).toHaveBeenCalledOnce();
  });

  it('passes through partial output failures without a hidden leaf retry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-opencode-request-auth-'));
    const path = join(root, 'plugin.mjs');
    await writeFile(path, buildOpenCodeRequestAuthPluginSource({
      provider: 'openai',
      purpose: {
        consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
        purpose: 'openai-codex-model-request',
      },
      requestAuthClientSource: CLIENT_SOURCE,
    }), 'utf8');
    const lookup = vi.fn(async () => ({
      headers: { authorization: 'Bearer current-token' },
      facts: {},
      credentialContext: { credentialRevision: 'current-revision' },
    }));
    const reportAuth = vi.fn(async () => ({ status: 'current_changed' }));
    const reportQuota = vi.fn(async () => ({ status: 'current_changed' }));
    globalThis.__happierOpenCodeRequestAuthTest = { lookup, reportAuth, reportQuota };
    let emitted = false;
    const upstream = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!emitted) {
          emitted = true;
          controller.enqueue(new TextEncoder().encode('partial output'));
          return;
        }
        controller.error(new Error('upstream disconnected after output'));
      },
    }), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    }));
    vi.stubGlobal('fetch', upstream);

    const plugin = await import(`${pathToFileURL(path).href}?${Math.random()}`);
    const contribution = await plugin.default();
    const loaded = await contribution.auth.loader(async () => ({
      type: 'api',
      key: 'happier-request-auth:openai:1',
    }));
    const response = await loaded.fetch('https://chatgpt.com/backend-api/responses', {
      method: 'POST',
      body: JSON.stringify({ model: 'gpt-5', input: [] }),
    });
    const reader = response.body!.getReader();

    await expect(reader.read()).resolves.toMatchObject({
      done: false,
      value: new TextEncoder().encode('partial output'),
    });
    await expect(reader.read()).rejects.toThrow('upstream disconnected after output');
    expect(lookup).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledOnce();
    expect(reportAuth).not.toHaveBeenCalled();
    expect(reportQuota).not.toHaveBeenCalled();
  });
});
