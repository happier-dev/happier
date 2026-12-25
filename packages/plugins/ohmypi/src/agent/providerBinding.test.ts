import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentProviderBindingAdapter, AgentProviderBindingMaterializeInput, AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionConfigurationSnapshot, AgentExecutionRunRuntimeContextV1, AgentExecutionRunConversationRuntimeV1, AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import { activate, PLUGIN_MANIFEST } from '../index.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderPublicHeadersV1Schema } from '@happier-dev/protocol';
import { AgentProviderRequirementsV1Schema } from '@happier-dev/protocol/providers/compatibility/v1';
import { resolveProviderBindingDeclarationCompatibilityV1 } from '@happier-dev/protocol/providers/compatibility/resolve';

function materializeInput(adapter: AgentProviderBindingAdapter, publicHeaders: Readonly<Record<string, string>>): AgentProviderBindingMaterializeInput {
  const transport = { id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
    destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
  return {
    v: 1,
    prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent-target', connectionId: 'gateway',
      model: { id: 'selected-model', name: 'Selected model' } }),
    binding: { v: 1, agentTargetKey: 'agent-target', contributionKey: null,
      selection: { connectionId: 'gateway', model: { id: 'selected-model', name: 'Selected model',
        capabilities: { reasoningControls: 'supported' } } },
      endpoint: { endpointTemplateId: 'responses', normalizedUrl: 'http://127.0.0.1:7777/v1',
        protocol: 'openai-responses', publicHeaders },
      runtimeCredentialTransport: transport, compatibilityFingerprint: 'admitted' },
    credential: { kind: 'apiKey', transport, value: 'fake-downstream-only' },
  };
}

