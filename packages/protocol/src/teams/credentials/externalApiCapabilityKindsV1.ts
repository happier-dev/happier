import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** Stable public base URL used by compatible OpenAI and Anthropic clients. */
export const TEAM_CREDENTIAL_EXTERNAL_PROVIDER_API_BASE_PATH_V1 = '/api/provider-broker/v1' as const;

/** Exact request-policy protocol families exposed by the public ingress. */
export const TEAM_CREDENTIAL_EXTERNAL_PROVIDER_PROTOCOLS_V1 = Object.freeze([
  'openai_responses',
  'openai_chat_completions',
  'anthropic_messages',
] as const);

export const TeamCredentialRequestProtocolKindV1Schema = lazyZodSchema(() => z.enum([
  'openai_responses',
  'openai_chat_completions',
  'anthropic_messages',
]));

export const TeamCredentialExternalApiUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'feature_disabled',
  'home_not_public_https',
  'deployment_readiness_unavailable',
]));
export type TeamCredentialExternalApiUnavailableReasonV1 = z.infer<
  typeof TeamCredentialExternalApiUnavailableReasonV1Schema
>;
