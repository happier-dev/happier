import * as React from 'react';
import type { DeploymentEnvironmentReadCollectionV1 } from '@happier-dev/deployments';
import { useDeploymentInventory } from '@/components/projects/deployments/useDeploymentProject';
import type { DeploymentEnvironmentCatalogIdentity } from '@/components/projects/deployments/rows/DeploymentEnvironmentRow';
import { projectDeploymentEnvironmentTabResult, type DeploymentEnvironmentTabResult } from '@/components/projects/deployments/useDeploymentReads';
import { useProjectSource, useProjectSourceActionExecute } from '@/components/projects/sources/useProjectSources';
import { readProjectSourcesCatalog } from '@/components/projects/sources/projectSourcesCatalog';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readMachineDeploymentReferencesV1, type MachineDeploymentReferencesPageV1,
  type MachineReferenceV1 } from '@happier-dev/protocol/machines/machineReferenceCensusV1';
import { readDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { isAccountCurrentnessEntityIdV1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiMachineDeploymentReferenceReader } from '@/sync/ops/actions/managedMachineReferenceDeps';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';

export type MachineServiceEnvironmentHeader = Readonly<{ title: string; projectSourceId: string; manage: boolean;
  catalog?: DeploymentEnvironmentCatalogIdentity; railpack?: true }>;
const NO_ENVIRONMENTS: DeploymentEnvironmentReadCollectionV1['items'] = Object.freeze([]);

export type MachineDeploymentRoleEnvironment = MachineServiceEnvironmentHeader & Readonly<{
  environmentId: string; roles: NonNullable<MachineReferenceV1['deploymentRoles']>;
}>;

type CensusRead = Readonly<{ value: MachineDeploymentReferencesPageV1 | null; unavailable: boolean }>;
type CensusEntry = { read: CensusRead | null; listeners: Set<() => void>; load: () => void; start: () => void; stop: (() => void) | null };

/**
 * One census read per Machine per Account lifetime, however many surfaces show it (the Machine page header's role
 * facts and the Services tab's roles section): every consumer subscribes to the same entry. The entry keeps its last
 * answer while nothing is subscribed, so a surface presented again shows it while the refresh runs.
 */
const censusEntries = new WeakMap<ServerAccountScopeLifetime, Map<string, CensusEntry>>();

function censusEntry(lifetime: ServerAccountScopeLifetime, serverId: string, machineId: string): CensusEntry {
  let byMachine = censusEntries.get(lifetime);
  if (!byMachine) { byMachine = new Map(); censusEntries.set(lifetime, byMachine); }
  const existing = byMachine.get(machineId);
  if (existing) return existing;
  let controller: AbortController | null = null;
  let reading = false;
  let pending = false;
  const entry: CensusEntry = { read: null, listeners: new Set(), stop: null, load: () => {}, start: () => {} };
  const publish = (value: MachineDeploymentReferencesPageV1 | null) => {
    const next = retainDeep(entry.read?.value, value ?? entry.read?.value ?? null);
    const unavailable = value === null;
    if (entry.read?.value === next && entry.read.unavailable === unavailable) return;
    entry.read = { value: next, unavailable };
    entry.listeners.forEach(listener => listener());
  };
  entry.load = () => {
    const signal = controller?.signal;
    if (!signal || signal.aborted || !lifetime.isCurrent()) return;
    if (reading) { pending = true; return; }
    reading = true;
    void (async () => {
      do {
        pending = false;
        let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
        try {
          account = await captureLazyActionAccountContext(serverId, signal);
          if (account.accountId !== lifetime.scope.accountId || !account.serverIdentityId) throw new Error('deployment_references_unavailable');
          const readPage = createUiMachineDeploymentReferenceReader(account);
          // Partial coverage also means other people's Environments this person may not see; only a failed page is a failure.
          let failed = false;
          const value = await readMachineDeploymentReferencesV1({ homeId: account.serverIdentityId,
            machineId, signal }, selection => readPage(selection, signal).catch(error => { failed = true; throw error; }));
          account.assertCurrent();
          if (!signal.aborted && lifetime.isCurrent()) publish(failed ? null : value);
        } catch {
          if (!signal.aborted && lifetime.isCurrent()) publish(null);
        } finally { account?.dispose(); }
      } while (pending && !signal.aborted);
      reading = false;
    })();
  };
  entry.start = () => {
    controller = new AbortController();
    const current = controller;
    const stopRetirement = lifetime.onRetire(() => current.abort());
    const stopChanges = subscribeHomeAccountChange(event => {
      if (event.changeKinds && !event.changeKinds.includes('account')) return;
      if (!event.entityIds || event.entityIds.some(id => isAccountCurrentnessEntityIdV1(id)
        || id === PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 || id === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1
        || readDeploymentAccountChangeV1({ kind: 'account', entityId: id }))) entry.load();
    }, { serverIds: [serverId], reconnect: { readNotCurrent: () => !entry.read?.value } });
    entry.stop = () => { current.abort(); stopChanges(); stopRetirement.dispose(); reading = false; pending = false; entry.stop = null; };
    entry.load();
  };
  byMachine.set(machineId, entry);
  return entry;
}

function subscribeCensus(entry: CensusEntry, listener: () => void): () => void {
  entry.listeners.add(listener);
  if (entry.listeners.size === 1) entry.start();
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0) entry.stop?.();
  };
}

