import * as React from 'react';
import { useProviderReadOnOpen } from './useProviderReadOnOpen';
import { createProviderErrorV1, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { DaemonProviderConnectionViewV1 } from '@happier-dev/protocol/rpc';

import {
    providerSettingsMachineRowKey,
    type ProviderSettingsMachineRowV1,
} from '@/providers/hooks/targetMachine';
import { providerErrorFromRpcFailure } from '@/providers/actions/client';
import { useProviderActionClient } from '@/providers/actions/useProviderActionClient';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import {
    beginProviderConnectionCheckRead,
    getProviderConnectionCheckSnapshot,
    getReusableProviderConnectionCheckSnapshot,
    isProviderConnectionCheckReadRequired,
    providerConnectionCheckQueryKey,
    subscribeProviderModelProjectionSnapshot,
} from '@/sync/store/settings/providerCatalogSnapshot';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';

export type ProviderConnectionMachineViewState =
    | Readonly<{ status: 'loading'; connection: DaemonProviderConnectionViewV1 | null }>
    | Readonly<{ status: 'success'; connection: DaemonProviderConnectionViewV1 | null }>
    | Readonly<{ status: 'error'; error: ProviderErrorV1; connection?: DaemonProviderConnectionViewV1 | null }>;

type ProviderConnectionMachineViewsState = Readonly<{
    scopeKey: string | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    byTargetKey: Readonly<Record<string, ProviderConnectionMachineViewState>>;
    accountScopesByTargetKey: Readonly<Record<string, ServerAccountScope>>;
    loading: boolean;
}>;

const sameAccountScope = (left: ServerAccountScope | undefined, right: ServerAccountScope | undefined) => (
    (!left && !right) || areServerAccountScopesEqual(left, right)
);

/**
 * Per-machine daemon facts for one Provider connection. Each row is addressed
 * by its full `{ serverIdentityId, machineId }` tuple and requested through
 * that row's own server profile, so a machine id shared by two profiles can
 * never be read from the wrong daemon.
 */
export function useProviderConnectionMachineViews(input: Readonly<{
    enabled: boolean;
    active?: boolean;
    /** When a retained panel closes, its next logical open reads again. */
    open?: boolean;
    connectionId: string;
    targets: readonly ProviderSettingsMachineRowV1[];
    selectedTarget?: ProviderSettingsMachineRowV1['target'] | null;
    detailTarget?: ProviderSettingsMachineRowV1['target'] | null;
}>) {
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const [state, setState] = React.useState<ProviderConnectionMachineViewsState>({
        scopeKey: null,
        accountLifetime: null,
        byTargetKey: {},
        accountScopesByTargetKey: {},
        loading: false,
    });
    const generation = React.useRef(0);
    const [latestReadByTarget] = React.useState(() => ({ current: new Map<string, AbortController>() }));
    const active = input.active !== false && input.open !== false;
    const activeRef = React.useRef(active);
    activeRef.current = active;
    const detailTargetKey = input.detailTarget ? providerSettingsMachineRowKey(input.detailTarget) : null;
    const selectedTargetKey = input.selectedTarget ? providerSettingsMachineRowKey(input.selectedTarget) : null;
    const demandedTargets = input.selectedTarget === undefined ? input.targets
        : input.targets.filter(row => providerSettingsMachineRowKey(row.target) === selectedTargetKey);
    const targetsRef = React.useRef(demandedTargets);
    targetsRef.current = demandedTargets;
    const targetsKey = JSON.stringify(
        demandedTargets
            .map((row) => [providerSettingsMachineRowKey(row.target), row.serverId] as const)
            .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)),
    );
    const { describeProviderConnections, ready, pendingApproval, scopeStates: credentialStates, scopeKey: actionScopeKey } = useProviderActionClient(demandedTargets.map(row => row.serverId));
    const scopeKey = JSON.stringify([input.enabled, input.connectionId, targetsKey, actionScopeKey]);
    const accountScopesByTargetKey = React.useMemo(() => {
        const scopes: Record<string, ServerAccountScope> = {};
        for (const row of targetsRef.current) {
            const resolution = credentialStates.get(resolveServerProfileScopeIdForIdentifier(row.serverId))?.resolution;
            if (resolution?.kind === 'bound') scopes[providerSettingsMachineRowKey(row.target)] = resolution.scope;
        }
        return scopes;
    }, [credentialStates, targetsKey]);
    const scopeEnabled = input.enabled && demandedTargets.length > 0;
    const stateMatchesScope = state.scopeKey === scopeKey
        && state.accountLifetime === accountLifetime;
    const stateMatchesPeerAccounts = Object.keys(state.byTargetKey).every(key => sameAccountScope(
        state.accountScopesByTargetKey[key], accountScopesByTargetKey[key],
    ));
    const capturedByTargetKey = React.useMemo(() => {
        if (!stateMatchesScope) return {};
        if (stateMatchesPeerAccounts) return state.byTargetKey;
        return Object.fromEntries(Object.entries(state.byTargetKey).map(([key, view]) => [key,
            sameAccountScope(state.accountScopesByTargetKey[key], accountScopesByTargetKey[key])
                ? view
                : { status: 'loading', connection: null } satisfies ProviderConnectionMachineViewState,
        ]));
    }, [accountScopesByTargetKey, state, stateMatchesPeerAccounts, stateMatchesScope]);
    const cachedSnapshots = React.useRef<readonly ReturnType<typeof getProviderConnectionCheckSnapshot>[]>([]);
    const readSnapshots = React.useCallback(() => {
        const next = targetsRef.current.map(row => {
            const binding = credentialStates.get(resolveServerProfileScopeIdForIdentifier(row.serverId))?.binding;
            return scopeEnabled && binding?.credentialKey && binding.isCurrent() && (accountLifetime?.isCurrent() ?? true)
                ? getProviderConnectionCheckSnapshot(binding.scope, binding.credentialKey,
                    providerConnectionCheckQueryKey(row.target.machineId, input.connectionId)) : null;
        });
        if (next.length !== cachedSnapshots.current.length || next.some((value, index) => value !== cachedSnapshots.current[index])) {
            cachedSnapshots.current = next;
        }
        return cachedSnapshots.current;
    }, [accountLifetime, credentialStates, input.connectionId, scopeEnabled, targetsKey]);
    const subscribeSnapshots = React.useCallback((listener: () => void) => {
        if (!active || !scopeEnabled) return () => {};
        const releases = targetsRef.current.flatMap(row => {
            const binding = credentialStates.get(resolveServerProfileScopeIdForIdentifier(row.serverId))?.binding;
            return binding?.credentialKey && binding.isCurrent() ? [subscribeProviderModelProjectionSnapshot(
                binding.scope, binding.credentialKey, providerConnectionCheckQueryKey(row.target.machineId, input.connectionId), listener,
            )] : [];
        });
        return () => { for (const release of releases) release(); };
    }, [credentialStates, active, input.connectionId, scopeEnabled, targetsKey]);
    const snapshots = React.useSyncExternalStore(subscribeSnapshots, readSnapshots, readSnapshots);
    const byTargetKey = React.useMemo(() => {
        let projected: Record<string, ProviderConnectionMachineViewState> | null = null;
        targetsRef.current.forEach((row, index) => {
            const key = providerSettingsMachineRowKey(row.target);
            const captured = capturedByTargetKey[key];
            const cached = snapshots[index];
            // Peer rows have no editor basis: their Machine facts belong to
            // the subscribed check owner, including after this reader answered.
            if (cached) {
                projected ??= { ...capturedByTargetKey };
                projected[key] = captured?.status === 'error' ? { ...captured,
                    connection: cached.connections.find(connection => connection.connectionId === input.connectionId) ?? null }
                    : { status: captured?.status ?? 'loading',
                        connection: cached.connections.find(connection => connection.connectionId === input.connectionId) ?? null };
            }
        });
        return projected ?? capturedByTargetKey;
    }, [capturedByTargetKey, input.connectionId, snapshots, targetsKey]);
    const currentAccountLifetimeRef = React.useRef(accountLifetime);
    currentAccountLifetimeRef.current = accountLifetime;

    React.useEffect(() => {
        const registration = accountLifetime?.onRetire(() => {
            if (currentAccountLifetimeRef.current !== accountLifetime) return;
            generation.current += 1;
            setState((current) => current.accountLifetime === accountLifetime
                ? { scopeKey: null, accountLifetime: null, byTargetKey: {}, accountScopesByTargetKey: {}, loading: false }
                : current);
        });
        return () => registration?.dispose();
    }, [accountLifetime]);

    const read = React.useCallback(async (
        requestedTargetKeys?: ReadonlySet<string>,
        { opening = false, interactive = false }: Readonly<{ opening?: boolean; interactive?: boolean }> = {},
    ) => {
        if (!activeRef.current) return;
        const requestGeneration = generation.current;
        const requestStillCurrent = (): boolean => (
            activeRef.current && generation.current === requestGeneration
            && currentAccountLifetimeRef.current === accountLifetime
            && (accountLifetime?.isCurrent() ?? true)
        );
        if (!requestStillCurrent()) return;
        if (!input.enabled || targetsRef.current.length === 0) {
            setState({ scopeKey, accountLifetime, byTargetKey: {}, accountScopesByTargetKey: {}, loading: false });
            return;
        }
        const targets = requestedTargetKeys ? targetsRef.current.filter(row => requestedTargetKeys.has(providerSettingsMachineRowKey(row.target)))
            : targetsRef.current;
        if (targets.length === 0) return;
        if (!ready) return;
        const requestControllers = new Map<string, AbortController>();
        for (const row of targets) {
            const key = providerSettingsMachineRowKey(row.target);
            latestReadByTarget.current.get(key)?.abort();
            const controller = new AbortController();
            requestControllers.set(key, controller);
            latestReadByTarget.current.set(key, controller);
        }
        setState((current) => {
            const previousByTargetKey = current.scopeKey === scopeKey
                && current.accountLifetime === accountLifetime
                ? current.byTargetKey
                : {};
            return {
                scopeKey,
                accountLifetime,
                accountScopesByTargetKey,
                byTargetKey: { ...previousByTargetKey, ...Object.fromEntries(targets.map((row) => {
                    const key = providerSettingsMachineRowKey(row.target);
                    const previous = sameAccountScope(current.accountScopesByTargetKey[key], accountScopesByTargetKey[key])
                        ? previousByTargetKey[key]
                        : undefined;
                    return [key, {
                        status: 'loading',
                        connection: previous?.status === 'success' || previous?.status === 'loading'
                            ? previous.connection
                            : null,
                    } satisfies ProviderConnectionMachineViewState];
                })) },
                loading: true,
            };
        });
        const settle = (key: string, entry: ProviderConnectionMachineViewState) => {
            if (!requestStillCurrent() || latestReadByTarget.current.get(key) !== requestControllers.get(key)) return;
            latestReadByTarget.current.delete(key);
            setState(current => {
                if (current.scopeKey !== scopeKey || current.accountLifetime !== accountLifetime) return current;
                const byTargetKey = { ...current.byTargetKey, [key]: entry };
                return { ...current, byTargetKey, loading: Object.values(byTargetKey).some(value => value.status === 'loading') };
            });
        };
        await Promise.all(targets.map(async (row) => {
            const key = providerSettingsMachineRowKey(row.target);
            const machineId = row.target.machineId;
            const binding = credentialStates.get(resolveServerProfileScopeIdForIdentifier(row.serverId))?.binding;
            if (!binding || !binding.isCurrent()) {
                return settle(key, { status: 'error', error: createProviderErrorV1('provider_authorization_changed', {
                    connectionId: input.connectionId, machineId,
                }) });
            }
            try {
                const queryKey = providerConnectionCheckQueryKey(machineId, input.connectionId);
                if (opening && key === detailTargetKey && binding.credentialKey) {
                    const current = getReusableProviderConnectionCheckSnapshot(binding.scope, binding.credentialKey, queryKey);
                    if (current) return settle(key, {
                        status: 'success',
                        connection: current.connections.find(connection => connection.connectionId === input.connectionId) ?? null,
                    });
                }
                const publish = binding.credentialKey ? beginProviderConnectionCheckRead(binding.scope, binding.credentialKey, queryKey) : null;
                const result = await describeProviderConnections({
                    machineId, serverId: row.serverId, connectionId: input.connectionId,
                }, {
                    signal: requestControllers.get(key)!.signal,
                    interactivePresentation: interactive ? undefined : 'unavailable',
                });
                if (!binding.isCurrent()) return settle(key, { status: 'error',
                    error: createProviderErrorV1('provider_authorization_changed', { connectionId: input.connectionId, machineId }),
                });
                if (result.status === 'success' && requestStillCurrent() && !requestControllers.get(key)!.signal.aborted) publish?.(result);
                return settle(key, result.status === 'success'
                    ? { status: 'success', connection: result.connections.find(connection => connection.connectionId === input.connectionId) ?? null }
                    : { status: 'error', error: result.error });
            } catch (caught) {
                return settle(key, { status: 'error', error: providerErrorFromRpcFailure(caught, {
                    connectionId: input.connectionId, machineId,
                }) });
            }
        }));
        return requestStillCurrent();
    }, [accountLifetime, accountScopesByTargetKey, credentialStates, describeProviderConnections, detailTargetKey, input.connectionId, input.enabled, ready, scopeKey, targetsKey]);

    React.useEffect(() => {
        if (!active || !scopeEnabled) return;
        const requestedTargetKeys = new Set(targetsRef.current.flatMap(row => {
            const binding = credentialStates.get(resolveServerProfileScopeIdForIdentifier(row.serverId))?.binding;
            return binding?.isCurrent() && binding.credentialKey && isProviderConnectionCheckReadRequired(binding.scope,
                binding.credentialKey, providerConnectionCheckQueryKey(row.target.machineId, input.connectionId))
                ? [providerSettingsMachineRowKey(row.target)] : [];
        }));
        if (requestedTargetKeys.size > 0) void read(requestedTargetKeys);
    }, [credentialStates, active, input.connectionId, read, scopeEnabled, snapshots]);

    const readOnOpen = React.useCallback(async () => (await read(undefined, { opening: true })) === true, [read]);
    const cancelRead = React.useCallback(() => {
        generation.current += 1;
        const interrupted = latestReadByTarget.current.size > 0;
        for (const controller of latestReadByTarget.current.values()) controller.abort();
        latestReadByTarget.current.clear();
        return interrupted;
    }, []);
    useProviderReadOnOpen(scopeEnabled && input.open !== false, active, readOnOpen, cancelRead);

    const refresh = React.useCallback(async (target?: ProviderSettingsMachineRowV1['target']) => {
        await read(target ? new Set([providerSettingsMachineRowKey(target)]) : undefined, { interactive: true });
    }, [read]);

    return {
        byTargetKey,
        loading: active && scopeEnabled && (!stateMatchesScope || !stateMatchesPeerAccounts || state.loading),
        refresh,
        pendingApproval,
    };
}
