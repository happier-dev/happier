import * as React from 'react';
import { isAccountCurrentnessEntityIdV1 } from '@happier-dev/protocol/changes';
import { HOME_LOGIN_APPROVALS_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountDirectory';

import {
    describeUnansweredApprovalList,
    listHomeDeviceApprovals,
    type HomeDeviceApprovalListItem,
    type HomeDeviceApprovalListResult,
    type HomeDeviceApprovalTarget,
} from '@/auth/approval/homeDeviceApprovalClient';
import { resolveHomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import {
    areServerProfileIdentifiersEquivalent,
    buildHomeConnectionDescriptorForProfile,
    resolveServerProfileScopeId,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { readHomeAccountDepartures, subscribeHomeAccountChange, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { HomeClientCertificateTransportError } from '@/sync/runtime/homeClientCertificates/types';
import { readHostActivelyViewed, useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

export type PendingApproval = Readonly<{
    home: ServerProfile;
    approval: HomeDeviceApprovalListItem;
    accountDepartures: number;
}>;

type ApprovalLoadMode = 'interactive' | 'background';

function approvalSnapshotKey(items: readonly PendingApproval[]): string {
    return items
        .map(({ home, approval }) => `${home.id}:${approval.approvalId}:${approval.expiresAtMs}`)
        .sort()
        .join('|');
}

export async function withHomeApprovalTarget<T>(
    home: ServerProfile,
    unavailable: T,
    operation: (target: HomeDeviceApprovalTarget) => Promise<T>,
    /** The result for a Home this device cannot ask at all (no descriptor, or signed out); defaults to `unavailable`. */
    notSignedIn: T = unavailable,
): Promise<T> {
    const descriptor = buildHomeConnectionDescriptorForProfile(home);
    if (!descriptor) return notSignedIn;
    const credentials = await TokenStorage.getCredentialsForServerUrl(
        descriptor.canonicalServerUrl,
        { serverId: descriptor.homeServerIdentityId },
    ).catch(() => null);
    if (!credentials?.token) return notSignedIn;
    const resolution = await resolveHomeEnrollmentTransport(descriptor, {
        verification: { kind: 'authenticated', token: credentials.token },
    });
    if (!resolution.ok) {
        if (resolution.certificateRepair) throw new HomeClientCertificateTransportError(resolution.certificateRepair.failure.code);
        return unavailable;
    }
    const { transport } = resolution;
    try {
        return await operation({ transport, credentials });
    } finally {
        try {
            await transport.close();
        } catch {
            // The operation result is authoritative; transport teardown is best-effort.
        }
    }
}

export type ApprovalReadFailure = Readonly<{ home: ServerProfile; result: HomeDeviceApprovalListResult }>;
type HomeApprovalObservation = Readonly<{
    home: ServerProfile;
    kind: 'loading' | 'ready' | 'error';
    items: readonly PendingApproval[];
    failure?: ApprovalReadFailure;
    load: () => Promise<void>;
    remove: (approvalId: string) => void;
}>;

type ApprovalDemand = Readonly<{
    active: number;
    observed: ReadonlyMap<string, number>;
}>;

export type ApprovalProjection = Readonly<{
    register: (homes: readonly ServerProfile[]) => () => void;
    observations: ReadonlyMap<string, HomeApprovalObservation>;
}>;

export const ApprovalProjectionContext = React.createContext<ApprovalProjection | null>(null);

/** Share Home observers across the detail pages that consume the same approval projection. */
export function HomeDeviceApprovalProjectionProvider({ homes, children }: Readonly<{
    homes: readonly ServerProfile[];
    children: React.ReactNode;
}>) {
    const [demand, setDemand] = React.useState<ApprovalDemand>(() => ({ active: 0, observed: new Map() }));
    const [observations, setObservations] = React.useState<ReadonlyMap<string, HomeApprovalObservation>>(() => new Map());
    const register = React.useCallback((selected: readonly ServerProfile[]) => {
        if (selected.length === 0) return () => {};
        const ids = new Set(selected.map(resolveServerProfileScopeId));
        const changeDemand = (delta: 1 | -1) => setDemand((previous) => {
            const observed = new Map(previous.observed);
            for (const id of ids) observed.set(id, (observed.get(id) ?? 0) + delta);
            return { active: previous.active + delta, observed };
        });
        changeDemand(1);
        return () => changeDemand(-1);
    }, []);
    React.useEffect(() => {
        if (demand.active > 0) return;
        setDemand((current) => current.active > 0 || current.observed.size === 0
            ? current
            : { active: 0, observed: new Map() });
    }, [demand.active]);
    const publish = React.useCallback((id: string, next: HomeApprovalObservation | null) => {
        setObservations((previous) => {
            if (next ? previous.get(id) === next : !previous.has(id)) return previous;
            const updated = new Map(previous);
            if (next) updated.set(id, next);
            else updated.delete(id);
            return updated;
        });
    }, []);
    const value = React.useMemo(() => ({ register, observations }), [observations, register]);
    return <ApprovalProjectionContext.Provider value={value}>
        {demand.active > 0 ? homes.map((home) => {
            const id = resolveServerProfileScopeId(home);
            const consumers = demand.observed.get(id);
            // Keep the warm projection and its existing carrier during rail navigation.
            return consumers === undefined ? null : <HomeApprovalObserver key={id} home={home} serverId={id}
                demanded={consumers > 0} publish={publish} />;
        }) : null}
        {children}
    </ApprovalProjectionContext.Provider>;
}

function HomeApprovalObserver({ home, serverId, demanded, publish }: Readonly<{
    home: ServerProfile;
    serverId: string;
    demanded: boolean;
    publish: (serverId: string, observation: HomeApprovalObservation | null) => void;
}>) {
    const [state, setState] = React.useState<Pick<HomeApprovalObservation, 'home' | 'kind' | 'items' | 'failure'>>({ home, kind: 'loading', items: [] });
    const live = React.useRef(false);
    const homeRef = React.useRef(home);
    homeRef.current = home;
    const snapshot = React.useRef<string | null>(null);
    const inFlight = React.useRef<Promise<void> | null>(null);
    const queuedMode = React.useRef<ApprovalLoadMode | null>(null);
    const readDemand = React.useRef(demanded);
    React.useLayoutEffect(() => { readDemand.current = demanded; }, [demanded]);

    React.useLayoutEffect(() => {
        live.current = true;
        return () => { live.current = false; publish(serverId, null); };
    }, [publish, serverId]);

    const load = React.useCallback(function request(mode: ApprovalLoadMode = 'interactive', invalidated = false): Promise<void> {
        if (!readDemand.current) {
            if (queuedMode.current !== 'interactive') queuedMode.current = mode;
            return Promise.resolve();
        }
        if (inFlight.current) {
            // An interactive retry or credential change can supersede an in-flight read.
            if (invalidated && queuedMode.current !== 'interactive') queuedMode.current = mode;
            return inFlight.current;
        }
        if (mode === 'interactive') setState((current) => ({ home, kind: 'loading', items: current.home === home ? current.items : [] }));
        const departures = readHomeAccountDepartures(serverId);
        const current = () => live.current && homeRef.current === home && readHomeAccountDepartures(serverId) === departures;
        const operation = (async () => {
            try {
                const result = await withHomeApprovalTarget<HomeDeviceApprovalListResult>(
                    home,
                    { ok: false, reason: 'request_failed', status: 0 },
                    listHomeDeviceApprovals,
                    { ok: false, reason: 'unauthorized', status: 401 },
                ).catch((error: unknown) => {
                    const failure = describeUnansweredApprovalList(error);
                    if (!failure.certificateFailure) throw error;
                    return failure;
                });
                if (!current()) return;
                if (!result.ok && result.reason !== 'unauthorized') {
                    if (mode === 'interactive') {
                        snapshot.current = null;
                        setState({ home, kind: 'error', items: [], failure: { home, result } });
                    }
                    return;
                }
                const items = result.ok ? result.items.map((approval) => ({ home, approval, accountDepartures: departures })) : [];
                const key = approvalSnapshotKey(items);
                if (mode === 'background' && key === snapshot.current) return;
                snapshot.current = key;
                setState({ home, kind: 'ready', items });
            } catch {
                if (current() && mode === 'interactive') {
                    snapshot.current = null;
                    setState((previous) => ({ ...previous, kind: 'error' }));
                }
            }
        })();
        inFlight.current = operation;
        void operation.finally(() => {
            inFlight.current = null;
            const next = queuedMode.current;
            if (next && live.current && readDemand.current && readHostActivelyViewed()) {
                queuedMode.current = null;
                void latestLoad.current(next);
            }
        });
        return operation;
    }, [home, serverId]);
    const latestLoad = React.useRef(load);
    latestLoad.current = load;

    const observedLoad = React.useRef<typeof load | null>(null);
    useHostActivelyViewedEffect((viewed) => {
        if (!viewed) {
            queuedMode.current ??= 'background';
            return;
        }
        if (!demanded) return;
        const mode = observedLoad.current === load && snapshot.current !== null ? queuedMode.current : 'interactive';
        observedLoad.current = load;
        if (mode) {
            queuedMode.current = null;
            void load(mode, true);
        }
    }, [demanded, load]);

    useHostActivelyViewedEffect((viewed) => {
        if (!viewed) return;
        return subscribeHomeAccountChange((event) => {
            if (event.source === 'connected' || event.entityIds === undefined
                || event.entityIds.includes(HOME_LOGIN_APPROVALS_HTTP_PATH_V1) || event.entityIds.some(isAccountCurrentnessEntityIdV1)) {
                void load('background', true);
            }
        }, { serverIds: [serverId], reconnect: { readNotCurrent: () => snapshot.current === null } });
    }, [load, serverId]);

    // Credential retirement also clears rows while this window is backgrounded.
    React.useEffect(() => subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!areServerProfileIdentifiersEquivalent(serverId, event.serverId)) return;
        if (accountLeft) {
            snapshot.current = null;
            setState({ home, kind: 'loading', items: [] });
        }
        if (readHostActivelyViewed()) void load(accountLeft ? 'interactive' : 'background', true);
    }), [home, load, serverId]);

    useHostActivelyViewedEffect((viewed) => {
        if (!demanded || !viewed || state.home !== home || state.items.length === 0) return;
        const expiry = state.items.reduce((earliest, { approval }) => Math.min(earliest, approval.expiresAtMs), Infinity);
        // Expiry has no server mutation to push.
        const timer = setTimeout(() => { void load('background', true); }, Math.max(0, expiry - Date.now()));
        return () => clearTimeout(timer);
    }, [demanded, home, load, state.home, state.items]);

    const remove = React.useCallback((approvalId: string) => {
        setState((current) => {
            const items = current.items.filter(({ approval }) => approval.approvalId !== approvalId);
            return items.length === current.items.length ? current : { ...current, items };
        });
    }, []);
    React.useLayoutEffect(() => {
        publish(serverId, { ...state, load, remove });
    }, [load, publish, remove, serverId, state]);
    return null;
}