const NO_SUBSCRIPTION = () => () => {};

/** Shared deployment-reference census for a Machine, without fetching Environment headers. */
export function useMachineDeploymentRoleCensus(input: Readonly<{ serverId: string; machineId: string; active: boolean }>) {
  const { binding: lifetime } = useServerCredentialAccountScopeBinding(input.serverId);
  const live = lifetime?.isCurrent() ? lifetime : null;
  // Keyed by the Account's owner lifetime, which every reader of this Home/Account shares (each reader's own binding
  // differs), so the header and the Services tab land on one entry.
  const entry = React.useMemo(() => live && input.machineId
    ? censusEntry(readServerAccountScopeOwnerLifetime(live), input.serverId, input.machineId) : null,
    [live, input.serverId, input.machineId]);
  const subscribe = React.useMemo(() => entry && input.active ? (listener: () => void) => subscribeCensus(entry, listener)
    : NO_SUBSCRIPTION, [entry, input.active]);
  const read = React.useSyncExternalStore(subscribe, () => entry?.read ?? null, () => entry?.read ?? null);
  const refresh = React.useCallback(() => entry?.load(), [entry]);
  const currentRead = live ? read : null;
  const value = currentRead?.value;
  const environmentIds = React.useMemo(() => [...new Set(value?.references.map(reference => reference.id) ?? [])], [value]);
  return React.useMemo(() => ({ currentRead, value, environmentIds, refresh }), [currentRead, value, environmentIds, refresh]);
}

/** Combine a Machine's deployment-reference census with already-loaded admitted Environment headers, retaining `environments` identity across status-only transitions. */
export function useProjectedMachineDeploymentRoles(
  census: ReturnType<typeof useMachineDeploymentRoleCensus>,
  loaded: Pick<ReturnType<typeof useMachineServiceEnvironments>, 'headers' | 'settled' | 'status' | 'result'>,
) {
  const { currentRead, value, environmentIds } = census;
  const environments = React.useMemo(() => (value?.references ?? []).flatMap(reference => {
    const header = loaded.headers.get(reference.id);
    return header ? [{ ...header, environmentId: reference.id, roles: reference.deploymentRoles ?? [] }] : [];
  }), [value, loaded.headers]);
  const status = currentRead === null || environmentIds.length > 0 && !loaded.settled ? 'loading' as const
    : currentRead.unavailable || !value || loaded.status === 'unavailable' ? 'unavailable' as const : 'ready' as const;
  const refresh = !currentRead?.unavailable && loaded.status === 'unavailable' && loaded.result.status === 'unavailable'
    ? loaded.result.retry : census.refresh;
  return React.useMemo(() => ({ environments, status, refresh }), [environments, status, refresh]);
}

/** Role-only Machines need no service inventory. Roles come from the same exact
 * relational owner as reboot review; names come only from admitted headers. */
export function useMachineDeploymentRoles(input: Readonly<{ serverId: string; machineId: string; active: boolean }>) {
  const census = useMachineDeploymentRoleCensus(input);
  const loaded = useMachineServiceEnvironments({ serverId: input.serverId, environmentIds: census.environmentIds, active: input.active });
  return useProjectedMachineDeploymentRoles(census, loaded);
}

/**
 * The admitted headers of exactly the Environments visible service rows belong to (plan 30 §3.8 "One Environment
 * grouping"): one read through the deployment owner's exact-id selector, never an Account-wide inventory scan or a
 * per-service read. Missing names stay absent; the inventory's typed result explains read availability.
 */
export function useMachineServiceEnvironments(input: Readonly<{
  serverId: string; environmentIds: readonly string[]; active: boolean;
}>): Readonly<{ headers: ReadonlyMap<string, MachineServiceEnvironmentHeader>; settled: boolean;
  status: ReturnType<typeof useDeploymentInventory>['snapshot']['status'];
  result: DeploymentEnvironmentTabResult<DeploymentEnvironmentReadCollectionV1['items'][number]> }> {
  const { binding: lifetime } = useServerCredentialAccountScopeBinding(input.serverId);
  const demand = React.useMemo(() => ({ mounted: input.active, visible: input.active, focused: input.active }), [input.active]);
  const read = useDeploymentInventory(input.environmentIds.length === 0 ? null : lifetime, demand,
    { environmentIds: input.environmentIds });
  const items = read.snapshot.value?.items ?? NO_ENVIRONMENTS;
  // An answered read settles loading; omission alone carries no permission decision.
  const settled = read.snapshot.status === 'ready' || read.snapshot.status === 'unavailable';
  const headers = React.useMemo(() => new Map(items.map(item => [item.environment.id, {
    title: item.title, projectSourceId: item.environment.projectSourceId, manage: item.environment.capabilities.manage,
    ...(item.railpack ? { railpack: item.railpack } : {}),
    ...(lifetime && item.catalogTemplate ? { catalog: { pin: item.catalogTemplate, scope: lifetime.scope } } : {}),
  }])), [items, lifetime]);
  const status = read.snapshot.status;
  const result = React.useMemo(() => projectDeploymentEnvironmentTabResult(read.snapshot, items, read.refresh,
    read.snapshot.value?.coverage), [read.snapshot, items, read.refresh]);
  return React.useMemo(() => ({ headers, settled, status, result }), [headers, settled, status, result]);
}

