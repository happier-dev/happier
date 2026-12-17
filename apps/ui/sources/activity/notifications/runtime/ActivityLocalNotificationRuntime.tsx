import * as React from 'react';

import { DEFAULT_NOTIFICATIONS_SETTINGS_V1 } from '@happier-dev/protocol';
import { Platform } from 'react-native';

import { storage, useLocalSetting, useSetting } from '@/sync/domains/state/storage';
import { getActiveViewingSessionId } from '@/sync/domains/session/activeViewingSession';
import { getActiveServerUrl, resolveServerProfileScopeIdForIdentifier, subscribeActiveServer } from '@/sync/domains/server/serverProfiles';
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
import { publishWebFocusedTabPresence, readFocusedWebTabPreferences } from './webFocusedTabPresence';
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
 * a browser tab for the same server and account is actively focused. Native applies it via Expo.
 */
function resolveDocumentHostForegroundBehavior(browserTabId: string): ForegroundNotificationBehavior {
    if (isHostActivelyViewed()) {
        const state = storage.getState();
        return resolveForegroundNotificationBehavior({
            localSettings: state.localSettings,
            accountSettings: state.settings,
        });
    }
    const scope = isTauriDesktop() ? null : readBrowserNotificationScope();
    if (!scope) return 'full';

    const preferences = readFocusedWebTabPreferences({ scope, excludeTabId: browserTabId });
    if (!preferences) return 'full';

    return resolveForegroundNotificationBehavior({
        localSettings: preferences,
        accountSettings: {
            notificationsSettingsV1: {
                ...DEFAULT_NOTIFICATIONS_SETTINGS_V1,
                foregroundBehavior: preferences.accountForegroundBehavior ?? DEFAULT_NOTIFICATIONS_SETTINGS_V1.foregroundBehavior,
            },
        },
    });
}

function readBrowserNotificationScope() {
    const scope = getActiveServerAccountScope();
    return scope ? { ...scope, serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId) } : null;
}

export function ActivityLocalNotificationRuntime(): React.ReactElement | null {
    const localSettings = useActivityLocalNotificationSettings();
    const localNotificationsForegroundBehavior = useLocalSetting('localNotificationsForegroundBehavior');
    const accountForegroundBehavior = useSetting('notificationsSettingsV1').foregroundBehavior;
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
            readScope: readBrowserNotificationScope,
            readPreferences: () => {
                const state = storage.getState();
                return {
                    localNotificationsEnabled: state.localSettings.localNotificationsEnabled,
                    localNotificationsForegroundBehavior: state.localSettings.localNotificationsForegroundBehavior,
                    accountForegroundBehavior: state.settings.notificationsSettingsV1.foregroundBehavior,
                };
            },
        });
        const unsubscribeServer = subscribeActiveServer(publisher.syncNow);
        const unsubscribeProfileScope = storage.subscribe((state, previous) => {
            if (state.profileScope?.serverId !== previous.profileScope?.serverId
                || state.profileScope?.accountId !== previous.profileScope?.accountId) {
                publisher.syncNow();
            }
        });
        focusedTabPresenceSyncRef.current = publisher.syncNow;
        return () => {
            focusedTabPresenceSyncRef.current = null;
            unsubscribeProfileScope();
            unsubscribeServer();
            publisher.dispose();
        };
    }, [browserTabId]);

    React.useEffect(() => {
        focusedTabPresenceSyncRef.current?.();
    }, [
        localSettings.localNotificationsEnabled,
        localNotificationsForegroundBehavior,
        accountForegroundBehavior,
    ]);

    React.useEffect(() => {
        return subscribeActivityLocalNotifications((event) => {
            if (!shouldNotifyForEvent(localSettings, event)) {
                return;
            }

            if (shouldSuppressSameSessionNotification(event)) {
                return;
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
