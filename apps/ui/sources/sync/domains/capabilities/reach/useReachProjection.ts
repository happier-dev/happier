import * as React from 'react';
import {
  projectReachForMachinesV1,
  type ReachProjectionV1,
} from '@happier-dev/protocol/reach/projectReachV1';
import type { ReachRulesV1 } from '@happier-dev/protocol/reach/reachRuleV1';
import { selectMachineFleetFromRecord } from '@/sync/domains/machines/identity/filterVisibleMachines';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import { useActiveServerAccountScope, useMachineDisplayById, useMachineDisplaysByServerId } from '@/sync/store/hooks';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { useMachineAgentsByMachine } from '@/agents/machineAgents/useMachineAgents';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useReachRulesCatalog } from '@/sync/store/useReachRulesCatalog';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveWorkspaceDisplayLabel } from '@/sync/domains/workspaces/workspaceLabel';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { readInstalledMachineAgentInventory } from './installedMachineAgents';
import { getAcpCatalogSnapshot, subscribeAcpCatalogSnapshots } from '@/sync/store/settings/acpCatalogSnapshot';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
  captureDaemonMergedProjectionReader,
  type DaemonMergedProjectionSummary,
} from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { useSkillFeatureEnabled } from '@/sync/domains/skills/useSkillFeatureEnabled';

export type ReachMachineProjection = Readonly<
  ReachProjectionV1[number] & { online: boolean | null; offline: boolean; projectKey?: string; agentInventoryComplete?: boolean }
>;
const empty: readonly ReachMachineProjection[] = Object.freeze([]);
const emptyProjects: readonly Readonly<{ projectKey: string; name: string; machineCount: number }>[] = Object.freeze([]);
const noHomes: readonly string[] = Object.freeze([]);
const emptyWorkspaceRefs: readonly WorkspaceRefV1[] = Object.freeze([]);

/** Accepted Account Projects, from the same scoped rows and grouping owner as Projects and reach. */
export function useReachProjects(serverId?: string | null) {
  const scope = useAccountSettingsScope();
  const rows = useProjectAccountRows();
  return React.useMemo(() => {
    if (!scope || !rows || !areServerAccountScopesEqual(scope, rows.scope)
      || (serverId && !areServerProfileIdentifiersEquivalent(serverId, scope.serverId))) {
      return { projects: emptyProjects, workspaceRefs: emptyWorkspaceRefs };
    }
    const workspaceRefs = rows.workspaceRefs.filter(ref => areServerProfileIdentifiersEquivalent(ref.serverId, scope.serverId));
    const grouped = projectProjectListV1({ serverId: scope.serverId, workspaceRefs,
      organizations: rows.organizations, normalizeServerId: resolveServerProfileScopeIdForIdentifier });
    const organizationByProjectKey = new Map<string, (typeof rows.organizations)[number]>();
    for (const row of rows.organizations) {
      if (!areServerProfileIdentifiersEquivalent(row.key.serverId, scope.serverId)) continue;
      if (!organizationByProjectKey.has(row.key.projectKey)) {
        organizationByProjectKey.set(row.key.projectKey, row);
      }
    }
    // Hidden Projects remain valid rule targets and must keep their names in existing rules.
    const projects = [...grouped.projectGroups, ...grouped.hiddenProjectGroups].map(group => {
      const ref = group.items[0]!;
      const organization = organizationByProjectKey.get(group.projectKey.projectKey);
      return { projectKey: group.projectKey.projectKey,
        name: organization?.value.label ?? resolveWorkspaceDisplayLabel({ scope: workspaceScopeFromProject(ref, ref.rootPath), workspaceRef: ref,
          fallbackPathLabel: resolveWorkspacePathBasenameV1(ref.rootPath) ?? ref.rootPath }),
        machineCount: new Set(group.items.map(item => item.machineId)).size };
    });
    return { projects, workspaceRefs };
  }, [scope, rows, serverId]);
}

/** The name inputs `resolveMachineDisplayNames` reads, for the whole fleet in id order. */
function readNameSources(displays: Readonly<Record<string, MachineDisplayRenderable>>) {
  return [...selectMachineFleetFromRecord(displays)].sort((left, right) => left.id.localeCompare(right.id))
    .map(machine => ({ id: machine.id,
      metadata: machine.metadata !== null ? { displayName: machine.metadata?.displayName ?? null, host: machine.metadata?.host ?? null } : null,
      managedMachineRef: machine.managedMachineRef,
      ...(machine.availability?.kind ? { availability: { kind: machine.availability.kind } } : {}) }));
}

