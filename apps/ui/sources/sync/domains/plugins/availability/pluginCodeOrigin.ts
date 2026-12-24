import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { readOwnMachines } from '@/sync/store/domains/machines/ownMachines';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';

import type { PluginAccountAvailabilityReader } from './reader';

/** Whose computer a mounted page comes from. The mount stamps it; it never leaves the App, and no page can name it. */
export type PluginSurfacePageOrigin = Readonly<{ kind: 'account' } | {
    kind: 'machine';
    /** Null while no computer is chosen. */
    machineId: string | null;
    /** The computers that declare the same page, while none of them is chosen. */
    supplyMachineIds?: readonly string[] | undefined;
    /** The page runs the version the App or the Account has itself; the computer only supplies what it works on. */
    hasOwnCode?(): boolean;
}>;

/**
 * The one decision whether a page is the person's own. Whoever holds the computer a page comes from
 * decides what it does, so only the person's own page can speak for them, wherever its call then runs.
 * A page that nobody placed counts as somebody else's.
 */
export function isPluginPageFromOwnComputer(origin: PluginSurfacePageOrigin | undefined, scope: ServerAccountScope | undefined): boolean {
    if (origin?.kind === 'account') return true;
    if (!origin || !scope) return false;
    const suppliers = origin.machineId === null ? origin.supplyMachineIds ?? [] : [origin.machineId];
    const own = readOwnMachines(scope);
    return suppliers.length > 0 && suppliers.every(id => own.some(machine => machine.id === id));
}

/** Whether another person's computer wrote what this page does, so that it may use only that computer. */
export function isPluginPageCodeForeign(origin: PluginSurfacePageOrigin | undefined, scope: ServerAccountScope | undefined): boolean {
    return !isPluginPageFromOwnComputer(origin, scope) && !(origin?.kind === 'machine' && origin.hasOwnCode?.());
}

/**
 * Whether native code that a Machine supplies is this Account's own: the Machine is, or one of the
 * Account's Machines has the same bytes installed. Until the Machine list has loaded, an
 * unknown Machine waits for it; afterwards it counts as somebody else's.
 */
export function awaitOwnPluginCode(input: Readonly<{
    pluginId: string;
    artifactDigest: string;
    machineId: string | undefined;
    reader: Pick<PluginAccountAvailabilityReader, 'readMaterializations'>;
    scope: ServerAccountScope;
    /** Ends the wait; the byte request's own signal also ends with its Account. */
    signal?: AbortSignal;
}>): Promise<boolean> {
    const { scope, machineId, signal } = input;
    const isOwn = () => {
        if (machineId !== undefined && isPluginPageFromOwnComputer({ kind: 'machine', machineId }, scope)) return true;
        const installed = input.reader.readMaterializations(input.pluginId);
        return installed.kind === 'available' && installed.materializations.some(row => row.enabled && row.trustState === 'trusted'
            && row.uiArtifacts.some(artifact => artifact.artifactDigest === input.artifactDigest)
            && isPluginPageFromOwnComputer({ kind: 'machine', machineId: row.machineId }, scope));
    };
    const isUndecided = () => {
        const state = storage.getState();
        return state.machineListStatusByServerId[scope.serverId] !== 'idle'
            && !(machineId !== undefined && resolveMachineForActiveServerFromState(state, machineId, scope)?.access);
    };
    if (isOwn()) return Promise.resolve(true);
    if (!isUndecided()) return Promise.resolve(false);
    return new Promise(resolve => {
        let unsubscribe: (() => void) | undefined;
        const observe = () => {
            const own = isOwn();
            if (!own && isUndecided() && !signal?.aborted) return;
            unsubscribe?.();
            signal?.removeEventListener('abort', observe);
            resolve(own);
        };
        unsubscribe = storage.subscribe(observe, { machines: true, machineListStatusByServerId: [scope.serverId] });
        signal?.addEventListener('abort', observe, { once: true });
        observe();
    });
}
