import * as React from 'react';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { useObservedMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { useHomeSetupDismissals } from '@/components/hub/layout/useHomeSetupDismissals';
import { readNewSessionDraftProjectionFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { machineCollectionHref } from '@/components/settings/machines/collection/machineCollectionModel';
import type { SetupBlockItem } from '@/components/ui/setupBlocks/SetupBlockGrid';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { subscribeSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachineListForServerSelection, useServerScopedMachine } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import { FirstAgentSetupBlock } from './FirstAgentSetupBlock';
import { MachineAgentMark } from './MachineAgentMark';
import { resolveAgentSetupPhase, shouldOfferFirstAgentSetup } from './machineAgentPresentation';

const LazyAgentSetupForm = retryableLazy(() =>
    import('./AgentSetupForm').then((module) => ({ default: module.AgentSetupForm })),
);

/** Home's composer draft (`HubComposerSection`): the machine it will start on is this block's machine. */
export const HOME_COMPOSER_DRAFT_ID = 'home-composer';
/** Customize → Hidden setup steps id of "Set up your first agent". */
export const FIRST_AGENT_SETUP_STEP_ID = 'setup:first-agent';

/**
 * The machine Home's composer will start on: the one its draft names, else the first online machine of
 * the Home (what the composer falls back to). Null while there is none.
 */
function useHomeComposerMachineId(serverId: string, scope: ServerAccountScope | null) {
    const reachabilityRevision = useMachineReachabilityRevision(scope !== null, scope ?? undefined);
    const subscribe = React.useCallback((listener: () => void) => (
        scope ? subscribeSessionDraft(scope, { kind: 'newSession', draftId: HOME_COMPOSER_DRAFT_ID }, listener) : () => {}
    ), [scope]);
    const read = React.useCallback(() => (
        scope ? readNewSessionDraftProjectionFromRepository({ scope, draftId: HOME_COMPOSER_DRAFT_ID })?.draft.selectedMachineId ?? null : null
    ), [scope]);
    const draftMachineId = React.useSyncExternalStore(subscribe, read, read);
    const select = React.useCallback((machines: readonly Machine[]) => {
        const machine = machines.find((candidate) => candidate.id === draftMachineId)
            ?? machines.find((candidate) => isMachineSelectableForFleet(scope, candidate));
        return machine && isMachineSelectableForFleet(scope, machine) ? machine.id : null;
    }, [draftMachineId, reachabilityRevision, scope]);
    return useMachineListForServerSelection(serverId, select);
}

/**
 * Offer setup on the composer's Machine and retain the opened target through installation and sign-in.
 */
export function useFirstAgentSetupItem(input: Readonly<{ phone: boolean }>): SetupBlockItem | null {
    const router = useRouter();
    const serverId = useActiveServerSnapshot().serverId;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const scope = binding?.isCurrent() ? binding.scope : null;
    const draftMachineId = useHomeComposerMachineId(serverId, scope);
    const [selection, setSelection] = React.useState<Readonly<{ scope: ServerAccountScope; machineId: string; agent: MachineAgent }> | null>(null);
    const selected = selection && areServerAccountScopesEqual(selection.scope, scope) ? selection : null;
    const machineId = selected?.machineId ?? draftMachineId;
    // A hub asks no machine anything (DESIGN.md "Hubs"): cached and last-known facts only; the composer
    // and the machine page own the probes that fill them.
    const inventory = useObservedMachineAgents({ serverId, machineId });
    const { hidden, dismiss } = useHomeSetupDismissals();
    const selectedKey = selected && buildMachineAgentInventoryKey(selected.agent);
    const updatedAgent = selectedKey ? inventory.agents.find(agent => buildMachineAgentInventoryKey(agent) === selectedKey) : undefined;
    const finished = updatedAgent !== undefined && !updatedAgent.stale && resolveAgentSetupPhase(updatedAgent) === 'ready';
    const dismissed = hidden.has(FIRST_AGENT_SETUP_STEP_ID);
    React.useEffect(() => {
        if (selected && (finished || dismissed)) setSelection(current => current === selected ? null : current);
    }, [dismissed, finished, selected]);
    const chosen = finished ? null : selected?.agent ?? null;
    const needed = machineId !== null && !dismissed && (chosen !== null || shouldOfferFirstAgentSetup(inventory));
    const label = useServerScopedMachineLabel(serverId, needed ? machineId : null);
    const machineName = useServerScopedMachine(serverId, needed ? machineId : null,
        machine => getMachineSentenceName(machine, label ?? undefined, []));
    const agents = inventory.agents;
    return React.useMemo((): SetupBlockItem | null => {
        if (!needed || !machineId) return null;
        return {
            id: FIRST_AGENT_SETUP_STEP_ID,
            span: 'row',
            renderTile: () => (
                <FirstAgentSetupBlock
                    testID="hub-setup.firstAgent"
                    machineName={machineName}
                    agents={agents}
                    phone={input.phone}
                    chosen={chosen}
                    onChoose={(agent) => { if (scope) setSelection({ scope, machineId, agent }); }}
                    onBack={() => setSelection(null)}
                    renderMark={(agent) => <MachineAgentMark agentId={agent.agentId} machineId={machineId} serverId={serverId} size={22} />}
                    renderForm={(agent) => (
                        <React.Suspense fallback={null}>
                            <LazyAgentSetupForm
                                testID={`hub-setup.firstAgent.form.${buildMachineAgentInventoryKey(agent)}`}
                                serverId={serverId}
                                machineId={machineId}
                                machineName={machineName}
                                agentId={agent.agentId}
                                definitionId={agent.definitionId}
                                layout="compact"
                            />
                        </React.Suspense>
                    )}
                    onAllAgents={() => router.push(machineCollectionHref({ machineId, serverId }) as never)}
                    onDismiss={() => { setSelection(null); void dismiss(FIRST_AGENT_SETUP_STEP_ID); }}
                />
            ),
        };
    }, [agents, chosen, dismiss, input.phone, machineId, machineName, needed, router, scope, serverId]);
}
