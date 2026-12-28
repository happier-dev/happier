import * as React from 'react';
import type { ConnectedServiceQuotaSnapshotV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readProviderAccountUsageRecordIdsFromMetadata } from '@happier-dev/protocol/sessions/metadata/providerAccountUsageRefsV1';

import { useSessionAgentCatalogIdentity } from '@/agents/registry/useSessionAgentCatalogIdentity';
import { buildLiveSessionAuthoringContext } from '@/components/sessions/authoring/context/buildLiveSessionAuthoringContext';
import { resolveSessionComposerStateFromAuthoringContext } from '@/components/sessions/authoring/context/resolveSessionComposerStateFromAuthoringContext';
import { useSessionReachableMachineTarget } from '@/components/sessions/model/useSessionMachineReachability';
import { resolveConnectedServiceQuotaProfileRefForSession } from '@/components/sessions/shell/resolveConnectedServiceQuotaProfileRefForSession';
import { readSessionUsageLimitRecoveryFromMetadata } from '@/components/sessions/usageLimitRecovery/sessionUsageLimitRecoveryPresentation';
import { useConnectedServiceQuotaSnapshots } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots';
import { useProviderAccountUsageSnapshots } from '@/hooks/server/connectedServices/useProviderAccountUsageSnapshots';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { useProviderUsageReadAccount } from '@/hooks/server/connectedServices/useProviderUsageReadAccount';
import { useSessionViewerSourceAccountAuthority } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import {
  computeProviderAccountUsageGaugeViewModel,
  selectProviderUsageDisplaySource,
} from '@/sync/domains/connectedServices/accountUsage/providerAccountUsageSelectors';
import { getConnectedServiceUsageIdentity } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { resolveQualifiedConnectedAccountProfilePreference } from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import {
  computeConnectedServiceQuotaGaugeViewModel,
  selectConnectedServiceSessionProviderUsageSnapshot,
  type ConnectedServiceQuotaGaugeLabelFormatter,
  type ConnectedServiceQuotaGaugeViewModel,
} from '@/sync/domains/connectedServices/connectedServiceQuotaGauge';
import { resolveSessionUsageAccount } from '@/sync/domains/connectedServices/resolveSessionUsageAccount';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionModelSelectionForComposer } from '@/sync/domains/sessionControl/readSessionControlMetadata';
import { useProfile, useSetting } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

const connectedServiceQuotaGaugeFormatter: ConnectedServiceQuotaGaugeLabelFormatter =
  {
    remaining: ({ percent }) =>
      t('agentInput.providerUsage.remaining', { percent }),
    remainingWithReset: ({ percent, reset }) =>
      t('agentInput.providerUsage.remainingWithReset', { percent, reset }),
    used: ({ used, limit }) =>
      t('agentInput.providerUsage.usedCount', { used, limit }),
    durationNow: () => t('agentInput.providerUsage.duration.now'),
    durationOutdated: () => t('agentInput.providerUsage.duration.outdated'),
    durationDaysHours: ({ days, hours }) =>
      t('agentInput.providerUsage.duration.daysHours', { days, hours }),
    durationHoursMinutes: ({ hours, minutes }) =>
      t('agentInput.providerUsage.duration.hoursMinutes', { hours, minutes }),
    durationHours: ({ hours }) =>
      t('agentInput.providerUsage.duration.hours', { hours }),
    durationMinutes: ({ minutes }) =>
      t('agentInput.providerUsage.duration.minutes', { minutes }),
  };

function connectedServiceQuotaSnapshotMatchesProfileRef(
  snapshot: ConnectedServiceQuotaSnapshotV1 | null | undefined,
  profileRef:
    | Readonly<{ serviceId: string; profileId: string }>
    | null
    | undefined,
): boolean {
  return Boolean(
    snapshot &&
    profileRef &&
    snapshot.serviceId === profileRef.serviceId &&
    snapshot.profileId === profileRef.profileId,
  );
}

export type SessionProviderUsageInput = Readonly<{
  session: Session;
  /** The Session's Home. */
  serverId: string;
  accountLifetime?: ServerAccountScopeLifetime | null;
  /** The Session's Agent, as its composer state resolves it. */
  agentId: string | null;
  /** The Session's active model: its model selection, else its composer model mode. */
  activeModelId: string | null | undefined;
  /** When true, no recovery-credit consumer is mounted; skip quota/PAU acquisition while gaugeMode is hidden. */
  gaugeOnly?: boolean;
  fetchPolicy?: 'poll' | 'cache_only';
}>;

