import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { StoredHealthCheckSourceConfigV1Schema } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { HomeCheckPushDataV1Schema } from '@happier-dev/protocol/push/pushTapRouteDataV1';
import { z } from 'zod/mini';

import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';

import { submitHomeAlert } from './submitHomeAlert';

const plainSourceSchema = z.object({ t: z.literal('plain'), v: z.object({ sourceConfig: StoredHealthCheckSourceConfigV1Schema }) });

/** An Environment's checks say whom they tell; the check that moved here follows them. A sealed choice stays unread. */
async function environmentKeepsQuiet(automationId: string): Promise<boolean> {
    const rows = await db.automationTrigger.findMany({
        where: { automationId, kind: 'pluginEvent', deletedAt: null,
            eventPluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, eventLocalId: HEALTH_CHECK_EVENT_REFS_V1.status.localId },
        select: { definitionEnvelope: true },
    });
    return rows.some(({ definitionEnvelope }) => {
        if (definitionEnvelope === null) return false;
        const stored = plainSourceSchema.safeParse(JSON.parse(definitionEnvelope));
        const source = stored.success ? stored.data.v.sourceConfig : null;
        return source?.subject.kind === 'environment' && source.alerts !== undefined && !(source.alerts.phases.includes('open')
            && source.alerts.channels.some(channel => channel.channelId === BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID));
    });
}

/**
 * Tells a person that a check this Home runs for them began to fail and nothing took it on. The check is their own ask.
 */
export async function submitHomeCheckAlert(check: Readonly<{ accountId: string; automationId: string; triggerId: string }>, reason?: string): Promise<void> {
    await submitHomeAlert({ accountId: check.accountId, event: 'service_health',
        body: `A check your Home runs is failing.${reason ? ` ${reason}` : ''}`, logModule: 'home-check-alerts',
        keepsQuiet: () => environmentKeepsQuiet(check.automationId), retryRateLimited: true,
        readData: async () => HomeCheckPushDataV1Schema.parse({ v: 1, topic: 'home_check', serverId: await getOrCreateServerIdentityId(process.env), ...check }) });
}
