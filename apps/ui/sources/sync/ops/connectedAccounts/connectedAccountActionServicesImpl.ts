import { assertConnectedAccountPurposeTargetAuthorized, createConnectedAccountPurposePort, findConnectedAccountPurposeChoice,
    projectConnectedAccountHostAccessScopes,
    readConnectedAccountListLimit, readConnectedAccountPurposeBindingTarget, readDeclaredConnectedAccountActionSelection,
    type ConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ConnectedAccountsService, ConnectedAccountBindingSummary, ConnectedAccountRef,
    ConnectedAccountMaterialization } from '@happier-dev/plugin-sdk/connected-accounts';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ConnectedAccountMaterializationRequestSchema } from '@happier-dev/protocol/connect/connected-account-purposes';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { resolvePluginContributionHostAccessRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readConnectedAccountCatalogForMutationInContext } from '@/sync/api/account/apiConnectedAccountCatalog';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { resolveUiConnectedAccountAppRuntime } from './connectedAccountAppRuntime';
import { createUiConnectedAccountBroker } from './connectedAccountBroker';
import { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';
import { createUiConnectedAccountMetadataSource } from './connectedAccountFormOptions';
import type { UiConnectedAccountActionServicesInput } from './connectedAccountActionServices';

type PurposePort = ReturnType<typeof createConnectedAccountPurposePort<ConnectedAccountMaterialization>>;

export function createUiConnectedAccountActionServicesImpl(
    input: UiConnectedAccountActionServicesInput,
    captured: ConnectedAccountInvocationPurposeBinding | undefined,
): Required<Pick<ConnectedAccountsService, 'resolveSelection' | 'runBrokerOperation'>> & Pick<ConnectedAccountsService, 'getBinding' | 'materialize' | 'listAccounts' | 'materializeListedAccount'> {
    const unavailable = (): never => { throw new PluginError({ code: 'plugin_connected_account_binding_unavailable' }); };
    const teamUnavailable = (): never => {
        throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'target_unavailable' } });
    };
    const withBrokerFailure = async <T>(invoke: () => Promise<T>): Promise<T> => {
        try {
            return await invoke();
        } catch (error) {
            const failure = parseActionExecuteFailure(error);
            if (!failure) throw error;
            throw new PluginError({ code: failure.errorCode, message: failure.error,
                details: StrictJsonValueSchema.safeParse(failure.details).data, failureCause: failure.failureCause }, { cause: error });
        }
    };
    type TeamPermission = NonNullable<Awaited<ReturnType<NonNullable<ReturnType<typeof createUiConnectedAccountBroker>>['readPermission']>>>;
    const read = async <T>(purpose: string, options: Readonly<{
        signal?: AbortSignal; expectedAccount?: ConnectedAccountRef; publishOnInitialUse?: true;
    }>,
        invoke: (binding: Awaited<ReturnType<PurposePort['bind']>>, context: Readonly<{
            account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
            actionId: string;
            signal: AbortSignal;
        }>) => Promise<T>,
        invokeTeam?: (permission: TeamPermission, actionId: string) => Promise<T>,
        readUnselected?: (port: PurposePort, selection: Parameters<PurposePort['bind']>[0], actionId: string) => Promise<T | null>) => {
        const cancellation = mergeAbortSignals([input.signal, options.signal]);
        let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
        try {
            cancellation.signal.throwIfAborted();
            if (!input.isCurrent() || !input.accountLifetime.isCurrent() || captured && !captured.isCurrent()) return unavailable();
            const availability = readPluginAccountAvailability(input.accountLifetime.scope);
            const selected = availability.readCurrentAccountExecution(input.pluginId);
            if (selected.kind !== 'available' || selected.custodyId !== input.occurrenceId) return unavailable();
            const action = selected.manifest.contributes.actions?.find(candidate => candidate.id === input.actionId);
            const requests = action ? resolvePluginContributionHostAccessRequestsV2({ manifest: selected.manifest,
                pluginId: input.pluginId, contribution: { family: 'actions', localId: action.id }, requestIds: action.hostAccess ?? [] }) : [];
            const scope = projectConnectedAccountHostAccessScopes(input.pluginId, requests).find(candidate => candidate.purpose === purpose);
            if (!scope || !action) throw new PluginError({ code: 'plugin_connected_account_purpose_undeclared' });
            account = await captureLazyActionAccountContext(input.accountLifetime.scope.serverId, cancellation.signal);
            if (account.accountId !== input.accountLifetime.scope.accountId) return unavailable();
            const accountContext = account;
            const purposeRef = { consumer: { pluginId: input.pluginId, localId: action.id }, purpose };
            const readTeam = async (target: Parameters<NonNullable<ReturnType<typeof createUiConnectedAccountBroker>>['readPermission']>[0],
                deliveryMode: string) => {
                if (!invokeTeam || deliveryMode !== 'brokered') return teamUnavailable();
                const broker = createUiConnectedAccountBroker(accountContext, cancellation.signal);
                if (!broker) return teamUnavailable();
                const permission = await withBrokerFailure(() => broker.readPermission(target, options));
                if (!permission) return teamUnavailable();
                assertConnectedAccountPurposeTargetAuthorized({ kind: 'account', account: permission.account }, scope.serviceRefs);
                if (options.expectedAccount && !sameQualifiedConnectedAccountRef(options.expectedAccount, permission.account)) {
                    throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope' });
                }
                return invokeTeam(permission, action.id);
            };
            let purposeBindings = captured?.purposeBindings;
            if (!captured) {
                const mapping = action.connectedAccountPurposeBindings?.find(mapping => mapping.purpose === purpose);
                const selection = mapping
                    ? readDeclaredConnectedAccountActionSelection(input.actionInput, mapping, scope.serviceRefs, options.expectedAccount)
                    : { kind: 'inherit' as const };
                if (selection.kind === 'invalid') throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope' });
                if (selection.kind === 'team_resource') {
                    return await readTeam({ teamId: selection.teamId, resourceId: selection.selection.resourceId },
                        selection.selection.deliveryMode);
                }
                if (selection.kind === 'inherit') {
                    const catalog = await readConnectedAccountCatalogForMutationInContext(account, 'purposes', cancellation.signal);
                    if (catalog.status !== 'ready' || catalog.record.key !== 'purposes') return unavailable();
                    purposeBindings = catalog.record.value;
                } else {
                    purposeBindings = { v: 1, bindings: selection.kind === 'account' ? [{
                        purpose: { consumer: { pluginId: input.pluginId, localId: action.id }, purpose },
                        target: { kind: 'account', account: selection.account },
                    }] : [] };
                }
            }
            if (!purposeBindings) return unavailable();
            const team = findConnectedAccountPurposeChoice(purposeBindings.teamResourceSelections ?? [], purposeRef);
            if (team) {
                return await readTeam({ teamId: team.teamId, resourceId: team.selection.resourceId }, team.selection.deliveryMode);
            }
            const acquireRuntime = async (account: ConnectedAccountRef, signal: AbortSignal) => {
                const runtime = await resolveUiConnectedAccountAppRuntime(input.accountLifetime, account.service, signal);
                return runtime ? runtime.acquire() : unavailable();
            };
            const port = createConnectedAccountPurposePort({ ...createUiConnectedAccountMetadataSource(accountContext),
                async resolveConnectedAccountEndpoints(request) {
                    return (await acquireRuntime(request.account, request.signal)).readConfiguredEndpoints(request);
                },
                async materializeAccount(request) {
                    const runtime = await acquireRuntime(request.account, request.signal);
                    const retained = captured?.managedOperation?.credentialConfigurations?.find(entry =>
                        sameQualifiedConnectedAccountRef(entry.account, request.account));
                    return runtime.materialize({ ...request,
                        ...(retained === undefined ? {} : { expectedConfigurationRevision: retained.revision }),
                        registerRawForRedaction: input.registerRawForRedaction });
                },
            });
            const selection = { purpose: purposeRef, serviceRefs: scope.serviceRefs, purposeBindings,
                signal: cancellation.signal, ...(options.expectedAccount ? { expectedAccount: options.expectedAccount } : {}) };
            const unselected = readUnselected && await readUnselected(port, selection, action.id);
            if (unselected !== null && unselected !== undefined) return unselected;
            const binding = await port.bind(selection);
            return await invoke(binding, { account, actionId: action.id, signal: cancellation.signal });
        } finally { account?.dispose(); cancellation.dispose(); }
    };
    const readBinding = (purpose: string, options: Readonly<{ signal?: AbortSignal; observation?: true; expectedAccount?: ConnectedAccountRef }>) =>
                read(purpose, options.observation ? options : { ...options, publishOnInitialUse: true }, async ({ binding }): Promise<ConnectedAccountBindingSummary> => {
                    const profile = binding.observation.profiles.find(profile =>
                        sameQualifiedConnectedAccountRef(profile.ref, binding.account));
                    return { purpose, account: binding.account, service: binding.account.service,
                        target: { kind: binding.group ? 'group' : 'account', displayName: binding.displayName },
                        ...(profile?.secretLocation === 'broker' ? { secretLocation: 'broker' as const } : {}),
                        ...(options.observation ? {
                            ...(profile ? { credentialRevision: profile.credentialRevision,
                                configurationRevision: profile.configurationRevision } : {}),
                            ...(binding.group ? { group: binding.group } : {}),
                        } : {}),
                    };
                }, async ({ account }): Promise<ConnectedAccountBindingSummary> => ({
                    purpose, account, service: account.service, target: { kind: 'account', displayName: '' }, secretLocation: 'broker',
                }));
    return {
        async resolveSelection(purpose, options = {}) {
            try {
                return { credentialSource: 'connectedAccount', binding: await readBinding(purpose, options) };
            } catch (error) {
                const { code, details } = error instanceof PluginError ? error : { code: undefined, details: undefined };
                if (code !== 'plugin_connected_account_binding_unavailable') throw error;
                const reason = details && typeof details === 'object' ? Reflect.get(details, 'reasonCode') : undefined;
                if (reason === 'unselected') return { credentialSource: 'machineLogin' };
                // Without a reason the choices themselves could not be read; that says nothing about the account.
                if (reason === undefined) throw new PluginError({ code: 'plugin_connected_account_settings_unavailable', retryable: true });
                throw error;
            }
        },
        async getBinding(purpose, options = {}) {
            try {
                return await readBinding(purpose, { ...options,
                    ...(options.expectedAccount === undefined ? {} : { expectedAccount: QualifiedConnectedAccountRefSchema.parse(options.expectedAccount) }) });
            } catch (error) {
                if (error instanceof PluginError && error.code === 'plugin_connected_account_binding_unavailable') return null;
                throw error;
            }
        },
        async runBrokerOperation(request, options = {}) {
            const expectedAccount = QualifiedConnectedAccountRefSchema.parse(request.account);
            return read(request.purpose, { ...options, expectedAccount, publishOnInitialUse: true }, async ({ binding }, context) => {
                const { account, actionId, signal } = context;
                const persistence = createUiConnectedAccountCredentialPersistence(account, signal);
                const kept = await persistence.readBrokerCredential(binding.account);
                if (!kept) return { kind: 'local' } as const;
                const broker = createUiConnectedAccountBroker(account, signal);
                if (!broker) throw new PluginError({ code: 'broker_signer_unavailable' });
                const value = request.input;
                if (value === undefined) throw new PluginError({ code: 'unsupported_by_provider' });
                const result = await withBrokerFailure(() => broker.press(kept, {
                    actionId: formatQualifiedPluginActionId({ pluginId: input.pluginId, localId: actionId }),
                    operationId: request.operationId, input: value,
                }));
                return { kind: 'broker', result } as const;
            }, async (permission, actionId) => {
                const value = request.input;
                if (value === undefined) throw new PluginError({ code: 'unsupported_by_provider' });
                const result = await withBrokerFailure(() => permission.press({
                    actionId: formatQualifiedPluginActionId({ pluginId: input.pluginId, localId: actionId }),
                    operationId: request.operationId, input: value, sessionId: input.sessionId ?? null,
                }));
                return { kind: 'broker', result } as const;
            });
        },
        async materialize(purpose, request, options = {}) {
            if (options.nativeService) throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope' });
            const parsed = ConnectedAccountMaterializationRequestSchema.parse(request);
            return read(purpose, { ...options,
                ...(options.expectedAccount ? { expectedAccount: QualifiedConnectedAccountRefSchema.parse(options.expectedAccount) } : {}) },
                binding => binding.materialize(parsed));
        },
        async listAccounts(request, options = {}) {
            const limit = readConnectedAccountListLimit(request.limit);
            const page = limit === undefined ? {} : { limit };
            return read(request.purpose, options, binding => binding.listAccounts(page), undefined,
                async (port, selection, actionId) => {
                    // This Action discovers deployments before it has a repository or a source instance.
                    if (captured) return null;
                    const gitlab = await import('@happier-dev/plugins-scm-gitlab');
                    if (input.pluginId !== gitlab.manifest.id || actionId !== gitlab.GITLAB_TRIAGE_ACTION_IDS.listInstances
                        || request.purpose !== gitlab.GITLAB_CONNECTED_ACCOUNT_PURPOSE) return null;
                    // Discovery offers sources for the person's connected accounts even after one
                    // account was picked in Connect. Each configured source binds its own account.
                    const target = readConnectedAccountPurposeBindingTarget(selection.purposeBindings, selection.purpose);
                    const purposeBindings = target?.kind === 'account' ? { v: 1 as const, bindings: [] } : selection.purposeBindings;
                    return port.listUnselectedConfiguredAccounts({ ...selection, purposeBindings, ...page });
                });
        },
        async materializeListedAccount(request, options = {}) {
            const account = QualifiedConnectedAccountRefSchema.parse(request.account);
            const materialization = ConnectedAccountMaterializationRequestSchema.parse(request.materialization);
            return read(request.purpose, options, binding => binding.materializeListedAccount(account, materialization));
        },
    };
}
