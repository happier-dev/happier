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
  'standard_webhooks_v1',
]));
export type PluginWebhookSignedVerifierKindV1 = z.infer<typeof PluginWebhookSignedVerifierKindV1Schema>;

export const GITLAB_WEBHOOK_SIGNING_UNAVAILABLE = 'gitlab_webhook_signing_unavailable';

/** A GitLab token proves possession but does not authenticate the push body for an automatic deploy. */
export function readHostedPushAutomaticRefusalV1(kind: PluginWebhookSignedVerifierKindV1 | undefined) {
  return kind === 'gitlab_token_v1' ? GITLAB_WEBHOOK_SIGNING_UNAVAILABLE : undefined;
}

/** A Discord dispatch is authenticated by the Home's Gateway session. */
export const DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 = 'discord_gateway_v1' as const;

/** The sender allow-list kinds a webhook endpoint can carry (the `kind` of its routing policy). */
export const PLUGIN_WEBHOOK_SENDER_POLICY_KINDS_V1 = Object.freeze([
  'telegramSenderAllowListV1', 'slackSenderAllowListV1', 'discordSenderAllowListV1', 'emailSenderAllowListV1', 'linearActorAllowListV1',
] as const);
export type PluginWebhookSenderPolicyKindV1 = typeof PLUGIN_WEBHOOK_SENDER_POLICY_KINDS_V1[number];

/**
 * Sole owner of which sender allow-list a webhook type admits through. A verifier with a kind here refuses every
 * delivery until its endpoint lists the sender; a verifier without one has no sender check.
 */
export function readPluginWebhookSenderPolicyKindV1(verifierKind: string): PluginWebhookSenderPolicyKindV1 | undefined {
  switch (verifierKind) {
    case 'telegram_secret_token_v1': return 'telegramSenderAllowListV1';
    case 'slack_events_hmac_v1': return 'slackSenderAllowListV1';
    case DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1: return 'discordSenderAllowListV1';
    case 'inbound_email_webhook_v1': return 'emailSenderAllowListV1';
    case 'linear_hmac_sha256_v1': return 'linearActorAllowListV1';
    default: return undefined;
  }
}

/** Bundled declarations used by the Home's shared signed routes. */
export const GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 = Object.freeze({
  pluginId: 'happier.scm.forge.github',
  localId: 'github-app-events',
});
export const SLACK_APP_WEBHOOK_CONTRIBUTION_V1 = Object.freeze({
  pluginId: 'happier.channel.slack',
  localId: 'slack-events',
});
export const HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1 = 'homeApp';

/**
 * Adding the Home's own Slack app to a workspace, shared by the Home that runs it and the app that finishes it:
 * the approval returns a one-shot installation, whose bot token the person then keeps as their own account.
 */
export const SLACK_HOME_APP_INSTALLATION_V1 = Object.freeze({
  installPath: '/v1/plugins/webhooks/slack/install',
  completePath: '/v1/plugins/webhooks/slack/complete',
  account: Object.freeze({ localId: 'slack-bot', modeId: 'events-api-bot-token', tokenFieldId: 'botToken' }),
});
/** The apps a Home can run itself, by the name its approval and return page use. */
export const HOME_CHANNEL_APP_PLUGIN_IDS_V1 = Object.freeze({
  slack: SLACK_APP_WEBHOOK_CONTRIBUTION_V1.pluginId, discord: 'happier.channel.discord',
  github: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId,
});
/** Asking for this Home's own Discord bot in one channel, or in direct messages with the person asking. */
export const DISCORD_HOME_BOT_INSTALL_PATH_V1 = '/v1/plugins/webhooks/discord/install';
/** Asking for this Home's own GitHub App on one repository. */
export const GITHUB_HOME_APP_INSTALL_PATH_V1 = '/v1/plugins/webhooks/github/install';
/**
 * How a provider's approval of a Home app comes back to the app: approved, or why not. The names are their own, so a
 * sign-in identity that shares the provider's name and return page is never taken for one.
 */
export const HOME_CHANNEL_APP_RETURN_PARAMS_V1 = Object.freeze({ installation: 'channelAppInstallation', error: 'channelAppError' });
export const SlackHomeAppInstallationCompletedV1Schema = lazyZodSchema(() => z.strictObject({
  botToken: z.string(),
  installationAuthorizationRef: z.string(),
}));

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
