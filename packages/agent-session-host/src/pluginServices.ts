import { randomUUID } from 'node:crypto';

import { COMPOSER_MEDIA_CONTENT_CAPABILITY_V1, PluginError, type PluginDiagnosticData, type PluginServiceId, type PluginServices } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type { EventsService } from '@happier-dev/plugin-sdk/events';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { FileSystemService } from '@happier-dev/plugin-sdk/fs';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { ApprovalQueueService, InteractionsService, PresentationService } from '@happier-dev/plugin-sdk/interactions';
import type { ManagedServiceSpec } from '@happier-dev/plugin-sdk/managed-services';
import type { McpService as PluginMcpService } from '@happier-dev/plugin-sdk/mcp';
import type { NotificationsService as PluginNotificationsService } from '@happier-dev/plugin-sdk/notifications';
import type { ResourcesService as PluginResourcesService } from '@happier-dev/plugin-sdk/resources';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import type { ScopedSettingsService, SettingsService } from '@happier-dev/plugin-sdk/settings';
import type { DaemonDatabaseStorageScope, StorageScopeService, StorageService } from '@happier-dev/plugin-sdk/storage';
import type { ComposerContentService, LoggerService as PluginLoggerService, TargetedContributionsService } from '@happier-dev/plugin-sdk';

export const PLUGIN_SERVICE_UNAVAILABLE_CODE = 'plugin_service_unavailable';
export const PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE = 'plugin_host_access_resource_not_selected';

export type PluginServiceUnavailableDiagnostic = Readonly<{
    code?: string;
    message?: string;
    requiredInvocationPlacement?: 'daemon' | 'runner';
}>;

export function unavailableMethod(
    serviceId: PluginServiceId,
    code: string = PLUGIN_SERVICE_UNAVAILABLE_CODE,
    diagnostic?: PluginServiceUnavailableDiagnostic,
): () => never {
    return (): never => {
        const message = diagnostic?.message ?? (code === PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE
            ? `Plugin service '${serviceId}' requires a selected host resource`
            : diagnostic?.requiredInvocationPlacement !== undefined
                ? `Plugin service '${serviceId}' requires a ${diagnostic.requiredInvocationPlacement} invocation host`
                : `Plugin service '${serviceId}' is unavailable in the current invocation host`);
        throw new PluginError({
            code,
            message,
            details: {
                serviceId,
                ...(diagnostic?.requiredInvocationPlacement === undefined
                    ? {}
                    : { requiredInvocationPlacement: diagnostic.requiredInvocationPlacement }),
            },
        });
    };
}

export function createUnavailableExternalSessionsAuthorService(
    code: string = PLUGIN_SERVICE_UNAVAILABLE_CODE,
    diagnostic?: PluginServiceUnavailableDiagnostic,
): PluginServices['sessions']['external'] {
    const fail = unavailableMethod('sessions', code, diagnostic);
    return Object.freeze({
        capabilities: async () =>
            createExternalSessionsUnavailableCapabilities(code),
        list: fail,
        closeList: fail,
        attach: fail,
        readTranscript: fail,
        followTranscript: async () => Object.freeze({
            status: 'unavailable' as const,
            code,
        }),
        takeover: fail,
    });
}

function storageScope(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): StorageScopeService {
    const fail = unavailableMethod('storage', code, diagnostic);
    return Object.freeze({ get: fail, set: fail, delete: fail, consistency: fail, list: fail, transaction: fail });
}

function daemonStorageScope(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): DaemonDatabaseStorageScope {
    const scope = storageScope(code, diagnostic);
    const fail = unavailableMethod('storage', code, diagnostic);
    return Object.freeze({
        ...scope,
        getMany: fail,
        database: fail,
    });
}

export function createExternalSessionsUnavailableCapabilities(
  code: string,
): Awaited<ReturnType<PluginServices['sessions']['external']['capabilities']>> {
  const unavailable = Object.freeze({
    status: 'unavailable' as const,
    code,
  });
  return Object.freeze({
    list: unavailable,
    attach: unavailable,
    takeover: unavailable,
    transcript: unavailable,
    follow: unavailable,
  });
}

