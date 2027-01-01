import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { Linking } from 'react-native';
import { isRpcMethodNotFoundResult, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { CONNECTED_SERVICE_POOL_SELECTION_BATCH_RPC_METHOD, CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD,
    ConnectedServicePoolSelectionBatchResponseV1Schema, ConnectedServicePoolSelectionBatchResultV1Schema,
    type ConnectedServicePoolSelectionBatchRequestV1, type ConnectedServicePoolSelectionBatchResultV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { executeConnectedServiceConfigurationActionV1, prepareConnectedServiceRevokeInputV1, type ConnectedServiceConfigurationActionHostV1 } from '@happier-dev/protocol/connect/execute-configuration-action';
import { QualifiedConnectedAccountSuccessV4Schema, QualifiedConnectedAccountCredentialUpdateV4Schema,
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema,
    type QualifiedConnectedAccountCredentialSnapshotV4, type QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ConnectedServiceApiError, throwConnectedServiceApiError } from '@/sync/api/account/connectedServiceApiError';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { log } from '@/log';
import { t } from '@/text';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { createRpcCallError } from '@/sync/runtime/rpcErrors';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';
import type { PreparedConnectedMetadataCleanup } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { getAccountConnectedServiceConfigurationMode } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import type { ProviderAccountUsageQuotaActionOptions } from '@/sync/api/account/apiProviderAccountUsage';
import { listProviderGatewayContributionsV1 } from '@happier-dev/protocol/providers/gatewayContributionsV1';
import { readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { canExecuteConnectedServiceAction, getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { matchesQualifiedConnectedAccountDescriptorV1, projectConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { createUiConnectedAccountContent } from '@/sync/ops/connectedAccounts/connectedAccountContent';
import { randomUUID } from '@/platform/randomUUID';
import { publishMachineContributionRegistryProjectionRefresh } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { resolveConnectedAccountPurposeDefaultTargetV1, resolveConnectedAccountPurposeDefaultOriginV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeSelectionV1';
import { CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1, CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { ConnectedServiceQuotaRecoveryCreditConsumeResponseV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { QualifiedConnectedAccountCredentialSecretUnavailableError } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { AccountStorageCurrentnessUnavailableError } from '@/sync/encryption/accountStorageReadFailure';

async function readPoolSelectionOnMachine<A extends { machineId: string }>(account: LazyActionAccountContext, signal: AbortSignal | undefined,
    method: string, input: A, receive?: (value: unknown) => Promise<null>): Promise<unknown> {
    const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
    return await withActionAccountRequestSignal(account, signal, ownedSignal => machineRpcWithServerScope({
        serverId: account.serverId, accountId: account.accountId, machineId: input.machineId,
        method, payload: input, onIssued: () => account.assertCurrent(), signal: ownedSignal,
        ...(receive ? { onContinuation: receive } : {}),
    }));
}

/** Intrinsic Usage roster read. Explicit Action invocations keep their individually admitted singleton scope. */
export async function readUiConnectedServicePoolSelectionBatch(account: LazyActionAccountContext, signal: AbortSignal | undefined,
    input: ConnectedServicePoolSelectionBatchRequestV1, publish: (result: ConnectedServicePoolSelectionBatchResultV1) => void) {
    const raw = await readPoolSelectionOnMachine(account, signal, CONNECTED_SERVICE_POOL_SELECTION_BATCH_RPC_METHOD, input,
        async value => { publish(ConnectedServicePoolSelectionBatchResultV1Schema.parse(value)); return null; });
    if (raw && typeof raw === 'object' && 'error' in raw && typeof raw.error === 'string') {
        const errorCode = isRpcMethodNotFoundResult(raw) ? RPC_ERROR_CODES.METHOD_NOT_FOUND
            : 'errorCode' in raw && typeof raw.errorCode === 'string' ? raw.errorCode : undefined;
        throw createRpcCallError({ ...raw, error: raw.error, errorCode });
    }
    return ConnectedServicePoolSelectionBatchResponseV1Schema.parse(raw);
}

export function createUiConnectedServiceAction(
    account: LazyActionAccountContext,
    quotaReadOptions?: ProviderAccountUsageQuotaActionOptions,
    homeDomainAction?: ActionExecutorDeps['homeDomainAction'],
): NonNullable<ActionExecutorDeps['connectedServiceAction']> {
    const content = createUiConnectedAccountContent(account);
    const invoke = async ({ actionId, input, signal, context }: Parameters<NonNullable<ActionExecutorDeps['connectedServiceAction']>>[0], prepare: boolean) => {
        const assertCurrent = () => { signal?.throwIfAborted(); account.assertCurrent(); };
        const localSettings = actionId === 'connectedServices.identityPrivacy.set'
            ? (await import('@/sync/domains/state/storageStore')).storage : null;
        let mutationIssued = false;
        let keptByBroker = false;
        let preparedMetadataCleanup: PreparedConnectedMetadataCleanup | undefined;
        try {
            const { createUiConnectedServiceConfigurationCatalogHost } = await import('@/sync/api/account/apiConnectedAccountCatalog');
            const brokerHost = actionId === CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1
                ? await import('@/sync/ops/connectedAccounts/connectedAccountBroker').then(module => {
                    const broker = module.createUiConnectedAccountBroker(account, signal);
                    return broker ? { broker, fail: module.connectedAccountBrokerFailure } : null;
                }) : null;
            const host: ConnectedServiceConfigurationActionHostV1 = {
                assertCurrent,
                readAccountCredential: async ref => {
                    if (brokerHost) return brokerHost.broker.readCredential(ref);
                    const { getQualifiedConnectedAccountCredentialV4 } = await import('@/sync/api/account/apiQualifiedConnectedAccountsV4');
                    return getQualifiedConnectedAccountCredentialV4(account.credentials, ref, { request: account.request,
                        signal, requestPurpose: 'connected-accounts:persistence', retry: 'none' });
                },
                openAccountCredential: async envelope => content.open('credential', await content.resolveAccountMode(), envelope),
                ...(brokerHost ? { withdrawBrokerAccountCredential: async (row: QualifiedConnectedAccountCredentialSnapshotV4) => {
                    const { broker, fail } = brokerHost;
                    const withdrawn = await broker.withdraw(row).catch(error => {
                        if (error instanceof QualifiedConnectedAccountCredentialSecretUnavailableError
                            || (error instanceof AccountStorageCurrentnessUnavailableError && error.reason === 'encryption-material-unavailable')) {
                            return false;
                        }
                        throw error;
                    });
                    assertCurrent();
                    if (!withdrawn && !(context.surface === 'ui' && context.authority === 'present_user'
                        && context.presentUserConfirmation?.actionId === CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1)) {
                        fail('broker_signer_unavailable');
                    }
                    keptByBroker = !withdrawn;
                } } : {}),
                ...(homeDomainAction && context.surface === 'ui' && context.authority === 'present_user' ? {
                    renewPoolSharesForAccount: async (pool: QualifiedConnectedAccountGroupRef, accountId: string) => {
                        const { renewPoolSharesForOwnedAccount } = await import('@/sync/ops/teams/teamCredentialOperations');
                        return await renewPoolSharesForOwnedAccount(account, pool, accountId, homeDomainAction, context, signal ?? context.signal);
                    },
                } : {}),
                sealAccountCredential: async payload => {
                    const mode = await content.resolveAccountMode('fresh-authority');
                    if (mode === 'plain') {
                        const broker = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
                        await broker.requireEncryptionForHomeHeldSignIn(
                            broker.inspectUiDeploymentBrokerProfileCustody(account.serverId, account), async () => mode);
                    }
                    assertCurrent();
                    return content.seal('credential', mode, payload);
                },
                async createSavedSecretResourceId() {
                    const { allocateSavedSecretResourceIdInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
                    return allocateSavedSecretResourceIdInContext(account);
                },
                prepareAccountCredentialSecretRotations: async ({ secrets }) => {
                    const { prepareSavedSecretResourceCredentialRotationsInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
                    return prepareSavedSecretResourceCredentialRotationsInContext(account, secrets);
                },
                // The Saved Secret owner's one transaction: the key resources and the credential that references them.
                promoteAccountCredentialSecrets: async ({ secrets, credential }) => {
                    assertCurrent();
                    const { createSavedSecretResourcesWithConnectedAccountCredentialInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
                    return (await createSavedSecretResourcesWithConnectedAccountCredentialInContext(account, {
                        scope: { serverId: account.serverId, accountId: account.accountId }, secrets, credential })).status;
                },
                deleteCreatedAccountSecrets: async input => {
                    const { deleteRevokedConnectedAccountSecretsInContext } = await import('@/sync/ops/settings/savedSecretDeletion');
                    return deleteRevokedConnectedAccountSecretsInContext(account, input, signal);
                },
                readSetupCatalog: async input => {
                    assertCurrent();
                    if (input.refresh) publishMachineContributionRegistryProjectionRefresh(account.serverId);
                    const registry = getConnectedServiceRegistrySnapshot(account.accountLifetime.scope);
                    const entries = registry.entries.filter(entry => entry.service);
                    const projected = new Set(entries.map(entry => `${entry.service!.pluginId}/${entry.service!.localId}`));
                    const unavailableBundled = Object.entries(BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS).flatMap(([key, declaration]) => {
                        const service = parseQualifiedPluginContributionKey(key);
                        return !service || projected.has(key) ? [] : [{ service, canAdd: false, reason: 'descriptor-unavailable',
                            descriptor: projectConnectedAccountDescriptorV1({ descriptor: declaration.descriptor, serviceId: service.localId,
                                pluginId: service.pluginId, provenance: 'first_party', sourceKind: 'bundled',
                                availability: { state: 'blocked', reason: 'descriptor-unavailable' }, diagnostics: [] }),
                        }];
                    });
                    return {
                        status: registry.status === 'ready' ? 'ready' : entries.length ? 'partial' : 'unavailable',
                        services: [...entries.map(entry => ({ service: entry.service!, descriptor: entry.projectedDescriptor ?? null,
                            canAdd: canExecuteConnectedServiceAction(entry, 'advertised-v4'), reason: canExecuteConnectedServiceAction(entry, 'advertised-v4') ? null
                                : entry.availability?.state !== 'available' ? entry.availability?.reason ?? registry.errorReason ?? registry.status
                                : entry.projectionStatus ?? registry.status,
                        })), ...unavailableBundled],
                        gateways: listProviderGatewayContributionsV1(readAccountProviderDeclarations({ kind: 'account' })),
                    };
                },
                configurationCatalog: createUiConnectedServiceConfigurationCatalogHost(account, async target => {
                    const current = getAccountConnectedServiceConfigurationMode(target, account.accountLifetime.scope);
                    if (current) return current;
                    const entry = getConnectedServiceRegistrySnapshot(account.accountLifetime.scope).entries.find(entry =>
                        entry.service?.pluginId === target.service.pluginId && entry.service.localId === target.service.localId);
                    // A known policy refusal cannot fall through to bundled authoring.
                    if (entry) return null;
                    const declaration = BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS[`${target.service.pluginId}/${target.service.localId}`];
                    return declaration?.descriptor.authentication.modes.find(mode => mode.id === target.modeId) ?? null;
                }, signal),
                request: async ({ path, method, body, expectedEffect, reviewOnly }) => {
                    const response = await account.request(path, {
                        method,
                        headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
                        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                        ...(signal ? { signal } : {}),
                    }, { includeAuth: false, onIssued: () => { if (method !== 'GET' && !reviewOnly) mutationIssued = true; } });
                    if (!response.ok) await throwConnectedServiceApiError(response);
                    const result: unknown = await response.json();
                    // Only the exact executor's validated, content-free effect
                    // receipt survives retirement; reads and member replies do not.
                    const definiteDelete = expectedEffect === 'qualified-connected-group-delete' || expectedEffect === 'qualified-connected-credential-delete'
                        ? QualifiedConnectedAccountSuccessV4Schema.parse(result) : null;
                    const definiteCredentialCreate = expectedEffect === 'qualified-connected-credential-create'
                        ? QualifiedConnectedAccountCredentialMutationSuccessV4Schema.safeParse(result) : null;
                    if (definiteCredentialCreate && !definiteCredentialCreate.success) throw new ConnectedServiceApiError({ code: 'outcome_unknown' });
                    if (definiteCredentialCreate?.success && !reviewOnly && context.surface === 'ui'
                        && context.authority === 'present_user' && !signal?.aborted && account.accountLifetime.isCurrent()) {
                        const replacement = QualifiedConnectedAccountCredentialUpdateV4Schema.safeParse(body);
                        if (replacement.success && replacement.data.content.t === 'encrypted'
                            && replacement.data.metadata.kind === 'token' && replacement.data.metadata.secretLocation !== 'broker') {
                            await import('@/sync/ops/connectedAccounts/prepareHomeCloudConsentCredentialCopy')
                                .then(({ refreshRetainedHomeCloudConsentCredentialCopy }) => refreshRetainedHomeCloudConsentCredentialCopy(
                                    account, replacement.data.ref, definiteCredentialCreate.data.credentialRevision, signal))
                                .catch(() => log.log('Could not refresh the key for an existing Cloud Sessions permission'));
                        }
                    }
                    if (keptByBroker && definiteDelete && account.accountLifetime.isCurrent()) {
                        publishPresentationNotice({ key: 'connected-account-access-may-remain', severity: 'warning',
                            message: t('standingPermissions.accessMayRemain') });
                    }
                    if (!definiteDelete && !definiteCredentialCreate?.success) account.assertCurrent();
                    return definiteDelete ?? (definiteCredentialCreate?.success ? definiteCredentialCreate.data : result);
                },
                mutatePurposeBindings: async mutate => {
                    const { mutateConnectedAccountPurposeDefaultsInContext } = await import('@/sync/ops/connectedAccounts/connectedAccountPurposeDefaults');
                    await mutateConnectedAccountPurposeDefaultsInContext(account, mutate, signal);
                },
                admitPurposeTarget: async input => {
                    const [{ readPluginAccountAvailability }, { getActiveServerAccountScope },
                        { areServerAccountScopesEqual }, { storage }] = await Promise.all([
                        import('@/sync/domains/plugins/availability/projection'),
                        import('@/sync/domains/scope/activeServerAccountScope'),
                        import('@/sync/domains/scope/serverAccountScope'),
                        import('@/sync/domains/state/storage'),
                    ]);
                    type Admission = Parameters<typeof resolveConnectedAccountPurposeDefaultTargetV1>[0];
                    let declaration: Admission['declaration'];
                    let readAuthentication: Admission['readAuthentication'];
                    let accountServiceSelection: Admission['accountServiceSelection'];
                    const origin = resolveConnectedAccountPurposeDefaultOriginV1(input);
                    if (origin.kind === 'account') {
                        const reader = readPluginAccountAvailability(account.accountLifetime.scope);
                        const selection = await reader.ensureCurrentAccountExecution(input.purpose.consumer.pluginId);
                        assertCurrent();
                        if (selection.kind !== 'available') return null;
                        declaration = { purpose: input.purpose, accountSelection: selection };
                        if (input.target.kind === 'group' && input.target.service.pluginId !== input.purpose.consumer.pluginId) {
                            accountServiceSelection = await reader.ensureCurrentAccountExecution(input.target.service.pluginId);
                            assertCurrent();
                        }
                    } else {
                        const { loadDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
                        // Explicit Machine inputs never borrow Account declarations or retained/offline projections.
                        const entry = await loadDaemonMergedProjectionCacheEntry({ machineId: origin.machineId, serverId: account.serverId,
                            accountLifetime: account.accountLifetime, reuseFreshReady: false, signal,
                            selection: 'connectedAccountAdmission' });
                        assertCurrent();
                        if (entry?.kind !== 'ready' || !entry.inputs.pluginProjectionV2) return null;
                        const projection = entry.inputs.pluginProjectionV2;
                        declaration = { purpose: input.purpose, projection,
                            machineProvisionersById: projection.familiesById.machineProvisioners?.entriesById ?? {} };
                        const descriptors = entry.inputs.connectedAccountProjection;
                        readAuthentication = service => descriptors?.kind === 'ready'
                            ? descriptors.descriptors.find(entry => matchesQualifiedConnectedAccountDescriptorV1(entry, service)
                                && entry.availability.state === 'available')?.authentication ?? null : null;
                    }
                    assertCurrent();
                    const profile = storage.getState().profile;
                    if (profile.id !== account.accountId
                        || !areServerAccountScopesEqual(getActiveServerAccountScope(), account.accountLifetime.scope)) return null;
                    if (!resolveConnectedAccountPurposeDefaultTargetV1({ declaration, target: input.target,
                        accounts: profile.connectedAccountsV4, groups: profile.connectedAccountGroupsV4,
                        accountServiceSelection, readAuthentication, now: Date.now() })) return null;
                    // The Action owns admission once; its existing Account lifetime and CAS own settlement.
                    return assertCurrent;
                },
                setConnectedLabel: async input => {
                    const { setConnectedLabelInContext } = await import('@/sync/api/account/apiConnectedMetadataCatalog');
                    await setConnectedLabelInContext(account, input, signal);
                },
                setConnectedAcknowledgement: async input => {
                    const { setConnectedAcknowledgementInContext } = await import('@/sync/api/account/apiConnectedMetadataCatalog');
                    await setConnectedAcknowledgementInContext(account, input, signal);
                },
                prepareConnectedMetadataCleanup: async ({ subject }) => {
                    const { prepareConnectedMetadataCleanupInContext } = await import('@/sync/api/account/apiConnectedMetadataCatalog');
                    preparedMetadataCleanup = await prepareConnectedMetadataCleanupInContext(account, subject, signal);
                },
                cleanupConnectedMetadata: async ({ subject }) => {
                    const { cleanupConnectedMetadataInContext } = await import('@/sync/api/account/apiConnectedMetadataCatalog');
                    await cleanupConnectedMetadataInContext(account, subject, signal, preparedMetadataCleanup);
                },
                resolveAgent: async (agentId, machineId) => {
                    const [{ AGENT_IDS }, { getResolvedAgentCatalogEntries }, { loadDaemonMergedProjectionInputs }, { DAEMON_AGENT_CATALOG_SECTIONS }] = await Promise.all([
                        import('@/agents/catalog/catalog'),
                        import('@/agents/backendCatalog/agentCatalogProjection'),
                        import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs'),
                        import('@/agents/backendCatalog/agentCatalogSections'),
                    ]);
                    // Catalog provenance is selected explicitly, never borrowed from the focused Home.
                    const projection = await loadDaemonMergedProjectionInputs({ machineId, serverId: account.serverId, accountLifetime: account.accountLifetime, signal,
                        sections: DAEMON_AGENT_CATALOG_SECTIONS });
                    return getResolvedAgentCatalogEntries({ enabledAgentIds: AGENT_IDS,
                        mergedProviderProjectionById: projection?.mergedProviderProjectionById ?? null,
                        mergedBackendProjectionById: projection?.mergedBackendProjectionById ?? null,
                    }).find((agent) => agent.agentId === agentId) ?? null;
                },
                refreshAccountQuota: async ref => {
                    const { createUiConnectedAccountAuthenticationHost } = await import('@/sync/ops/connectedAccounts/connectedAccountAuthenticationHost');
                    assertCurrent();
                    return withActionAccountRequestSignal(account, signal, ownedSignal =>
                        createUiConnectedAccountAuthenticationHost(account, ownedSignal, context.actionRequestId ?? undefined)
                            .refreshAccountQuota(ref, () => { mutationIssued = true; context.onTransportIssued?.(); }));
                },
                resetQuota: async (args) => {
                    const [{ executeOriginalAccountMachineAction }, { getActiveServerSnapshot, areServerProfileIdentifiersEquivalent }] = await Promise.all([
                        import('@/sync/api/externalActionAccountTransport'),
                        import('@/sync/domains/server/serverRuntime'),
                    ]);
                    assertCurrent();
                    const serverBasis = getActiveServerSnapshot();
                    const machineTarget = { kind: 'machine', machineId: args.machineId } as const;
                    const invocation = context ? projectExternalActionRequesterInvocationV1({
                        actionId: CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, account, target: machineTarget,
                        context: { ...context, actionCaller: context.actionCaller ?? { kind: 'host' } },
                    }) : null;
                    if (!invocation) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
                    const result = await executeOriginalAccountMachineAction({
                        account, actionId: CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1, input,
                        machineId: args.machineId, requestId: context?.actionRequestId ?? randomUUID(),
                        authority: context?.authority, actionCaller: context?.actionCaller,
                        requesterContext: context, invocation, machineTarget, signal, onTransportIssued: context?.onTransportIssued,
                    });
                    if (!result.ok) return result;
                    const response = ConnectedServiceQuotaRecoveryCreditConsumeResponseV1Schema.safeParse(result.result);
                    const key = readBuiltInLegacyConnectedAccountServiceKeyIngress(args.serviceId) ?? args.serviceId;
                    const service = parseQualifiedPluginContributionKey(key);
                    if (response.success && response.data.receipt && service
                        && response.data.receipt.status !== 'unknown_after_timeout'
                        && areServerProfileIdentifiersEquivalent(serverBasis.serverId, account.serverId)) {
                        fireAndForget(import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore')
                            .then(({ reloadQualifiedQuotaSnapshotAfterRecovery }) =>
                                reloadQualifiedQuotaSnapshotAfterRecovery({ ref: { service, accountId: args.profileId }, serverBasis })));
                    }
                    return result.result;
                },
                readTeamCredentialQuota: async input => {
                    const { readTeamCredentialQuotaForUi } = await import('./readTeamCredentialQuotaForUi');
                    return await withActionAccountRequestSignal(account, signal, ownedSignal =>
                        readTeamCredentialQuotaForUi(account, input, ownedSignal));
                },
                readQuota: async input => {
                    const { getProviderAccountUsageQuota, resolveProviderAccountUsageActionStorage } = await import('@/sync/api/account/apiProviderAccountUsage');
                    assertCurrent();
                    return await getProviderAccountUsageQuota(account.credentials, input, {
                        ...quotaReadOptions,
                        accountStorage: resolveProviderAccountUsageActionStorage(account, 'identity', signal),
                        readWriteStorage: () => resolveProviderAccountUsageActionStorage(account, 'fresh-authority', signal),
                        request: account.request, readTransport: account.readTransport, assertCurrent,
                        readPacingTargets: async () => {
                            const settings = await account.readSettings();
                            assertCurrent();
                            return settings.usagePacingTargetsV1;
                        },
                        readEnteredMonthlyPrice: async () => {
                            const [{ readConnectedMetadataCatalogInContext }, { readConnectedSubscriptionMonthlyPriceV1 }, { isConnectedPresentationCatalogUsableV1 }] = await Promise.all([
                                import('@/sync/api/account/apiConnectedMetadataCatalog'), import('@happier-dev/protocol/connect/connectedAccountPresentationRowsV1'),
                                import('@happier-dev/protocol/connect/connectedAccountPresentationSchemasV1'),
                            ]);
                            const catalog = account.prepareRequest || account.credentialAuthorityKind === 'api_token'
                                ? await readConnectedMetadataCatalogInContext(account, signal, undefined, false)
                                : await (await import('@/sync/engine/settings/connectedMetadataCatalogEngine'))
                                    .readConnectedMetadataCatalogSnapshot(account.accountLifetime.scope, signal, 'presentation');
                            assertCurrent();
                            return isConnectedPresentationCatalogUsableV1(catalog.presentation) ? readConnectedSubscriptionMonthlyPriceV1(catalog.presentation, input.source.ref) : undefined;
                        },
                        ...(signal ? { signal } : {}),
                    });
                },
                setSubscriptionPrice: async input => {
                    const { setConnectedSubscriptionPriceInContext } = await import('@/sync/api/account/apiConnectedMetadataCatalog');
                    assertCurrent();
                    await setConnectedSubscriptionPriceInContext(account, input, signal);
                },
                readPoolSelection: async input => {
                    assertCurrent();
                    return await readPoolSelectionOnMachine(account, signal, CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, input);
                },
                controlCommand: async (machineId, command) => {
                    const { createUiConnectedAccountAuthenticationHost } = await import('@/sync/ops/connectedAccounts/connectedAccountAuthenticationHost');
                    assertCurrent();
                    return await withActionAccountRequestSignal(account, signal, ownedSignal =>
                        createUiConnectedAccountAuthenticationHost(account, ownedSignal, context.actionRequestId ?? undefined).controlCommand(machineId, command));
                },
                listPendingAuthenticationAttempts: ({ machineId, service }) => host.controlCommand!(machineId, {
                    operation: 'listPendingAttempts', service,
                }),
                authenticationCommand: async (machineId, command) => {
                    const { createUiConnectedAccountAuthenticationHost } = await import('@/sync/ops/connectedAccounts/connectedAccountAuthenticationHost');
                    assertCurrent();
                    return await withActionAccountRequestSignal(account, signal, ownedSignal =>
                        createUiConnectedAccountAuthenticationHost(account, ownedSignal, context.actionRequestId ?? undefined).authenticationCommand(machineId, command));
                },
                openBillingDestination: async url => {
                    assertCurrent();
                    await Linking.openURL(url);
                },
                ...(localSettings ? { setIdentityPrivacy: (hidden: boolean) => localSettings.getState().applyLocalSettings({ hideConnectedAccountIdentities: hidden }, { source: 'ui' }) } : {}),
            };
            return await (prepare ? prepareConnectedServiceRevokeInputV1(host, input) : executeConnectedServiceConfigurationActionV1(host, actionId, input));
        } catch (error) {
            // A domain refusal or the transaction owner's confirmed rollback is
            // authoritative. Other 5xx can follow a committed member write.
            if (error instanceof ConnectedServiceApiError) {
                const rolledBack = error.status === 503 && error.code === 'database_transaction_conflict_exhausted';
                if (mutationIssued && error.status !== undefined && error.status >= 500 && !rolledBack) {
                    return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
                }
                return { ok: false, errorCode: error.code ?? 'connected_service_request_failed', error: error.message };
            }
            const [{ ConnectedMetadataRowOperationError }, { ConnectedAccountCatalogOperationError }] = await Promise.all([
                import('@/sync/api/account/apiConnectedMetadataCatalog'),
                import('@/sync/api/account/apiConnectedAccountCatalog'),
            ]);
            if (error instanceof ConnectedMetadataRowOperationError || error instanceof ConnectedAccountCatalogOperationError) {
                return { ok: false, errorCode: error.code, error: error.code };
            }
            const disposition = classifyHttpMutationRequestFailure({ error, issued: mutationIssued, signal });
            if (disposition === 'outcome_unknown' || disposition === 'cancelled') {
                return { ok: false, errorCode: disposition, error: disposition };
            }
            throw error;
        }
    };
    const execute: NonNullable<ActionExecutorDeps['connectedServiceAction']> = args => invoke(args, false);
    type ConnectedServiceAction = NonNullable<ActionExecutorDeps['connectedServiceAction']>;
    const readUnavailableQuotaResetObservation: NonNullable<ConnectedServiceAction['readUnavailableQuotaResetObservation']> = async input => {
        const qualifiedKey = readBuiltInLegacyConnectedAccountServiceKeyIngress(input.serviceId);
        const service = qualifiedKey ? parseQualifiedPluginContributionKey(qualifiedKey) : null;
        if (!service) return null;
        const [{ getActiveServerSnapshot, areServerProfileIdentifiersEquivalent }, quota] = await Promise.all([
            import('@/sync/domains/server/serverRuntime'),
            import('@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore'),
        ]);
        account.assertCurrent();
        const serverBasis = getActiveServerSnapshot();
        if (!areServerProfileIdentifiersEquivalent(serverBasis.serverId, account.serverId)) return null;
        const key = quota.buildQualifiedQuotaSnapshotScopeKey({
            credentialScope: quota.buildQualifiedQuotaCredentialScope(account.credentials, serverBasis),
            ref: { service, accountId: input.profileId },
            serverBasis,
        });
        return quota.readUnavailableQualifiedQuotaResetObservation(key, Date.now(), input.providerCreditId);
    };
    return Object.assign(execute, {
        prepareInput: (args: Parameters<NonNullable<ConnectedServiceAction['prepareInput']>>[0]) => invoke(args, true),
        readUnavailableQuotaResetObservation,
    });
}
