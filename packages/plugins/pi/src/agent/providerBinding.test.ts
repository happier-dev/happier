import { describe, expect, it, onTestFinished } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as deepseekPlugin from '../../../deepseek/src/manifest.js';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { mergeProviderCatalogV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { AgentProviderRequirementsV1Schema } from '@happier-dev/protocol/providers/compatibility/v1';
import { resolveProviderBindingDeclarationCompatibilityV1 } from '@happier-dev/protocol/providers/compatibility/resolve';
import type { Api, Model, SimpleStreamOptions, StreamFunction } from 'pi-ai-180';
import { activate, PLUGIN_MANIFEST } from '../index.js';
import { buildPiRuntimeModelsSnapshot } from './models/catalog.js';
import { buildPiRpcArgs } from './runtime/rpc/args.js';
import { normalizePiThinkingLevel } from '../protocol/thinking.js';

// Load the native test dependencies once during file collection so the first
// parameterized case measures a Session and its request, with the modules ready.
const [
  { ModelRuntime },
  { createAgentSession },
  { SessionManager },
  { SettingsManager },
  { getSupportedThinkingLevels },
] = await Promise.all([
  import(/* @vite-ignore */ new URL('../../../../../node_modules/pi-coding-agent-180/dist/core/model-runtime.js', import.meta.url).href),
  import(/* @vite-ignore */ new URL('../../../../../node_modules/pi-coding-agent-180/dist/core/sdk.js', import.meta.url).href) as Promise<Pick<typeof import('pi-coding-agent-180'), 'createAgentSession'>>,
  import(/* @vite-ignore */ new URL('../../../../../node_modules/pi-coding-agent-180/dist/core/session-manager.js', import.meta.url).href) as Promise<Pick<typeof import('pi-coding-agent-180'), 'SessionManager'>>,
  import(/* @vite-ignore */ new URL('../../../../../node_modules/pi-coding-agent-180/dist/core/settings-manager.js', import.meta.url).href) as Promise<Pick<typeof import('pi-coding-agent-180'), 'SettingsManager'>>,
  import(/* @vite-ignore */ new URL('../../../../../node_modules/pi-ai-180/dist/models.js', import.meta.url).href) as Promise<Pick<typeof import('pi-ai-180'), 'getSupportedThinkingLevels'>>,
]);

// The models.json file is the native configuration boundary. Registration and
// materialization use the real admitted plugin contribution.
describe('Pi selected Provider binding', () => {
  const protocols = ['openai-chat', 'openai-responses', 'anthropic'] as const;
  const efforts = [
    { offered: ['low', 'medium', 'high', 'xhigh'], requested: 'xhigh', effective: 'xhigh' },
    { offered: ['low', 'high', 'max'], requested: 'max', effective: 'max' },
    { offered: ['low', 'medium'], requested: 'high', effective: 'medium' },
    { offered: ['low', 'medium'], requested: undefined, effective: 'medium' },
    { offered: ['low', 'medium'], requested: 'low', effective: 'low' },
  ] as const;
  const localScenarios = protocols.flatMap(protocol => efforts.map(effort => ({ protocol, ...effort, deepseek: false })));
  it.each([
    ...localScenarios,
    ...(['openai-chat', 'anthropic'] as const).map(protocol => ({
      protocol, offered: ['low', 'high', 'max'], requested: 'none', effective: 'off', deepseek: true,
    } as const)),
  ] as const)(
    'sends $effective when $requested is selected on $protocol with $offered', async ({ protocol, offered, requested, effective, deepseek }) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => fixture.dispose());
    const adapter = fixture.registration('agents', 'pi')?.providerBinding;
    if (!adapter) throw new Error('selected Provider binding is missing');
    const provider = deepseek ? await createPluginTestkit({ manifest: deepseekPlugin.PLUGIN_MANIFEST, module: deepseekPlugin }) : null;
    if (provider) onTestFinished(() => provider.dispose());
    const endpoint = provider
      ? deepseekPlugin.PLUGIN_MANIFEST.contributes.providers[0].endpointTemplates.find(row => row.protocol === protocol)!
      : { id: protocol, baseUrl: 'http://127.0.0.1:7777/v1' };
    const catalogModel = provider?.registration('providers', 'deepseek')?.catalogParsers?.['deepseek-models']?.({
      object: 'list',
      data: [{ id: 'deepseek-flash', object: 'model', effort: { supported_levels: offered, default_level: 'high' } }],
    }).models[0];
    const model = catalogModel ?? { id: 'local-reasoner', name: 'Local Reasoner', capabilities: { reasoningControls: 'supported' as const },
      modelOptions: [{ id: 'reasoning_effort', name: 'Effort', type: 'select' as const,
        currentValue: offered[0]!, options: offered.map(value => ({ value, name: value })) }] };
    const selection = { connectionId: 'pc_fixture', model };
    if (deepseek) expect(model.modelOptions?.[0]?.options).toContainEqual({ value: requested, name: 'Off' });
    const materialized = await adapter.materialize({
      v: 1, prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent-target', ...selection }),
      binding: { v: 1, agentTargetKey: 'agent-target', contributionKey: null, selection,
        endpoint: { endpointTemplateId: endpoint.id, normalizedUrl: endpoint.baseUrl, protocol, publicHeaders: {} },
        compatibilityFingerprint: 'admitted' },
      credential: { kind: 'none' },
    });
    if (materialized.kind !== 'configFile') throw new Error('Expected private configuration');
    const dir = await mkdtemp(join(tmpdir(), 'happier-pi-model-config-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const { relativePath, utf8 } = materialized.files[0]!;
    const modelsPath = join(dir, relativePath);
    await writeFile(modelsPath, utf8);
    const runtime = await ModelRuntime.create({ modelsPath, authPath: join(dir, 'auth.json'), modelsStorePath: join(dir, 'models-cache.json'), refreshOnCreate: false });
    const nativeModel: Model<Api> | undefined = runtime.getModel('happier-provider', model.id);
    if (!nativeModel) throw new Error(runtime.getError() ?? 'Missing model in the native registry');
    expect(getSupportedThinkingLevels(nativeModel)).toEqual(['off', ...offered]);
    const { streamSimple }: { streamSimple: StreamFunction<Api, SimpleStreamOptions> } =
      await import(/* @vite-ignore */ new URL(`../../../../../node_modules/pi-ai-180/dist/api/${nativeModel.api}.js`, import.meta.url).href);
    const sessionDir = join(dir, 'sessions');
    let sessionFile: string | undefined;
    for (const isReopen of [false, true]) {
      const sessionManager = sessionFile ? SessionManager.open(sessionFile, sessionDir) : SessionManager.create(dir, sessionDir);
      const args = buildPiRpcArgs({
        providerModelId: model.id, thinkingLevel: requested, resumeSessionId: sessionFile, sessionDirectory: sessionDir,
      });
      const thinkingArg = args.indexOf('--thinking');
      expect(thinkingArg === -1).toBe(requested === undefined);
      const { session } = await createAgentSession({
        cwd: dir, agentDir: dir, modelRuntime: runtime, model: nativeModel, sessionManager, noTools: 'all',
        settingsManager: SettingsManager.inMemory({ defaultThinkingLevel: isReopen ? 'low' : 'high' }),
        ...(thinkingArg === -1 ? {} : { thinkingLevel: normalizePiThinkingLevel(args[thinkingArg + 1])! }),
      });
      try {
        expect(session.thinkingLevel).toBe(effective);
        const snapshot = buildPiRuntimeModelsSnapshot({
          providerConnectionId: selection.connectionId,
          providerModelId: model.id,
          state: { model: session.model, thinkingLevel: session.thinkingLevel },
        });
        expect(snapshot?.currentReasoningEffort?.value).toBe(effective);
        const effort = snapshot?.models?.[0]?.modelOptions?.[0];
        expect(effort?.currentValue).toBe(effective);
        if (effective === 'xhigh' || effective === 'max') {
          expect(effort?.options?.find(choice => choice.value === effective)?.name)
            .toBe(effective === 'xhigh' ? 'XHigh' : 'Max');
        }
        let payload: unknown;
        const prompt = { role: 'user' as const, content: 'Hello', timestamp: 0 };
        const stream = streamSimple(nativeModel, { messages: [prompt] }, {
          apiKey: 'fixture-key',
          reasoning: session.thinkingLevel === 'off' ? undefined : session.thinkingLevel,
          fetch: async () => { throw new Error('Unexpected network request'); },
          onPayload(body) {
            payload = body;
            throw new Error('Stop before sending the request');
          },
        });
        const result = await stream.result();
        expect(payload, result.errorMessage).toBeDefined();
        if (deepseek) {
          expect(payload).toMatchObject({ thinking: { type: 'disabled' } });
          expect('capabilities' in endpoint && endpoint.capabilities.reasoningControls).toBe('supported');
          if (!isReopen && protocol === 'openai-chat') {
            session.setThinkingLevel('high');
            const tools = [{ name: 'lookup', description: 'Look up a fact', parameters: { type: 'object', properties: {} } }];
            const reasoning = 'Check the fixture before answering.';
            const toolCall = { index: 0, id: 'call_lookup', type: 'function', function: { name: 'lookup', arguments: '{}' } };
            const messages = [prompt];
            const request = (history: Parameters<typeof streamSimple>[1]['messages'], withToolCall: boolean) =>
              streamSimple(nativeModel, { messages: history, tools }, {
                apiKey: 'fixture-key',
                reasoning: session.thinkingLevel === 'off' ? undefined : session.thinkingLevel,
                fetch: async (_url, init) => {
                  const body = JSON.parse(String(init?.body));
                  expect(body).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' });
                  if (!withToolCall) expect(body.messages).toEqual(expect.arrayContaining([
                    expect.objectContaining({ role: 'assistant', reasoning_content: reasoning, tool_calls: [expect.objectContaining({ id: toolCall.id })] }),
                    expect.objectContaining({ role: 'tool', tool_call_id: toolCall.id }),
                  ]));
                  const delta = withToolCall ? { reasoning_content: reasoning, tool_calls: [toolCall] } : { content: 'Done' };
                  const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 0, model: model.id };
                  const events = [
                    { ...chunk, choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] },
                    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: withToolCall ? 'tool_calls' : 'stop' }] },
                  ];
                  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n', {
                    headers: { 'content-type': 'text/event-stream' },
                  });
                },
              }).result();
            const toolRequest = await request(messages, true);
            expect(toolRequest.stopReason, toolRequest.errorMessage).toBe('toolUse');
            const call = toolRequest.content.find(part => part.type === 'toolCall');
            if (!call) throw new Error('Expected the native stream to yield a tool call');
            const answer = await request([...messages, toolRequest, {
              role: 'toolResult', toolCallId: call.id, toolName: call.name, isError: false,
              content: [{ type: 'text', text: 'Fixture fact' }], timestamp: 0,
            }], false);
            expect(answer.content, answer.errorMessage).toContainEqual({ type: 'text', text: 'Done' });
          }
        } else if (protocol !== 'anthropic' || offered.length !== 2) {
          const expected = protocol === 'openai-chat' ? { reasoning_effort: effective }
            : protocol === 'openai-responses' ? { reasoning: { effort: effective } }
            : { thinking: { type: 'adaptive' }, output_config: { effort: effective } };
          expect(payload).toMatchObject(expected);
        } else {
          expect(payload).toMatchObject({ thinking: { type: 'enabled' } });
        }
        if (!isReopen) {
          sessionManager.appendMessage(prompt);
          sessionFile = sessionManager.getSessionFile();
          expect(sessionFile).toBeDefined();
        }
      } finally {
        session.dispose();
      }
    }
  });

  const museProvider = { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' };
  it.each([
    {
      source: { bindingKey: 'connected_account:' + JSON.stringify({ consumer: museProvider, purpose: 'meta-upstream' }) },
      contributionKey: 'happier.provider.cliproxyapi/cliproxyapi',
      modelId: 'muse-spark-1.3-contributor',
      imageInput: undefined,
    },
    {
      source: { connectionId: 'pc_fixture' },
      contributionKey: null,
      modelId: 'meta/muse-spark-1.3-contributor',
      imageInput: 'supported' as const,
    },
  ])('serializes the exact selected Responses model $modelId', async ({ source, contributionKey, modelId, imageInput }) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => fixture.dispose());
    const adapter = fixture.registration('agents', 'pi')?.providerBinding;
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.connectedAccounts?.map(row => row.purpose)).not.toContain('meta-inference');
    expect(adapter, 'selected Provider binding must be registered').toBeDefined();
    if (!adapter) throw new Error('selected Provider binding is missing');
    const transport = { id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
    const input: AgentProviderBindingMaterializeInput = {
      v: 1,
      prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent-target', ...source,
        model: { id: modelId, name: 'Selected model' } }),
      binding: { v: 1, agentTargetKey: 'agent-target', contributionKey,
        selection: { ...source, model: { id: modelId, name: 'Selected model',
          capabilities: { reasoningControls: 'supported', ...(imageInput ? { imageInput } : {}) }, contextWindowTokens: 65536 } },
        endpoint: { endpointTemplateId: 'responses', normalizedUrl: 'http://127.0.0.1:7777/v1',
          protocol: 'openai-responses', publicHeaders: { 'x-source': 'selected', 'x-literal': '!do-not-execute $HOME' } },
        runtimeCredentialTransport: transport, compatibilityFingerprint: 'admitted' },
      credential: { kind: 'apiKey', transport, value: 'fake-downstream-only' },
    };
    const materialized = await adapter.materialize(input);
    expect(materialized).toMatchObject({ kind: 'configFile', nativeHome: true });
    if (materialized.kind !== 'configFile') throw new Error('Expected private extension');
    expect(materialized.files).toHaveLength(1);
    const modelsJson = materialized.files[0]!.utf8;
    expect(modelsJson).not.toContain('fake-downstream-only');
    expect(materialized.files[0]!.relativePath).toBe('models.json');
    expect(JSON.parse(modelsJson)).toEqual({ providers: { 'happier-provider': {
      api: 'openai-responses', baseUrl: input.binding.endpoint.normalizedUrl,
      apiKey: '${HAPPIER_PI_PROVIDER_API_KEY}', headers: { 'x-source': 'selected', 'x-literal': '$!do-not-execute $$HOME' },
      models: [{ id: modelId, name: 'Selected model', reasoning: true, contextWindow: 65536,
        ...(imageInput === 'supported' ? { input: ['text', 'image'] } : {}) }],
    } } });
    expect(materialized.env).toContainEqual({ name: 'HAPPIER_PI_PROVIDER_API_KEY', value: 'fake-downstream-only', source: 'provider' });
    // The key stands in no other variable: one the program also signs in to its own service with would take it there.
    expect(materialized.env.filter(row => row.value?.includes('fake-downstream-only')).map(row => row.name)).toEqual(['HAPPIER_PI_PROVIDER_API_KEY']);
    expect(materialized.env).toContainEqual({ name: 'META_API_KEY', value: null, source: 'provider' });
    const nativeConfig = JSON.parse(modelsJson) as { providers: Record<string, { apiKey: string; headers: Record<string, string> }> };
    const provider = nativeConfig.providers['happier-provider']!;
    // The retained native parser is an external boundary. Loading it executes no CLI.
    for (const artifact of ['pi-coding-agent-0810', 'pi-coding-agent-0811', 'pi-coding-agent-0820', 'pi-coding-agent-0821', 'pi-coding-agent-180']) {
      const native: { resolveConfigValue(value: string, env?: Record<string, string>): string | undefined } =
        await import(/* @vite-ignore */ new URL(`../../../../../node_modules/${artifact}/dist/core/resolve-config-value.js`, import.meta.url).href);
      expect(native.resolveConfigValue(provider.apiKey, { HAPPIER_PI_PROVIDER_API_KEY: 'fake-downstream-only' })).toBe('fake-downstream-only');
      expect(native.resolveConfigValue(provider.headers['x-literal']!)).toBe('!do-not-execute $HOME');
    }
  });

  it.each([undefined, 'unsupported', 'supported'] as const)('materializes a manually added model with image evidence %s', async (imageInput) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => fixture.dispose());
    const adapter = fixture.registration('agents', 'pi')?.providerBinding;
    if (!adapter) throw new Error('selected Provider binding is missing');
    const id = 'custom-model';
    const { rows } = mergeProviderCatalogV1({ staticModels: [],
      manualModels: [{ id, addedAt: 1 }],
      probeState: { staleProbeModels: [], snapshot: { observedAt: 2, stale: false,
        models: imageInput ? [{ id, capabilities: { imageInput } }] : [] } },
    });
    const selection = { connectionId: 'pc_custom', model: rows[0]!.descriptor };
    const materialized = await adapter.materialize({
      v: 1, prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent-target', ...selection }),
      binding: { v: 1, agentTargetKey: 'agent-target', contributionKey: null, selection,
        endpoint: { endpointTemplateId: 'chat', normalizedUrl: 'http://127.0.0.1:7777/v1', protocol: 'openai-chat', publicHeaders: {} },
        compatibilityFingerprint: 'admitted' },
      credential: { kind: 'none' },
    });
    if (materialized.kind !== 'configFile') throw new Error('Expected private configuration');
    const config = JSON.parse(materialized.files[0]!.utf8);
    expect(config.providers['happier-provider'].models[0].input)
      .toEqual(imageInput === 'supported' ? ['text', 'image'] : undefined);
  });

  it.each([
    { url: 'https://api.anthropic.com/', baseUrl: 'https://api.anthropic.com', name: 'x-api-key', format: 'raw', authHeader: undefined, efforts: ['low', 'high', 'max'] },
    { url: 'http://127.0.0.1:7777/gateway/v1', baseUrl: 'http://127.0.0.1:7777/gateway', name: 'authorization', format: 'bearer', authHeader: true, efforts: ['low', 'high'] },
  ] as const)('hands an Anthropic connection with a $name key to Pi', async ({ url, baseUrl, name, format, authHeader, efforts }) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => fixture.dispose());
    const adapter = fixture.registration('agents', 'pi')?.providerBinding;
    if (!adapter) throw new Error('selected Provider binding is missing');
    const transport = { id: 'key', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name, format } } as const;
    expect(resolveProviderBindingDeclarationCompatibilityV1({ agentTargetKey: 'agent:happier.agent.pi/pi',
      endpoints: [{ id: 'claude', protocol: 'anthropic', baseUrl: url,
        capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'supported' } }],
      credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [transport] },
      agent: AgentProviderRequirementsV1Schema.parse(PLUGIN_MANIFEST.contributes.agents[0]?.providerRequirements),
        model: { id: 'claude-selected', name: 'Selected model', capabilities: { toolRoundTrips: 'supported' } } }).result).toMatchObject({ status: 'experimental', selectedProtocol: 'anthropic' });
    const model = { id: 'claude-selected', name: 'Selected model', capabilities: { reasoningControls: 'supported' as const, imageInput: 'supported' as const },
      modelOptions: [{ id: 'reasoning_effort', name: 'Effort', type: 'select' as const, currentValue: 'high',
        options: efforts.map(value => ({ value, name: value })) }] };
    const materialized = await adapter.materialize({
      v: 1, prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent-target', connectionId: 'pc_claude', model }),
      binding: { v: 1, agentTargetKey: 'agent-target', contributionKey: null, selection: { connectionId: 'pc_claude', model },
        endpoint: { endpointTemplateId: 'claude', normalizedUrl: url, protocol: 'anthropic', publicHeaders: {} },
        runtimeCredentialTransport: transport, compatibilityFingerprint: 'admitted' },
      credential: { kind: 'apiKey', transport, value: 'fake-downstream-only' },
    });
    if (materialized.kind !== 'configFile') throw new Error('Expected private configuration');
    // Pi 1.11.0 api/anthropic-messages.js appends /v1/messages; its models refuse a thinking budget where "max" effort exists.
    expect(JSON.parse(materialized.files[0]!.utf8)).toEqual({ providers: { 'happier-provider': {
      api: 'anthropic-messages', baseUrl, apiKey: '${HAPPIER_PI_PROVIDER_API_KEY}', ...(authHeader ? { authHeader } : {}), headers: {},
      models: [{ id: 'claude-selected', name: 'Selected model', reasoning: true, input: ['text', 'image'],
        thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null,
          max: efforts.length === 3 ? 'max' : null },
        ...(efforts.length === 3 ? { compat: { forceAdaptiveThinking: true } } : {}) }],
    } } });
  });

  // Each entry lists the kinds in the order of the connection; the Agent's own order decides.
  it.each([
    { kinds: ['openai-chat'], key: true, chosen: 'openai-chat' },
    { kinds: ['openai-responses', 'openai-chat'], key: false, chosen: 'openai-chat' },
    { kinds: ['openai-chat', 'anthropic'], key: true, chosen: 'anthropic' },
    { kinds: ['openai-chat', 'anthropic', 'openai-responses'], key: true, chosen: 'openai-responses' },
  ] as const)('uses $chosen of a connection with $kinds (key: $key)', ({ kinds, key, chosen }) => {
    const transport = { id: 'key', protocols: [...kinds], uses: ['runtime' as const], destination: { kind: 'httpHeader' as const, name: 'authorization', format: 'bearer' as const } };
    expect(resolveProviderBindingDeclarationCompatibilityV1({ agentTargetKey: 'agent:happier.agent.pi/pi',
      endpoints: kinds.map(protocol => ({ id: protocol, protocol, baseUrl: 'https://gateway.example.test/v1',
        capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'supported' } })),
      credential: key ? { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [transport] } : undefined,
      agent: AgentProviderRequirementsV1Schema.parse(PLUGIN_MANIFEST.contributes.agents[0]?.providerRequirements),
      model: { id: 'selected', name: 'Selected model', capabilities: { toolRoundTrips: 'supported' } } }).result).toMatchObject({ status: 'experimental', selectedProtocol: chosen });
  });

  it.each([{ key: 'fake-downstream-only', sent: 'fake-downstream-only' }, { key: null, sent: 'no-key' }])('hands an OpenAI Chat connection to Pi (key: $key)', async ({ key, sent }) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => fixture.dispose());
    const adapter = fixture.registration('agents', 'pi')?.providerBinding;
    if (!adapter) throw new Error('selected Provider binding is missing');
    const transport = { id: 'key', protocols: ['openai-chat'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
    const model = { id: 'chat-selected', name: 'Selected model', capabilities: { reasoningControls: 'supported' as const } };
    const materialized = await adapter.materialize({
      v: 1, prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent-target', connectionId: 'pc_chat', model }),
      binding: { v: 1, agentTargetKey: 'agent-target', contributionKey: null, selection: { connectionId: 'pc_chat', model },
        endpoint: { endpointTemplateId: 'chat', normalizedUrl: 'http://127.0.0.1:11434/v1', protocol: 'openai-chat', publicHeaders: {} },
        runtimeCredentialTransport: key ? transport : null, compatibilityFingerprint: 'admitted' },
      credential: key ? { kind: 'apiKey', transport, value: key } : { kind: 'none' },
    });
    if (materialized.kind !== 'configFile') throw new Error('Expected private configuration');
    // Pi 1.11.0 api/openai-completions.js appends /chat/completions and leaves out a model without a key.
    expect(JSON.parse(materialized.files[0]!.utf8)).toEqual({ providers: { 'happier-provider': {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '${HAPPIER_PI_PROVIDER_API_KEY}', headers: {},
      models: [{ id: 'chat-selected', name: 'Selected model', reasoning: true, compat: { supportsDeveloperRole: false } }],
    } } });
    expect(materialized.env).toContainEqual({ name: 'HAPPIER_PI_PROVIDER_API_KEY', value: sent, source: 'provider' });
  });
});
