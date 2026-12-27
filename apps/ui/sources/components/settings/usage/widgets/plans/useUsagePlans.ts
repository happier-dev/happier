import * as React from 'react';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { useUsageReadsShown, type UsageWidgetBodyModel } from '../../useUsageWidgetResource';
import { useShallow } from 'zustand/react/shallow';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { qualifyUsagePoolHeadline } from '@happier-dev/protocol/usage/usagePoolHeadline';
import { projectUsageScheduledEvents } from '@happier-dev/protocol/usage/usageCalendarExport';
import type { ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServicePoolSelectionGetResponseV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { UsageWidgetPageAuthorityContext } from '../usageWidgetPageContext';
import { useConnectedServiceAccountIdentityPresentation } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { presentConnectedAccountNames, presentQualifiedConnectedAccountTarget } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { useStorage, useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useActiveMachineFacts, useMachineListForServerSelection } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { isMachineReplaced } from '@happier-dev/protocol/machines/identity/canonicalMachineId';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { resolveQuotaReadingExpiry } from '@/sync/domains/connectedServices/accountUsage/quotaReadingExpiry';
import { readResetCountdownWakeAtMs } from '@/sync/domains/connectedServices/formatResetCountdown';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { resolveConnectedServiceRegistryEntryDisplayName, resolveQualifiedConnectedServiceRegistryDisplayName, resolveQualifiedConnectedServiceRegistryEntry } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { t } from '@/text';
import { isUsageQuotaOwnershipUnproven } from '../usageBodyKit';
import {
  projectUsagePlans,
  readUsagePlanReadingExpiry,
  type UsagePlanAccount,
  type UsagePlansProjection,
} from './usagePlansModel';

export type UsagePlanAccountName = Readonly<{
  /** The account's distinct name through the canonical connected-account naming owner. */
  title: string;
  /** The original primary for a row that also displays the account identity in its qualifier. */
  primaryLabel?: string;
  /** The identity that tells same-name accounts apart, for a consumer that gives it its own line (with `primaryLabel`). */
  identity?: string;
  /** The plan and account identity, quiet beside the title. */
  qualifier: string;
  /** Same names nothing else tells apart: the shared name and the number the title ends with. */
  numbered?: Readonly<{ label: string; number: number }>;
  serviceLabel: string;
  service?: PluginContributionIdentityV1;
  legacyServiceId: ConnectedServiceId | null;
}>;

export const accountKeyOf = (
  service: Readonly<{ pluginId: string; localId: string }>,
  accountId: string,
) => `${service.pluginId}/${service.localId}:${accountId}`;

const NO_GROUPS: readonly QualifiedConnectedAccountGroupV4[] = [];
const USAGE_PLANS_CONNECTED_GROUPS_SCOPE: StorageSubscriptionScope = Object.freeze({
  profileScope: true,
  profile: Object.freeze(['connectedAccountGroupsV4']),
});

type PlanClockBoundary = Readonly<{ atMs: number; countdown: boolean }>;

export function readUsagePlansClockBoundaries({ quota, sharedQuota }: Pick<UsageQueryResultSlice, 'quota' | 'sharedQuota'>): readonly PlanClockBoundary[] {
  const boundaries: PlanClockBoundary[] = projectUsageScheduledEvents(quota ?? []).map(event => ({ atMs: event.atMs, countdown: true }));
  for (const read of quota ?? []) {
    const expiresAt = readUsagePlanReadingExpiry(read.current);
    if (expiresAt !== null) boundaries.push({ atMs: expiresAt, countdown: false });
  }
  for (const shared of sharedQuota ?? []) {
    const expiresAt = resolveQuotaReadingExpiry(shared.freshness?.capturedAtMs, shared.freshness?.staleAfterMs);
    if (expiresAt !== null) boundaries.push({ atMs: expiresAt, countdown: false });
    for (const window of shared.windows) if (window.resetsAt !== null) boundaries.push({ atMs: window.resetsAt, countdown: true });
  }
  return boundaries;
}

/** Use the shared clock for the next countdown or a change to admitted plan evidence. */
export function useUsagePlansNowMs(boundaries: readonly PlanClockBoundary[], enabled = true): number {
  const presented = useLayoutPresentationActive();
  const viewed = useHostActivelyViewed();
  const nextBoundary = React.useCallback((nowMs: number) => {
    let wakeAt = Infinity;
    for (const boundary of boundaries) {
      const wake = boundary.countdown ? readResetCountdownWakeAtMs(nowMs, boundary.atMs) : boundary.atMs;
      if (wake !== null && wake > nowMs) wakeAt = Math.min(wakeAt, wake);
    }
    return Number.isFinite(wakeAt) ? wakeAt : null;
  }, [boundaries]);
  return useSessionListRuntimeDeadlineNowMs(nextBoundary, enabled && presented && viewed);
}

/**
 * The Plans bodies' shared read of one slice. B facts come from the slice only; the incumbent
 * connected-account summaries owner supplies identity labels only. Quota, pool evidence and refresh
 * belong to the displayed Usage Resource; no mounted body creates another quota demand.
 * Nothing here ranks or weights accounts.
 */
export function useUsagePlans(slice: UsageQueryResultSlice, refresh: UsageWidgetBodyModel['refresh'], observeClock = true): Readonly<{
  projection: UsagePlansProjection & Readonly<{ pooledHeadline: UsageQueryResultSlice['pooledHeadline'] }>;
  groups: readonly QualifiedConnectedAccountGroupV4[];
  selectionPools: UsagePlansProjection['pools'];
  nameOf(account: UsagePlanAccount): UsagePlanAccountName;
  inUse: ReadonlySet<string>;
  refresh: UsageWidgetBodyModel['refresh'];
  nowMs: number;
  projectionNowMs: number;
}> {
  const { quota, sharedQuota } = slice;
  const boundaries = React.useMemo(() => observeClock ? readUsagePlansClockBoundaries({ quota, sharedQuota }) : [], [observeClock, quota, sharedQuota]);
  const nowMs = useUsagePlansNowMs(boundaries, observeClock);
  const projectionNowMs = nowMs;
  const baseProjection = React.useMemo(
    () => projectUsagePlans(quota, projectionNowMs, slice.pools, slice.sources, slice.sharedQuota),
    [quota, projectionNowMs, slice.pools, slice.sources, slice.sharedQuota],
  );
  const admitted = React.useContext(UsageWidgetPageAuthorityContext);
  const activeScope = useActiveServerAccountScope(undefined, admitted === undefined);
  const scope = admitted === undefined ? activeScope : admitted?.scope ?? null;
  const selectConnectedAccountGroups = React.useCallback(
    (state: StorageState) => (areServerAccountScopesEqual(state.profileScope, scope)
      ? state.profile.connectedAccountGroupsV4
      : NO_GROUPS),
    [scope],
  );
  const groups = useStorage(selectConnectedAccountGroups, USAGE_PLANS_CONNECTED_GROUPS_SCOPE);
  const { accountIdentities, labelsByKey, connectedServicesRegistrySnapshot: registry, localizePluginText } =
    useConnectedServiceAccountIdentityPresentation(baseProjection.pools.length > 0, admitted === undefined ? undefined : scope);
  const pooledHeadline = slice.pooledHeadline;
  const projection = React.useMemo(() => ({
    ...baseProjection,
    pooledHeadline,
    pools: baseProjection.pools.map(pool => {
      const ref = { service: pool.service, groupId: pool.groupId };
      return {
        ...pool,
        name: presentQualifiedConnectedAccountTarget({
          target: { kind: 'group', ...ref },
          groups: [...groups, { ref }],
          accounts: [],
          labelsByKey,
          serviceTitle: resolveQualifiedConnectedServiceRegistryDisplayName(registry, pool.service, t, localizePluginText),
        }).primaryLabel,
      };
    }),
  }), [baseProjection, pooledHeadline, groups, labelsByKey, registry, localizePluginText]);
  const serviceEntryOf = React.useCallback((account: Pick<UsagePlanAccount, 'service'>) =>
    resolveQualifiedConnectedServiceRegistryEntry(registry, account.service), [registry]);
  const { present } = useConnectedAccountIdentityPrivacy();
  const summaryByKey = React.useMemo(
    () =>
      new Map(
        accountIdentities.map((summary) => [
          accountKeyOf(summary.service, summary.profileId),
          summary,
        ]),
      ),
    [accountIdentities],
  );
  const serviceLabelOf = React.useCallback((account: Pick<UsagePlanAccount, 'service'>) => {
    // The catalog establishes identity independently of Usage read availability.
    const entry = serviceEntryOf(account);
    return entry ? resolveConnectedServiceRegistryEntryDisplayName(entry, t, localizePluginText)
      : t('connectedServices.fallbackName');
  }, [localizePluginText, serviceEntryOf]);
  const names = React.useMemo(
    () =>
      presentConnectedAccountNames([
        // The Account's own list numbers the accounts without a name, so a plan is called as its account is in Settings.
        ...accountIdentities.map((summary) => ({
          key: accountKeyOf(summary.service, summary.profileId),
          serviceTitle: serviceLabelOf(summary),
          userLabel: summary.profileLabel,
          providerDisplayName: summary.accountLabel,
          email: summary.accountEmail,
          accountId: summary.accountId,
          presentIdentity: present,
        })),
        ...projection.accounts.filter(account => !account.shared).map((account) => {
          const summary = summaryByKey.get(account.key);
          return {
            key: account.key,
            serviceTitle: serviceLabelOf(account),
            userLabel: summary?.profileLabel,
            providerDisplayName: summary?.accountLabel ?? account.accountLabel,
            email: summary?.accountEmail ?? null,
            accountId: account.accountId,
            presentIdentity: present,
          };
        }),
      ]),
    [accountIdentities, projection.accounts, summaryByKey, present, serviceLabelOf],
  );
  const nameOf = React.useCallback(
    (account: UsagePlanAccount): UsagePlanAccountName => {
      const summary = summaryByKey.get(account.key);
      const name = names.get(account.key);
      const serviceLabel = serviceLabelOf(account);
      const accountName = name?.primaryLabel ?? serviceLabel;
      const plan = account.planLabel;
      return {
        title: account.shared ? t('teams.credentials.title') : name?.inlineLabel ?? accountName,
        ...(name?.inlineLabel ? { primaryLabel: accountName, ...(name.identityLabel ? { identity: name.identityLabel } : {}) } : {}),
        qualifier: [account.shared ? serviceLabel : plan, name?.identityLabel ?? null]
          .filter(Boolean)
          .join(' · '),
        ...(name?.numbered && !name.inlineLabel ? { numbered: name.numbered } : {}),
        serviceLabel,
        service: account.service,
        legacyServiceId: summary?.legacyServiceId ?? serviceEntryOf(account)?.legacyServiceId ?? null,
      };
    },
    [names, summaryByKey, serviceLabelOf, serviceEntryOf],
  );
  const inUse = React.useMemo(
    () =>
      new Set(
        (slice.pools ?? []).flatMap(pool => pool.activeAccountId
          ? [accountKeyOf(pool.group.service, pool.activeAccountId)] : []),
      ),
    [slice.pools],
  );
  return {
    projection,
    groups,
    selectionPools: baseProjection.pools,
    nameOf,
    inUse,
    refresh,
    nowMs,
    projectionNowMs,
  };
}

/** Keep a displayed percentage current from the admitted evidence without refreshing it. */
export function useUsagePooledHeadline(slice: UsageQueryResultSlice, admittedHeadline: UsageQueryResultSlice['pooledHeadline']) {
  const presented = useLayoutPresentationActive();
  const viewed = useHostActivelyViewed();
  const { pools, quota, sources } = slice;
  const timed = admittedHeadline?.kind === 'available';
  const read = React.useCallback((nowMs: number) => timed
    ? qualifyUsagePoolHeadline(pools, quota, sources, nowMs)
    : null, [pools, quota, sources, timed]);
  const readNextExpiry = React.useCallback((nowMs: number) => read(nowMs)?.nextExpiryAtMs ?? null, [read]);
  const nowMs = useSessionListRuntimeDeadlineNowMs(readNextExpiry, timed && presented && viewed);
  return React.useMemo(() => timed ? read(nowMs)?.headline : admittedHeadline, [admittedHeadline, nowMs, read, timed]);
}

/** An online machine of this Home: the daemon whose selector the read projects. */
export function useUsageSelectorMachineId(): string | null {
  const shown = useUsageReadsShown();
  const machines = useActiveMachineFacts(true, shown);
  const scope = useActiveServerAccountScope();
  const reachabilityRevision = useMachineReachabilityRevision(shown && scope != null, scope ?? undefined);
  const nowMs = useMachinePresenceNowMs(machines, shown);
  return React.useMemo(
    () => machines.find((machine) => isMachineSelectableForFleet(scope, machine, nowMs))?.id ?? null,
    [machines, scope, reachabilityRevision, nowMs],
  );
}

function samePoolMachineReachability(left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]): boolean {
  return left.length === right.length && left.every((summary, index) => summary.reachability === right[index]?.reachability);
}

