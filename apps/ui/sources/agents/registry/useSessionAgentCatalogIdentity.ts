import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities';

import { normalizeAgentCatalogId, resolveAgentCatalogProjection, resolveConfiguredAcpAgentCatalogProjection, type ResolvedAgentCatalogEntry } from '@/agents/backendCatalog/agentCatalogProjection';
import { useDaemonMergedProjectionSummary } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { BackendTargetRefV2Schema } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { machineAgentInventoryStore } from '@/agents/machineAgents/machineAgentInventoryStore';
import { getAcpCatalogSnapshot, subscribeAcpCatalogSnapshots } from '@/sync/store/settings/acpCatalogSnapshot';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { ALWAYS_ACTIVE, useActiveGatedExternalStore, type ActiveSignal } from '@/utils/react/activeGatedExternalStore';
const NO_MACHINES: readonly Readonly<{ machineId: string; agentIds: readonly string[] }>[] = Object.freeze([]);
const EMPTY_INVENTORY_KEYS: readonly string[] = Object.freeze([]);
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const NOOP_SUBSCRIBE = (_listener: () => void) => () => {};
const READ_EMPTY_STRING_SET = () => EMPTY_STRING_SET;
const READ_NULL_ACP = () => null;

const isBuiltInBackendIdCache = new Map<string, boolean>();
function isBuiltInBackendId(agentId: string): boolean {
    const cached = isBuiltInBackendIdCache.get(agentId);
    if (cached !== undefined) return cached;
    const valid = BackendTargetRefV2Schema.safeParse({ kind: 'backend', backendId: agentId }).success;
    if (isBuiltInBackendIdCache.size < 256) isBuiltInBackendIdCache.set(agentId, valid);
    return valid;
}

export type SessionAgentCatalogIdentity = Readonly<{
    entry: ResolvedAgentCatalogEntry;
    current: boolean;
    markAgentId: ResolvedAgentCatalogEntry['iconAgentId'];
}>;

function readBuiltInAgentIdentity(agentId: string, projection?: ReturnType<typeof useDaemonMergedProjectionSummary>): SessionAgentCatalogIdentity {
    const entry = resolveAgentCatalogProjection(agentId, { enabledAgentIds: [],
        mergedBackendProjectionById: projection?.inputs?.mergedBackendProjectionById ?? null,
        mergedProviderProjectionById: projection?.inputs?.mergedProviderProjectionById ?? null });
    return { entry, current: projection?.current ?? false, markAgentId: entry.isBuiltIn ? entry.iconAgentId : null };
}

/** The same identity outside React, where no Machine supplies installed definitions. */
export function readAgentCatalogIdentities(agentIds: readonly string[]): readonly SessionAgentCatalogIdentity[] {
    return agentIds.map(normalizeAgentCatalogId).filter(isBuiltInBackendId).map(agentId => readBuiltInAgentIdentity(agentId));
}

