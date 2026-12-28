import type { CompactAppDestination, DestinationRef } from '../destinations/compactAppDestinationCatalog';
import { readDestinationInstanceTitle, readDestinationSessionAddress, resolveWorkspaceDestinationInstanceRoute } from '../destinations/compactAppDestinationCatalog';
import { buildServerScopedSessionKey, resolveSessionMruNavigation } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import { getDesktopAppWindowWorkspaceLayouts, getDesktopAppWindows } from '@/desktop/window/appWindowRuntime';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { readSessionMruOrder } from '@/sync/domains/session/navigation/recentSessions';
import { storage } from '@/sync/domains/state/storage';
import type { WorkspaceState } from './workspaceState';
import type { RecentPlace } from './recentPlaces';
import { resolvePaneTabParentDestination } from '../panes/paneTabWindowTransfer';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { resolveDisplayMachineIdForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { listSessionListLookupServerSessions } from '@/sync/domains/session/listing/sessionListLookupState';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';

type PlaceDraft = Omit<RecentPlace, 'subtitle'> & Readonly<{ lead: readonly string[]; home: string | null;
    machine: string | null; trail: readonly string[] }>;

/**
 * Snapshot only on invocation. Existing workspace/window/Session owners retain all visit and lifecycle writes.
 * Rows lead with the mark the palette and sidebar draw (a Session's Agent, a destination's icon), and name a
 * Home or Machine only when the snapshot spans more than one, so the subtitle says what tells places apart.
 */
export function readRecentPlaces(state: WorkspaceState, catalog: readonly CompactAppDestination[], layoutId = 'main'): readonly RecentPlace[] {
    const scope = getActiveServerAccountScope();
    if (!scope) return [];
    const data = storage.getState();
    const visible = readSessionRecordingVisibility();
    const isVisible = (target: DestinationRef) => {
        const address = readDestinationSessionAddress(target);
        return !address || visible({ ...address, serverId: address.serverId ?? scope.serverId });
    };
    const describe = (target: DestinationRef, title: string) => {
        const address = readDestinationSessionAddress(target);
        const serverId = address?.serverId ?? target.params.serverId ?? scope.serverId;
        const home = resolveHomeDisplayLabel(getServerProfileById(serverId), serverId, scope.serverId);
        const machineId = address ? resolveDisplayMachineIdForSessionFromState({ state: data,
            serverId, sessionId: address.sessionId }) : target.params.machineId;
        const machine = machineId ? resolveMachineForActiveServerFromState(data, machineId, { serverId }) : null;
        const context = { home, machine: machine ? getMachineDisplayName(machine) : null };
        if (address) {
            const row = readSessionListRowForServerId(data.sessionListRowsByServerId, serverId, address.sessionId);
            return { ...context, lead: [], mark: { kind: 'agent', agentId: row ? readSessionRowPresentationAgentId(row) : null } as const };
        }
        // A destination's own name leads only when the instance title does not already say it (the phone switcher's rule).
        const { destination, presentation } = resolveWorkspaceDestinationInstanceRoute(catalog, target);
        const kind = destination?.title ?? target.kind;
        return { ...context, lead: kind === title ? [] : [kind], mark: { kind: 'icon', icon: presentation?.icon ?? 'file' } as const };
    };
    const places: PlaceDraft[] = [];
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
            const title = readDestinationInstanceTitle(catalog, tab.target, {
                fallbackTitle: state.fallbackTitlesByTabId[id],
            }) ?? tab.target.kind;
            places.push({ id: `tab:${id}`, title, ...describe(tab.target, title),
                trail: [...(groups.length > 1 ? [group.id] : []), ...(tab.presentation ? [tab.presentation.windowId] : [])],
                request: { actionId: 'workspace.tabs.activate', input: { tabId: id } } });
        }
    }
    const layouts = getDesktopAppWindowWorkspaceLayouts(scope);
    for (const { windowId, layout } of layouts) {
        for (const tab of layout.tabs) {
            if (!tab.address) continue;
            if (tab.address.kind === 'paneTab' && 'kind' in tab && tab.kind === 'paneTab') {
                const parent = resolvePaneTabParentDestination(tab.address);
                if (parent && !isVisible(parent)) continue;
                const context = parent ? describe(parent, tab.title) : null;
                places.push({ id: `window:${windowId}:${tab.id}`, title: tab.title, lead: [],
                    home: context?.home ?? null, machine: context?.machine ?? null, mark: { kind: 'icon', icon: 'file' },
                    trail: [windowId], request: { actionId: 'workspace.tabs.activate', input: { address: tab.address } } });
                continue;
            }
            if (!('target' in tab) || !isVisible(tab.target) || (tab.address.kind === 'workspaceTab' && tab.address.layoutId === layoutId && state.tabs[tab.id])) continue;
            addSession(tab.target);
            const title = readDestinationInstanceTitle(catalog, tab.target) ?? tab.target.kind;
            places.push({ id: `window:${windowId}:${tab.id}`, title, ...describe(tab.target, title),
                trail: [windowId, ...(layout.groups.length > 1 ? [tab.groupId] : [])],
                request: { actionId: 'workspace.tabs.activate', input: { address: tab.address } } });
        }
    }
    for (const window of getDesktopAppWindows(scope)) {
        if (window.layoutId === layoutId || window.focused || layouts.some(layout => layout.windowId === window.windowId && layout.layout.tabs.length)) continue;
        places.push({ id: `window:${window.windowId}`, title: window.windowId, mark: { kind: 'icon', icon: 'browsers' },
            lead: [window.chrome], home: null, machine: null, trail: [],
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
        const title = readDestinationInstanceTitle(catalog, target) ?? entry.sessionId;
        places.push({ id: `session:${entry.sessionKey}`, title, ...describe(target, title), trail: [],
            request: { actionId: 'session.open', input: { sessionId: entry.sessionId, serverId: entry.serverId } } });
    }
    const spans = (pick: (place: PlaceDraft) => string | null) => new Set(places.flatMap(place => pick(place) ?? [])).size > 1;
    const showHome = spans(place => place.home);
    const showMachine = spans(place => place.machine);
    return places.map(({ lead, home, machine, trail, ...place }) => ({ ...place,
        subtitle: [...lead, ...(showHome && home ? [home] : []), ...(showMachine && machine ? [machine] : []), ...trail].join(' · ') }));
}
