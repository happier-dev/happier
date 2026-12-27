import {
  CLAUDE_SUBSCRIPTION_MATERIALIZATION_CONTRACT_V1,
  META_API_KEY_ENV_KEY,
  CLAUDE_CONNECTED_ACCOUNT_SERVICE,
  ANTHROPIC_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_CONNECTED_ACCOUNT_SERVICE,
  GEMINI_CONNECTED_ACCOUNT_SERVICE,
  GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1,
  GROK_CONNECTED_ACCOUNT_SERVICE,
  KIMI_CONNECTED_ACCOUNT_SERVICE,
  KIMI_CODE_API_KEY_ENV,
  KIMI_CODE_API_BASE_ENV,
  GITHUB_CONNECTED_ACCOUNT_SERVICE,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRequestAuthUseV1 } from '@happier-dev/plugin-sdk/connected-accounts';

const geminiAdc = GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1;

export const OPEN_CODE_REQUEST_AUTH_CONSUMER = Object.freeze({
  pluginId: 'happier.agent.opencode',
  localId: 'opencode',
} as const);

export const OPEN_CODE_ANTHROPIC_REQUEST_AUTH_PURPOSE_ID = 'anthropic-model-request' as const;
export const OPEN_CODE_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID = 'openai-codex-model-request' as const;
export const OPEN_CODE_OPENAI_API_KEY_PURPOSE_ID = 'openai-api-key' as const;
export const OPEN_CODE_ANTHROPIC_API_KEY_PURPOSE_ID = 'anthropic-api-key' as const;

/** Native provider ids belong to OpenCode; service and purpose projections share these rows. */
export const OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS = Object.freeze([
  {
    declaration: {
      purpose: OPEN_CODE_ANTHROPIC_REQUEST_AUTH_PURPOSE_ID,
      service: CLAUDE_CONNECTED_ACCOUNT_SERVICE,
      materializationKinds: ['environment', 'httpHeaders'],
      credentialKinds: ['oauth', 'token'],
    },
    provider: 'anthropic',
    environmentKeys: [CLAUDE_SUBSCRIPTION_MATERIALIZATION_CONTRACT_V1.setupToken.environmentKey],
    requestAuthOrigin: 'https://api.anthropic.com',
    requestAuthHeaderNames: ['authorization'],
  },
  {
    declaration: {
      purpose: OPEN_CODE_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID,
      service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
      materializationKinds: ['httpHeaders'],
      credentialKinds: ['oauth'],
    },
    provider: 'openai',
    environmentKeys: [],
    requestAuthOrigin: 'https://chatgpt.com',
    requestAuthHeaderNames: ['authorization', 'chatgpt-account-id'],
  },
  {
    declaration: {
      purpose: OPEN_CODE_OPENAI_API_KEY_PURPOSE_ID,
      service: OPENAI_CONNECTED_ACCOUNT_SERVICE,
      materializationKinds: ['environment'],
      credentialKinds: ['token'],
    },
    provider: 'openai',
    environmentKeys: ['OPENAI_API_KEY'],
    requestAuthOrigin: null,
    requestAuthHeaderNames: [],
  },
  {
    declaration: {
      purpose: OPEN_CODE_ANTHROPIC_API_KEY_PURPOSE_ID,
      service: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE,
      materializationKinds: ['environment'],
      credentialKinds: ['token'],
    },
    provider: 'anthropic',
    environmentKeys: ['ANTHROPIC_API_KEY'],
    requestAuthOrigin: null,
    requestAuthHeaderNames: [],
  },
  {
    declaration: { purpose: 'kimi-api-key', service: KIMI_CONNECTED_ACCOUNT_SERVICE,
      materializationKinds: ['environment'], credentialKinds: ['token'] },
    provider: 'kimi-code-plan-global',
    additionalProviders: ['kimi-code-plan-cn'],
    environmentKeys: [KIMI_CODE_API_KEY_ENV, KIMI_CODE_API_BASE_ENV],
    nativeEnvironmentAuth: { key: KIMI_CODE_API_KEY_ENV, baseURLKey: KIMI_CODE_API_BASE_ENV },
    requestAuthOrigin: null, requestAuthHeaderNames: [],
  },
  {
    declaration: { purpose: 'xai-api-key', service: GROK_CONNECTED_ACCOUNT_SERVICE,
      materializationKinds: ['environment'], credentialKinds: ['token'] },
    provider: 'xai', environmentKeys: ['XAI_API_KEY'], nativeEnvironmentAuth: { key: 'XAI_API_KEY' },
    requestAuthOrigin: null, requestAuthHeaderNames: [],
  },
  {
    declaration: { purpose: 'gemini', service: GEMINI_CONNECTED_ACCOUNT_SERVICE,
      materializationKinds: ['environment', 'files'], credentialKinds: ['token'] },
    provider: 'google', additionalProviders: ['google-vertex'],
    environmentKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY',
      geminiAdc.vertexEnvironmentKey, geminiAdc.projectEnvironmentKey, geminiAdc.locationEnvironmentKey],
    fileCredential: { fileId: geminiAdc.fileId, environmentKey: geminiAdc.fileEnvironmentKey },
    nativeEnvironmentAuth: { key: 'GEMINI_API_KEY' },
    requestAuthOrigin: null, requestAuthHeaderNames: [],
  },
  {
    declaration: { purpose: 'github-copilot', service: GITHUB_CONNECTED_ACCOUNT_SERVICE,
      materializationKinds: ['environment'], credentialKinds: ['token', 'oauth'] },
    provider: 'github-copilot', environmentKeys: ['COPILOT_GITHUB_TOKEN'], nativeEnvironmentAuth: { key: 'COPILOT_GITHUB_TOKEN' },
    requestAuthOrigin: null, requestAuthHeaderNames: [],
  },
] as const);

