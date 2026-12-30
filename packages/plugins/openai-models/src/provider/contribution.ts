import type { ProviderContribution as ProviderContributionV1 } from '@happier-dev/plugin-sdk/providers';

import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

export const OPENAI_PROVIDER_IDENTITY = { pluginId: 'happier.provider.openai', localId: 'openai' } as const;

const OPENAI_ORIGIN = 'https://api.openai.com';
const OPENAI_BASE_URL = `${OPENAI_ORIGIN}/v1`;
const OPENAI_CHAT_ENDPOINT = 'openai-chat';
const OPENAI_RESPONSES_ENDPOINT = 'openai-responses';
const OPENAI_MODEL_INFERENCE_PURPOSE = 'model-inference';

export const OPENAI_PROVIDER_CONTRIBUTION = {
  v: 1,
  id: OPENAI_PROVIDER_IDENTITY.localId,
  name: 'OpenAI',
  websiteUrl: 'https://openai.com',
  kind: 'frontier',
  quotaTelemetry: {
    headers: ['x-ratelimit-*', 'retry-after'],
    errorFields: { rate_limit_exceeded: ['message'], insufficient_quota: ['message'] },
  },
  endpointTemplates: [
    {
      id: OPENAI_CHAT_ENDPOINT, protocol: 'openai-chat', baseUrl: OPENAI_BASE_URL,
      capabilities: {
        streaming: 'supported', toolRoundTrips: 'supported',
        statefulResponses: 'unknown', reasoningControls: 'supported',
      },
    },
    {
      id: OPENAI_RESPONSES_ENDPOINT, protocol: 'openai-responses', baseUrl: OPENAI_BASE_URL,
      capabilities: {
        streaming: 'supported', toolRoundTrips: 'supported',
        statefulResponses: 'supported', reasoningControls: 'supported',
      },
    },
  ],
  connectedAccounts: [{
    purpose: OPENAI_MODEL_INFERENCE_PURPOSE,
    service: OPENAI_CONNECTED_ACCOUNT_SERVICE,
    required: false,
    credentialKinds: ['token'],
    materializationKinds: ['httpHeaders'],
    endpointTemplateIds: [OPENAI_CHAT_ENDPOINT, OPENAI_RESPONSES_ENDPOINT],
    catalogObservation: { provider: OPENAI_PROVIDER_IDENTITY },
  }],
  requestAuthUses: [{
    purpose: OPENAI_MODEL_INFERENCE_PURPOSE,
    materialization: { kind: 'httpHeaders', origin: OPENAI_ORIGIN, headerNames: ['authorization'] },
  }],
  credential: {
    kind: 'apiKey', slotId: 'apiKey', required: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    transports: [{
      id: 'openai-http-bearer', protocols: ['openai-chat', 'openai-responses'],
      uses: ['probe', 'runtime'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
    }],
  },
  catalog: {
    source: 'probe', manualModelPolicy: 'allowed',
    probes: [{ endpointTemplateId: OPENAI_RESPONSES_ENDPOINT, path: '/v1/models', parser: 'openai-models' }],
  },
  legacyProfileMigrations: [{
    sourceProfileId: 'openai',
    descriptorRevision: 1,
    implicitModelAliasReplacements: [],
    credentialBinding: { legacyEnvVarName: 'OPENAI_API_KEY', credentialSlotId: 'apiKey' },
    primaryModel: { agentTargetKey: 'agent:codex', legacyEnvVarName: 'OPENAI_MODEL', defaultModelId: 'gpt-5-codex-high' },
    migratedEnvironmentVariables: [
      { name: 'OPENAI_BASE_URL', value: 'https://api.openai.com/v1' },
      { name: 'OPENAI_MODEL', value: 'gpt-5-codex-high' },
    ],
    retainedEnvironmentVariables: [
      { name: 'OPENAI_API_TIMEOUT_MS', value: '600000' },
      { name: 'OPENAI_SMALL_FAST_MODEL', value: 'gpt-5-codex-low' },
      { name: 'API_TIMEOUT_MS', value: '600000' },
      { name: 'CODEX_SMALL_FAST_MODEL', value: 'gpt-5-codex-low' },
    ],
  }],
} satisfies ProviderContributionV1;
