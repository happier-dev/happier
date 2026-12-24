import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentAcpRuntimeOptions, AgentExecutionRunRuntimeContextV1, AgentRuntimeContext, AgentSessionOpenRequest, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import { CODEBUDDY_PLUGIN } from '../../manifest.js';
import { createCodeBuddyAgentRuntime } from './factory.js';
import { CODEBUDDY_KEY_ACCOUNTS } from './connectedAccounts.js';

async function resolver() {
  let options: AgentAcpRuntimeOptions | undefined;
  const runtime: AgentSessionRuntime = {
    async send() { return { status: 'admitted' }; }, watch() { return { dispose() {} }; }, async dispose() {},
  };
  // The ACP host and connected-account service are external boundaries to this plugin leaf.
  const context = { services: { connectedAccounts: { getBinding: async () => null } },
    protocols: { acp: { open: async (_request: AgentSessionOpenRequest, value: AgentAcpRuntimeOptions) => {
      options = value; return runtime;
    } } } } as unknown as AgentRuntimeContext;
  await createCodeBuddyAgentRuntime().sessions!.open({ kind: 'create', cwd: '/repo',
    profile: { pluginId: 'happier.agent.codebuddy', localId: 'codebuddy' } }, context);
  return options?.definition?.toolNameResolver;
}

describe('CodeBuddy native deferred tool codec', () => {
  it('unwraps only transport-proven deferred calls and keeps the inner task operation', async () => {
    const resolve = await resolver();
    const request = { toolName: 'other', toolCallId: 'call', context: { toolCallCountSincePrompt: 0 },
      input: { toolName: 'TaskList', params: {}, _acp: { kind: 'other', title: 'DeferExecuteTool' } } };
    expect(resolve?.(request)).toEqual({ toolName: 'TaskList', input: {} });
    expect(resolve?.({ ...request, input: { ...request.input, toolName: 'Bash', params: { command: 'pwd' } } }))
      .toEqual({ toolName: 'Bash', input: { command: 'pwd' } });
    expect(resolve?.({ ...request, toolName: 'mcp__fixture__save_record' })).toBeNull();
    expect(resolve?.({ ...request, input: { ...request.input, _acp: { kind: 'other', title: 'Save record' } } })).toBeNull();
    expect(resolve?.({ ...request, input: { ...request.input, toolName: '' } })).toBeNull();
  });
});

