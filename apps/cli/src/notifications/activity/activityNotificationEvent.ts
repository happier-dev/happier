import type { AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { NotificationsNotifyMeOpenV1 } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import type { WorkflowRunUpdateNotificationV1 } from '@happier-dev/protocol';
import type { ConnectedServiceUsageNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import type { GuardStopWarningNotificationV1, GuardAttentionNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import type { MachineGuardActivityNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import type { MachineVitalsNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import type { SessionFollowUpdateNotificationV1, RunFollowUpdateNotificationV1, DiscussionFollowUpdateNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';
import type { AccountNoticeArtifactHeaderV1, ServiceHealthNoticeNotificationV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/nativeChoicesV1';
import type { SessionQuestionContextV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import type { NotificationAttachment } from '@happier-dev/plugin-sdk/notifications';

export type LiveActivityRequestFacts = Readonly<{
  cleared?: false;
  sinceMs: number;
  turnStartedAtMs: number | null;
  nativeChoices?: NativePermissionChoicesV1 | null;
  toolInput?: unknown;
}> | Readonly<{
  cleared: true;
  turnStartedAtMs: number;
}>;

export type ActivityNotificationEvent =
  | ServiceHealthNoticeNotificationV1
  | Readonly<{
    topic: 'plugin_notification';
    eventId: string;
    type?: AccountNoticeArtifactHeaderV1['type'];
    title: string;
    body?: string;
    data: Readonly<Record<string, unknown>>;
  }>
  | SessionFollowUpdateNotificationV1
  | RunFollowUpdateNotificationV1
  | DiscussionFollowUpdateNotificationV1
  | ConnectedServiceUsageNotificationV1
  | WorkflowRunUpdateNotificationV1
  | GuardStopWarningNotificationV1
  | GuardAttentionNotificationV1
  | MachineGuardActivityNotificationV1
  | MachineVitalsNotificationV1
  | Readonly<{
    topic: 'notify_me';
    message: string;
    title?: string;
    html?: string;
    attachments?: readonly NotificationAttachment[];
    open?: NotificationsNotifyMeOpenV1;
    numberCheck?: AutomationTriggerReferenceV1;
    crossing?: number;
    actionRequestId?: string;
  }>
  | Readonly<{
    topic: 'ready';
    sessionId: string;
    sessionTitle?: string | null;
    waitingForCommandLabel: string;
    assistantPreviewText?: string | null;
    committedLocalId?: string;
    committedSequence?: number;
  }>
  | Readonly<{
    topic: 'permission_request' | 'user_action_request';
    sessionId: string;
    sessionTitle?: string | null;
    agentDisplayName?: string | null;
    requestId: string;
    turnId?: string;
    toolName: string;
    toolInput?: unknown;
    questionV1?: SessionQuestionContextV1;
    toolDetails?: string | null;
    liveActivityRequest?: LiveActivityRequestFacts;
  }>
  | Readonly<{
    topic: 'connected_service_account_switch';
    sessionId: string;
    sessionTitle?: string | null;
    serviceId: string;
    serviceDisplayName?: string | null;
    groupId: string;
    fromProfileId: string | null;
    toProfileId: string | null;
    fromProfileLabel?: string | null;
    toProfileLabel?: string | null;
    fromUsagePercent?: number | null;
    toUsagePercent?: number | null;
    reason: string;
    limitCategory?: string | null;
    retryAfterMs?: number | null;
    quotaScope?: string | null;
    providerLimitId?: string | null;
    action?: Readonly<{ kind: 'open_url'; url: string }> | null;
  }>
  | Readonly<{
    topic: 'connected_service_credential_health';
    /** Absent when no Session uses the Account right now. */
    sessionId?: string;
    sessionTitle?: string | null;
    serviceId: string;
    serviceDisplayName?: string | null;
    profileId: string;
    profileLabel?: string | null;
    status: 'reconnect_required' | 'refresh_failed_retryable';
    reason?: string | null;
    providerStatus?: number | null;
    providerErrorCode?: string | null;
    action?: Readonly<{ kind: 'open_url'; url: string }> | null;
  }>
  | (Readonly<{
    topic: 'connected_service_quota_blocked';
    sessionId: string;
  }> | Readonly<{
    topic: 'connected_service_quota_recovered';
    sessionId?: string;
    recoveryReason?: 'automatic_quota_reset';
  }>) & Readonly<{
    sessionTitle?: string | null;
    serviceId: string;
    serviceDisplayName?: string | null;
    issueFingerprint: string;
    groupId?: string | null;
    profileId?: string | null;
    nativeAuth?: boolean | null;
    limitCategory?: string | null;
    retryAfterMs?: number | null;
    quotaScope?: string | null;
    providerLimitId?: string | null;
    action?: Readonly<{ kind: 'open_url'; url: string }> | null;
  }>;
