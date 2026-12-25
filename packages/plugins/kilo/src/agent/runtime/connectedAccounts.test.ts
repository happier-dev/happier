import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CONNECTED_ACCOUNT_REQUEST_AUTH_FAILURE_PATH, CONNECTED_ACCOUNT_REQUEST_AUTH_QUOTA_FAILURE_PATH, type RequestAuthHeadersV1 } from '@happier-dev/protocol';
import { CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_VERSION } from '@happier-dev/protocol/connect/connected-account-request-auth';
import { CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AgentAcpRuntimeOptions, AgentExecutionRunRuntimeContextV1, AgentSessionOpenRequest, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('registered Kilo subscription startup', () => {
  it('uses the same selected-account model refusal during native preflight', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const prepare = activation.registration('agents', 'kilo')?.preflightSessionControls?.prepareLaunchEnvironment;
      expect(prepare).toBeTypeOf('function');
      if (!prepare) throw new Error('Missing native account preparation');
      // The host already admitted and projected this request-auth capability.
      const connectedAccounts = {
        getBinding: async () => null,
        materialize: async () => { throw new Error('Preparation must consume the admitted capability'); },
        watch: () => { throw new Error('Preflight must not subscribe'); },
      };
      const signal = new AbortController().signal;
      await expect(prepare({ environment: { [CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]: '/private/capability.json' }, connectedAccounts, signal })).rejects.toMatchObject({ code: 'agent_startup_model_reconciliation_failed', retryable: false,
        details: { failureCause: { phase: 'client_start', failureReason: 'model_selection_required', retryable: false } } });
      const environment = { KILO_AUTH_CONTENT: 'native-auth' };
      const native = await prepare({ environment, connectedAccounts: { ...connectedAccounts, getBinding: async () => null }, signal });
      expect(native.environment).toEqual(environment);
      await native.dispose();
    } finally { await activation.dispose(); }
  });

  it.each([
    { value: null, selectionSource: 'explicit' as const },
    { value: null, selectionSource: 'inherited' as const },
    { value: 'default', selectionSource: 'explicit' as const },
    { value: 'default', selectionSource: 'inherited' as const },
  ])('requires a resolved account model before native effects ($value/$selectionSource)', async model => {
    const root = await mkdtemp(join(tmpdir(), 'kilo-account-default-'));
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const agent = activation.registration('agents', 'kilo')!;
      const runtime = await agent.factory!({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'kilo' }, signal: new AbortController().signal });
      const open = vi.fn(async () => ({}));
      await expect(runtime.sessions.open({ kind: 'create', sessionId: 'fixture', cwd: root,
        launchEnvironment: { values: { [CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(root, 'capability.json') }, unset: [] },
        configuration: { model: { ...model, updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} },
      }, { protocols: { acp: { open } } } as unknown as AgentSessionRuntimeContext)).rejects.toMatchObject({ code: 'agent_startup_model_reconciliation_failed', retryable: false,
        details: { failureCause: { phase: 'client_start', failureReason: 'model_selection_required', retryable: false } } });
      expect(open).not.toHaveBeenCalled();
    } finally { await activation.dispose(); await rm(root, { recursive: true, force: true }); }
  });

  it('preserves the native default and auth route without a selected Account', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const agent = activation.registration('agents', 'kilo')!;
      const runtime = await agent.factory!({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'kilo' }, signal: new AbortController().signal });
      const open = vi.fn(async (_request: AgentSessionOpenRequest, _options: AgentAcpRuntimeOptions) => ({}));
      const request: AgentSessionOpenRequest = { kind: 'create', sessionId: 'native-default', cwd: '/workspace',
        launchEnvironment: { values: { KILO_AUTH_CONTENT: 'native-auth', KILO_CONFIG_CONTENT: '{"model":"native/default"}' }, unset: [] },
        configuration: { model: { value: null, updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} },
      };
      await runtime.sessions.open(request, { protocols: { acp: { open } } } as unknown as AgentSessionRuntimeContext);
      expect(open.mock.calls[0]![0].configuration?.model.value).toBeNull();
      expect(open.mock.calls[0]![0].launchEnvironment).toEqual(request.launchEnvironment);
      const transport = open.mock.calls[0]![1].transport;
      expect(transport).toMatchObject({ kind: 'stdio', args: ['acp'] });
      if (transport.kind !== 'stdio') throw new Error('Expected native stdio');
      expect(transport.env).not.toHaveProperty('KILO_AUTH_CONTENT');
      expect(transport.env).not.toHaveProperty('KILO_CONFIG_CONTENT');
      expect(open.mock.calls[0]![1].hostPolicyEnvKeys).toBeUndefined();
    } finally { await activation.dispose(); }
  });

  it('keeps a tool list above permissions and config the launch inherits', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const agent = activation.registration('agents', 'kilo')!;
      const runtime = await agent.factory!({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'kilo' }, signal: new AbortController().signal });
      const open = vi.fn(async (_request: AgentSessionOpenRequest, _options: AgentAcpRuntimeOptions) => ({}));
      await runtime.sessions.open({ kind: 'create', sessionId: 'listed', cwd: '/workspace',
        launchEnvironment: { values: { KILO_PERMISSION: '{"*":"allow"}', KILO_CONFIG_CONTENT: '{"model":"native/default"}' }, unset: [] },
        configuration: { model: { value: null, updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {},
          allowedTools: ['Read'], unlistedTools: 'deny' },
      }, { protocols: { acp: { open } } } as unknown as AgentSessionRuntimeContext);
      // The launch environment wins over the transport's, so the rules have to replace the inherited ones there.
      const { KILO_PERMISSION, KILO_CONFIG_CONTENT } = open.mock.calls[0]![0].launchEnvironment!.values;
      expect(JSON.parse(KILO_PERMISSION!)).toMatchObject({ '*': 'deny', read: 'allow', bash: 'deny' });
      expect(KILO_CONFIG_CONTENT).toBe('{"model":"native/default"}');
    } finally { await activation.dispose(); }
  });

  it('refuses a foreign initial model through the subscription model policy', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kilo-account-model-'));
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const agent = activation.registration('agents', 'kilo')!;
      const runtime = await agent.factory!({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'kilo' }, signal: new AbortController().signal });
      const open = vi.fn(async () => ({}));
      await expect(runtime.sessions.open({ kind: 'create', sessionId: 'fixture', cwd: root,
        launchEnvironment: { values: { [CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(root, 'capability.json') }, unset: [] },
        configuration: { model: { value: 'anthropic/foreign-model', selectionSource: 'explicit', updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} },
      }, { protocols: { acp: { open } } } as unknown as AgentSessionRuntimeContext)).rejects.toMatchObject({ code: 'plugin_kilo_subscription_model_unsupported' });
      expect(open).not.toHaveBeenCalled();
    } finally { await activation.dispose(); await rm(root, { recursive: true, force: true }); }
  });

  it.each(['create', 'resume'] as const)('prepares %s with request auth and no exported credentials', async kind => {
    const root = await mkdtemp(join(tmpdir(), 'kilo-account-'));
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const agent = activation.registration('agents', 'kilo')!;
      const runtime = await agent.factory!({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'kilo' }, signal: new AbortController().signal });
      const open = vi.fn(async (_request: AgentSessionOpenRequest, _options: AgentAcpRuntimeOptions) => ({}));
      const request: AgentSessionOpenRequest = {
        ...(kind === 'create' ? { kind } : { kind, providerSessionId: 'ses_fixture' }),
        sessionId: 'fixture', cwd: root,
        launchEnvironment: { values: { [CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(root, 'capability.json') }, unset: [] },
        configuration: { model: { value: 'openai/gpt-5.4', ...(kind === 'create' ? { selectionSource: 'inherited' as const } : {}), updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
      };
      await runtime.sessions.open(request, { protocols: { acp: { open } } } as unknown as AgentSessionRuntimeContext);
      const env = open.mock.calls[0]![1].transport;
      if (env.kind !== 'stdio') throw new Error('Expected native stdio');
      const auth = JSON.parse(env.env!.KILO_AUTH_CONTENT!);
      expect(auth).toMatchObject({ openai: { type: 'oauth', refresh: '', expires: 0 } });
      const config = JSON.parse(env.env!.KILO_CONFIG_CONTENT!);
      expect(config.enabled_providers).toEqual(['openai']);
      const pluginSource = await readFile(new URL(config.plugin[0]), 'utf8');
      expect(pluginSource).toContain('lookupConnectedAccountRequestAuth');
      expect(agent.connectedAccountLaunch?.requestAuthUses).toMatchObject([{ purpose: 'openai-codex-model-request' }]);
      expect(PLUGIN_MANIFEST.contributes.agents[0]?.connectedAccounts).toEqual(expect.arrayContaining([
        expect.objectContaining({ purpose: 'openai-codex-model-request', credentialKinds: ['oauth'] }),
      ]));
      expect(() => open.mock.calls[0]![1].definition?.models?.resolveModelUpdate?.({ modelId: 'anthropic/claude-sonnet-4-5', modelState: null })).toThrowError(expect.objectContaining({ code: 'plugin_kilo_subscription_model_unsupported' }));
    } finally { await activation.dispose(); await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    ['session', 'workspace', 'workspace_member_usage_limit_reached'],
    ['run', 'account', undefined],
  ] as const)('uses request-time auth and replays a used-up limit on the Kilo %s (%s)', async (scope, quotaScope, reachedType) => {
    const root = await mkdtemp(join(tmpdir(), 'kilo-account-wire-'));
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    let lookups = 0;
    let denied = false;
    let switchedToBackup = false;
    const authFailures: unknown[] = [];
    const server = createServer(async (req, res) => {
      let body = ''; for await (const chunk of req) body += String(chunk);
      if (req.url === CONNECTED_ACCOUNT_REQUEST_AUTH_FAILURE_PATH || req.url === CONNECTED_ACCOUNT_REQUEST_AUTH_QUOTA_FAILURE_PATH) {
        const report = JSON.parse(body);
        authFailures.push(report);
        if (req.url === CONNECTED_ACCOUNT_REQUEST_AUTH_QUOTA_FAILURE_PATH) {
          // Model the daemon boundary. The host policy alone selects the replacement.
          const evidence = report.normalizedFailure.evidence;
          switchedToBackup = evidence.limitCategory === 'usage_limit' && evidence.quotaScope === quotaScope;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, value: { status: req.url === CONNECTED_ACCOUNT_REQUEST_AUTH_FAILURE_PATH
          ? 'current_changed' : switchedToBackup ? 'stale_context' : 'current_unchanged' } }));
        return;
      }
      expect(JSON.parse(body)).toMatchObject({ purpose: { consumer: { pluginId: 'happier.agent.kilo', localId: 'kilo' }, purpose: 'openai-codex-model-request' } });
      lookups += 1;
      res.writeHead(denied ? 503 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(denied ? { ok: false, error: { code: 'request_auth_unavailable' } } : { ok: true, value: {
        headers: { Authorization: switchedToBackup ? 'Bearer backup-access' : `Bearer access-${lookups}`, 'ChatGPT-Account-Id': switchedToBackup ? 'fixture-backup' : 'fixture-account' }, facts: { plan: 'fixture-plan' },
        credentialContext: { account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: switchedToBackup ? 'backup' : 'fixture' }, credentialRevision: 'csr_abcdefghijklmnopqrstuv' },
      } satisfies RequestAuthHeadersV1 }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('Expected port');
      const capability = join(root, 'capability.json');
      await writeFile(capability, JSON.stringify({ v: CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_VERSION, materializationId: 'fixture', subjectScopeDigest: 'a'.repeat(64), capability: 'b'.repeat(43), httpPort: address.port }));
      vi.stubEnv(CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV, capability);
      let options: AgentAcpRuntimeOptions | undefined;
      const agent = activation.registration('agents', 'kilo')!;
      const runtime = await agent.factory!({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'kilo' }, signal: new AbortController().signal });
      const request = { cwd: root,
        launchEnvironment: { values: { [CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]: capability }, unset: [] },
        configuration: { model: { value: 'openai/gpt-5.4', selectionSource: 'explicit', updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} },
      } as const;
      const open = async (_request: unknown, value: AgentAcpRuntimeOptions) => {
        options = value;
        return { async dispose() {} };
      };
      const context = { protocols: { acp: { open, openExecutionRunConversationV1: open } } } as unknown as AgentSessionRuntimeContext;
      if (scope === 'session') {
        await runtime.sessions.open({ ...request, kind: 'create', sessionId: 'fixture' }, context);
      } else {
        await (runtime.sessions?.open as AgentConversationOpener)({ ...request, kind: 'create', runId: 'fixture', input: { text: 'Start' },
          profile: { pluginId: PLUGIN_MANIFEST.id, localId: 'kilo' } }, context as unknown as AgentExecutionRunRuntimeContextV1);
      }
      if (options?.transport.kind !== 'stdio') throw new Error('Expected native stdio');
      const config = JSON.parse(options.transport.env!.KILO_CONFIG_CONTENT!);
      const mod = await import(/* @vite-ignore */ config.plugin[0]);
      const hooks = await mod.default();
      const loader = await hooks.auth.loader(async () => JSON.parse(options!.transport.kind === 'stdio' ? options!.transport.env!.KILO_AUTH_CONTENT! : '{}').openai);
      const nativeFetch = globalThis.fetch;
      let upstreamStatus = 200;
      let upstreamError: { body: unknown; headers?: Record<string, string> } | undefined;
      const upstream = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        if (new Headers(init?.headers).get('authorization') !== 'Bearer backup-access') {
          return upstreamError ? Response.json(upstreamError.body, { status: upstreamStatus, headers: upstreamError.headers }) : new Response(null, { status: upstreamStatus });
        }
        return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      });
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => String(input).startsWith('http://127.0.0.1:') ? nativeFetch(input, init) : upstream(input, init));
      for (let index = 0; index < 2; index += 1) {
        await loader.fetch('https://api.openai.com/v1/responses', { method: 'POST', body: '{}', headers: { authorization: 'stale', 'chatgpt-account-id': 'stale' } });
        const [url, init] = upstream.mock.calls[index]!;
        expect(url).toBe('https://chatgpt.com/backend-api/codex/responses');
        expect(new Headers(init!.headers).get('authorization')).toBe(`Bearer access-${index + 1}`);
        expect(new Headers(init!.headers).get('chatgpt-account-id')).toBe('fixture-account');
        expect(new Headers(init!.headers).get('plan')).toBeNull();
      }
      upstreamStatus = 401;
      expect((await loader.fetch('https://api.openai.com/v1/responses', { body: '{}' })).status).toBe(401);
      upstreamStatus = 429;
      expect((await loader.fetch('https://api.openai.com/v1/responses', { body: '{}' })).status).toBe(429);
      expect(upstream).toHaveBeenCalledTimes(5);
      expect(switchedToBackup).toBe(false);
      const credentialContext = { account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'fixture' }, credentialRevision: 'csr_abcdefghijklmnopqrstuv' };
      expect(authFailures).toMatchObject([
        { credentialContext, normalizedFailure: { class: 'authentication', evidence: { httpStatus: 401 } } },
        { credentialContext, normalizedFailure: { class: 'authentication', evidence: { httpStatus: 401 } } },
        { credentialContext, normalizedFailure: { class: 'quota', evidence: { httpStatus: 429, limitCategory: 'rate_limit', quotaScope: 'unknown' } } },
      ]);

      const quota = { error: { type: 'usage_limit_reached', plan_type: 'pro', resets_at: 1_798_033_200 } };
      // A limit of one model asks for another model, not for another account.
      upstreamError = { body: quota, headers: { 'x-codex-active-limit': 'codex_one_model' } };
      const unscoped = await loader.fetch('https://api.openai.com/v1/responses', { body: '{}' });
      expect(unscoped.status).toBe(429);
      expect(await unscoped.json()).toEqual(quota);
      expect(switchedToBackup).toBe(false);
      expect(authFailures.at(-1)).toMatchObject({ credentialContext, normalizedFailure: { class: 'quota', evidence: {
        httpStatus: 429, providerCode: 'usage_limit_reached', limitCategory: 'usage_limit', quotaScope: 'unknown', resetAtMs: 1_798_033_200_000,
      } } });

      upstreamError = { body: quota, headers: reachedType ? { 'x-codex-rate-limit-reached-type': reachedType } : {} };
      expect((await loader.fetch('https://api.openai.com/v1/responses', { body: '{}' })).status).toBe(200);
      expect(authFailures.at(-1)).toMatchObject({ credentialContext, normalizedFailure: { class: 'quota', evidence: {
        httpStatus: 429, providerCode: 'usage_limit_reached', limitCategory: 'usage_limit', quotaScope, resetAtMs: 1_798_033_200_000,
      } } });
      expect(upstream.mock.calls.slice(6).map(([, init]) => new Headers(init?.headers).get('authorization')))
        .toEqual(['Bearer access-7', 'Bearer backup-access']);
      denied = true;
      await expect(loader.fetch('https://api.openai.com/v1/responses', { body: '{}' })).rejects.toMatchObject({ code: 'request_auth_unavailable' });
      expect(upstream).toHaveBeenCalledTimes(8);
      expect(lookups).toBe(9);
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await activation.dispose(); await rm(root, { recursive: true, force: true }); }
  });
});
