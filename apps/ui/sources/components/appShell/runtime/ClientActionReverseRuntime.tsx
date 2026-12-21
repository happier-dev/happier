import * as React from 'react';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { useAccountInventoryDemand } from '@/sync/store/hooks';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { useMachinePresenceMembership } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { createUiClientActionReverseHandler } from '@/sync/ops/actions/clientActionReverseDispatch';
import { BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD, BrowserCaptureTargetRequestV1Schema,
    DESKTOP_UI_ACTION_CLIENT_RPC_METHOD, currentUiContextReadClientRpcMethod, isCurrentUiContextClientRpcMethod,
    sessionUiActionClientRpcMethod, SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD } from '@happier-dev/protocol/actions/clientDispatchV1';
let currentUiContextVoiceToolPortModulePromise: Promise<typeof import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort')> | null = null;
function loadCurrentUiContextVoiceToolPortModule(): Promise<typeof import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort')> {
    return (currentUiContextVoiceToolPortModulePromise ??= import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort').catch((error) => {
        currentUiContextVoiceToolPortModulePromise = null;
        throw error;
    }));
}
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { useAppShellPluginUiDeclarationProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readPluginUiContributionOrigin } from '@/sync/domains/plugins/ui/projectionUnion';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { getDesktopAppWindowMountedSurfaces, subscribeDesktopAppWindowMountedSurfaces } from '@/desktop/window/appWindowSurface';
import { readSessionUiSocketMembership } from '@/sync/domains/session/sessionUiSocketMembership';
import { getRouteAnchorSessionAddress } from '@/sync/domains/session/sessionSurfaceVisibility';
import { desktopHostKind, getDesktopHostWindowLabel } from '@/utils/platform/desktopHost';
import { useMountedClientActionMethods } from './mountedClientActionAddresses';

function useMachineClientActionBindings({
    serverId, generation, accountId, machineIds, methods, readCurrentSessionId,
    readBrowserCaptureSessionId, contributedMachineIds,
}: Readonly<{
    serverId: string | null;
    generation: number;
    accountId: string | null;
    machineIds: readonly string[];
    methods: readonly string[];
    readCurrentSessionId?: () => string | null;
    readBrowserCaptureSessionId: () => string | null;
    contributedMachineIds: ReadonlySet<string>;
}>): void {
    const [bindings] = React.useState(() => ({ current: new Map<string, Map<string, () => void>>() }));
    const sessionReader = React.useRef(readCurrentSessionId);
    React.useLayoutEffect(() => { sessionReader.current = readCurrentSessionId; }, [readCurrentSessionId]);
    React.useEffect(() => {
        const registered = bindings.current;
        return () => {
            for (const machine of registered.values()) {
                for (const dispose of machine.values()) dispose();
            }
            registered.clear();
        };
    }, [serverId, generation, accountId]);
    React.useEffect(() => {
        if (!serverId || !accountId) return;
        const nextMachineIds = new Set(machineIds);
        for (const [machineId, registered] of bindings.current) {
            if (nextMachineIds.has(machineId)) continue;
            for (const dispose of registered.values()) dispose();
            bindings.current.delete(machineId);
        }
        const sessionMethod = methods.includes(RPC_METHODS.UI_ACTION_EXECUTE) ? sessionUiActionClientRpcMethod() : null;
        for (const machineId of machineIds) {
            let registered = bindings.current.get(machineId);
            if (!registered) {
                registered = new Map();
                bindings.current.set(machineId, registered);
            }
            const next = new Set([...methods, ...(sessionMethod ? [sessionMethod] : []),
                ...(contributedMachineIds.has(machineId) ? [RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE] : [])]);
            for (const [method, dispose] of registered) {
                if (!next.has(method)) { dispose(); registered.delete(method); }
            }
            for (const method of next) {
                if (registered.has(method)) continue;
                let mounted = true;
                const sessionScoped = method === sessionMethod;
                const binding = { serverId, accountId, isCurrent: () => {
                    const active = getActiveServerSnapshot();
                    const state = storage.getState();
                    const machine = resolveServerScopedMachine(state, serverId, machineId);
                    return active.serverId === serverId && active.generation === generation
                        && state.profile?.id === accountId && Boolean(machine
                            && isMachineSelectableForFleet({ serverId, accountId }, machine));
                }, canExecute: (requestedSessionId?: string) => mounted
                    && (!sessionScoped || Boolean(requestedSessionId && (sessionReader.current?.() === requestedSessionId
                        || readSessionUiSocketMembership(serverId, accountId).includes(requestedSessionId)))) };
                const handler = method === RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE
                    ? async (params: unknown, context?: Readonly<{ signal: AbortSignal }>) => {
                        const { createCurrentUiContributedActionRpcHandler } = await loadCurrentUiContextVoiceToolPortModule();
                        return await createCurrentUiContributedActionRpcHandler({
                            ...binding, machineId, readProjection: readCurrentAppShellPluginUiProjection,
                            execute: async (...args) => {
                                const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
                                return await createDefaultActionExecutor().execute(...args);
                            },
                        })(params, context);
                    }
                    : method === BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD
                        ? async (params: unknown, context?: Readonly<{ signal: AbortSignal }>) => ({
                            v: 1,
                            sessionId: mounted && binding.isCurrent() && context && !context.signal.aborted
                                && BrowserCaptureTargetRequestV1Schema.safeParse(params).success
                                ? readBrowserCaptureSessionId() : null,
                        })
                        : createUiClientActionReverseHandler({ ...binding, machineId });
                const unregister = apiSocket.registerMachineScopedRpcHandler(machineId, method, handler, { settleInFlight: true });
                registered.set(method, () => { mounted = false; unregister(); });
            }
        }
    }, [serverId, generation, accountId, machineIds, methods, readBrowserCaptureSessionId, contributedMachineIds]);
}

