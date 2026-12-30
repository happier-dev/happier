import * as React from 'react';
import { useMachineAdministrationSelectedTarget, useMachineAdministrationTargetSelection, type MachineAdministrationTargetSelectionV1 } from '@/sync/domains/machines/administration/useTargetSelection';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useDestinationGlobalParamsSelector, useDestinationParamsSelector } from '@/components/appShell/workspace/DestinationInstanceHost';
import { readStoreBrowserProfileRoute, readStoreMachineRoute } from './pluginsSurfaceRoutes';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachineAdministrationTargetPreferenceFromDevice } from '@/sync/domains/state/machineAdministrationUiState';
import { isOwnMachine } from '@/sync/store/domains/machines/ownMachines';
import { useAccountSettingsScope, useServerScopedMachine } from '@/sync/store/hooks';

const selectMachineParam = (params: Readonly<Record<string, unknown>>) => params.machine;
const selectBrowserProfileParam = (params: Readonly<Record<string, unknown>>) => readStoreBrowserProfileRoute(params);
/** Embedded Store surfaces carry the same Machine scope as a Machine-qualified Store route. */
export const StoreMachineScopeContext = React.createContext<ReturnType<typeof readStoreMachineRoute> | undefined>(undefined);
const StoreSelectedMachineScopeContext = React.createContext<ReturnType<typeof readStoreMachineRoute> | undefined>(undefined);
export const StoreMachineSelectionContext = React.createContext<Readonly<{
    selection: MachineAdministrationTargetSelectionV1;
    pickerOpen: boolean;
    setPickerOpen: (open: boolean) => void;
}> | null>(null);

/** One Store selection uses the existing Plugins choice, including its sole-online-Machine initialization. */
export function StoreMachineSelectionProvider(props: Readonly<{ presented: boolean; accountScope: ServerAccountScope | null; children: React.ReactNode }>) {
    const explicit = useStoreMachineScope(false);
    const initialTarget = React.useMemo(() => explicit ? { serverIdentityId: explicit.serverId, machineId: explicit.machineId } : undefined,
        [explicit?.serverId, explicit?.machineId]);
    const selection = useMachineAdministrationTargetSelection(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins, {
        enabled: props.presented && props.accountScope !== null,
        ...(props.accountScope ? { accountScope: props.accountScope } : {}),
        ...(initialTarget ? { initialTarget } : {}),
    });
    const target = selection.selectedTarget ?? (selection.state.kind === 'online' ? selection.state.target : null);
    const scope = React.useMemo(() => target ? { serverId: target.serverIdentityId, machineId: target.machineId } : null,
        [target?.serverIdentityId, target?.machineId]);
    const [pickerOpen, setPickerOpen] = React.useState(false);
    const value = React.useMemo(() => ({ selection, pickerOpen, setPickerOpen }), [selection, pickerOpen]);
    // Registry readers consume only identity changes, rather than the picker's inventory and disclosure state.
    return React.createElement(StoreSelectedMachineScopeContext.Provider, { value: scope },
        React.createElement(StoreMachineSelectionContext.Provider, { value }, props.children));
}

/** Store routes and embedded installs override the existing Plugins Machine choice; admission stays with Actions. */
export function useStoreMachineScope(includeSelected = true) {
    const routeMachine = useDestinationParamsSelector(selectMachineParam);
    return useStoreMachineBinding(routeMachine, includeSelected).machine;
}

function useStoreMachineBinding(routeMachine: unknown, includeSelected: boolean) {
    const inherited = React.useContext(StoreMachineScopeContext);
    const storeSelected = React.useContext(StoreSelectedMachineScopeContext);
    const routed = React.useMemo(() => readStoreMachineRoute({ machine: routeMachine }), [routeMachine]);
    const selected = useMachineAdministrationSelectedTarget(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins);
    const chosen = React.useMemo(() => selected ? { serverId: selected.serverIdentityId, machineId: selected.machineId } : null,
        [selected?.serverIdentityId, selected?.machineId]);
    const named = inherited === undefined ? routed : inherited;
    const machine = inherited !== undefined ? inherited
        : includeSelected && storeSelected !== undefined ? storeSelected
        : routed ?? (includeSelected ? chosen : null);
    return { machine, named };
}

/**
 * The Store's Machine when the person holds it or chose it: a route, an embedded page or the picker. Reads, links and
 * install forms carry this one. Somebody else's Machine that the selection settled on by itself stays in
 * `useStoreMachineScope`, where it only labels the page.
 */
export function useStoreChosenMachine(includeSelected = true) {
    const routeMachine = useDestinationParamsSelector(selectMachineParam);
    return useStoreChosenMachineForRoute(routeMachine, includeSelected);
}

/** The Store's navigation column belongs to the shell and follows its focused destination. */
export function useStoreColumnChosenMachine() {
    const routeMachine = useDestinationGlobalParamsSelector(selectMachineParam);
    return useStoreChosenMachineForRoute(routeMachine, true);
}

function useStoreChosenMachineForRoute(routeMachine: unknown, includeSelected: boolean) {
    const { machine, named } = useStoreMachineBinding(routeMachine, includeSelected);
    const picked = useMachineAdministrationTargetPreferenceFromDevice(useAccountSettingsScope(), MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins);
    const account = useServerCredentialAccountScopeBinding(machine?.serverId).binding?.scope;
    const own = useServerScopedMachine(machine?.serverId, machine?.machineId,
        row => row !== null && account !== undefined && isOwnMachine(account, row));
    const chosen = named?.serverId === machine?.serverId && named?.machineId === machine?.machineId
        || picked?.serverIdentityId === machine?.serverId && picked?.machineId === machine?.machineId;
    return own || chosen ? machine : null;
}

/** Carry the Store's existing subject scope; the Action owner decides execution placement. */
export function useStoreActionTarget(installMachineId?: string | null, includeSelected = false,
    scope?: ServerAccountScope): ActionExecutorContext['externalActionTarget'] {
    const machine = useStoreChosenMachine(includeSelected);
    const candidateAccount = useServerCredentialAccountScopeBinding(scope && !installMachineId ? machine?.serverId : null);
    // An embedded author can belong to another Account than the surrounding Store's Machine choice.
    const ambient = scope === undefined || candidateAccount.binding && areServerAccountScopesEqual(scope, candidateAccount.binding.scope)
        ? machine?.machineId : undefined;
    const machineId = installMachineId ?? ambient;
    return React.useMemo(() => machineId ? { kind: 'machine', machineId } : undefined, [machineId]);
}

/** The browser profile a profile's Extensions section opened the Store for: the install form's seed, never authority. */
export function useStoreBrowserProfileScope(): string | null {
    return useDestinationParamsSelector(selectBrowserProfileParam);
}
