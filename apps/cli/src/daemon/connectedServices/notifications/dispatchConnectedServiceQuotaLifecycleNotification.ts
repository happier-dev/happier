import type { AccountSettings } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { isUsageQuotaNotificationEnabled, type UsageQuotaNotificationsV1 } from '@happier-dev/protocol/account/settings/usagePacingPreferencesV1';
import { deriveProviderAccountUsagePace, hasProviderAccountUsageWitnessedReset,
  providerAccountUsagePaceWindowIdentityKey, resolveProviderAccountUsagePaceWindow, sameProviderAccountUsagePaceWindow, type ProviderAccountUsagePaceV1 } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { projectProviderAccountSubscriptionPeriodEvent } from '@happier-dev/protocol/connect/accountSubscription';
import { isConnectedServiceQuotaObservationFresh } from '@happier-dev/protocol/connect/quotaObservationTime';
import { ConnectedServiceUsageNotificationV1Schema, type ConnectedServiceUsageNotificationV1 } from '@happier-dev/protocol/activity/webhookPayload';

import { dispatchActivityNotificationAsync } from '@/notifications/activity/dispatchActivityNotification';
import type { ExpoPushActivityNotificationSender } from '@/notifications/activity/sendExpoPushActivityNotification';
import type { AutomaticQuotaResetConsumedEvent, ConnectedServiceQuotaLifecycleTransition, ConnectedServiceUsageSnapshotTransition } from '../quotas/ConnectedServiceQuotasCoordinator';
import { resolveConnectedServiceNotificationDisplayName } from './connectedServiceNotificationLabels';

type NotificationDeliveryContext = Pick<Parameters<typeof dispatchActivityNotificationAsync>[0],
  'notificationChannelCatalog' | 'savedSecretMaterializer' | 'operationContext' | 'secretSources' | 'isCurrent' | 'pluginNotifications' | 'usageNoticeArtifactStore' | 'signal'>;

const usageQuotaNotificationsPreferencesCache = new WeakMap<object, UsageQuotaNotificationsV1>();

function readUsageQuotaNotificationsPreferences(settings: AccountSettings | null | undefined): UsageQuotaNotificationsV1 {
  if (!settings || typeof settings !== 'object') {
    return accountSettingsParse({}).usageQuotaNotificationsV1;
  }
  const cached = usageQuotaNotificationsPreferencesCache.get(settings);
  if (cached) return cached;
  const parsed = accountSettingsParse(settings).usageQuotaNotificationsV1;
  usageQuotaNotificationsPreferencesCache.set(settings, parsed);
  return parsed;
}

