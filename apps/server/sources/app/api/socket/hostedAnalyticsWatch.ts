import type { Server, Socket } from 'socket.io';
import { createCoalescedScheduler } from '@happier-dev/plugin-sdk/async';
import {
    HOSTED_ANALYTICS_CHANGED_EVENT_V1, HOSTED_ANALYTICS_WATCH_EVENT_V1, HostedAnalyticsWatchV1Schema,
    type HostedAnalyticsWatchResultV1,
} from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { inReadSnapshot } from '@/storage/inTx';
import { isPresentUserAuthTokenKind } from '@/app/api/utils/requirePresentUser';
import { admitHostedAnalyticsReadInTx } from '@/app/deployments/hostedAnalyticsReadAdmission';
import { log } from '@/utils/logging/log';

const peerEvent = 'happier:hosted-analytics-changed:v1';

/** Reconstructible invalidation for live readers on this process and its existing Socket.IO peers. */
export function createHostedAnalyticsWatch(io: Server, clustered: boolean) {
    const interested = new Map<string, Set<() => void>>();
    const receive = (environmentId: unknown) => {
        if (typeof environmentId !== 'string') return;
        interested.get(environmentId)?.forEach(trigger => trigger());
    };
    if (clustered) io.on(peerEvent, receive);
    const reportFailure = () => log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_watch_unavailable' });

    return {
        publish(environmentId: string) {
            receive(environmentId);
            if (clustered) io.serverSideEmit(peerEvent, environmentId);
        },
        reconcile() {
            for (const listeners of interested.values()) listeners.forEach(trigger => trigger());
        },
        register(socket: Socket, packetAdmission: Promise<boolean>) {
            const subscriptions = new Map<string, () => void>();
            socket.once('disconnect', () => subscriptions.forEach(dispose => dispose()));
            socket.on(HOSTED_ANALYTICS_WATCH_EVENT_V1, (value: unknown, ack: unknown) => {
                const reply = (result: HostedAnalyticsWatchResultV1) => { if (typeof ack === 'function') ack(result); };
                const parsed = HostedAnalyticsWatchV1Schema.safeParse(value);
                if (!parsed.success) { reply({ ok: false, code: 'invalid_request' }); return; }
                const { subscriptionId, active, serverId, environmentId } = parsed.data;
                subscriptions.get(subscriptionId)?.();
                if (!active) { reply({ ok: true }); return; }
                if (typeof ack !== 'function') return;
                const readAdmission = () => inReadSnapshot(tx => admitHostedAnalyticsReadInTx(tx, socket.data.userId, {
                    serverId, environmentId,
                }, {
                    authenticationAuthority: socket.data.authAuthority,
                    authenticationEvidence: socket.data.authTokenAuthenticationEvidence,
                    legacyHomeCredential: socket.data.authTokenLegacy === true,
                    authenticatedTokenEpoch: socket.data.tokenEpoch,
                }, process.env));
                const isCurrent = () => socket.connected && subscriptions.get(subscriptionId) === dispose;
                let listeners: Set<() => void> | undefined;
                const scheduler = createCoalescedScheduler({
                    drain: async () => {
                        // Each hint is a new, finite observation. Qualify against current source
                        // access before disclosing that a batch arrived, including after Team revocation.
                        const admitted = await readAdmission();
                        if (!isCurrent()) return;
                        if (!admitted.ok) {
                            dispose();
                            return;
                        }
                        socket.emit(HOSTED_ANALYTICS_CHANGED_EVENT_V1, { v: 1, subscriptionId });
                    },
                    onError: reportFailure,
                });
                const dispose = () => {
                    subscriptions.delete(subscriptionId);
                    scheduler.dispose();
                    listeners?.delete(scheduler.trigger);
                    if (listeners?.size === 0) interested.delete(environmentId);
                };
                subscriptions.set(subscriptionId, dispose);
                void (async () => {
                    if (!(await packetAdmission) || !isCurrent()
                        || !isPresentUserAuthTokenKind(socket.data.authTokenKind)) {
                        return { ok: false, code: 'not_allowed' } as const;
                    }
                    const admitted = await readAdmission();
                    if (!admitted.ok) return { ok: false, code: admitted.code } as const;
                    if (!isCurrent()) return { ok: false, code: 'closed' } as const;
                    listeners = interested.get(environmentId) ?? new Set();
                    listeners.add(scheduler.trigger);
                    interested.set(environmentId, listeners);
                    return { ok: true } as const;
                })().then(result => {
                    if (!result.ok && isCurrent()) dispose();
                    reply(result);
                }).catch(() => {
                    if (isCurrent()) dispose();
                    reportFailure();
                    reply({ ok: false, code: 'hosted_analytics_watch_unavailable' });
                });
            });
        },
    };
}
