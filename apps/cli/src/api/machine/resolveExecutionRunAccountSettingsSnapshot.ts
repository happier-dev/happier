import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { describeWorkflowStepProviderRefusalV1, selectWorkflowStepProviderV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { listSelectedProviderSessionGrantsV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { resolveAccountSettingsScopeKeyForAccount } from '@/settings/accountSettings/accountSettingsScopeKey';
import { projectSelectedProviderSnapshot } from '@/providers/settings/read';
import { createExecutionRunCodedError } from '@/agent/runtime/bridges/executionRun/errors';
import { isScopedDetachedRunAuthorization } from '@/agent/runtime/bridges/executionRun/requesterScope';
import { isAxiosError } from 'axios';
import { isKeptRunContinuationActionIdV1, REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { sameStartedSignIn, sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { UNREAD_ACCOUNT_SETTINGS_FAILURE } from '@/settings/accountSettings/unreadAccountSettings';
import { AccountSettingsV2RequestError, bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createInvocationSavedSecretOperationContextV1, createRequesterSettingsUnavailableError, type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { refreshSavedSecretCatalogForOperation } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { createCliMcpServerStoreForOperation } from '@/settings/mcp/mcpServerStore';
import { projectMcpServerCatalogRefreshFailure } from '@/settings/mcp/hydrateMcpServerCatalog';
import { refreshActiveProviderConnectionsCatalog } from '@/providers/settings/hydrate';
import type { AccountSettingsSnapshotResolver, ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readClaimedWorkflowBootstrap } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readRequesterAccountActionContext, readRunRequesterAuthorization, readScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { bindDetachedMcpRequestAuth } from '@/daemon/connectedServices/requestAuth/bindDetachedMcpRequestAuth';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';

/** No answer, or a server that can't answer now; a refusal of the sign-in is something else. */
function isHomeUnanswered(error: unknown): boolean {
    return error instanceof AccountSettingsV2RequestError ? error.status >= 500 || error.status === 429
        : isAxiosError(error) && !error.response;
}

type AccountSnapshotRefusalPhase =
    | 'machine_credentials_unavailable'
    | 'machine_resolver_disposed'
    | 'machine_not_current_after_settings'
    | 'machine_operation_rejected_settings'
    | 'machine_operation_not_current'
    | 'machine_operation_retired_during_refresh'
    | 'machine_snapshot_unavailable'
    | 'requester_not_current'
    | 'requester_settings_refresh_rejected'
    | 'requester_operation_not_current'
    | 'requester_not_current_after_catalogs'
    | 'requester_operation_not_current_after_catalogs'
    | 'requester_snapshot_unavailable';

export function createExecutionRunAccountSettingsSnapshotResolver(input: Readonly<{
    machineId: string;
    serverHttpBaseUrl: string;
    readCredentials: () => Promise<StoredCredentials | null>;
    isOwnerCurrent: () => boolean;
    /** Physical host custody only; a Run must still bind its own admitted Account. */
    readHostAgentExecutionContext?: NonNullable<AccountSettingsSnapshotResolver['readAgentExecutionContext']>;
    installedMcpRequester?: Readonly<{ accountId: string; homeServerIdentityId: Promise<string | null> }>;
    bindMcpRequestAuth?: (requester: Parameters<typeof bindDetachedMcpRequestAuth>[1]) => ReturnType<typeof bindDetachedMcpRequestAuth>;
    onSettings?: (settings: Awaited<ReturnType<typeof bootstrapAccountSettingsContext>>['settings'] | null) => void;
}>) {
    const machineId = input.machineId.trim();
    const authorizationChanged = (phase: AccountSnapshotRefusalPhase) => createProviderErrorV1('provider_authorization_changed', {
        ...(machineId ? { machineId } : {}),
        failureCause: {
            phase: `account_snapshot.${phase}`,
            errorClass: 'Error',
            errorCode: 'provider_authorization_changed',
            httpStatus: null,
        },
    });
    let operation: SavedSecretOperationContextV1 | null = null;
    let disposed = false;
    const resolveSnapshot: AccountSettingsSnapshotResolver = async demand => runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
        demand?.signal?.throwIfAborted();
        const unavailable = (phase: AccountSnapshotRefusalPhase) => {
            input.onSettings?.(null);
            return authorizationChanged(phase);
        };
        const credentials = await input.readCredentials();
        if (!credentials || disposed) {
            await operation?.isCurrent();
            throw unavailable(disposed ? 'machine_resolver_disposed' : 'machine_credentials_unavailable');
        }
        const isCurrent = async () => !disposed && input.isOwnerCurrent()
            && sameStartedSignIn(credentials, await input.readCredentials())
            && !disposed && input.isOwnerCurrent();
        const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', publication: 'invocation',
            allowCacheFallback: demand?.allowCacheFallback !== false, signal: demand?.signal, honorAccountSettingsModeEnv: false,
            shouldCommit: () => !demand?.signal?.aborted && !disposed && input.isOwnerCurrent() }).catch((error: unknown) => {
            if (demand?.allowCacheFallback === false && isHomeUnanswered(error)) {
                throw createActionExecuteFailureError(UNREAD_ACCOUNT_SETTINGS_FAILURE);
            }
            throw error;
        });
        if (demand?.allowCacheFallback === 'stored' && snapshot.source === 'none') {
            throw createActionExecuteFailureError(UNREAD_ACCOUNT_SETTINGS_FAILURE);
        }
        if (!await isCurrent()) throw unavailable('machine_not_current_after_settings');
        if (!operation || operation.readSnapshot() === null || !sameStoredCredentials(operation.credentials, credentials)) {
            await operation?.isCurrent();
            operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
                serverHttpBaseUrl: input.serverHttpBaseUrl, isCurrent });
        } else if (!await operation.replaceAccountSettings(snapshot)) throw unavailable('machine_operation_rejected_settings');
        if (!await operation.isCurrent()) throw unavailable('machine_operation_not_current');
        if (demand?.mcpServerCatalog) await createCliMcpServerStoreForOperation({ operationContext: operation, signal: demand.signal }).readCatalogForOperation();
        if ((demand?.secretReferenceOverlay || demand?.savedSecretReferences?.length) && snapshot.scopeKey) {
            await refreshSavedSecretCatalogForOperation({ expectedScopeKey: snapshot.scopeKey,
                secretReferenceOverlay: demand.secretReferenceOverlay, references: demand.savedSecretReferences, operationContext: operation, signal: demand.signal });
        }
        demand?.signal?.throwIfAborted();
        if (!await operation.isCurrent()) throw unavailable('machine_operation_retired_during_refresh');
        const admitted = operation.readSnapshot();
        if (!admitted) throw unavailable('machine_snapshot_unavailable');
        input.onSettings?.(admitted.settings);
        return admitted;
    });
    const installed = input.installedMcpRequester;
    if (installed && input.bindMcpRequestAuth) {
        Object.defineProperty(resolveSnapshot, 'openMcpRequestAuth', {
            get: () => operation ? input.bindMcpRequestAuth?.({
                ...installed, machineId, savedSecretOperationContext: operation,
            }) : undefined,
        });
    }
    const createRequesterSnapshotReader = (source: Readonly<{
        serverHttpBaseUrl: string;
        savedSecretOperationContext: SavedSecretOperationContextV1;
        refreshAccountSettings(signal?: AbortSignal): Promise<boolean>;
        isCurrent(signal?: AbortSignal): Promise<boolean>;
        readAgentExecutionContext?: AccountSettingsSnapshotResolver['readAgentExecutionContext'];
        readAdmittedSnapshot?: () => ActiveAccountSettingsSnapshot | null;
        openMcpRequestAuth?: AccountSettingsSnapshotResolver['openMcpRequestAuth'];
    }>): AccountSettingsSnapshotResolver => {
        const read: AccountSettingsSnapshotResolver = async demand => {
            if (source.readAdmittedSnapshot && !demand?.mcpServerCatalog && !demand?.secretReferenceOverlay
                && !demand?.savedSecretReferences?.length) {
                demand?.signal?.throwIfAborted();
                const snapshot = source.readAdmittedSnapshot();
                if (!snapshot) throw authorizationChanged('requester_snapshot_unavailable');
                return snapshot;
            }
            return await readLive(demand);
        };
        const readLive: AccountSettingsSnapshotResolver = async demand => runWithServerHttpBaseUrl(source.serverHttpBaseUrl, async () => {
            if (demand?.mcpServerCatalog) await source.readAgentExecutionContext?.(demand.signal);
            if (!await source.isCurrent(demand?.signal)) throw authorizationChanged('requester_not_current');
            if (!await source.refreshAccountSettings(demand?.signal)) throw authorizationChanged('requester_settings_refresh_rejected');
            const captured = source.savedSecretOperationContext;
            if (!await captured.isCurrent(demand?.signal)) throw authorizationChanged('requester_operation_not_current');
            if (demand?.mcpServerCatalog) await createCliMcpServerStoreForOperation({ operationContext: captured,
                signal: demand.signal }).readCatalogForOperation();
            const beforeSecrets = captured.readSnapshot();
            if ((demand?.secretReferenceOverlay || demand?.savedSecretReferences?.length) && beforeSecrets?.scopeKey) {
                await refreshSavedSecretCatalogForOperation({ expectedScopeKey: beforeSecrets.scopeKey,
                    secretReferenceOverlay: demand.secretReferenceOverlay, references: demand.savedSecretReferences,
                    operationContext: captured, signal: demand.signal });
            }
            demand?.signal?.throwIfAborted();
            if (!await source.isCurrent(demand?.signal)) throw authorizationChanged('requester_not_current_after_catalogs');
            if (!await captured.isCurrent(demand?.signal)) throw authorizationChanged('requester_operation_not_current_after_catalogs');
            const snapshot = captured.readSnapshot();
            if (!snapshot) throw authorizationChanged('requester_snapshot_unavailable');
            return snapshot;
        });
        return Object.assign(read, { readOperationContext: () => source.savedSecretOperationContext,
            ...(source.openMcpRequestAuth ? { openMcpRequestAuth: source.openMcpRequestAuth } : {}),
            ...(source.readAgentExecutionContext ? { readAgentExecutionContext: source.readAgentExecutionContext } : {}) });
    };
    const createScopedRunProviderReader = (
        signIns: WorkflowRunSignInsV1 | undefined,
        accountId: string,
        isCurrent: (signal?: AbortSignal) => Promise<boolean>,
    ): NonNullable<AccountSettingsSnapshotResolver['readScopedRunProvider']> => async (ref, signal) => {
        signal?.throwIfAborted();
        if (!await isCurrent(signal)) throw authorizationChanged('requester_not_current');
        const selected = selectWorkflowStepProviderV1(signIns,
            ref && createPersonalSessionModelSelection(ref, 0), { machineId, own: false });
        if (!selected) return null;
        if (!selected.ok) throw createExecutionRunCodedError(selected.code, describeWorkflowStepProviderRefusalV1(selected));
        const scopeKey = runWithServerHttpBaseUrl(input.serverHttpBaseUrl,
            () => resolveAccountSettingsScopeKeyForAccount(accountId));
        const grants = listSelectedProviderSessionGrantsV1(selected.provider);
        return {
            // Provider authorization inspects the bound references; only the grant map carries their values.
            snapshot: projectSelectedProviderSnapshot({
                ...selected.provider, credentials: grants.map(({ ref }) => ({ ref, value: '' })),
            }, { scopeKey, ownerAccountId: accountId, withoutAccountSignIn: true }),
            grantedSecrets: new Map(grants.map(({ ref, name }) => [ref, selected.keys[name]!])),
        };
    };
    const forInvocation = (ingress?: RpcHandlerContext): AccountSettingsSnapshotResolver => {
        const carriedAuthorization = ingress?.localActionContext?.externalActionExecutionAuthorization;
        const authorization = readRunRequesterAuthorization(ingress);
        const requester = readRequesterAccountActionContext(authorization);
        const bootstrap = ingress?.requesterSessionBootstrap;
        if (bootstrap && !requester) return createRequesterSnapshotReader({
            serverHttpBaseUrl: bootstrap.serverHttpBaseUrl,
            savedSecretOperationContext: bootstrap.savedSecretOperationContext,
            refreshAccountSettings: signal => bootstrap.refreshAccountSettings(undefined, signal),
            isCurrent: async signal => !disposed && input.isOwnerCurrent() && await bootstrap.isCurrent(signal),
            openMcpRequestAuth: bootstrap.homeServerIdentityId && !bootstrap.settingsWithheld
                ? input.bindMcpRequestAuth?.({
                    accountId: bootstrap.attribution.accountId,
                    machineId: bootstrap.attribution.machineId,
                    homeServerIdentityId: bootstrap.homeServerIdentityId,
                    savedSecretOperationContext: bootstrap.savedSecretOperationContext,
                }) : undefined,
        });
        const admission = ingress?.machineAdmission;
        const binding = authorization?.binding;
        const refuseRequester = async () => { throw authorizationChanged('requester_snapshot_unavailable'); };
        if (!requester || !ingress) {
            const claimed = readClaimedWorkflowBootstrap(ingress,
                ingress?.localActionContext?.executionRunWorkflowRunId);
            const runSignIns = claimed
                ? claimed.credentials.heldWorkflowRun?.birth.signIns ?? claimed.credentials.pressedWorkflowRun?.signIns
                : readScopedRunSignIns(authorization);
            const scopedAccountId = claimed?.attribution.accountId
                ?? (binding?.machineId === machineId && (runSignIns || isScopedDetachedRunAuthorization(authorization)) ? binding.accountId : undefined);
            if (scopedAccountId) {
                const readScopedRunProvider = createScopedRunProviderReader(runSignIns, scopedAccountId,
                    async () => !disposed && input.isOwnerCurrent());
                return Object.assign(() => refuseRequester(), { readScopedRunProvider });
            }
            if (binding || admission && admission.actorAccountId !== admission.custodianAccountId) return refuseRequester;
            return resolveSnapshot;
        }
        // A local child carries the admitted Action on the same receiver. MCP
        // still needs its separate physical Agent qualification below.
        const requesterBinding = requester.authorization.binding;
        if (requesterBinding.machineId !== machineId
            || (admission ? admission.actorAccountId !== requesterBinding.accountId
                || admission.custodianAccountId !== requesterBinding.custodianAccountId
                || admission.machineId !== requesterBinding.machineId || admission.installationId !== requesterBinding.installationId
                : requesterBinding.accountId !== requesterBinding.custodianAccountId && authorization !== carriedAuthorization)) {
            return refuseRequester;
        }
        const withCurrentHost = async (isCustodyCurrent: () => Promise<boolean>, signal?: AbortSignal) => {
            signal?.throwIfAborted();
            const current = !disposed && input.isOwnerCurrent() && await isCustodyCurrent();
            signal?.throwIfAborted();
            return current && !disposed && input.isOwnerCurrent();
        };
        const isCurrent = (signal?: AbortSignal) => withCurrentHost(async () =>
            readRequesterAccountActionContext(authorization) === requester
            && await (requester.isCustodyCurrent ?? requester.isCurrent)(), signal);
        const readAgentExecutionContext = async (current: typeof isCurrent, signal?: AbortSignal) => {
            // MCP's SDK graph is needed only after host initialization, not while
            // installing the Account reader into the Machine transport itself.
            const { refuseMcpExecutionSource } = await import('@/mcp/runtime/mcpExecutionSource');
            if (!admission || !input.readHostAgentExecutionContext || !await current(signal)) {
                return refuseMcpExecutionSource('requester_authority_unavailable');
            }
            const host = await input.readHostAgentExecutionContext(signal);
            const physical = host?.requesterIdentity;
            if (!host || !physical || physical.kind !== 'isolated' || physical.separationRequired || physical.accountAutomation
                || requesterBinding.serverIdentityId !== physical.requester.serverId
                || admission.machineId !== physical.requester.machineId
                || admission.installationId !== physical.requester.installationId
                || !await current(signal)) return refuseMcpExecutionSource('requester_authority_unavailable');
            // The opened Account facet proves the caller, while the separately
            // qualified host proves custody. Only the identity owner compares them.
            const requesterIdentity = selectHostRequesterExecutionIdentity({
                hostHomeServerIdentityId: requesterBinding.serverIdentityId,
                hostAccountAgent: { accountId: requesterBinding.accountId, custodianAccountId: physical.requester.accountId,
                    machineId: admission.machineId, installationId: admission.installationId },
            });
            if (requesterIdentity.kind !== 'isolated') return refuseMcpExecutionSource('requester_authority_unavailable');
            return { requesterIdentity, isolationEnabled: host.isolationEnabled };
        };
        const read = createRequesterSnapshotReader({ serverHttpBaseUrl: requester.serverHttpBaseUrl,
            savedSecretOperationContext: requester.savedSecretOperationContext,
            refreshAccountSettings: signal => requester.refreshAccountSettings(signal), isCurrent,
            readAgentExecutionContext: signal => readAgentExecutionContext(isCurrent, signal) });
        const captureForDetachedRun: NonNullable<AccountSettingsSnapshotResolver['captureForDetachedRun']> = async signal => {
            if (!requester.retainForOperation || !await isCurrent(signal ?? ingress.signal)) {
                throw authorizationChanged('requester_not_current');
            }
            const hasPrivateSettings = requester.accountSettingsContext !== null;
            if (hasPrivateSettings && !requester.savedSecretOperationContext.readSnapshot()) {
                throw authorizationChanged('requester_operation_not_current');
            }
            // Share one retain between the settings reader and the installed
            // Account's Project ports. The detached Run supplies later signals.
            const retained = await requester.retainForOperation();
            const custody = readRequesterAccountActionContext(retained.authorization);
            try {
                signal?.throwIfAborted();
                ingress.signal.throwIfAborted();
                if (!custody) throw authorizationChanged('requester_not_current');
                let snapshot = hasPrivateSettings ? custody.savedSecretOperationContext.readSnapshot() : null;
                const current = (signal?: AbortSignal) => withCurrentHost(custody.isCurrent, signal);
                const readAgentContext = (signal?: AbortSignal) => readAgentExecutionContext(current, signal);
                const readWithoutPrivateSettings: AccountSettingsSnapshotResolver = async demand => {
                    if (!await current(demand?.signal)) throw authorizationChanged('requester_not_current');
                    if (demand?.mcpServerCatalog || demand?.secretReferenceOverlay || demand?.savedSecretReferences?.length) {
                        throw createRequesterSettingsUnavailableError('requester_account_settings');
                    }
                    return null;
                };
                const actionId = custody.authorization.binding.actionId;
                const runSignIns = (actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 || isKeptRunContinuationActionIdV1(actionId))
                    && custody.runSignIns;
                return {
                    read: hasPrivateSettings ? createRequesterSnapshotReader({ serverHttpBaseUrl: requester.serverHttpBaseUrl,
                        savedSecretOperationContext: custody.savedSecretOperationContext,
                        refreshAccountSettings: custody.refreshAccountSettings, isCurrent: current,
                        readAdmittedSnapshot: () => snapshot,
                        readAgentExecutionContext: readAgentContext,
                        openMcpRequestAuth: input.bindMcpRequestAuth?.(custody),
                    }) : Object.assign(readWithoutPrivateSettings, {
                        readAgentExecutionContext: readAgentContext,
                        ...(actionId === REVIEW_NEW_ROUND_ACTION_ID_V1
                            ? { readOperationContext: () => custody.savedSecretOperationContext } : {}),
                        ...(runSignIns ? { readScopedRunProvider: createScopedRunProviderReader(
                            runSignIns, requesterBinding.accountId, current) } : {}),
                    }),
                    authorization: retained.authorization,
                    release: async () => { snapshot = null; await retained.dispose(); },
                };
            } catch (error) {
                await retained.dispose();
                throw error;
            }
        };
        return Object.assign(read, { captureForDetachedRun });
    };
    return Object.assign(resolveSnapshot, {
        forInvocation,
        readOperationContext: () => operation,
        refreshDemandedProviderCatalog: async (signal?: AbortSignal) => {
            const captured = operation;
            if (captured?.readSnapshot()?.providerConnectionsCatalog === undefined) return;
            await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () =>
                refreshActiveProviderConnectionsCatalog({ credentials: captured.credentials, operationContext: captured, signal },
                    { afterChange: true }));
        },
        refreshDemandedMcpCatalog: async (signal?: AbortSignal) => {
            const captured = operation;
            if (captured?.readSnapshot()?.mcpServerCatalog === undefined) return;
            try {
                if (!await captured.isCurrent()) throw authorizationChanged('machine_operation_not_current');
                await createCliMcpServerStoreForOperation({ operationContext: captured, signal }).readCatalogForOperation();
            } catch (error) {
                const current = await captured.isCurrent();
                if (!current) throw authorizationChanged('machine_operation_retired_during_refresh');
                await captured.commitMcpCatalog(projectMcpServerCatalogRefreshFailure({ error, current, signal }));
                throw error;
            }
        },
        dispose: async () => { disposed = true; await operation?.isCurrent(); },
    });
}
