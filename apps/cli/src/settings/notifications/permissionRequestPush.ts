import { summarizeToolInputForNotification } from '@happier-dev/protocol/activity/agentRequestSummary';
import type { AccountSettings } from '@happier-dev/protocol';
import type { PermissionMode } from '@/api/types';
import type { ExpoPushActivityNotificationSender } from '@/notifications/activity/sendExpoPushActivityNotification';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import type { AgentRequestKind } from '@/agent/permissions/requestKind';
import { dispatchActivityNotificationAsync, isExpoPushChannelEnabled } from '@/notifications/activity/dispatchActivityNotification';
import type { SessionNotificationContextReader } from '@/notifications/activity/sessionActivityNotificationEligibility';
import {
  resolveLiveActivityRemoteSender,
  type LiveActivityRemoteSenderCandidate,
} from '@/notifications/activity/liveActivity/resolveLiveActivityRemoteSender';
import { logger } from '@/ui/logger';
import { getActiveAccountSettingsSnapshot, notificationChannelCatalogNeedsRead } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { hydrateNotificationChannelCatalogForOperation } from '@/settings/notifications/hydrateNotificationChannelCatalog';
import type { FollowEventV1, FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { ActivityNotificationEvent, LiveActivityRequestFacts } from '@/notifications/activity/activityNotificationEvent';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

export type PermissionRequestPushSender = LiveActivityRemoteSenderCandidate & SessionNotificationContextReader & ExpoPushActivityNotificationSender;

/**
 * Whether this process sends the request's own push, so the Home needn't send a general one as well.
 * Reads only what is loaded: saving a request never waits for it, and otherwise the Home sends too.
 */
export function sendsOwnRequestExpoPush(params: Readonly<{
  pushSender: PermissionRequestPushSender | null;
  operationContext: SavedSecretOperationContextV1 | undefined;
  event: Extract<ActivityNotificationEvent, { topic: 'permission_request' | 'user_action_request' }>;
}>): boolean {
  if (!params.pushSender?.sendToAllDevicesAsync || !params.pushSender.fetchSessionNotificationContext
    || !params.pushSender.readAccountSessionDeliveryMutedScopes) return false;
  const snapshot = params.operationContext ? params.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
  const catalog = snapshot?.notificationChannelCatalog;
  return snapshot?.settings.sessionRemoteAlertsEnabled === true && catalog?.status === 'ready'
    && catalog.channels.some(channel => channel.kind === 'expo_push' && isExpoPushChannelEnabled(channel, params.event));
}

/** Loads the channels ahead of the first request, for an Account whose Home alerts as well. A failed read leaves both alerts. */
export async function prepareOwnRequestExpoPush(readOperationContext: () => SavedSecretOperationContextV1 | undefined): Promise<void> {
  const operationContext = readOperationContext();
  const snapshot = operationContext?.readSnapshot();
  if (!operationContext || snapshot?.settings.sessionRemoteAlertsEnabled !== true
    || !notificationChannelCatalogNeedsRead(snapshot.notificationChannelCatalog)) return;
  await hydrateNotificationChannelCatalogForOperation({ operationContext, cleanupActiveSource: false });
}

export type AgentRequestPushNotificationResult = Readonly<{
  status: 'delivered' | 'skipped' | 'failed';
}>;

export async function sendAgentRequestPushNotificationAsync(params: Readonly<{
  pushSender: PermissionRequestPushSender;
  sessionId: string;
  sessionTitle?: string | null;
  agentDisplayName?: string | null;
  requestId: string;
  turnId?: string;
  toolName: string;
  kind: AgentRequestKind;
  settings: AccountSettings | null;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  toolInput?: unknown;
  questionV1?: import('@happier-dev/protocol/sessions/permissions/questionV1').SessionQuestionContextV1;
  toolDetails?: string | null;
  liveActivityRequest?: LiveActivityRequestFacts;
  followEvent?: FollowEventV1;
  admittedRulePolicies?: readonly FollowPolicyV1[];
  isCurrent?: () => boolean;
  readNotificationAccountOperation?: () => SavedSecretOperationContextV1 | undefined;
}>): Promise<AgentRequestPushNotificationResult> {
  const details = typeof params.toolDetails === 'string' && params.toolDetails.trim()
    ? params.toolDetails.trim()
    : summarizeToolInputForNotification(params.toolName, params.toolInput);
  try {
    const result = await dispatchActivityNotificationAsync({
      settings: params.readNotificationAccountOperation ? undefined : params.settings,
      operationContext: params.readNotificationAccountOperation?.(),
      settingsSecretsReadKeys: params.settingsSecretsReadKeys,
      expoPushSender: params.pushSender,
      fetchSessionNotificationContext: params.pushSender.fetchSessionNotificationContext?.bind(params.pushSender),
      readAccountSessionDeliveryMutedScopes: params.pushSender.readAccountSessionDeliveryMutedScopes?.bind(params.pushSender),
      liveActivityRemoteSender: resolveLiveActivityRemoteSender(params.pushSender),
      followEvent: params.followEvent,
      admittedRulePolicies: params.admittedRulePolicies,
      isCurrent: params.isCurrent,
      event: {
        topic: params.kind === 'user_action' ? 'user_action_request' : 'permission_request',
        sessionId: params.sessionId,
        sessionTitle: params.sessionTitle,
        agentDisplayName: params.agentDisplayName,
        requestId: params.requestId,
        turnId: params.turnId,
        toolName: params.toolName,
        toolInput: params.toolInput,
        ...(params.questionV1 ? { questionV1: params.questionV1 } : {}),
        toolDetails: details,
        ...(params.liveActivityRequest ? { liveActivityRequest: params.liveActivityRequest } : {}),
      },
    });
    if (result.deliveredChannels > 0) return { status: 'delivered' };
    if (result.attemptedChannels === 0) return { status: 'skipped' };
    return { status: 'failed' };
  } catch (error) {
    logger.debug(
      '[permissionRequestPush] Failed to send request push',
      serializeAxiosErrorForLog(error),
    );
    return { status: 'failed' };
  }
}

export async function sendPermissionRequestPushNotificationAsync(params: Readonly<{
  pushSender: PermissionRequestPushSender;
  sessionId: string;
  sessionTitle?: string | null;
  agentDisplayName?: string | null;
  permissionId: string;
  toolName: string;
  settings: AccountSettings | null;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  toolInput?: unknown;
  toolDetails?: string | null;
}>): Promise<boolean> {
  const result = await sendAgentRequestPushNotificationAsync({
    pushSender: params.pushSender,
    sessionId: params.sessionId,
    sessionTitle: params.sessionTitle,
    agentDisplayName: params.agentDisplayName,
    requestId: params.permissionId,
    toolName: params.toolName,
    kind: 'permission',
    settings: params.settings,
    settingsSecretsReadKeys: params.settingsSecretsReadKeys,
    toolInput: params.toolInput,
    toolDetails: params.toolDetails,
  });
  return result.status === 'delivered';
}

export function sendPermissionRequestPushNotification(params: Readonly<{
  pushSender: PermissionRequestPushSender;
  sessionId: string;
  sessionTitle?: string | null;
  agentDisplayName?: string | null;
  permissionId: string;
  toolName: string;
  settings?: AccountSettings | null;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  toolInput?: unknown;
  toolDetails?: string | null;
}>): void {
  void sendPermissionRequestPushNotificationAsync({
    ...params,
    settings: params.settings ?? null,
  }).catch(() => {});
}

export function sendPermissionRequestPushNotificationBestEffort(params: Readonly<{
  pushSender: PermissionRequestPushSender;
  sessionId: string;
  sessionTitle?: string | null;
  agentDisplayName?: string | null;
  permissionId: string;
  toolName: string;
  settings: AccountSettings | null;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  toolInput?: unknown;
  toolDetails?: string | null;
}>): void {
  void sendPermissionRequestPushNotificationAsync(params).catch(() => {});
}

export function sendPermissionRequestPushNotificationForActiveAccount(params: Readonly<{
  pushSender: PermissionRequestPushSender;
  sessionId: string;
  sessionTitle?: string | null;
  agentDisplayName?: string | null;
  permissionId: string;
  toolName: string;
  permissionMode?: PermissionMode | null;
  toolInput?: unknown;
  toolDetails?: string | null;
}>): void {
  const settings = getActiveAccountSettingsSnapshot()?.settings ?? null;
  const settingsSecretsReadKeys = getActiveAccountSettingsSnapshot()?.settingsSecretsReadKeys ?? [];
  sendPermissionRequestPushNotificationBestEffort({
    ...params,
    settings,
    settingsSecretsReadKeys,
  });
}
