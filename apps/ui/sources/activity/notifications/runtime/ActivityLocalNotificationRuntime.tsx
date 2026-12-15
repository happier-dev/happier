import * as React from 'react';

import { Platform } from 'react-native';

import { storage, useLocalSetting, useSettings } from '@/sync/domains/state/storage';
import { getActiveViewingSessionId } from '@/sync/domains/session/activeViewingSession';
import { getActiveServerUrl } from '@/sync/domains/server/serverProfiles';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { randomUUID } from '@/platform/randomUUID';
import { isTauriDesktop } from '@/utils/platform/tauri';
import { isHostActivelyViewed } from '@/utils/runtime/isRuntimeActive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { buildActivityLocalNotificationContent } from '../buildActivityLocalNotificationContent';
import { resolveForegroundNotificationBehavior, type ForegroundNotificationBehavior } from '../resolveForegroundNotificationBehavior';
import { sendExpoLocalNotification } from '../channels/sendExpoLocalNotification';
import { sendTauriLocalNotification } from '../channels/sendTauriLocalNotification';
import { sendWebLocalNotification } from '../channels/sendWebLocalNotification';
import { publishWebFocusedTabPresence, readFocusedWebTabBehavior } from './webFocusedTabPresence';
import { subscribeActivityLocalNotifications, type ActivityLocalNotificationEvent } from './activityLocalNotificationBus';
import { useDesktopNotificationClickRouting } from './useDesktopNotificationClickRouting';
import { navigateToLocalNotificationSession } from './navigateToLocalNotificationSession';
import { usePresentedAgentRequestSettlement } from './usePresentedAgentRequestSettlement';

type ActivityLocalNotificationSettings = Readonly<{
    localNotificationsEnabled: boolean;
    localNotificationsShowReady: boolean;
    localNotificationsShowReadyMessageText: boolean;
    localNotificationsShowRequestMessageText: boolean;
    localNotificationsShowPendingPermissionRequests: boolean;
    localNotificationsShowPendingUserActionRequests: boolean;
}>;

function useActivityLocalNotificationSettings(): ActivityLocalNotificationSettings {
    const localNotificationsEnabled = useLocalSetting('localNotificationsEnabled');
    const localNotificationsShowReady = useLocalSetting('localNotificationsShowReady');
    const localNotificationsShowReadyMessageText = useLocalSetting('localNotificationsShowReadyMessageText');
    const localNotificationsShowRequestMessageText = useLocalSetting('localNotificationsShowRequestMessageText');
    const localNotificationsShowPendingPermissionRequests = useLocalSetting('localNotificationsShowPendingPermissionRequests');
    const localNotificationsShowPendingUserActionRequests = useLocalSetting('localNotificationsShowPendingUserActionRequests');

    return React.useMemo(
        () => ({
            localNotificationsEnabled,
            localNotificationsShowReady,
            localNotificationsShowReadyMessageText,
            localNotificationsShowRequestMessageText,
            localNotificationsShowPendingPermissionRequests,
            localNotificationsShowPendingUserActionRequests,
        }),
        [
            localNotificationsEnabled,
            localNotificationsShowPendingPermissionRequests,
            localNotificationsShowPendingUserActionRequests,
            localNotificationsShowReady,
            localNotificationsShowReadyMessageText,
            localNotificationsShowRequestMessageText,
        ],
    );
}

function shouldNotifyForEvent(
    localSettings: ActivityLocalNotificationSettings,
    event: ActivityLocalNotificationEvent,
): boolean {
    if (localSettings.localNotificationsEnabled === false) {
        return false;
    }

    if (event.kind === 'ready') {
        return localSettings.localNotificationsShowReady !== false;
    }

    if (event.requestKind === 'permission') {
        return localSettings.localNotificationsShowPendingPermissionRequests !== false;
    }

    return localSettings.localNotificationsShowPendingUserActionRequests !== false;
}

function shouldSuppressSameSessionNotification(event: ActivityLocalNotificationEvent): boolean {
    if (getActiveViewingSessionId() !== event.sessionId) {
        return false;
    }

    // Browser web notifies for the open session too (subject to the in-app notification setting).
    // The desktop app keeps same-session suppression while its window is actively viewed.
    if (Platform.OS === 'web') {
        return isTauriDesktop() && isHostActivelyViewed();
    }

    return true;
}

/**
 * Every open tab delivers the same event, and the browser replaces a notification with the same
 * tag, so an event-scoped tag shows one notification per event without merging distinct events.
 */
