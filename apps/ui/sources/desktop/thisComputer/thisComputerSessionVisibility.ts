import type { LocalDaemonStatusData } from '@/components/settings/machines/localControl/useLocalDaemonControl';
import { isDaemonOnActiveRelay } from '@/sync/domains/server/relayDrift/relayDriftModel';
import { areServerProfileIdentifiersEquivalent, getServerProfilesGeneration } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    readSessionListRowForServerId,
    readSessionListRowsForServerId,
    resolveSessionListHomeKey,
} from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { areSessionMachineTargetInputsEqual } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { storage } from '@/sync/domains/state/storage';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { readDisplayMachineIdForSession } from '@/sync/ops/sessionMachineTarget';
import type { SyncPublic } from '@/sync/sync';
import { isSessionActive } from '@/utils/sessions/sessionUtils';

/**
 * What the app can truthfully say about agent sessions running on this computer — the one owner the
 * quit question (A13-01) and the tray's session counts (A13-07) share.
 *
 * The app sees sessions only for the daemon serving the Home it is on, signed in to its own
 * account, once the session list has loaded. Sessions another Home's service runs are invisible
 * here, so a count is never claimed for them.
 */
export type AppHomeView = Readonly<{
    status: LocalDaemonStatusData | null;
    activeServerId: string;
    sessionListCoverage: ReturnType<SyncPublic['readOrdinarySessionListCoverage']> | undefined;
    appAccountId: string | null;
    activeRelayUrl: string | null | undefined;
    activeLocalRelayUrl: string | null | undefined;
}>;

type SessionMachineCountEntry = Readonly<{
    session: Session;
    serverId: Session['serverId'];
    active: boolean;
    metadata: Session['metadata'];
    ownerMetadataView: Session['ownerMetadataView'];
    metadataLayoutVersion: Session['metadataLayoutVersion'];
    rowMetadata: unknown;
    matched: boolean;
}>;

type SessionListRowsByServerId = ReturnType<typeof storage.getState>['sessionListRowsByServerId'];

let countCache: {
    sessions: Readonly<Record<string, Session>>;
    machineId: string;
    activeServerId: string;
    profilesGeneration: number;
    machines: Readonly<Record<string, Machine>>;
    sessionListRowsByServerId: SessionListRowsByServerId;
    activeHomeRows: ReturnType<typeof readSessionListRowsForServerId>;
    allSessionsOnActiveHome: boolean;
    deltaRevision: number | null;
    entries: Map<string, SessionMachineCountEntry>;
    count: number;
} | null = null;

function isSessionOnActiveHome(session: Session, activeServerId: string): boolean {
    const serverId = typeof session.serverId === 'string' ? session.serverId.trim() : '';
    return !serverId || serverId === activeServerId;
}

function readSessionListRowMetadata(
    sessionListRowsByServerId: SessionListRowsByServerId,
    session: Session,
    activeServerId: string,
): unknown {
    const serverId = (typeof session.serverId === 'string' && session.serverId.trim()) || activeServerId;
    return serverId ? readSessionListRowForServerId(sessionListRowsByServerId, serverId, session.id)?.metadata : undefined;
}

function buildCountEntry(
    session: Session,
    machineId: string,
    rowMetadata: unknown,
    previous: SessionMachineCountEntry | undefined,
): SessionMachineCountEntry {
    const active = isSessionActive(session);
    const matched = (
        previous
        && previous.serverId === session.serverId
        && previous.active === active
        && previous.metadata === session.metadata
        && previous.ownerMetadataView === session.ownerMetadataView
        && previous.metadataLayoutVersion === session.metadataLayoutVersion
        && previous.rowMetadata === rowMetadata
    )
        ? previous.matched
        : active && readDisplayMachineIdForSession({ sessionId: session.id, metadata: session.metadata ?? null }) === machineId;
    return {
        session,
        serverId: session.serverId,
        active,
        metadata: session.metadata,
        ownerMetadataView: session.ownerMetadataView,
        metadataLayoutVersion: session.metadataLayoutVersion,
        rowMetadata,
        matched,
    };
}