/**
 * The Machines a pool's switching order can be read on under this Machines filter, by the names the
 * Machines filter shows. Mounted only while a person is asked to choose one (`choose_machine`).
 */
export function useUsagePoolMachineChoices(machineIds: readonly string[]): readonly Readonly<{ id: string; name: string }>[] {
  const lifetime = useActiveServerAccountScopeLifetime();
  const serverId = lifetime?.scope.serverId ?? '';
  const selectNames = useShallow(React.useCallback((machines: readonly Machine[]) => {
    // Peer names can change a displayed suffix; unrelated Machine facts cannot change this selection.
    const names = resolveMachineDisplayNames(machines);
    return new Map(machines.filter(machine => !isMachineReplaced(machine)
      && (machineIds.length === 0 || machineIds.includes(machine.id)))
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(machine => [machine.id, names.get(machine.id) ?? machine.id] as const));
  }, [machineIds]));
  const names = useMachineListForServerSelection(serverId, selectNames);
  const ids = React.useMemo(() => [...names.keys()], [names]);
  const presence = useMachinePresenceSummaries(serverId, ids, lifetime, samePoolMachineReachability);
  return React.useMemo(() => ids.flatMap((id, index) => presence[index]?.reachability === 'reachable'
    ? [{ id, name: names.get(id) ?? id }] : []), [ids, names, presence]);
}

