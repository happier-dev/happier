import { resolveAgentConnectedAccountPurposeDefaults } from '@happier-dev/protocol/account/settings/connected-services';
import { parseBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isMachineAgentExecutionStateBlockingV1, resolveMachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';

import { findMachineAgentForBackendTargetKey } from '@/agents/machineAgents/machineAgentCatalog';
import { projectMachineAgentForOwnModels } from '@/agents/machineAgents/machineAgentModel';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';

import { resolveBackendTargetKeyV2 } from './backendTargetKeyV2';
import type { ResolvedBackendCatalogEntry } from './getResolvedBackendCatalogEntries';
import { resolvePreferredBackendTarget, type BackendTargetPreferenceInput } from './resolvePreferredBackendTarget';

type PurposeBindings = Parameters<typeof resolveAgentConnectedAccountPurposeDefaults>[0]['purposeBindings'];

/**
 * The Agents this Account has a default account for. That expresses Account intent, so it comes before a remembered
 * Agent; native probes and sibling readiness never take part.
 */
export function readPurposeDefaultTargets(
    entries: ReadonlyArray<ResolvedBackendCatalogEntry>, purposeBindings: PurposeBindings | null | undefined,
): PersistedBackendTargetRefV2[] {
    if (!purposeBindings) return [];
    return entries.filter(({ agentCatalogEntry: agent }) => agent.identity && resolveAgentConnectedAccountPurposeDefaults({
        purposeBindings, consumer: agent.identity, declarations: agent.connectedAccounts,
    }).some(purpose => purpose.target !== null || purpose.teamResource !== null)).map(entry => entry.backendTarget);
}

/** The ambient New Session choice for the current Account and device. */
export function resolveNewSessionDefaultTarget(input: Pick<BackendTargetPreferenceInput,
    'lastUsedAgent' | 'lastUsedBackendTarget' | 'candidateBackendTargets' | 'preferredBuiltInAgentIds'> & Readonly<{
    entries: ReadonlyArray<ResolvedBackendCatalogEntry>;
    purposeTargets: ReadonlyArray<PersistedBackendTargetRefV2>;
    preservedTarget?: PersistedBackendTargetRefV2 | null;
}>) {
    const { entries, purposeTargets, preservedTarget, ...preferences } = input;
    const target = preservedTarget && purposeTargets.length === 0 ? preservedTarget : resolvePreferredBackendTarget({
        ...preferences,
        availableBackendTargets: purposeTargets.length > 0 ? purposeTargets : entries.map(entry => entry.backendTarget),
    });
    const isBuiltInDefault = purposeTargets.length === 0 && !input.lastUsedAgent && !input.lastUsedBackendTarget;
    return { target, isBuiltInDefault };
}

/** The default model is the Agent's own. */
function isBlocked(agent: MachineAgent): boolean {
    return isMachineAgentExecutionStateBlockingV1(resolveMachineAgentExecutionStateV1({ inventoryState: projectMachineAgentForOwnModels(agent).state }));
}

/** Use the existing inventory when it positively rules out an Agent. */
export function isKnownUnavailableDefaultTarget(observedAgents: readonly MachineAgent[], key: string): boolean {
    const agent = findMachineAgentForBackendTargetKey(observedAgents, key);
    return Boolean(agent && !agent.stale && isBlocked(agent));
}

/**
 * Nobody chose the built-in default `target`. When the Machine says it can't run there, a Session starts on one that
 * can: `runnable` is that Agent, or `null` when none is known.
 */
export function resolveRunnableDefaultTarget(input: Readonly<{
    entries: ReadonlyArray<ResolvedBackendCatalogEntry>;
    target: PersistedBackendTargetRefV2;
    /** What is already known of that Machine's Agents; never probed here. */
    observedAgents: readonly MachineAgent[];
}>): Readonly<{ cannotRun: boolean; runnable: PersistedBackendTargetRefV2 | null }> {
    const { entries, observedAgents } = input;
    if (!isKnownUnavailableDefaultTarget(observedAgents, resolveBackendTargetKeyV2(input.target))) {
        return { cannotRun: false, runnable: null };
    }
    const targets = entries.map(entry => parseBackendTargetKeyV2(entry.backendTargetKey));
    // An installed Agent that can't tell whether it is signed in may start, as in the picker; a ready one goes first.
    const installed = targets.filter(target => {
        const candidate = findMachineAgentForBackendTargetKey(observedAgents, resolveBackendTargetKeyV2(target));
        return candidate?.installed && !candidate.stale && !isBlocked(candidate);
    });
    const runnable = resolvePreferredBackendTarget({ machineAgents: observedAgents, lastUsedAgent: null, availableBackendTargets: targets })
        ?? (installed.length > 0 ? resolvePreferredBackendTarget({ lastUsedAgent: null, availableBackendTargets: installed }) : null);
    const key = runnable && resolveBackendTargetKeyV2(runnable);
    return { cannotRun: true, runnable: entries.find(entry => entry.backendTargetKey === key)?.backendTarget ?? null };
}
