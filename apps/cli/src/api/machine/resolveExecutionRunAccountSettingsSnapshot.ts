import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createInvocationSavedSecretOperationContextV1, createRequesterSettingsUnavailableError, type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { refreshSavedSecretCatalogForOperation } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { createCliMcpServerStoreForOperation } from '@/settings/mcp/mcpServerStore';
import { projectMcpServerCatalogRefreshFailure } from '@/settings/mcp/hydrateMcpServerCatalog';
import type { AccountSettingsSnapshotResolver, ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';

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
    onSettings: (settings: Awaited<ReturnType<typeof bootstrapAccountSettingsContext>>['settings'] | null) => void;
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
    const resolveSnapshot = async (demand?: Readonly<{ mcpServerCatalog?: boolean; secretReferenceOverlay?: import('@happier-dev/protocol').SecretReferenceOverlayV1;
        savedSecretReferences?: readonly import('@/settings/secrets/hydrateSavedSecretCatalog').SavedSecretOperationReferenceV1[]; signal?: AbortSignal }>) => runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
        demand?.signal?.throwIfAborted();
        const unavailable = (phase: AccountSnapshotRefusalPhase) => {
            input.onSettings(null);
            return authorizationChanged(phase);
        };
        const credentials = await input.readCredentials();
        if (!credentials || disposed) {
            await operation?.isCurrent();
            throw unavailable(disposed ? 'machine_resolver_disposed' : 'machine_credentials_unavailable');
        }
        const isCurrent = async () => !disposed && input.isOwnerCurrent()
            && sameStoredCredentials(credentials, await input.readCredentials())
            && !disposed && input.isOwnerCurrent();
        const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', publication: 'invocation',
            signal: demand?.signal, honorAccountSettingsModeEnv: false,
            shouldCommit: () => !demand?.signal?.aborted && !disposed && input.isOwnerCurrent() });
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
        input.onSettings(admitted.settings);
        return admitted;
    });
    const createRequesterSnapshotReader = (source: Readonly<{
        serverHttpBaseUrl: string;
        savedSecretOperationContext: SavedSecretOperationContextV1;
        refreshAccountSettings(signal?: AbortSignal): Promise<boolean>;
        isCurrent(signal?: AbortSignal): Promise<boolean>;
        readAgentExecutionContext?: AccountSettingsSnapshotResolver['readAgentExecutionContext'];
        readAdmittedSnapshot?: () => ActiveAccountSettingsSnapshot | null;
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
            ...(source.readAgentExecutionContext ? { readAgentExecutionContext: source.readAgentExecutionContext } : {}) });
    };
    const forInvocation = (ingress?: RpcHandlerContext): AccountSettingsSnapshotResolver => {
        const authorization = ingress?.callerInputAuthorization;
        const requester = readRequesterAccountActionContext(authorization);
        const bootstrap = ingress?.requesterSessionBootstrap;
        if (bootstrap && !requester) return createRequesterSnapshotReader({
            serverHttpBaseUrl: bootstrap.serverHttpBaseUrl,
            savedSecretOperationContext: bootstrap.savedSecretOperationContext,
            refreshAccountSettings: signal => bootstrap.refreshAccountSettings(undefined, signal),
            isCurrent: async signal => !disposed && input.isOwnerCurrent() && await bootstrap.isCurrent(signal),
        });
        // Only a same-Account retained root can use the installed Account's reader
        // without raw Machine admission.
        if (requester && input.readHostAgentExecutionContext && !ingress?.machineAdmission
            && requester.authorization.binding.accountId !== requester.authorization.binding.custodianAccountId) {
            return async () => { throw authorizationChanged('requester_snapshot_unavailable'); };
        }
        // Preserve existing non-MCP readers, but do not invent an Agent source
        // for a historical or unbound invocation. The base reader has none.
        if (!requester || !ingress?.machineAdmission || !input.readHostAgentExecutionContext) return resolveSnapshot;
        const admission = ingress.machineAdmission;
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
            if (!await current(signal)) return refuseMcpExecutionSource('requester_authority_unavailable');
            const host = await input.readHostAgentExecutionContext!(signal);
            const physical = host?.requesterIdentity;
            const binding = requester.authorization.binding;
            if (!host || !physical || physical.kind !== 'isolated' || physical.separationRequired || physical.accountAutomation
                || binding.serverIdentityId !== physical.requester.serverId
                || admission.actorAccountId !== binding.accountId
                || binding.machineId !== admission.machineId || binding.installationId !== admission.installationId
                || binding.custodianAccountId !== admission.custodianAccountId
                || admission.machineId !== physical.requester.machineId
                || admission.installationId !== physical.requester.installationId
                || !await current(signal)) return refuseMcpExecutionSource('requester_authority_unavailable');
            // The opened Account facet proves the caller, while the separately
            // qualified host proves custody. Only the identity owner compares them.
            const requesterIdentity = selectHostRequesterExecutionIdentity({
                hostHomeServerIdentityId: binding.serverIdentityId,
                hostAccountAgent: { accountId: binding.accountId, custodianAccountId: physical.requester.accountId,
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
                return {
                    read: hasPrivateSettings ? createRequesterSnapshotReader({ serverHttpBaseUrl: requester.serverHttpBaseUrl,
                        savedSecretOperationContext: custody.savedSecretOperationContext,
                        refreshAccountSettings: custody.refreshAccountSettings, isCurrent: current,
                        readAdmittedSnapshot: () => snapshot,
                        readAgentExecutionContext: readAgentContext,
                    }) : Object.assign(readWithoutPrivateSettings, { readAgentExecutionContext: readAgentContext }),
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
