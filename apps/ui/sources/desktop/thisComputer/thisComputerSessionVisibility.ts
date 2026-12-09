import type { LocalDaemonStatusData } from '@/components/settings/machines/localControl/useLocalDaemonControl';
import { isDaemonOnActiveRelay } from '@/sync/domains/server/relayDrift/relayDriftModel';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readDisplayMachineIdForSession } from '@/sync/ops/sessionMachineTarget';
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
    isDataReady: boolean;
    appAccountId: string | null;
    activeRelayUrl: string | null | undefined;
    activeLocalRelayUrl: string | null | undefined;
    sessions: Readonly<Record<string, Session>> | null;
}>;

type SessionMachineCountEntry = Readonly<{
    session: Session;
    active: boolean;
    metadata: Session['metadata'];
    ownerMetadataView: Session['ownerMetadataView'];
    metadataLayoutVersion: Session['metadataLayoutVersion'];
    matched: boolean;
}>;

let countCache: {
    sessions: Readonly<Record<string, Session>>;
    machineId: string;
    machines: unknown;
    sessionListRowsByServerId: unknown;
    entries: Map<string, SessionMachineCountEntry>;
    count: number;
} | null = null;

/** Agent sessions running on the machine with this id, from the canonical liveness and machine owners. */
export function countActiveSessionsOnMachine(sessions: Readonly<Record<string, Session>> | null, machineId: string | null): number {
    if (!sessions || !machineId) return 0;
    const state = storage.getState();
    const machines = state.machines;
    const sessionListRowsByServerId = state.sessionListRowsByServerId;
    // Sessions change far less often than the store notifies; reuse the count until they or machine attribution inputs do.
    if (
        countCache
        && countCache.sessions === sessions
        && countCache.machineId === machineId
        && countCache.machines === machines
        && countCache.sessionListRowsByServerId === sessionListRowsByServerId
    ) {
        return countCache.count;
    }
    const previousEntries = (
        countCache
        && countCache.machineId === machineId
        && countCache.machines === machines
        && countCache.sessionListRowsByServerId === sessionListRowsByServerId
    ) ? countCache.entries : null;

    const nextEntries = new Map<string, SessionMachineCountEntry>();
    let count = 0;
    for (const key in sessions) {
        if (!Object.prototype.hasOwnProperty.call(sessions, key)) continue;
        const session = sessions[key];
        if (!session) continue;
        const previous = previousEntries?.get(key);
        if (previous && previous.session === session) {
            nextEntries.set(key, previous);
            if (previous.matched) count += 1;
            continue;
        }
        const active = isSessionActive(session);
        if (
            previous
            && previous.active === active
            && previous.metadata === session.metadata
            && previous.ownerMetadataView === session.ownerMetadataView
            && previous.metadataLayoutVersion === session.metadataLayoutVersion
        ) {
            nextEntries.set(key, {
                session,
                active,
                metadata: session.metadata,
                ownerMetadataView: session.ownerMetadataView,
                metadataLayoutVersion: session.metadataLayoutVersion,
                matched: previous.matched,
            });
            if (previous.matched) count += 1;
            continue;
        }
        const matched = active
            && readDisplayMachineIdForSession({ sessionId: session.id, metadata: session.metadata ?? null }) === machineId;
        nextEntries.set(key, {
            session,
            active,
            metadata: session.metadata,
            ownerMetadataView: session.ownerMetadataView,
            metadataLayoutVersion: session.metadataLayoutVersion,
            matched,
        });
        if (matched) count += 1;
    }
    countCache = { sessions, machineId, machines, sessionListRowsByServerId, entries: nextEntries, count };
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

function appHomeDaemonIsVisible(view: AppHomeView): view is AppHomeView & { status: LocalDaemonStatusData & { machineId: string }; appAccountId: string } {
    return view.isDataReady && isAppHomeDaemonVisible(view);
}

/** Agent sessions running here for the app's Home; `null` when the app cannot see them. */
export function readAppHomeSessionCount(view: AppHomeView): number | null {
    return appHomeDaemonIsVisible(view) ? countActiveSessionsOnMachine(view.sessions, view.status.machineId) : null;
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
