import { randomBytes } from 'node:crypto';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import type { Tx } from '@/storage/inTx';
import { markPluginWebhookAccountChangedInTxV1 } from './accountChange';
import { createPluginWebhookCheckIdDigestV1 } from './checkIdDigest';

const HEARTBEAT_ENDPOINT = { pluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId, webhookContributionId: 'health-heartbeat',
    setupKind: 'capabilityUrlV1', routingKind: 'accountEndpoint', handlerActionId: null } as const;
const CHECK_ID = 'heartbeat';

/** A heartbeat check of this Account that a ping can still reach. */
const usable = (accountId: string) => ({ ...HEARTBEAT_ENDPOINT, accountId, enabled: true, revokedAt: null, releasedAt: null });

/**
 * The address a Home check listens on: the one the caller names, when it belongs to this Account, else the check's own.
 * The Home makes that one with the check, so no computer stands behind it. `null`: there is none to use.
 */
export async function resolveHomeHeartbeatEndpointInTx(tx: Tx, params: Readonly<{
    accountId: string; triggerId: string; webhookEndpointId?: string;
    /** Whether this Home takes a ping at a public address. */
    reachable: boolean;
}>): Promise<string | null> {
    const { accountId, triggerId, webhookEndpointId } = params;
    const existing = await tx.pluginWebhookEndpoint.findFirst({
        where: { ...usable(accountId), ...(webhookEndpointId === undefined ? { sourceInstanceId: triggerId } : { id: webhookEndpointId }) },
        select: { id: true },
    });
    if (existing || webhookEndpointId !== undefined || !params.reachable) return existing?.id ?? null;
    const id = formatPluginWebhookEndpointIdV1(randomBytes(16));
    const route = await tx.pluginWebhookRoute.create({
        data: { opaqueRouteId: `wh_route_${randomBytes(16).toString('base64url')}`, routingKind: HEARTBEAT_ENDPOINT.routingKind,
            verifierKind: 'capabilityUrl_v1', policyVersion: 1 },
        select: { id: true },
    });
    await tx.pluginWebhookEndpoint.create({
        data: { ...HEARTBEAT_ENDPOINT, id, accountId, sourceInstanceId: triggerId, checkId: CHECK_ID,
            checkIdDigest: createPluginWebhookCheckIdDigestV1(CHECK_ID), routeId: route.id },
        select: { id: true },
    });
    await tx.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: id }, select: { id: true } });
    await markPluginWebhookAccountChangedInTxV1(tx, { accountId, pluginId: HEARTBEAT_ENDPOINT.pluginId });
    return id;
}

/** An address no computer keeps is its check's own: it lasts exactly as long as that check does. */
export async function hasHomeHeartbeatCheckInTx(tx: Tx, accountId: string, sourceInstanceId: string): Promise<boolean> {
    return await tx.automationTrigger.findFirst({
        where: { id: sourceInstanceId, deletedAt: null, automation: { accountId, deletedAt: null } }, select: { id: true },
    }) !== null;
}