/** One Account machine as reach sees it: published install facts and REACH's presence predicate. */
export type ReachMachine = Readonly<{
  machineId: string;
  platform: 'win32' | 'posix' | null;
  /** The machine's own published OS and CPU (`darwin`/`linux`/`win32`, `arm64`/`x64`): platform-fit facts, null while unknown. */
  os?: string | null;
  arch?: string | null;
  agentIds: readonly string[];
  /** Configured instance inventory may still be unknown even while its factory is published. */
  agentInventoryComplete?: boolean;
  /** Per-Machine declarations from the existing inert catalog cache; absent while cold. */
  agentDeclarationsById?: PluginProjectionV2['agentsById'] | null;
  /** Display name from the admitted display owner; independent of presence. */
  name: string | null;
  /** null while this Home/Account has no current presence observation. */
  online: boolean | null;
  offline: boolean;
  /** When an offline machine was last seen; null when online or unknown. */
  lastSeenAt: number | null;
}>;

/**
 * Published install facts work on a fresh device and remain available offline. Retained
 * metadata without that projection can use device-cache facts without starting RPCs.
 */
type InstalledReachMachine = Omit<ReachMachine, 'name' | 'online' | 'offline' | 'lastSeenAt'>;

/**
 * `machineIds` narrows the result to those Machines (a Machine's own page): its selectors then read only their
 * facts, so the rest of the fleet opening or changing redraws nothing. Names are still disambiguated against the
 * whole fleet, the same names the fleet-wide read gives.
 */
