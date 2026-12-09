import type { ProviderContribution } from '@happier-dev/plugin-sdk/providers';

const publicHeaders = {
  'cf-aig-collect-log': 'false',
  'cf-aig-no-wholesale': 'true',
  'cf-aig-skip-cache': 'true',
};
const publicHeaderHints = {
  'cf-aig-collect-log': 'False suppresses stored gateway logs; upstream retention and exports are separate.',
  'cf-aig-no-wholesale': 'True prevents third-party prepaid credit fallback.',
  'cf-aig-skip-cache': 'True bypasses response caching; upstream prompt caching is separate.',
};
const accountAddress = {
  origin: 'https://api.cloudflare.com',
  pathSegments: ['client', 'v4', 'accounts', null, 'ai', 'v1'],
};
const accountGatewayHeaders = {
  requiredPublicHeaders: ['cf-aig-gateway-id'],
  publicHeaders,
  publicHeaderHints: {
    ...publicHeaderHints,
    'cf-aig-gateway-id': 'Select the Cloudflare gateway for account requests.',
  },
};
const accountBearer = { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } as const;
const quotaTelemetry = { headers: ['anthropic-ratelimit-*', 'anthropic-priority-*', 'x-ratelimit-*', 'retry-after'] };

export const CLOUDFLARE_AI_GATEWAY_PROVIDER_CONTRIBUTION = {
  v: 1,
  id: 'cloudflare-ai-gateway',
  name: 'Cloudflare AI Gateway',
  websiteUrl: 'https://developers.cloudflare.com/ai-gateway/',
  kind: 'aggregator',
  quotaTelemetry,
  endpointTemplates: [{
    id: 'cloudflare-anthropic',
    protocol: 'anthropic',
    requiresEndpointOverride: true,
    addressConstraint: {
      origin: 'https://gateway.ai.cloudflare.com',
      pathSegments: ['v1', null, null, 'anthropic'],
    },
    modelIdPattern: '^claude-[^/\\s]+$',
    publicHeaders,
    publicHeaderHints,
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'unknown',
      statefulResponses: 'unsupported',
      reasoningControls: 'unknown',
    },
  }, {
    id: 'cloudflare-responses',
    protocol: 'openai-responses',
    requiresEndpointOverride: true,
    addressConstraint: {
      origin: 'https://gateway.ai.cloudflare.com',
      pathSegments: ['v1', null, null, 'openai'],
    },
    modelIdPattern: '^(?!claude-)[^/\\s]+$',
    publicHeaders,
    publicHeaderHints,
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'unknown',
      statefulResponses: 'unknown',
      reasoningControls: 'unknown',
    },
  }, {
    id: 'cloudflare-chat',
    protocol: 'openai-chat',
    requiresEndpointOverride: true,
    addressConstraint: accountAddress,
    modelIdPattern: '^[^/\\s]+/[^\\s]+$',
    ...accountGatewayHeaders,
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'unknown',
      statefulResponses: 'unsupported',
      reasoningControls: 'unknown',
    },
  }],
  credential: {
    kind: 'apiKey',
    slotId: 'apiKey',
    required: true,
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    authorityDescription: 'AI Gateway Run tokens are account-wide: they can use every gateway in that Cloudflare account, including stored BYOK credentials. Claude pass-through also requires your own Anthropic API key. Account Chat requires Workers AI Read; a token for all endpoint families needs both permissions.',
    transports: [{
      id: 'cloudflare-anthropic-gateway',
      protocols: ['anthropic'],
      uses: ['probe', 'runtime'],
      destination: { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' },
      additionalCredentials: [{
        slotId: 'anthropicApiKey',
        label: 'Anthropic API key',
        destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
      }],
    }, {
      id: 'cloudflare-responses-gateway',
      protocols: ['openai-responses'],
      uses: ['probe', 'runtime'],
      destination: { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' },
    }, {
      id: 'cloudflare-chat-account',
      protocols: ['openai-chat'],
      uses: ['probe', 'runtime'],
      destination: accountBearer,
    }],
  },
  catalog: { source: 'manual', manualModelPolicy: 'allowed' },
} satisfies ProviderContribution;

const accountRoutingEndpoint = {
  requiresEndpointOverride: true,
  addressConstraint: accountAddress,
  ...accountGatewayHeaders,
  capabilities: {
    streaming: 'supported', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown',
  },
} as const;

export const CLOUDFLARE_AI_GATEWAY_ACCOUNT_PROVIDER_CONTRIBUTION = {
  v: 1,
  id: 'cloudflare-ai-gateway-account',
  name: 'Cloudflare AI Gateway (Account)',
  websiteUrl: 'https://developers.cloudflare.com/ai-gateway/usage/rest-api/',
  kind: 'aggregator',
  quotaTelemetry,
  endpointTemplates: [{
    ...accountRoutingEndpoint,
    id: 'cloudflare-account-responses',
    protocol: 'openai-responses',
    modelIdPattern: '^(?!dynamic/)[^/\\s]+/[^\\s]+$',
  }, {
    ...accountRoutingEndpoint,
    id: 'cloudflare-account-messages',
    protocol: 'anthropic',
    modelIdPattern: '^(?!(?:@cf|dynamic)/)[^/\\s]+/[^\\s]+$',
  }],
  credential: {
    kind: 'apiKey',
    slotId: 'apiKey',
    required: true,
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    authorityDescription: 'Uses an account API token with Workers AI Read permission. Third-party requests use Unified Billing.',
    transports: [{
      id: 'cloudflare-account-bearer',
      protocols: ['openai-responses', 'anthropic'],
      uses: ['runtime'],
      destination: accountBearer,
    }],
  },
  catalog: { source: 'manual', manualModelPolicy: 'allowed' },
} satisfies ProviderContribution;

// Cloudflare's Account Chat and native OpenRouter Chat have different endpoint
// and credential contracts. Provider contributions admit one endpoint per protocol.
export const CLOUDFLARE_AI_GATEWAY_OPENROUTER_PROVIDER_CONTRIBUTION = {
  v: 1,
  id: 'cloudflare-ai-gateway-openrouter',
  name: 'Cloudflare AI Gateway (OpenRouter)',
  websiteUrl: 'https://developers.cloudflare.com/ai-gateway/usage/providers/openrouter/',
  kind: 'aggregator',
  endpointTemplates: [{
    id: 'cloudflare-openrouter-chat',
    protocol: 'openai-chat',
    requiresEndpointOverride: true,
    addressConstraint: {
      origin: 'https://gateway.ai.cloudflare.com',
      pathSegments: ['v1', null, null, 'openrouter'],
    },
    modelIdPattern: '^[^/\\s]+/[^\\s]+$',
    publicHeaders,
    publicHeaderHints,
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'unknown',
      statefulResponses: 'unsupported',
      reasoningControls: 'unknown',
    },
  }],
  credential: {
    kind: 'apiKey',
    slotId: 'apiKey',
    required: true,
    keyUrl: 'https://openrouter.ai/keys',
    authorityDescription: 'Supply an OpenRouter API key and a Cloudflare AI Gateway Run token. The Run token can use every gateway in its Cloudflare account.',
    transports: [{
      id: 'cloudflare-openrouter-bearer',
      protocols: ['openai-chat'],
      uses: ['probe', 'runtime'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
      additionalCredentials: [{
        slotId: 'gatewayToken',
        label: 'Cloudflare AI Gateway Run token',
        destination: { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' },
      }],
    }],
  },
  catalog: { source: 'manual', manualModelPolicy: 'allowed' },
} satisfies ProviderContribution;
