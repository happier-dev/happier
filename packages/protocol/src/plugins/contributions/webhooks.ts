import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { PluginLocalizedStringV2Schema } from './publicTypes.js';
import { asProtocolZod } from "../actions/internalProtocolZodAdapter.js";

/** Signed verifier vocabulary shared by declaration and authenticated delivery. */
export const PluginWebhookSignedVerifierKindV1Schema = lazyZodSchema(() => z.enum([
  'github_hmac_sha256_v1', 'sentry_hmac_sha256_v1', 'gitlab_token_v1', 'bitbucket_hmac_sha256_v1',
  'telegram_secret_token_v1',
  'slack_events_hmac_v1', 'inbound_email_webhook_v1',
  'linear_hmac_sha256_v1',
]));
export type PluginWebhookSignedVerifierKindV1 = z.infer<typeof PluginWebhookSignedVerifierKindV1Schema>;

/** A Discord dispatch is authenticated by the Home's Gateway session. */
export const DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 = 'discord_gateway_v1' as const;

/** Bundled declarations used by the Home's shared signed routes. */
export const GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 = Object.freeze({
  pluginId: 'happier.scm.forge.github',
  localId: 'github-app-events',
});
export const SLACK_APP_WEBHOOK_CONTRIBUTION_V1 = Object.freeze({
  pluginId: 'happier.channel.slack',
  localId: 'slack-events',
});

export const PluginWebhookVerifierV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    kind: PluginWebhookSignedVerifierKindV1Schema,
    routing: z.literal('accountEndpoint'),
  }),
  z.strictObject({
    kind: z.enum(['github_hmac_sha256_v1', 'slack_events_hmac_v1']),
    routing: z.literal('providerInstallation'),
  }),
  z.strictObject({
    kind: z.literal(DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1),
    routing: z.literal('providerInstallation'),
  }),
  z.strictObject({
    kind: z.literal('capabilityUrl_v1'),
    routing: z.literal('accountEndpoint'),
  }),
]));
export type PluginWebhookVerifierV1 = z.infer<typeof PluginWebhookVerifierV1Schema>;

export const PluginWebhookContributionV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  title: PluginLocalizedStringV2Schema,
  description: z.optional(PluginLocalizedStringV2Schema),
  verifier: PluginWebhookVerifierV1Schema,
  handlerAction: z.strictObject({
    localId: asProtocolZod(PluginContributionLocalIdSchema),
  }),
}), z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  title: PluginLocalizedStringV2Schema,
  description: z.optional(PluginLocalizedStringV2Schema),
  verifier: z.strictObject({ kind: z.literal('capabilityUrl_v1'), routing: z.literal('accountEndpoint') }),
  delivery: z.literal('recordReceiptOnly'),
})]));
export type PluginWebhookContributionV1 = z.infer<typeof PluginWebhookContributionV1Schema>;