/**
 * Opaque current-context command ids stay local window-selection addresses. On
 * the wire every command travels through the one per-Machine current-context
 * room, so a command set change publishes no Socket registration.
 */
function isSocketRoom(method: string): boolean {
    return method === currentUiContextReadClientRpcMethod() || !isCurrentUiContextClientRpcMethod(method);
}

const CLIENT_ACTION_REVERSE_PROFILE_ID_SCOPE: StorageSubscriptionScope = Object.freeze({
    profile: Object.freeze(['id']),
});
const selectClientActionReverseProfileId = (state: StorageState) => state.profile?.id ?? null;
const EMPTY_MACHINE_IDS: ReadonlySet<string> = new Set();
const EMPTY_WINDOW_SURFACES = Object.freeze([]);
const readNoWindowSurfaces = () => EMPTY_WINDOW_SURFACES;
const subscribeToNoWindowSurfaces = () => () => {};

/** Currently reachable Machines share the existing reconnect-safe reverse-RPC channel. */
export function ClientActionReverseRuntime({ sideChatOnly = false }: Readonly<{ sideChatOnly?: boolean }>): null {
    const { serverId, generation } = useActiveServerSnapshot();
    const accountId = useStorage(selectClientActionReverseProfileId, CLIENT_ACTION_REVERSE_PROFILE_ID_SCOPE);
    useAccountInventoryDemand(['machines'], !sideChatOnly);
    const { selectableMachineIds } = useMachinePresenceMembership(serverId);
    const pluginUiProjection = useAppShellPluginUiDeclarationProjection();
    const actionsById = sideChatOnly ? undefined : pluginUiProjection?.actionsById;
    const contributedMachineIds = React.useMemo(() => {
        if (!actionsById) return EMPTY_MACHINE_IDS;
        const actions = Object.values(actionsById);
        const receivesAccountActions = actions.some(action => {
            const { execution, surfaces } = action;
            if (execution.target === 'account') return execution.invokingUi && execution.agentInvokingUi;
            if (execution.target !== 'client'
                || !surfaces.some(surface => surface === 'agent' || surface === 'mcp' || surface === 'cli')) return false;
            const origin = readPluginUiAccountExecutableOrigin(action);
            return origin !== null && origin.accountId === accountId
                && areServerProfileIdentifiersEquivalent(origin.serverId, serverId);
        });
        return new Set(receivesAccountActions ? selectableMachineIds : actions.flatMap(action => {
            const origin = readPluginUiContributionOrigin(action);
            return action.execution.target === 'client' && origin?.phase === 'current' && origin.interactionEnabled
                && origin.serverId === serverId ? [origin.machineId] : [];
        }));
    }, [accountId, actionsById, selectableMachineIds, serverId]);
    const localMethods = useMountedClientActionMethods(serverId, accountId, sideChatOnly ? 'sideChat' : 'socket');
    const readWindowSurfaces = sideChatOnly ? readNoWindowSurfaces : getDesktopAppWindowMountedSurfaces;
    const windowSurfaces = React.useSyncExternalStore(sideChatOnly ? subscribeToNoWindowSurfaces : subscribeDesktopAppWindowMountedSurfaces,
        readWindowSurfaces, readWindowSurfaces);
    const currentUiReader = useOptionalCurrentUiContextReader();
    // A native capture starts on another browser tab. The App's committed route still owns the draft destination.
    const readBrowserCaptureSessionId = React.useCallback(() => {
        const address = getRouteAnchorSessionAddress();
        if (sideChatOnly || !serverId || !accountId || !address
            || !areServerProfileIdentifiersEquivalent(address.serverId, serverId)) return null;
        // Native exposes current focus, not last focus after Chrome takes it. Do not silently
        // choose this route while another desktop window presents a different Session.
        const windowId = getDesktopHostWindowLabel()?.replace(/^destination_/u, '');
        const anotherSession = getDesktopAppWindowMountedSurfaces().some(surface =>
            surface.windowId !== windowId && surface.homeId === serverId && surface.accountId === accountId
            && surface.sessionId !== null && surface.sessionId !== address.sessionId);
        return anotherSession ? null : address.sessionId;
    }, [sideChatOnly, serverId, accountId]);
    // The authenticated Home responder is already elected by the native window owner.
    const desktopMethod = desktopHostKind() === 'tauri' ? DESKTOP_UI_ACTION_CLIENT_RPC_METHOD : null;
    const methods = React.useMemo(() => {
        const exact = localMethods.includes(currentUiContextReadClientRpcMethod()) ? [SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD] : [];
        if (sideChatOnly) return exact;
        return [...new Set([RPC_METHODS.UI_ACTION_EXECUTE, ...(desktopMethod ? [desktopMethod] : []), ...localMethods,
            ...windowSurfaces.flatMap(surface => surface.homeId === serverId && surface.accountId === accountId
                ? surface.methods ?? [] : []),
        ])].filter(isSocketRoom).concat(exact, [BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD]);
    }, [serverId, accountId, desktopMethod, localMethods, windowSurfaces, sideChatOnly]);
    // Registration belongs to the runtime, without one React mount per Machine or method.
    useMachineClientActionBindings({ serverId, generation, accountId, machineIds: selectableMachineIds, methods,
        readCurrentSessionId: currentUiReader?.readCurrentSessionId,
        readBrowserCaptureSessionId, contributedMachineIds });
    return null;
}
