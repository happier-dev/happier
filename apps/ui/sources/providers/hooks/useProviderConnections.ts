import * as React from 'react';
import { useProviderReadOnOpen } from './useProviderReadOnOpen';
import type { DaemonProviderConnectionsDescribeResponseV1, DaemonProviderConnectionViewV1 } from '@happier-dev/protocol/rpc';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { describeAccountProviderConnectionsV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';

import { providerErrorFromRpcFailure } from '@/providers/actions/client';
import { useProviderActionClient, type ProviderPendingApproval } from '@/providers/actions/useProviderActionClient';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { PROVIDER_DECLARATION_CONTEXT_SECTIONS, isAccountProviderDeclarationDisabled, readAccountAgentProviderDeclarations, readAccountProviderDeclarations, type ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { useAccountProviderDeclarationContext } from './useAccountProviderDeclarationContext';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { getProviderCatalogSnapshot, type ProviderCatalogSnapshot,
    beginProviderConnectionCheckRead, getProviderConnectionCheckSnapshot, isProviderConnectionCheckReadRequired, providerConnectionCheckQueryKey,
    subscribeProviderModelProjectionSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { refreshProviderCatalog } from '@/sync/engine/settings/providerCatalogEngine';
import { useProviderCatalog } from '@/sync/store/useProviderCatalog';
export type ProviderConnectionRefreshScope = 'account' | 'machine';

type Success = Extract<DaemonProviderConnectionsDescribeResponseV1, { status: 'success' }>;
type ProviderConnectionsState = Readonly<{
    scopeKey: string | null;
    accountScopeKey?: string;
    accountData?: Success | null;
    catalog?: ProviderCatalogSnapshot | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    data: Success | null;
    error: Extract<DaemonProviderConnectionsDescribeResponseV1, { status: 'error' }>['error'] | null;
    machineError?: Extract<DaemonProviderConnectionsDescribeResponseV1, { status: 'error' }>['error'] | null;
    accountAnswered?: boolean;
    loading: boolean;
}>;

export type ProviderConnectionsQuery = Readonly<{
    data: Success | null;
    catalog: ProviderCatalogSnapshot['data'];
    error: ProviderConnectionsState['error'];
    machineError: NonNullable<ProviderConnectionsState['machineError']> | null;
    loading: boolean;
    refresh: (refreshScope?: ProviderConnectionRefreshScope) => Promise<Success | null | undefined>;
    pendingApproval: ProviderPendingApproval | null;
    declarationProjection: PluginProjectionV2 | null;
    declarationContext: ProviderDeclarationContext;
}>;

export function useProviderConnections(input: Readonly<{
    enabled: boolean;
    active?: boolean;
    machineId: string | null;
    serverId: string | null;
    connectionId?: string;
    machineConnectionChecks?: boolean;
}>): ProviderConnectionsQuery {
    // A missing addressed Home must not use the Action client's omitted-target
    // fallback to the active Home. Account reads may omit a Machine, not a Home.
    const { describeProviderConnections, ready, retryReadiness, pendingApproval, accountScope: { resolution, binding } } = useProviderActionClient(input.serverId ?? []);
    const active = input.active ?? true;
    const connectionChecksMachineId = input.machineConnectionChecks === false ? null : input.machineId;
    const declarations = useDaemonMergedProjectionInputs({ machineId: input.machineId, serverId: input.serverId,
        enabled: input.enabled && active && Boolean(input.machineId), sections: PROVIDER_DECLARATION_CONTEXT_SECTIONS });
    const declarationProjection = declarations.phase === 'ready' ? declarations.inputs?.pluginProjectionV2 ?? null : null;
    // These readers present Account configuration; optional Machine declarations
    // augment it without making saved counts or preferences depend on that Machine.
    const declarationContext = useAccountProviderDeclarationContext(
        input.enabled ? binding?.scope ?? null : null, active && input.enabled, declarationProjection,
    );
    const declarationsStatus = !input.machineId || declarations.phase === 'ready' ? 'ready'
        : declarations.phase === 'error' || declarations.phase === 'unsupported' ? 'unavailable' : 'loading';
    const declarationsRef = React.useRef<Readonly<{ context: ProviderDeclarationContext; status: typeof declarationsStatus }>>({ context: declarationContext, status: declarationsStatus });
    declarationsRef.current = { context: declarationContext, status: declarationsStatus };
    const activeRef = React.useRef(active);
    activeRef.current = active;
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const readCatalogAdmission = React.useCallback(() => (
        input.enabled && binding?.isCurrent() && (accountLifetime?.isCurrent() ?? true)
            ? getProviderCatalogSnapshot(binding.scope) : null
    ), [accountLifetime, binding, input.enabled]);
    const catalogAdmission = useProviderCatalog(input.enabled && binding?.isCurrent() && (accountLifetime?.isCurrent() ?? true)
        ? binding.scope : null, { enabled: active && input.enabled });
    const [state, setState] = React.useState<ProviderConnectionsState>({
        scopeKey: null,
        accountLifetime: null,
        data: null,
        error: null,
        loading: false,
    });
    const generation = React.useRef(0);
    const pendingRead = React.useRef<AbortController | null>(null);
    const currentAccountLifetimeRef = React.useRef(accountLifetime);
    currentAccountLifetimeRef.current = accountLifetime;
    const scopeKey = JSON.stringify([
        input.enabled,
        connectionChecksMachineId,
        input.serverId,
        input.connectionId ?? null,
        resolution.kind === 'bound' ? serverAccountScopeKeySuffix(resolution.scope) : null,
    ]);
    const accountScopeKey = JSON.stringify([input.enabled, input.serverId, input.connectionId ?? null,
        resolution.kind === 'bound' ? serverAccountScopeKeySuffix(resolution.scope) : null]);
    const stateMatchesScope = state.scopeKey === scopeKey
        && state.accountLifetime === accountLifetime;
    const machineQueryKey = connectionChecksMachineId
        ? providerConnectionCheckQueryKey(connectionChecksMachineId, input.connectionId) : null;
    const readMachineSnapshot = React.useCallback(() => input.enabled && machineQueryKey && binding?.credentialKey
        && binding.isCurrent() && (accountLifetime?.isCurrent() ?? true)
        ? getProviderConnectionCheckSnapshot(binding.scope, binding.credentialKey, machineQueryKey) : null,
    [accountLifetime, binding, input.enabled, machineQueryKey]);
    const subscribeMachineSnapshot = React.useCallback((listener: () => void) => active && input.enabled
        && machineQueryKey && binding?.credentialKey && binding.isCurrent()
        ? subscribeProviderModelProjectionSnapshot(binding.scope, binding.credentialKey, machineQueryKey, listener) : () => {},
    [active, binding, input.enabled, machineQueryKey]);
    const cachedMachine = React.useSyncExternalStore(subscribeMachineSnapshot, readMachineSnapshot, readMachineSnapshot);
    const scopeEnabled = input.enabled;
    const accountMatchesScope = state.accountScopeKey === accountScopeKey && state.accountLifetime === accountLifetime;
    const answeredCatalog = accountMatchesScope && catalogAdmission?.data
        && sameStrictJsonValue(state.catalog?.cryptoAdmission ?? null, catalogAdmission.cryptoAdmission)
        ? state.catalog?.data ?? null : null;
    const accountTombstones = catalogAdmission?.data?.connectionTombstones;
    const deletedConnectionIds = React.useMemo(() => new Set<string>(accountTombstones?.map(entry => entry.id)), [accountTombstones]);
    // Remote refreshes leave an editor's draft basis alone until its connection is deleted.
    // A local write's ACK revision advances every reader immediately, without a describe.
    const catalog = !catalogAdmission?.data ? null : input.connectionId && answeredCatalog
        && !deletedConnectionIds.has(input.connectionId)
        && state.catalog?.acknowledgedRevision === catalogAdmission.acknowledgedRevision
        ? answeredCatalog : catalogAdmission.data;
    React.useEffect(() => {
        if (!catalogAdmission?.data || catalogAdmission.acknowledgedRevision === undefined) return;
        setState(current => current.accountScopeKey === accountScopeKey && current.accountLifetime === accountLifetime
            && current.catalog?.acknowledgedRevision !== catalogAdmission.acknowledgedRevision
            ? { ...current, catalog: catalogAdmission } : current);
    }, [accountLifetime, accountScopeKey, catalogAdmission]);
    const baseData = React.useMemo(() => catalog ? describeAccountProviderConnectionsV1(
        catalog, readAccountProviderDeclarations(declarationContext), input.connectionId, {
            declarationsStatus,
            ...(input.connectionId ? {
                agents: readAccountAgentProviderDeclarations(declarationContext),
                ...(input.machineId ? { compatibilityMachineId: input.machineId } : {}),
            } : {}),
        },
    ) : null, [catalog, declarationContext, declarationsStatus, input.connectionId, input.machineId]);
    const data = React.useMemo(() => {
        if (!baseData) return baseData;
        const checks = new Map(cachedMachine?.connections.map(row => [row.connectionId, row]));
        const connections = baseData.connections.map(row => {
            const checked = checks.get(row.connectionId);
            checks.delete(row.connectionId);
            if (!checked || isAccountProviderDeclarationDisabled(row.contributionKey, declarationContext)) return row;
            const compatibility = checked.revision === row.revision
                && (checked.compatibility.length > 0 || row.compatibility.length === 0)
                ? checked.compatibility : row.compatibility;
            return checked.revision === row.revision && checked.displayName === row.displayName
                && checked.displayNameMode === row.displayNameMode && compatibility === checked.compatibility ? checked
                : { ...checked, revision: row.revision, displayName: row.displayName, displayNameMode: row.displayNameMode, compatibility };
        });
        // Preserve Machine-only rows whose IDs the Account has not deleted.
        const machineBasis = stateMatchesScope && state.accountAnswered ? state.data : cachedMachine;
        for (const row of machineBasis?.connections ?? []) {
            const checked = checks.get(row.connectionId);
            if (!checked || deletedConnectionIds.has(row.connectionId)
                || isAccountProviderDeclarationDisabled(row.contributionKey, declarationContext)) continue;
            connections.push(row.runtime === checked.runtime && row.probeObservationIdentity === checked.probeObservationIdentity
                ? row : { ...row, runtime: checked.runtime, probeObservationIdentity: checked.probeObservationIdentity });
        }
        const deletedConnection = baseData.deletedConnection
            ?? (connections.length === 0 ? cachedMachine?.deletedConnection ?? null : null);
        const available = cachedMachine?.available.filter(row => !isAccountProviderDeclarationDisabled(row.contributionKey, declarationContext))
            ?? baseData.available;
        return { ...(cachedMachine ?? baseData), connections, available,
            ...(input.connectionId !== undefined ? { deletedConnection } : {}) };
    }, [baseData, cachedMachine, declarationContext, deletedConnectionIds, input.connectionId, state.accountAnswered, state.data, stateMatchesScope]);
    const error = resolution.kind === 'unavailable' ? createProviderErrorV1('provider_authorization_changed')
        : stateMatchesScope ? state.error : null;
    const machineError = stateMatchesScope ? state.machineError ?? null : null;
    // Account rows are already usable while optional Machine facts refresh.
    // Consumers use loading to replace their values, so reserve it for the first answer.
    const loading = data === null && active && scopeEnabled
        && (resolution.kind === 'resolving' || resolution.kind === 'bound')
        && (!ready || !stateMatchesScope || state.loading);

    React.useEffect(() => {
        const registration = accountLifetime?.onRetire(() => {
            if (currentAccountLifetimeRef.current !== accountLifetime) return;
            generation.current += 1;
            setState((current) => current.accountLifetime === accountLifetime
                ? { scopeKey: null, accountLifetime: null, data: null, error: null, loading: false }
                : current);
        });
        return () => registration?.dispose();
    }, [accountLifetime]);

    const read = React.useCallback(async (mode: 'initial' | 'account' | 'machine' = 'initial') => {
        if (!activeRef.current) return null;
        const requestGeneration = ++generation.current;
        const requestStillCurrent = (): boolean => (
            activeRef.current && currentAccountLifetimeRef.current === accountLifetime
            && (accountLifetime?.isCurrent() ?? true)
            && (resolution.kind !== 'bound' || binding?.isCurrent() === true)
        );
        if (!requestStillCurrent()) return null;
        if (!input.enabled) {
            setState({ scopeKey, accountLifetime, data: null, error: null, loading: false });
            return null;
        }
        if (!ready) return null;
        pendingRead.current?.abort();
        const controller = new AbortController();
        pendingRead.current = controller;
        const machineId = connectionChecksMachineId;
        const serverId = input.serverId;
        setState((current) => current.scopeKey === scopeKey
            && current.accountLifetime === accountLifetime
            ? { ...current, loading: true }
            : { scopeKey, accountScopeKey, accountLifetime,
                catalog: current.accountScopeKey === accountScopeKey && current.accountLifetime === accountLifetime ? current.catalog ?? null : null,
                data: current.accountScopeKey === accountScopeKey && current.accountLifetime === accountLifetime ? current.accountData ?? null : null,
                error: null, loading: true });
        let accountData: Success | null = null;
        let catalog: ProviderCatalogSnapshot | null = null;
        try {
            // The shared catalog loader owns Account I/O. Readers only project its admitted facts.
            if (!binding?.isCurrent()) return null;
            const needsAccountRefresh = mode === 'account' || readCatalogAdmission()?.status !== 'ready';
            let earlyObservations: DaemonProviderConnectionViewV1[] | null = null;
            let publishObservation: ((row: DaemonProviderConnectionViewV1) => void) | null = null;
            const options = machineQueryKey && binding.credentialKey && !input.connectionId
                ? {
                    signal: controller.signal,
                    onConnectionObserved(row: DaemonProviderConnectionViewV1) {
                        if (requestGeneration !== generation.current || !requestStillCurrent()) return;
                        if (publishObservation) publishObservation(row);
                        // Cold Machine results wait for the real Account catalog admission.
                        else (earlyObservations ??= []).push(row);
                    },
                }
                : { signal: controller.signal };
            // On cold open, launch the daemon check concurrently with the Account catalog read so
            // first paint pays one network round-trip instead of two sequential hops.
            const earlyMachinePromise = machineId && mode === 'initial' && needsAccountRefresh
                ? describeProviderConnections({ machineId, serverId,
                    ...(input.connectionId ? { connectionId: input.connectionId } : {}),
                }, options)
                : null;
            // Prevent unhandled rejections if the daemon RPC fails before we await it or if the Account read returns early.
            earlyMachinePromise?.catch(() => {});
            if (needsAccountRefresh) {
                await refreshProviderCatalog(binding.scope);
            }
            if (requestGeneration !== generation.current || !requestStillCurrent()) return;
            const admitted = readCatalogAdmission();
            if (!admitted?.data) {
                controller.abort();
                const result = admitted?.catalog;
                const error = createProviderErrorV1('provider_catalog_unavailable', result?.status === 'unavailable' ? {
                    failureCause: { phase: 'providers.connections.describe', errorClass: 'Error',
                        errorCode: result.reason, httpStatus: null },
                } : {});
                setState({ scopeKey, accountScopeKey, accountLifetime, data: null, accountData: null,
                    error, machineError: null, accountAnswered: true, loading: true });
                return null;
            }
            const accountResult = describeAccountProviderConnectionsV1(admitted.data,
                readAccountProviderDeclarations(declarationsRef.current.context), input.connectionId,
                { declarationsStatus: declarationsRef.current.status });
            accountData = accountResult;
            // The rows above come from this same admitted catalog, so it is already the
            // editor basis. Keep it whole: a detail reader describes one connection, and
            // dropping the others would orphan their grants and bindings.
            catalog = admitted;
            setState((current) => {
                const sameTarget = machineId && current.scopeKey === scopeKey
                    && current.accountLifetime === accountLifetime;
                const previousRows = new Map(readMachineSnapshot()?.connections.map(row => [row.connectionId, row]));
                const connections = accountResult.connections.map(row => {
                    const previousRow = previousRows.get(row.connectionId);
                    if (!previousRow || isAccountProviderDeclarationDisabled(row.contributionKey, declarationsRef.current.context)) return row;
                    if (previousRow.displayName === row.displayName && previousRow.displayNameMode === row.displayNameMode
                        && previousRow.revision === row.revision) return previousRow;
                    return { ...previousRow, displayName: row.displayName, displayNameMode: row.displayNameMode, revision: row.revision };
                });
                const machineCollections = sameTarget && current.data ? {
                    discoveryCandidates: current.data.discoveryCandidates,
                    discoveryCandidatesTruncated: current.data.discoveryCandidatesTruncated,
                    localInstallations: current.data.localInstallations,
                    ...(current.data.localInstallationsStatus ? { localInstallationsStatus: current.data.localInstallationsStatus } : {}),
                } : {};
                return { scopeKey, accountScopeKey, accountLifetime, data: { ...accountResult, ...machineCollections, connections }, accountData: accountResult, catalog,
                    error: null, machineError: null, accountAnswered: true, loading: true };
            });
            if (!machineId) return accountData;
            const publishMachine = machineQueryKey && binding?.credentialKey
                ? beginProviderConnectionCheckRead(binding.scope, binding.credentialKey, machineQueryKey) : null;
            if (publishMachine) {
                publishObservation = row => publishMachine.observeConnection(row, accountResult);
                for (const row of earlyObservations ?? []) publishObservation(row);
                earlyObservations = null;
            }
            const result = await (earlyMachinePromise ?? describeProviderConnections({ machineId, serverId,
                ...(input.connectionId ? { connectionId: input.connectionId } : {}),
            }, options));
            if (requestGeneration !== generation.current || !requestStillCurrent()) return;
            if (result.status === 'success') {
                publishMachine?.(result);
                const currentDeclarationContext = declarationsRef.current.context;
                const connections = new Map(result.connections
                    .filter(connection => !isAccountProviderDeclarationDisabled(connection.contributionKey, currentDeclarationContext))
                    .map(connection => [connection.connectionId, connection]));
                for (const connection of accountData.connections) {
                    const machineConnection = connections.get(connection.connectionId);
                    if (!machineConnection || machineConnection.revision !== connection.revision) {
                        connections.set(connection.connectionId, connection);
                    }
                }
                const augmented = { ...result, connections: [...connections.values()],
                    available: result.available.filter(row => !isAccountProviderDeclarationDisabled(row.contributionKey, currentDeclarationContext)),
                };
                setState({ scopeKey, accountScopeKey, accountLifetime, data: augmented, accountData, catalog,
                    error: null, machineError: null, accountAnswered: true, loading: true });
                return augmented;
            } else {
                setState({ scopeKey, accountScopeKey, accountLifetime, data: accountData, accountData, catalog,
                    error: null, machineError: result.error, accountAnswered: true, loading: true });
            }
            return readMachineSnapshot() ?? accountData;
        } catch (caught) {
            if (requestGeneration !== generation.current || !requestStillCurrent()) return;
            const failure = providerErrorFromRpcFailure(caught, {
                    ...(machineId ? { machineId } : {}),
                    ...(input.connectionId ? { connectionId: input.connectionId } : {}),
                });
            setState({ scopeKey, accountScopeKey, accountLifetime, data: accountData, accountData, catalog,
                error: accountData ? null : failure, machineError: accountData ? failure : null, accountAnswered: accountData !== null, loading: true });
            return readMachineSnapshot() ?? accountData;
        } finally {
            if (pendingRead.current === controller) pendingRead.current = null;
            if (requestGeneration === generation.current && requestStillCurrent()) {
                setState((current) => current.scopeKey === scopeKey
                    && current.accountLifetime === accountLifetime
                    ? { ...current, loading: false }
                    : current);
            }
        }
    }, [accountLifetime, binding, resolution.kind, accountScopeKey, connectionChecksMachineId, describeProviderConnections, ready, input.connectionId, input.enabled, input.serverId, machineQueryKey, readCatalogAdmission, readMachineSnapshot, scopeKey]);

    React.useEffect(() => {
        if (active && input.enabled && binding?.isCurrent() && binding.credentialKey && machineQueryKey
            && isProviderConnectionCheckReadRequired(binding.scope, binding.credentialKey, machineQueryKey)) {
            void read('machine');
        }
    }, [active, binding, cachedMachine, input.enabled, machineQueryKey, read]);

    React.useEffect(() => {
        // Visibility pauses demand; it does not change the authority of a
        // retained projection or the metadata an editor draft was built from.
        setState((current) => current.scopeKey === scopeKey && current.accountLifetime === accountLifetime
            ? current
            : { scopeKey, accountScopeKey, accountLifetime,
                catalog: current.accountScopeKey === accountScopeKey && current.accountLifetime === accountLifetime ? current.catalog ?? null : null,
                accountData: current.accountScopeKey === accountScopeKey && current.accountLifetime === accountLifetime ? current.accountData ?? null : null,
                data: current.accountScopeKey === accountScopeKey && current.accountLifetime === accountLifetime ? current.accountData ?? null : null,
                error: null, loading: false });
    }, [accountLifetime, accountScopeKey, scopeKey]);

    const readOnOpen = React.useCallback(async () => (await read()) != null, [read]);
    const cancelRead = React.useCallback(() => {
        generation.current += 1;
        const interrupted = pendingRead.current !== null;
        pendingRead.current?.abort();
        pendingRead.current = null;
        return interrupted;
    }, []);
    useProviderReadOnOpen(scopeEnabled, active, readOnOpen, cancelRead);

    const refresh = React.useCallback(async (refreshScope: ProviderConnectionRefreshScope = 'account') => {
        if (activeRef.current && input.enabled && currentAccountLifetimeRef.current === accountLifetime
            && (accountLifetime?.isCurrent() ?? true)) retryReadiness();
        return await read(refreshScope);
    }, [accountLifetime, input.enabled, read, retryReadiness]);

    return { data, catalog, error, machineError, loading, refresh, pendingApproval, declarationProjection, declarationContext };
}