export function useReachMachines(options?: Readonly<{ machineIds?: readonly string[]; scope?: ServerAccountScope }>): Readonly<{
  scope: ServerAccountScope | null;
  machines: readonly ReachMachine[];
  placeMachines: readonly Readonly<{ machineId: string; name: string }>[];
  agentIds: readonly string[];
}> {
  const onlyKey = options?.machineIds ? [...new Set(options.machineIds)].sort().join('\n') : null;
  const only = React.useMemo(() => onlyKey === null ? null : new Set(onlyKey ? onlyKey.split('\n') : []), [onlyKey]);
  const activeScope = useAccountSettingsScope();
  const requestedScope = options?.scope ?? activeScope;
  const serverId = requestedScope?.serverId;
  const accountId = requestedScope?.accountId;
  const scope = React.useMemo(
    () => (serverId && accountId ? { serverId, accountId } : null),
    [serverId, accountId],
  );
  const profileScope = useActiveServerAccountScope();
  const { binding } = useServerCredentialAccountScopeBinding(serverId);
  const usesActiveInventory = Boolean(scope && profileScope && scope.accountId === profileScope.accountId
    && areServerProfileIdentifiersEquivalent(scope.serverId, profileScope.serverId));
  const admitted = Boolean(scope && binding?.isCurrent()
    && scope.accountId === binding.scope.accountId
    && areServerProfileIdentifiersEquivalent(scope.serverId, binding.scope.serverId)
    && (usesActiveInventory || options?.scope));
  const addressedServerId = admitted && !usesActiveInventory ? serverId : undefined;
  const addressedHomes = React.useMemo(() => addressedServerId ? [addressedServerId] : noHomes, [addressedServerId]);
  const addressedDisplays = useMachineDisplaysByServerId(addressedHomes);
  const displays = addressedServerId ? addressedDisplays[addressedServerId] : undefined;
  // Both inventory reads project the same facts. The active-home projection retains its field-local subscriptions.
  const readDisplayNames = React.useCallback((rows: Readonly<Record<string, MachineDisplayRenderable>>) => only
    ? [...resolveMachineDisplayNames(readNameSources(rows))].filter(([machineId]) => only.has(machineId)).flat()
    : readNameSources(rows).flatMap(source => [source.id, source.metadata?.displayName ?? null, source.metadata?.host ?? null,
      source.metadata !== null, source.availability?.kind ?? null, source.managedMachineRef?.managedId ?? null]), [only]);
  const readCapabilityInputs = React.useCallback((rows: Readonly<Record<string, MachineDisplayRenderable>>) => [...selectMachineFleetFromRecord(rows)]
    .filter(machine => !only || only.has(machine.id)).sort((left, right) => left.id.localeCompare(right.id))
    .flatMap(machine => [machine.id, machine.metadata?.platform ?? null, machine.metadata?.arch ?? null,
      machine.metadata?.agentInventory?.installedAgentIds.length ?? null,
      ...(machine.metadata?.agentInventory?.installedAgentIds ?? [])]), [only]);
  const wantsActiveInventory = admitted && usesActiveInventory;
  const activeNames = useMachineDisplayById(rows => wantsActiveInventory ? readDisplayNames(rows) : noHomes,
    wantsActiveInventory ? undefined : noHomes);
  const activeCapabilities = useMachineDisplayById(rows => wantsActiveInventory ? readCapabilityInputs(rows) : noHomes,
    wantsActiveInventory ? undefined : noHomes);
  const displayNames = React.useMemo(() => displays ? readDisplayNames(displays) : activeNames,
    [activeNames, displays, readDisplayNames]);
  const capabilityInputs = React.useMemo(() => displays ? readCapabilityInputs(displays) : activeCapabilities,
    [activeCapabilities, displays, readCapabilityInputs]);
  const placeMachines = React.useMemo(() => {
    if (!admitted) return [];
    if (only) {
      const named = [];
      for (let index = 0; index < displayNames.length; index += 2) {
        named.push({ machineId: displayNames[index] as string, name: displayNames[index + 1] as string });
      }
      return named;
    }
    const sources = [];
    for (let index = 0; index < displayNames.length; index += 6) {
      const [id, displayName, host, hasMetadata, availability, managedId] = displayNames.slice(index, index + 6) as [
        string, string | null, string | null, boolean, string | null, string | null,
      ];
      sources.push({ id, metadata: hasMetadata ? { displayName, host } : null,
        managedMachineRef: managedId === null ? null : { managedId },
        ...(availability ? { availability: { kind: availability } } : {}) });
    }
    return [...resolveMachineDisplayNames(sources)].map(([machineId, name]) => ({ machineId, name }));
  }, [admitted, displayNames, only]);
  const namesById = React.useMemo(() => new Map(placeMachines.map(machine => [machine.machineId, machine.name])), [placeMachines]);
  const machines = React.useMemo(
    () => {
      if (!admitted) return [];
      const result = [];
      for (let index = 0; index < capabilityInputs.length;) {
        const [id, platform, arch, installedCount] = capabilityInputs.slice(index, index + 4) as [
          string, string | null, string | null, number | null,
        ];
        index += 4;
        const agentInventory = installedCount === null ? undefined
          : { installedAgentIds: capabilityInputs.slice(index, index + installedCount) as string[] };
        index += installedCount ?? 0;
        result.push({ id, platform, arch, agentInventory });
      }
      return result;
    },
    [admitted, capabilityInputs],
  );
  const machineIds = React.useMemo(
    () => machines.map((machine) => machine.id),
    [machines],
  );
  const profilesGeneration = useServerProfilesGeneration();
  const projectionReaders = React.useMemo(() => {
    const resolveScopeId = captureServerProfileScopeResolver();
    return machineIds.map(machineId => captureDaemonMergedProjectionReader({ machineId, serverId }, resolveScopeId));
  }, [machineIds, profilesGeneration, serverId]);
  const installed = useMachineAgentsByMachine({
    serverId: scope?.serverId ?? '',
    machineIds,
    load: false,
  });
  const presence = useMachinePresenceSummaries(scope?.serverId, machineIds);
  const declarationsRef = React.useRef<readonly DaemonMergedProjectionSummary[]>([]);
  const readDeclarations = React.useCallback(() => {
    const next = projectionReaders.map(reader => reader.readSummary());
    const previous = declarationsRef.current;
    if (previous.length === next.length && next.every((row, index) => row === previous[index])) return previous;
    declarationsRef.current = next;
    return next;
  }, [projectionReaders]);
  const subscribeDeclarations = React.useCallback((listener: () => void) => {
    const disposers = projectionReaders.map(reader => reader.subscribeSummary(listener));
    return () => { for (const dispose of disposers) dispose(); };
  }, [projectionReaders]);
  const declarations = React.useSyncExternalStore(subscribeDeclarations, readDeclarations, readDeclarations);
  const readAcp = React.useCallback(() => getAcpCatalogSnapshot(scope), [scope]);
  const acp = React.useSyncExternalStore(subscribeAcpCatalogSnapshots, readAcp, readAcp);
  const definitionIds = React.useMemo(() => acp?.data?.definitions.map(definition => definition.id), [acp?.data]);
  // An inventory or declaration re-read that finds the same facts keeps each machine's published row.
  const retainedInstalled = React.useRef<readonly InstalledReachMachine[] | null>(null);
  const installedMachines = React.useMemo(
    () => retainedInstalled.current = retainKeyedRows(retainedInstalled.current,
      machines.map((machine, index): InstalledReachMachine => {
        const inventory = readInstalledMachineAgentInventory(machine.agentInventory, installed.get(machine.id), definitionIds);
        return {
          machineId: machine.id,
          platform:
            machine.platform === 'win32' ? 'win32' as const : machine.platform ? 'posix' as const : null,
          os: machine.platform,
          arch: machine.arch,
          agentIds: inventory.agentIds,
          agentInventoryComplete: inventory.complete,
          agentDeclarationsById: declarations[index]?.inputs?.agentDeclarationsById ?? null,
        };
      }), machine => machine.machineId, { freeze: false }),
    [machines, installed, declarations, definitionIds],
  );
  const agentIds = React.useMemo(() => [...new Set(installedMachines.flatMap(machine => machine.agentIds))], [installedMachines]);
  const retainedReach = React.useRef<readonly ReachMachine[] | null>(null);
  const reach = React.useMemo(
    () => retainedReach.current = retainKeyedRows(retainedReach.current, installedMachines.map((machine, index): ReachMachine => ({ ...machine,
      name: namesById.get(machine.machineId) ?? null,
      online: presence[index]?.reachability === 'reachable' ? true
        : presence[index]?.reachability === 'unreachable' ? false : null,
      offline: presence[index]?.reachability === 'unreachable',
      lastSeenAt: presence[index]?.lastSeenAt ?? null,
    })), machine => machine.machineId, { freeze: false }),
    [installedMachines, namesById, presence],
  );
  return React.useMemo(() => ({ scope, machines: reach, placeMachines, agentIds }), [scope, reach, placeMachines, agentIds]);
}

