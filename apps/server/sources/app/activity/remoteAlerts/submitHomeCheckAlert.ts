import {
    AccountRemoteAlertPolicyBindingV1Schema, DeviceRemoteAlertPolicyV1Schema, resolveRemoteAlertPolicyDecision, type AccountRemoteAlertPolicyV1,
} from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import {
    resolveAttentionDeliveryPolicyDecision, shouldMuteMobileAlertsForComputerFocus,
} from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { StoredHealthCheckSourceConfigV1Schema } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { HomeCheckPushDataV1Schema } from '@happier-dev/protocol/push/pushTapRouteDataV1';
import { z } from 'zod/mini';

import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { eventRouter } from '@/app/events/eventRouter';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { log } from '@/utils/logging/log';

import { sendAccountExpoPushMessages } from '../accountPushTransport';
import { buildRemoteAlertDelivery } from './remoteAlertMessage';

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

function decide(policy: AccountRemoteAlertPolicyV1 | null, devicePolicy: unknown, now: Date) {
    const alert = { event: 'service_health', now } as const;
    if (policy && devicePolicy !== null) return resolveRemoteAlertPolicyDecision({ accountPolicy: policy, devicePolicy, ...alert });
    if (policy) return resolveAttentionDeliveryPolicyDecision({ policy, channel: 'expo_push', ...alert });
    if (DeviceRemoteAlertPolicyV1Schema.safeParse(devicePolicy).data?.enabled === false) return null;
    // The Home was told nothing about this Account's quiet hours, so it does not ring.
    return { delivery: 'silent', sound: { kind: 'none', volume: 0 } } as const;
}

/**
 * Tells a person that a check this Home runs for them began to fail and nothing took it on. The check is their own ask;
 * the last alert choice this Home was told still turns it off or quiet, even when newer settings it cannot read exist.
 */
export async function submitHomeCheckAlert(check: Readonly<{ accountId: string; automationId: string; triggerId: string }>): Promise<void> {
    const { accountId } = check;
    try {
        // A Home without this feature refuses every alert choice, so a person could never tell it that these alerts are off.
        if (!await isServerFeatureEnabledForHome('sessions.following')) return;
        const devices = await db.accountPushToken.findMany({ where: { accountId }, select: { token: true, remoteAlerts: true } });
        if (devices.length === 0 || await environmentKeepsQuiet(check.automationId)) return;
        const account = await db.account.findUnique({ where: { id: accountId }, select: { remoteAlertPolicy: true } });
        const told = AccountRemoteAlertPolicyBindingV1Schema.safeParse(account?.remoteAlertPolicy);
        const policy = told.success ? told.data.policy : null;
        if (policy?.mutePhoneWhenComputerFocused === true && shouldMuteMobileAlertsForComputerFocus({ mutePhoneWhenComputerFocused: true,
            computerFocused: (await eventRouter.hasFocusedComputerUiForAccounts([accountId])).has(accountId) })) return;
        const now = new Date();
        const data = HomeCheckPushDataV1Schema.parse({ v: 1, topic: 'home_check', serverId: await getOrCreateServerIdentityId(process.env), ...check });
        await sendAccountExpoPushMessages(devices.flatMap(({ token, remoteAlerts }) => {
            const decision = decide(policy, remoteAlerts, now);
            return !decision || decision.delivery === 'suppress' ? []
                : [buildRemoteAlertDelivery({ accountId, token, body: 'A check your Home runs is failing.', data, decision })];
        }), 'home-check-alerts');
    } catch (error) {
        // The check's page shows the failure whether or not a phone could be told.
        log({ module: 'home-check-alerts', level: 'warn', err: error }, 'Home check alert submission failed');
    }
}
