import { NotificationsNotifyMeDataViewV1Schema } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import { isNotificationQuestionAnswerAction, readNotificationQuestionAnswer } from '@happier-dev/protocol/push/notificationQuestionActions';
import { SessionQuestionRequestCreatedAtSchema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { PUSH_NOTIFICATION_ACTION_IDS } from '@happier-dev/protocol/push/pushNotificationActions';
import { GuardStopWarningPushDataV1Schema, WorkflowRunUpdateNotificationV1Schema } from '@happier-dev/protocol/activity/webhookPayload';

import { normalizeServerUrl } from '@/sync/domains/server/activeServerSwitch';
import { coerceRelativeRoute } from '@/utils/path/routeUtils';

import { createWorkflowRunUpdateRoute, readWorkflowRunId } from '@/sync/domains/workflows/workflowRunRoute';

import type { ActivityWorkflowRunTarget, ParsedActivityInteraction } from './activityActionTypes';
import { createActivitySurfaceSessionRoute, parseActivitySurfaceSessionTarget } from './activitySurfaceTargets';

import { readActivityQuestionTarget } from './activityQuestionTarget';
import { createNotifyMeOpenRoute } from './notifyMeOpenRoute';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSessionId(data: unknown): string {
    if (!isRecord(data)) return '';
    return typeof data.sessionId === 'string' ? data.sessionId.trim() : '';
}

function readPrimarySessionId(data: unknown): string {
    if (!isRecord(data)) return '';
    return typeof data.primarySessionId === 'string' ? data.primarySessionId.trim() : '';
}

function readRequestId(data: unknown): string {
    if (!isRecord(data)) return '';
    if (typeof data.requestId === 'string') return data.requestId.trim();
    if (typeof data.permissionId === 'string') return data.permissionId.trim();
    return '';
}

function readTurnId(data: unknown): string {
    if (!isRecord(data)) return '';
    return typeof data.turnId === 'string' ? data.turnId.trim() : '';
}

function readServerId(data: unknown): string | null {
    if (!isRecord(data)) return null;
    const serverId = typeof data.serverId === 'string' ? data.serverId.trim() : '';
    return serverId || null;
}

function readWorkflowRunTarget(data: unknown): ActivityWorkflowRunTarget | null {
    if (!isRecord(data)) return null;
    if (data.topic === 'notify_me') {
        const runId = readWorkflowRunId(data.runId);
        return runId ? { runId } : null;
    }
    // Project the update fields into the strict schema alongside transport-owned Home data.

    const parsed = WorkflowRunUpdateNotificationV1Schema.safeParse({
        topic: data.topic,
        runId: data.runId,
        updateKind: data.updateKind,
        ...(data.reason === undefined ? {} : { reason: data.reason }),
    });
    if (!parsed.success) return null;
    const review = parsed.data.updateKind === 'review_required'
        ? WorkflowRunUpdateNotificationV1Schema.shape.review.safeParse(data.review) : null;
    return { runId: parsed.data.runId, updateKind: parsed.data.updateKind, ...(review?.success && review.data ? { review: review.data } : {}) };
}

function resolveRoute(data: unknown): string | null {
    if (!isRecord(data)) return null;
    if (data.topic === 'notify_me' && data.dataView !== undefined) {
        const view = NotificationsNotifyMeDataViewV1Schema.safeParse(data.dataView);
        if (!view.success) return null;
        return createNotifyMeOpenRoute({ kind: 'data_view', ...view.data }, readServerId(data));
    }
    if (typeof data.url === 'string' && data.url.trim()) {
        return coerceRelativeRoute(data.url);
    }
    const sessionId = readSessionId(data);
    return sessionId ? createActivitySurfaceSessionRoute(sessionId, readServerId(data)) : null;
}

function resolveServerUrl(data: unknown): string | null {
    if (!isRecord(data)) return null;
    const raw =
        typeof data.serverUrl === 'string'
            ? data.serverUrl
            : typeof data.server === 'string'
                ? data.server
                : '';
    const normalized = normalizeServerUrl(raw);
    return normalized ? normalized : null;
}

export function resolveActivitySurfaceRoute(actionIdentifier: string, data: unknown): string | null {
    if (actionIdentifier === 'open-inbox') {
        return '/inbox';
    }

    if (actionIdentifier === 'open-primary-session') {
        const primarySessionId = readPrimarySessionId(data) || readSessionId(data);
        return primarySessionId ? createActivitySurfaceSessionRoute(primarySessionId, readServerId(data)) : '/inbox';
    }

    if (actionIdentifier.startsWith('open-session:')) {
        const targetIdentity = parseActivitySurfaceSessionTarget(actionIdentifier);
        return targetIdentity
            ? createActivitySurfaceSessionRoute(targetIdentity.sessionId, targetIdentity.serverId ?? readServerId(data))
            : null;
    }

    return null;
}

export function parseActivityInteraction(params: Readonly<{
    actionIdentifier: string;
    defaultActionIdentifier: string;
    data: unknown;
    userText?: unknown;
}>): ParsedActivityInteraction | null {
    const actionIdentifier = params.actionIdentifier.trim() || params.defaultActionIdentifier;
    const isDefaultTap = actionIdentifier === params.defaultActionIdentifier;
    if (isRecord(params.data) && params.data.topic === 'guard_stop_warning') {
        const warning = GuardStopWarningPushDataV1Schema.safeParse(params.data);
        if (!warning.success) return null;
        const guardAction = actionIdentifier === PUSH_NOTIFICATION_ACTION_IDS.guardKeepRunningV1 ? 'keepRunning'
            : actionIdentifier === PUSH_NOTIFICATION_ACTION_IDS.guardStopNowV1 ? 'stopNow' : undefined;
        if (!isDefaultTap && !guardAction) return null;
        return { actionIdentifier, isDefaultTap, isOpenAction: isDefaultTap, route: resolveRoute(params.data),
            serverUrl: resolveServerUrl(params.data), permissionAction: null, workflowRun: null,
            ...(guardAction ? { guardAction } : {}) };
    }
    const permissionAction =
        actionIdentifier === PUSH_NOTIFICATION_ACTION_IDS.permissionAllowV1
            ? ('allow' as const)
            : actionIdentifier === PUSH_NOTIFICATION_ACTION_IDS.permissionDenyV1
                ? ('deny' as const)
                : null;
    const activitySurfaceRoute = resolveActivitySurfaceRoute(actionIdentifier, params.data);

    const workflowRun = readWorkflowRunTarget(params.data);
    const isQuestionAction = isNotificationQuestionAnswerAction(actionIdentifier);
    const answers = isQuestionAction && isRecord(params.data)
        ? readNotificationQuestionAnswer(params.data.questionAnswerV1, actionIdentifier, params.userText) : null;
    const isOpenAction =
        isDefaultTap
        || isQuestionAction && !answers
        || actionIdentifier === PUSH_NOTIFICATION_ACTION_IDS.userActionOpenV1
        || activitySurfaceRoute !== null
        || workflowRun !== null;
    if (!isOpenAction && permissionAction === null && !isQuestionAction) {
        return null;
    }

    const sessionId = readSessionId(params.data);
    const requestId = readRequestId(params.data);
    const turnId = readTurnId(params.data);
    const accountId = isRecord(params.data) && typeof params.data.accountId === 'string' ? params.data.accountId.trim() : '';
    const questionTarget = accountId && isRecord(params.data)
        && (params.data.kind === 'user_action' || params.data.type === 'user_action_request')
        && (readServerId(params.data) || resolveServerUrl(params.data))
        ? readActivityQuestionTarget({ sessionId, requestId, turnId, requestCreatedAt: params.data.requestCreatedAt })
        : undefined;
    const rawStamp = isRecord(params.data) ? params.data.requestCreatedAt : undefined;
    const stamp = rawStamp === undefined
        ? { success: true as const, data: undefined }
        : SessionQuestionRequestCreatedAtSchema.safeParse(rawStamp);
    const requestOccurrence = stamp.success && turnId && stamp.data !== undefined
        ? { requestCreatedAt: stamp.data } : {};
    const questionAction = stamp.success && answers && sessionId && requestId && turnId && accountId
        ? { sessionId, requestId, turnId, answers, ...requestOccurrence } : null;
    // A workflow Run is addressed by identity, so its route is derived here and
    // deliberately takes precedence over any `url` the payload carries.
    const route = workflowRun
        ? createWorkflowRunUpdateRoute(workflowRun, readServerId(params.data))
        : activitySurfaceRoute ?? resolveRoute(params.data);
    const resolvedPermissionAction =
        stamp.success && permissionAction && sessionId && requestId
            ? {
                action: permissionAction,
                sessionId,
                requestId,
                ...(turnId ? { turnId } : {}),
                ...requestOccurrence,
            }
            : null;

    if (!route && resolvedPermissionAction === null) {
        return null;
    }

    return {
        actionIdentifier,
        isDefaultTap,
        isOpenAction: isOpenAction || isQuestionAction && !questionAction || permissionAction !== null && !stamp.success,
        route,
        serverUrl: resolveServerUrl(params.data),
        permissionAction: resolvedPermissionAction,
        ...(isQuestionAction ? { questionAction } : {}),
        ...(questionTarget ? { questionTarget } : {}),
        workflowRun,
    };
}