/** Agent sessions running on the machine with this id, from the canonical liveness and machine owners. */
export function countActiveSessionsOnMachine(sessions: Readonly<Record<string, Session>> | null, machineId: string | null): number {
    if (!sessions || !machineId) return 0;
    const state = storage.getState();
    const machines = state.machines;
    const sessionListRowsByServerId = state.sessionListRowsByServerId;
    const activeServerId = getActiveServerSnapshot().serverId;
    const profilesGeneration = getServerProfilesGeneration();
    const activeHomeRows = activeServerId
        ? readSessionListRowsForServerId(sessionListRowsByServerId, activeServerId)
        : null;
    const matchesStoreSessions = state.sessions === sessions;
    const delta = matchesStoreSessions ? state.sessionListRenderableDelta : undefined;
    const sameScopeAndMachines = countCache !== null
        && countCache.machineId === machineId
        && countCache.activeServerId === activeServerId
        && countCache.profilesGeneration === profilesGeneration
        && (countCache.machines === machines || areSessionMachineTargetInputsEqual(countCache.machines, machines));
    const rowsUnchanged = sameScopeAndMachines && (
        countCache!.sessionListRowsByServerId === sessionListRowsByServerId
        || (countCache!.allSessionsOnActiveHome && countCache!.activeHomeRows === activeHomeRows)
    );

    // Exact hit (including machine heartbeats and foreign-Home list-row updates that keep attribution equal).
    if (rowsUnchanged && countCache!.sessions === sessions) {
        countCache!.machines = machines;
        countCache!.sessionListRowsByServerId = sessionListRowsByServerId;
        countCache!.activeHomeRows = activeHomeRows;
        if (delta) countCache!.deltaRevision = delta.revision;
        return countCache!.count;
    }

    // Consecutive store delta fast path: reconcile only the sessions touched by this revision in place.
    if (
        sameScopeAndMachines
        && delta
        && countCache!.deltaRevision !== null
        && delta.revision === countCache!.deltaRevision + 1
    ) {
        const entries = countCache!.entries;
        let allSessionsOnActiveHome = countCache!.allSessionsOnActiveHome;
        let count = countCache!.count;
        const reconcileKey = (key: string) => {
            const session = Object.prototype.hasOwnProperty.call(sessions, key) ? sessions[key] : undefined;
            const previous = entries.get(key);
            if (!session) {
                if (previous) {
                    entries.delete(key);
                    if (previous.matched) count -= 1;
                }
                return;
            }
            if (allSessionsOnActiveHome && !isSessionOnActiveHome(session, activeServerId)) {
                allSessionsOnActiveHome = false;
            }
            const rowMetadata = rowsUnchanged
                ? (previous ? previous.rowMetadata : readSessionListRowMetadata(sessionListRowsByServerId, session, activeServerId))
                : readSessionListRowMetadata(sessionListRowsByServerId, session, activeServerId);
            if (previous && previous.session === session && previous.rowMetadata === rowMetadata) {
                return;
            }
            const nextEntry = buildCountEntry(session, machineId, rowMetadata, previous);
            entries.set(key, nextEntry);
            if ((previous?.matched ?? false) !== nextEntry.matched) {
                count += nextEntry.matched ? 1 : -1;
            }
        };
        for (const id of delta.changedSessionIds) reconcileKey(id);
        if (delta.hydratedSessionIds) {
            for (const id of delta.hydratedSessionIds) reconcileKey(id);
        }
        for (const id of delta.removedSessionIds) reconcileKey(id);
        countCache = {
            sessions,
            machineId,
            activeServerId,
            profilesGeneration,
            machines,
            sessionListRowsByServerId,
            activeHomeRows,
            allSessionsOnActiveHome,
            deltaRevision: delta.revision,
            entries,
            count,
        };
        return count;
    }

    // Non-delta in-place reconciliation when active-Home list rows and machine targets are unchanged.
    if (rowsUnchanged) {
        const entries = countCache!.entries;
        let allSessionsOnActiveHome = countCache!.allSessionsOnActiveHome;
        let count = countCache!.count;
        let seen = 0;
        for (const key in sessions) {
            if (!Object.prototype.hasOwnProperty.call(sessions, key)) continue;
            const session = sessions[key];
            if (!session) continue;
            seen += 1;
            const previous = entries.get(key);
            if (previous && previous.session === session) continue;
            if (allSessionsOnActiveHome && !isSessionOnActiveHome(session, activeServerId)) {
                allSessionsOnActiveHome = false;
            }
            const rowMetadata = previous
                ? previous.rowMetadata
                : readSessionListRowMetadata(sessionListRowsByServerId, session, activeServerId);
            const nextEntry = buildCountEntry(session, machineId, rowMetadata, previous);
            entries.set(key, nextEntry);
            if ((previous?.matched ?? false) !== nextEntry.matched) {
                count += nextEntry.matched ? 1 : -1;
            }
        }
        if (entries.size > seen) {
            for (const [key, entry] of entries) {
                if (!Object.prototype.hasOwnProperty.call(sessions, key) || !sessions[key]) {
                    entries.delete(key);
                    if (entry.matched) count -= 1;
                }
            }
        }
        countCache = {
            sessions,
            machineId,
            activeServerId,
            profilesGeneration,
            machines,
            sessionListRowsByServerId,
            activeHomeRows,
            allSessionsOnActiveHome,
            deltaRevision: delta ? delta.revision : null,
            entries,
            count,
        };
        return count;
    }

    // Cold build (Home/machine/profile changed, structural machine target changed, or non-delta active-Home row replacement).
    const nextEntries = new Map<string, SessionMachineCountEntry>();
    let allSessionsOnActiveHome = activeServerId.length > 0;
    let count = 0;
    for (const key in sessions) {
        if (!Object.prototype.hasOwnProperty.call(sessions, key)) continue;
        const session = sessions[key];
        if (!session) continue;
        if (allSessionsOnActiveHome && !isSessionOnActiveHome(session, activeServerId)) {
            allSessionsOnActiveHome = false;
        }
        const rowMetadata = readSessionListRowMetadata(sessionListRowsByServerId, session, activeServerId);
        const entry = buildCountEntry(session, machineId, rowMetadata, undefined);
        nextEntries.set(key, entry);
        if (entry.matched) count += 1;
    }
    countCache = {
        sessions,
        machineId,
        activeServerId,
        profilesGeneration,
        machines,
        sessionListRowsByServerId,
        activeHomeRows,
        allSessionsOnActiveHome,
        deltaRevision: delta ? delta.revision : null,
        entries: nextEntries,
        count,
    };
    return count;
}

