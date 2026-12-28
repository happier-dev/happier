import type { ProviderContribution } from '@happier-dev/plugin-sdk/providers';
import { CLOUDFLARE_AI_CATALOG_FORMAT } from './catalog.js';

const publicHeaders = {
  'cf-aig-collect-log': 'false',
  'cf-aig-no-wholesale': 'true',
  'cf-aig-skip-cache': 'true',
};
const publicHeaderHints = {
  'cf-aig-collect-log': 'False suppresses stored gateway logs; upstream retention and exports are separate.',
  'cf-aig-no-wholesale': 'True prevents third-party prepaid credit fallback.',
  'cf-aig-skip-cache': 'True bypasses response caching; upstream prompt caching is separate.',
  'cf-aig-cache-ttl': 'Response cache lifetime in seconds when Cloudflare caching is enabled.',
  'cf-aig-metadata': 'Non-secret JSON labels for Cloudflare routing conditions, policies, and logs.',
};
const requestHandlingHeaderHints = {
  'cf-aig-request-timeout': 'Request timeout in milliseconds.',
  'cf-aig-max-attempts': 'Total attempts, up to 5.',
  'cf-aig-retry-delay': 'Delay between attempts in milliseconds, up to 60000.',
  'cf-aig-backoff': 'Delay strategy: constant, linear, or exponential.',
};
const nativeHeaderHints = { ...publicHeaderHints, ...requestHandlingHeaderHints };
const autoRouterHeaderHints = {
  'cf-aig-allowed-models': 'Limit routing to comma-separated model IDs or patterns.',
  'cf-aig-allowed-providers': 'Limit routing to comma-separated provider IDs.',
  'cf-aig-no-session-affinity': 'True selects a model for each request instead of pinning one for the turn.',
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
    ...autoRouterHeaderHints,
    'cf-aig-gateway-id': 'Select the Cloudflare gateway for account requests.',
    'cf-aig-provider-order': 'Try these comma-separated provider IDs first, in order.',
    'cf-aig-provider-sort': 'Set to price to try remaining providers from lowest to highest token price.',
    ...requestHandlingHeaderHints,
  },
};
const accountBearer = { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } as const;
const gatewayBearer = { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' } as const;
const quotaTelemetry = {
  headers: ['anthropic-ratelimit-*', 'anthropic-priority-*', 'x-ratelimit-*', 'retry-after'],
  errorFields: { rate_limit_error: ['message'], rate_limit_exceeded: ['message'], insufficient_quota: ['message'] },
};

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
    publicHeaderHints: nativeHeaderHints,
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
    publicHeaderHints: {
      ...nativeHeaderHints,
      'cf-aig-byok-alias': 'Select a saved OpenAI key by its alias in your Cloudflare gateway.',
    },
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
      destination: gatewayBearer,
      additionalCredentials: [{
        slotId: 'anthropicApiKey',
        label: { key: 'bundledPlugins.shared.anthropicApiKey', fallback: 'Anthropic API key' },
        destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
      }],
    }, {
      id: 'cloudflare-responses-gateway',
      protocols: ['openai-responses'],
      uses: ['probe', 'runtime'],
      destination: gatewayBearer,
    }, {
      id: 'cloudflare-chat-account',
      protocols: ['openai-chat'],
      uses: ['probe', 'runtime'],
      destination: accountBearer,
    }],
  },
  catalog: {
    source: 'probe', manualModelPolicy: 'allowed',
    probes: [{ endpointTemplateId: 'cloudflare-chat', path: '/catalog/models?page=1&per_page=100',
      pathBase: 'endpoint-parent', parser: CLOUDFLARE_AI_CATALOG_FORMAT }],
  },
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

export const CLOUDFLARE_AI_GATEWAY_AUTO_ROUTER_CONTRIBUTION = {
  v: 1,
  id: 'cloudflare-ai-gateway-auto-router',
  name: 'Cloudflare AI Gateway (Auto Router)',
  websiteUrl: 'https://developers.cloudflare.com/ai-gateway/features/routing/auto-router/',
  kind: 'aggregator',
  endpointTemplates: [{
    id: 'cloudflare-auto-router-chat',
    protocol: 'openai-chat',
    requiresEndpointOverride: true,
    addressConstraint: {
      origin: 'https://gateway.ai.cloudflare.com',
      pathSegments: ['v1', null, null, 'compat'],
    },
    modelIdPattern: '^cloudflare/auto$',
    publicHeaders,
    publicHeaderHints: {
      ...publicHeaderHints,
      ...autoRouterHeaderHints,
    },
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
    authorityDescription: 'Supply an AI Gateway Run token. It can use every gateway in its Cloudflare account, including stored BYOK credentials.',
    transports: [{
      id: 'cloudflare-auto-router-gateway-bearer',
      protocols: ['openai-chat'],
      uses: ['runtime'],
      destination: gatewayBearer,
    }],
  },
  catalog: {
    source: 'static',
    manualModelPolicy: 'catalog-only',
    staticModels: [{ id: 'cloudflare/auto', name: 'Cloudflare Auto Router' }],
  },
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
    publicHeaderHints: nativeHeaderHints,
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
        label: { key: 'bundledPlugins.cloudflareAiGateway.text.cloudflareAiGatewayRunToken', fallback: 'Cloudflare AI Gateway Run token' },
        destination: gatewayBearer,
      }],
    }],
  },
  catalog: { source: 'manual', manualModelPolicy: 'allowed' },
} satisfies ProviderContribution;
