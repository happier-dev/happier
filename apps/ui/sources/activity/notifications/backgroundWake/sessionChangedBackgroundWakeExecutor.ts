import type { SessionChangedWakeV1 } from '@happier-dev/protocol/push/sessionChangedWake';

import type { ExpoNotificationsModule } from '@/utils/platform/loadExpoNotifications';

import {
    readBackgroundPayloadEnvelope,
    readSessionChangedBackgroundWakePayload,
    type SessionChangedBackgroundWakeResult,
    type SessionChangedWakeReconciler,
} from './defineSessionChangedBackgroundWakeTask';

async function reconcileExactHomeSession(wake: SessionChangedWakeV1): Promise<boolean> {
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    const result = await getSyncSingleton().ensureSessionVisibleForMessageRoute(wake.sessionId, {
        forceRefresh: true,
        hydrateMessages: true,
        ...(wake.alert === 'muted' || wake.finished ? { awaitMessageHydration: true } : {}),
        ...(wake.serverId ? { serverId: wake.serverId } : {}),
    });
    return result.kind === 'available';
}

export async function executeSessionChangedBackgroundWakePayload(params: Readonly<{
    payload: unknown;
    reconcile?: SessionChangedWakeReconciler;
    notifications?: Pick<ExpoNotificationsModule, 'dismissNotificationAsync' | 'getPresentedNotificationsAsync'>;
}>): Promise<SessionChangedBackgroundWakeResult> {
    const { resolveIncomingMachineRemoteAlert } = await import('../remoteAlerts/machineRemoteAlertRouting');
    const machine = readBackgroundPayloadEnvelope(params.payload, (raw) => {
        const incoming = resolveIncomingMachineRemoteAlert(raw);
        return incoming.kind === 'not_machine_alert' ? null : incoming;
    });
    if (machine) {
        if (machine.kind !== 'routable' || machine.alert.phase !== 'recovered') return { action: 'ignore', reason: 'machine_unavailable' };
        const [
            notifications,
            { resolveServerCredentialAccountScope },
            { readExactHomeAccountSettings },
        ] = await Promise.all([
            params.notifications ? Promise.resolve(params.notifications) : import('@/utils/platform/loadExpoNotifications').then((m) => m.loadExpoNotifications()),
            import('@/sync/domains/scope/serverCredentialAccountScope'),
            import('@/activity/delivery/useExactHomeAccountSettings'),
        ]);
        const scope = await resolveServerCredentialAccountScope(machine.serverId);
        if (scope.kind !== 'bound' || scope.scope.accountId !== machine.alert.accountId || !readExactHomeAccountSettings(scope.scope)) {
            return { action: 'ignore', reason: 'machine_unavailable' };
        }
        const presented = await notifications.getPresentedNotificationsAsync();
        for (const notification of presented) {
            const notice = resolveIncomingMachineRemoteAlert(notification.request.content.data);
            if (notice.kind !== 'routable' || notice.alert.phase !== 'offline'
                || notice.alert.serverId !== machine.alert.serverId || notice.alert.accountId !== machine.alert.accountId
                || notice.alert.machineId !== machine.alert.machineId) continue;
            // Listing notices and each earlier dismissal can await native work. Re-admit the exact Account/Home before every outward dismissal.
            const currentScope = await resolveServerCredentialAccountScope(machine.serverId);
            const current = resolveIncomingMachineRemoteAlert(machine.alert);
            if (currentScope.kind !== 'bound' || currentScope.scope.accountId !== machine.alert.accountId
                || !readExactHomeAccountSettings(currentScope.scope) || current.kind !== 'routable' || current.serverId !== machine.serverId) {
                return { action: 'ignore', reason: 'machine_unavailable' };
            }
            // iOS's OS request id is not the payload's stable thread/tag identity.
            await notifications.dismissNotificationAsync(notification.request.identifier);
        }
        return { action: 'dismissed', serverId: machine.serverId, machineId: machine.alert.machineId };
    }
    const wake = readSessionChangedBackgroundWakePayload(params.payload);
    if (!wake) return { action: 'ignore', reason: 'not_a_session_changed_wake' };
    const reconcile = params.reconcile ?? reconcileExactHomeSession;
    const reconciled = wake.alert === 'muted'
        ? await (async () => {
            const [{ withMutedActivityLocalNotifications }, { getActiveServerSnapshot }] = await Promise.all([
                import('../runtime/activityLocalNotificationBus'),
                import('@/sync/domains/server/serverProfiles'),
            ]);
            return withMutedActivityLocalNotifications({
                serverId: wake.serverId ?? getActiveServerSnapshot().serverId,
                sessionId: wake.sessionId,
            }, () => reconcile(wake));
        })()
        : await reconcile(wake);
    if (!reconciled) return { action: 'ignore', reason: 'session_unavailable' };
    if (wake.serverId && wake.finished && wake.alert !== 'muted') {
        const [{ resolveServerCredentialAccountScope }, { notifyActivityReady }] = await Promise.all([
            import('@/sync/domains/scope/serverCredentialAccountScope'),
            import('../runtime/activityLocalNotificationBus'),
        ]);
        const scope = await resolveServerCredentialAccountScope(wake.serverId);
        if (scope.kind === 'bound' && scope.scope.accountId === wake.finished.accountId) {
            notifyActivityReady({ serverId: wake.serverId, sessionId: wake.sessionId }, undefined,
                { sequenceDomain: 'session_transcript', sequence: wake.finished.occurrence.messageSeq }, wake.finished.occurrence.localId);
        }
    }
    if (wake.serverId) {
        const notifications = params.notifications
            ? params.notifications
            : await import('@/utils/platform/loadExpoNotifications').then((m) => m.loadExpoNotifications());
        const presented = await notifications.getPresentedNotificationsAsync();
        if (presented.length > 0) {
            const { reconcileGuardStopWarningNotifications } = await import('../guardStopWarningLifecycle');
            await reconcileGuardStopWarningNotifications({
                notifications: {
                    getPresentedNotificationsAsync: async () => presented,
                    dismissNotificationAsync: (identifier) => notifications.dismissNotificationAsync(identifier),
                },
                session: { serverId: wake.serverId, sessionId: wake.sessionId },
            });
        }
    }
    return {
        action: 'reconciled',
        sessionId: wake.sessionId,
        ...(wake.serverId ? { serverId: wake.serverId } : {}),
    };
}