function resolveWebNotificationTag(event: ActivityLocalNotificationEvent): string | undefined {
    if (event.kind === 'agent-request') {
        return `happier:${event.sessionId}:request:${event.occurrenceId ?? event.requestId}`;
    }

    if (event.readyEventSeq !== undefined) {
        return `happier:${event.sessionId}:ready:seq:${event.readyEventSeq}`;
    }
    const lastMessageId = event.messages?.at(-1)?.id;
    return lastMessageId ? `happier:${event.sessionId}:ready:${lastMessageId}` : undefined;
}

/**
 * The in-app choice applies while someone is using this browser tab or desktop window, or while
 * another same-origin Happier browser tab is actively focused. Native applies it via Expo.
 */
function resolveDocumentHostForegroundBehavior(browserTabId: string): ForegroundNotificationBehavior {
    const state = storage.getState();
    if (isHostActivelyViewed()) {
        return resolveForegroundNotificationBehavior({
            localSettings: state.localSettings,
            accountSettings: state.settings,
        });
    }
    if (!isTauriDesktop()) {
        return readFocusedWebTabBehavior({ excludeTabId: browserTabId }) ?? 'full';
    }
    return 'full';
}

export function ActivityLocalNotificationRuntime(): React.ReactElement | null {
    const localSettings = useActivityLocalNotificationSettings();
    const localNotificationsForegroundBehavior = useLocalSetting('localNotificationsForegroundBehavior');
    const settings = useSettings();
    const reconcilePresentedRequests = usePresentedAgentRequestSettlement();
    const browserTabId = React.useMemo(() => randomUUID(), []);
    const focusedTabPresenceSyncRef = React.useRef<(() => void) | null>(null);
    useDesktopNotificationClickRouting();

    React.useEffect(() => {
        if (Platform.OS !== 'web' || isTauriDesktop()) {
            return;
        }
        const publisher = publishWebFocusedTabPresence({
            tabId: browserTabId,
            readBehavior: () => {
                const state = storage.getState();
                return resolveForegroundNotificationBehavior({
                    localSettings: state.localSettings,
                    accountSettings: state.settings,
                });
            },
        });
        focusedTabPresenceSyncRef.current = publisher.syncNow;
        return () => {
            focusedTabPresenceSyncRef.current = null;
            publisher.dispose();
        };
    }, [browserTabId]);

    React.useEffect(() => {
        focusedTabPresenceSyncRef.current?.();
    }, [
        localSettings.localNotificationsEnabled,
        localNotificationsForegroundBehavior,
        settings.notificationsSettingsV1,
    ]);

    React.useEffect(() => {
        return subscribeActivityLocalNotifications((event) => {
            if (!shouldNotifyForEvent(localSettings, event)) {
                return;
            }

            if (shouldSuppressSameSessionNotification(event)) {
                return;
            }

            if (Platform.OS === 'web') {
                focusedTabPresenceSyncRef.current?.();
            }
            const foregroundBehavior = Platform.OS === 'web'
                ? resolveDocumentHostForegroundBehavior(browserTabId)
                : 'full';
            if (foregroundBehavior === 'off') {
                return;
            }

            const state = storage.getState();
            const session = state.sessions[event.sessionId] ?? state.sessionListRenderables[event.sessionId];
            const notification = buildActivityLocalNotificationContent({
                event,
                session,
                serverUrl: getActiveServerUrl(),
                accountId: getActiveServerAccountScope()?.accountId,
                includeReadyMessageText: localSettings.localNotificationsShowReadyMessageText !== false,
                includeRequestMessageText: localSettings.localNotificationsShowRequestMessageText !== false,
            });

            if (isTauriDesktop()) {
                fireAndForget(sendTauriLocalNotification({
                    title: notification.title,
                    body: notification.body,
                    data: notification.data,
                }), { tag: 'ActivityLocalNotificationRuntime.sendTauriLocalNotification' });
                return;
            }

            if (Platform.OS === 'web') {
                fireAndForget(sendWebLocalNotification({
                    title: notification.title,
                    body: notification.body,
                    tag: resolveWebNotificationTag(event),
                    silent: foregroundBehavior === 'silent',
                    onClick: () => {
                        fireAndForget(navigateToLocalNotificationSession(notification.data, () => false), { tag: 'notificationSessionNavigation' });
                    },
                }), { tag: 'ActivityLocalNotificationRuntime.sendWebLocalNotification' });
                return;
            }

            fireAndForget(sendExpoLocalNotification({
                title: notification.title,
                body: notification.body,
                data: notification.data,
                categoryIdentifier: notification.expo.categoryIdentifier,
                channelId: notification.expo.channelId,
            }).then(reconcilePresentedRequests), { tag: 'ActivityLocalNotificationRuntime.sendExpoLocalNotification' });
        });
    }, [browserTabId, localSettings, reconcilePresentedRequests]);

    return null;
}
