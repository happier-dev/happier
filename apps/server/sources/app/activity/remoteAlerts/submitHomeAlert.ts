import {
    AccountRemoteAlertPolicyBindingV1Schema, DeviceRemoteAlertPolicyV1Schema, resolveRemoteAlertPolicyDecision, type AccountRemoteAlertPolicyV1,
} from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { REMOTE_ALERT_ATTENTION_DELIVERY_EVENT_IDS } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import {
    resolveAttentionDeliveryPolicyDecision, shouldMuteMobileAlertsForComputerFocus,
} from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';

import type { WORKFLOW_RUN_UPDATE_NOTIFICATIONS_V1, WorkflowRunUpdateKindV1 } from '@happier-dev/protocol/activity/webhookPayload';

import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { eventRouter } from '@/app/events/eventRouter';
import { db } from '@/storage/db';
import { log } from '@/utils/logging/log';

import { sendAccountExpoPushMessages } from '../accountPushTransport';
import { buildRemoteAlertDelivery } from './remoteAlertMessage';

type HomeAlertEvent = 'service_health' | (typeof WORKFLOW_RUN_UPDATE_NOTIFICATIONS_V1)[WorkflowRunUpdateKindV1]['policyEvent'];

function decide(policy: AccountRemoteAlertPolicyV1 | null, devicePolicy: unknown, event: HomeAlertEvent, now: Date) {
    // Every choice for work is shared as off as long as the person shares no Session alerts, so they count once one is on.
    // There is none for finished work.
    const sharesWork = policy !== null && REMOTE_ALERT_ATTENTION_DELIVERY_EVENT_IDS.some(id =>
        id !== 'machine_offline' && id !== 'service_health' && policy.events[id]?.enabled);
    const alert = { event: sharesWork && event !== 'task_completed' && policy.events[event] ? event : 'service_health', now } as const;
    if (policy && devicePolicy !== null) return resolveRemoteAlertPolicyDecision({ accountPolicy: policy, devicePolicy, ...alert });
    if (policy) return resolveAttentionDeliveryPolicyDecision({ policy, channel: 'expo_push', ...alert });
    if (DeviceRemoteAlertPolicyV1Schema.safeParse(devicePolicy).data?.enabled === false) return null;
    // The Home was told nothing about this Account's quiet hours, so it does not ring.
    return { delivery: 'silent', sound: { kind: 'none', volume: 0 } } as const;
}

/**
 * Sends a person news this Home alone has, on every device of theirs. The last alert choice this Home was told turns it
 * off or quiet, even when newer settings it cannot read exist. The page it opens shows the news whether or not a phone could be told.
 */
export async function submitHomeAlert(alert: Readonly<{
    accountId: string; event: HomeAlertEvent; title?: string; body: string; logModule: string;
    retryRateLimited?: boolean;
    /** Asked only when there is a device to tell. */
    keepsQuiet?: () => Promise<boolean>;
    readData: (device: Readonly<{ clientServerUrl: string | null }>) => Promise<Record<string, unknown>> | Record<string, unknown>;
}>): Promise<'skipped' | 'submitted' | 'failed'> {
    const { accountId, title, body, logModule } = alert;
    try {
        // A Home without this feature refuses every alert choice, so a person could never tell it that these alerts are off.
        if (!await isServerFeatureEnabledForHome('sessions.following')) return 'skipped';
        const devices = await db.accountPushToken.findMany({ where: { accountId }, select: { token: true, remoteAlerts: true, clientServerUrl: true } });
        if (devices.length === 0 || await alert.keepsQuiet?.()) return 'skipped';
        const account = await db.account.findUnique({ where: { id: accountId }, select: { remoteAlertPolicy: true } });
        const told = AccountRemoteAlertPolicyBindingV1Schema.safeParse(account?.remoteAlertPolicy);
        const policy = told.success ? told.data.policy : null;
        if (alert.event !== 'service_health' && (policy?.events.service_health?.enabled === false
            || policy?.channels.expo_push.events.service_health?.enabled === false)) return 'skipped';
        if (policy?.mutePhoneWhenComputerFocused === true && shouldMuteMobileAlertsForComputerFocus({ mutePhoneWhenComputerFocused: true,
            computerFocused: (await eventRouter.hasFocusedComputerUiForAccounts([accountId])).has(accountId) })) return 'skipped';
        const now = new Date();
        const deliveries = [];
        for (const { token, remoteAlerts, clientServerUrl } of devices) {
            const decision = decide(policy, remoteAlerts, alert.event, now);
            if (!decision || decision.delivery === 'suppress') continue;
            deliveries.push(buildRemoteAlertDelivery({ accountId, token, title, body, data: await alert.readData({ clientServerUrl }), decision }));
        }
        if (deliveries.length === 0) return 'skipped';
        const { failedCount } = await sendAccountExpoPushMessages(deliveries, logModule, { retryRateLimited: alert.retryRateLimited });
        return failedCount > 0 ? 'failed' : 'submitted';
    } catch (error) {
        log({ module: logModule, level: 'warn', errorName: error instanceof Error ? error.name : undefined }, 'Home alert submission failed');
        return 'failed';
    }
}
