import { MACHINE_NOTIFICATION_TOPIC_EVENT_IDS } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { readAccountAttentionDeliveryPolicy } from '@happier-dev/protocol/account/settings/attentionPolicyIngress';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { deriveSessionFollowOriginalOccurrenceKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { readActionErrorCodeV1, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { sameProviderAccountUsagePaceWindow, type ProviderAccountUsagePaceWindowV1 } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { guardStopWarningNotificationIdV1, WORKFLOW_RUN_UPDATE_NOTIFICATIONS_V1 } from '@happier-dev/protocol/activity/webhookPayload';
import { DEFAULT_USAGE_QUOTA_NOTIFICATIONS_V1, isUsageQuotaNotificationEnabled } from '@happier-dev/protocol/account/settings/usagePacingPreferencesV1';
import { AccountNoticeArtifactHeaderV1Schema, AccountNoticeArtifactBodyV1Schema, ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
  ServiceHealthNoticeNotificationV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { createAccountArtifactStore, AccountNoticeWriteReceipt } from '@/api/artifacts/accountArtifactStore';
import type { HealthCheckSourceConfigV1, HealthCheckAlertChannelV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { AttentionDeliveryDecision, AttentionDeliveryPolicyV1, PluginNotificationChannelKindV1, AccountSettings } from '@happier-dev/protocol';
import type { NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { isPushNotificationBundledSoundId, resolveExpoNotificationSoundName } from '@happier-dev/protocol/push/pushNotificationActions';
import { resolveAttentionDeliveryPolicyDecision, resolveAttentionPushSoundId } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { isFollowDeliveryMutedV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { readAccountSessionDeliveryMutedScopes } from '@/api/sessionDeliveryMuteTransport';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

import type { PushNotificationClient, PushNotificationDeliveryOptions } from '@/api/pushNotifications';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';
import { SavedSecretResolutionError, type SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import type { ActivityNotificationEvent } from './activityNotificationEvent';
import type { StablePluginNotificationsOwner } from '@/plugins/runtime/invocation/services/notifications';
import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { buildActivityNotificationContent } from './buildActivityNotificationContent';
import { createHostPluginNotificationChannels } from './pluginNotificationChannels';
import { NotificationChannelCatalogUnavailableError, prepareRuntimeNotificationCatalogRead, readRuntimeNotificationCatalog } from './runtimeNotificationCatalog';
export { NotificationChannelCatalogUnavailableError } from './runtimeNotificationCatalog';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { resolveSessionActivityNotificationAdmission, type SessionNotificationContextReader } from './sessionActivityNotificationEligibility';
import type { FollowEventV1, FollowPolicyV1, ResolveFollowDeliveryV1Params } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { buildLiveActivityRemoteUpdateRequest } from './liveActivity/buildLiveActivityRemoteUpdateRequest';
import type { LiveActivityRemoteUpdateSender } from './liveActivity/sendLiveActivityRemoteUpdate';
import {
  sendExpoPushActivityNotificationAsync,
  type ExpoPushActivityNotificationSender,
} from './sendExpoPushActivityNotification';
import {
  resolveWebhookNotificationSigningSecret,
  sendWebhookActivityNotificationAsync,
  type WebhookActivityNotificationNetworkDependencies,
} from './sendWebhookActivityNotification';

/** The Account's delivery preferences decide built-in push; other channels keep their own switches. */
export function isExpoPushChannelEnabled(channel: Parameters<typeof isTopicEnabled>[0] & Readonly<{ id: string }>, event: ActivityNotificationEvent): boolean {
  return channel.id === BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID || isTopicEnabled(channel, event);
}

function isTopicEnabled(channel: {
  enabled: boolean;
  topics: {
    ready: boolean;
    permissionRequest: boolean;
    userActionRequest: boolean;
    connectedServiceAccountSwitch?: boolean;
    connectedServiceQuotaBlocked?: boolean;
    connectedServiceQuotaRecovered?: boolean;
    connectedServiceUsage?: boolean;
    machines?: boolean;
  };
}, event: ActivityNotificationEvent): boolean {
  const topic = event.topic;
  if (channel.enabled !== true) return false;
  if (MACHINE_NOTIFICATION_TOPIC_EVENT_IDS.some(id => id === topic)) return channel.topics.machines === true;
  if (topic === 'plugin_notification') return event.type === 'approval' ? channel.topics.permissionRequest === true
    : event.type === 'decision' || event.type === 'blocked' ? channel.topics.userActionRequest === true : channel.topics.ready === true;
  if (topic === 'follow_update') return event.follow.event.kind === 'needs_you'
    ? event.follow.event.type === 'approval' ? channel.topics.permissionRequest === true : channel.topics.userActionRequest === true
    : channel.topics.ready === true;
  if (topic === 'workflow_run_update' || topic === 'notify_me') return true;
  if (topic === 'ready') return channel.topics.ready === true;
  if (topic === 'permission_request') return channel.topics.permissionRequest === true;
  if (topic === 'user_action_request') return channel.topics.userActionRequest === true;
  if (topic === 'connected_service_account_switch') return channel.topics.connectedServiceAccountSwitch === true;
  if (topic === 'connected_service_credential_health') return channel.topics.connectedServiceAccountSwitch === true;
  if (topic === 'connected_service_quota_blocked') return channel.topics.connectedServiceQuotaBlocked === true;
  if (topic === 'connected_service_quota_recovered') return channel.topics.connectedServiceQuotaRecovered === true;
  if (topic === 'connected_service_usage') return channel.topics.connectedServiceUsage === true;
  return false;
}

const DEFAULT_ACTIVITY_DEDUPE_WINDOW_MS = 60_000;
const recentDispatchesByKey = new Map<string, Readonly<{
  dispatchedAtMs: number;
  expiresAtMs: number;
  window?: Readonly<{ scope: string; anchor: ProviderAccountUsagePaceWindowV1 }>;
}>>();
let nextDedupeSweepAtMs = Number.NEGATIVE_INFINITY;

function pruneExpiredDedupeRecords(nowMs: number): void {
  if (nowMs < nextDedupeSweepAtMs) return;
  // Sweep on dispatch at most once per default window. Records can settle out
  // of order and use different windows, so insertion order cannot imply expiry.
  nextDedupeSweepAtMs = nowMs + DEFAULT_ACTIVITY_DEDUPE_WINDOW_MS;
  const previousSize = recentDispatchesByKey.size;
  for (const [key, record] of recentDispatchesByKey) {
    if (record.expiresAtMs <= nowMs) recentDispatchesByKey.delete(key);
  }
  const evicted = previousSize - recentDispatchesByKey.size;
  if (evicted > 0) {
    logger.infoFile('[activityNotifications] Expired dedupe records', { evicted, retained: recentDispatchesByKey.size });
  }
}

function notificationDedupeKey(event: ActivityNotificationEvent, accountId?: string): string | null {
  if (event.topic === 'resource_limit') return accountId
    ? [event.topic, accountId, event.machineId, event.kind, 'volumeId' in event ? event.volumeId : '', event.phase, event.at].join('\0')
    : null;
  if (event.topic === 'machine_guard_activity') return [event.topic, accountId ?? '', event.machineId, event.episodeId].join('\0');
  if (event.topic === 'guard_stop_warning') return [event.topic, accountId ?? '', event.machineId, guardStopWarningNotificationIdV1(event)].join('\0');
  if (event.topic === 'connected_service_usage') return accountId
    ? [event.topic, accountId, event.kind, event.serviceId, event.profileId, event.issueFingerprint].join('\0')
    : null;
  if (event.topic === 'notify_me') {
    return event.actionRequestId ? [event.topic, event.actionRequestId].join('\0') : null;
  }
  if (event.topic === 'workflow_run_update') {
    // The workflow owner emits committed occurrences. Two distinct invocation
    // holds can share a Run and kind; time proximity is not replay evidence.
    return null;
  }
  if (event.topic === 'connected_service_account_switch') {
    return [
      event.topic,
      event.sessionId,
      event.serviceId,
      event.groupId,
      event.fromProfileId ?? '',
      event.toProfileId ?? '',
      event.reason,
      event.limitCategory ?? '',
      event.providerLimitId ?? '',
    ].join('\0');
  }
  if (event.topic === 'connected_service_quota_blocked' || event.topic === 'connected_service_quota_recovered') {
    return [
      event.topic,
      event.serviceId,
      event.groupId ?? '',
      event.profileId ?? '',
      event.nativeAuth === true ? 'native' : '',
      event.sessionId,
      event.issueFingerprint,
    ].join('\0');
  }
  if (event.topic === 'connected_service_credential_health') {
    // One fact about one account, whichever Session it is first seen in.
    return [
      event.topic,
      accountId ?? '',
      event.serviceId,
      event.profileId,
      event.status,
      event.reason ?? '',
      event.providerErrorCode ?? '',
    ].join('\0');
  }
  return null;
}

function readUsageWindowDedupeScope(event: ActivityNotificationEvent, accountId: string | undefined) {
  if (event.topic !== 'connected_service_usage' || !accountId || !('windowDurationMs' in event.evidence)) return undefined;
  return { scope: JSON.stringify([accountId, event.kind, event.serviceId, event.profileId]), anchor: event.evidence };
}

function isSuppressedDuplicate(input: Readonly<{
  event: ActivityNotificationEvent;
  accountId?: string;
  nowMs: number;
  dedupeWindowMs: number;
}>): boolean {
  if (input.dedupeWindowMs <= 0) return false;
  const key = notificationDedupeKey(input.event, input.accountId);
  if (!key) return false;
  const lastDispatch = recentDispatchesByKey.get(key);
  if (lastDispatch && input.nowMs - lastDispatch.dispatchedAtMs < input.dedupeWindowMs) return true;
  const window = readUsageWindowDedupeScope(input.event, input.accountId);
  if (!window) return false;
  for (const record of recentDispatchesByKey.values()) {
    if (record.window?.scope === window.scope && input.nowMs - record.dispatchedAtMs < input.dedupeWindowMs
      && sameProviderAccountUsagePaceWindow(record.window.anchor, window.anchor)) return true;
  }
  return false;
}

function recordDeliveredNotificationForDedupe(input: Readonly<{
  event: ActivityNotificationEvent;
  accountId?: string;
  nowMs: number;
  dedupeWindowMs: number;
}>): void {
  if (input.dedupeWindowMs <= 0) return;
  const key = notificationDedupeKey(input.event, input.accountId);
  if (!key) return;
  const window = readUsageWindowDedupeScope(input.event, input.accountId);
  recentDispatchesByKey.set(key, { dispatchedAtMs: input.nowMs, expiresAtMs: input.nowMs + input.dedupeWindowMs, ...(window ? { window } : {}) });
}

export function resolveActivityNotificationPolicyEvent(
  event: ActivityNotificationEvent,
): string {
  if (event.topic === 'plugin_notification') return event.eventId;
  if (event.topic === 'connected_service_credential_health') {
    return 'connected_service_account_switch';
  }
  return event.topic === 'workflow_run_update' ? WORKFLOW_RUN_UPDATE_NOTIFICATIONS_V1[event.updateKind].policyEvent : event.topic;
}

function resolveChannelDecision(params: Readonly<{
  policy: AttentionDeliveryPolicyV1;
  channel: PluginNotificationChannelKindV1;
  event: ActivityNotificationEvent;
  now: Date;
  follow?: ResolveFollowDeliveryV1Params;
}>): AttentionDeliveryDecision {
  return resolveAttentionDeliveryPolicyDecision({
    policy: params.policy,
    event: resolveActivityNotificationPolicyEvent(params.event),
    channel: params.channel,
    now: params.now,
    follow: params.follow,
    // Saved health phases select outward delivery independently of the Inbox
    // row's presentation type. Quiet hours and channel policy still apply.
    ...(params.event.topic === 'plugin_notification' && params.event.type ? { inboxItemType: params.event.type } : {}),
  });
}

function resolveExpoPushDeliveryOptions(decision: AttentionDeliveryDecision): PushNotificationDeliveryOptions | undefined {
  if (decision.delivery === 'silent') {
    return { sound: null, priority: 'normal', androidSoundId: 'none' };
  }
  if (decision.sound.kind === 'none') {
    return { sound: null, priority: 'high', androidSoundId: 'none' };
  }
  if (decision.sound.kind === 'system_default') {
    return { sound: 'default', priority: 'high' };
  }
  const soundId = resolveAttentionPushSoundId(decision);
  return {
    sound: resolveExpoNotificationSoundName(soundId) ?? null,
    priority: 'high',
    ...(isPushNotificationBundledSoundId(soundId) ? { androidSoundId: soundId } : {}),
  };
}

/** Discovery projects the same configured delivery set the Activity owner dispatches. */
export async function listActivityNotificationChannels(params: Readonly<{
  settings: AccountSettings | null | undefined;
  operationContext?: SavedSecretOperationContextV1;
  secretSources?: TargetSecretSourcesV1;
  notificationChannelCatalog?: NotificationChannelCatalogSnapshotV1;
  savedSecretMaterializer?: SavedSecretMaterializerV1;
  isCurrent?: () => boolean | Promise<boolean>;
  pluginNotifications?: Pick<StablePluginNotificationsOwner, 'availableHostChannels'> | null;
  pushTokenReader?: Pick<PushNotificationClient, 'fetchPushTokens'>;
}>): Promise<readonly Readonly<{ value: string; label: string; disabled: boolean; destinationSetup?: PluginContributionRef }>[]> {
  const runtime = await readRuntimeNotificationCatalog(params);
  const policy = runtime.settings?.attentionDeliveryPolicyV1 ?? readAccountAttentionDeliveryPolicy(runtime.settings);
  const { channels, savedSecretMaterializer, assertCurrent } = runtime;
  await assertCurrent();
  const pluginNotifications = params.pluginNotifications === undefined
    ? createHostPluginNotificationChannels()
    : params.pluginNotifications;
  const configuredForNotifyMe = (kind: PluginNotificationChannelKindV1) => {
    const decision = resolveChannelDecision({ policy, channel: kind,
      event: { topic: 'notify_me', message: '' }, now: new Date() });
    // Quiet hours apply when the future occurrence delivers, not when its intent
    // is registered. Disabled channels/events remain unavailable in the catalog.
    return decision.delivery !== 'suppress' || decision.reason === 'quiet_hours';
  };
  const shouldCheckPushTokens = channels.some(channel => channel.kind === 'expo_push' && (channel.id === BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID || channel.enabled))
    && configuredForNotifyMe('expo_push') && Boolean(params.pushTokenReader);
  const [pushTokens, pluginChannels] = await Promise.all([
    shouldCheckPushTokens ? params.pushTokenReader!.fetchPushTokens() : Promise.resolve<readonly unknown[]>([]),
    pluginNotifications?.availableHostChannels() ?? Promise.resolve([]),
  ]);
  const pushConfigured = pushTokens.length > 0;
  await assertCurrent();
  return [
    ...channels.map((channel) => ({ value: channel.id, label: channel.kind === 'expo_push' ? 'Push notifications' : channel.id,
      disabled: (channel.id !== BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID && !channel.enabled)
        || (channel.kind === 'expo_push' ? !pushConfigured : !configuredForNotifyMe('webhook')
        || channel.signingSecretRef !== null && savedSecretMaterializer?.inspect(channel.signingSecretRef).status !== 'ready') })),
    ...pluginChannels
      .map(({ value, label, kind, destinationSetup }) => ({ value, label, disabled: !configuredForNotifyMe(kind),
        ...(destinationSetup ? { destinationSetup } : {}) })),
  ];
}

function notificationFailureCause(error: unknown) {
  const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
  const classification = classifyServerEndpointError(error);
  return { errorClass: diagnostic.errorClass,
    errorCode: error instanceof NotificationChannelCatalogUnavailableError || error instanceof SavedSecretResolutionError
      ? error.code : (isPluginError(error) ? readActionErrorCodeV1(error) : diagnostic.errorCode) ?? classification.kind,
    retryable: classification.retryable,
    ...(classification.statusCode === undefined ? {} : { httpStatus: classification.statusCode }) };
}

function notificationOccurrenceDiagnostic(event: ActivityNotificationEvent) {
  if (event.topic === 'follow_update' && 'sessionId' in event) {
    return { occurrenceId: deriveSessionFollowOriginalOccurrenceKeyV1({ sourceSessionId: event.sessionId, ...event.follow }) ?? randomUUID(),
      sourceSessionId: event.sessionId,
      ...('sourceTurn' in event.follow && event.follow.sourceTurn ? { sourceTurnId: event.follow.sourceTurn.id }
        : 'sourceMessage' in event.follow && event.follow.sourceMessage ? { sourceMessageSeq: event.follow.sourceMessage.seq }
          : 'sourceRequests' in event.follow && event.follow.sourceRequests ? { agentStateVersion: event.follow.sourceRequests.agentStateVersion } : {}) };
  }
  if (event.topic === 'ready' && event.committedLocalId && event.committedSequence !== undefined) {
    return { occurrenceId: deriveSessionFollowOriginalOccurrenceKeyV1({ sourceSessionId: event.sessionId,
      sourceMessage: { localId: event.committedLocalId, seq: event.committedSequence } }),
      sourceSessionId: event.sessionId, sourceMessageSeq: event.committedSequence };
  }
  if (event.topic === 'follow_update' && 'original' in event.follow && 'source' in event.follow.original) {
    return { occurrenceId: deriveSessionFollowOriginalOccurrenceKeyV1(event.follow.original) ?? randomUUID() };
  }
  // A diagnostic invocation id only when the event has no scalar Follow original.
  // Never derive it from, or log, notification bodies, authored localIds or endpoints.
  return { occurrenceId: randomUUID(), ...('sessionId' in event && event.sessionId ? { sourceSessionId: event.sessionId } : {}) };
}

type NotificationChannelOutcome = Readonly<{
  channelId: string;
  kind: PluginNotificationChannelKindV1 | 'account_notice';
  status: 'delivered' | 'failed';
  cause?: Readonly<{ errorCode: string; retryable: boolean }>;
}>;

type DispatchOutcome = {
  attemptedChannels: number;
  deliveredChannels: number;
  channels: NotificationChannelOutcome[];
  pushSettlements: Promise<void>[];
  markDelivered?: () => void;
};

/** One file-only info receipt per dispatch, including zero-attempt and failed preparation. */
export async function dispatchActivityNotificationAsync(
  params: Parameters<typeof dispatchActivityNotification>[0],
  webhookSigningFailurePolicy: 'abort' | 'continue' = 'abort',
) {
  const outcome: DispatchOutcome = {
    attemptedChannels: 0, deliveredChannels: 0, channels: [], pushSettlements: [],
  };
  let cause: ReturnType<typeof notificationFailureCause> | undefined;
  try {
    await dispatchActivityNotification(params, outcome, webhookSigningFailurePolicy);
  } catch (error) {
    cause = notificationFailureCause(error);
    throw error;
  } finally {
    if (outcome.pushSettlements.length > 0) await Promise.all(outcome.pushSettlements);
    if (!cause && outcome.deliveredChannels > 0) outcome.markDelivered?.();
    logger.infoFile('[activityNotifications] Dispatch outcome', { ...notificationOccurrenceDiagnostic(params.event),
      topic: params.event.topic, attemptedChannels: outcome.attemptedChannels, deliveredChannels: outcome.deliveredChannels,
      failedChannels: outcome.attemptedChannels - outcome.deliveredChannels,
      // A saved webhook id can be built from its address, which can contain a secret.
      channels: outcome.channels.map(({ channelId, ...channel }) => channel.kind === 'webhook' ? channel : { channelId, ...channel }),
      ...(cause ? { cause } : {}) });
  }
  return { attemptedChannels: outcome.attemptedChannels, deliveredChannels: outcome.deliveredChannels };
}

/** A diagnostic borrows the same policy decision and transport as real delivery. */
export async function dispatchSavedHealthAlertTestAsync(params: Omit<Parameters<typeof dispatchActivityNotification>[0],
  'event' | 'channels' | 'channelDestinations' | 'serviceHealthCommit' | 'onChannelSuppressed'> & Readonly<{
    channel: HealthCheckAlertChannelV1;
  }>): Promise<Readonly<{ status: 'sent' | 'paused' } | { status: 'unavailable'; reason: string }>> {
  const { channel, ...runtime } = params;
  let quietHours = false;
  let notReached: string | undefined;
  const result = await dispatchActivityNotificationAsync({ ...runtime,
    channels: [channel.channelId], channelDestinations: [channel],
    event: { topic: 'notify_me', title: 'Health alert test', message: 'Your saved health alert destination is working.' },
    onChannelSuppressed: (_channelId, reason) => { if (reason === 'quiet_hours') quietHours = true; },
    onChannelNotReached: (_channelId, reason) => { notReached = reason; },
  });
  return result.deliveredChannels > 0 ? { status: 'sent' } : quietHours ? { status: 'paused' }
    : { status: 'unavailable', reason: notReached ?? 'notification_delivery_unavailable' };
}

async function dispatchActivityNotification(params: Readonly<{
  accountId?: string;
  settings: AccountSettings | null | undefined;
  /** Stops preparation; an admitted occurrence retains its delivery settlement. */
  signal?: AbortSignal;
  actionContext?: Parameters<StablePluginNotificationsOwner['sendHostNotification']>[0]['actionContext'];
  operationContext?: SavedSecretOperationContextV1;
  secretSources?: TargetSecretSourcesV1;
  notificationChannelCatalog?: NotificationChannelCatalogSnapshotV1;
  savedSecretMaterializer?: SavedSecretMaterializerV1;
  isCurrent?: (signal?: AbortSignal) => boolean | Promise<boolean>;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  event: ActivityNotificationEvent;
  /** Prepare channel content once it is eligible, or return null to suppress channel delivery. */
  prepareEventContent?: () => Promise<ActivityNotificationEvent | null>;
  /** Current local-controller native delivery only; external destinations need source opt-in. */
  serviceHealthCommit?: Readonly<{
    receipt: AccountNoticeWriteReceipt; machineId: string; controllerMachineId: string | null | undefined;
    alerts?: HealthCheckSourceConfigV1['alerts'];
  }>;
  expoPushSender?: ExpoPushActivityNotificationSender | null;
  liveActivityRemoteSender?: LiveActivityRemoteUpdateSender | null;
  nowMs?: () => number;
  dedupeWindowMs?: number;
  webhookNetwork?: WebhookActivityNotificationNetworkDependencies;
  fetchSessionNotificationContext?: SessionNotificationContextReader['fetchSessionNotificationContext'];
  readAccountSessionDeliveryMutedScopes?: SessionNotificationContextReader['readAccountSessionDeliveryMutedScopes'];
  follow?: ResolveFollowDeliveryV1Params;
  followEvent?: FollowEventV1;
  /** Only the admitted private evaluator supplies these; arbitrary Action policies are not an access grant. */
  admittedRulePolicies?: readonly FollowPolicyV1[];
  settledFinished?: true;
  channels?: readonly string[];
  channelDestinations?: readonly HealthCheckAlertChannelV1[];
  /** The selected-channel policy owner reports suppression to explicit diagnostic callers. */
  onChannelSuppressed?: (channelId: string, reason: AttentionDeliveryDecision['reason'] | 'destination_required') => void;
  /** A selected channel could not confirm delivery. */
  onChannelNotReached?: (channelId: string, reason: string) => void;
  onDestinationReached?: (destination: HealthCheckAlertChannelV1) => void;
  pluginNotifications?: Pick<StablePluginNotificationsOwner, 'availableHostChannels' | 'sendHostNotification'> | null;
  usageNoticeArtifactStore?: Readonly<{ accountId: string; store: Pick<ReturnType<typeof createAccountArtifactStore>, 'create'> }>;
  /** Existing source-owned personal Follow CAS before outward delivery. Inbox rows stay derived. */
  acceptSourceFollowDelivery?: () => Promise<boolean>;
}>, outcome: DispatchOutcome, webhookSigningFailurePolicy: 'abort' | 'continue'): Promise<void> {
  params.signal?.throwIfAborted();
  const readRuntimeCatalog = prepareRuntimeNotificationCatalogRead(params);
  const serviceHealth = params.event.topic === 'service_health';
  if (serviceHealth) {
    const admission = params.serviceHealthCommit;
    const receipt = admission?.receipt;
    const opening = receipt?.changed ? ServiceHealthNoticeNotificationV1Schema.safeParse(receipt.healthOpening) : null;
    // No catalog hydration, credential materialization or delivery may precede
    // a committed opening and fresh proof that this daemon is its controller.
    if (!admission || !receipt?.changed || !receipt.revision || !opening?.success
      || receipt.artifactId !== opening.data.data.artifactId || !isDeepStrictEqual(opening.data, params.event)
      || !admission.controllerMachineId || admission.controllerMachineId !== admission.machineId
      || !params.isCurrent || !await params.isCurrent(params.signal)) {
      return;
    }
    params.signal?.throwIfAborted();
    const alerts = admission.alerts;
    const phase = opening.data.healthPhase ?? 'open';
    if (alerts ? alerts.channels.length === 0 || !alerts.phases.includes(phase)
      : phase !== 'open' || opening.data.type !== 'blocked') {
      return;
    }
  }
  const admission = await resolveSessionActivityNotificationAdmission(params);
  params.signal?.throwIfAborted();
  if (!admission.eligible) {
    return;
  }
  const sourceSessionId = params.event.topic === 'ready' || params.event.topic === 'permission_request'
    || params.event.topic === 'user_action_request' || params.event.topic === 'follow_update' && 'sessionId' in params.event ? params.event.sessionId : null;
  const sourceFollow = params.event.topic === 'follow_update' && 'original' in params.event.follow ? params.event.follow : null;
  if (sourceSessionId || sourceFollow) {
    const operation = params.operationContext;
    const scopes = params.readAccountSessionDeliveryMutedScopes
      ? await params.readAccountSessionDeliveryMutedScopes()
      : operation && await operation.isCurrent() ? await readAccountSessionDeliveryMutedScopes({
          serverHttpBaseUrl: operation.serverHttpBaseUrl, token: operation.credentials.token,
          accountId: readAccountIdFromToken(operation.credentials.token) ?? '',
        }) : null;
    const original = sourceFollow?.original;
    const source = original ? 'kind' in original ? { kind: 'discussion' as const, discussionId: original.discussion.discussionId }
      : original.source : null;
    if (scopes === null || isFollowDeliveryMutedV1(scopes, source ? { source,
      ...(source.kind === 'execution_run' && 'sessionId' in source ? { senderSessionId: source.sessionId } : {}) }
      : { senderSessionId: sourceSessionId!, source: { kind: 'session', sessionId: sourceSessionId! } }))
      return;
  }
  if (params.event.topic === 'connected_service_usage'
    && !isUsageQuotaNotificationEnabled((params.operationContext?.readSnapshot()?.settings
      ?? params.settings)?.usageQuotaNotificationsV1 ?? DEFAULT_USAGE_QUOTA_NOTIFICATIONS_V1, params.event.kind)) {
    return;
  }
  const runtime = await readRuntimeCatalog();
  const policy = runtime.settings?.attentionDeliveryPolicyV1 ?? readAccountAttentionDeliveryPolicy(runtime.settings);
  const clearingLiveActivity = (params.event.topic === 'permission_request' || params.event.topic === 'user_action_request')
    && params.event.liveActivityRequest?.cleared === true;
  // Plugin-native events use only the host push bridge, including during signing preflight.
  const channels = clearingLiveActivity ? [] : params.event.topic === 'plugin_notification'
    ? runtime.channels.filter(channel => channel.kind === 'expo_push') : runtime.channels;
  let preparationSignal = params.signal;
  const assertCurrent = () => runtime.assertCurrent(preparationSignal);
  await assertCurrent();
  const nowMs = params.nowMs?.() ?? Date.now();
  pruneExpiredDedupeRecords(nowMs);
  const dedupeWindowMs = params.dedupeWindowMs ?? DEFAULT_ACTIVITY_DEDUPE_WINDOW_MS;
  const accountId = params.accountId
    ?? params.usageNoticeArtifactStore?.accountId
    ?? (params.operationContext ? readAccountIdFromToken(params.operationContext.credentials.token) ?? undefined : undefined);
  if (!clearingLiveActivity && isSuppressedDuplicate({ event: params.event, accountId, nowMs, dedupeWindowMs })) {
    return;
  }
  const policyNow = new Date(nowMs);
  const followForDecision = params.event.topic === 'follow_update' ? admission.follow : params.follow ?? admission.follow;
  const cachedChannelDecisions = new Map<PluginNotificationChannelKindV1, AttentionDeliveryDecision>();
  const channelDecision = (channel: PluginNotificationChannelKindV1) => {
    const cached = cachedChannelDecisions.get(channel);
    if (cached) return cached;
    const resolved = resolveChannelDecision({
      policy, channel, event: params.event, now: policyNow,
      follow: followForDecision,
    });
    cachedChannelDecisions.set(channel, resolved);
    return resolved;
  };
  const recordChannel = (channelId: string, kind: NotificationChannelOutcome['kind'],
    cause?: NotificationChannelOutcome['cause'], destination?: HealthCheckAlertChannelV1['destination']) => {
    outcome.channels.push({ channelId, kind, status: cause ? 'failed' : 'delivered', ...(cause ? { cause } : {}) });
    if (cause) params.onChannelNotReached?.(channelId, cause.errorCode);
    else params.onDestinationReached?.({ channelId, ...(destination === undefined ? {} : { destination }) });
  };
  const selectedChannelIds = serviceHealth
    ? new Set(params.serviceHealthCommit?.alerts?.channels.map(channel => channel.channelId)
      ?? channels.filter(channel => channel.kind === 'expo_push' && (!params.channels || params.channels.includes(channel.id)))
        .map(channel => channel.id))
    : params.channels ? new Set(params.channels) : null;
  const selects = (id: string) => !selectedChannelIds || selectedChannelIds.has(id);
  const channelDestinations = params.serviceHealthCommit?.alerts?.channels ?? params.channelDestinations;
  const pluginNotifications = serviceHealth && params.serviceHealthCommit?.alerts === undefined ? null : params.pluginNotifications === undefined
    ? createHostPluginNotificationChannels()
    : params.pluginNotifications;
  let preparedEventContentPromise: Promise<ActivityNotificationEvent | null> | undefined;
  const readEventContent = (): Promise<ActivityNotificationEvent | null> => {
    preparedEventContentPromise ??= params.prepareEventContent
      ? params.prepareEventContent()
      : Promise.resolve(params.event);
    return preparedEventContentPromise;
  };

  // Admit the selected signing set together. Metric notices can still reach
  // independent destinations when this webhook set is refused.
  const webhookChannelsForSigning: Extract<(typeof channels)[number], { kind: 'webhook' }>[] = [];
  for (const channel of channels) {
    if (channel.kind !== 'webhook' || !selects(channel.id) || !isTopicEnabled(channel, params.event)) continue;
    if (channelDecision('webhook').delivery !== 'suppress') webhookChannelsForSigning.push(channel);
  }
  let savedSecretMaterializer: SavedSecretMaterializerV1 | undefined;
  let webhookSigningFailure: SavedSecretResolutionError | undefined;
  try {
    savedSecretMaterializer = await runtime.acquireSigningMaterializer(
      webhookChannelsForSigning.flatMap(channel => channel.signingSecretRef ? [channel.signingSecretRef] : []),
      params.signal,
    );
    for (const channel of webhookChannelsForSigning) {
      resolveWebhookNotificationSigningSecret({ channel, savedSecretMaterializer });
    }
  } catch (error) {
    if (webhookSigningFailurePolicy === 'abort' || !(error instanceof SavedSecretResolutionError)) throw error;
    webhookSigningFailure = error;
  }
  await assertCurrent();

  // Only notices own stored Inbox content. Run and Discussion rows read their
  // original owners, so their resolution cannot diverge from a copied Artifact.
  if ((params.event.topic === 'connected_service_usage' || params.event.topic === 'resource_limit')
    && params.usageNoticeArtifactStore && !selectedChannelIds) {
    const decision = channelDecision('badge');
    if (decision.delivery !== 'suppress') {
      const notice = params.event;
      const content = buildActivityNotificationContent(notice, {
        readyIncludeMessageText: true, requestIncludeMessageText: true, previewBehavior: 'include_preview',
      });
      await assertCurrent();
      outcome.attemptedChannels += 1;
      preparationSignal = undefined;
      try {
        await params.usageNoticeArtifactStore.store.create({
          noticeAccountId: params.usageNoticeArtifactStore.accountId,
          beforeWrite: assertCurrent,
          header: AccountNoticeArtifactHeaderV1Schema.parse({ v: 1, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
            title: content.body || content.title, status: 'open', resolved: false, type: 'update', source: { kind: 'host', topic: notice.topic }, notice }),
          body: JSON.stringify(AccountNoticeArtifactBodyV1Schema.parse({ v: 1, resolved: false, type: 'update', source: { kind: 'host', topic: notice.topic }, notice })),
        });
        outcome.deliveredChannels += 1;
        recordChannel('account_notice', 'account_notice');
      } catch (error) {
        // The Artifact id is this Account's witnessed occurrence. Never overwrite
        // its read/dismiss state or deliver the same occurrence again.
        if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'conflict') {
          recordChannel('account_notice', 'account_notice', { errorCode: 'conflict', retryable: false });
          return;
        } else {
          recordChannel('account_notice', 'account_notice', notificationFailureCause(error));
          throw error;
        }
      }
    }
  }
  if (sourceFollow || params.event.topic === 'follow_update' && 'sourceTurn' in params.event.follow) preparationSignal = undefined;
  if ((sourceFollow || params.event.topic === 'follow_update' && 'sourceTurn' in params.event.follow)
    && !await params.acceptSourceFollowDelivery?.()) {
    return;
  }

  const expoDecision = channelDecision('expo_push');
  const eligibleExpoPushChannels: Extract<(typeof channels)[number], { kind: 'expo_push' }>[] = [];
  for (const channel of channels) {
    if (channel.kind !== 'expo_push' || !selects(channel.id) || admission.homeOwnsPush
      || !isExpoPushChannelEnabled(channel, params.event)) continue;
    if (expoDecision.delivery === 'suppress') {
      params.onChannelSuppressed?.(channel.id, expoDecision.reason);
      continue;
    }
    if (params.expoPushSender) {
      eligibleExpoPushChannels.push(channel);
    } else {
      outcome.attemptedChannels += 1;
      recordChannel(channel.id, 'expo_push', { errorCode: 'sender_unavailable', retryable: false });
    }
  }

  const liveActivityDecision = channelDecision('live_activity');
  const liveActivityRequest = !selectedChannelIds && params.liveActivityRemoteSender
    ? buildLiveActivityRemoteUpdateRequest({
        event: params.event,
        decision: liveActivityDecision,
        serverId: params.liveActivityRemoteSender.serverId,
        nowMs,
        settledFinished: params.settledFinished,
      })
    : null;

  const runLiveActivity = async (): Promise<void> => {
    if (!liveActivityRequest || !params.liveActivityRemoteSender) return;
    await assertCurrent();
    outcome.attemptedChannels += 1;
    preparationSignal = undefined;
    try {
      const settlement = await params.liveActivityRemoteSender.sendLiveActivityRemoteUpdateAsync(liveActivityRequest, {
        encryptedContentOnly: policy.privacy.encryptedContentOnly === true,
        allowBackgroundWakeFallback: policy.liveActivityRemoteUpdates.allowBackgroundWakeFallback,
      });
      if (settlement === true) outcome.deliveredChannels += 1;
      recordChannel('live_activity', 'live_activity', settlement === true ? undefined : settlement);
    } catch (error) {
      recordChannel('live_activity', 'live_activity', notificationFailureCause(error));
      logger.debug('[activityNotifications] Failed to dispatch Live Activity remote update', serializeAxiosErrorForLog(error));
    }
  };

  if (clearingLiveActivity) {
    await runLiveActivity();
    return;
  }

  const eligibleWebhookChannels: Array<{
    channel: Extract<(typeof channels)[number], { kind: 'webhook' }>;
    decision: ReturnType<typeof channelDecision>;
  }> = [];
  for (const channel of channels) {
    if (channel.kind !== 'webhook') continue;
    if (!selects(channel.id)) continue;
    if (!isTopicEnabled(channel, params.event)) continue;
    const decision = channelDecision('webhook');
    if (decision.delivery === 'suppress') {
      params.onChannelSuppressed?.(channel.id, decision.reason);
      continue;
    }
    eligibleWebhookChannels.push({ channel, decision });
  }

  // If caller-supplied event preparation suppresses delivery, stop before starting any outward channel.
  if (params.prepareEventContent && (eligibleExpoPushChannels.length > 0 || eligibleWebhookChannels.length > 0)) {
    const prepared = await readEventContent();
    if (prepared === null) return;
  }

  let expoPushError: unknown;
  let webhookCatalogUnavailableError: NotificationChannelCatalogUnavailableError | null = null;
  let pluginError: unknown;

  const runExpoPush = async (): Promise<void> => {
    if (eligibleExpoPushChannels.length === 0 || !params.expoPushSender) return;
    const event = await readEventContent();
    if (event === null) return;
    const expoPushSender = params.expoPushSender;
    // Keep per-channel currentness re-check between acknowledged push channels.
    for (const channel of eligibleExpoPushChannels) {
      outcome.attemptedChannels += 1;
      try { await assertCurrent(); } catch (error) {
        recordChannel(channel.id, 'expo_push', notificationFailureCause(error));
        expoPushError = error;
        return;
      }
      const completeChannel = (accepted: boolean) => {
        if (accepted) outcome.deliveredChannels += 1;
        recordChannel(channel.id, 'expo_push', accepted ? undefined : { errorCode: 'not_accepted', retryable: false });
      };
      const failChannel = (error: unknown) => {
        recordChannel(channel.id, 'expo_push', notificationFailureCause(error));
        logger.debug('[activityNotifications] Failed to dispatch outbound notification', serializeAxiosErrorForLog(error));
      };
      let settlementPending = false;
      try {
        preparationSignal = undefined;
        const accepted = await sendExpoPushActivityNotificationAsync({
          channel,
          event,
          sender: expoPushSender,
          deliveryOptions: {
            ...resolveExpoPushDeliveryOptions(expoDecision),
            onPushSettlementPending(settlement) {
              settlementPending = true;
              outcome.pushSettlements.push(settlement.then(completeChannel, failChannel));
            },
            ...(params.event.topic === 'resource_limit' && params.event.phase === 'recovered'
              ? { sound: null, priority: 'normal' as const, androidSoundId: 'none' } : {}),
            ...(expoDecision.suppressIfComputerFocused === true ? { suppressIfComputerFocused: true } : {}),
          },
          previewBehavior: expoDecision.previewBehavior,
          encryptedContentOnly: policy.privacy.encryptedContentOnly === true,
          nowMs,
        });
        if (!settlementPending) completeChannel(accepted);
      } catch (error) {
        failChannel(error);
      }
    }
  };

  const runWebhooks = async (): Promise<void> => {
    if (eligibleWebhookChannels.length === 0) return;
    const event = await readEventContent();
    if (event === null) return;
    // Prepared content keeps the occurrence's topic; plugin-native events never reach webhooks.
    if (event.topic === 'plugin_notification') return;
    await assertCurrent();
    preparationSignal = undefined;
    await Promise.all(eligibleWebhookChannels.map(async ({ channel, decision }) => {
      outcome.attemptedChannels += 1;
      try {
        if (webhookSigningFailure) throw webhookSigningFailure;
        await sendWebhookActivityNotificationAsync({
          channel,
          previewBehavior: decision.previewBehavior,
          event,
          savedSecretMaterializer,
          assertCurrent,
          nowMs: params.nowMs,
          ...(params.webhookNetwork ? { network: params.webhookNetwork } : {}),
        });
        outcome.deliveredChannels += 1;
        recordChannel(channel.id, 'webhook');
      } catch (error) {
        const cause = notificationFailureCause(error);
        recordChannel(channel.id, 'webhook', cause);
        if (error instanceof NotificationChannelCatalogUnavailableError) {
          webhookCatalogUnavailableError ??= error;
          return;
        }
        logger.debug('[activityNotifications] Failed to dispatch outbound notification', cause);
      }
    }));
  };

  const runPluginChannels = async (): Promise<void> => {
    const pluginChannels = pluginNotifications ? await pluginNotifications.availableHostChannels() : [];
    if (pluginNotifications) {
      preparationSignal?.throwIfAborted();
      await assertCurrent();
    }
    if (selectedChannelIds?.size && params.onChannelNotReached) {
      const availableIds = new Set([...channels.map(channel => channel.id), ...pluginChannels.map(channel => channel.value)]);
      for (const id of selectedChannelIds) {
        if (!availableIds.has(id)) params.onChannelNotReached(id, 'notification_channel_unavailable');
      }
    }
    if (!pluginNotifications) return;
    let destinationsByChannelId: Map<string, HealthCheckAlertChannelV1['destination'][]> | undefined;
    if (channelDestinations !== undefined) {
      destinationsByChannelId = new Map();
      for (const selected of channelDestinations) {
        let bucket = destinationsByChannelId.get(selected.channelId);
        if (!bucket) {
          bucket = [];
          destinationsByChannelId.set(selected.channelId, bucket);
        }
        bucket.push(selected.destination);
      }
    }
    const eligiblePluginDeliveries: Array<{
      channel: (typeof pluginChannels)[number];
      decision: ReturnType<typeof channelDecision>;
      destination: HealthCheckAlertChannelV1['destination'];
    }> = [];
    for (const channel of pluginChannels) {
      if (!selects(channel.value)) continue;
      const decision = channelDecision(channel.kind);
      if (decision.delivery === 'suppress') {
        params.onChannelSuppressed?.(channel.value, decision.reason);
        continue;
      }
      const destinations = destinationsByChannelId === undefined
        ? [undefined]
        : (destinationsByChannelId.get(channel.value) ?? []);
      // A destination-backed channel cannot deliver until a destination is selected.
      const eligibleDestinations = channel.destinationSetup ? destinations.filter(destination => destination != null) : destinations;
      if (eligibleDestinations.length === 0) params.onChannelSuppressed?.(channel.value, 'destination_required');
      for (const destination of eligibleDestinations) {
        eligiblePluginDeliveries.push({ channel, decision, destination });
      }
    }
    if (eligiblePluginDeliveries.length === 0) return;
    const event = await readEventContent();
    if (event === null) return;
    preparationSignal = undefined;
    const contentByPreviewBehavior = new Map<
      AttentionDeliveryDecision['previewBehavior'],
      ReturnType<typeof buildActivityNotificationContent>
    >();
    const readPluginContent = (previewBehavior: AttentionDeliveryDecision['previewBehavior']) => {
      let built = contentByPreviewBehavior.get(previewBehavior);
      if (!built) {
        built = buildActivityNotificationContent(event, {
          readyIncludeMessageText: previewBehavior === 'include_preview',
          requestIncludeMessageText: previewBehavior === 'include_preview',
          previewBehavior,
          nowMs,
        });
        contentByPreviewBehavior.set(previewBehavior, built);
      }
      return built;
    };
    let catalogUnavailableError: NotificationChannelCatalogUnavailableError | null = null;
    let attachmentUnsupportedError: unknown;
    await Promise.all(eligiblePluginDeliveries.map(async ({ channel, decision, destination }) => {
      outcome.attemptedChannels += 1;
      try {
        const content = readPluginContent(decision.previewBehavior);
        const accepted = await pluginNotifications.sendHostNotification({
          channelId: channel.value, title: content.title, body: content.body, data: content.data,
          ...(content.html === undefined ? {} : { html: content.html }),
          ...(content.attachments === undefined ? {} : { attachments: content.attachments }),
          destination,
          ...(params.actionContext ? { actionContext: params.actionContext } : {}),
          ...(params.operationContext ? { requesterAccount: params.operationContext } : {}),
          beforeSend: assertCurrent,
        });
        if (accepted) outcome.deliveredChannels += 1;
        recordChannel(channel.value, channel.kind, accepted ? undefined : { errorCode: 'not_accepted', retryable: false }, destination);
      } catch (error) {
        recordChannel(channel.value, channel.kind, notificationFailureCause(error));
        if (error instanceof NotificationChannelCatalogUnavailableError) {
          catalogUnavailableError ??= error;
          return;
        }
        if (isPluginError(error) && readActionErrorCodeV1(error) === 'notification_attachments_unsupported') {
          attachmentUnsupportedError ??= error;
          return;
        }
        logger.debug('[activityNotifications] Failed to dispatch plugin notification', serializeAxiosErrorForLog(error));
      }
    }));
    if (catalogUnavailableError) { pluginError = catalogUnavailableError; return; }
    if (attachmentUnsupportedError) { pluginError = attachmentUnsupportedError; }
  };

  // Overlap independent channel families (push, live activity, webhooks, plugin channels).
  const settledFamilies = await Promise.allSettled([
    runExpoPush(),
    runLiveActivity(),
    runWebhooks(),
    runPluginChannels(),
  ]);
  if (expoPushError !== undefined) throw expoPushError;
  if (webhookCatalogUnavailableError !== null) throw webhookCatalogUnavailableError;
  if (pluginError !== undefined) throw pluginError;
  for (const settled of settledFamilies) {
    if (settled.status === 'rejected') throw settled.reason;
  }

  outcome.markDelivered = () => recordDeliveredNotificationForDedupe({ event: params.event, accountId, nowMs, dedupeWindowMs });
}
