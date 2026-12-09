import {
  buildProviderReasoningModelOptions,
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

function ownDataProperty(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Provider catalog response must be an object');
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
    throw new TypeError(`Provider catalog response is missing ${key}`);
  }
  return descriptor.value;
}

function boundedArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value;
}

function optionalOwnString(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Provider model row must be an object');
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  if (!descriptor.enumerable || !('value' in descriptor) || typeof descriptor.value !== 'string') {
    throw new TypeError(`Provider model ${key} must be a string`);
  }
  return descriptor.value;
}

function requiredOwnString(value: unknown, key: string): string {
  const output = optionalOwnString(value, key);
  if (output === undefined) throw new TypeError(`Provider model is missing ${key}`);
  return output;
}

function optionalOwnValue(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && 'value' in descriptor ? descriptor.value : undefined;
}

export const parseLmStudioModels: ProviderCatalogParser = (input) => {
  const rows = boundedArray(ownDataProperty(input, 'models'), 'LM Studio model list');
  const loadStates: Array<{ modelId: string; loadState: ProviderCatalogParsedModelLoadState['loadState'] }> = [];
  const models = rows.flatMap((row) => {
    const type = optionalOwnString(row, 'type');
    // The native list also inventories embedding and decision models, which
    // use APIs distinct from these chat, Messages and Responses endpoints.
    if (type === 'embedding' || type === 'decision') return [];
    if (type !== undefined && type !== 'llm') throw new TypeError('Unrecognized LM Studio model type');
    const id = requiredOwnString(row, 'key');
    const name = optionalOwnString(row, 'display_name');
    const contextWindow = optionalOwnValue(row, 'max_context_length');
    const capabilities = optionalOwnValue(row, 'capabilities');
    const trainedForToolUse = optionalOwnValue(capabilities, 'trained_for_tool_use') === true;
    const reasoning = optionalOwnValue(capabilities, 'reasoning');
    const allowed = optionalOwnValue(reasoning, 'allowed_options');
    const defaultEffort = optionalOwnValue(reasoning, 'default');
    const modelOptions = buildProviderReasoningModelOptions({
      supportedLevels: Array.isArray(allowed) ? PROVIDER_REASONING_EFFORT_LEVELS_V1.filter(level => allowed.includes(level)) : [],
      defaultEffort: PROVIDER_REASONING_EFFORT_LEVELS_V1.find(level => level === defaultEffort) ?? null,
    });
    const loadedInstancesDescriptor = typeof row === 'object' && row !== null
      ? Object.getOwnPropertyDescriptor(row, 'loaded_instances')
      : undefined;
    if (loadedInstancesDescriptor) {
      if (!loadedInstancesDescriptor.enumerable || !('value' in loadedInstancesDescriptor)
        || !Array.isArray(loadedInstancesDescriptor.value)) {
        throw new TypeError('LM Studio loaded_instances must be an array');
      }
      loadStates.push({
        modelId: id,
        loadState: loadedInstancesDescriptor.value.length > 0 ? 'loaded' : 'unloaded',
      });
    }
    return [{
      id,
      ...(name === undefined ? {} : { name }),
      ...(typeof contextWindow === 'number' && Number.isSafeInteger(contextWindow) && contextWindow > 0
        ? { contextWindowTokens: contextWindow } : {}),
      ...(trainedForToolUse || modelOptions.length > 0 ? { capabilities: {
        ...(trainedForToolUse ? { toolRoundTrips: 'supported' as const } : {}),
        ...(modelOptions.length ? { reasoningControls: 'supported' as const } : {}),
      } } : {}),
      ...(modelOptions.length ? { modelOptions } : {}),
    }];
  });
  return { models, loadStates };
}
