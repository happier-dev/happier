import * as React from 'react';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { machineAdministrationTargetPreferencesState } from '@/sync/domains/state/machineAdministrationUiState';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { resolveMcpServerAdministrationMachineId } from '@/sync/ops/actions/mcpServerAdministrationTarget';
import { isMcpSignInService, type McpSignInGrantDiagnostics } from './mcpSignInGrantView';

type Diagnostics = Readonly<Record<string, McpSignInGrantDiagnostics | undefined>>;
type Partition = {
  resolved: Map<string, McpSignInGrantDiagnostics>;
  inFlight: Map<string, Promise<McpSignInGrantDiagnostics>>;
  listeners: Set<() => void>;
};

const EMPTY: Diagnostics = Object.freeze({});
const diagnosticsPartitions = new WeakMap<ActiveServerAccountScopeLifetime, Partition>();

function partitionFor(lifetime: ActiveServerAccountScopeLifetime): Partition {
  const existing = diagnosticsPartitions.get(lifetime);
  if (existing) return existing;
  const partition: Partition = {
    resolved: new Map(),
    inFlight: new Map(),
    listeners: new Set(),
  };
  diagnosticsPartitions.set(lifetime, partition);
  lifetime.onRetire(() => {
    partition.resolved.clear();
    partition.inFlight.clear();
    diagnosticsPartitions.delete(lifetime);
    for (const listener of partition.listeners) listener();
  });
  return partition;
}

function grantCacheKey(machineId: string, grant: QualifiedConnectedAccountProfileV4): string {
  return JSON.stringify([machineId, grant.ref.accountId, grant.credentialRevision ?? null, grant.configurationRevision ?? null]);
}

function isCacheableGrant(scope: AccountSettingsScope, grant: QualifiedConnectedAccountProfileV4): boolean {
  if (grant.revisionSemantics !== 'revisioned' || !grant.credentialRevision || !grant.configurationRevision) return false;
  const state = getStorage().getState();
  if (!areAccountSettingsScopesEqual(state.profileScope, scope)) return false;
  const profileGrants = state.profile.connectedAccountsV4;
  if (!profileGrants) return false;
  return profileGrants.some((candidate) =>
    candidate.ref.service === grant.ref.service
    && candidate.ref.accountId === grant.ref.accountId
    && candidate.credentialRevision === grant.credentialRevision
    && candidate.configurationRevision === grant.configurationRevision,
  );
}

const MCP_SIGN_IN_DIAGNOSTICS_STORAGE_SCOPE = Object.freeze({
  machines: true as const,
  machineListByServerId: true as const,
  machineListStatusByServerId: true as const,
});

/** On-demand safe configuration reads, invalidated by the Connected Account's canonical revisions.
 * No token, new store or polling: all surfaces consume this reader and the ONE grant view.
 */