const EMPTY_QUOTA_PROFILES: readonly [] = Object.freeze([]);
const EMPTY_RECORD_IDS: readonly string[] = Object.freeze([]);

/**
 * The one owner of a Session's provider usage: the quota/account-usage source it
 * presents, the recovery credits it carries, and the gauge the composer's
 * instrument strip and the Session Companion show. Consumers read its result;
 * none recomputes the gauge.
 */
export function useSessionProviderUsage(input: SessionProviderUsageInput) {
  const { session, serverId, agentId, activeModelId } = input;
  const ownerMetadata = readSessionOwnerMetadataView(session);
  const machineId =
    useSessionReachableMachineTarget(session.id, serverId)?.machineId ??
    ownerMetadata?.machineId ??
    null;
  const catalogIdentity = useSessionAgentCatalogIdentity({
    agentId: agentId ?? '',
    machineId: typeof machineId === 'string' ? machineId : null,
    serverId,
  });
  const connectedAccounts = catalogIdentity.entry.connectedAccounts;
  const account = useProviderUsageReadAccount(input.accountLifetime);
  const usesFocusedAccount = account === undefined;
  const focusedQuotasEnabled = useFeatureEnabled(usesFocusedAccount ? 'connectedServices.quotas' : null);
  const quotasEnabled = account?.quotasEnabled ?? (usesFocusedAccount && focusedQuotasEnabled);
  const focusedGroups = useProfile(
    profile => usesFocusedAccount ? profile.connectedAccountGroupsV4 : undefined,
    usesFocusedAccount ? ['connectedAccountGroupsV4'] : [],
  );
  const connectedAccountGroups = account?.profile.connectedAccountGroupsV4 ?? focusedGroups;
  const { present } = useConnectedAccountIdentityPrivacy();
  const gaugeMode = useSetting('sessionProviderUsageGaugeMode');
  const { windowMode, windowModes } = useSetting('currentSessionProviderUsageGaugeWindows');
  const numberWindowMode = useSetting('sessionProviderUsageGaugeNumberWindowMode');
  const pinnedMeterIdsByKey = useSetting(
    'connectedServicesQuotaPinnedMeterIdsByKey',
  );
  const usageAccount = React.useMemo(
    () => resolveSessionUsageAccount({ metadata: ownerMetadata, agentId: agentId ?? '' }),
    [agentId, ownerMetadata],
  );
  const quotaProfileRef = React.useMemo(
    () => resolveConnectedServiceQuotaProfileRefForSession({
      usageAccount, agentId: agentId ?? '', connectedAccounts,
    }),
    [agentId, connectedAccounts, usageAccount],
  );
  const acquireUsage = !(input.gaugeOnly === true && gaugeMode === 'hidden');
  const quotaProfiles = React.useMemo(
    () => (acquireUsage && quotaProfileRef
      ? [{ serviceId: quotaProfileRef.legacyServiceId, profileId: quotaProfileRef.profileId }]
      : EMPTY_QUOTA_PROFILES),
    [acquireUsage, quotaProfileRef],
  );
  const quotaSnapshots = useConnectedServiceQuotaSnapshots(quotaProfiles, { fetchPolicy: input.fetchPolicy, account });
  /**
   * The released scalar identity the session quota corridor consumes (V2/V3
   * quota transports, the recovery-credit consume wire, V2 group facts). The
   * resolver's canonical resolution is qualified; this is its typed local
   * projection for the legacy quota surfaces.
   */
  const quotaProfileIdentity = React.useMemo(
    () =>
      quotaProfileRef
        ? {
            serviceId: quotaProfileRef.legacyServiceId,
            profileId: quotaProfileRef.profileId,
          }
        : null,
    [quotaProfileRef],
  );
  const quotaProfileKey = quotaSnapshots.profiles[0]?.key ?? null;
  const polledQuotaSnapshot = quotaProfileKey
    ? (quotaSnapshots.snapshotsByKey[quotaProfileKey] ?? null)
    : null;
  const accountLifetime = input.accountLifetime;
  const currentAccountLifetime = React.useRef(accountLifetime);
  currentAccountLifetime.current = accountLifetime;
  // A consumed recovery credit returns a fresher snapshot than the poll until the poll catches up.
  const [quotaSnapshotOverride, setQuotaSnapshotOverride] =
    React.useState<Readonly<{
      profileKey: string;
      accountLifetime: ServerAccountScopeLifetime | null | undefined;
      snapshot: ConnectedServiceQuotaSnapshotV1;
    }> | null>(null);
  const quotaSnapshot =
    quotaSnapshotOverride &&
    quotaSnapshotOverride.accountLifetime === accountLifetime &&
    quotaSnapshotOverride.profileKey === quotaProfileKey &&
    (!polledQuotaSnapshot ||
      quotaSnapshotOverride.snapshot.fetchedAt >= polledQuotaSnapshot.fetchedAt)
      ? quotaSnapshotOverride.snapshot
      : polledQuotaSnapshot;
  React.useEffect(() => {
    if (!quotaSnapshotOverride) return;
    if (quotaSnapshotOverride.accountLifetime !== accountLifetime || quotaSnapshotOverride.profileKey !== quotaProfileKey) {
      setQuotaSnapshotOverride(null);
      return;
    }
    if (
      polledQuotaSnapshot &&
      polledQuotaSnapshot.fetchedAt >= quotaSnapshotOverride.snapshot.fetchedAt
    ) {
      setQuotaSnapshotOverride(null);
    }
  }, [accountLifetime, polledQuotaSnapshot, quotaProfileKey, quotaSnapshotOverride]);
  /** Applies a consumed recovery credit's receipt: its snapshot, or none (drop a retained one for that profile). */
  const applyRecoveryCreditSnapshot = React.useCallback(
    (profileKey: string, snapshot: ConnectedServiceQuotaSnapshotV1 | null) => {
      if (currentAccountLifetime.current !== accountLifetime || (accountLifetime !== undefined && !accountLifetime?.isCurrent())) return;
      if (snapshot) {
        setQuotaSnapshotOverride({ accountLifetime, profileKey, snapshot });
        return;
      }
      setQuotaSnapshotOverride((current) =>
        current?.profileKey === profileKey ? null : current,
      );
    },
    [accountLifetime],
  );
  const quotaLimitSelection = React.useMemo(() => {
    if (!quotaProfileRef?.groupId) return undefined;
    const service = parseQualifiedPluginContributionKey(
      quotaProfileRef.serviceKey,
    );
    if (!service) return null;
    const group = connectedAccountGroups?.find(
      (candidate) =>
        candidate.ref.groupId === quotaProfileRef.groupId &&
        candidate.ref.service.pluginId === service.pluginId &&
        candidate.ref.service.localId === service.localId,
    );
    return group ? group.policy.quotaLimitSelection : null;
  }, [
    connectedAccountGroups,
    quotaProfileRef?.groupId,
    quotaProfileRef?.serviceKey,
  ]);
  const accountUsageRecordIds = React.useMemo(
    () => !acquireUsage || usageAccount.status === 'unknown' || quotaProfileIdentity
      ? EMPTY_RECORD_IDS
      : readProviderAccountUsageRecordIdsFromMetadata(ownerMetadata),
    [acquireUsage, ownerMetadata, quotaProfileIdentity, usageAccount.status],
  );
  const accountUsageSnapshots = useProviderAccountUsageSnapshots(
    accountUsageRecordIds,
    { includeSources: true, fetchPolicy: input.fetchPolicy, account },
  );
  const displaySource = React.useMemo(
    () =>
      selectProviderUsageDisplaySource({
        agentId,
        usageAccount,
        catalogProviderIds: connectedAccounts.flatMap(purpose => {
          const providerId = getConnectedServiceUsageIdentity(purpose.service)?.providerId;
          return providerId ? [providerId] : [];
        }),
        sourcesByRecordId: accountUsageSnapshots.sourcesByRecordId,
        metadataRecordIds: accountUsageRecordIds,
        accountUsageSnapshotsByRecordId:
          accountUsageSnapshots.snapshotsByRecordId,
        connectedServiceProfileRef: quotaProfileIdentity,
        connectedServiceQuotaView: quotaSnapshot,
      }),
    [
      agentId,
      usageAccount,
      connectedAccounts,
      quotaProfileIdentity,
      quotaSnapshot,
      accountUsageRecordIds,
      accountUsageSnapshots.snapshotsByRecordId,
      accountUsageSnapshots.sourcesByRecordId,
    ],
  );
  const accountUsageSnapshot =
    displaySource?.kind === 'account_usage' ? displaySource.snapshot : null;
  const accountUsageStateByRecordId = accountUsageSnapshots.stateByRecordId;
  const usageLimitRecoveryState = React.useMemo(
    () => readSessionUsageLimitRecoveryFromMetadata(ownerMetadata),
    [ownerMetadata],
  );
  const recoveryCredits = quotaProfileRef
    ? (quotaSnapshot?.recoveryCredits ?? null)
    : (accountUsageSnapshot?.recoveryCredits ??
      usageLimitRecoveryState?.recoveryCredits ??
      null);
  const runtimeIssue = session.lastRuntimeIssue ?? null;
  const gaugeQuotaSnapshot =
    displaySource?.kind === 'connected_service_quota_view'
      ? selectConnectedServiceSessionProviderUsageSnapshot({
          connectedServiceSnapshot: displaySource.snapshot,
          recoveryCredits,
          runtimeIssue,
        })
      : null;
  const gaugeQuotaProfileIdentity =
    displaySource?.kind === 'connected_service_quota_view' &&
    gaugeQuotaSnapshot &&
    connectedServiceQuotaSnapshotMatchesProfileRef(
      gaugeQuotaSnapshot,
      quotaProfileIdentity,
    )
      ? quotaProfileIdentity
      : null;
  const gauge =
    React.useMemo((): ConnectedServiceQuotaGaugeViewModel | null => {
      if (!quotasEnabled || gaugeMode === 'hidden') return null;
      if (quotaProfileRef) {
        if (displaySource?.kind !== 'connected_service_quota_view') {
          return null;
        }
        const sourceAccount = gaugeQuotaSnapshot;
        const pinnedService =
          sourceAccount?.serviceId === quotaProfileRef.legacyServiceId
            ? parseQualifiedPluginContributionKey(quotaProfileRef.serviceKey)
            : null;
        const additionalMeterIds =
          pinnedService && sourceAccount
            ? resolveQualifiedConnectedAccountProfilePreference({
                valuesByKey: pinnedMeterIdsByKey,
                service: pinnedService,
                legacyServiceId: quotaProfileRef.legacyServiceId,
                accountId: sourceAccount.profileId,
              })
            : undefined;
        return computeConnectedServiceQuotaGaugeViewModel({
          snapshot: gaugeQuotaSnapshot,
          activeModelId,
          additionalMeterIds,
          quotaLimitSelection,
          windowMode,
          windowModes,
          numberWindowMode,
          nowMs: Date.now(),
          formatter: connectedServiceQuotaGaugeFormatter,
          presentIdentity: present,
        });
      }
      return computeProviderAccountUsageGaugeViewModel({
        snapshot: accountUsageSnapshot,
        activeModelId,
        // The snapshots hook already resolved this record's state, including the
        // failed-refresh case its retained snapshot cannot express on its own.
        state: accountUsageSnapshot
          ? (accountUsageStateByRecordId[accountUsageSnapshot.recordId] ??
            'not_loaded')
          : 'not_loaded',
        windowMode,
        windowModes,
        numberWindowMode,
        nowMs: Date.now(),
        formatter: connectedServiceQuotaGaugeFormatter,
        presentIdentity: present,
      });
    }, [
      activeModelId,
      quotaProfileRef,
      quotasEnabled,
      quotaLimitSelection,
      pinnedMeterIdsByKey,
      present,
      windowModes,
      numberWindowMode,
      displaySource?.kind,
      gaugeQuotaSnapshot,
      accountUsageSnapshot,
      accountUsageStateByRecordId,
      gaugeMode,
      windowMode,
    ]);
  const quotaReadFailed = quotasEnabled && gaugeMode !== 'hidden' && gauge === null
    && (quotaProfileRef
      ? quotaProfileKey !== null && quotaSnapshots.errorsByKey[quotaProfileKey] != null
      : accountUsageRecordIds.some(id => accountUsageStateByRecordId[id] === 'failed'));
  // The gauge keeps the last good value after a failed read; this is when that value was read.
  const quotaRefreshFailedAsOf = gauge === null ? null
    : quotaProfileRef
      ? quotaProfileKey !== null && quotaSnapshots.errorsByKey[quotaProfileKey] != null
        ? gaugeQuotaSnapshot?.fetchedAt ?? null : null
      : accountUsageSnapshot && accountUsageStateByRecordId[accountUsageSnapshot.recordId] === 'error_last_known_good'
        ? accountUsageSnapshot.fetchedAtMs : null;
  // After a failed read, the next read is the owner's own refresh (the connected-service snapshot store); the
  // account-usage records have no client refresh, so they offer none and recover on the next matching update.
  const refreshQuotaSnapshots = quotaSnapshots.refresh;
  const quotaReadFailedOrStale = quotaReadFailed || quotaRefreshFailedAsOf !== null;
  const retryQuotaRead = React.useMemo(
    () => quotaProfileRef && quotaProfileKey !== null && quotaReadFailedOrStale
      ? () => { void refreshQuotaSnapshots([quotaProfileKey]); } : null,
    [quotaProfileRef, quotaProfileKey, quotaReadFailedOrStale, refreshQuotaSnapshots],
  );
  return {
    gauge,
    usageAccount,
    quotaReadFailed,
    quotaRefreshFailedAsOf,
    retryQuotaRead,
    /** The released scalar profile identity, its snapshot-store key, and its override-aware snapshot. */
    quotaProfileIdentity,
    quotaProfileKey,
    quotaSnapshot,
    /** The gauge's connected-service snapshot and the profile identity it matches, when it does. */
    gaugeQuotaSnapshot,
    gaugeQuotaProfileIdentity,
    recoveryCredits,
    applyRecoveryCreditSnapshot,
  };
}