export type AppHomeDaemonVisibilityInput = Readonly<Pick<
    AppHomeView,
    'status' | 'appAccountId' | 'activeRelayUrl' | 'activeLocalRelayUrl'
>>;

/** Whether the local daemon status describes the app's active Home and signed-in account. */
export function isAppHomeDaemonVisible(
    view: AppHomeDaemonVisibilityInput,
): view is AppHomeDaemonVisibilityInput & { status: LocalDaemonStatusData & { machineId: string }; appAccountId: string } {
    const status = view.status;
    return view.appAccountId !== null
        && status !== null
        && status.daemonRunning
        && status.machineId !== null
        && status.daemonAccountId === view.appAccountId
        && isDaemonOnActiveRelay({
            activeRelayUrl: view.activeRelayUrl,
            activeLocalRelayUrl: view.activeLocalRelayUrl ?? null,
            daemonRelayUrl: status.daemonServerUrl ?? null,
        }) === true;
}

/** Agent sessions running here for the app's Home; `null` when the app cannot see them. */
export function readAppHomeSessionCount(view: AppHomeView): number | null {
    const coverage = view.sessionListCoverage;
    if (!isAppHomeDaemonVisible(view) || coverage?.coverage !== 'complete' || !coverage.serverId
        || !areServerProfileIdentifiersEquivalent(view.activeServerId, coverage.serverId)) return null;

    const { ordinarySessionListMembershipByServerId, sessionListRowsByServerId } = storage.getState();
    const membershipKey = resolveSessionListHomeKey(ordinarySessionListMembershipByServerId, coverage.serverId);
    const sessionIds = membershipKey ? ordinarySessionListMembershipByServerId[membershipKey] ?? [] : [];
    const rows = readSessionListRowsForServerId(sessionListRowsByServerId, coverage.serverId);
    let count = 0;
    for (const sessionId of sessionIds) {
        const row = rows?.[sessionId];
        if (!row) return null;
        if (!row.active) continue;
        const machineId = readDisplayMachineIdForSession({ serverId: coverage.serverId, sessionId, metadata: row.metadata });
        if (!machineId) return null;
        if (machineId === view.status.machineId) count += 1;
    }
    return count;
}

/**
 * Whether the app's view of sessions covers every running service the app manages (A13-01): the
 * producer's count of running managed services (`runningManagedServiceCount`, from the full
 * inventory) equals the running managed services on the app's own Home, whose sessions the app can
 * see. A default and a pin can share one relay row, and another Home's service is invisible here, so
 * the rows alone never prove it; an unknown count or an incomplete inventory proves nothing.
 */
export function sessionVisibilityCoversManagedServices(view: AppHomeView): boolean {
    const status = view.status;
    const runningManaged = status?.runningManagedServiceCount;
    const rows = status?.serviceRows;
    if (runningManaged == null || !rows || status?.serviceRowsComplete === false) return false;
    const visibleRunningManaged = rows.filter((row) => row.appManaged
        && row.actions.includes('stop')
        && isDaemonOnActiveRelay({
            activeRelayUrl: view.activeRelayUrl,
            activeLocalRelayUrl: view.activeLocalRelayUrl ?? null,
            daemonRelayUrl: row.relayUrl,
        }) === true).length;
    return visibleRunningManaged === runningManaged;
}

/**
 * The agent sessions an aggregate stop of the managed services would end, when the app can know
 * (the quit question): none when the inventory is complete and nothing managed runs (N-15);
 * otherwise the app Home's sessions, but only when they are all the running managed services there
 * are (A13-01). `null` = the app cannot know, so it asks.
 */
export function readManagedServiceQuitImpact(view: AppHomeView): Readonly<{
    noManagedServicesRunning: boolean;
    visibleSessionCount: number | null;
}> {
    const status = view.status;
    if (status?.serviceRows && status.serviceRowsComplete !== false && status.runningManagedServiceCount === 0) {
        return { noManagedServicesRunning: true, visibleSessionCount: 0 };
    }
    const count = readAppHomeSessionCount(view);
    return {
        noManagedServicesRunning: false,
        visibleSessionCount: count !== null && sessionVisibilityCoversManagedServices(view) ? count : null,
    };
}
