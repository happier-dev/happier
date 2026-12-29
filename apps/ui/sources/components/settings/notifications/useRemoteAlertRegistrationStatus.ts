import * as React from 'react';
import type { PushTokensRemoteAlertProjectionV2 } from '@happier-dev/protocol/push/pushTokenRegistration';
import { deriveAccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';

import { readActivityNotificationCapabilities } from '../../../../modules/happier-activity-notifications';
import { resolveDeviceRemoteAlertNativeConsumer } from '@/activity/delivery/deriveDeviceRemoteAlertPolicy';
import { readExpoPushToken } from '@/activity/notifications/permission/pushNotificationAccess';
import { fetchPushTokensRemoteAlertProjection } from '@/sync/api/session/apiPush';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useSettingsSelector, useStorage } from '@/sync/domains/state/storage';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';

import type { RemoteAlertRegistrationStatus } from './NotificationRemoteAlertsSection';

type ConfirmedRegistration = Readonly<{
    scope: ServerAccountScope;
    policy: PushTokensRemoteAlertProjectionV2['accountRemoteAlerts'];
    deviceEnrolled: boolean;
}>;

function readCurrentNativeCapabilities() {
    try { return readActivityNotificationCapabilities(); } catch { return null; }
}

/** Shows the existing policy and token registration, with explicit recovery through the Settings owner. */
export function useRemoteAlertRegistrationStatus(input: Readonly<{
    enabled: boolean;
    serverId: string;
    deviceEnabled: boolean;
}>): Readonly<{ registration: RemoteAlertRegistrationStatus; refresh: () => void }> {
    const scope = useAccountSettingsScope();
    const policyStatus = useStorage(state => state.settingsRemoteAlertPolicyStatus);
    // Supported older servers omit the optional currentness fact. Only that
    // seam needs the incumbent exact-version re-read.
    const unmarkedSettingsVersion = useStorage(state => state.settingsRemoteAlertPolicyStatus == null ? state.settingsVersion : null);
    const policySyncPending = useStorage(state => {
        const status = state.accountSettingsSyncStatus;
        return (status.state === 'retrying' || status.state === 'failed')
            && (status.pendingServerKeys === undefined || status.pendingServerKeys.some(key =>
                key === 'sessionRemoteAlertsEnabled' || key === 'attentionDeliveryPolicyV1' || key === 'machineOfflineAlertsV1'));
    });
    const effectivePolicy = useSettingsSelector(deriveAccountRemoteAlertPolicyV1, [
        'sessionRemoteAlertsEnabled', 'attentionDeliveryPolicyV1', 'notificationsSettingsV1', 'machineOfflineAlertsV1',
    ], undefined, areSnapshotProjectionsEquivalent);
    const [native, setNative] = React.useState(readCurrentNativeCapabilities);
    const [confirmed, setConfirmed] = React.useState<ConfirmedRegistration | null>(null);
    const [refreshing, setRefreshing] = React.useState(false);
    const requestRef = React.useRef<AbortController | null>(null);

    const refreshRegistration = React.useCallback((observedStaleVersion?: number) => {
        requestRef.current?.abort();
        if (!input.enabled) {
            setConfirmed(null);
            setRefreshing(false);
            return;
        }
        const controller = new AbortController();
        requestRef.current = controller;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!scope || !areServerProfileIdentifiersEquivalent(scope.serverId, input.serverId)
            || !lifetime?.isCurrent() || !areServerAccountScopesEqual(scope, lifetime.scope)) {
            setConfirmed(null);
            setRefreshing(false);
            return;
        }
        // Native support can become available after this hook mounts when the Activity
        // environment finishes preparing. Refresh is the incumbent re-probe boundary.
        setNative(readCurrentNativeCapabilities());
        const retirement = lifetime.onRetire(() => controller.abort());
        setRefreshing(true);
        void (async () => {
            try {
                if (observedStaleVersion !== undefined) {
                    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                    const account = await captureLazyActionAccountContext(scope.serverId, controller.signal, undefined, scope);
                    try {
                        await account.mutateRawSettings(raw => ({ ...raw }), {
                            signal: controller.signal,
                            repairRemoteAlertPolicy: { observedStaleVersion },
                        });
                    } finally { account.dispose(); }
                }
                const projection = await runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch }, async (authority) => (
                    fetchPushTokensRemoteAlertProjection({ token: authority.context.token }, authority.request, {
                        accountId: authority.scope.accountId,
                        readTransport: authority.readTransport,
                        signal: controller.signal,
                        fresh: !authority.readTransport,
                    })
                ));
                if (controller.signal.aborted || !lifetime.isCurrent()) return;
                const refreshedNative = readCurrentNativeCapabilities();
                setNative(refreshedNative);
                const token = refreshedNative && projection ? await readExpoPushToken() : null;
                if (controller.signal.aborted || !lifetime.isCurrent()) return;
                const nativeConsumer = refreshedNative ? resolveDeviceRemoteAlertNativeConsumer(refreshedNative) : null;
                const deviceEnrolled = Boolean(refreshedNative && token?.ok && projection?.tokens.some((row) => (
                    row.token === token.token && row.remoteAlerts?.enabled === true && row.remoteAlerts.nativeConsumer === nativeConsumer
                )));
                setConfirmed(projection ? { scope, policy: projection.accountRemoteAlerts, deviceEnrolled } : null);
            } catch {
                if (!controller.signal.aborted && lifetime.isCurrent()) setConfirmed(null);
            } finally {
                retirement.dispose();
                if (!controller.signal.aborted) setRefreshing(false);
            }
        })();
    }, [scope, input.enabled, input.serverId]);

    React.useEffect(() => {
        refreshRegistration();
        return () => requestRef.current?.abort();
    }, [refreshRegistration, unmarkedSettingsVersion, effectivePolicy, input.deviceEnabled]);

    const current = confirmed && areServerAccountScopesEqual(confirmed.scope, scope)
        && areServerProfileIdentifiersEquivalent(confirmed.scope.serverId, input.serverId) ? confirmed : null;
    const expectsPolicy = effectivePolicy !== null;
    const expectsEnrollment = input.deviceEnabled && expectsPolicy;
    const pending = policySyncPending || Boolean(current && expectsPolicy !== ((policyStatus ?? current.policy.status) !== 'disabled'));
    const accountPolicy = !current ? (refreshing ? 'loading' : 'unavailable')
        : pending ? 'pending' : policyStatus ?? current.policy.status;
    const deviceEnrollment: RemoteAlertRegistrationStatus['deviceEnrollment'] = !native
        ? 'unavailable'
        : !current
            ? (refreshing ? 'loading' : 'unavailable')
            : expectsEnrollment !== current.deviceEnrolled
                ? (expectsEnrollment ? 'enrolling' : 'removing')
                : expectsEnrollment ? 'enrolled' : 'disabled';

    return {
        registration: input.enabled ? {
            accountPolicy,
            supported: current !== null,
            nativeAvailable: native !== null,
            deviceEnrollment,
            refreshing,
        } : {
            accountPolicy: 'unavailable',
            supported: false,
            nativeAvailable: native !== null,
            deviceEnrollment: 'unavailable',
            refreshing: false,
        },
        refresh: () => refreshRegistration(accountPolicy === 'stale' ? current?.policy.settingsVersion : undefined),
    };
}