type ResolvedPoolSelection = Extract<ConnectedServicePoolSelectionGetResponseV1, { selection: unknown }>;
export type UsagePoolMemberStatus = 'none_known' | 'all_excluded' | 'known';
export type UsagePoolSelectionState =
  | (ResolvedPoolSelection & Readonly<{ memberStatus: UsagePoolMemberStatus; refreshError?: 'failed' | 'no_machine' }>)
  | Exclude<ConnectedServicePoolSelectionGetResponseV1, ResolvedPoolSelection>
  | 'loading'
  | 'not_loaded'
  | 'failed'
  | 'no_machine'
  | 'unsupported'
  /** Several Machines are in scope and each keeps its own order: the person chooses whose order to see. */
  | 'choose_machine';

/**
 * The Resource's admitted selector projection. It is evidence, not a controller; this hook creates
 * no RPC, lifetime or polling path and never re-derives the selector's order.
 */
export function useUsagePoolSelections(
  slice: UsageQueryResultSlice,
  accounts: readonly UsagePlanAccount[],
): ReadonlyMap<string, UsagePoolSelectionState> | null {
  const orderHeldBack = accounts.length > 0 && accounts.every(account => isUsageQuotaOwnershipUnproven(account.state));
  return React.useMemo(() => orderHeldBack ? null : new Map<string, UsagePoolSelectionState>((slice.pools ?? []).map(pool => {
    const key = `${pool.group.service.pluginId}/${pool.group.service.localId}:${pool.group.groupId}`;
    const selection = pool.selection;
    const state = (selection.value && 'selection' in selection.value
      ? { ...selection.value, ...(selection.errorCode ? {
        refreshError: selection.errorCode === 'no_machine' ? 'no_machine' as const : 'failed' as const,
      } : {}) } : selection.value) ??
      (selection.status === 'pending' && selection.machineId ? 'loading'
        : selection.status === 'not_loaded' || selection.status === 'pending' ? 'not_loaded'
        : selection.errorCode === 'no_machine' ? 'no_machine'
        : selection.status === 'unknown' && !selection.machineId ? 'choose_machine'
        : selection.status === 'unsupported' ? 'unsupported' : 'failed');
    if (typeof state === 'string' || 'status' in state) return [key, state] as const;
    const { selected, excluded, decisionTrace } = state.selection;
    // A machine's empty trace is not evidence that the pool's accounts are unusable.
    const memberStatus: UsagePoolMemberStatus = !selected && decisionTrace.orderedEligibleCandidates.length === 0
      ? excluded.length > 0 && decisionTrace.candidates.every(candidate => excluded.some(entry => entry.profileId === candidate.profileId))
        ? 'all_excluded' : decisionTrace.candidates.length === 0 && excluded.length === 0 ? 'none_known' : 'known'
      : 'known';
    return [key, { ...state, memberStatus }] as const;
  })), [orderHeldBack, slice.pools]);
}
