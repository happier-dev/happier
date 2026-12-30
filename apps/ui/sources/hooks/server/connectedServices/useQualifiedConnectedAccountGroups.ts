import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import * as React from 'react';

import { useAuth } from '@/auth/context/AuthContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import { resolveConnectedAccountUiNegotiation } from '@/sync/domains/connectedServices/resolveConnectedAccountUiNegotiation';
import { parseToken } from '@/utils/auth/parseToken';
import { useActiveServerAccountScope, useProfile } from '@/sync/store/hooks';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { upsertProfileConnectedAccountGroup } from '@/sync/domains/profiles/profile';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import {
    readConnectedServiceSettingsErrorCode,
    resolveConnectedServiceSettingsErrorMessage,
} from '@/components/settings/connectedServices/connectedServiceSettingsErrors';
import {
    createQualifiedConnectedAccountGroupsClient,
    fromQualifiedGroup,
    QualifiedConnectedAccountUiSourceError,
    type QualifiedConnectedAccountGroupsClient,
    type QualifiedConnectedAccountUiGroup,
    type QualifiedConnectedAccountUiSource,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountUiSource';
import { sameQualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

export type QualifiedConnectedAccountGroupsStatus =
    | 'idle'
    | 'loading'
    | 'loaded'
    | 'unsupported'
    | 'error';

export type QualifiedConnectedAccountGroupDeleteReceipt = ReturnType<
    (typeof CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1)['connectedServices.pools.delete']['parse']
>;

export type UseQualifiedConnectedAccountGroupsResult = Readonly<{
    status: QualifiedConnectedAccountGroupsStatus;
    source: QualifiedConnectedAccountUiSource | null;
    groups: readonly QualifiedConnectedAccountUiGroup[];
    error: string | null;
    observationError: string | null;
    mutating: boolean;
    execution?: ReturnType<typeof useMountedActionExecution>;
    refresh(): Promise<void>;
    refreshObservedGroup(): Promise<void>;
    create(params: Parameters<QualifiedConnectedAccountGroupsClient['create']>[0]): Promise<QualifiedConnectedAccountUiGroup | null>;
    patch(params: Parameters<QualifiedConnectedAccountGroupsClient['patch']>[0]): Promise<QualifiedConnectedAccountUiGroup | null>;
    delete(group: QualifiedConnectedAccountUiGroup): Promise<QualifiedConnectedAccountGroupDeleteReceipt | false>;
    addMember(params: Parameters<QualifiedConnectedAccountGroupsClient['addMember']>[0]): Promise<QualifiedConnectedAccountUiGroup | null>;
    patchMember(params: Parameters<QualifiedConnectedAccountGroupsClient['patchMember']>[0]): Promise<QualifiedConnectedAccountUiGroup | null>;
    removeMember(params: Parameters<QualifiedConnectedAccountGroupsClient['removeMember']>[0], operation?: UiActionOperation): Promise<QualifiedConnectedAccountUiGroup | null>;
    setActiveAccount(params: Parameters<QualifiedConnectedAccountGroupsClient['setActiveAccount']>[0]): Promise<Awaited<ReturnType<QualifiedConnectedAccountGroupsClient['setActiveAccount']>> | null>;
}>;

type LoadBasis = Readonly<{
    credentials: AuthCredentials;
    serverId: string;
    service: PluginContributionIdentityV1;
    source: QualifiedConnectedAccountUiSource;
}>;

type SelectedGroupObservation = Readonly<{
    ref: QualifiedConnectedAccountUiGroup['ref'];
    refresh(): Promise<void>;
}>;

const EMPTY_GROUPS: readonly QualifiedConnectedAccountUiGroup[] = [];

function isGroupRevisionConflict(error: unknown): boolean {
    const code = readConnectedServiceSettingsErrorCode(error);
    return code === 'connect_group_generation_conflict'
        || code === 'connect_group_incarnation_conflict'
        || code === 'connect_group_runtime_state_revision_conflict'
        || code === 'connect_group_source_revision_conflict';
}

export function useQualifiedConnectedAccountGroups(params: Readonly<{
    serverId: string;
    service: PluginContributionIdentityV1 | null;
    selectedGroupId?: string | null;
}>): UseQualifiedConnectedAccountGroupsResult {
    const credentials = useAuth().credentials;
    const serverFeatures = useServerFeaturesSnapshotForServerId(params.serverId, { enabled: Boolean(credentials) });
    const negotiation = resolveConnectedAccountUiNegotiation(serverFeatures);
    const actionScope = React.useMemo(() => {
        try {
            const accountId = credentials ? parseToken(credentials.token) : null;
            return accountId ? { serverId: params.serverId, accountId } : null;
        } catch { return null; }
    }, [credentials, params.serverId]);
    const execution = useMountedActionExecution(actionScope);
    const profileScope = useActiveServerAccountScope();
    const profileGroups = useProfile(profile => profile.connectedAccountGroupsV4, ['connectedAccountGroupsV4']);
    const [failure, setFailure] = React.useState<Readonly<{ basis: LoadBasis; error: string }> | null>(null);
    const [observationFailure, setObservationFailure] = React.useState<Readonly<{ basis: LoadBasis; groupId: string; error: string }> | null>(null);
    const selectedGroupObservation = React.useRef<SelectedGroupObservation | null>(null);
    const [refreshing, setRefreshing] = React.useState<LoadBasis | null>(null);
    const [mutating, setMutating] = React.useState(false);
    const servicePluginId = params.service?.pluginId ?? '';
    const serviceLocalId = params.service?.localId ?? '';

    const service = React.useMemo<PluginContributionIdentityV1 | null>(
        () => servicePluginId && serviceLocalId
            ? { pluginId: servicePluginId, localId: serviceLocalId }
            : null,
        [serviceLocalId, servicePluginId],
    );
    const source = React.useMemo<QualifiedConnectedAccountUiSource | null>(
        () => negotiation === 'advertised-v4' ? { protocol: 'v4' } : null,
        [negotiation],
    );
    const basis = React.useMemo<LoadBasis | null>(
        () => credentials && params.serverId && service && source
            ? {
                credentials,
                serverId: params.serverId,
                service,
                source,
            }
            : null,
        [credentials, params.serverId, service, source],
    );
    const currentBasisRef = React.useRef(basis);
    currentBasisRef.current = basis;
    const profileCurrent = Boolean(basis && areServerAccountScopesEqual(profileScope, actionScope));
    const groups = React.useMemo(() => profileCurrent && service
        ? (profileGroups ?? []).filter(group => group.ref.service.pluginId === service.pluginId
            && group.ref.service.localId === service.localId).map(group => fromQualifiedGroup(group, service))
        : EMPTY_GROUPS, [profileCurrent, profileGroups, service]);
    const refresh = React.useCallback(async () => {
        if (!basis) return;
        setRefreshing(basis);
        setFailure(null);
        try {
            await sync.refreshProfile();
        } catch (error) {
            if (currentBasisRef.current === basis) {
                setFailure({ basis, error: resolveConnectedServiceSettingsErrorMessage(error) });
            }
        } finally {
            setRefreshing(previous => previous === basis ? null : previous);
        }
    }, [basis]);

    const client = React.useMemo(
        () => basis
            ? createQualifiedConnectedAccountGroupsClient({
                service: basis.service,
                mutation: {
                    execute: async (actionId, input, operation) => {
                        if (currentBasisRef.current !== basis) throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
                        const result = await execution.execute(actionId, input, operation);
                        if (!result.ok) throw createActionExecuteFailureError(result);
                        return result.result;
                    },
                },
            })
            : null,
        [basis, execution.execute],
    );

    React.useEffect(() => {
        const groupId = params.selectedGroupId;
        if (!client || !basis || !actionScope || !profileCurrent || !execution.ready || !groupId) return;
        const ref = { service: basis.service, groupId };
        let latestRead: ReturnType<typeof client.get> | undefined;
        const observation: SelectedGroupObservation = {
            ref,
            async refresh() {
                const readProfileGroup = () => storage.getState().profile.connectedAccountGroupsV4
                    .find(group => sameQualifiedConnectedAccountGroupRef(group.ref, ref));
                const profileGroupAtStart = readProfileGroup();
                const read = client.get(ref);
                latestRead = read;
                const isCurrent = () => selectedGroupObservation.current === observation
                    && latestRead === read && currentBasisRef.current === basis
                    && areServerAccountScopesEqual(storage.getState().profileScope, actionScope);
                try {
                    const group = await read;
                    if (!isCurrent()) return;
                    // A profile push that arrived during the exact read has already updated this projection.
                    if (readProfileGroup() === profileGroupAtStart) {
                        const state = storage.getState();
                        state.applyProfileForScope(actionScope, upsertProfileConnectedAccountGroup(state.profile, group));
                    }
                    setObservationFailure(null);
                } catch (error) {
                    if (isCurrent()) {
                        setObservationFailure({ basis, groupId, error: resolveConnectedServiceSettingsErrorMessage(error) });
                    }
                }
            },
        };
        selectedGroupObservation.current = observation;
        void observation.refresh();
        return () => { selectedGroupObservation.current = null; };
    }, [actionScope, basis, client, execution.ready, params.selectedGroupId, profileCurrent]);

    const refreshObservedGroup = React.useCallback(async () => {
        await selectedGroupObservation.current?.refresh();
    }, []);

    const mutate = React.useCallback(async <Receipt>(
        operation: (
            client: ReturnType<typeof createQualifiedConnectedAccountGroupsClient>,
        ) => Promise<Receipt>,
        throwOnError = false,
    ): Promise<Receipt | null> => {
        if (!client) return null;
        const operationBasis = basis;
        setMutating(true);
        try {
            const receipt = await operation(client);
            if (currentBasisRef.current !== operationBasis) return null;
            // The caller threads this receipt into its next CAS; displayed groups
            // remain owned by the Account profile push, not a second local list.
            setFailure(null);
            return receipt;
        } catch (error) {
            if (currentBasisRef.current !== operationBasis) return null;
            if (isActionApprovalDeclinedErrorCode(readConnectedServiceSettingsErrorCode(error))) return null;
            if (isGroupRevisionConflict(error)) {
                await refresh();
            }
            if (operationBasis) setFailure({ basis: operationBasis, error: resolveConnectedServiceSettingsErrorMessage(error) });
            if (throwOnError) throw error;
            return null;
        } finally {
            setMutating(false);
        }
    }, [basis, client, refresh]);

    const observationError = observationFailure?.basis === basis && observationFailure.groupId === params.selectedGroupId
        ? observationFailure.error : null;
    return {
        status: !basis ? negotiation === 'indeterminate' ? 'loading' : 'unsupported'
            : failure?.basis === basis || observationError ? 'error' : !profileCurrent || refreshing === basis ? 'loading' : 'loaded',
        source: basis?.source ?? null,
        groups,
        error: failure?.basis === basis ? failure.error : null,
        observationError,
        mutating,
        execution,
        refresh,
        refreshObservedGroup,
        create: React.useCallback(
            (input) => mutate((activeClient) => activeClient.create(input)),
            [mutate],
        ),
        patch: React.useCallback(
            (input) => mutate((activeClient) => activeClient.patch(input)),
            [mutate],
        ),
        delete: React.useCallback(async (group) => {
            if (!client || !basis) return false;
            const operationBasis = basis;
            setMutating(true);
            try {
                if (!sameQualifiedConnectedAccountGroupRef(group.ref, {
                    service: operationBasis.service,
                    groupId: group.ref.groupId,
                })) {
                    throw new QualifiedConnectedAccountUiSourceError('qualified_connected_accounts_cross_source_ref');
                }
                if (currentBasisRef.current !== operationBasis) {
                    throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
                }
                const result = await execution.execute('connectedServices.pools.delete', {
                        group: group.ref,
                        expectedIncarnation: group.revision.incarnation,
                        expectedGeneration: group.revision.generation,
                        expectedRuntimeStateRevision: group.revision.runtimeStateRevision,
                    });
                if (!result.ok) throw createActionExecuteFailureError(result);
                const receipt = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.pools.delete'].parse(result.result);
                if (currentBasisRef.current === operationBasis) setFailure(null);
                return receipt;
            } catch (error) {
                if (currentBasisRef.current !== operationBasis) return false;
                if (isActionApprovalDeclinedErrorCode(readConnectedServiceSettingsErrorCode(error))) return false;
                if (isGroupRevisionConflict(error)) {
                    await refresh();
                }
                setFailure({ basis: operationBasis, error: resolveConnectedServiceSettingsErrorMessage(error) });
                return false;
            } finally {
                setMutating(false);
            }
        }, [basis, client, execution.execute, refresh]),
        addMember: React.useCallback(
            (input) => mutate((activeClient) => activeClient.addMember(input)),
            [mutate],
        ),
        patchMember: React.useCallback(
            (input) => mutate((activeClient) => activeClient.patchMember(input)),
            [mutate],
        ),
        removeMember: React.useCallback(
            (input, operation) => mutate((activeClient) => activeClient.removeMember(input, operation)),
            [mutate],
        ),
        setActiveAccount: React.useCallback(
            async input => {
                const observation = selectedGroupObservation.current;
                const receipt = await mutate(activeClient => activeClient.setActiveAccount(input), true);
                if (receipt?.applied && observation && selectedGroupObservation.current === observation
                    && sameQualifiedConnectedAccountGroupRef(observation.ref, input.group.ref)) {
                    void observation.refresh();
                }
                return receipt;
            },
            [mutate],
        ),
    };
}
