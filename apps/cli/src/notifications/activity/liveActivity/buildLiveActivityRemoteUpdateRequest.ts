import { createHash, randomUUID } from 'node:crypto';

import { HAPPIER_FOCUS_LIVE_ACTIVITY_NAME, HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS, LIVE_ACTIVITY_ALERT_TITLE_MAX_LENGTH, LIVE_ACTIVITY_ALERT_BODY_MAX_LENGTH, LiveActivityRemoteUpdateRequestV1Schema, projectHappierFocusLiveActivityContent, projectLiveActivityAsk, truncateLiveActivityText } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { readSessionPresentationStateWorkStatusV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { resolveExpoNotificationSoundName } from '@happier-dev/protocol/push/pushNotificationActions';
import { resolveAttentionPushSoundId } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import type { AttentionDeliveryDecision, HappierFocusLiveActivityAttentionState, HappierFocusLiveActivityContentStateV1, LiveActivityRemoteTransportMode, LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';

import { logger } from '@/ui/logger';

import type { ActivityNotificationEvent } from '../activityNotificationEvent';
import { buildActivityNotificationContent } from '../buildActivityNotificationContent';

type LiveActivityInterruptiveAlert =
  NonNullable<Extract<LiveActivityRemoteUpdateRequestV1, { event: 'update' }>['interruptiveAlert']>;
type LiveActivityNotificationEvent = Exclude<
  ActivityNotificationEvent,
  Readonly<{ topic: 'service_health' | 'plugin_notification' | 'follow_update' | 'workflow_run_update' | 'notify_me' | 'connected_service_usage' | 'guard_stop_warning' | 'guard_attention' | 'machine_guard_activity' | 'resource_limit' }>
>;

function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > 0 ? normalized : null;
}

function resolveTransportMode(mode: string | null | undefined): LiveActivityRemoteTransportMode | null {
  if (
    mode === 'hosted_happier_relay'
    || mode === 'direct_apns'
    || mode === 'background_wake_best_effort'
  ) {
    return mode;
  }
  return null;
}

function resolveAttentionState(event: ActivityNotificationEvent): HappierFocusLiveActivityAttentionState {
  if (event.topic === 'permission_request') return 'permission_required';
  if (event.topic === 'user_action_request') return 'action_required';
  return 'unread';
}

function resolveTitle(params: Readonly<{
  event: LiveActivityNotificationEvent;
  previewBehavior: AttentionDeliveryDecision['previewBehavior'];
}>): string {
  if (params.previewBehavior === 'status_only') return '';
  return normalizeText(params.event.sessionTitle)
    ?? HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS.title;
}

function resolveSubtitle(params: Readonly<{
  event: ActivityNotificationEvent;
  previewBehavior: AttentionDeliveryDecision['previewBehavior'];
}>): string | null {
  if (params.previewBehavior !== 'include_preview') return null;
  const { event } = params;
  if (event.topic === 'ready') {
    return normalizeText(event.waitingForCommandLabel);
  }
  if (event.topic === 'permission_request' || event.topic === 'user_action_request') {
    return normalizeText(event.toolName);
  }
  return null;
}

function resolveGenericStatusText(event: ActivityNotificationEvent): string {
  if (event.topic === 'ready') return 'Ready';
  if (event.topic === 'permission_request') return 'Permission required';
  if (event.topic === 'connected_service_account_switch') return 'Provider account switched';
  if (event.topic === 'connected_service_quota_blocked') return 'Provider quota blocked';
  if (event.topic === 'connected_service_quota_recovered') return 'Provider quota recovered';
  return 'Action required';
}

function resolveStatusText(params: Readonly<{
  event: ActivityNotificationEvent;
  notificationBody: string;
  previewBehavior: AttentionDeliveryDecision['previewBehavior'];
}>): string | null {
  if (params.previewBehavior !== 'include_preview') {
    return resolveGenericStatusText(params.event);
  }
  return normalizeText(params.notificationBody);
}

function resolvePreviewText(params: Readonly<{
  event: ActivityNotificationEvent;
  notificationBody: string;
  toolDetails?: string | null;
  previewBehavior: AttentionDeliveryDecision['previewBehavior'];
}>): string | null {
  if (params.previewBehavior !== 'include_preview') return null;
  if (params.event.topic === 'ready') {
    return normalizeText(params.event.assistantPreviewText);
  }
  return normalizeText(params.toolDetails) ?? normalizeText(params.notificationBody);
}

function buildSnapshotFingerprint(contentState: HappierFocusLiveActivityContentStateV1): string {
  const { generatedAt: _generatedAt, staleAt: _staleAt, ...stableContentState } = contentState;
  return `sha256:${createHash('sha256').update(JSON.stringify(stableContentState)).digest('hex')}`;
}

function resolveInterruptiveAlert(params: Readonly<{
  event: ActivityNotificationEvent;
  decision: AttentionDeliveryDecision;
  title: string;
  body: string;
}>): LiveActivityInterruptiveAlert | undefined {
  if (params.event.topic === 'ready') return undefined;
  if (params.decision.delivery !== 'deliver') return undefined;
  if (params.decision.sound.kind === 'none') return undefined;
  const sound = resolveExpoNotificationSoundName(resolveAttentionPushSoundId(params.decision));
  return {
    title: truncateLiveActivityText(params.title, LIVE_ACTIVITY_ALERT_TITLE_MAX_LENGTH),
    body: truncateLiveActivityText(params.body, LIVE_ACTIVITY_ALERT_BODY_MAX_LENGTH),
    ...(sound ? { sound } : {}),
  };
}

export function buildLiveActivityRemoteUpdateRequest(params: Readonly<{
  event: ActivityNotificationEvent;
  decision: AttentionDeliveryDecision;
  serverId: string;
  nowMs: number;
  requestId?: string;
  settledFinished?: boolean;
}>): LiveActivityRemoteUpdateRequestV1 | null {
  if (params.decision.delivery === 'suppress') return null;
  const event = params.event;
  if (event.topic === 'plugin_notification' || event.topic === 'follow_update' || event.topic === 'workflow_run_update' || event.topic === 'notify_me' || event.topic === 'connected_service_usage'
    || event.topic === 'guard_stop_warning' || event.topic === 'guard_attention' || event.topic === 'machine_guard_activity' || event.topic === 'resource_limit') return null;
  if (!('sessionId' in event) || !event.sessionId) return null;

  const behavior = params.decision.liveActivityRemoteBehavior;
  const transportMode = resolveTransportMode(behavior?.mode);
  if (!transportMode || behavior?.freshness !== 'fresh') return null;

  const serverId = params.serverId.trim();
  if (!serverId) return null;

  const staleAt = Date.parse(behavior.staleAt ?? '');
  if (!Number.isFinite(staleAt) || staleAt <= params.nowMs) return null;

  const built = buildActivityNotificationContent(event, {
    readyIncludeMessageText: params.decision.previewBehavior === 'include_preview',
    requestIncludeMessageText: params.decision.previewBehavior === 'include_preview',
  });
  const fullPreview = params.decision.previewBehavior === 'include_preview';
  const requestEvent = event.topic === 'permission_request' || event.topic === 'user_action_request' ? event : null;
  const requestFacts = requestEvent?.liveActivityRequest;
  const cleared = requestFacts?.cleared === true;
  const ask = requestEvent && !cleared && fullPreview ? projectLiveActivityAsk({
    sessionId: event.sessionId,
    serverId,
    kind: requestEvent.topic === 'permission_request' ? 'permission' : 'question',
    requestId: requestEvent.requestId,
    sinceMs: requestFacts?.sinceMs ?? null,
    tool: { name: requestEvent.toolName, input: requestFacts?.toolInput ?? requestEvent.toolInput },
    summary: built.toolDetails,
    permissionChoices: requestFacts?.nativeChoices?.choices,
  }) : null;
  const attentionState = cleared ? 'thinking' : resolveAttentionState(event);
  const { bucket, tone } = readSessionPresentationStateWorkStatusV1(
    event.topic === 'ready' && params.settledFinished ? 'ready' : attentionState,
    params.settledFinished,
  );
  const contentState = projectHappierFocusLiveActivityContent({
    generatedAt: params.nowMs,
    staleAt,
    sessionId: event.sessionId,
    title: resolveTitle({
      event,
      previewBehavior: params.decision.previewBehavior,
    }),
    subtitle: cleared ? null : resolveSubtitle({
      event,
      previewBehavior: params.decision.previewBehavior,
    }),
    previewText: cleared ? null : resolvePreviewText({
      event,
      notificationBody: built.body,
      toolDetails: built.toolDetails,
      previewBehavior: params.decision.previewBehavior,
    }),
    statusText: null,
    ...(params.decision.previewBehavior === 'status_only' ? { titleKey: 'liveActivity.state' as const } : {}),
    attentionState,
    work: { bucket, tone },
    turnStartedAtMs: requestFacts?.turnStartedAtMs ?? null,
    ask,
  }, { serverId, allowActionButtons: ask !== null });
  if (!contentState) return null;

  const interruptiveAlert = cleared ? undefined : resolveInterruptiveAlert({
    event,
    decision: params.decision,
    title: contentState.title || HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS.title,
    body: resolveStatusText({ event, notificationBody: built.body, previewBehavior: params.decision.previewBehavior })
      ?? HAPPIER_FOCUS_LIVE_ACTIVITY_LABELS.title,
  });

  const request = {
    v: 1,
    requestId: params.requestId ?? `la-${randomUUID()}`,
    createdAt: params.nowMs,
    transportMode,
    activityKey: {
      serverId,
      sessionId: event.sessionId,
      activityName: HAPPIER_FOCUS_LIVE_ACTIVITY_NAME,
    },
    event: 'update',
    snapshotFingerprint: buildSnapshotFingerprint(contentState),
    contentState,
    ...(interruptiveAlert ? { interruptiveAlert } : {}),
  } satisfies LiveActivityRemoteUpdateRequestV1;

  const parsed = LiveActivityRemoteUpdateRequestV1Schema.safeParse(request);
  if (!parsed.success) {
    logger.warn('[activityNotifications] Live Activity update rejected by payload validation', { issueCount: parsed.error.issues.length });
    return null;
  }
  return parsed.data;
}
