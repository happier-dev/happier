import type { BrokerEntrySubmissionV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerOAuthSealedCompletionAnswerV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1, HOME_CHANNEL_APP_PLUGIN_IDS_V1, SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { PluginWebhookDiscordBrokerInstallationV1Schema, PluginWebhookEndpointBindingV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { z } from 'zod/mini';

import { resolveOauthStateAttemptTtlMsFromEnv } from '@/app/api/routes/connect/oauthExternal/oauthExternalConfig';
import { brokerFailure } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { readHostedSharedAppEligibilityInTx } from '@/app/plans/accountPlanEntitlement';
import { inReadSnapshot, inTx } from '@/storage/inTx';

import { authorizeHomeSlackInstallationInTx, resolveHomeSlackInstallationRoute } from './homeSlackWebhookInstallation';
import { ensureDiscordGatewayWebhookRouteV1 } from './routeStore';
import { discordProviderInstallationIdV1, slackProviderInstallationIdV1 } from './routingKind';
import { issueSharedInstallationAuthorizationV1 } from './sharedInstallationAuthorization';

const slackInstallationFacts = z.strictObject({
    teamId: z.string(), appId: z.string(), installerUserId: z.optional(z.string()),
});

type InstallationProof = Readonly<{
    localId: string;
    issue(input: { installation: JsonValue; accountId: string; env: NodeJS.ProcessEnv; expiresAt: Date }): Promise<JsonValue | undefined>;
}>;

const installationProofs: Readonly<Record<string, () => InstallationProof | Promise<InstallationProof>>> = {
    [HOME_CHANNEL_APP_PLUGIN_IDS_V1.slack]: () => ({
        localId: SLACK_HOME_APP_INSTALLATION_V1.account.localId,
        async issue({ accountId, env, expiresAt, installation }) {
            const facts = slackInstallationFacts.safeParse(installation);
            if (!facts.success) return;
            const { teamId, appId, installerUserId } = facts.data;
            const binding = PluginWebhookEndpointBindingV1Schema.safeParse({ kind: 'slackSharedInstallationV1', teamId, appId });
            if (!binding.success) return;
            const route = await resolveHomeSlackInstallationRoute(env, 'brokerInstallation');
            if (!route) return;
            const installationAuthorizationRef = await inTx(tx => authorizeHomeSlackInstallationInTx(tx, {
                accountId, routeId: route.id, providerInstallationId: slackProviderInstallationIdV1(teamId, appId), installerUserId,
            }, expiresAt));
            if (installationAuthorizationRef) return { ...facts.data, installationAuthorizationRef };
        },
    }),
    [HOME_CHANNEL_APP_PLUGIN_IDS_V1.discord]: async () => {
        const { DISCORD_HOME_GATEWAY_CONTRIBUTION } = await import('@happier-dev/plugins-channel-discord/home-gateway');
        return {
            localId: DISCORD_HOME_GATEWAY_CONTRIBUTION.localId,
            async issue({ accountId, expiresAt, installation }) {
                const facts = PluginWebhookDiscordBrokerInstallationV1Schema.safeParse(installation);
                if (!facts.success) return;
                const route = await ensureDiscordGatewayWebhookRouteV1(DISCORD_HOME_GATEWAY_CONTRIBUTION);
                if (!route) return;
                const { applicationId, scope, installerUserId } = facts.data;
                const installationAuthorizationRef = await issueSharedInstallationAuthorizationV1({
                    accountId, routeId: route.routeId, providerInstallationId: discordProviderInstallationIdV1(applicationId, scope), installerUserId,
                }, expiresAt);
                return { ...facts.data, installationAuthorizationRef };
            },
        };
    },
};

async function readInstallationProof(entry: z.output<typeof BrokerEntrySubmissionV1Schema>['entry']) {
    if (entry.authenticationModeId !== HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1 || 'savedSecret' in entry.ref) return;
    const { pluginId, localId } = entry.ref.service;
    const load = Object.hasOwn(installationProofs, pluginId) ? installationProofs[pluginId] : undefined;
    const proof = await load?.();
    if (proof?.localId === localId) return proof;
}

export async function admitHomeChannelAppInstallation(
    { entry, sealedSecret }: z.output<typeof BrokerEntrySubmissionV1Schema>,
) {
    if (!sealedSecret || !entry.completion || !await readInstallationProof(entry)) return;
    const env = await readHomeConfigEnv();
    const refusal = await inReadSnapshot(tx => readHostedSharedAppEligibilityInTx(tx, entry.accountId, env));
    if (refusal) return brokerFailure(refusal);
}

/** Issue the Home's existing endpoint proof from the Broker's verified public installation. */
export async function completeHomeChannelAppInstallation(
    { entry }: z.output<typeof BrokerEntrySubmissionV1Schema>,
    response: Readonly<{ status: number; body: unknown }>,
) {
    if (response.status < 200 || response.status >= 300) return response;
    const completion = BrokerOAuthSealedCompletionAnswerV1Schema.safeParse(response.body);
    if (!completion.success) return response;
    const proof = await readInstallationProof(entry);
    if (!proof) return response;

    const { accountId } = entry;
    const env = await readHomeConfigEnv();
    const expiresAt = new Date(Date.now() + resolveOauthStateAttemptTtlMsFromEnv(env));
    const installation = await proof.issue({ accountId, env, expiresAt, installation: completion.data.installation ?? null });
    return installation
        ? { ...response, body: { ...completion.data, installation } }
        : { status: 403, body: brokerFailure('installation_conflict') };
}
