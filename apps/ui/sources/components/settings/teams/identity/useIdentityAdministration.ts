import * as React from 'react';
import {
    readServerAccountScopeOwnerLifetime,
    type ServerAccountScope,
    type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import { createScopedSnapshotLoader, type ScopedSnapshotLoadContext } from '@/sync/engine/scope/scopedSnapshotLoader';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { isHomeAdministrationAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { useManagedIdentityObservationTarget } from '@/components/settings/home/identity/useManagedIdentityObservationTarget';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { identityConnectionObservations } from '@/sync/store/home/governance/homeGovernanceSnapshots';

import { createIdentityAdministrationClient, executeIdentityAdministrationRead, type IdentityAdministrationClient, type TeamIdentityActionOutput } from './identityAdministrationClient';
import {
    beginIdentityAdministrationRefresh,
    INITIAL_IDENTITY_ADMINISTRATION_STATE,
    settleIdentityAdministrationRefresh,
    type IdentityAdministrationLoadResult,
    type IdentityAdministrationState,
} from './identityAdministrationState';

export type IdentityAdministrationBinding = Readonly<{
    state: IdentityAdministrationState;
    refresh: () => void;
}>;

function connectionListResult(value: NonNullable<ReturnType<typeof identityConnectionObservations.get>>): IdentityAdministrationLoadResult {
    return {
        ok: true,
        items: value.items,
        eligibleProviders: value.eligibleProviders,
        admissionModeApplicability: value.admissionModeApplicability ?? null,
        memberSignInUrl: value.memberSignInUrl ?? null,
    };
}

function seedConnectionState(value: ReturnType<typeof identityConnectionObservations.get>): IdentityAdministrationState {
    return value === undefined ? INITIAL_IDENTITY_ADMINISTRATION_STATE : beginIdentityAdministrationRefresh(
        settleIdentityAdministrationRefresh(INITIAL_IDENTITY_ADMINISTRATION_STATE, connectionListResult(value)),
    );
}

type LiveIdentityList<State> = Readonly<{
    binding: ServerAccountScopeLifetime | null;
    current: () => boolean;
    get: () => State;
    publish: (state: State) => void;
    client: IdentityAdministrationClient;
    refresh: () => void;
    continue: (read: (signal: AbortSignal) => Promise<void>) => Promise<void>;
}>;

/** One live sequence per exact Team (or Home) and Account for each identity dataset. */
export function createLiveIdentityList<State>(options: Readonly<{
    initial: State;
    seed: (key: string) => State;
    begin: (state: State) => State;
    load: (key: string, teamId: string | null, list: LiveIdentityList<State>, context: ScopedSnapshotLoadContext) => Promise<void>;
}>) {
    type Listener = (value: State) => void;
    type Approval = (registration: ActionApprovalRegistration) => void;
    const active = new Map<string, {
        list: LiveIdentityList<State>;
        listeners: Map<Listener, Approval | undefined>;
        release: () => void;
    }>();

    function observe(
        key: string, scope: ServerAccountScope, teamId: string | null,
        binding: ServerAccountScopeLifetime | null, listener: Listener, approval?: Approval,
    ) {
        let entry = active.get(key);
        if (!entry || entry.list.binding !== binding) {
            entry?.release();
            let state = binding ? options.seed(key) : options.initial;
            const listeners = new Map<Listener, Approval | undefined>();
            const target = { key, serverId: scope.serverId };
            const client = createIdentityAdministrationClient(scope, {
                onApprovalPending: (registration) => {
                    for (const requestApproval of listeners.values()) {
                        if (!requestApproval) continue;
                        requestApproval(registration);
                        break;
                    }
                },
            });
            const current = () => active.get(key)?.list === list && (binding?.isCurrent() ?? true);
            const loader = createScopedSnapshotLoader({
                load: async (_target, context) => {
                    if (!current()) return;
                    list.publish(options.begin(state));
                    await options.load(key, teamId, list, context);
                },
                shouldLoadOnObserve: () => true,
                invalidateServer: () => {},
                invalidateTarget: () => {},
                matchesWake: (event) => {
                    const teamsChanged = event.entityIds?.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1);
                    return teamId === null ? isHomeAdministrationAccountChange(event) || teamsChanged === true
                        : event.entityIds === undefined || teamsChanged === true;
                },
            });
            const list: LiveIdentityList<State> = {
                binding,
                current,
                get: () => state,
                publish: (value) => {
                    if (!current() || state === value) return;
                    state = value;
                    for (const notify of listeners.keys()) notify(value);
                },
                client,
                refresh: () => {
                    if (!current()) return;
                    list.publish(options.begin(state));
                    void loader.refresh(target).catch(() => {});
                },
                continue: (read) => current() ? loader.readContinuation(target, read) : Promise.resolve(),
            };
            entry = { list, listeners, release: loader.observe(target) };
            active.set(key, entry);
        }
        const observed = entry;
        observed.listeners.set(listener, approval);
        listener(observed.list.get());
        return {
            list: observed.list,
            release() {
                observed.listeners.delete(listener);
                if (observed.listeners.size > 0) return;
                if (active.get(key) === observed) active.delete(key);
                observed.release();
            },
        };
    }

    return function useLiveIdentityList(
        scope: ServerAccountScope,
        teamId: string | null,
        enabled: boolean,
        onApprovalPending?: Approval,
    ) {
        const { queryKey, binding, resolving } = useManagedIdentityObservationTarget(scope, teamId, enabled);
        const lifetime = binding && readServerAccountScopeOwnerLifetime(binding);
        const { serverId, accountId } = scope;
        const live = enabled && !resolving ? active.get(queryKey)?.list : undefined;
        const activeList = live?.binding === lifetime ? live : undefined;
        const retained = !activeList && enabled && (lifetime || resolving) ? options.seed : null;
        const seed = React.useMemo(() => retained?.(queryKey) ?? options.initial, [queryKey, retained, lifetime]);
        const [bound, setBound] = React.useState<Readonly<{
            key: string;
            lifetime: ServerAccountScopeLifetime | null;
            value: State;
        }> | null>(null);
        const ref = React.useRef<LiveIdentityList<State> | null>(null);
        const approvalRef = React.useRef(onApprovalPending);
        approvalRef.current = onApprovalPending;
        const canRequestApproval = onApprovalPending !== undefined;
        React.useEffect(() => {
            if (!enabled || resolving) return;
            const { list, release } = observe(queryKey, { serverId, accountId }, teamId, lifetime,
                (value) => setBound({ key: queryKey, lifetime, value }),
                canRequestApproval ? (registration) => approvalRef.current?.(registration) : undefined);
            ref.current = list;
            return () => {
                ref.current = null;
                release();
            };
        }, [accountId, canRequestApproval, enabled, lifetime, queryKey, resolving, serverId, teamId]);
        const state = enabled && !resolving && bound?.key === queryKey && bound.lifetime === lifetime
            ? bound.value : activeList?.get() ?? seed;
        const refresh = React.useCallback(() => ref.current?.refresh(), []);
        return { state, refresh, observation: ref };
    };
}

const useConnections = createLiveIdentityList<IdentityAdministrationState>({
    initial: INITIAL_IDENTITY_ADMINISTRATION_STATE,
    seed: (key) => seedConnectionState(identityConnectionObservations.get(key)),
    begin: (state) => state.kind === 'ready' && state.refreshing ? state : beginIdentityAdministrationRefresh(state),
    load: async (key, teamId, list, { signal, isCurrent }) => {
        const result = await executeIdentityAdministrationRead<TeamIdentityActionOutput<'teams.identity.connections.list'>>(
            (options) => list.client.execute('teams.identity.connections.list', { v: 1, teamId }, options),
            signal,
        );
        if (!isCurrent() || !list.current()) return;
        const withdrawn = !result.ok && result.failure.domainFailure !== undefined
            && isAuthoritativeScopedSnapshotRefusalKind(result.failure.domainFailure.kind);
        if (list.binding && result.ok) identityConnectionObservations.apply(key, list.binding, result.value);
        if (list.binding && withdrawn) identityConnectionObservations.apply(key, list.binding, null);
        list.publish(settleIdentityAdministrationRefresh(
            withdrawn ? INITIAL_IDENTITY_ADMINISTRATION_STATE : list.get(),
            result.ok ? connectionListResult(result.value) : { ok: false, failure: result.failure },
        ));
    },
});

export function useIdentityAdministration(
    scope: ServerAccountScope,
    teamId: string | null,
    onApprovalPending?: (registration: ActionApprovalRegistration) => void,
    requiredConnectionId?: string,
): IdentityAdministrationBinding {
    const { state: projected, refresh } = useConnections(scope, teamId, true, onApprovalPending);
    const state = React.useMemo<IdentityAdministrationState>(() => {
        if (!requiredConnectionId || projected.kind !== 'ready'
            || projected.items.some(connection => connection.id === requiredConnectionId)) return projected;
        if (projected.refreshing) return INITIAL_IDENTITY_ADMINISTRATION_STATE;
        return projected.failure ? { kind: 'unavailable', failure: projected.failure } : projected;
    }, [projected, requiredConnectionId]);
    return React.useMemo(() => ({ state, refresh }), [state, refresh]);
}