type ManagedServiceUnavailableReason =
    | 'client_environment_unavailable'
    | 'connected_account_materialization_unavailable'
    | 'credential_file_materialization_unavailable'
    | 'credentials_changed'
    | 'declared_secret_resolver_unavailable'
    | 'declared_secret_unavailable'
    | 'deployment_native_observation_unavailable'
    | 'environment_control_admission_required'
    | 'environment_release_mismatch'
    | 'explicit_start_authority_unavailable'
    | 'explicit_start_endpoint_unavailable'
    | 'health_observation_unavailable'
    | 'http_health_requires_endpoint'
    | 'invocation_changed'
    | 'invocation_exec_owner_missing'
    | 'invocation_not_current'
    | 'invocation_scope_unavailable'
    | 'managed_launch_authorization_unavailable'
    | 'managed_service_owner_unavailable'
    | 'native_control_unsupported'
    | 'native_daemon_custody_required'
    | 'native_launch_authorization_unavailable'
    | 'native_lifecycle_unavailable'
    | 'native_log_follow_unsupported'
    | 'native_observation_invalid'
    | 'occurrence_owns_scope'
    | 'owner_retired'
    | 'project_admission_changed'
    | 'project_admission_not_current'
    | 'project_command_health_authorization_unavailable'
    | 'project_custody_inventory_incomplete'
    | 'project_custody_unavailable'
    | 'project_effect_identity_missing'
    | 'project_handle_unavailable'
    | 'project_launch_authorization_unavailable'
    | 'project_native_custody_unsettled'
    | 'project_service_not_started'
    | 'project_workspace_mismatch'
    | 'provider_authority_changed'
    | 'provider_endpoint_unavailable'
    | 'provider_invocation_unavailable'
    | 'readiness_unreported'
    | 'recovered_service_has_no_launch_authorization'
    | 'redaction_authority_unavailable'
    | 'redaction_scope_unavailable'
    | 'request_auth_not_current'
    | 'request_auth_unavailable'
    | 'request_unavailable'
    | 'response_body_invalid'
    | 'response_body_unavailable'
    | 'runner_launch_authorization_unavailable'
    | 'service_entry_unavailable'
    | 'service_handle_unavailable'
    | 'service_output_support_executable_missing'
    | 'session_runner_custody_required'
    | 'stop_unsupported'
    | 'stop_unverified';

/** Authored reasons travel through the existing Action cause. Only known service and plugin IDs accompany them. */
export function managedServiceUnavailable(
    reason: ManagedServiceUnavailableReason,
    message: string,
    { serviceId, pluginId, phase = 'managed_service.establishment', retryable }: Readonly<{
        serviceId?: string | undefined;
        pluginId?: string | undefined;
        phase?: string;
        retryable?: boolean;
    }> = {},
): PluginError {
    const code = 'plugin_managed_service_unavailable';
    return new PluginError({
        code,
        message,
        ...(retryable === undefined ? {} : { retryable }),
        ...(serviceId === undefined && pluginId === undefined ? {} : { details: {
            ...(serviceId === undefined ? {} : { serviceId }),
            ...(pluginId === undefined ? {} : { pluginId }),
        } }),
        failureCause: { phase, errorClass: 'Error', errorCode: code, httpStatus: null, nativeErrorReason: reason },
    });
}

export function createUnavailableManagedServices(): PluginServices['managedServices'] {
    const unavailable = async (): Promise<never> => {
        throw managedServiceUnavailable('managed_service_owner_unavailable', 'The canonical managed-service owner is unavailable');
    };
    return Object.freeze({
        dependencies: Object.freeze({
            status: unavailable,
            ensure: unavailable,
            update: unavailable,
            remove: unavailable,
        }),
        async supervise(spec: ManagedServiceSpec) {
            throw managedServiceUnavailable('managed_service_owner_unavailable', 'The canonical managed-service owner is unavailable',
                { serviceId: spec.id });
        },
        observeWorkload: async () => ({ kind: 'unavailable' as const, reason: 'admission_unavailable' as const }),
    });
}

