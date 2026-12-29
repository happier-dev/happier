import type {
  ProviderLimitCategory,
  ProviderAccountUsageQuotaScopeV1,
} from '@happier-dev/plugin-sdk/connected-accounts';

type PiTerminalSignature = Readonly<{
  provider: 'anthropic' | 'openai-codex';
  terminalMessagePattern?: string;
  httpStatus?: number;
  providerErrorType?: string;
  messagePattern?: string;
  category: ProviderLimitCategory;
  quotaScope: ProviderAccountUsageQuotaScopeV1;
}>;

export const PI_CODEX_SUBSCRIPTION_TERMINAL_EVIDENCE = {
  provider: 'openai-codex',
  httpStatus: 429,
  category: 'usage_limit',
  quotaScope: 'account',
  terminalMessagePattern: '^You have hit your ChatGPT usage limit(?: \\([a-z0-9][a-z0-9 _-]{0,31} plan\\))?\\.(?: Try again in ~\\d{1,9} min\\.)?$',
} as const satisfies PiTerminalSignature;

export const PI_CODEX_SUBSCRIPTION_TERMINAL_PATTERN =
  new RegExp(PI_CODEX_SUBSCRIPTION_TERMINAL_EVIDENCE.terminalMessagePattern, 'u');

// Exact native terminal formats used for account reporting when HTTP evidence is incomplete.
export const PI_TERMINAL_PROVIDER_EVIDENCE_V1 = Object.freeze([
  PI_CODEX_SUBSCRIPTION_TERMINAL_EVIDENCE,
  {
    provider: 'anthropic',
    httpStatus: 429,
    category: 'usage_limit',
    quotaScope: 'account',
    providerErrorType: 'insufficient_quota',
    messagePattern: '^quota exceeded$',
  },
  {
    provider: 'anthropic',
    httpStatus: 429,
    category: 'rate_limit',
    quotaScope: 'unknown',
    providerErrorType: 'rate_limit_error',
    messagePattern: '^rate limit exceeded$',
  },
  {
    provider: 'anthropic',
    httpStatus: 401,
    category: 'auth_invalid',
    quotaScope: 'unknown',
    providerErrorType: 'authentication_error',
    messagePattern: '^invalid x-api-key$',
  },
  {
    provider: 'anthropic',
    httpStatus: 529,
    category: 'capacity',
    quotaScope: 'unknown',
    providerErrorType: 'overloaded_error',
    messagePattern: '^overloaded$',
  },
  ...([500, 502, 503, 504] as const).map((httpStatus) => ({
    provider: 'anthropic' as const,
    httpStatus,
    category: 'capacity' as const,
    quotaScope: 'unknown' as const,
    providerErrorType: 'api_error',
    messagePattern: '^service unavailable$',
  })),
] satisfies readonly PiTerminalSignature[]);