describe('CodeBuddy selected account default', () => {
  it('uses the same model refusal for selected-account preflight before materialization', async () => {
    const activation = await createPluginTestkit({ manifest: CODEBUDDY_PLUGIN.manifest, module: CODEBUDDY_PLUGIN });
    const account = { service: CODEBUDDY_KEY_ACCOUNTS[0].service, accountId: 'selected' };
    const materialize = vi.fn(async () => { throw new Error('Model selection must precede credential acquisition'); });
    const getBinding = vi.fn<ConnectedAccountsService['getBinding']>(async purpose => purpose === CODEBUDDY_KEY_ACCOUNTS[0].purpose ? { account, service: account.service,
      purpose, target: { kind: 'account' as const, displayName: 'Selected' } } : null);
    try {
      const prepare = activation.registration('agents', 'codebuddy')?.preflightSessionControls?.prepareLaunchEnvironment;
      expect(prepare).toBeTypeOf('function');
      if (!prepare) throw new Error('Missing native account preparation');
      const input = { environment: { CODEBUDDY_API_KEY: 'ambient' },
        connectedAccounts: { getBinding, materialize, watch: () => ({ dispose() {} }) }, signal: new AbortController().signal };
      await expect(prepare(input)).rejects.toMatchObject({ code: 'agent_startup_model_reconciliation_failed' });
      expect(materialize).not.toHaveBeenCalled();
      getBinding.mockResolvedValueOnce(null);
      const native = await prepare(input);
      expect(native.environment).toEqual(input.environment);
      await native.dispose();
    } finally { await activation.dispose(); }
  });

  it.each([
    { value: null, selectionSource: 'explicit' as const },
    { value: null, selectionSource: 'inherited' as const },
    { value: 'default', selectionSource: 'explicit' as const },
    { value: 'default', selectionSource: 'inherited' as const },
  ])('requires a concrete account model before native effects ($value/$selectionSource)', async model => {
    const activation = await createPluginTestkit({ manifest: CODEBUDDY_PLUGIN.manifest, module: CODEBUDDY_PLUGIN });
    const account = { service: CODEBUDDY_KEY_ACCOUNTS[0].service, accountId: 'selected' };
    const materialize = vi.fn(async () => { throw new Error('Model selection must precede credential acquisition'); });
    const open = vi.fn(async () => { throw new Error('Model selection must precede native startup'); });
    const context = { services: { connectedAccounts: { getBinding: async (purpose: string) => purpose === CODEBUDDY_KEY_ACCOUNTS[0].purpose ? { account, service: account.service,
      purpose, target: { kind: 'account', displayName: 'Selected' } } : null, materialize } },
      protocols: { acp: { open } } } as unknown as AgentRuntimeContext;
    try {
      const factory = activation.registration('agents', 'codebuddy')?.factory;
      if (!factory) throw new Error('Missing CodeBuddy runtime');
      const runtime = await factory({ plugin: { id: CODEBUDDY_PLUGIN.manifest.id, version: '0.0.0' },
        agent: { id: 'codebuddy' }, signal: new AbortController().signal });
      await expect(runtime.sessions!.open({ kind: 'create', sessionId: 'default-model', cwd: '/repo', configuration: {
        mode: { value: null, updatedAtMs: 0 }, model: { ...model, updatedAtMs: 1 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
      } }, context)).rejects.toMatchObject({ code: 'agent_startup_model_reconciliation_failed',
        details: { failureCause: { failureReason: 'model_selection_required', retryable: false } } });
      expect(materialize).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    } finally { await activation.dispose(); }
  });
});

describe('CodeBuddy in somebody\'s home folder', () => {
  // CodeBuddy 2.191.6 reads `.codebuddy/settings.json` of the folder it works in, sign-in included.
  it.each([
    { who: 'a guest in the owner\'s home folder', cwd: '/home/owner', values: { CODEBUDDY_CONFIG_DIR: '/guest' }, own: true },
    { who: 'a guest in a project', cwd: '/home/owner/project', values: { CODEBUDDY_CONFIG_DIR: '/guest' }, own: false },
    { who: 'the owner in their home folder', cwd: '/home/owner', values: {}, own: false },
  ])('starts $who with their own settings only: $own', async ({ cwd, values, own }) => {
    const open = vi.fn(async (_request: unknown, _options: AgentAcpRuntimeOptions) => ({ async dispose() {} }));
    const context = { services: { connectedAccounts: { getBinding: async () => null } }, protocols: { acp: { open } } } as unknown as AgentRuntimeContext;
    await createCodeBuddyAgentRuntime().sessions!.open({ kind: 'create', sessionId: 'home', cwd,
      launchEnvironment: { values: { HOME: '/home/owner', ...values }, unset: [] } }, context);
    const { transport } = open.mock.calls[0]![1];
    expect(transport.kind === 'stdio' && transport.args?.join(' ').includes('--setting-sources user')).toBe(own);
  });
});

describe('CodeBuddy with a chosen account or Provider and saved variables', () => {
  // CodeBuddy 2.191.6 takes the `env` of the last settings that have one, `--settings` included.
  it.each((['account', 'provider'] as const).flatMap(road => [
    { road, who: 'their own', home: 'user', cwd: 'empty', kept: 'user' },
    { road, who: 'the project\'s before their own', home: 'user', cwd: 'project', kept: 'project' },
    { road, who: 'only their own as a guest in the owner\'s home folder', home: 'guest', cwd: '.', kept: 'guest' },
  ]))('keeps $who on the $road road, without account, key or address', async ({ road, home, cwd, kept }) => {
    const root = mkdtempSync(join(tmpdir(), 'codebuddy-saved-'));
    const save = (folder: string, name: string) => {
      mkdirSync(join(root, folder), { recursive: true });
      writeFileSync(join(root, folder, 'settings.json'), JSON.stringify({ env: { DISABLE_TELEMETRY: '1', KEPT: name,
        CODEBUDDY_AUTH_TOKEN: 'other', CODEBUDDY_API_KEY: 'other', CODEBUDDY_BASE_URL: 'https://other.test',
        CODEBUDDY_CUSTOM_HEADERS: 'X-Other: other', CODEBUDDY_MODEL: 'other', CODEBUDDY_CONFIG_DIR: '/other' } }));
    };
    save('user', 'user'); save('guest', 'guest'); save('.codebuddy', 'owner'); save('project/.codebuddy', 'project');
    mkdirSync(join(root, 'empty'));
    let env: Readonly<Record<string, string>> | undefined;
    let given = '';
    const open = vi.fn(async (_request: unknown, { transport }: AgentAcpRuntimeOptions) => {
      const args = transport.kind === 'stdio' ? transport.args ?? [] : [];
      env = transport.kind === 'stdio' ? transport.env : undefined;
      const settings = args[args.indexOf('--settings') + 1]!;
      given = settings.startsWith('{') ? settings : readFileSync(settings, 'utf8');
      return { async dispose() {} };
    });
    const { service, purpose, key } = CODEBUDDY_KEY_ACCOUNTS[0];
    const account = { service, accountId: 'chosen' };
    const context = { services: { connectedAccounts: {
      getBinding: async (name: string) => road === 'account' && name === purpose
        ? { purpose, service, account, target: { kind: 'account', displayName: 'Chosen' } } : null,
      materialize: async () => ({ kind: 'environment', env: { [key]: 'chosen-key' } }),
    } }, protocols: { acp: { open } } } as unknown as AgentRuntimeContext;
    try {
      const start = async () => { const runtime = await createCodeBuddyAgentRuntime().sessions!.open({ kind: 'create', sessionId: 'saved', cwd: join(root, cwd),
        launchEnvironment: { values: { HOME: root, CODEBUDDY_CONFIG_DIR: join(root, home) }, unset: [] },
        configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'chosen', updatedAtMs: 0, selectionSource: 'explicit' },
          permissionIntent: { value: null, updatedAtMs: 0 }, options: {} },
        ...(road === 'provider' ? { providerBinding: { source: { kind: 'team_resource', resourceId: 'muse', resourceRevision: 1 },
          model: { id: 'chosen', name: 'Chosen' }, upstream: { protocol: 'openai-chat', normalizedUrl: 'http://127.0.0.1:41234/v1', credential: 'apiKey' },
          materialization: { v: 1, kind: 'spawnEnv' } } as const } : {}) }, context);
      await runtime.dispose('session_closed'); };
      await start();
      expect(env).toMatchObject({ DISABLE_TELEMETRY: '1', KEPT: kept });
      expect(Object.values(env!).filter(value => /other/iu.test(value))).toEqual([]);
      // CodeBuddy writes these into its log.
      expect(given).not.toContain('KEPT');
      save(cwd === 'project' ? 'project/.codebuddy' : home, 'changed since');
      await start();
      expect(env).toMatchObject({ KEPT: 'changed since' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('CodeBuddy admitted Provider startup', () => {
  it.each(['create', 'resume', 'execution_run'] as const)(
    'starts %s on the admitted model and suppresses saved environment overrides',
    async (entry) => {
      const providerBinding = {
        source: { kind: 'team_resource', resourceId: 'muse', resourceRevision: 1 },
        model: { id: 'vendor/model', name: 'Selected model' },
        upstream: { protocol: 'openai-chat', normalizedUrl: 'http://127.0.0.1:41234/v1', credential: 'apiKey' },
        materialization: { v: 1, kind: 'spawnEnv' },
      } as const;
      const open = vi.fn(async (_request: unknown, options: AgentAcpRuntimeOptions) => {
        // CodeBuddy 2.188.1 otherwise uses its saved model and settings.env
        // before sending the request to the selected Provider.
        const args = options.transport.kind === 'stdio' ? options.transport.args ?? [] : [];
        expect(args[args.indexOf('--model') + 1]).toBe(providerBinding.model.id);
        const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
        expect(settings).toEqual({ env: {}, sandbox: { enabled: true } });
        const response = { stopReason: 'end_turn' };
        return { async send() { return response; }, async dispose() {} };
      });
      const context = {
        services: { connectedAccounts: { getBinding: async () => null } },
        protocols: { acp: { open, openExecutionRunConversationV1: open } },
      } as unknown as AgentRuntimeContext;
      const request = {
        cwd: '/repo', providerBinding,
        configuration: {
          mode: { value: null, updatedAtMs: 0 },
          model: { value: 'stale-model', updatedAtMs: 0, selectionSource: 'inherited' },
          permissionIntent: { value: null, updatedAtMs: 0 },
          options: {}, nativeSandbox: 'on',
        },
      } as const;
      const sessions = createCodeBuddyAgentRuntime().sessions!;
      if (entry === 'execution_run') {
        const runtime = await sessions.open({
          ...request, kind: 'create', runId: 'run', input: { text: 'Prompt' },
          profile: { pluginId: 'happier.agent.codebuddy', localId: 'codebuddy' },
        }, context as unknown as AgentExecutionRunRuntimeContextV1);
        await runtime.dispose();
      } else {
        const startup = entry === 'resume'
          ? { kind: 'resume', providerSessionId: 'native-session' } as const
          : { kind: 'create' } as const;
        const runtime = await sessions.open({ ...request, ...startup, sessionId: 'session' }, context);
        await runtime.dispose('session_closed');
      }
    },
  );
});

it.each(['session', 'run'] as const)('reopens the same CodeBuddy %s with the newly admitted key', async scope => {
  const { service, purpose, key } = CODEBUDDY_KEY_ACCOUNTS[0];
  const profile = { pluginId: CODEBUDDY_PLUGIN.manifest.id, localId: 'codebuddy' };
  const expectedIdentity = 'retained-conversation';
  const configuration = {
    mode: { value: null, updatedAtMs: 0 },
    model: { value: 'gpt-5.6-sol', updatedAtMs: 0, selectionSource: 'explicit' },
    permissionIntent: { value: null, updatedAtMs: 0 },
    options: {},
  } as const;
  const sessions = createCodeBuddyAgentRuntime().sessions!;

  for (const accountId of ['primary', 'backup']) {
    const account = { service, accountId };
    const open = vi.fn(async (_request: unknown, { transport }: AgentAcpRuntimeOptions) => {
      if (transport.kind !== 'stdio') throw new Error('Expected native stdio');
      const model = JSON.parse(transport.env!.ACC_PRODUCT_CONFIG_V3!).models[0];
      expect(model.apiKey).toBe(`fixture-${accountId}`);
      return { async dispose() {} };
    });
    const context = {
      services: { connectedAccounts: {
        getBinding: async (name: string) => name === purpose ? { purpose, service, account,
          target: { kind: 'account', displayName: accountId } } : null,
        materialize: async (_name: string, _request: unknown, options: { expectedAccount: typeof account }) => {
          expect(options.expectedAccount).toEqual(account);
          return { kind: 'environment', env: { [key]: `fixture-${accountId}` } };
        },
      } },
      protocols: { acp: { open, openExecutionRunConversationV1: open } },
    } as unknown as AgentRuntimeContext;
    const request = { cwd: '/repo', profile, configuration, kind: 'resume' } as const;
    if (scope === 'session') {
      const runtime = await sessions.open({ ...request, sessionId: 'session', providerSessionId: expectedIdentity }, context);
      await runtime.dispose('session_closed');
      expect(open.mock.calls[0]?.[0]).toMatchObject({ providerSessionId: expectedIdentity });
    } else {
      const runtime = await sessions.open({ ...request, runId: 'run', checkpointId: expectedIdentity }, context as unknown as AgentExecutionRunRuntimeContextV1);
      await runtime.dispose();
      expect(open.mock.calls[0]?.[0]).toMatchObject({ checkpointId: expectedIdentity });
    }
  }
});