export function throwUiError(
    code: string,
    message: string,
    diagnostic?: PluginDiagnosticData,
): never {
    throw new PluginError({
        code,
        message: diagnostic?.message ?? message,
        ...(diagnostic ? { diagnostics: [diagnostic] } : {}),
    });
}

export function createUnavailableInteractions(
    approvals?: ApprovalQueueService,
    createRequestId: () => string = randomUUID,
): InteractionsService {
    const fail = async (): Promise<never> => throwUiError(
        'plugin_interaction_unavailable',
        'Plugin interaction requires a bound current session with available host interaction services',
    );
    return Object.freeze({
        requestApproval: async () => Object.freeze({
            requestId: createRequestId(),
            kind: 'approval' as const,
            status: 'unavailable' as const,
        }),
        askQuestions: async () => Object.freeze({
            requestId: createRequestId(),
            kind: 'questions' as const,
            status: 'unavailable' as const,
        }),
        confirm: async () => Object.freeze({
            requestId: createRequestId(),
            kind: 'confirmation' as const,
            status: 'unavailable' as const,
        }),
        approvals: approvals ?? Object.freeze({ request: fail, get: fail, list: fail, watch: fail }),
    });
}

export function createUnavailablePresentation(): PresentationService {
    const fail = async (): Promise<never> => throwUiError(
        'plugin_ui_unavailable',
        'Plugin presentation requires a bound current session with available host presentation services',
    );
    return Object.freeze({
        present: fail,
        notify: fail,
        status: Object.freeze({ set: fail }),
        widget: Object.freeze({ set: fail }),
        composer: Object.freeze({ replace: fail }),
    });
}