export type SessionProviderUsage = ReturnType<typeof useSessionProviderUsage>;

/** The gauge with its read outcome: a failed first read is never the same as no quota. */
export type SessionProviderUsageGaugeRead = Pick<SessionProviderUsage, 'gauge' | 'quotaReadFailed' | 'quotaRefreshFailedAsOf' | 'retryQuotaRead'>;

/**
 * The Session's provider usage gauge for surfaces outside its composer (the
 * Session Companion). It resolves the composer's Agent and model through the
 * same Session owners and reads the Agent's catalog entry from the shared inert
 * catalog summary (no daemon work), then delegates to the usage owner.
 */
export function useSessionProviderUsageGauge(
  input: Pick<SessionProviderUsageInput, 'session' | 'serverId' | 'fetchPolicy'>,
): SessionProviderUsageGaugeRead {
  const { session, serverId } = input;
  const ownerMetadata = readSessionOwnerMetadataView(session);
  const composerSubject = React.useMemo(() => {
    const fallbackAgentId = readSessionPresentationAgentId(session);
    const state = resolveSessionComposerStateFromAuthoringContext(
      buildLiveSessionAuthoringContext({ session }),
      {
        fallbackAgentId,
      },
    );
    return {
      agentId: state.agentId ?? fallbackAgentId,
      modelMode: state.modelMode,
    };
  }, [session]);
  const composerOptionsInput =
    session.composerOptionsInput === undefined
      ? ownerMetadata
      : session.composerOptionsInput;
  const activeModelId =
    readSessionModelSelectionForComposer(ownerMetadata, session.composerOptionsInput)?.ref.modelId ??
    composerOptionsInput?.modelSelectionIntentV1?.selection?.modelId ??
    composerSubject.modelMode;
  const accountLifetime = useSessionViewerSourceAccountAuthority();
  const { gauge, quotaReadFailed, quotaRefreshFailedAsOf, retryQuotaRead } = useSessionProviderUsage({
    session,
    serverId,
    accountLifetime,
    agentId: composerSubject.agentId,
    activeModelId,
    gaugeOnly: true,
    fetchPolicy: input.fetchPolicy,
  });
  return { gauge, quotaReadFailed, quotaRefreshFailedAsOf, retryQuotaRead };
}
