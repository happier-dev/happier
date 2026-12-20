import { buildProviderReasoningModelOptions, type ProviderContribution } from '@happier-dev/plugin-sdk/providers';

const alwaysThinking = {
  capabilities: { reasoningControls: 'supported' as const },
  modelOptions: [...buildProviderReasoningModelOptions({ supportedLevels: ['low', 'high', 'max'], defaultEffort: 'max' })],
};

const toggleableThinking = {
  capabilities: { reasoningControls: 'supported' as const },
  thinkingControl: 'thinking-type' as const,
  modelOptions: [...buildProviderReasoningModelOptions({ supportedLevels: ['off', 'on'], defaultEffort: 'on' })],
};

export const ZAI_PROVIDER_CONTRIBUTION = {
  v: 1,
  id: 'zai',
  name: 'Z.AI',
  websiteUrl: 'https://z.ai',
  kind: 'frontier',
  endpointTemplates: [
    {
      id: 'zai-anthropic',
      protocol: 'anthropic',
      baseUrl: 'https://api.z.ai/api/anthropic',
      capabilities: {
        streaming: 'supported',
        toolRoundTrips: 'supported',
        statefulResponses: 'unknown',
        reasoningControls: 'unknown',
      },
    },
    {
      id: 'zai-openai-chat',
      protocol: 'openai-chat',
      baseUrl: 'https://api.z.ai/api/coding/paas/v4',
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
    required: true,
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
    transports: [{
      id: 'zai-http-bearer',
      protocols: ['anthropic', 'openai-chat'],
      uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
    }, {
      id: 'zai-usage-authorization',
      protocols: ['anthropic'],
      uses: ['probe'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'raw' },
    }],
  },
  usageSources: [{ id: 'coding-plan-quota', endpointTemplateId: 'zai-anthropic',
    path: '/api/monitor/usage/quota/limit', parser: 'zai-coding-plan-quota' }],
  catalog: {
    source: 'static',
    manualModelPolicy: 'allowed',
    staticModels: [
      { id: 'glm-5.4', name: 'GLM-5.4', ...alwaysThinking, contextWindowTokens: 1_000_000, upstreamRef: { vendor: 'zai', vendorModelId: 'glm-5.4' } },
      { id: 'glm-5.3', name: 'GLM-5.3', ...alwaysThinking, contextWindowTokens: 1_000_000, upstreamRef: { vendor: 'zai', vendorModelId: 'glm-5.3' } },
      { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', ...alwaysThinking, contextWindowTokens: 1_000_000, upstreamRef: { vendor: 'zai', vendorModelId: 'glm-5.3-flash' } },
      { id: 'glm-5.2', name: 'GLM-5.2', ...toggleableThinking, upstreamRef: { vendor: 'zai', vendorModelId: 'glm-5.2' } },
      { id: 'glm-5-turbo', name: 'GLM-5 Turbo', upstreamRef: { vendor: 'zai', vendorModelId: 'glm-5-turbo' } },
      { id: 'glm-4.7', name: 'GLM-4.7', ...toggleableThinking, upstreamRef: { vendor: 'zai', vendorModelId: 'glm-4.7' } },
    ],
  },
  legacyProfileMigrations: [{
    sourceProfileId: 'zai',
    descriptorRevision: 1,
    implicitModelAliasReplacements: [],
    credentialBinding: { legacyEnvVarName: 'Z_AI_AUTH_TOKEN', credentialSlotId: 'apiKey' },
    primaryModel: {
      agentTargetKey: 'agent:claude', legacyEnvVarName: 'ANTHROPIC_MODEL',
      legacyProcessEnvAlias: 'Z_AI_MODEL', defaultModelId: 'GLM-4.6',
    },
    migratedEnvironmentVariables: [
      { name: 'ANTHROPIC_BASE_URL', value: '${Z_AI_BASE_URL:-https://api.z.ai/api/anthropic}' },
      { name: 'ANTHROPIC_AUTH_TOKEN', value: '${Z_AI_AUTH_TOKEN}' },
      { name: 'ANTHROPIC_MODEL', value: '${Z_AI_MODEL:-GLM-4.6}' },
    ],
    retainedEnvironmentVariables: [
      { name: 'API_TIMEOUT_MS', value: '${Z_AI_API_TIMEOUT_MS:-3000000}' },
      { name: 'ANTHROPIC_DEFAULT_OPUS_MODEL', value: '${Z_AI_OPUS_MODEL:-GLM-4.6}' },
      { name: 'ANTHROPIC_DEFAULT_SONNET_MODEL', value: '${Z_AI_SONNET_MODEL:-GLM-4.6}' },
      { name: 'ANTHROPIC_DEFAULT_HAIKU_MODEL', value: '${Z_AI_HAIKU_MODEL:-GLM-4.5-Air}' },
    ],
  }],
} satisfies ProviderContribution;
