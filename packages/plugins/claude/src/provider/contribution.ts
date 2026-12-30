import type { ProviderContribution } from '@happier-dev/plugin-sdk/providers';

import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } from '../connectedAccounts/service.js';
import { ANTHROPIC_STATIC_MODELS } from './catalog.js';

const anthropicOrigin = 'https://api.anthropic.com';
const anthropicProvider = { pluginId: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: 'anthropic' } as const;
const anthropicEndpointId = 'anthropic';
const connectedKeyPurpose = 'model-inference';

export const ANTHROPIC_PROVIDER_CONTRIBUTION: ProviderContribution = {
  v: 1,
  id: anthropicProvider.localId,
  name: 'Anthropic',
  websiteUrl: 'https://www.anthropic.com',
  kind: 'frontier',
  quotaTelemetry: {
    headers: ['anthropic-ratelimit-*', 'anthropic-priority-*', 'retry-after'],
    errorFields: { rate_limit_error: ['message'] },
  },
  endpointTemplates: [{
    id: anthropicEndpointId,
    protocol: 'anthropic',
    baseUrl: `${anthropicOrigin}/`,
    publicHeaders: { 'anthropic-version': '2023-06-01' },
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'supported',
      statefulResponses: 'unknown',
      reasoningControls: 'supported',
    },
  }],
  connectedAccounts: [{
    purpose: connectedKeyPurpose,
    service: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE.localId,
    required: false,
    credentialKinds: ['token'],
    materializationKinds: ['httpHeaders'],
    endpointTemplateIds: [anthropicEndpointId],
    catalogObservation: { provider: anthropicProvider },
  }],
  requestAuthUses: [{
    purpose: connectedKeyPurpose,
    materialization: { kind: 'httpHeaders', origin: anthropicOrigin, headerNames: ['x-api-key'] },
  }],
  credential: {
    kind: 'apiKey',
    slotId: 'apiKey',
    required: true,
    keyUrl: 'https://console.anthropic.com/settings/keys',
    transports: [{
      id: 'anthropic-x-api-key',
      protocols: ['anthropic'],
      uses: ['probe', 'runtime'],
      destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
    }],
  },
  catalog: {
    source: 'static+probe',
    manualModelPolicy: 'allowed',
    membershipPolicy: 'probe-authoritative',
    staticModels: ANTHROPIC_STATIC_MODELS.map(({ modelOptions, ...model }) => ({
      ...model,
      ...(modelOptions ? { modelOptions: modelOptions.map(({ options, overridesWhenOn, ...option }) => ({
        ...option,
        ...(options ? { options: [...options] } : {}),
        ...(overridesWhenOn ? { overridesWhenOn: { ...overridesWhenOn, optionIds: [...overridesWhenOn.optionIds] } } : {}),
      })) } : {}),
    })),
    probes: [{
      endpointTemplateId: anthropicEndpointId,
      path: '/v1/models?limit=1000',
      parser: 'claude-models',
    }],
  },
};
