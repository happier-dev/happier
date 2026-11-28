import type { CompactAppDestination, DestinationRef } from '../destinations/compactAppDestinationCatalog';
import { readDestinationInstanceTitle, readDestinationSessionAddress } from '../destinations/compactAppDestinationCatalog';
import { buildServerScopedSessionKey, resolveSessionMruNavigation } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { getDesktopAppWindowWorkspaceLayouts, getDesktopAppWindows } from '@/desktop/window/appWindowRuntime';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { readSessionMruOrder } from '@/sync/domains/session/navigation/recentSessions';
import { storage } from '@/sync/domains/state/storage';
import type { WorkspaceState } from './workspaceState';
import type { RecentPlace } from './recentPlaces';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { resolveDisplayMachineIdForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { listSessionListLookupServerSessions } from '@/sync/domains/session/listing/sessionListLookupState';
import { t } from '@/text';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';

/** Snapshot only on invocation. Existing workspace/window/Session owners retain all visit and lifecycle writes. */
export function readRecentPlaces(state: WorkspaceState, catalog: readonly CompactAppDestination[], layoutId = 'main'): readonly RecentPlace[] {
    const scope = getActiveServerAccountScope();
    if (!scope) return [];
    const data = storage.getState();
    const visible = readSessionRecordingVisibility();
    const isVisible = (target: DestinationRef) => {
        const address = readDestinationSessionAddress(target);
        return !address || visible({ ...address, serverId: address.serverId ?? scope.serverId });
    };
    const kindTitle = (target: DestinationRef) => target.kind === 'session' ? t('settings.session')
        : catalog.find(destination => destination.id === target.kind)?.title ?? target.kind;
    const context = (target: DestinationRef) => {
        const address = readDestinationSessionAddress(target);
        const serverId = address?.serverId ?? target.params.serverId ?? scope.serverId;
        const home = resolveHomeDisplayLabel(getServerProfileById(serverId), serverId, scope.serverId);
        const machineId = address ? resolveDisplayMachineIdForSessionFromState({ state: data,
            serverId, sessionId: address.sessionId }) : target.params.machineId;
        const machine = machineId ? resolveMachineForActiveServerFromState(data, machineId, { serverId }) : null;
        return [home, ...(machine ? [getMachineDisplayName(machine)] : [])];
    };
    const places: RecentPlace[] = [];
    const sessions = new Set<string>();
    const addSession = (target: DestinationRef) => {
        const address = readDestinationSessionAddress(target);
        if (address) sessions.add(buildServerScopedSessionKey(address.sessionId, address.serverId ?? scope.serverId));
    };
    const groups = Object.values(state.groups);
    const focused = state.groups[state.focusedGroupId];
    for (const group of [focused, ...groups.filter(group => group !== focused)]) {
        for (const id of [...new Set([...group.mru, ...group.tabIds])]) {
            const tab = state.tabs[id];
            if (!tab || !isVisible(tab.target)) continue;
            addSession(tab.target);
            places.push({ id: `tab:${id}`, title: readDestinationInstanceTitle(catalog, tab.target, {
                fallbackTitle: state.fallbackTitlesByTabId[id],
            }) ?? tab.target.kind,
            subtitle: [kindTitle(tab.target), ...context(tab.target), ...(groups.length > 1 ? [group.id] : []),
                ...(tab.presentation ? [tab.presentation.windowId] : [])].join(' · '),
            request: { actionId: 'workspace.tabs.activate', input: { tabId: id } } });
        }
    }
    const layouts = getDesktopAppWindowWorkspaceLayouts(scope);
    for (const { windowId, layout } of layouts) {
        for (const tab of layout.tabs) {
            if (!('target' in tab) || !tab.address || !isVisible(tab.target) || (tab.address.kind === 'workspaceTab' && tab.address.layoutId === layoutId && state.tabs[tab.id])) continue;
            addSession(tab.target);
            places.push({ id: `window:${windowId}:${tab.id}`, title: readDestinationInstanceTitle(catalog, tab.target) ?? tab.target.kind,
                subtitle: [kindTitle(tab.target), ...context(tab.target), windowId, ...(layout.groups.length > 1 ? [tab.groupId] : [])].join(' · '),
                request: { actionId: 'workspace.tabs.activate', input: { address: tab.address } } });
        }
    }
    for (const window of getDesktopAppWindows(scope)) {
        if (window.layoutId === layoutId || window.focused || layouts.some(layout => layout.windowId === window.windowId && layout.layout.tabs.length)) continue;
        places.push({ id: `window:${window.windowId}`, title: window.windowId, subtitle: window.chrome,
            request: { actionId: 'workspace.tabs.activate', input: { windowId: window.windowId } } });
    }
    // Resolve the legacy device MRU spelling through the existing navigation owner.
    const entries = listSessionListLookupServerSessions(data).map(({ session, serverId }, index) => ({
        sessionId: session.id, serverId, sessionKey: buildServerScopedSessionKey(session.id, serverId), index }));
    const order = readSessionMruOrder();
    const recent = order.flatMap(key => {
        const entry = resolveSessionMruNavigation({ order: [key], knownSessionEntries: entries,
            activeSessionKey: null, cursorSessionKey: null, direction: 'previous' });
        return entry && !sessions.has(entry.sessionKey) ? [entry] : [];
    });
    for (const entry of recent) {
        const target: DestinationRef = { kind: 'session', params: { id: entry.sessionId, serverId: entry.serverId! } };
        if (!isVisible(target)) continue;
        places.push({ id: `session:${entry.sessionKey}`, title: readDestinationInstanceTitle(catalog, target) ?? entry.sessionId,
            subtitle: [kindTitle(target), ...context(target)].join(' · '),
            request: { actionId: 'session.open', input: { sessionId: entry.sessionId, serverId: entry.serverId } } });
    }
    return places;
}