/** Live accepted B observations supply both sides; hydration never produces a crossing. */
async function deriveUsageNotifications(transition: ConnectedServiceUsageSnapshotTransition & Readonly<{ preferences: UsageQuotaNotificationsV1 }>, nowMs: number): Promise<ConnectedServiceUsageNotificationV1[]> {
  const { snapshot, previous } = transition;
  if (!previous || previous.recordId !== snapshot.recordId) return [];
  const events: ConnectedServiceUsageNotificationV1[] = [];
  const { endingBeforeMs } = transition.preferences;
  if (endingBeforeMs !== null && snapshot.subscription) {
    const current = projectProviderAccountSubscriptionPeriodEvent(snapshot.subscription);
    const prior = projectProviderAccountSubscriptionPeriodEvent(previous.subscription);
    if (current?.kind === 'ending' && prior?.kind === 'ending' && current.atMs === prior.atMs
      && current.observedAtMs > prior.observedAtMs
      && isConnectedServiceQuotaObservationFresh({ observedAtMs: current.observedAtMs, nowMs, maxAgeMs: snapshot.subscription.staleAfterMs })
      && current.atMs - prior.observedAtMs > endingBeforeMs && current.atMs - current.observedAtMs <= endingBeforeMs) {
      events.push(ConnectedServiceUsageNotificationV1Schema.parse({
        topic: 'connected_service_usage', kind: 'ending', serviceId: transition.serviceId, profileId: transition.profileId,
        issueFingerprint: JSON.stringify([snapshot.recordId, current.atMs, 'ending']),
        evidence: { recordId: snapshot.recordId, subscriptionEndsAtMs: current.atMs,
          observedAtMs: current.observedAtMs, previousObservedAtMs: prior.observedAtMs },
      }));
    }
  }
  if (previous.observedAtMs >= snapshot.observedAtMs || snapshot.state !== 'loaded_data' || previous.state !== 'loaded_data'
    || !isConnectedServiceQuotaObservationFresh({ observedAtMs: snapshot.observedAtMs, nowMs, maxAgeMs: snapshot.staleAfterMs })) return events;
  const emitPaceEvidence = (kind: 'pace' | 'almost_out', value: Extract<ProviderAccountUsagePaceV1, { status: 'available' }>) => {
    events.push(ConnectedServiceUsageNotificationV1Schema.parse({ topic: 'connected_service_usage', kind,
      serviceId: transition.serviceId, profileId: transition.profileId,
      issueFingerprint: JSON.stringify([providerAccountUsagePaceWindowIdentityKey(value.window), kind]),
      evidence: { ...value.window, observedAtMs: snapshot.observedAtMs,
        previousObservedAtMs: previous.observedAtMs, witnessedAtMs: snapshot.observedAtMs,
        usedFraction: value.usedFraction, elapsedFraction: value.elapsedFraction, pace: value.pace,
        projectedResetUtilizationFraction: value.projectedResetUtilizationFraction,
        qualification: value.qualification, sampleCount: value.sampleCount } }));
  };
  if (transition.preferences.pace) {
    for (const { previous: prior, current: next } of await transition.readAcceptedPace?.(nowMs) ?? []) {
      if (prior.status === 'available' && next.status === 'available' && prior.pace <= 1 && next.pace > 1) emitPaceEvidence('pace', next);
    }
  }
  const remainingThreshold = transition.preferences.almostOutRemainingFraction;
  const checkOtherMeterEdges = transition.preferences.reset || transition.preferences.unused || remainingThreshold !== null;
  for (const meter of checkOtherMeterEdges ? snapshot.meters : []) {
    const prior = deriveProviderAccountUsagePace({ snapshot: previous, meterId: meter.meterId, nowMs: previous.observedAtMs });
    const nextWindow = resolveProviderAccountUsagePaceWindow(snapshot, meter.meterId);
    const priorWindow = resolveProviderAccountUsagePaceWindow(previous, meter.meterId);
    if (!nextWindow || !priorWindow) continue;
    const windowIdentity = providerAccountUsagePaceWindowIdentityKey(nextWindow);
    const witnessedReset = hasProviderAccountUsageWitnessedReset({ previous, current: snapshot, meterId: meter.meterId, nowMs });
    const fingerprint = (kind: ConnectedServiceUsageNotificationV1['kind']) => JSON.stringify([windowIdentity, kind]);
    if (witnessedReset) {
      events.push(ConnectedServiceUsageNotificationV1Schema.parse({ topic: 'connected_service_usage', kind: 'reset',
        serviceId: transition.serviceId, profileId: transition.profileId, issueFingerprint: fingerprint('reset'),
        evidence: { ...nextWindow, observedAtMs: snapshot.observedAtMs, previousObservedAtMs: previous.observedAtMs,
          witnessedAtMs: snapshot.observedAtMs } }));
      if (prior.status === 'available' && prior.usedFraction < 1) events.push(ConnectedServiceUsageNotificationV1Schema.parse({
        topic: 'connected_service_usage', kind: 'unused', serviceId: transition.serviceId, profileId: transition.profileId,
        issueFingerprint: fingerprint('unused'), evidence: { ...prior.window, observedAtMs: previous.observedAtMs,
          previousObservedAtMs: previous.observedAtMs, witnessedAtMs: snapshot.observedAtMs,
          usedFraction: prior.usedFraction, elapsedFraction: prior.elapsedFraction, pace: prior.pace,
          projectedResetUtilizationFraction: prior.projectedResetUtilizationFraction, qualification: prior.qualification,
          sampleCount: prior.sampleCount } }));
      continue;
    }
    if (remainingThreshold === null || prior.status !== 'available' || !sameProviderAccountUsagePaceWindow(priorWindow, nextWindow)) continue;
    const next = deriveProviderAccountUsagePace({ snapshot, meterId: meter.meterId, nowMs, history: [previous] });
    if (next.status === 'available' && 1 - prior.usedFraction > remainingThreshold && 1 - next.usedFraction <= remainingThreshold) {
      emitPaceEvidence('almost_out', next);
    }
  }
  const creditExpiryBeforeMs = transition.preferences.creditExpiryBeforeMs;
  if (creditExpiryBeforeMs !== null) {
    const currentCredits = snapshot.recoveryCredits?.credits ?? [];
    const previousCredits = previous.recoveryCredits?.credits;
    if (currentCredits.length > 0 && previousCredits && previousCredits.length > 0) {
      const priorCreditsById = new Map<string, (typeof previousCredits)[number]>();
      for (const priorCredit of previousCredits) {
        if (priorCredit.id && !priorCreditsById.has(priorCredit.id)) {
          priorCreditsById.set(priorCredit.id, priorCredit);
        }
      }
      for (const credit of currentCredits) {
        if (!credit.id || credit.kind === 'unknown' || credit.expiresAtMs == null || credit.redeemedAtMs != null || credit.redeemStartedAtMs != null) continue;
        const prior = priorCreditsById.get(credit.id);
        if (!prior || prior.status !== 'available' || prior.expiresAtMs !== credit.expiresAtMs || prior.kind !== credit.kind
          || prior.redeemedAtMs != null || prior.redeemStartedAtMs != null
          || prior.providerResetType !== credit.providerResetType || prior.appliesToProviderLimitId !== credit.appliesToProviderLimitId
          || prior.grantedAtMs !== credit.grantedAtMs) continue;
        const availableLead = credit.status === 'available' && credit.expiresAtMs > snapshot.observedAtMs;
        const witnessedExpiry = credit.status === 'expired' && previous.observedAtMs < credit.expiresAtMs && snapshot.observedAtMs >= credit.expiresAtMs;
        if (!availableLead && !witnessedExpiry) continue;
        if (credit.expiresAtMs - previous.observedAtMs <= creditExpiryBeforeMs || credit.expiresAtMs - snapshot.observedAtMs > creditExpiryBeforeMs) continue;
        events.push(ConnectedServiceUsageNotificationV1Schema.parse({ topic: 'connected_service_usage', kind: 'credit_expiry',
          serviceId: transition.serviceId, profileId: transition.profileId,
          issueFingerprint: JSON.stringify([snapshot.recordId, credit.id, credit.expiresAtMs, 'credit_expiry']),
          evidence: { recordId: snapshot.recordId, creditId: credit.id, expiresAtMs: credit.expiresAtMs,
            observedAtMs: snapshot.observedAtMs, previousObservedAtMs: previous.observedAtMs } }));
      }
    }
  }
  return events;
}

