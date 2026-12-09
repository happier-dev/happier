import type { ProviderContribution } from '@happier-dev/plugin-sdk/providers';

const origin = 'https://ai-gateway.kilo.ai';

export const KILO_GATEWAY_PROVIDER_CONTRIBUTION = {
  v: 1,
  id: 'kilo-gateway',
  name: 'Kilo Gateway',
  websiteUrl: 'https://kilo.ai/docs/gateway',
  kind: 'aggregator',
  endpointTemplates: [{
    id: 'kilo-gateway-chat',
    protocol: 'openai-chat',
    baseUrl: `${origin}/api/v1`,
    addressConstraint: { origin, pathSegments: ['api', 'v1'] },
    publicHeaderHints: {
      'x-kilocode-mode': 'Kilo mode used by automatic model routing.',
      'x-kilocode-organizationid': 'Kilo organization to bill. The connection key must belong to a member.',
    },
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'supported',
      statefulResponses: 'unsupported',
      reasoningControls: 'unknown',
    },
  }],
  credential: {
    kind: 'apiKey',
    slotId: 'apiKey',
    required: false,
    keyUrl: 'https://kilo.ai/docs/getting-started/setup-authentication',
    authorityDescription: 'Anonymous requests can use eligible free models. A Kilo key enables paid requests billed to the account or the selected organization.',
    transports: [{
      id: 'kilo-gateway-http-bearer',
      protocols: ['openai-chat'],
      uses: ['runtime', 'probe'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
    }],
  },
  catalog: {
    source: 'probe',
    manualModelPolicy: 'allowed',
    probes: [{
      endpointTemplateId: 'kilo-gateway-chat', path: '/api/v1/models', parser: 'openai-models',
      pathWhenPublicHeader: { header: 'x-kilocode-organizationid', prefix: '/api/v1/organizations', suffix: '/models' },
    }],
  },
  quotaTelemetry: { errorFields: { '402': ['message', 'code'], '429': ['message', 'code'] } },
} satisfies ProviderContribution;