/** One item's reach on each Account machine, through P2's projection. */
export function projectReachOnMachines(
  rules: ReachRulesV1,
  machines: readonly ReachMachine[],
  projectKey?: string,
  workspaceRefs: readonly WorkspaceRefV1[] = [],
  skill?: Parameters<typeof projectReachForMachinesV1>[1]['skill'],
): readonly ReachMachineProjection[] {
  const projected: ReachMachineProjection[] = projectReachForMachinesV1(rules, { projectKey, machines, skill }).map(
    (row, index) => ({ ...row, online: machines[index]?.online ?? null, offline: machines[index]?.offline ?? false,
      agentInventoryComplete: machines[index]?.agentInventoryComplete }),
  );
  if (projectKey) return projected;
  const projectKeys = new Set(rules.flatMap(rule => rule.target.t === 'project' ? [rule.target.projectKey] : []));
  for (const key of projectKeys) {
    const machineIds = new Set(workspaceRefs.filter(ref => (ref.projectKey ?? ref.id) === key).map(ref => ref.machineId));
    const members = machines.filter(machine => machineIds.has(machine.machineId));
    projected.push(...projectReachForMachinesV1(rules, { projectKey: key, machines: members, skill })
      .map((row, index) => ({ ...row, projectKey: key, online: members[index]?.online ?? null, offline: members[index]?.offline ?? false,
        agentInventoryComplete: members[index]?.agentInventoryComplete })));
  }
  return projected;
}

/** Passive Machine facts: offline machines retain their installed-Agent observations. */
export function useReachProjection(
  kind: 'skill' | 'mcp_server',
  itemId: string,
  opts?: Readonly<{ projectKey?: string }>,
): readonly ReachMachineProjection[] {
  const catalog = useReachRulesCatalog(kind, itemId);
  const { scope, machines } = useReachMachines();
  const isFeatureEnabled = useSkillFeatureEnabled(kind === 'skill' ? scope?.serverId : null);
  const { workspaceRefs } = useReachProjects(scope?.serverId);
  return React.useMemo(
    () =>
      !scope || !catalog.valueAvailable
        ? empty
        : projectReachOnMachines(catalog.rules, machines, opts?.projectKey, workspaceRefs,
          kind === 'skill' ? { skillId: itemId, isFeatureEnabled } : undefined),
    [scope, catalog.valueAvailable, catalog.rules, opts?.projectKey, machines, workspaceRefs, kind, itemId, isFeatureEnabled],
  );
}
