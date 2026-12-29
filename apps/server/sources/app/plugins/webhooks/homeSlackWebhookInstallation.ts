import { SLACK_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';

import { findBoundProviderInstallationV1 } from './endpointStore';
import { resolveSignedSharedWebhookRouteInTxV1 } from './routeStore';
import { issueSharedInstallationAuthorizationInTxV1 } from './sharedInstallationAuthorization';

const slackSharedWebhook = { ...SLACK_APP_WEBHOOK_CONTRIBUTION_V1, routingKind: 'providerInstallation', verifierKind: 'slack_events_hmac_v1' } as const;

export async function resolveHomeSlackInstallationRoute(env: NodeJS.ProcessEnv, mode: 'read' | 'initialize' | 'reconcile') {
    const opaqueRouteId = env.HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID?.trim();
    if (!opaqueRouteId) return null;
    const signingSecret = mode === 'read' ? undefined : env.HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET?.trim();
    const resolveRoute = (tx: Tx) => resolveSignedSharedWebhookRouteInTxV1(tx, {
        opaqueRouteId, verifierKind: slackSharedWebhook.verifierKind, contribution: slackSharedWebhook,
        ...(signingSecret && mode === 'initialize' ? { initialSecret: signingSecret } : {}),
        ...(signingSecret && mode === 'reconcile' ? { configuredSecret: signingSecret } : {}),
    });
    return signingSecret ? inTx(resolveRoute, { isolationLevel: 'Serializable' }) : inReadSnapshot(resolveRoute);
}

export async function authorizeHomeSlackInstallationInTx(
    tx: Tx,
    binding: Parameters<typeof issueSharedInstallationAuthorizationInTxV1>[1],
    expiresAt: Date,
) {
    const existing = await findBoundProviderInstallationV1(tx, slackSharedWebhook, binding.providerInstallationId);
    if (existing && existing.accountId !== binding.accountId) return null;
    return issueSharedInstallationAuthorizationInTxV1(tx, binding, expiresAt);
}