export async function dispatchConnectedServiceAutomaticQuotaResetNotificationAsync(params: Readonly<{
  settings: AccountSettings | null | undefined;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  expoPushSender?: ExpoPushActivityNotificationSender | null;
  event: AutomaticQuotaResetConsumedEvent;
  nowMs?: () => number;
  dedupeWindowMs?: number;
}> & NotificationDeliveryContext): Promise<void> {
  const { event } = params;
  await dispatchActivityNotificationAsync({
    ...params,
    event: {
      topic: 'connected_service_quota_recovered',
      recoveryReason: 'automatic_quota_reset',
      sessionId: event.sessionId,
      serviceId: event.serviceId,
      serviceDisplayName: resolveConnectedServiceNotificationDisplayName(event.serviceId),
      groupId: event.groupId,
      profileId: event.profileId,
      issueFingerprint: event.receipt.idempotencyKey,
    },
  });
}

export async function dispatchConnectedServiceQuotaLifecycleNotificationAsync(params: Readonly<{
  settings: AccountSettings | null | undefined;
  settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
  expoPushSender?: ExpoPushActivityNotificationSender | null;
  transition: ConnectedServiceQuotaLifecycleTransition | ConnectedServiceUsageSnapshotTransition;
  nowMs?: () => number;
  dedupeWindowMs?: number;
}> & NotificationDeliveryContext): Promise<void> {
  const transition = params.transition;
  if (transition.phase === 'observed') {
    const nowMs = (params.nowMs ?? Date.now)();
    const preferences = readUsageQuotaNotificationsPreferences(params.settings);
    const enabledEvents = (await deriveUsageNotifications({ ...transition, preferences }, nowMs))
      .filter((event) => isUsageQuotaNotificationEnabled(preferences, event.kind));
    if (enabledEvents.length <= 1) {
      const onlyEvent = enabledEvents[0];
      if (onlyEvent !== undefined) await dispatchActivityNotificationAsync({ ...params, event: onlyEvent });
      return;
    }
    await Promise.all(enabledEvents.map((event) => dispatchActivityNotificationAsync({ ...params, event })));
    return;
  }
  const topic = transition.phase === 'blocked'
    ? ('connected_service_quota_blocked' as const)
    : ('connected_service_quota_recovered' as const);
  const nowMs = (params.nowMs ?? (() => Date.now()))();
  const retryAfterMs =
    typeof transition.resetAtMs === 'number' && Number.isFinite(transition.resetAtMs) && transition.resetAtMs > nowMs
      ? Math.trunc(transition.resetAtMs - nowMs)
      : null;
  const serviceDisplayName = resolveConnectedServiceNotificationDisplayName(transition.serviceId);

  const dispatchForSession = (sessionId: string) => dispatchActivityNotificationAsync({
    signal: params.signal,
    notificationChannelCatalog: params.notificationChannelCatalog,
    savedSecretMaterializer: params.savedSecretMaterializer,
    operationContext: params.operationContext,
    secretSources: params.secretSources,
    isCurrent: params.isCurrent,
    pluginNotifications: params.pluginNotifications,
    settings: params.settings,
    settingsSecretsReadKeys: params.settingsSecretsReadKeys,
    expoPushSender: params.expoPushSender,
    event: {
      topic,
      sessionId,
      serviceId: transition.serviceId,
      serviceDisplayName,
      issueFingerprint: transition.issueFingerprint,
      groupId: transition.groupId,
      profileId: transition.activeProfileId,
      limitCategory: 'usage_limit',
      retryAfterMs,
    },
    nowMs: params.nowMs,
    dedupeWindowMs: params.dedupeWindowMs,
  });

  if (transition.sessionIds.length <= 1) {
    const onlySessionId = transition.sessionIds[0];
    if (onlySessionId !== undefined) await dispatchForSession(onlySessionId);
    return;
  }
  await Promise.all(transition.sessionIds.map(dispatchForSession));
}
