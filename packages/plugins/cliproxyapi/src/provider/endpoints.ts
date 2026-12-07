import type { ProviderEndpointTemplateV1 } from '@happier-dev/plugin-sdk/providers';

const LOCAL_ORIGINS = ['http://127.0.0.1:8317', 'http://localhost:8317'];

type Endpoint = Pick<ProviderEndpointTemplateV1, 'id' | 'protocol' | 'capabilities'> & {
  basePath: '/' | '/v1';
};

const responsesEndpoint = {
  id: 'cliproxyapi-openai-responses',
  protocol: 'openai-responses',
  basePath: '/v1',
  capabilities: {
    streaming: 'supported',
    toolRoundTrips: 'supported',
    statefulResponses: 'unknown',
    reasoningControls: 'supported',
  },
} satisfies Endpoint;

export const CLIPROXYAPI_ENDPOINTS = [
  responsesEndpoint,
  {
    id: 'cliproxyapi-openai-chat',
    protocol: 'openai-chat',
    basePath: '/v1',
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'supported',
      statefulResponses: 'unknown',
      reasoningControls: 'unknown',
    },
  },
  {
    id: 'cliproxyapi-anthropic',
    protocol: 'anthropic',
    basePath: '/',
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'supported',
      statefulResponses: 'unknown',
      reasoningControls: 'supported',
    },
  },
] satisfies readonly Endpoint[];

export const CLIPROXYAPI_ENDPOINT_TEMPLATES = CLIPROXYAPI_ENDPOINTS.map(({ id, protocol, basePath, capabilities }) => ({
  id,
  protocol,
  localUrlCandidates: LOCAL_ORIGINS.map((origin) => basePath === '/' ? origin : `${origin}${basePath}`),
  capabilities,
}));

export const CLIPROXYAPI_CATALOG_PROBE = {
  endpointTemplateId: responsesEndpoint.id,
  path: '/v1/models',
  parser: 'openai-models',
} as const;
