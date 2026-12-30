import * as React from 'react';
import { useWindowDimensions } from 'react-native';
import { AlwaysOnWakeView, type AlwaysOnWakeMessage, type AlwaysOnWakeStep } from '@happier-dev/plugin-ui';
import type { PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import {
    PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1, PLUGIN_WEBHOOK_DELIVERY_WAKE_READ_HTTP_PATH_V1,
    PluginWebhookAccountStatusResultV1Schema, PluginWebhookDeliveryWakeReadResultV1Schema,
    type PluginWebhookDeliveryWakeReadResultV1,
} from '@happier-dev/protocol/plugins/webhooks/statusV1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { serverFetch } from '@/sync/http/client';
import { isWebhookAdministrationHomeAccountChange, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

type Wake = PluginWebhookDeliveryWakeReadResultV1;
type ChannelWakeProps = Parameters<NonNullable<PluginUiPresentationHost['renderChannelWake']>>[0] & {
    lifetime: ServerAccountScopeLifetime;
};

export function ChannelWake({ sourceInstanceId, channelTitle, waiting, waitingBanner, wakeFailureBanner, lifetime }: ChannelWakeProps) {
    const { scope } = lifetime;
    const [wake, setWake] = React.useState<{ snapshot: Omit<Wake, 'incoming' | 'incomingConversation' | 'reply'>; messages: AlwaysOnWakeMessage[] } | null>(null);
    const { width } = useWindowDimensions();
    const presented = useLayoutPresentationActive();
    const presence = useMachinePresenceSummary(scope.serverId, wake?.snapshot.machine.machineId ?? null);
    React.useEffect(() => {
        if (!presented) return;
        let active: AbortController | undefined;
        const stop = () => { active?.abort(); setWake(null); };
        const retirement = lifetime.onRetire(stop);
        const refresh = () => {
            if (!lifetime.isCurrent()) return;
            active?.abort();
            const { signal } = active = new AbortController();
            void (async () => {
                const result = await runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch, signal }, async authority => {
                    const post = (path: string, body: object) => authority.request(path, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
                    });
                    const endpointsResponse = await post(`${PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1}?wakeSourceInstanceId=${encodeURIComponent(sourceInstanceId)}`, { deadLetterPageSize: 0 });
                    if (!endpointsResponse.ok) throw new Error('Channel status unavailable');
                    const status = PluginWebhookAccountStatusResultV1Schema.parse(await endpointsResponse.json());
                    const endpoint = status.endpoints.find(row => row.sourceInstanceId === sourceInstanceId && row.latestDeliveryId);
                    if (!endpoint?.latestDeliveryId) return null;
                    const response = await post(`${PLUGIN_WEBHOOK_DELIVERY_WAKE_READ_HTTP_PATH_V1}?connectionWake=1&rentalWakeHold=1`, { deliveryId: endpoint.latestDeliveryId });
                    if (response.status === 404) return null;
                    if (!response.ok) throw new Error('Channel wake unavailable');
                    const snapshot = PluginWebhookDeliveryWakeReadResultV1Schema.parse(await response.json());
                    return snapshot.connectionWake
                        ? { snapshot, contributionPluginId: endpoint.contribution.pluginId } : null;
                });
                let next: typeof wake = null;
                if (result?.snapshot.connectionWake) {
                    const { snapshot, contributionPluginId } = result;
                    const contents = snapshot.incoming || snapshot.incomingConversation || snapshot.reply
                        ? await import('./channelWakeContent').then(({ readChannelWakeText }) =>
                            readChannelWakeText(snapshot, contributionPluginId, scope, signal)).catch(() => null)
                        : null;
                    const messages: AlwaysOnWakeMessage[] = [];
                    if (contents?.incoming) messages.push({ kind: 'incoming', text: contents.incoming, meta: time(snapshot.connectionWake?.receivedAt) ?? '' });
                    if (snapshot.statusNotice?.sentAt != null) messages.push({ kind: 'statusNote', text: snapshot.statusNotice.text, meta: time(snapshot.statusNotice.sentAt) ?? '' });
                    if (contents?.reply) messages.push({ kind: 'reply', text: contents.reply, meta: time(snapshot.repliedAt) ?? '' });
                    const { incoming: _incoming, incomingConversation: _conversation, reply: _reply, ...facts } = snapshot;
                    next = { snapshot: facts, messages };
                }
                if (!signal.aborted && lifetime.isCurrent()) setWake(next);
            })().catch(() => undefined);
        };
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (isWebhookAdministrationHomeAccountChange(event, []) || event.automationRunsAffect) refresh();
        }, { serverIds: [scope.serverId], reconnect: 'refresh' });
        refresh();
        return () => { unsubscribe(); retirement.dispose(); stop(); };
    }, [lifetime, presented, scope, sourceInstanceId]);

    const snapshot = wake?.snapshot;
    const details = snapshot?.connectionWake;
    if (!wake || !snapshot || !details || !lifetime.isCurrent()) return waitingBanner;
    const waitsForRenter = Boolean(snapshot.machine.rentalWakeOwnerAccountId);
    const viewerIsRenter = snapshot.machine.rentalWakeOwnerAccountId === scope.accountId;
    if (!waitsForRenter && waiting?.tone === 'warning') return waitingBanner;
    if (!waitsForRenter && details.wakeFailed && snapshot.machine.power === 'stopped') return wakeFailureBanner;
    const stages = snapshot.stages.map(stage => stage === 'wakingMachine' ? 'waking' : stage);
    const current: AlwaysOnWakeStep = stages.at(-1) ?? 'received';
    return <AlwaysOnWakeView
        homeName={getServerProfileById(scope.serverId)?.name ?? t('common.home')}
        current={current}
        completed={current === 'replied' ? stages : stages.filter(stage => stage !== current)}
        stepTimes={{ received: time(details.receivedAt), statusNoteSent: time(snapshot.statusNotice?.sentAt),
            agentWorking: time(details.agentStartedAt), replied: time(snapshot.repliedAt) }}
        {...(!details.endToEndEncrypted ? { plainMachineLabel: t('common.machine') } : {})}
        machine={{
            title: presence.name ?? waiting?.machineName ?? t('common.machine'),
            summary: waitsForRenter ? t(viewerIsRenter ? 'managedWake.ownRentalWakeRequired' : 'managedWake.rentalOwnerWakeRequired')
                : waiting?.title ?? '',
            ...(viewerIsRenter && waiting?.action ? { action: waiting.action } : {}),
            facts: [],
        }}
        channel={{ title: channelTitle, messages: wake.messages, agentTyping: false }}
        compact={width < 520}
    />;
}

function time(at: number | null | undefined) {
    return at == null ? undefined : formatAsOfTime(at);
}