export function useMcpSignInGrantDiagnostics(profiles: readonly QualifiedConnectedAccountProfileV4[] | null | undefined,
  scope: AccountSettingsScope | null | undefined): Diagnostics {
  const activeLifetime = useActiveServerAccountScopeLifetime(Boolean(scope));
  const lifetime = activeLifetime && scope && areAccountSettingsScopesEqual(activeLifetime.scope, scope)
    ? activeLifetime : null;
  const partition = React.useMemo(() => (lifetime ? partitionFor(lifetime) : null), [lifetime]);
  const execution = useMountedActionExecution(scope ?? null);
  const { execute, ready } = execution;
  const grants = React.useMemo(
    () => (profiles ?? []).filter(profile => isMcpSignInService(profile.ref.service)),
    [profiles],
  );
  const enabled = Boolean(scope && grants.length);
  // Observe the resolved administration Machine, never whole-fleet inventory: another Machine's daemon state or
  // hydration changes nothing here unless it changes which Machine answers. Exact saved targets retain
  // Administration's explicit-request admission; absent preferences keep the same automatic choice as Sign in.
  const subscribeStore = React.useCallback((listener: () => void) => {
    if (!enabled || !scope) return () => {};
    const stopStore = getStorage().subscribe((next, prev) => {
      if (
        next.machines === prev.machines
        && next.machineListByServerId === prev.machineListByServerId
        && next.machineListStatusByServerId === prev.machineListStatusByServerId
      ) {
        return;
      }
      listener();
    }, MCP_SIGN_IN_DIAGNOSTICS_STORAGE_SCOPE);
    const stopPreference = machineAdministrationTargetPreferencesState.subscribeKey(
      serverAccountScopedResourceKey(scope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.mcpServers),
      listener,
    );
    return () => { stopStore(); stopPreference(); };
  }, [enabled, scope]);
  const readMachineId = React.useCallback(() => enabled && scope
    ? resolveMcpServerAdministrationMachineId(scope, { intent: 'retry' }) : null, [enabled, scope]);
  const machineId = React.useSyncExternalStore(subscribeStore, readMachineId, readMachineId);
  const key = scope && grants.length > 0 ? JSON.stringify([scope.serverId, scope.accountId, machineId,
    grants.map(grant => [grant.ref.accountId, grant.credentialRevision, grant.configurationRevision])]) : null;
  const inputs = React.useRef({ grants, machineId, scope, lifetime, partition, isCurrent: execution.isCurrent });
  inputs.current = { grants, machineId, scope, lifetime, partition, isCurrent: execution.isCurrent };
  const [state, setState] = React.useState<Readonly<{ key: string | null; values: Diagnostics }>>({ key: null, values: EMPTY });

  // Synchronously resolve from the active lifetime's partition when every requested grant is already cached.
  const cachedValues = React.useMemo<Diagnostics | null>(() => {
    if (!key || !scope || !machineId || !partition || !lifetime?.isCurrent()) return null;
    const entries: Array<readonly [string, McpSignInGrantDiagnostics]> = [];
    for (const grant of grants) {
      if (!isCacheableGrant(scope, grant)) return null;
      const hit = partition.resolved.get(grantCacheKey(machineId, grant));
      if (!hit) return null;
      entries.push([grant.ref.accountId, hit]);
    }
    return Object.fromEntries(entries);
  }, [grants, key, lifetime, machineId, partition, scope]);

  React.useEffect(() => {
    if (!key || !ready || cachedValues) return;
    const current = inputs.current;
    if (!current.machineId) {
      setState({ key, values: Object.fromEntries(current.grants.map(grant => [grant.ref.accountId, { unavailable: true, notAsked: true }])) });
      return;
    }
    const controller = new AbortController();
    const targetMachineId = current.machineId;
    const activePartition = current.partition;
    const activeScopeLifetime = current.lifetime;
    const currentScope = current.scope;
    void Promise.all(current.grants.map(async grant => {
      const canShare = Boolean(
        activePartition
        && activeScopeLifetime?.isCurrent()
        && currentScope
        && isCacheableGrant(currentScope, grant),
      );
      if (canShare && activePartition && activeScopeLifetime) {
        const cacheKey = grantCacheKey(targetMachineId, grant);
        const resolved = activePartition.resolved.get(cacheKey);
        if (resolved) return [grant.ref.accountId, resolved] as const;
        let pending = activePartition.inFlight.get(cacheKey);
        if (!pending) {
          pending = (async (): Promise<McpSignInGrantDiagnostics> => {
            const result = await execute('connectedServices.configuration.get', {
              machineId: targetMachineId, target: { kind: 'account', account: grant.ref },
            }).catch(() => null);
            const parsed = result?.ok
              ? CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.get'].safeParse(result.result)
              : null;
            if (parsed?.success) {
              const value: McpSignInGrantDiagnostics = { configuration: parsed.data };
              if (activeScopeLifetime.isCurrent()) {
                activePartition.resolved.set(cacheKey, value);
              }
              return value;
            }
            return { unavailable: true };
          })();
          activePartition.inFlight.set(cacheKey, pending);
          void pending.finally(() => {
            if (activePartition.inFlight.get(cacheKey) === pending) {
              activePartition.inFlight.delete(cacheKey);
            }
          });
        }
        return [grant.ref.accountId, await pending] as const;
      }
      const result = await execute('connectedServices.configuration.get', {
        machineId: targetMachineId, target: { kind: 'account', account: grant.ref },
      }, { signal: controller.signal }).catch(() => null);
      const parsed = result?.ok
        ? CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.get'].safeParse(result.result)
        : null;
      return [grant.ref.accountId, parsed?.success ? { configuration: parsed.data } : { unavailable: true }] as const;
    })).then(entries => {
      if (!controller.signal.aborted && current.isCurrent()) setState({ key, values: Object.fromEntries(entries) });
    });
    return () => controller.abort();
  }, [cachedValues, execute, key, ready]);

  if (!key) return EMPTY;
  if (cachedValues) return cachedValues;
  return state.key === key ? state.values : EMPTY;
}
