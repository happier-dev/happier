import { MachineVitalsPushRoutingDataV1Schema, readMachineVitalsPushVolumeIdV1 } from '@happier-dev/protocol/activity/webhookPayload';
import { resolveHref } from 'expo-router/build/link/href';

import {
    resolveActivityInteractionCommand,
    type ActivityInteractionCommand,
} from '@/activity/actions/resolveActivityInteractionCommand';
import { normalizeServerUrl } from '@/sync/domains/server/activeServerSwitch';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';

import { resolveIncomingActivityRemoteAlert } from './remoteAlerts/activityRemoteAlertRouting';
import { resolveIncomingMachineRemoteAlert } from './remoteAlerts/machineRemoteAlertRouting';
import { machinePageHref, machineResourceAlertTab } from '@/components/machines/page/machinePageHref';
import { resolveNotificationSavedHome } from './resolveNotificationSavedHome';
import type { PluginNotificationPushContextV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1 } from '@happier-dev/protocol/push/encryptedPushContentSchemaV1';
import type { AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { readPushTapRouteV1 } from '@happier-dev/protocol/push/pushTapRouteDataV1';
import { parsePluginNotificationButtonId, PUSH_NOTIFICATION_ACTION_IDS } from '@happier-dev/protocol/push/pushNotificationActions';
import { resolveServerProfileForPortableIdentity } from '@/sync/domains/server/serverProfiles';
import { getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { resolveConnectedServiceProfileActionRoute } from '@/sync/domains/connectedServices/resolveConnectedServiceProfileActionRoute';
import { buildNumberCheckHref } from '@/components/workflows/checks/numberCheckRoute';
import { buildServiceCheckHref } from '@/components/projects/deployments/deploymentNavigation';
import { resolveInboxItemPageRoute, resolveInboxNoticePageRoute } from '@/components/inbox/inboxItemFocus';
import { createActivitySurfaceSessionRoute } from '@/activity/actions/activitySurfaceTargets';
import { createNotifyMeOpenRoute } from '@/activity/actions/notifyMeOpenRoute';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isUnsafeNotificationServerUrl(serverUrl: string): boolean {
    const normalized = normalizeServerUrl(serverUrl);
    if (!normalized) return true;
    try {
        const url = new URL(normalized);
        const host = url.hostname.trim().toLowerCase();
        return isLoopbackHostname(host) || host === '0.0.0.0';
    } catch {
        return true;
    }
}

function readNotificationActionIdentifier(params: Readonly<{
    response: unknown;
    defaultActionIdentifier: string;
}>): string {
    if (!isRecord(params.response)) return params.defaultActionIdentifier;
    const raw = typeof params.response.actionIdentifier === 'string' ? params.response.actionIdentifier : '';
    return raw.trim() || params.defaultActionIdentifier;
}

function readNotificationId(params: Readonly<{ response: unknown }>): string | null {
    if (!isRecord(params.response)) return null;
    const notification = params.response.notification;
    if (!isRecord(notification)) return null;
    const request = notification.request;
    if (!isRecord(request)) return null;
    const identifier = request.identifier;
    const raw = typeof identifier === 'string' ? identifier : '';
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
}

function readNotificationData(params: Readonly<{ response: unknown }>): unknown {
    if (!isRecord(params.response)) return null;
    const notification = params.response.notification;
    if (!isRecord(notification)) return null;
    const request = notification.request;
    if (!isRecord(request)) return null;
    const content = request.content;
    if (!isRecord(content)) return null;
    if (typeof content.dataString === 'string') {
        try { return JSON.parse(content.dataString); } catch { return null; }
    }
    return content.data;
}

export type ProtectedNumberCheckTap = Readonly<{
    check: AutomationTriggerReferenceV1;
    data: Readonly<Record<string, unknown>>;
}>;

export type ParsedNotificationTap = Readonly<{
    command: ActivityInteractionCommand;
    dedupeKey: string | null;
    actionIdentifier?: string;
    accountId?: string | null;
    noticeKind?: 'managed_machine_deletion';
    protectedNumberCheck?: ProtectedNumberCheckTap;
}>;

function readPluginButtonPress(actionIdentifier: string, notification: PluginNotificationPushContextV1 | undefined) {
    const button = parsePluginNotificationButtonId(actionIdentifier);
    return button && notification && button.pluginId === notification.pluginId && button.categoryId === notification.categoryId
        ? { notification, buttonId: button.buttonId } : null;
}

export function parseNotificationTap(params: Readonly<{
    response: unknown;
    defaultActionIdentifier: string;
}>): ParsedNotificationTap | null {
    const actionIdentifier = readNotificationActionIdentifier(params);
    const data = readNotificationData({ response: params.response });
    const notificationId = readNotificationId({ response: params.response });
    const dedupeKey = notificationId ? `${notificationId}:${actionIdentifier}` : null;
    // Topics routed from their exact data read through the protocol route table, which also
    // ignores the delivery-only fields of a protected push.
    const route = readPushTapRouteV1(data);
    if (route === 'malformed') return { command: { kind: 'ignore', reason: 'malformed' }, dedupeKey };
    if (route?.topic === 'plugin_session') {
        const session = route;
        const press = readPluginButtonPress(actionIdentifier, session.data.pluginNotification);
        if (actionIdentifier !== params.defaultActionIdentifier && !press) return { command: { kind: 'ignore', reason: 'unknown_action' }, dedupeKey };
        const home = resolveNotificationSavedHome({ serverId: session.data.serverId, serverUrl: session.data.serverUrl ?? '' });
        if (!home) return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        return { command: { kind: 'openNotice', serverId: home.id, serverUrl: home.serverUrl, accountId: session.data.accountId,
            route: createActivitySurfaceSessionRoute(session.data.sessionId, home.id), defaultSessionId: session.data.sessionId,
            ...(press ? { pluginNotificationPress: press } : {}) },
            dedupeKey, actionIdentifier, accountId: session.data.accountId };
    }
    if (route?.topic === 'account_notice') {
        const notice = route;
        // Plugin buttons never enter Session permission response admission.
        const press = readPluginButtonPress(actionIdentifier, notice.data.pluginNotification);
        const signOut = actionIdentifier === PUSH_NOTIFICATION_ACTION_IDS.accountSignInSignOutV1
            && notice.data.source.kind === 'host' && notice.data.source.topic === 'account_sign_in';
        if (actionIdentifier !== params.defaultActionIdentifier && !press && !signOut) return { command: { kind: 'ignore', reason: 'unknown_action' }, dedupeKey };
        const home = resolveNotificationSavedHome({ serverId: notice.data.serverId, serverUrl: notice.data.serverUrl ?? '' });
        if (!home) return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        return { command: { kind: 'openNotice', serverId: home.id, serverUrl: home.serverUrl, accountId: notice.data.accountId,
            route: resolveInboxNoticePageRoute(notice.data.artifactId, { kind: 'account_notice.v1',
                source: notice.data.source, ...(notice.data.page ? { page: notice.data.page } : {}) }, home.id),
            ...(press ? { pluginNotificationPress: press } : {}) },
            dedupeKey, actionIdentifier, accountId: notice.data.accountId };
    }
    if (route?.topic === 'notify_me' && (route.data.numberCheck || route.data.dataView)) {
        if (actionIdentifier !== params.defaultActionIdentifier) return { command: { kind: 'ignore', reason: 'unknown_action' }, dedupeKey };
        const { dataView, numberCheck, crossing, serverId, serverUrl, homeServerIdentityId, accountId } = route.data;
        const home = resolveNotificationSavedHome({ serverId, serverUrl: serverUrl ?? '', homeServerIdentityId });
        if (!home || !accountId) return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        const href = numberCheck ? buildNumberCheckHref({ ...numberCheck, serverId: home.id, crossing })
            : dataView ? createNotifyMeOpenRoute({ kind: 'data_view', ...dataView }, home.id) : null;
        if (!href) return { command: { kind: 'ignore', reason: 'malformed' }, dedupeKey };
        return { command: { kind: 'openNotice', serverId: home.id, serverUrl: home.serverUrl, accountId, route: href },
            dedupeKey, accountId,
            ...(numberCheck && isRecord(data) && Object.hasOwn(data, ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1)
                ? { protectedNumberCheck: { check: numberCheck, data } } : {}) };
    }
    if (route?.topic === 'workflow_run_update') {
        const { homeServerIdentityId, serverId, serverUrl, accountId } = route.data;
        const home = homeServerIdentityId === undefined ? null
            : resolveNotificationSavedHome({ homeServerIdentityId, serverId, serverUrl: serverUrl ?? '' });
        if (homeServerIdentityId !== undefined && !home) return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        return { command: resolveActivityInteractionCommand({ actionIdentifier, defaultActionIdentifier: params.defaultActionIdentifier,
            data: home ? { ...route.data, serverId: home.id, serverUrl: home.serverUrl } : route.data, requireKnownIdentity: false }),
            dedupeKey, accountId, actionIdentifier };
    }
    if (route?.topic === 'guard_stop_warning') {
        const warning = route;
        const home = resolveNotificationSavedHome({ serverId: warning.data.serverId, serverUrl: warning.data.serverUrl ?? '' });
        if (!home) return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        return { command: resolveActivityInteractionCommand({ actionIdentifier, defaultActionIdentifier: params.defaultActionIdentifier,
            data: { ...warning.data, serverId: home.id, serverUrl: home.serverUrl }, requireKnownIdentity: false }),
            dedupeKey, accountId: warning.data.accountId };
    }
    if (route?.topic === 'resource_limit') {
        if (actionIdentifier !== params.defaultActionIdentifier) return { command: { kind: 'ignore', reason: 'unknown_action' }, dedupeKey };
        const { serverId, serverUrl, homeServerIdentityId, accountId, machineId, kind } = route.data;
        const home = resolveNotificationSavedHome({ serverId, serverUrl: serverUrl ?? '', homeServerIdentityId });
        if (!home) return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        const details = isRecord(data) ? data : undefined;
        const phase = MachineVitalsPushRoutingDataV1Schema.shape.phase.safeParse(details?.phase).data;
        const tab = machineResourceAlertTab(kind, phase, readMachineVitalsPushVolumeIdV1(route.data, details));
        return { command: { kind: 'openMachine', machineId, serverId: home.id, serverUrl: home.serverUrl, tab,
            route: machinePageHref({ door: 'rail', target: { machineId, serverId: home.id }, tab }) },
            dedupeKey, accountId };
    }
    if (route?.topic === 'home_check') {
        const { serverId, accountId, automationId, triggerId } = route.data;
        const home = resolveServerProfileForPortableIdentity(serverId);
        if (home.kind !== 'resolved') return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        if (actionIdentifier !== params.defaultActionIdentifier) return { command: { kind: 'ignore', reason: 'unknown_action' }, dedupeKey };
        return { command: { kind: 'openNotice', serverId: home.profile.id, serverUrl: home.profile.serverUrl, accountId,
            route: buildServiceCheckHref({ automationId, triggerId }) }, dedupeKey, accountId };
    }
    if (route?.topic === 'connected_service_credential_health' && !route.data.sessionId) {
        const { homeServerIdentityId, serverUrl, accountId, serviceId, profileId } = route.data;
        const home = resolveNotificationSavedHome({ serverId: null, serverUrl: serverUrl ?? '', homeServerIdentityId });
        if (!home || !accountId) return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        if (actionIdentifier !== params.defaultActionIdentifier) return { command: { kind: 'ignore', reason: 'unknown_action' }, dedupeKey };
        return { command: { kind: 'openNotice', serverId: home.id, serverUrl: home.serverUrl, accountId,
            route: resolveHref(resolveConnectedServiceProfileActionRoute({ serviceId, profileId }, getConnectedServiceRegistrySnapshot().entries)) },
            dedupeKey, accountId };
    }

    // A deletion warning names its saved Home by the local profile or the Home's portable identity.
    if (isRecord(data) && data.topic === undefined && typeof data.managedId === 'string' && data.managedId
        && typeof data.accountId === 'string' && data.accountId.trim()
        && (typeof data.homeServerIdentityId === 'string' || (typeof data.serverId === 'string' && data.serverId.trim()))) {
        if (actionIdentifier !== params.defaultActionIdentifier) return { command: { kind: 'ignore', reason: 'unknown_action' }, dedupeKey };
        const home = resolveNotificationSavedHome({
            serverId: typeof data.serverId === 'string' ? data.serverId : undefined,
            homeServerIdentityId: typeof data.homeServerIdentityId === 'string' ? data.homeServerIdentityId : undefined,
            serverUrl: '',
        });
        if (!home) return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        const accountId = data.accountId.trim();
        return { command: { kind: 'openNotice', serverId: home.id, serverUrl: home.serverUrl, accountId,
            route: resolveInboxItemPageRoute({ kind: 'managed_machine', serverId: home.id, id: data.managedId }) },
            dedupeKey, accountId, noticeKind: 'managed_machine_deletion' };
    }

    const machineAlert = resolveIncomingMachineRemoteAlert(data);
    if (machineAlert.kind !== 'not_machine_alert') {
        if (machineAlert.kind === 'unroutable') return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        if (actionIdentifier !== params.defaultActionIdentifier) return { command: { kind: 'ignore', reason: 'unknown_action' }, dedupeKey };
        const tab = { id: 'overview' } as const;
        return { command: { kind: 'openMachine', machineId: machineAlert.alert.machineId, serverId: machineAlert.serverId, serverUrl: machineAlert.serverUrl,
            tab, route: machinePageHref({ door: 'rail', target: { machineId: machineAlert.alert.machineId, serverId: machineAlert.serverId }, tab }) },
            dedupeKey, accountId: machineAlert.alert.accountId };
    }

    // A Home-submitted collaborator alert names its Home by portable identity.
    // Qualify it through the existing profile owner first, then reuse the one
    // interaction resolver; an unresolvable Home never falls back to the active
    // Home (Lane 09C §10.4).
    const remoteAlert = resolveIncomingActivityRemoteAlert(data);
    if (remoteAlert.kind !== 'not_remote_alert') {
        if (remoteAlert.kind === 'unroutable') {
            return { command: { kind: 'ignore', reason: 'unknown_server' }, dedupeKey };
        }
        const { alert } = remoteAlert.target;
        const question = alert.v === 2 && alert.event.type === 'user_action_request' ? alert.event : undefined;
        const command = resolveActivityInteractionCommand({
            actionIdentifier,
            defaultActionIdentifier: params.defaultActionIdentifier,
            data: {
                sessionId: remoteAlert.target.address.sessionId,
                serverId: remoteAlert.target.address.serverId,
                serverUrl: remoteAlert.target.serverUrl,
                accountId: alert.accountId,
                ...(question ? { kind: 'user_action', requestId: question.requestId, turnId: question.turnId,
                    requestCreatedAt: question.requestCreatedAt } : {}),
            },
            requireKnownIdentity: false,
        });
        return {
            command: remoteAlert.target.discussionId && command.kind === 'openSession'
                ? {
                    ...command,
                    route: buildScopedSessionRouteHref({
                        sessionId: command.sessionId,
                        serverId: command.serverId,
                        suffix: `/discussions/${encodeURIComponent(remoteAlert.target.discussionId)}`,
                        query: { sourceSurface: 'collaboration' },
                    }),
                }
                : command,
            dedupeKey,
            accountId: remoteAlert.target.alert.accountId,
        };
    }

    const command = resolveActivityInteractionCommand({
        actionIdentifier,
        defaultActionIdentifier: params.defaultActionIdentifier,
        data,
        userText: isRecord(params.response) ? params.response.userText : undefined,
        requireKnownIdentity: false,
    });

    return { command, dedupeKey, actionIdentifier,
        accountId: isRecord(data) && typeof data.accountId === 'string' ? data.accountId.trim() : null };
}