// The native extension API is an external system boundary; registration and
// materialization use the real admitted plugin contribution.
describe('Oh My Pi selected Provider binding', () => {
  it('preserves literal public headers and the selected Responses source without guessed model limits', async () => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const adapter = fixture.registration('agents', 'ohmypi')?.providerBinding;
    expect(adapter, 'selected Provider binding must be registered').toBeDefined();
    if (!adapter) throw new Error('selected Provider binding is missing');
    const input = materializeInput(adapter, { 'x-source': 'selected', 'x-literal': '!literal $HOME', 'x-spaces': ' ' });
    const materialized = await adapter.materialize(input);
    expect(materialized).toMatchObject({ kind: 'configFile', nativeHome: true });
    if (materialized.kind !== 'configFile') throw new Error('Expected private extension');
    expect(materialized.files).toHaveLength(1);
    const source = materialized.files[0]!.utf8;
    expect(source).not.toContain('fake-downstream-only');
    const registration: unknown[][] = [];
    const extension = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    const headerKeys = ['HAPPIER_OH_MY_PI_PROVIDER_HEADER_0', 'HAPPIER_OH_MY_PI_PROVIDER_HEADER_1', 'HAPPIER_OH_MY_PI_PROVIDER_HEADER_2'] as const;
    const previousHeaders = headerKeys.map(key => process.env[key]);
    const previous = process.env.HAPPIER_OH_MY_PI_PROVIDER_API_KEY;
    process.env.HAPPIER_OH_MY_PI_PROVIDER_API_KEY = 'fake-downstream-only';
    try {
      await extension.default({ registerProvider: (...args: unknown[]) => registration.push(args), on: () => undefined });
      // Native config resolves an environment reference once, preserving literal !/$ data.
      expect(process.env[headerKeys[0]]).toBe('selected');
      expect(process.env[headerKeys[1]]).toBe('!literal $HOME');
      expect(process.env[headerKeys[2]]).toBe(' ');
    }
    finally { if (previous === undefined) delete process.env.HAPPIER_OH_MY_PI_PROVIDER_API_KEY; else process.env.HAPPIER_OH_MY_PI_PROVIDER_API_KEY = previous;
      headerKeys.forEach((key, index) => { const value = previousHeaders[index]; if (value === undefined) delete process.env[key]; else process.env[key] = value; });
    }
    expect(registration).toEqual([['happier-provider', {
      api: 'openai-responses', baseUrl: input.binding.endpoint.normalizedUrl,
      apiKey: 'HAPPIER_OH_MY_PI_PROVIDER_API_KEY', headers: {
        'x-source': 'HAPPIER_OH_MY_PI_PROVIDER_HEADER_0', 'x-literal': 'HAPPIER_OH_MY_PI_PROVIDER_HEADER_1',
        'x-spaces': 'HAPPIER_OH_MY_PI_PROVIDER_HEADER_2',
      },
      models: [{ id: 'selected-model', name: 'Selected model', reasoning: true }],
    }]]);
    expect(materialized.env).toContainEqual({ name: 'HAPPIER_OH_MY_PI_PROVIDER_API_KEY', value: 'fake-downstream-only', source: 'provider' });
    // The key stands in no other variable: one the program also signs in to its own service with would take it there.
    expect(materialized.env.filter(row => row.value?.includes('fake-downstream-only')).map(row => row.name)).toEqual(['HAPPIER_OH_MY_PI_PROVIDER_API_KEY']);
  });
  it('refuses admitted empty public headers that native string configuration cannot preserve', async () => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const adapter = fixture.registration('agents', 'ohmypi')?.providerBinding;
      if (!adapter) throw new Error('Expected selected Provider adapter');
      const input = materializeInput(adapter, ProviderPublicHeadersV1Schema.parse({ 'x-empty': '' }));
      await expect(Promise.resolve().then(() => adapter.materialize(input))).rejects.toBeInstanceOf(Error);
    } finally { await fixture.dispose(); }
  });

  it.each([
    { name: 'x-api-key', format: 'raw', headers: { 'x-api-key': 'HAPPIER_OH_MY_PI_PROVIDER_API_KEY' } },
    { name: 'authorization', format: 'bearer', headers: {} },
  ] as const)('hands an Anthropic connection with a $name key to Oh My Pi', async ({ name, format, headers }) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const adapter = fixture.registration('agents', 'ohmypi')?.providerBinding;
      if (!adapter) throw new Error('Expected selected Provider adapter');
      const transport = { id: 'key', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name, format } } as const;
      expect(resolveProviderBindingDeclarationCompatibilityV1({ agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
        endpoints: [{ id: 'claude', protocol: 'anthropic', baseUrl: 'https://claude.example.test/v1',
          capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'supported' } }],
        credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [transport] },
        agent: AgentProviderRequirementsV1Schema.parse(PLUGIN_MANIFEST.contributes.agents[0]?.providerRequirements),
        model: { id: 'claude-selected', name: 'Selected model', capabilities: { toolRoundTrips: 'supported' } } }).result).toMatchObject({ status: 'experimental', selectedProtocol: 'anthropic' });
      const input = materializeInput(adapter, {});
      const materialized = await adapter.materialize({ ...input,
        binding: { ...input.binding, runtimeCredentialTransport: transport,
          endpoint: { ...input.binding.endpoint, protocol: 'anthropic', normalizedUrl: 'https://claude.example.test/v1' } },
        credential: { kind: 'apiKey', transport, value: 'fake-downstream-only' } });
      if (materialized.kind !== 'configFile') throw new Error('Expected private extension');
      const registration: unknown[][] = [];
      const extension = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(materialized.files[0]!.utf8).toString('base64')}`);
      await extension.default({ registerProvider: (...args: unknown[]) => registration.push(args), on: () => undefined });
      expect(registration).toEqual([['happier-provider', expect.objectContaining({ api: 'anthropic-messages',
        baseUrl: 'https://claude.example.test', apiKey: 'HAPPIER_OH_MY_PI_PROVIDER_API_KEY', headers })]]);
      expect(materialized.files[0]!.utf8).not.toContain('fake-downstream-only');
    } finally { await fixture.dispose(); }
  });

  // Each entry lists the kinds in the order of the connection; the Agent's own order decides.
  it.each([
    { kinds: ['openai-chat'], key: true, chosen: 'openai-chat' },
    { kinds: ['openai-responses', 'openai-chat'], key: false, chosen: 'openai-chat' },
    { kinds: ['openai-chat', 'anthropic'], key: true, chosen: 'anthropic' },
    { kinds: ['openai-chat', 'anthropic', 'openai-responses'], key: true, chosen: 'openai-responses' },
  ] as const)('uses $chosen of a connection with $kinds (key: $key)', ({ kinds, key, chosen }) => {
    const transport = { id: 'key', protocols: [...kinds], uses: ['runtime' as const], destination: { kind: 'httpHeader' as const, name: 'authorization', format: 'bearer' as const } };
    expect(resolveProviderBindingDeclarationCompatibilityV1({ agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
      endpoints: kinds.map(protocol => ({ id: protocol, protocol, baseUrl: 'https://gateway.example.test/v1',
        capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'supported' } })),
      credential: key ? { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [transport] } : undefined,
      agent: AgentProviderRequirementsV1Schema.parse(PLUGIN_MANIFEST.contributes.agents[0]?.providerRequirements),
      model: { id: 'selected', name: 'Selected model', capabilities: { toolRoundTrips: 'supported' } } }).result).toMatchObject({ status: 'experimental', selectedProtocol: chosen });
  });

  it.each([{ key: 'fake-downstream-only', sent: 'fake-downstream-only' }, { key: null, sent: 'no-key' }])('hands an OpenAI Chat connection to Oh My Pi (key: $key)', async ({ key, sent }) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const adapter = fixture.registration('agents', 'ohmypi')?.providerBinding;
      if (!adapter) throw new Error('Expected selected Provider adapter');
      const input = materializeInput(adapter, {});
      const transport = { id: 'key', protocols: ['openai-chat'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
      const materialized = await adapter.materialize({ ...input,
        binding: { ...input.binding, runtimeCredentialTransport: key ? transport : null,
          endpoint: { ...input.binding.endpoint, protocol: 'openai-chat', normalizedUrl: 'http://127.0.0.1:11434/v1' } },
        credential: key ? { kind: 'apiKey', transport, value: key } : { kind: 'none' } });
      if (materialized.kind !== 'configFile') throw new Error('Expected private extension');
      const registration: unknown[][] = [];
      const extension = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(materialized.files[0]!.utf8).toString('base64')}`);
      await extension.default({ registerProvider: (...args: unknown[]) => registration.push(args), on: () => undefined });
      expect(registration).toEqual([['happier-provider', expect.objectContaining({ api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'HAPPIER_OH_MY_PI_PROVIDER_API_KEY', headers: {} })]]);
      expect(materialized.env).toContainEqual({ name: 'HAPPIER_OH_MY_PI_PROVIDER_API_KEY', value: sent, source: 'provider' });
    } finally { await fixture.dispose(); }
  });

  // Lines as Oh My Pi 19.8.14 wrote them in a real conversation, without its other entries.
  const change = (model: unknown, role = {}) => JSON.stringify({ type: 'model_change', id: '10f3a75f', parentId: '5fbe816f',
    timestamp: '2026-12-25T18:04:30.681Z', runtime: { version: '19.8.14' }, model, ...role, resolvedModelIsFallback: false });
  it.each([
    { name: 'the models this conversation used', record: [change('happier-provider/earlier/model'),
      change('happier-provider/earlier/model', { role: 'default' }), change('happier-provider/selected-model', { role: 'default' }), change('openai/own-model')].join('\n'),
    added: ['earlier/model'] },
    { name: 'nothing for a record of another form', record: ['"model_change"', 'null', change(7), '{"type":"model_change"'].join('\n'), added: null },
    { name: 'nothing for a record it cannot read', record: null, added: null },
  ])('registers beside the selected model when a conversation is reopened: $name', async ({ record, added }) => {
    const directory = await mkdtemp(join(tmpdir(), 'ohmypi-reopen-'));
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const adapter = fixture.registration('agents', 'ohmypi')?.providerBinding;
      if (!adapter) throw new Error('Expected selected Provider adapter');
      const materialized = await adapter.materialize(materializeInput(adapter, {}));
      if (materialized.kind !== 'configFile') throw new Error('Expected private extension');
      const extension = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(materialized.files[0]!.utf8).toString('base64')}`);
      const handlers = new Map<string, (event: unknown, context: unknown) => Promise<unknown>>();
      const launch: [string, { models: { id: string }[] }][] = [];
      await extension.default({ registerProvider: (...args: typeof launch[number]) => launch.push(args),
        on: (name: string, handler: (event: unknown, context: unknown) => Promise<unknown>) => handlers.set(name, handler) });
      const targetSessionFile = join(directory, 'conversation.jsonl');
      if (record !== null) await writeFile(targetSessionFile, record);
      const reopened: typeof launch = [];
      await handlers.get('session_before_switch')?.({ type: 'session_before_switch', reason: 'resume', targetSessionFile },
        { modelRegistry: { registerProvider: (...args: typeof launch[number]) => reopened.push(args) } });
      const [provider, config] = launch[0]!;
      expect(reopened).toEqual(added === null ? [] : [[provider, { ...config, models: [...config.models, ...added.map(id => ({ id, name: id }))] }]]);
    } finally { await fixture.dispose(); await rm(directory, { recursive: true, force: true }); }
  });

  it.each(['create', 'resume'] as const)('launches the selected model on the native %s ACP route', async (kind) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const factory = fixture.registration('agents', 'ohmypi')?.factory;
    if (!factory) throw new Error('Expected native Agent factory');
    const runtime = await factory({ plugin: { id: 'happier.agent.ohmypi', version: '0.0.0' }, agent: { id: 'ohmypi' }, signal: new AbortController().signal });
    const updateConfiguration = vi.fn(async (_configuration: AgentSessionConfigurationSnapshot) => ({ status: 'applied' as const, changed: ['model'] as const }));
    const session = { send: vi.fn(async () => ({ status: 'admitted' as const })), updateConfiguration, watch: () => ({ dispose() {} }), dispose: vi.fn() } satisfies AgentSessionRuntime;
    const open = vi.fn(async (_request: AgentSessionOpenRequest, _options: AgentAcpRuntimeOptions) => session);
    const request: AgentSessionOpenRequest = {
      ...(kind === 'resume' ? { kind: 'resume', providerSessionId: 'native-session' } as const : { kind: 'create' } as const), sessionId: 'bound-session', cwd: '/workspace',
      configuration: { model: { value: 'vendor/selected-model', updatedAtMs: 1 }, mode: { value: null, updatedAtMs: 1 }, permissionIntent: { value: null, updatedAtMs: 1 }, options: {} },
      providerBinding: { connectionId: 'gateway', upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:7777/v1', credential: 'apiKey' },
        model: { id: 'vendor/selected-model', name: 'Selected' },
        materialization: { v: 1, kind: 'configFile', rootPath: '/private/binding', relativePaths: ['provider.mjs'] } },
    };
    // Host services and the ACP transport are the public plugin system boundaries.
    const context = { protocols: { acp: { open } }, signal: new AbortController().signal,
      services: { connectedAccounts: { getBinding: async () => null, materialize: vi.fn(), watch: (_purpose: string, listener: (event: {kind: 'resync'; authorityChanged: boolean}) => void) => {
        queueMicrotask(() => listener({ kind: 'resync', authorityChanged: false })); return { dispose() {} };
      } } } } as unknown as AgentSessionRuntimeContext;
    const opened = await runtime.sessions.open(request, context);
    expect(open).toHaveBeenCalledWith(request, expect.objectContaining({ transport: expect.objectContaining({
      args: ['acp', '--approval-mode', 'always-ask', '--extension', join('/private/binding', 'provider.mjs'), '--model', 'happier-provider/vendor/selected-model'],
    }) }));
    const codec = open.mock.calls[0]![1].definition?.models;
    const native = { id: 'happier-provider/vendor/selected-model', name: 'Selected' };
    expect(codec?.projectModel({}, native).id).toBe(native.id);
    expect(codec?.projectModelId?.({ modelId: native.id, modelState: null })).toBe('vendor/selected-model');
    expect(codec?.projectModelState?.({ normalizedModelState: { currentModelId: native.id, availableModels: [native] } })).toEqual({
      currentModelId: 'vendor/selected-model', availableModels: [{ ...native, id: 'vendor/selected-model' }],
    });
    expect(codec?.resolveModelUpdate?.({ modelId: 'vendor/selected-model', modelState: null })).toEqual({ modelId: native.id });
    await opened.dispose(); await fixture.dispose();
  });

  it('uses the same selected source for finite native ACP execution', async () => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const factory = fixture.registration('agents', 'ohmypi')?.factory;
    if (!factory) throw new Error('Expected native Agent factory');
    const runtime = await factory({ plugin: { id: 'happier.agent.ohmypi', version: '0.0.0' }, agent: { id: 'ohmypi' }, signal: new AbortController().signal });
    const run = { send: vi.fn(async () => ({ status: 'admitted' as const })), cancel: vi.fn(async () => ({ status: 'requested' as const })), watch: () => ({ dispose() {} }), dispose: vi.fn() } satisfies AgentExecutionRunConversationRuntimeV1;
    const openExecutionRunConversationV1 = vi.fn(async () => run);
    const request = { kind: 'create' as const, runId: 'bound-run', cwd: '/workspace', profile: { pluginId: 'happier.agent.ohmypi', localId: 'default' }, input: { text: 'Run once.' },
      providerBinding: { connectionId: 'gateway', upstream: { protocol: 'openai-responses', normalizedUrl: 'http://127.0.0.1:7777/v1', credential: 'apiKey' as const },
        model: { id: 'vendor/selected-model', name: 'Selected' },
        materialization: { v: 1 as const, kind: 'configFile' as const, rootPath: '/private/binding', relativePaths: ['provider.mjs'] } } };
    const context = { protocols: { acp: { openExecutionRunConversationV1 } }, signal: new AbortController().signal,
      services: { connectedAccounts: { getBinding: async () => null, materialize: vi.fn(), watch: (_purpose: string, listener: (event: {kind: 'resync'; authorityChanged: boolean}) => void) => {
        queueMicrotask(() => listener({ kind: 'resync', authorityChanged: false })); return { dispose() {} };
      } } } } as unknown as AgentExecutionRunRuntimeContextV1;
    const opened = await (runtime.sessions?.open as AgentConversationOpener)(request, context);
    expect(openExecutionRunConversationV1).toHaveBeenCalledWith(request, expect.objectContaining({ transport: expect.objectContaining({
      args: ['acp', '--approval-mode', 'always-ask', '--extension', join('/private/binding', 'provider.mjs'), '--model', 'happier-provider/vendor/selected-model'],
    }) }));
    await opened?.dispose(); await fixture.dispose();
  });

});