const EMPTY_SOURCE_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * Admitted names for a set of visible Sources resolved from one cached `projects.sources.list`
 * catalog read per Account lifetime, replacing `K` hidden per-Source `projects.sources.read` calls.
 * Falls back to `readSource(id).settle()` only for any IDs missing after the list settles or fails.
 */
export function useMachineServiceSourceNames(
  serverId: string,
  sourceIds: readonly string[],
  active = true,
): ReadonlyMap<string, string> {
  const { binding: lifetime } = useServerCredentialAccountScopeBinding(serverId);
  const execute = useProjectSourceActionExecute();
  const enabled = active && sourceIds.length > 0 && Boolean(lifetime?.isCurrent());
  const catalogOwner = React.useMemo(
    () => (enabled && lifetime ? readProjectSourcesCatalog(lifetime, execute) : null),
    [enabled, execute, lifetime],
  );
  const catalog = React.useMemo(() => catalogOwner?.read('', undefined) ?? null, [catalogOwner]);
  const subscribe = React.useCallback(
    (listener: () => void) => (catalog ? catalog.subscribe(listener) : NO_SUBSCRIPTION()),
    [catalog],
  );
  const getSnapshot = React.useCallback(
    () => (catalog ? catalog.getSnapshot() : null),
    [catalog],
  );
  const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const rows = snapshot?.rows ?? null;
  const catalogStatus = snapshot?.status ?? 'initial';
  React.useEffect(() => {
    if (!enabled || !catalogOwner || !catalog) return;
    const stopDemand = catalogOwner.demand();
    const state = catalog.getSnapshot();
    if (state.status === 'initial' || state.status === 'offline' || state.status === 'refused') {
      void catalog.load();
    }
    return stopDemand;
  }, [catalog, catalogOwner, enabled]);
  const wantedKey = sourceIds.join('\u0000');
  const catalogSettled = catalogStatus !== 'initial' && catalogStatus !== 'loading';
  const missingIdsKey = React.useMemo(() => {
    if (!enabled || !catalogSettled || !wantedKey) return '';
    const found = new Set((rows ?? []).map((row) => row.id));
    return sourceIds.filter((id) => !found.has(id)).join('\u0000');
  }, [catalogSettled, enabled, rows, sourceIds, wantedKey]);
  const [fallbackNames, setFallbackNames] = React.useState<ReadonlyMap<string, string>>(EMPTY_SOURCE_NAMES);
  React.useEffect(() => {
    if (!enabled || !catalogOwner || !missingIdsKey) return;
    let cancelled = false;
    const missing = missingIdsKey.split('\u0000').filter(Boolean);
    void Promise.all(
      missing.map(async (id) => {
        try {
          const detail = await catalogOwner.readSource(id).settle();
          return [id, detail?.name ?? null] as const;
        } catch {
          return [id, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setFallbackNames((previous) => {
        let changed = false;
        const next = new Map(previous);
        for (const [id, name] of entries) {
          if (name && next.get(id) !== name) {
            next.set(id, name);
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    });
    return () => { cancelled = true; };
  }, [catalogOwner, enabled, missingIdsKey]);
  return React.useMemo(() => {
    if (!wantedKey) return EMPTY_SOURCE_NAMES;
    const wanted = new Set(sourceIds);
    const names = new Map<string, string>();
    if (rows) {
      for (const row of rows) {
        if (wanted.has(row.id) && row.name) names.set(row.id, row.name);
      }
    }
    for (const id of wanted) {
      if (!names.has(id)) {
        const fallback = fallbackNames.get(id);
        if (fallback) names.set(id, fallback);
      }
    }
    return names.size > 0 ? names : EMPTY_SOURCE_NAMES;
  }, [fallbackNames, rows, sourceIds, wantedKey]);
}

/** The admitted Source's name, read once per distinct visible Source through its existing detail reader. */
export function useMachineServiceSourceName(serverId: string, sourceId: string | null, active = true): string | null {
  const { binding: lifetime } = useServerCredentialAccountScopeBinding(serverId);
  return useProjectSource(active ? lifetime : null, sourceId).source?.source.name ?? null;
}