/** Several Agents' catalog identities (names and marks) from the same inert summary, in the given order. */
export function useAgentCatalogIdentities(input: Readonly<{
    agentIds: readonly string[];
    machineId: string | null;
    serverId: string | null;
    /** Aggregate reach words retain the Machines that supplied their concrete inventory. */
    machines?: readonly Readonly<{ machineId: string; agentIds: readonly string[] }>[];
    /** Surface data demand: while inactive, mounted rows keep their painted mark with 0 live subscriptions. */
    gate?: ActiveSignal;
}>): readonly SessionAgentCatalogIdentity[] {
    const gate = input.gate ?? ALWAYS_ACTIVE;
    const key = input.agentIds.join('\u0000');
    // The selected value may be a persisted target key; resolve just those identities.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const agentIds = React.useMemo(() => input.agentIds.map(normalizeAgentCatalogId), [key]);
    const projection = useDaemonMergedProjectionSummary({
        machineId: input.machineId,
        serverId: input.serverId,
        gate,
        agentIds,
    });
    const needsDefinitions = React.useMemo(() => agentIds.some(agentId => !isBuiltInBackendId(agentId)), [agentIds]);
    const accountScope = useAccountSettingsScope();
    const scope = needsDefinitions && accountScope && (!input.serverId
        || areServerProfileIdentifiersEquivalent(input.serverId, accountScope.serverId)) ? accountScope : null;
    const machines = needsDefinitions ? input.machines ?? (input.machineId ? [{ machineId: input.machineId, agentIds }] : NO_MACHINES) : NO_MACHINES;
    const machineKey = needsDefinitions ? JSON.stringify(machines) : '';
    const inventoryKeys = React.useMemo(() => scope
        ? machines.map(machine => serverAccountScopedResourceKey(scope, 'machine-agents', machine.machineId)) : EMPTY_INVENTORY_KEYS,
    // The key represents the Machine ids' contents, including for a new equal array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, machineKey]);
    // Identity needs installed configured membership, not check timestamps,
    // loading/offline state, versions or authentication presentation.
    const readInventory = useShallow<void, ReadonlySet<string>>(() => inventoryKeys.length === 0
        ? EMPTY_STRING_SET
        : new Set(inventoryKeys.flatMap((inventoryKey, index) =>
            machineAgentInventoryStore.read(inventoryKey).agents.filter(agent => agent.installed && agent.definitionId !== undefined
                && machines[index]?.agentIds.some(agentId => buildMachineAgentInventoryKey({ agentId, definitionId: agent.definitionId })
                    === buildMachineAgentInventoryKey(agent))).map(agent => buildMachineAgentInventoryKey(agent)))));
    const subscribeInventory = React.useCallback((listener: () => void) => {
        if (inventoryKeys.length === 0) return () => {};
        const disposers = inventoryKeys.map(inventoryKey => machineAgentInventoryStore.subscribe(inventoryKey, listener));
        return () => { for (const dispose of disposers) dispose(); };
    }, [inventoryKeys]);
    const installedDefinitions = useActiveGatedExternalStore(
        gate,
        inventoryKeys.length > 0 ? subscribeInventory : NOOP_SUBSCRIBE,
        inventoryKeys.length > 0 ? readInventory : READ_EMPTY_STRING_SET,
    );
    const readAcp = React.useCallback(() => getAcpCatalogSnapshot(scope), [scope]);
    const acp = useActiveGatedExternalStore(
        gate,
        scope !== null ? subscribeAcpCatalogSnapshots : NOOP_SUBSCRIBE,
        scope !== null ? readAcp : READ_NULL_ACP,
    );
    return React.useMemo(() => agentIds.flatMap((agentId): SessionAgentCatalogIdentity[] => {
        const params = {
            enabledAgentIds: [],
            mergedBackendProjectionById: projection.inputs?.mergedBackendProjectionById ?? null,
            mergedProviderProjectionById: projection.inputs?.mergedProviderProjectionById ?? null,
        };
        if (!isBuiltInBackendId(agentId)) {
            return (acp?.data?.definitions ?? []).filter(definition => installedDefinitions.has(buildMachineAgentInventoryKey({
                agentId, definitionId: definition.id,
            }))).map(definition => ({
                entry: { ...resolveConfiguredAcpAgentCatalogProjection(definition, params), agentId },
                current: projection.current,
                markAgentId: null,
            }));
        }
        return [readBuiltInAgentIdentity(agentId, projection)];
        // `key` stands for the ids' contents, so a new array with the same ids keeps the identities.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [projection.inputs?.mergedBackendProjectionById, projection.inputs?.mergedProviderProjectionById, projection.current, key, installedDefinitions, acp?.data, machineKey]);
}

/** Session chrome shares the existing inert catalog summary; reading a mark starts no daemon work. */
export function useSessionAgentCatalogIdentity(input: Readonly<{
    agentId: string;
    machineId: string | null;
    serverId: string | null;
    gate?: ActiveSignal;
}>): SessionAgentCatalogIdentity {
    const agentIds = React.useMemo(() => [input.agentId], [input.agentId]);
    const identities = useAgentCatalogIdentities({
        agentIds,
        machineId: input.machineId,
        serverId: input.serverId,
        gate: input.gate,
    });
    const identity = identities.find(candidate => isBuiltInBackendId(candidate.entry.agentId));
    // Session chrome without a configured target keeps a neutral contribution mark; it never picks an arbitrary instance.
    return React.useMemo(() => identity ?? ({ entry: resolveAgentCatalogProjection(input.agentId, { enabledAgentIds: [] }),
        current: false, markAgentId: null }), [identity, input.agentId]);
}
