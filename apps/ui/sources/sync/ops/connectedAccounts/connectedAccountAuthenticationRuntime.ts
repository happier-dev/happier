import { ConnectedAccountAuthenticationModeUnavailableError, createConnectedAccountAuthenticationAttemptOwner, createConnectedAccountConfigurationOwner,
    createConnectedAccountAttemptConfigurationStore,
    parseConnectedAccountConfigurationRecordContent, invokeConnectedAccountAuthenticationRuntime,
    executeConnectedAccountAuthenticationCommand,
    resolveConnectedAccountPublicOAuthClient,
    type ConnectedAccountAttemptConfigurationAdmission,
    type ConnectedAccountAttemptTransactionRecord,
    type ConnectedAccountPurposeMaterializationInput, type QualifiedConnectedAccountEstablishedRuntimeOwner,
    type ConnectedAccountConfigurationRecord, type ConnectedAccountConfigurationTarget } from '@happier-dev/cli-common/connectedAccounts';
import type { QualifiedConnectedAccountScheduledReceipt } from '@happier-dev/cli-common/connectedAccounts';
import type { QualifiedConnectedAccountQuotaObservation } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { ConnectedAccountConnectionTestResult } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import type { ConnectedAccountMaterialization } from '@happier-dev/plugin-sdk/connected-accounts';
import { replaceConnectedServiceConfigurationCatalogV1 } from '@happier-dev/protocol/connect/execute-configuration-action';
import { QualifiedConnectedAccountConfigurationPatchV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { resolvePluginUiAccountConnectedAccountRegistration } from '@/components/plugins/reactNative/clientExecutableContributions';
import { createPluginSurfaceAccountNetworkServices } from '@/components/plugins/surfaces/pluginSurfaceAccountNetworkServices';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { AccountConnectedServiceDeclaration } from '@/sync/domains/connectedServices/accountDeclarations';
import { createUiConnectedServiceConfigurationCatalogHost } from '@/sync/api/account/apiConnectedAccountCatalog';
import { captureSavedSecretReferenceRevisionsInContext, readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { randomUUID } from '@/platform/randomUUID';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { bindUiBrokerAccount, connectedAccountBrokerFailure, createBoundUiConnectedAccountBroker } from './connectedAccountBroker';
import { createUiConnectedAccountAttemptTransactions } from './connectedAccountAttemptTransactions';
import { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';
import { createUiConnectedAccountEstablishedMaterializer } from './connectedAccountEstablishedRuntime';
import type { ConnectedAccountDaemonCommand, ConnectedAccountAttemptResponse } from './connectedAccountDaemon';

type AccountRegistration = NonNullable<Awaited<ReturnType<typeof resolvePluginUiAccountConnectedAccountRegistration>>>;
export type UiConnectedAccountAuthenticationRuntime = Readonly<{
    attempts: ReturnType<typeof createConnectedAccountAuthenticationAttemptOwner>;
    configuration: ReturnType<typeof createConnectedAccountConfigurationOwner>;
    materialize(request: ConnectedAccountPurposeMaterializationInput & Readonly<{
        registerRawForRedaction(value: string): void;
    }>): Promise<ConnectedAccountMaterialization>;
    testConnection(request: Readonly<{ account: ConnectedAccountPurposeMaterializationInput['account']; signal?: AbortSignal }>): Promise<ConnectedAccountConnectionTestResult>;
    observeQuota(request: Readonly<{ account: ConnectedAccountPurposeMaterializationInput['account']; signal?: AbortSignal }>):
        Promise<QualifiedConnectedAccountScheduledReceipt<'quota', QualifiedConnectedAccountQuotaObservation>>;
    prepareScopeChange: QualifiedConnectedAccountEstablishedRuntimeOwner['prepareScopeChange'];
    readConfiguredEndpoints: QualifiedConnectedAccountEstablishedRuntimeOwner['readConfiguredEndpoints'];
    execute(command: ConnectedAccountDaemonCommand, signal?: AbortSignal,
        addressedRecord?: ConnectedAccountAttemptTransactionRecord): Promise<ConnectedAccountAttemptResponse>;
    dispose(): void;
}>;

function configurationUnavailable(): never {
    throw Object.assign(new Error('connected_account_configuration_unavailable'), { code: 'connected_account_configuration_unavailable' });
}

/** One shared attempt owner, held by the existing Account registration lifetime. */
export async function createUiConnectedAccountAuthenticationRuntime(input: Readonly<{
    selected: AccountRegistration;
    declaration: AccountConnectedServiceDeclaration;
}>): Promise<UiConnectedAccountAuthenticationRuntime> {
    const { registration } = input.selected;
    const lifetime = registration.accountLifetime;
    const pluginVersion = registration.pluginVersion;
    if (!lifetime || !pluginVersion) throw new Error('connected_account_runtime_unavailable');
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, registration.lifecycle.signal);
    if (account.accountId !== lifetime.scope.accountId) { account.dispose(); throw new Error('action_account_scope_changed'); }
    const persistence = createUiConnectedAccountCredentialPersistence(account, registration.lifecycle.signal);
    const binding = bindUiBrokerAccount(account, registration.lifecycle.signal);
    const broker = binding.kind === 'bound' ? createBoundUiConnectedAccountBroker(binding.broker) : null;
    const { transactions } = createUiConnectedAccountAttemptTransactions(account, registration.lifecycle.signal);
    const attemptConfigurations = createConnectedAccountAttemptConfigurationStore({
        createRevision: randomUUID, transactions,
    });
    const mode = (modeId: string) => input.declaration.descriptor.authentication.modes.find(value => value.id === modeId);
    const enrollTyped = (modeId: string) => broker && input.declaration.hostedBrokerManualModeIds?.includes(modeId) ? broker : null;
    const hostedOAuthOrigin = (modeId: string) => {
        const runtimeMode = input.selected.runtime.authentication.modes[modeId];
        return runtimeMode?.kind === 'oauthAuthorizationCode' ? runtimeMode.hostedAuthorizationOrigin : undefined;
    };
    const usesBroker = (modeId: string) => broker !== null && (enrollTyped(modeId) !== null || Boolean(hostedOAuthOrigin(modeId)));
    const brokerConfiguration = async (modeId: string, admitted: Extract<ConnectedAccountAttemptConfigurationAdmission, { status: 'ready' }>) => {
        const secretFields = mode(modeId)?.configuration?.fields.filter(field => field.secret) ?? [];
        const entries = await Promise.all(secretFields.map(async field =>
            [field.id, await admitted.snapshot.getSecret(field.id, { signal: registration.lifecycle.signal })] as const));
        return { settings: { ...admitted.snapshot.values }, secrets: Object.fromEntries(entries) };
    };
    const catalog = createUiConnectedServiceConfigurationCatalogHost(account, async target => mode(target.modeId) ?? null,
        registration.lifecycle.signal);
    const read = async (target: ConnectedAccountConfigurationTarget): Promise<ConnectedAccountConfigurationRecord | null> => {
        if (target.kind === 'attempt') return attemptConfigurations.read(target);
        if (target.kind === 'account') {
            const record = await persistence.readConfiguration(target.account);
            if (!record) return null;
            if (record.revisionSemantics !== 'revisioned' || record.configurationRevision === null) return configurationUnavailable();
            return parseConnectedAccountConfigurationRecordContent(await persistence.content.open('configuration',
                undefined, record.configurationContent), record.configurationRevision, 'account');
        }
        const current = await catalog.read();
        if (current.status !== 'ready' || current.record.key !== 'configurations') return configurationUnavailable();
        return current.record.value.entries.find(entry => entry.service.pluginId === target.service.pluginId
            && entry.service.localId === target.service.localId && entry.modeId === target.modeId) ?? null;
    };
    const replace: Parameters<typeof createConnectedAccountConfigurationOwner>[0]['replace'] = async request => {
        const target = request.target;
        if (target.kind === 'attempt') return attemptConfigurations.replace({ ...request, target });
        if (target.kind === 'service') {
            const current = await catalog.read();
            if (current.status !== 'ready' || current.record.key !== 'configurations') return { status: 'unavailable' };
            const write = replaceConnectedServiceConfigurationCatalogV1({ catalog: current, target,
                expectedRevision: request.expectedRevision, values: request.replacement.values,
                secretRefs: request.replacement.secretRefs, secretValues: request.replacement.secretValues ?? {},
                createRevision: randomUUID });
            if (!write) return { status: 'conflict' };
            const result = await catalog.write(write);
            if (result.status !== 'updated' && result.status !== 'applied') return { status: 'conflict' };
            const record = write.record.value.entries.find(entry => entry.service.pluginId === target.service.pluginId
                && entry.service.localId === target.service.localId && entry.modeId === target.modeId);
            return record ? { status: 'committed', record } : { status: 'unavailable' };
        }
        const credential = request.scopeChange ? null : await persistence.readCredential(target.account);
        const credentialRevision = request.scopeChange?.credentialRevision
            ?? (credential?.revisionSemantics === 'revisioned' ? credential.credentialRevision : null);
        if (!credentialRevision) return { status: 'unavailable' };
        const response = await persistence.replaceConfiguration(QualifiedConnectedAccountConfigurationPatchV4Schema.parse({
            target: { kind: 'account', ref: target.account }, expectedConfigurationRevision: request.expectedRevision,
            expectedCredentialRevision: credentialRevision,
            ...(request.scopeChange ? { scopeChange: request.scopeChange.effect } : {}),
            replacementContentEnvelope: await persistence.content.seal('configuration', undefined, request.replacement),
        }));
        return response.configurationRevision === null ? { status: 'unavailable' }
            : { status: 'committed', record: { ...request.replacement, revision: response.configurationRevision } };
    };
    const secrets: Parameters<typeof createConnectedAccountConfigurationOwner>[0]['secrets'] = {
        admit: (references, options) => captureSavedSecretReferenceRevisionsInContext(account,
            { references, signal: options?.signal }).then(() => {}),
        has: async reference => (await readSavedSecretReferenceInContext(account, reference, registration.lifecycle.signal)).ok,
        read: async (reference, options) => {
            const result = await readSavedSecretReferenceInContext(account, reference, options?.signal);
            return result.ok ? result.value : null;
        },
    };
    let disposed = false;
    const configuration = createConnectedAccountConfigurationOwner({ read, replace,
        retainAttemptSecretsInMemory: usesBroker,
        async readPublicOAuthClient(request, options) {
            const snapshot = await getServerFeaturesSnapshot({ serverId: account.serverId,
                signal: options?.signal ?? registration.lifecycle.signal });
            return resolveConnectedAccountPublicOAuthClient({ ...request,
                clients: snapshot.status === 'ready' ? snapshot.features.capabilities.connectedServices.publicOAuthClients : undefined });
        },
        replaceForControl: request => replace({ ...request, replacement: { values: request.values,
            secretRefs: request.currentSecretRefs, secretValues: request.secretValues } }),
        destroyAttempt: attemptConfigurations.destroy,
        secrets,
        isRuntimeCurrent: () => !disposed && registration.lifecycle.isCurrent(),
    });
    const invoke: Parameters<typeof createConnectedAccountAuthenticationAttemptOwner>[0]['runtime']['invoke'] = async invocation => {
        const cancellation = mergeAbortSignals([registration.lifecycle.signal, invocation.signal]);
        const network = createPluginSurfaceAccountNetworkServices({ pluginId: input.declaration.service.pluginId,
            accountLifetime: lifetime, signal: cancellation.signal, isCurrent: registration.lifecycle.isCurrent });
        const register = network.registerRawForRedaction;
        try {
            const context = { ...invocation.context,
                plugin: { id: input.declaration.service.pluginId, version: pluginVersion },
                contribution: { id: input.declaration.service.localId,
                    qualifiedId: `${input.declaration.service.pluginId}/connectedAccountDescriptors/${input.declaration.service.localId}` },
                surface: 'ui' as const, invokedAtMs: Date.now(), signal: cancellation.signal,
                services: { http: network.http },
                configuration: { ...invocation.context.configuration, async getSecret(fieldId: string, options?: { signal?: AbortSignal }) {
                    const value = await invocation.context.configuration.getSecret(fieldId, options);
                    if (value !== null) register(value);
                    return value;
                } },
                attemptCredentials: {
                    async get(key: string, options?: { signal?: AbortSignal }) {
                        const value = await invocation.context.attemptCredentials.get(key, options);
                        if (value !== null) register(value);
                        return value;
                    },
                    set(key: string, value: string, options?: { signal?: AbortSignal }) {
                        register(value); return invocation.context.attemptCredentials.set(key, value, options);
                    },
                    delete: invocation.context.attemptCredentials.delete,
                },
            };
            return await invokeConnectedAccountAuthenticationRuntime({
                mode: input.selected.runtime.authentication.modes[invocation.admission.modeId],
                descriptor: invocation.admission.descriptor, operation: invocation.operation, context,
                signal: cancellation.signal, registerRawForRedaction: register,
                invokeCallback: async work => { cancellation.signal.throwIfAborted(); return await work(); },
                redactDiagnosticText: network.redactDiagnosticText,
            });
        } finally { network.dispose(); cancellation.dispose(); }
    };
    const attempts = createConnectedAccountAuthenticationAttemptOwner({
        createAttemptId: randomUUID, createAccountId: randomUUID,
        async createSavedSecretResourceId() {
            const { allocateSavedSecretResourceIdInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
            return allocateSavedSecretResourceIdInContext(account);
        },
        readSelectedSecrets: persistence.readSelectedSecrets, now: Date.now, accounts: persistence.accounts,
        async readHomeWebappUrl() {
            const snapshot = await getServerFeaturesSnapshot({ serverId: account.serverId, signal: registration.lifecycle.signal });
            return snapshot.status === 'ready' ? snapshot.features.capabilities.server?.webappUrl : undefined;
        },
        configuration, runtime: {
            async admit(request) {
                const descriptor = mode(request.modeId);
                const runtimeMode = input.selected.runtime.authentication.modes[request.modeId];
                if (!descriptor || !runtimeMode) throw new ConnectedAccountAuthenticationModeUnavailableError();
                if (binding.kind !== 'none' && binding.cloud && !usesBroker(request.modeId)
                    && (await persistence.content.resolveAccountMode()) === 'plain') {
                    // The same sign-in works once the Account is encrypted; the other causes of this code don't change with it.
                    return connectedAccountBrokerFailure('broker_signer_unavailable', { phase: 'connected_account.admission',
                        errorClass: 'Error', errorCode: 'account_encryption_required', httpStatus: null });
                }
                return { service: input.declaration.service, descriptor,
                    serviceName: resolvePluginLocalizedStringV2Text(input.declaration.descriptor.title),
                    authenticationModeCardinality: input.declaration.descriptor.authentication.modes.length === 1 ? 'single' : 'multiple',
                    occurrenceId: input.declaration.occurrenceId, sourceCustody: input.declaration.sourceCustody };
            },
            isCurrent: () => registration.lifecycle.isCurrent(), invoke,
        },
        ...(broker ? {
            async beginInstalledOAuth({ admission, ref, configuration: admitted, expectedCredentialRevision, expectedConfigurationRevision }) {
                const authorizeOrigin = hostedOAuthOrigin(admission.modeId);
                if (!authorizeOrigin) return null;
                return broker.begin({
                    ref, modeId: admission.modeId, authorizeOrigin, ...await brokerConfiguration(admission.modeId, admitted),
                    expectedCredentialRevision, expectedConfigurationRevision,
                    stagedAccountConfigurationContent: admitted.stagedAccountConfigurationContent,
                });
            },
        } : {}),
        oauth: transactions.oauth, deviceTransactions: transactions.device,
        attemptAddresses: transactions.address, settlement: {
            async settle(request, admitted) {
                const typed = enrollTyped(request.authenticationModeId);
                const readConfiguration = async () => admitted ? brokerConfiguration(request.authenticationModeId, admitted) : undefined;
                if (typed) return typed.saveTyped(request, await readConfiguration());
                return await broker?.settleReconnect(request, readConfiguration) ?? persistence.settlement.settle(request);
            },
            reconcile(request) {
                const typed = enrollTyped(request.authenticationModeId);
                if (typed) return typed.reconcileTyped(request);
                return broker?.reconcileReconnect(request) ?? persistence.settlement.reconcile(request);
            },
        },
    });
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        registration.lifecycle.signal.removeEventListener('abort', dispose);
        attempts.dispose(); configuration.dispose(); account.dispose();
    };
    registration.lifecycle.signal.addEventListener('abort', dispose, { once: true });
    if (registration.lifecycle.signal.aborted) dispose();
    const established = createUiConnectedAccountEstablishedMaterializer({ ...input, account, persistence,
        configuration: { read, secrets }, configurationOwner: configuration });
    return { attempts, configuration, ...established, dispose, async execute(command, signal, addressedRecord) {
        return executeConnectedAccountAuthenticationCommand({ attempts, command, signal,
            ...(addressedRecord ? { addressedRecord } : {}) });
    } };
}