export type OpenCodeConnectedAccountPurposeId =
  typeof OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS[number]['declaration']['purpose'];
type AccountDescriptor = typeof OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS[number];
type RequestAuthDescriptor = Extract<AccountDescriptor, { requestAuthOrigin: string }>;
export type OpenCodeRequestAuthProvider = RequestAuthDescriptor['provider'];
export type OpenCodeRequestAuthPurposeId = RequestAuthDescriptor['declaration']['purpose'];

export function openCodeAccountProviders(row: AccountDescriptor) {
  return [row.provider, ...('additionalProviders' in row ? row.additionalProviders : [])];
}

export const OPEN_CODE_NATIVE_CONNECTED_ACCOUNT_PURPOSE_IDS = Object.freeze(
  OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.map(({ declaration }) => declaration.purpose),
);
export type OpenCodeNativeConnectedAccountPurposeId = typeof OPEN_CODE_NATIVE_CONNECTED_ACCOUNT_PURPOSE_IDS[number];

export const OPEN_CODE_NATIVE_ACCOUNT_DESCRIPTORS = Object.freeze(
  OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.filter((row): row is Extract<AccountDescriptor, { nativeEnvironmentAuth: unknown }> => 'nativeEnvironmentAuth' in row),
);

export const OPEN_CODE_CONNECTED_ACCOUNT_DECLARATIONS = Object.freeze(
  OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.map(({ declaration, provider }) => ({
    ...declaration,
    nativeModelIdPrefix: provider + '/',
  })),
);
export const OPEN_CODE_CONNECTED_ACCOUNT_SERVICE_IDS = Object.freeze(
  OPEN_CODE_CONNECTED_ACCOUNT_DECLARATIONS.map(({ service }) => buildQualifiedPluginContributionKey(service)),
);
export const OPEN_CODE_NATIVE_PROVIDERS = Object.freeze([
  ...new Set(OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.flatMap(openCodeAccountProviders)),
]);
export type OpenCodeNativeProvider = typeof OPEN_CODE_NATIVE_PROVIDERS[number];

export function openCodeNativeAccountApiKeyEnvironmentKey(provider: OpenCodeNativeProvider): string | undefined {
  // Copilot uses the selected GitHub token in native OAuth's refresh slot.
  if (provider === 'github-copilot') return undefined;
  return `HAPPIER_OPENCODE_CONNECTED_${provider.toUpperCase().replaceAll('-', '_')}_API_KEY`;
}

export const OPEN_CODE_NATIVE_AUTH_ENV_KEYS = Object.freeze([
  ...OPEN_CODE_NATIVE_PROVIDERS.map(openCodeNativeAccountApiKeyEnvironmentKey).filter(key => key !== undefined),
  'OPENCODE_AUTH_CONTENT',
  META_API_KEY_ENV_KEY,
  // Where OpenCode sends an Anthropic or OpenAI key when its config names no address.
  'ANTHROPIC_BASE_URL',
  'OPENAI_BASE_URL',
  ...OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.flatMap(({ environmentKeys }) => [...environmentKeys]),
  ...OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.flatMap(row => 'fileCredential' in row ? [row.fileCredential.environmentKey] : []),
]);
export const OPEN_CODE_REQUEST_AUTH_DESCRIPTORS = Object.freeze(
  OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.filter((row): row is RequestAuthDescriptor => row.requestAuthOrigin !== null),
);
export const OPEN_CODE_REQUEST_AUTH_PROVIDERS = Object.freeze(
  OPEN_CODE_REQUEST_AUTH_DESCRIPTORS.map(({ provider }) => provider),
);
export const OPEN_CODE_REQUEST_AUTH_USES = Object.freeze(
  OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.flatMap((row) => row.requestAuthOrigin === null ? [] : [{
    purpose: row.declaration.purpose,
    materialization: {
      kind: 'httpHeaders' as const,
      origin: row.requestAuthOrigin,
      headerNames: [...row.requestAuthHeaderNames],
    },
  }]) satisfies readonly ConnectedAccountRequestAuthUseV1[],
);
export function isOpenCodeNativeProvider(value: unknown): value is OpenCodeNativeProvider {
  return OPEN_CODE_NATIVE_PROVIDERS.some((provider) => provider === value);
}
