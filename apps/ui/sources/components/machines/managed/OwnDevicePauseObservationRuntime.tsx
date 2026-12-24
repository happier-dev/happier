import * as React from 'react';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { rawInventorySelection, useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { isMachineStartedOnlyByOwnDevices } from '@/sync/domains/session/input/pendingActivationWakeDecision';
import { isActionApprovalRequiredForHome } from '@/sync/domains/settings/actionsSettings';
import { getStorage, useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { StorageState } from '@/sync/store/types';
import { isMachineOnline } from '@/utils/sessions/machineUtils';

const INSPECT = 'machines.managed.inspect';
type Execute = (...args: Parameters<FrontDoorActionExecute>) => ReturnType<FrontDoorActionExecute>;
type Paused = Readonly<{ episode: string; homeId: string; managedId: string }>;

const LISTED_HOMES: StorageSubscriptionScope = Object.freeze({ machineListByServerId: true });
const selectListedHomes = (state: StorageState) => JSON.stringify(Object.keys(state.machineListByServerId ?? {}).sort());

/**
 * A one-off computer sleeps when its provider pauses it. It can't say so itself, and its Home can't ask the provider:
 * only a device of its person can. So this device asks once each time such a computer goes quiet, and the provider's
 * answer reaches every app through the Home, as it does after "Check now".
 */
export function OwnDevicePauseObservationRuntime(props: Readonly<{ executeAction?: Execute }>): React.ReactElement {
    const activeServerId = useActiveServerSnapshot().serverId;
    const listed = useStorage(selectListedHomes, LISTED_HOMES);
    const homes = React.useMemo(() => [...new Set([activeServerId, ...JSON.parse(listed) as string[]]
        .map(id => resolveServerProfileScopeIdForIdentifier(id)).filter(Boolean))], [activeServerId, listed]);
    return <>{homes.map(serverId => <HomePauseObservation key={serverId} serverId={serverId} executeAction={props.executeAction} />)}</>;
}

function HomePauseObservation({ serverId, executeAction }: Readonly<{ serverId: string; executeAction?: Execute }>): null {
    const store = getStorage();
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const scope = binding?.isCurrent() ? binding.scope : null;
    const execute = React.useMemo<Execute>(() => executeAction ?? createFrontDoorActionExecute(), [executeAction]);
    const readMachines = React.useCallback(() => {
        const state = store.getState();
        return resolveServerScopedMachines({ serverId, activeServerId: getActiveServerSnapshot().serverId,
            get activeMachines() { return Object.values(state.machines); },
            machineListByServerId: state.machineListByServerId,
            machineListStatusByServerId: state.machineListStatusByServerId,
        }) ?? [];
    }, [serverId, store]);
    const readPaused = React.useCallback(() => JSON.stringify(!scope ? [] : readMachines().flatMap((machine): Paused[] => {
        const target = machine.managedMachineRef;
        return target && !machine.isShared && machine.managedInputRuntime?.nativeReady === true
            && isMachineStartedOnlyByOwnDevices(machine) && isMachineOnline(machine) === false
            ? [{ episode: `${machine.id}:${readMachineActivity(machine).activeAt}`, homeId: target.homeId, managedId: target.managedId }] : [];
    })), [readMachines, scope]);
    const targets = React.useMemo(() => [{ serverId }], [serverId]);
    const paused = useMachinePresenceSnapshot(readMachines, readPaused, targets, undefined, undefined, undefined, rawInventorySelection);
    const asked = React.useRef(new Set<string>());
    React.useEffect(() => {
        if (!scope) return;
        for (const computer of JSON.parse(paused) as Paused[]) {
            const key = `${scope.accountId}:${computer.episode}`;
            if (asked.current.has(key)) continue;
            asked.current.add(key);
            // Best effort: without an answer the computer stays "Offline", with "Check now" on its page.
            void askProvider(scope, computer, execute).catch(() => {});
        }
    }, [execute, paused, scope]);
    return null;
}

async function askProvider(scope: ServerAccountScope, { homeId, managedId }: Paused, execute: Execute): Promise<void> {
    // Nobody pressed anything, so a person who wants to be asked before this Action isn't shown a question.
    if (await isActionApprovalRequiredForHome(INSPECT, { surface: 'ui', authority: 'present_user' }, scope.serverId)) return;
    const result = await execute(INSPECT, { homeId, managedId }, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId });
    if (classifyHomeActionOutcome(result).kind === 'completed') publishHomeAccountChange(scope.serverId, [managedId]);
}
