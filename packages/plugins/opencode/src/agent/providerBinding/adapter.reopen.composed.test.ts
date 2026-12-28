import { describe, expect, it, vi } from 'vitest';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { ZAI_PROVIDER_CONTRIBUTION } from '../../../../zai/src/provider/contribution.js';
import { OPENROUTER_PROVIDER_CONTRIBUTION } from '../../../../openrouter/src/provider/contribution.js';
import { parseOpenRouterModelCatalog } from '../../../../openrouter/src/provider/models.js';
import { mergeProviderCatalogV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { ProviderConnectionV1Schema } from '@happier-dev/protocol/providers/connections/v1';
import type { ManagedServiceRequest } from '@happier-dev/plugin-sdk/managed-services';
import type { AgentSessionModelsSource } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  projectProviderModelReasoningForAgent, PROVIDER_REASONING_EFFORT_OPTION_ID, readProviderReasoningEffortOption,
} from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { applyAcpConfigOptionIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import { createOpenCodeServerRuntimeAssembly } from '../runtime/server/assembly.js';
import { createContextFixture } from '../runtime/server/assembly.managedServices.testkit.js';
import { OPENCODE_PROVIDER_BINDING_ADAPTER_V1 } from './adapter.js';
import { connectionId, inlineConfig, materializeInput } from './adapter.test-support.js';

/** OpenCode 2.6.7 and 1.19.6 after a restart: the Session keeps its last model, and one that is gone refuses every message. */
function createServerThatKeepsTheModel(generation: 'v1' | 'v2', saved: { providerID: string; id: string }, own: { providerID: string; id: string } | null) {
  let model = saved;
  const used: string[] = [];
  const v2 = generation === 'v2';
  const session = '/session/oc-kept';
  const ctx = createContextFixture({
    managedServerBaseUrl: 'http://127.0.0.1:49199',
    managedServerRequest: async request => {
      const path = request.pathAndQuery.split('?')[0]!.replace(/^\/api/u, '');
      const sent = request.body ? JSON.parse(new TextDecoder().decode(request.body)) : {};
      if (path === '/event') {
        const body = new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(v2
            ? { type: 'server.connected', location: { directory: '/repo' }, data: {} } : { type: 'server.connected', properties: {} })}\n\n`));
          request.signal?.addEventListener('abort', () => controller.close(), { once: true });
        } });
        return { ok: true, status: 200, headers: { 'content-type': 'text/event-stream' }, body };
      }
      let data: unknown = [];
      if (path === '/provider' && !v2) data = { all: [], connected: [] };
      if (path === session) data = { id: 'oc-kept', model };
      if (path === '/plugin') data = [{ id: 'models-dev' }];
      if (path === '/model/default') data = own;
      if (path === '/config') data = {};
      if (path === '/config/providers') {
        data = { providers: own ? [{ id: own.providerID, models: { [own.id]: { id: own.id } } }] : [], default: own ? { [own.providerID]: own.id } : {} };
      }
      if (path === `${session}/model`) model = sent.model;
      if (path === `${session}/message` && request.method === 'GET') {
        data = [{ info: { id: 'msg_1', role: 'assistant', sessionID: 'oc-kept', providerID: saved.providerID, modelID: saved.id }, parts: [] }];
      }
      if (request.method === 'POST' && (path === `${session}/prompt` || path === `${session}/message`)) {
        if (sent.model) model = { providerID: sent.model.providerID, id: sent.model.modelID };
        used.push(`${model.providerID}/${model.id}`);
        data = { id: 'msg_2' };
      }
      return { ok: true, status: 200, headers: { 'content-type': 'application/json' },
        body: new Response(JSON.stringify(v2 ? { data } : data)).body };
    },
  });
  return { ctx, used };
}

describe("leaving a Provider's model for the Agent's own default on managed OpenCode", () => {
  const { binding } = materializeInput();
  const key = OPENCODE_PROVIDER_BINDING_ADAPTER_V1.prepare({ agentTargetKey: binding.agentTargetKey, connectionId }).adapterBindingKey!;
  const reopen = async (generation: 'v1' | 'v2', server: ReturnType<typeof createServerThatKeepsTheModel>, onModels?: (source: AgentSessionModelsSource) => void) =>
    await createOpenCodeServerRuntimeAssembly({
      ctx: server.ctx, env: {}, directory: '/repo', happierSessionId: 'happy-own-default', endpoint: { mode: 'managed-spawn' },
      models: { bind(source) { onModels?.(source); return { dispose() {} }; } },
      request: { kind: 'resume', providerSessionId: 'oc-kept', sessionId: 'happy-own-default', cwd: '/repo',
        configuration: { ...projectAgentSessionConfigurationFromMetadataSnapshot({ metadata: {}, model: { value: 'default', updatedAtMs: 1 },
          mode: { value: null, updatedAtMs: 1 }, permissionIntent: { value: null, updatedAtMs: 1 } }),
        options: { opencodeCliGeneration: { value: generation === 'v2' ? 'v2' : 'stable', updatedAtMs: 1 } } } },
    });

  it.each(['v1', 'v2'] as const)("answers with OpenCode's own default model (%s)", async generation => {
    const server = createServerThatKeepsTheModel(generation, { providerID: key, id: 'gone' }, { providerID: 'mine', id: 'first' });
    const reported: (string | null)[] = [];
    const { runtime } = await reopen(generation, server, source => { source.subscribe(models => reported.push(models.currentModelId)); });
    try {
      await runtime.send({ inputIds: ['next'], input: { text: 'Go on.' }, delivery: { kind: 'newTurn', turnId: 'next' } });
      expect(server.used).toEqual(['mine/first']);
      expect(reported.filter(id => id?.includes('gone'))).toEqual([]);
    } finally { await runtime.dispose(); }
  });

  it.each(['v1', 'v2'] as const)('says that OpenCode has no model of its own (%s)', async generation => {
    const server = createServerThatKeepsTheModel(generation, { providerID: key, id: 'gone' }, null);
    await expect(reopen(generation, server)).rejects.toMatchObject({ code: 'agent_own_model_unavailable',
      message: 'OpenCode has no model it can use without a sign-in or a Provider.',
      details: { failureCause: { code: 'agent_own_model_unavailable' } } });
  });

  it.each(['v1', 'v2'] as const)("leaves the person's own model alone (%s)", async generation => {
    const server = createServerThatKeepsTheModel(generation, { providerID: 'mine', id: 'picked' }, { providerID: 'mine', id: 'first' });
    const { runtime } = await reopen(generation, server);
    try {
      await runtime.send({ inputIds: ['next'], input: { text: 'Go on.' }, delivery: { kind: 'newTurn', turnId: 'next' } });
      expect(server.used).toEqual(['mine/picked']);
    } finally { await runtime.dispose(); }
  });
});

function createLegacyResponsesContext(onRequest?: (request: ManagedServiceRequest) => void) {
  return createContextFixture({
    managedServerBaseUrl: 'http://127.0.0.1:49199',
    managedServerRequest: async request => {
      onRequest?.(request);
      const path = request.pathAndQuery.split('?')[0];
      if (path === '/event') {
        const body = new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"server.connected","properties":{}}\n\n'));
          request.signal?.addEventListener('abort', () => controller.close(), { once: true });
        } });
        return { ok: true, status: 200, headers: { 'content-type': 'text/event-stream' }, body };
      }
      const body = path === '/agent' ? [{ name: 'build', mode: 'primary' }]
        : path === '/provider' ? { all: [] }
        : { id: 'oc-legacy-thinking' };
      return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify(body)).body };
    },
  });
}

it.each([
  { name: 'applies the selected effort when the bound model has no description', effort: 'high', allowed: true },
  { name: 'requires literal effort before launching the native config', effort: '{env:FIXTURE_VALUE}', allowed: false },
])('$name', async ({ effort, allowed }) => {
  const input = materializeInput();
  const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(input);
  if (output.kind !== 'spawnEnv') throw new Error('Expected native launch configuration');
  const env = Object.fromEntries(output.env.flatMap(({ name, value }) => value === null ? [] : [[name, value]]));
  const ctx = createLegacyResponsesContext();
  const metadata = applyAcpConfigOptionIntentSessionMetadata({}, {
    v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: effort, updatedAt: 2,
  });
  const configuration = projectAgentSessionConfigurationFromMetadataSnapshot({
    metadata,
    model: { value: null, updatedAtMs: 1 },
    mode: { value: null, updatedAtMs: 1 },
    permissionIntent: { value: null, updatedAtMs: 1 },
  });
  const open = createOpenCodeServerRuntimeAssembly({
    ctx, env, directory: '/repo', happierSessionId: 'happy-unknown-effort', endpoint: { mode: 'managed-spawn' },
    request: {
      kind: 'create', sessionId: 'happy-unknown-effort', cwd: '/repo',
      providerBinding: { connectionId, model: input.binding.selection.model, materialization: { v: 1, kind: 'spawnEnv' } },
      configuration: {
        ...configuration,
        options: { ...configuration.options, opencodeCliGeneration: { value: 'stable', updatedAtMs: 1 } },
      },
    },
  });
  if (!allowed) {
    await expect(open.then(async ({ runtime }) => await runtime.dispose()))
      .rejects.toThrow('OpenCode Provider data cannot contain native config substitutions');
    expect(ctx.managedServices.supervise).not.toHaveBeenCalled();
    return;
  }
  const { runtime } = await open;
  try {
    const spec = vi.mocked(ctx.managedServices.supervise).mock.calls[0]?.[0];
    if (spec?.mode.kind !== 'spawn') throw new Error('Expected managed spawn');
    const config = JSON.parse(spec.mode.launch.env?.OPENCODE_CONFIG_CONTENT ?? '{}');
    expect(config.provider[input.prepared.adapterBindingKey!].models['vendor/model'].variants)
      .toEqual({ high: { reasoningEffort: 'high' } });
  } finally { await runtime.dispose(); }
});

describe('OpenRouter Responses routing on managed OpenCode V1', () => {
  it.each([
    { kind: 'create', modelSettings: undefined, expected: 'opened' },
    { kind: 'create', modelSettings: { requestRouting: {} }, expected: 'opened' },
    { kind: 'create', modelSettings: { requestRouting: { fallbackModelIds: [] } }, expected: 'opened' },
    { kind: 'resume', modelSettings: { requestRouting: {
      providerOrder: ['openai', 'azure'], fallbackModelIds: ['openai/gpt-4.1'],
    } }, expected: 'refused' },
  ] as const)('reports $expected from $kind with model settings $modelSettings', async ({ kind, modelSettings, expected }) => {
    const contribution = OPENROUTER_PROVIDER_CONTRIBUTION;
    const contributionKey = `happier.provider.${contribution.id}/${contribution.id}`;
    const endpoint = contribution.endpointTemplates.find(template => template.protocol === 'openai-responses');
    if (!endpoint?.requestRouting) throw new Error('Expected the OpenRouter Responses routing declaration');
    const [model] = parseOpenRouterModelCatalog({ data: [{
      id: 'openai/gpt-4.1-mini', name: 'OpenAI: GPT-4.1 Mini', context_length: 1047576,
      supported_parameters: ['tools'],
    }] }).models;
    if (!model) throw new Error('OpenRouter model missing from catalog');
    const connection = ProviderConnectionV1Schema.parse(JSON.parse(JSON.stringify({
      v: 1, id: connectionId, source: { kind: 'contribution', contributionKey },
      role: 'named', displayName: 'OpenRouter', displayNameMode: 'custom',
      createdAt: 1, updatedAt: 2, revision: 1,
      ...(modelSettings ? { modelSettings: { [model.id]: modelSettings } } : {}),
    })));
    const savedModelSettings = connection.modelSettings?.[model.id];
    const [transport] = contribution.credential.transports;
    const fixture = materializeInput();
    const materialization = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...fixture,
      binding: {
        ...fixture.binding, contributionKey,
        selection: { ...fixture.binding.selection, model },
        endpoint: {
          endpointTemplateId: endpoint.id, normalizedUrl: endpoint.baseUrl, protocol: endpoint.protocol, publicHeaders: {},
        },
        requestRoutingFormat: endpoint.requestRouting.format,
        ...(savedModelSettings ? { modelSettings: savedModelSettings } : {}),
        runtimeCredentialTransport: transport,
      },
      credential: { kind: 'apiKey', transport, value: 'fixture-provider-api-key' },
    });
    if (materialization.kind !== 'spawnEnv') throw new Error('Expected native launch configuration');
    const env = Object.fromEntries(materialization.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]]));
    const nativeRequests: string[] = [];
    const ctx = createLegacyResponsesContext(request => {
      nativeRequests.push(`${request.method} ${request.pathAndQuery.split('?')[0]}`);
    });
    const result = createOpenCodeServerRuntimeAssembly({
      ctx, env, directory: '/repo', happierSessionId: 'happy-legacy-routing', endpoint: { mode: 'managed-spawn' },
      request: {
        ...(kind === 'resume' ? { kind, providerSessionId: 'oc-legacy-thinking' } : { kind }),
        sessionId: 'happy-legacy-routing', cwd: '/repo',
        configuration: {
          ...projectAgentSessionConfigurationFromMetadataSnapshot({
            metadata: {}, model: { value: null, updatedAtMs: 1 }, mode: { value: null, updatedAtMs: 1 },
            permissionIntent: { value: null, updatedAtMs: 1 }, providerModelOptions: model.modelOptions,
          }),
          options: { opencodeCliGeneration: { value: 'stable', updatedAtMs: 1 } },
        },
        providerBinding: { connectionId, model, materialization: { v: 1, kind: 'spawnEnv' } },
      },
    });
    if (expected === 'refused') {
      await expect(result.then(async opened => {
        await opened.dispose();
        return 'opened';
      })).rejects.toMatchObject({ code: 'provider_model_config_option_unsupported' });
      expect(ctx.managedServices.supervise).not.toHaveBeenCalled();
      expect(nativeRequests).toEqual([]);
      return;
    }
    const opened = await result;
    try {
      expect(ctx.managedServices.supervise).toHaveBeenCalledOnce();
      expect(nativeRequests).toContain('POST /session');
    } finally {
      await opened.dispose();
    }
  });
});

describe('OpenCode Provider thinking selection across Session reopen', () => {
  it('keeps the declared effort tiers on Z.AI models that require thinking', () => {
    const source = mergeProviderCatalogV1({
      staticModels: ZAI_PROVIDER_CONTRIBUTION.catalog.staticModels,
      manualModels: [],
      probeState: { snapshot: null, staleProbeModels: [] },
    }).rows;
    for (const id of ['glm-5.4', 'glm-5.3', 'glm-5.3-flash']) {
      const forced = source.find(row => row.descriptor.id === id)!.descriptor;
      expect(readProviderReasoningEffortOption(forced)?.options?.map(option => option.value)).toEqual(['low', 'high', 'max']);
    }
  });

  it.each([
    {
      vendor: 'Z.AI',
      contribution: ZAI_PROVIDER_CONTRIBUTION,
      modelId: 'glm-5.2',
      endpointId: ZAI_PROVIDER_CONTRIBUTION.endpointTemplates.find(template => template.protocol === 'openai-chat')!.id,
      initialChoice: 'on', savedChoice: 'off',
      variants: { off: { thinking: { type: 'disabled' } }, on: { thinking: { type: 'enabled' } } },
      readModels: () => mergeProviderCatalogV1({
        staticModels: ZAI_PROVIDER_CONTRIBUTION.catalog.staticModels,
        manualModels: [],
        probeState: { snapshot: null, staleProbeModels: [] },
      }).rows,
    },
    {
      vendor: 'OpenRouter',
      contribution: OPENROUTER_PROVIDER_CONTRIBUTION,
      modelId: 'ricursiveai/ripple-65b-preview',
      endpointId: 'openrouter-openai-responses',
      initialChoice: 'off', savedChoice: 'on',
      variants: { off: { extraBody: { reasoning: { enabled: false } } }, on: { extraBody: { reasoning: { enabled: true } } } },
      readModels: () => mergeProviderCatalogV1({
        staticModels: [],
        manualModels: [],
        probeState: { staleProbeModels: [], snapshot: {
          stale: false,
          observedAt: 1,
          models: [...parseOpenRouterModelCatalog({ data: [{
            id: 'ricursiveai/ripple-65b-preview', canonical_slug: 'ricursiveai/ripple-65b-preview-20261104',
            name: 'Ricursive: Ripple 65B Preview', context_length: 131072,
            supported_parameters: ['reasoning', 'tools'], reasoning: { mandatory: false, default_enabled: false },
          }] }).models],
        } },
      }).rows,
    },
  ] as const)('carries the $vendor thinking choice to native OpenCode and restores it after reopen', async ({
    contribution, modelId, endpointId, initialChoice, savedChoice, variants, readModels,
  }) => {
    const support = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
    const endpoint = contribution.endpointTemplates.find(template => template.id === endpointId)!;
    const model = projectProviderModelReasoningForAgent(readModels().find(row => row.descriptor.id === modelId)!.descriptor, support, endpoint.protocol);
    expect(readProviderReasoningEffortOption(model)).toMatchObject({
      currentValue: initialChoice, options: [{ value: 'off', name: 'Off' }, { value: 'on', name: 'On' }],
    });
    expect(readProviderReasoningEffortOption(projectProviderModelReasoningForAgent(
      model, { supportsReasoningEffort: true }, endpoint.protocol,
    ))).toBeNull();
    expect(readProviderReasoningEffortOption(projectProviderModelReasoningForAgent(model, support, 'anthropic'))).toBeNull();

    const input = materializeInput();
    const [credentialTransport] = contribution.credential.transports;
    const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input,
      binding: {
        ...input.binding,
        selection: { ...input.binding.selection, model },
        contributionKey: `happier.provider.${contribution.id}/${contribution.id}`,
        endpoint: {
          endpointTemplateId: endpoint.id, normalizedUrl: endpoint.baseUrl, protocol: endpoint.protocol, publicHeaders: {},
        },
        runtimeCredentialTransport: credentialTransport,
      },
      credential: { kind: 'apiKey', transport: credentialTransport, value: 'fixture-provider-api-key' },
    });
    expect(inlineConfig(output)).toMatchObject({ provider: { [input.prepared.adapterBindingKey!]: { models: {
      [modelId]: { variants },
    } } } });

    if (output.kind !== 'spawnEnv') throw new Error('Expected native launch configuration');
    const env = Object.fromEntries(output.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]]));
    const modelRef = { providerID: input.prepared.adapterBindingKey!, id: model.id, variant: initialChoice };
    const configurationFor = (metadata: Record<string, unknown>) => {
      const configuration = projectAgentSessionConfigurationFromMetadataSnapshot({
        metadata, model: { value: null, updatedAtMs: 1 }, mode: { value: null, updatedAtMs: 1 },
        permissionIntent: { value: null, updatedAtMs: 1 }, providerModelOptions: model.modelOptions,
      });
      return { ...configuration, options: { ...configuration.options, opencodeCliGeneration: { value: 'v2', updatedAtMs: 1 } } };
    };
    const saved = applyAcpConfigOptionIntentSessionMetadata({}, {
      v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: savedChoice, updatedAt: 2,
    });
    for (const kind of ['create', 'resume'] as const) {
      // The new native process starts with its vendor default so replaying the saved choice matters.
      let nativeModel: unknown = modelRef;
      const usedModels: unknown[] = [];
      let nativeCreates = 0;
      let nativeEvents: ReadableStreamDefaultController<Uint8Array> | undefined;
      let readModels: AgentSessionModelsSource['read'] | undefined;
      const ctx = createContextFixture({
        managedServerBaseUrl: 'http://127.0.0.1:49199',
        managedServerRequest: async request => {
          const path = request.pathAndQuery.split('?')[0];
          if (path === '/api/event') {
            const body = new ReadableStream<Uint8Array>({ start(controller) {
              nativeEvents = controller;
              const event = { type: 'server.connected', location: { directory: '/repo' }, data: {} };
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
              request.signal?.addEventListener('abort', () => controller.close(), { once: true });
            } });
            return { ok: true, status: 200, headers: { 'content-type': 'text/event-stream' }, body };
          }
          let data: unknown = [];
          if (path === '/api/session' && request.method === 'POST') nativeCreates++;
          if (path === '/api/session' || path === '/api/session/oc-provider-session') {
            data = { id: 'oc-provider-session', model: nativeModel };
          }
          if (path === '/api/model') data = [{ ...modelRef, name: model.name, variants: [{ id: 'off' }, { id: 'on' }] }];
          if (path === '/api/plugin') data = [{ id: 'models-dev' }];
          if (path === '/api/provider') data = [{ id: modelRef.providerID }];
          if (path === '/api/session/oc-provider-session/model' && request.body) {
            nativeModel = JSON.parse(new TextDecoder().decode(request.body)).model;
          }
          if (path === '/api/session/oc-provider-session/prompt' && request.method === 'POST' && request.body) {
            expect(JSON.parse(new TextDecoder().decode(request.body))).toMatchObject({ text: 'Reply OK.' });
            usedModels.push(nativeModel);
            data = { id: `oc-thinking-input-${kind}` };
          }
          return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify({ data })).body };
        },
      });
      const assembly = await createOpenCodeServerRuntimeAssembly({
        ctx, env, directory: '/repo', happierSessionId: 'happy-provider', endpoint: { mode: 'managed-spawn' },
        models: { bind(source) { readModels = source.read; return { dispose() {} }; } },
        request: {
          ...(kind === 'resume' ? { kind, providerSessionId: 'oc-provider-session' } : { kind }),
          sessionId: 'happy-provider', cwd: '/repo',
          configuration: configurationFor(kind === 'resume' ? JSON.parse(JSON.stringify(saved)) : {}),
          providerBinding: { connectionId, model, materialization: { v: 1, kind: 'spawnEnv' } },
        },
      });
      try {
        if (kind === 'create') {
          if (!('updateConfiguration' in assembly.runtime) || !assembly.runtime.updateConfiguration) throw new Error('Session configuration unavailable');
          await expect(assembly.runtime.updateConfiguration(configurationFor(saved))).resolves.toMatchObject({ status: 'applied' });
        }
        await expect(assembly.runtime.send({
          inputIds: [kind], input: { text: 'Reply OK.' }, delivery: { kind: 'newTurn', turnId: kind },
        })).resolves.toMatchObject({ status: 'admitted' });
        expect(usedModels).toEqual([{ ...modelRef, variant: savedChoice }]);
        expect(nativeCreates).toBe(kind === 'create' ? 1 : 0);
        if (!nativeEvents) throw new Error('Missing OpenCode server event stream');
        const assistant = { type: 'message.updated', location: { directory: '/repo' }, data: { info: {
          id: `assistant-${kind}`, role: 'assistant', sessionID: 'oc-provider-session',
          parentID: `oc-thinking-input-${kind}`, providerID: modelRef.providerID, modelID: modelRef.id,
          time: { created: Date.now() },
        } } };
        nativeEvents.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(assistant)}\n\n`));
        await vi.waitFor(() => expect(readModels?.()).toMatchObject({
          currentModelId: model.id,
          currentReasoningEffort: { providerConnectionId: connectionId, modelId: model.id, value: savedChoice },
        }));
      } finally {
        await assembly.runtime.dispose();
      }
    }
  });

  it('refuses an explicit OpenRouter Responses switch on managed OpenCode V1, including a saved choice at reopen', async () => {
    const [model] = parseOpenRouterModelCatalog({ data: [{
      id: 'ricursiveai/ripple-65b-preview', name: 'Ricursive: Ripple 65B Preview', context_length: 131072,
      supported_parameters: ['reasoning', 'tools'], reasoning: { mandatory: false, default_enabled: false },
    }] }).models;
    if (!model) throw new Error('OpenRouter model missing from catalog');
    const fixture = materializeInput();
    const contribution = OPENROUTER_PROVIDER_CONTRIBUTION;
    const [transport] = contribution.credential.transports;
    const endpoint = contribution.endpointTemplates.find(template => template.protocol === 'openai-responses')!;
    const materialization = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...fixture,
      binding: {
        ...fixture.binding,
        contributionKey: `happier.provider.${contribution.id}/${contribution.id}`,
        selection: { ...fixture.binding.selection, model },
        endpoint: {
          endpointTemplateId: endpoint.id, normalizedUrl: endpoint.baseUrl, protocol: endpoint.protocol, publicHeaders: {},
        },
        runtimeCredentialTransport: transport,
      },
      credential: { kind: 'apiKey', transport, value: 'fixture-provider-api-key' },
    });
    if (materialization.kind !== 'spawnEnv') throw new Error('Expected native launch configuration');
    const env = Object.fromEntries(materialization.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]]));
    const configurationFor = (metadata: Record<string, unknown>) => {
      const configuration = projectAgentSessionConfigurationFromMetadataSnapshot({
        metadata, model: { value: null, updatedAtMs: 1 }, mode: { value: null, updatedAtMs: 1 },
        permissionIntent: { value: null, updatedAtMs: 1 }, providerModelOptions: model.modelOptions,
      });
      return { ...configuration, options: { ...configuration.options, opencodeCliGeneration: { value: 'stable', updatedAtMs: 1 } } };
    };
    const saved = applyAcpConfigOptionIntentSessionMetadata({}, {
      v: 1, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, value: 'on', updatedAt: 2,
    });
    const ctx = createLegacyResponsesContext();
    const open = async (kind: 'create' | 'resume', configuration: ReturnType<typeof configurationFor>) =>
      createOpenCodeServerRuntimeAssembly({
        ctx, env, directory: '/repo', happierSessionId: 'happy-legacy-thinking', endpoint: { mode: 'managed-spawn' },
        request: {
          ...(kind === 'resume' ? { kind, providerSessionId: 'oc-legacy-thinking' } : { kind }),
          sessionId: 'happy-legacy-thinking', cwd: '/repo', configuration,
          providerBinding: { connectionId, model, materialization: { v: 1, kind: 'spawnEnv' } },
        },
      });
    const assembly = await open('create', configurationFor({}));
    try {
      if (!assembly.runtime.updateConfiguration) throw new Error('Session configuration unavailable');
      await expect(assembly.runtime.updateConfiguration(configurationFor(saved))).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'provider_model_config_option_unsupported' },
      });
    } finally {
      await assembly.dispose();
    }
    await expect(open('resume', configurationFor(JSON.parse(JSON.stringify(saved)))).then(async reopened => {
      await reopened.dispose();
      return 'opened';
    })).rejects.toMatchObject({ code: 'provider_model_config_option_unsupported' });
  });
});
