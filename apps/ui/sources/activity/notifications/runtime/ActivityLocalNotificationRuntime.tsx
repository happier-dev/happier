import * as React from 'react';

import { Platform } from 'react-native';

import { storage } from '@/sync/domains/state/storage';
import { isBrowserLocalSettingsRuntime, loadLocalSettings } from '@/sync/domains/state/persistence';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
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
import { hasFocusedWebNotificationTab, publishWebFocusedTabPresence } from './webFocusedTabPresence';
import { subscribeActivityLocalNotifications, type ActivityLocalNotificationEvent } from './activityLocalNotificationBus';
import { useDesktopNotificationClickRouting } from './useDesktopNotificationClickRouting';
import { navigateToLocalNotificationSession } from './navigateToLocalNotificationSession';
import { usePresentedAgentRequestSettlement } from './usePresentedAgentRequestSettlement';

function shouldNotifyForEvent(
    localSettings: LocalSettings,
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
 * Tabs may receive the same event within one Home Account. Include that audience in the browser's
 * replacement key so an occurrence in a shared Session stays distinct across Accounts.
 */
function resolveWebNotificationTag(
    event: ActivityLocalNotificationEvent,
    scope: ReturnType<typeof readBrowserNotificationScope>,
    serverUrl: string,
): string | undefined {
    const address = [scope?.serverId ?? serverUrl, scope?.accountId ?? null, event.sessionId];
    if (event.kind === 'agent-request') {
        return JSON.stringify([...address, 'request', event.occurrenceId ?? event.requestId]);
    }

    if (event.readyEventSeq !== undefined) {
        return JSON.stringify([...address, 'ready', event.readyEventSeq]);
    }
    const lastMessageId = event.messages?.at(-1)?.id;
    return lastMessageId ? JSON.stringify([...address, 'ready', lastMessageId]) : undefined;
}

/**
 * The in-app choice applies while someone is using this browser tab or desktop window, or while
 * a browser tab for the same server and account is actively focused. Native applies it via Expo.
 */
function resolveDocumentHostForegroundBehavior(
    localSettings: LocalSettings,
    accountSettings: ReturnType<typeof storage.getState>['settings'],
    scope: ReturnType<typeof readBrowserNotificationScope>,
    browserTabId: string,
): ForegroundNotificationBehavior {
    const hasFocusedHost = isHostActivelyViewed()
        || (scope !== null && !isTauriDesktop() && hasFocusedWebNotificationTab(scope, browserTabId));
    if (!hasFocusedHost) return 'full';

    return resolveForegroundNotificationBehavior({
        localSettings,
        accountSettings,
    });
}

function readBrowserNotificationScope() {
    const scope = getActiveServerAccountScope();
    return scope ? { ...scope, serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId) } : null;
}

export function ActivityLocalNotificationRuntime(): React.ReactElement | null {
    const reconcilePresentedRequests = usePresentedAgentRequestSettlement();
    const browserTabId = React.useMemo(() => randomUUID(), []);
    useDesktopNotificationClickRouting();

    React.useEffect(() => {
        if (Platform.OS !== 'web' || isTauriDesktop()) {
            return;
        }
        const publisher = publishWebFocusedTabPresence({
            tabId: browserTabId,
            readScope: readBrowserNotificationScope,
        });
        const unsubscribeServer = subscribeActiveServer(publisher.syncNow);
        const unsubscribeProfileScope = storage.subscribe((state, previous) => {
            if (state.profileScope?.serverId !== previous.profileScope?.serverId
                || state.profileScope?.accountId !== previous.profileScope?.accountId) {
                publisher.syncNow();
            }
        });
        return () => {
            unsubscribeProfileScope();
            unsubscribeServer();
            publisher.dispose();
        };
    }, [browserTabId]);

    React.useEffect(() => {
        return subscribeActivityLocalNotifications((event) => {
            const state = storage.getState();
            const localSettings = isBrowserLocalSettingsRuntime() ? loadLocalSettings() : state.localSettings;
            if (!shouldNotifyForEvent(localSettings, event)) {
                return;
            }

            if (shouldSuppressSameSessionNotification(event)) {
                return;
            }

            const scope = readBrowserNotificationScope();
            const foregroundBehavior = Platform.OS === 'web'
                ? resolveDocumentHostForegroundBehavior(localSettings, state.settings, scope, browserTabId)
                : 'full';
            if (foregroundBehavior === 'off') {
                return;
            }

            const serverUrl = getActiveServerUrl();
            const session = state.sessions[event.sessionId] ?? state.sessionListRenderables[event.sessionId];
            const notification = buildActivityLocalNotificationContent({
                event,
                session,
                serverUrl,
                accountId: scope?.accountId,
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
                    tag: resolveWebNotificationTag(event, scope, serverUrl),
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
    }, [browserTabId, reconcilePresentedRequests]);

    return null;
}
