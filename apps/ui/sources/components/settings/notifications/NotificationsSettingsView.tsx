import * as React from 'react';

import { Platform } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { useFeatureDetails } from '@/hooks/server/useFeatureDetails';
import { useLocalSetting, useSettingsSelector } from '@/sync/domains/state/storage';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { schedulePushTokenReconciliation } from '@/sync/engine/account/syncAccount';
import { supportsDesktopNotificationPermission } from '@/activity/notifications/channels/tauriNotificationPlugin';
import { readAccountAttentionDeliveryPolicy } from '@happier-dev/protocol/account/settings/accountSettings';
import { DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS, type LiveActivityRemoteUpdateCapabilityDiagnostics } from '@happier-dev/protocol/activity/live/remoteUpdateCapabilities';
import { findBuiltinNotificationChannel } from '@happier-dev/protocol/actions/settings/prepareAccountNotificationChannelAction';
import { ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import type { WebhookNotificationChannelRecordV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { NotificationConfigurationActionOutputSchemas,
    type NotificationChannelConfigurationPatch, type NotificationConfigurationActionId } from '@happier-dev/protocol/actions/notificationConfigurationActionFamily';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { presentActionTurnedOffNoticeIfOff } from '@/sync/ops/actions/actionTurnedOffNotice';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useNotificationChannelCatalog } from '@/sync/store/useNotificationChannelCatalog';
import { refreshNotificationChannelCatalog } from '@/sync/engine/settings/notificationChannelCatalogEngine';
import { Modal } from '@/modal';

import { ActivitySurfacesSettingsSection } from './ActivitySurfacesSettingsSection';
import { NotificationBadgesSection } from './NotificationBadgesSection';
import { NotificationForegroundBehaviorSection } from './NotificationForegroundBehaviorSection';
import { NotificationLiveActivityRemoteUpdatesSection } from './NotificationLiveActivityRemoteUpdatesSection';
import { NotificationLocalDeviceSection } from './NotificationLocalDeviceSection';
import { NotificationDesktopPermissionSection } from './NotificationDesktopPermissionSection';
import { NotificationPushSection } from './NotificationPushSection';
import { NotificationRemoteAlertsSection } from './NotificationRemoteAlertsSection';
import { useRemoteAlertRegistrationStatus } from './useRemoteAlertRegistrationStatus';
import { NotificationQuietHoursSection } from './NotificationQuietHoursSection';
import { NotificationSoundsSection } from './NotificationSoundsSection';
import { readAccountNotificationPreference, updateAccountNotificationPreferencesFromChannelPatch,
    type NotificationSoundPreset } from './notificationPreferences';
import type { SettingRef } from '@/components/settings/catalog/settingDeclarations';
import { NotificationTypesSection, type NotificationTypeEventId } from './NotificationTypesSection';
import { NotificationWebhooksSection, type ExecuteNotificationConfigurationMutation } from './NotificationWebhooksSection';
import type { ExecuteWebhookTest } from './WebhookTestSend';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayLabel, resolveHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { NOTIFICATIONS_SETTINGS } from '@/components/settings/notifications/notificationsSettings';
import { settingRendersOnHost } from '@/components/settings/catalog/settingDeclarations';
import { SettingSection } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';

export const NotificationsSettingsView = React.memo(function NotificationsSettingsView() {
    const router = useRouter();
    const settings = useSettingsSelector((settings) => ({
        attentionDeliveryPolicyV1: settings.attentionDeliveryPolicyV1,
        sessionRemoteAlertsEnabled: settings.sessionRemoteAlertsEnabled,
    }), ["attentionDeliveryPolicyV1","sessionRemoteAlertsEnabled"]);
    const localSettings = {
        deviceRemoteAlertsEnabled: useLocalSetting('deviceRemoteAlertsEnabled'),
        attentionDeviceOverridesV1: useLocalSetting('attentionDeviceOverridesV1'),
        activitySurfacesEnabled: useLocalSetting('activitySurfacesEnabled'),
        liveActivitiesEnabled: useLocalSetting('liveActivitiesEnabled'),
        widgetsEnabled: useLocalSetting('widgetsEnabled'),
        liveActivitiesStrategy: useLocalSetting('liveActivitiesStrategy'),
        activitySurfaceTapTarget: useLocalSetting('activitySurfaceTapTarget'),
        activitySurfacePrivacyMode: useLocalSetting('activitySurfacePrivacyMode'),
        liveActivitiesMode: useLocalSetting('liveActivitiesMode'),
        liveActivitiesMaxConcurrent: useLocalSetting('liveActivitiesMaxConcurrent'),
        liveActivitiesShowPreviewText: useLocalSetting('liveActivitiesShowPreviewText'),
        liveActivitiesAllowActionButtons: useLocalSetting('liveActivitiesAllowActionButtons'),
        liveActivitiesIncludeReady: useLocalSetting('liveActivitiesIncludeReady'),
        liveActivitiesIncludeThinking: useLocalSetting('liveActivitiesIncludeThinking'),
        widgetsPresetMode: useLocalSetting('widgetsPresetMode'),
        widgetsShowPreviewText: useLocalSetting('widgetsShowPreviewText'),
        widgetsShowMachinePath: useLocalSetting('widgetsShowMachinePath'),
    };
    const deviceRemoteAlertsEnabled = localSettings.deviceRemoteAlertsEnabled;
    const attentionDeviceOverrides = localSettings.attentionDeviceOverridesV1;
    const scope = useAccountSettingsScope();
    const channelCatalog = useNotificationChannelCatalog(scope);
    const execution = useMountedActionExecution(scope);
    const { execute: executeAction, ready: actionReady, approval: actionApproval, isCurrent, getSignal } = execution;
    const [pendingBuiltinEdits, setPendingBuiltinEdits] = React.useState<ReadonlyArray<Readonly<{
        owner: typeof getSignal;
        patch: NotificationChannelConfigurationPatch;
    }>>>([]);
    const { setSetting: writeSetting, approval: settingApproval } = useSettingActionFeedback();
    const approval = settingApproval.approvalPending ? settingApproval : actionApproval;
    const executeNotificationAction = React.useCallback(async (actionId: NotificationConfigurationActionId, input: unknown,
        operation?: Parameters<typeof executeAction>[2]) => {
        if (!actionReady) return null;
        const fallback = t('common.requestFailed');
        try {
            const result = await executeAction(actionId, input, operation);
            if (!isCurrent()) return null;
            if (!result.ok) {
                if (result.errorCode === 'action_account_scope_changed' || isActionApprovalDeclinedErrorCode(result.errorCode)) return null;
                if (presentActionTurnedOffNoticeIfOff(result, actionId)) return null;
                const message = resolveActionExecutionFailureMessage(result, fallback, { closedCodesOnly: true });
                Modal.alert(t('common.error'), message ?? fallback);
                return null;
            }
            return result.result;
        } catch (error) {
            if (isCurrent()) {
                Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, fallback, { closedCodesOnly: true }));
            }
            return null;
        }
    }, [actionReady, executeAction, isCurrent]);
    const executeMutation = React.useCallback<ExecuteNotificationConfigurationMutation>(async mutation => {
        const result = await executeNotificationAction(mutation.actionId, mutation.input);
        return result === null ? null : NotificationConfigurationActionOutputSchemas[mutation.actionId].parse(result);
    }, [executeNotificationAction]);
    const executeWebhookTest = React.useCallback<ExecuteWebhookTest>(async channelId => {
        const result = await executeNotificationAction('notifications.webhooks.test', { channelId });
        return result === null ? null : NotificationConfigurationActionOutputSchemas['notifications.webhooks.test'].parse(result);
    }, [executeNotificationAction]);
    const activeServer = useActiveServerSnapshot();
    useServerProfilesGeneration();
    // The canonical Home naming owner: the published or user-given name, else "this Home" in a sentence
    // and "This Home" as a detail value — never the address.
    const activeHomeProfile = getServerProfileById(activeServer.serverId);
    const activeHomeName = resolveHomeDisplayLabel(activeHomeProfile, activeServer.serverId);
    const activeHomeInSentence = resolveHomeDisplayName(activeHomeProfile) ?? t('settingsAccount.thisHome');
    const followingEnabled = useFeatureEnabled('sessions.following', {
        scopeKind: 'spawn',
        serverId: activeServer.serverId,
    });

    const attentionPolicy = React.useMemo(
        () => readAccountAttentionDeliveryPolicy(settings),
        [settings],
    );
    const webhookChannels = React.useMemo(
        () => channelCatalog.channels.filter((channel): channel is WebhookNotificationChannelRecordV1 => (
            channel.kind === 'webhook'
        )),
        [channelCatalog.channels],
    );
    const savedBuiltin = findBuiltinNotificationChannel(channelCatalog.channels);
    const catalogPending = channelCatalog.status === 'loading' && !savedBuiltin;
    const pushPolicy = React.useMemo(() => {
        let latest: NotificationChannelConfigurationPatch | undefined;
        if (savedBuiltin) {
            for (const { owner, patch } of pendingBuiltinEdits) {
                if (owner !== getSignal) continue;
                latest = { ...latest, ...patch, topics: { ...latest?.topics, ...patch.topics } };
            }
        }
        return latest ? updateAccountNotificationPreferencesFromChannelPatch(attentionPolicy, latest) : attentionPolicy;
    }, [attentionPolicy, getSignal, pendingBuiltinEdits, savedBuiltin]);
    const pushEnabled = savedBuiltin !== undefined && readAccountNotificationPreference(pushPolicy, 'pushEnabled') === true;
    const remoteAlerts = useRemoteAlertRegistrationStatus({
        enabled: followingEnabled,
        serverId: activeServer.serverId,
        deviceEnabled: deviceRemoteAlertsEnabled,
    });
    const liveActivityRemoteUpdateDiagnostics =
        useFeatureDetails<LiveActivityRemoteUpdateCapabilityDiagnostics>({
            featureId: 'app.ui.liveActivities',
            fallback: DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS,
            select: (features) => features.capabilities.liveActivities.remoteUpdates,
        });

    const openPushTroubleshooting = React.useCallback(() => {
        router.push('/settings/notifications/push');
    }, [router]);

    const updateBuiltin = React.useCallback(async (patch: NotificationChannelConfigurationPatch) => {
        if (!actionReady) return null;
        const edit = { owner: getSignal, patch };
        const withdraw = () => setPendingBuiltinEdits(edits => edits.filter(pending => pending !== edit));
        setPendingBuiltinEdits(edits => [...edits, edit]);
        try {
            return await executeNotificationAction(ACCOUNT_NOTIFICATION_CONFIGURATION_ACTION_IDS.updateExpoPush, { patch },
                { onApprovalPending: withdraw });
        } finally {
            withdraw();
        }
    }, [actionReady, executeNotificationAction, getSignal]);

    const setPushEnabled = React.useCallback(async (enabled: boolean) => {
        if (!await updateBuiltin({ enabled })) return;
        schedulePushTokenReconciliation();
        if (!enabled) return;
        // Enabling push here is the user's demonstrated intent, so it is the right moment to ask
        // the OS, with no question of our own before it. Registration itself never prompts, so without this the
        // setting could be on while the OS permission was never requested.
        await executeNotificationAction('notifications.push.permission.request', {});
    }, [updateBuiltin, executeNotificationAction]);

    const setExpoPushEventEnabled = React.useCallback(async (event: NotificationTypeEventId, enabled: boolean) => {
        if (event === 'follow_update') { await writeSetting(NOTIFICATIONS_SETTINGS.settings.following, enabled); return; }
        const topic = event === 'permission_request' ? 'permissionRequest' : event === 'user_action_request' ? 'userActionRequest' : 'ready';
        await updateBuiltin({ topics: { [topic]: enabled } });
    }, [writeSetting, updateBuiltin]);

    const setExpoPushReadyPreviewEnabled = React.useCallback(async (enabled: boolean) => {
        await updateBuiltin({ readyIncludeMessageText: enabled });
    }, [updateBuiltin]);

    const setExpoPushRequestPreviewEnabled = React.useCallback(async (enabled: boolean) => {
        await updateBuiltin({ requestIncludeMessageText: enabled });
    }, [updateBuiltin]);

    const setMessageContentEnabled = React.useCallback((enabled: boolean) => {
        void writeSetting(NOTIFICATIONS_SETTINGS.settings.typesMessageContent, enabled);
    }, [writeSetting]);

    const setMachinesEnabled = React.useCallback(async (enabled: boolean) => {
        await updateBuiltin({ topics: { machines: enabled } });
    }, [updateBuiltin]);

    const setAllSounds = React.useCallback((preset: NotificationSoundPreset) => {
        void writeSetting(NOTIFICATIONS_SETTINGS.settings.soundPreset, preset);
    }, [writeSetting]);

    const setEventSound = React.useCallback((setting: SettingRef, soundId: string) => {
        void writeSetting(setting, soundId);
    }, [writeSetting]);

    const setDeviceSoundsEnabled = React.useCallback((enabled: boolean) => {
        void writeSetting(NOTIFICATIONS_SETTINGS.settings.deviceEnabled, enabled);
    }, [writeSetting]);

    const setInAppSounds = React.useCallback((enabled: boolean) => {
        void writeSetting(NOTIFICATIONS_SETTINGS.settings.inAppSounds, enabled);
    }, [writeSetting]);

    const setSoundVolume = React.useCallback((volume: number) => {
        void writeSetting(NOTIFICATIONS_SETTINGS.settings.soundVolume, volume);
    }, [writeSetting]);

    const showIosActivitySurfaceSections = settingRendersOnHost(NOTIFICATIONS_SETTINGS.settings.liveActivitiesEnabled);
    const showSharedDesktopActivitySurfaceSettings = !showIosActivitySurfaceSections
        && settingRendersOnHost(NOTIFICATIONS_SETTINGS.settings.enabled);

    return (
        <ItemList style={{ paddingTop: 0 }} testID="settings-notifications-screen">
            <SettingsPageHeader description={t('settingsNotifications.pageDescription')} />
            {approval.approvalId && scope ? (
                <ActionApprovalPendingNotice testID="settings-notifications-approval-pending"
                    message={t('secrets.catalog.approvalPending')}
                    onOpenApproval={() => router.pushRetainingCurrent(`/inbox/approvals/${encodeURIComponent(approval.approvalId!)}?serverId=${encodeURIComponent(scope.serverId)}`)} />
            ) : null}
            {supportsDesktopNotificationPermission() ? (
                <NotificationDesktopPermissionSection />
            ) : null}
            <NotificationPushSection
                homeName={activeHomeInSentence}
                pushEnabled={pushEnabled}
                pending={catalogPending}
                setPushEnabled={setPushEnabled}
                openPushTroubleshooting={openPushTroubleshooting}
                mutePhoneWhenComputerFocused={attentionPolicy.mutePhoneWhenComputerFocused === true}
                setMutePhoneWhenComputerFocused={(enabled) => { void writeSetting(NOTIFICATIONS_SETTINGS.settings.mutePhoneWhenComputerFocused, enabled); }}
            />
            <NotificationTypesSection
                policy={pushPolicy}
                hasBuiltin={savedBuiltin !== undefined}
                pushEnabled={pushEnabled}
                pending={catalogPending}
                setEventEnabled={setExpoPushEventEnabled}
                setReadyPreviewEnabled={setExpoPushReadyPreviewEnabled}
                setRequestPreviewEnabled={setExpoPushRequestPreviewEnabled}
                setMessageContentEnabled={setMessageContentEnabled}
                setMachinesEnabled={setMachinesEnabled}
            />
            <NotificationSoundsSection
                key={scope ? serverAccountScopeKeySuffix(scope) : null}
                accountScope={scope}
                policy={attentionPolicy}
                deviceOverrides={attentionDeviceOverrides}
                setAllSounds={setAllSounds}
                setEventSound={setEventSound}
                setDeviceSoundsEnabled={setDeviceSoundsEnabled}
                setInAppSounds={setInAppSounds}
                setVolume={setSoundVolume}
            />
            <NotificationQuietHoursSection
                policy={attentionPolicy}
                deviceOverride={attentionDeviceOverrides.quietHoursOverride}
                setAccountQuietHours={(value) => writeSetting(NOTIFICATIONS_SETTINGS.settings.quietHoursAccount, value)}
                setDeviceQuietHoursOverride={(quietHoursOverride) => writeSetting(NOTIFICATIONS_SETTINGS.settings.quietHoursDevice, quietHoursOverride)}
            />
            <SettingSection section={NOTIFICATIONS_SETTINGS.sectionRefs.remoteAlerts}>
            {followingEnabled ? <NotificationRemoteAlertsSection
                homeName={activeHomeName}
                accountEnabled={settings.sessionRemoteAlertsEnabled}
                deviceEnabled={deviceRemoteAlertsEnabled}
                nativeDevice={settingRendersOnHost(NOTIFICATIONS_SETTINGS.settings.device)}
                registration={remoteAlerts.registration}
                setAccountEnabled={async (enabled) => {
                    if (await writeSetting(NOTIFICATIONS_SETTINGS.settings.account, enabled)) schedulePushTokenReconciliation();
                }}
                setDeviceEnabled={async (enabled) => {
                    if (await writeSetting(NOTIFICATIONS_SETTINGS.settings.device, enabled)) schedulePushTokenReconciliation();
                }}
                refresh={() => {
                    schedulePushTokenReconciliation();
                    remoteAlerts.refresh();
                }}
            /> : (
                <ItemGroup title={t('settingsNotifications.remoteAlerts.title')}>
                    <Item
                        testID="settings-notifications-remote-unavailable"
                        title={t('settingsNotifications.remoteAlerts.unavailable')}
                        mode="info"
                        showChevron={false}
                    />
                </ItemGroup>
            )}
            </SettingSection>
            <NotificationLocalDeviceSection
                localSettings={localSettings}
                setSetting={writeSetting}
            />
            <NotificationForegroundBehaviorSection
                localSettings={localSettings}
                setSetting={writeSetting}
            />
            <NotificationBadgesSection
                localSettings={localSettings}
                setSetting={writeSetting}
            />
            {showIosActivitySurfaceSections ? (
                <>
                    <ActivitySurfacesSettingsSection
                        localSettings={localSettings}
                        setSetting={writeSetting}
                    />
                    <NotificationLiveActivityRemoteUpdatesSection
                        policy={attentionPolicy}
                        deviceModeOverride={attentionDeviceOverrides.liveActivities.remoteUpdateModeOverride}
                        diagnostics={liveActivityRemoteUpdateDiagnostics}
                    />
                </>
            ) : showSharedDesktopActivitySurfaceSettings ? (
                <ActivitySurfacesSettingsSection
                    localSettings={localSettings}
                    setSetting={writeSetting}
                    renderMode="shared_only"
                />
            ) : null}
            <NotificationWebhooksSection
                webhookChannels={webhookChannels}
                executeMutation={executeMutation}
                executeTest={executeWebhookTest}
                canMutate={channelCatalog.status === 'ready' && !channelCatalog.stale}
                readState={channelCatalog.status === 'loading' || channelCatalog.status === 'ready' ? channelCatalog.status : 'unavailable'}
                retryRead={() => { if (scope) void refreshNotificationChannelCatalog(scope); }}
            />
        </ItemList>
    );
});
