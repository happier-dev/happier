import type { AttentionDeliveryDecision } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { resolveAttentionPushSoundId } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { resolveExpoNotificationSoundName, resolvePushNotificationAndroidChannelId } from '@happier-dev/protocol/push/pushNotificationActions';

import type { AccountPushDelivery } from '../accountPushTransport';

/** How a visible notice about something this Home watches reaches one device: its sound and urgency follow the decision. */
export function buildRemoteAlertDelivery(params: Readonly<{
    accountId: string; token: string; title?: string; body: string; data: Record<string, unknown>;
    decision: Pick<AttentionDeliveryDecision, 'delivery' | 'sound'>;
}>): AccountPushDelivery {
    const { accountId, token, title = 'Happier', body, data, decision } = params;
    const soundId = resolveAttentionPushSoundId(decision);
    const sound = resolveExpoNotificationSoundName(soundId);
    return { accountId, token, message: {
        to: token, title, body, ...(sound === null ? {} : { sound }),
        channelId: resolvePushNotificationAndroidChannelId({ kind: 'ready', soundId }),
        priority: decision.delivery === 'silent' ? 'normal' : 'high', data,
    } };
}
