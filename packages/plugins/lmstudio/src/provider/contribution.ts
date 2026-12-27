import {
  buildProviderReasoningModelOptions,
  providerCatalogFields,
  PROVIDER_REASONING_EFFORT_LEVELS_V1,
  type ProviderContribution as ProviderContributionV1,
  type ProviderCatalogParser,
  type ProviderCatalogParsedModelLoadState,
} from '@happier-dev/plugin-sdk/providers';

const LMSTUDIO_LOCAL_ORIGINS = [
  'http://127.0.0.1:1234',
  'http://localhost:1234',
] satisfies string[];

const LMSTUDIO_OPENAI_BASE_URLS = LMSTUDIO_LOCAL_ORIGINS.map((origin) => `${origin}/v1`);

export const LMSTUDIO_PROVIDER_CONTRIBUTION = {
  v: 1,
  id: 'lmstudio',
  name: 'LM Studio',
  websiteUrl: 'https://lmstudio.ai',
  kind: 'local',
  endpointTemplates: [
    {
      id: 'lmstudio-openai-responses',
      protocol: 'openai-responses',
      localUrlCandidates: LMSTUDIO_OPENAI_BASE_URLS,
      capabilities: {
        streaming: 'supported',
        toolRoundTrips: 'supported',
        statefulResponses: 'supported',
        reasoningControls: 'supported',
      },
    },
    {
      id: 'lmstudio-openai-chat',
      protocol: 'openai-chat',
      localUrlCandidates: LMSTUDIO_OPENAI_BASE_URLS,
      capabilities: {
        streaming: 'supported',
        toolRoundTrips: 'supported',
        statefulResponses: 'unknown',
        reasoningControls: 'unknown',
      },
    },
    {
      id: 'lmstudio-anthropic',
      protocol: 'anthropic',
      localUrlCandidates: LMSTUDIO_LOCAL_ORIGINS,
      capabilities: {
        streaming: 'supported',
        toolRoundTrips: 'supported',
        statefulResponses: 'unknown',
        reasoningControls: 'supported',
      },
    },
  ],
  credential: {
    kind: 'apiKey',
    slotId: 'apiKey',
    required: false,
    keyUrl: 'https://lmstudio.ai/docs/app/api/tools/auth',
    transports: [{
      id: 'lmstudio-http-bearer',
      protocols: ['openai-chat', 'openai-responses', 'anthropic'],
      uses: ['probe', 'runtime', 'management'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
    }],
  },
  catalog: {
    source: 'probe',
    manualModelPolicy: 'allowed',
    probes: [
      { endpointTemplateId: 'lmstudio-openai-responses', path: '/api/v1/models', parser: 'lmstudio-native-models', reportsModelLoadState: true },
      { endpointTemplateId: 'lmstudio-openai-responses', path: '/v1/models', parser: 'openai-models' },
    ],
  },
  modelLoad: {
    endpointTemplateId: 'lmstudio-openai-responses',
    path: '/api/v1/models/load',
    unloadPath: '/api/v1/models/unload',
    request: 'json-model-id-v1',
    confirmation: 'refresh-catalog-load-state',
    preflightPolicy: 'advisory',
  },
  discovery: {
    v: 1,
    listener: {
      executableBasenames: ['llmster'],
      defaultPorts: [1234],
      localJsonPortSource: {
        relativePath: '.lmstudio/.internal/http-server-config.json',
      },
    },
    availabilityProbe: {
      endpointTemplateId: 'lmstudio-openai-responses',
      path: '/api/v1/models',
      parser: 'lmstudio-native-models',
      reportsModelLoadState: true,
    },
    installedCheck: { lookupNames: ['lms'] },
    presenceCheck: {
      lookupNames: ['lms'],
      fixedArgs: ['daemon', 'status', '--json'],
      parser: 'lms-status-json',
    },
  },
} satisfies ProviderContributionV1;

export const parseLmStudioModels: ProviderCatalogParser = (input) => {
  const rows = providerCatalogFields.array(providerCatalogFields.requiredData(input, 'models'), 'LM Studio model list');
  const loadStates: ProviderCatalogParsedModelLoadState[] = [];
  const models = rows.flatMap((row) => {
    const type = providerCatalogFields.optionalString(row, 'type');
    // The native list also inventories embedding and decision models, which
    // use APIs distinct from these chat, Messages and Responses endpoints.
    if (type === 'embedding' || type === 'decision') return [];
    if (type !== undefined && type !== 'llm') throw new TypeError('Unrecognized LM Studio model type');
    const id = providerCatalogFields.requiredString(row, 'key');
    const name = providerCatalogFields.optionalString(row, 'display_name');
    const capabilities = providerCatalogFields.optionalData(row, 'capabilities');
    const trainedForToolUse = providerCatalogFields.optionalData(capabilities, 'trained_for_tool_use') === true;
    const vision = providerCatalogFields.optionalData(capabilities, 'vision');
    const imageInput = typeof vision !== 'boolean' ? undefined : vision ? 'supported' as const : 'unsupported' as const;
    const reasoning = providerCatalogFields.optionalData(capabilities, 'reasoning');
    const allowed = providerCatalogFields.optionalData(reasoning, 'allowed_options');
    const defaultEffort = providerCatalogFields.optionalData(reasoning, 'default');
    const modelOptions = buildProviderReasoningModelOptions({
      supportedLevels: Array.isArray(allowed) ? PROVIDER_REASONING_EFFORT_LEVELS_V1.filter(level => allowed.includes(level)) : [],
      defaultEffort: PROVIDER_REASONING_EFFORT_LEVELS_V1.find(level => level === defaultEffort) ?? null,
    });
    const loadedInstancesDescriptor = typeof row === 'object' && row !== null
      ? Object.getOwnPropertyDescriptor(row, 'loaded_instances')
      : undefined;
    let instances: readonly unknown[] = [];
    if (loadedInstancesDescriptor) {
      if (!loadedInstancesDescriptor.enumerable || !('value' in loadedInstancesDescriptor)
        || !Array.isArray(loadedInstancesDescriptor.value)) {
        throw new TypeError('LM Studio loaded_instances must be an array');
      }
      instances = loadedInstancesDescriptor.value;
    }
    const instanceRoutes = instances.flatMap((instance) => {
      const instanceId = providerCatalogFields.optionalString(instance, 'id');
      if (instanceId === undefined) return [];
      const config = providerCatalogFields.optionalData(instance, 'config');
      return [{ id: instanceId, contextWindowTokens: providerCatalogFields.contextWindowTokens(config, 'context_length') }];
    });
    const defaultInstance = instanceRoutes.find((route) => route.id === id);
    if (loadedInstancesDescriptor) {
      loadStates.push({
        modelId: id,
        loadState: instances.length > 0 ? 'loaded' : 'unloaded',
        ...(defaultInstance ? { loadedInstance: true } : {}),
      });
    }
    const contextWindow = defaultInstance?.contextWindowTokens
      ?? providerCatalogFields.contextWindowTokens(row, 'max_context_length');
    const modelMetadata = {
      ...(trainedForToolUse || modelOptions.length > 0 || imageInput ? { capabilities: {
        ...(imageInput ? { imageInput } : {}),
        ...(trainedForToolUse ? { toolRoundTrips: 'supported' as const } : {}),
        ...(modelOptions.length ? { reasoningControls: 'supported' as const } : {}),
      } } : {}),
      ...(modelOptions.length ? { modelOptions } : {}),
    };
    const customRoutes = instanceRoutes.filter((route) => route.id !== id).map((route) => {
      loadStates.push({ modelId: route.id, loadState: 'loaded', loadedInstance: true });
      return {
        ...modelMetadata,
        id: route.id,
        ...(route.contextWindowTokens === undefined ? {} : { contextWindowTokens: route.contextWindowTokens }),
      };
    });
    return [{
      ...modelMetadata,
      id,
      ...(name === undefined ? {} : { name }),
      ...(contextWindow === undefined ? {} : { contextWindowTokens: contextWindow }),
    }, ...customRoutes];
  });
  return { models, loadStates };
}