/** Default implementations for SDK services that the current host does not supply. */
export const PLUGIN_SERVICE_DEFAULTS = Object.freeze({
    databaseEngines(): PluginServices['databaseEngines'] { return undefined; },
    localInference(): PluginServices['localInference'] { return undefined; },
    worktreeEnvironment(): PluginServices['worktreeEnvironment'] { return undefined; },
    deploymentDatabases(): PluginServices['deploymentDatabases'] { return undefined; },
    decideCanvasEditProposal(): undefined { return undefined; },
    reportAutomationReplyDelivered(): undefined { return undefined; },
    machineConnectorSecrets(): PluginServices['machineConnectorSecrets'] {
        return undefined;
    },
    backgroundServices(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['backgroundServices'] {
        return Object.freeze({ demand: unavailableMethod('backgroundServices', code, diagnostic) });
    },
    logger(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginLoggerService {
        const fail = unavailableMethod('logger', code, diagnostic);
        return Object.freeze({ debug: fail, info: fail, warn: fail, error: fail, diagnostic: fail });
    },
    storage(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): StorageService {
        return Object.freeze({
            ephemeral: storageScope(code, diagnostic),
            daemonSession: storageScope(code, diagnostic),
            daemon: daemonStorageScope(code, diagnostic),
        });
    },
    settings(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): SettingsService {
        const fail = unavailableMethod('settings', code, diagnostic);
        const reject = async () => fail();
        const scoped: ScopedSettingsService = Object.freeze({
            snapshot: reject,
            get: reject,
            set: reject,
            reset: reject,
            describe: fail,
            watch: fail,
        });
        return Object.freeze({ forScope: () => scoped });
    },
    secrets(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): SecretsService {
        const fail = unavailableMethod('secrets', code, diagnostic);
        return Object.freeze({ status: fail, get: fail, set: fail, delete: fail, saveShared: fail, readSavedSecret: fail });
    },
    events(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): EventsService {
        const fail = unavailableMethod('events', code, diagnostic);
        return Object.freeze({
            plugin: Object.freeze({ emit: fail, subscribe: fail }),
            host: Object.freeze({ subscribe: fail }),
        });
    },
    http: (code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): HttpService => Object.freeze({
        request: unavailableMethod('http', code, diagnostic),
        requestStream: unavailableMethod('http', code, diagnostic),
        prepareRead: unavailableMethod('http', code, diagnostic),
        openWebSocket: unavailableMethod('http', code, diagnostic),
    }),
    healthChecks(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['healthChecks'] {
        return Object.freeze({ read: unavailableMethod('healthChecks', code, diagnostic), setup: unavailableMethod('healthChecks', code, diagnostic),
            readSource: unavailableMethod('healthChecks', code, diagnostic), listKinds: unavailableMethod('healthChecks', code, diagnostic),
            manageHeartbeat: unavailableMethod('healthChecks', code, diagnostic) });
    },
    fs(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): FileSystemService {
        const fail = unavailableMethod('fs', code, diagnostic);
        return Object.freeze({ getPluginDataDirectory: fail, observeMachinePath: fail, prepareDownload: fail, readFile: fail, writeFile: fail, stat: fail, list: fail, remove: fail });
    },
    exec(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): ExecService {
        const fail = unavailableMethod('exec', code, diagnostic);
        return Object.freeze({
            agentCli: Object.freeze({ checkReadiness: fail }),
            systemTools: Object.freeze({ resolve: fail }),
            readEnvironment: fail,
            withSpawnAdmission: fail,
            prepareNativeSocketDirectory: fail,
            run: fail,
            spawn: fail,
            clients: Object.freeze({ spawn: fail, connectJsonRpc: fail }),
        });
    },
    providers(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['providers'] {
        const fail = unavailableMethod('providers', code, diagnostic);
        return Object.freeze({
            connections: Object.freeze({
                describe: fail,
                mutate: fail,
                bindingStatus: fail,
            }),
            catalog: Object.freeze({
                probe: fail,
                listModels: fail,
                setModelLoad: fail,
                projectModels: fail,
                mutateModelSettings: fail,
            }),
            usage: Object.freeze({ refresh: fail }),
            batch: Object.freeze({ run: fail }),
            migrations: Object.freeze({
                preview: fail,
                confirm: fail,
                confirmConflict: fail,
            }),
        });
    },
    deploymentSource(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['deploymentSource'] {
        return Object.freeze({ materialize: unavailableMethod('deploymentSource', code, diagnostic) });
    },
    deploymentExecEnv(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['deploymentExecEnv'] {
        return Object.freeze({ prepare: unavailableMethod('deploymentExecEnv', code, diagnostic) });
    },
    deploymentTelemetry(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['deploymentTelemetry'] {
        const fail = unavailableMethod('deploymentTelemetry', code, diagnostic);
        return Object.freeze({ readAssignments: fail, subscribeAssignmentsChanged: fail, exposeEndpoint: fail });
    },
    machineProvisioners(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['machineProvisioners'] {
        return Object.freeze({
            materializeNativeCredentialHeaders: async () => ({ ok: false as const, code: 'native_credential_binding_unavailable' as const }),
            establishSshHostTrust: unavailableMethod('machineProvisioners', code, diagnostic),
            waitForNativeObservation: unavailableMethod('machineProvisioners', code, diagnostic),
            materializeGuestHostCredential: unavailableMethod('machineProvisioners', code, diagnostic),
            materializeBootstrapCredential: unavailableMethod('machineProvisioners', code, diagnostic),
            withBootstrapCredentialFile: unavailableMethod('machineProvisioners', code, diagnostic),
        });
    },
    managedServices(_code?: string, _diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['managedServices'] {
        return createUnavailableManagedServices();
    },
    sessions(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['sessions'] {
        const fail = unavailableMethod('sessions', code, diagnostic);
        return Object.freeze({
            current: null,
            list: fail, get: fail, watch: fail,
            subagents: Object.freeze({ list: fail, get: fail, watch: fail }),
            external: createUnavailableExternalSessionsAuthorService(code, diagnostic),
        });
    },
    resources(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginResourcesService {
        const fail = unavailableMethod('resources', code, diagnostic);
        return Object.freeze({ describe: fail, read: fail, invokeDemand: fail, notifyDemands: fail, async watch() { return fail(); } });
    },
    mcp(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginMcpService {
        const fail = unavailableMethod('mcp', code, diagnostic);
        return Object.freeze({
            list: async () => fail(),
            connect: async () => fail(),
            discover: async () => fail(),
        });
    },
    notifications(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginNotificationsService {
        const fail = unavailableMethod('notifications', code, diagnostic);
        return Object.freeze({ send: fail, listChannels: fail, listCategories: fail, preferences: fail, watchPreferences: fail });
    },
    connectedAccounts(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): ConnectedAccountsService {
        const fail = unavailableMethod('connectedAccounts', code, diagnostic);
        return Object.freeze({
            getBinding: fail,
            resolveSelection: fail,
            requestSelection: fail,
            materialize: fail,
            listAccounts: fail,
            materializeListedAccount: fail,
            watch: fail,
        });
    },
    actions(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): ActionsService {
        const fail = unavailableMethod('actions', code, diagnostic);
        return Object.freeze({
            execute: fail,
            observe: fail,
            executeAdmittedTargetedOperation: fail,
            observeAdmittedTargetedOperation: fail,
            executeWithExecutionOrigin: fail,
            executeAdmittedTargetedOperationWithExecutionOrigin: fail,
        }) as ActionsService;
    },
    targetedContributions(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): TargetedContributionsService {
        const fail = unavailableMethod('targetedContributions', code, diagnostic);
        return Object.freeze({ observeForSelf: fail });
    },
    composerContent(code: string = PLUGIN_SERVICE_UNAVAILABLE_CODE, diagnostic?: PluginServiceUnavailableDiagnostic): ComposerContentService {
        const fail = unavailableMethod('composerContent', code, diagnostic);
        return Object.freeze({
            capabilities: () => Object.freeze({
                [COMPOSER_MEDIA_CONTENT_CAPABILITY_V1]: Object.freeze({
                    status: code === PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE
                        ? 'denied' as const
                        : 'unavailable' as const,
                    code,
                }),
            }),
            stageMedia: fail,
        });
    },
    homeMedia(): undefined { return undefined; },
    designBuilds(): undefined { return undefined; },
    growthPlacement(): undefined { return undefined; },
    interactions(): InteractionsService { return createUnavailableInteractions(); },
} satisfies {
    readonly [Id in PluginServiceId]: (code?: string, diagnostic?: PluginServiceUnavailableDiagnostic) => PluginServices[Id];
});

export function createUnavailablePluginServices(params?: Readonly<{
    deniedServiceIds?: readonly PluginServiceId[];
    unavailableDiagnostics?: Readonly<Partial<Record<PluginServiceId, PluginServiceUnavailableDiagnostic>>>;
    unavailableDiagnostic?: PluginServiceUnavailableDiagnostic;
    bindings?: Partial<Omit<PluginServices, 'availability'>>;
}>): PluginServices {
    const deniedServiceIds = new Set(params?.deniedServiceIds ?? []);
    const diagnosticFor = (id: PluginServiceId) => params?.unavailableDiagnostics?.[id] ?? params?.unavailableDiagnostic;
    const bindings = params?.bindings;
    const serviceIds = Object.keys(PLUGIN_SERVICE_DEFAULTS) as PluginServiceId[];
    const services = Object.fromEntries(serviceIds.map((id) => {
        const denied = deniedServiceIds.has(id);
        const diagnostic = diagnosticFor(id);
        return [id, denied
            ? PLUGIN_SERVICE_DEFAULTS[id](PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE)
            : bindings?.[id] ?? PLUGIN_SERVICE_DEFAULTS[id](diagnostic?.code, diagnostic)];
    })) as Omit<PluginServices, 'availability'>;
    return Object.freeze({
        availability: (id: PluginServiceId) => deniedServiceIds.has(id)
            ? Object.freeze({ status: 'denied' as const, code: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE })
            : bindings?.[id] !== undefined
                ? Object.freeze({ status: 'available' as const })
                : Object.freeze({ status: 'unavailable' as const, code: diagnosticFor(id)?.code ?? PLUGIN_SERVICE_UNAVAILABLE_CODE }),
        ...services,
    });
}
