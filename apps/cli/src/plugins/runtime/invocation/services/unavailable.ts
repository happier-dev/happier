import {
    COMPOSER_MEDIA_CONTENT_CAPABILITY_V1,
    PluginError,
} from '@happier-dev/plugin-sdk';
import { createManifestTargetedContributionsService } from '@happier-dev/cli-common/plugins/registration';
import { createDeploymentSourceMaterializationPort } from '@/deployments/targets/ownServer/exactCommitRelease';
import type { ManagedExecutableRef } from '@happier-dev/protocol';
import type {
    ActionsService } from '@happier-dev/plugin-sdk/actions';
import type {
    ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type {
    EventsService } from '@happier-dev/plugin-sdk/events';
import type {
    ExecService } from '@happier-dev/plugin-sdk/exec';
import type {
    HttpService } from '@happier-dev/plugin-sdk/http';
import type {
    FileSystemService } from '@happier-dev/plugin-sdk/fs';
import type {
    InteractionsService } from '@happier-dev/plugin-sdk/interactions';
import type {
    ComposerContentService,
    LoggerService as PluginLoggerService,
    PluginServiceId,
    PluginServices,
    TargetedContributionsService } from '@happier-dev/plugin-sdk';
import type {
    McpService as PluginMcpService } from '@happier-dev/plugin-sdk/mcp';
import type {
    NotificationsService as PluginNotificationsService } from '@happier-dev/plugin-sdk/notifications';
import type {
    ResourcesService as PluginResourcesService } from '@happier-dev/plugin-sdk/resources';
import type {
    SecretsService } from '@happier-dev/plugin-sdk/secrets';
import type {
    DaemonDatabaseStorageScope,
    StorageScopeService,
    StorageService,
} from '@happier-dev/plugin-sdk/storage';
import type { ScopedSettingsService, SettingsService } from '@happier-dev/plugin-sdk/settings';
import type { ExecSystemToolServiceV1 } from '@/plugins/runtime/exec/privateContract';
import type { PluginStorePaths } from '@/plugins/store/paths';
import type { HostRuntimeLimitMeasurementRecorder } from '@/agent/runtime/state/runtimeLimitMeasurement';
import { bindGrowthPlacement } from './growthPlacement';
import {
    createStablePluginStorageService,
    type StablePluginAccountStorageHost,
} from '@/plugins/runtime/context/storage';
import type { StablePluginDaemonDatabaseHost } from '@/plugins/runtime/context/daemonDatabase';
import type {
    DeclaredPluginSecretReadPort,
    StableDeclaredPluginSecretsHost,
} from '@/plugins/runtime/context/secrets';

import {
    createPluginInvocationHostEventsService,
    createPluginInvocationPluginEventsService,
    type PluginInvocationEventsHost,
} from './events';
import {
    createStablePluginExecService,
    type HostPluginExecExecutionKind,
} from './exec';
import { createPluginFileSystemService } from './filesystem';
import {
    createPluginInvocationLogger,
    type PluginInvocationLogSink,
    type PluginInvocationSecretRedactor,
} from './logger';
import {
    createUnavailableManagedServices,
    type ManagedServiceCredentialFileOwner,
    type ManagedProviderRuntimeInvocationBinding,
    type ManagedProviderRuntimeOperationBinding,
    type ManagedServicesInvocationOwner,
} from './managedServicesAdapter';
import type { StablePluginMcpHost } from './mcp';
import type { StablePluginNotificationsOwner } from './notifications';
import type { StablePluginResourcesOwner } from './resources';
import type { StablePluginSettingsHost } from './settings';
import { createStablePluginConnectedAccountsHost, type StablePluginConnectedAccountsHost } from './connectedAccounts';
import type { StableTargetedContributionsOwner } from './targetedContributions';
import type { StablePluginComposerContentOwner } from './composerContent';
import { createMachineProvisionersInvocationService } from './machineProvisioners';
import type { StablePluginHttpHost } from '../../fetch/service';
import {
    createInteractionTransientRequesterForInvocation,
    createPluginInteractionsService,
} from './interactions';
import type { StablePluginApprovalQueueOwner } from './approvalQueue';
import {
    createPluginInvocationActionsService,
    type InvokeContributedAction,
    type PluginActionsHostExecutor,
} from './actions';
import type {
    PluginFileSystemRoots,
    PluginInvocationServiceBinding,
    PluginInvocationServicesSeed,
    PluginProviderOperationsSource,
} from './types';
import {
    createExternalSessionsUnavailableCapabilities,
    type HostExternalSessionsAuthorService,
} from '@/session/external/privateContract';

export const PLUGIN_SERVICE_UNAVAILABLE_CODE = 'plugin_service_unavailable';
export const PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE = 'plugin_host_access_resource_not_selected';

export type PluginServiceUnavailableDiagnostic = Readonly<{
    code?: string;
    requiredInvocationPlacement?: 'daemon' | 'runner';
}>;

function unavailableMethod(
    serviceId: PluginServiceId,
    code: string = PLUGIN_SERVICE_UNAVAILABLE_CODE,
    diagnostic?: PluginServiceUnavailableDiagnostic,
): () => never {
    return (): never => {
        const message = code === PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE
            ? `Plugin service '${serviceId}' requires a selected host resource`
            : diagnostic?.requiredInvocationPlacement !== undefined
                    ? `Plugin service '${serviceId}' requires a ${diagnostic.requiredInvocationPlacement} invocation host`
                    : `Plugin service '${serviceId}' is unavailable in the current invocation host`;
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
): HostExternalSessionsAuthorService {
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

type PluginServiceDescriptorMap = {
    readonly [ServiceId in PluginServiceId]: Readonly<{
        id: ServiceId;
        publicProperty: ServiceId;
        /** Canonical invocation placement, when the host service is placement-bound. */
        requiredInvocationPlacement?: 'daemon' | 'runner';
        unavailableCode: typeof PLUGIN_SERVICE_UNAVAILABLE_CODE;
        deniedCode: typeof PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE;
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices[ServiceId];
        createAvailable(context: PluginInvocationServiceDescriptorContext): PluginServices[ServiceId] | null;
    }>;
};

export type PluginInvocationServicesFactoryParams = Readonly<{
    reportAutomationReplyDelivered?: Readonly<{ bind(signal: AbortSignal): NonNullable<PluginServices['reportAutomationReplyDelivered']> }>;
    deploymentTelemetry?: Readonly<{ bind(signal: AbortSignal): PluginServices['deploymentTelemetry'] }>;
    loggerSink: PluginInvocationLogSink;
    resolveLogger?: (seed: PluginInvocationServicesSeed) => PluginLoggerService;
    events?: PluginInvocationEventsHost;
    recordRuntimeLimitMeasurement?: HostRuntimeLimitMeasurementRecorder;
    filesystemRoots?: PluginFileSystemRoots;
    resolveFilesystemRoots?: (
        seed: PluginInvocationServicesSeed,
    ) => PluginFileSystemRoots | null;
    now?: () => number;
    exec?: Readonly<{
        agentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
        agentLaunchKind?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchKind;
        executionKind?: HostPluginExecExecutionKind;
        requesterIdentity?: Parameters<typeof createStablePluginExecService>[0]['requesterIdentity'];
        readSpawnFailureLimits?: import('@/processes/spawnFailure/classifySpawnFailure').SpawnFailureLimitsReader;
        posixProcessGroup?: Parameters<typeof createStablePluginExecService>[0]['posixProcessGroup'];
        resolveExecutable: (
            executable: Parameters<Parameters<typeof createStablePluginExecService>[0]['resolveExecutable']>[0],
            pluginId: string,
            context?: unknown,
        ) => ReturnType<Parameters<typeof createStablePluginExecService>[0]['resolveExecutable']>;
        resolvePath: Parameters<typeof createStablePluginExecService>[0]['resolvePath'];
        defaultCwd?: string;
        environment?: Readonly<Record<string, string>>;
        prepareAgentNativeLaunch?: import('./exec').HostAgentNativeLaunchPreparation;
        assertLaunchCurrent?: (signal: AbortSignal) => Promise<void>;
        agentCli?: Parameters<typeof createStablePluginExecService>[0]['agentCli'];
        systemTools?: ExecSystemToolServiceV1;
        systemToolsForPlugin?: (
            pluginId: string,
        ) => NonNullable<Parameters<typeof createStablePluginExecService>[0]['systemTools']>;
    }>;
    managedServices?: ManagedServicesInvocationOwner;
    managedServiceCredentialFiles?: ManagedServiceCredentialFileOwner;
    managedServiceDeclaredSecretReadPort?: Readonly<{
        bind(seed: PluginInvocationServicesSeed): DeclaredPluginSecretReadPort | null;
    }>;
    managedProviderRuntime?: ManagedProviderRuntimeOperationBinding;
    providers?: PluginProviderOperationsSource;
    notifications?: Pick<StablePluginNotificationsOwner, 'bind'>;
    mcp?: StablePluginMcpHost;
    sessions?: Readonly<{
        bind(
            seed: PluginInvocationServicesSeed,
            binding: PluginInvocationServiceBinding,
            interactions: InteractionsService,
            filesystemRoots?: PluginFileSystemRoots,
        ): PluginServices['sessions'];
    }>;
    resources?: StablePluginResourcesOwner;
    settings?: StablePluginSettingsHost;
    http?: StablePluginHttpHost;
    healthChecks?: Pick<ReturnType<typeof import('@/deployments/healthChecks/savedHealthChecks').createSavedHealthChecksHost>, 'bind'>;
    connectedAccounts?: StablePluginConnectedAccountsHost;
    approvals?: StablePluginApprovalQueueOwner;
    actionExecutor?: PluginActionsHostExecutor;
    invokeContributedAction?: InvokeContributedAction;
    targetedContributions?: StableTargetedContributionsOwner;
    composerContent?: StablePluginComposerContentOwner;
    storagePaths?: PluginStorePaths;
    resolveEphemeralStorageScope?(seed: PluginInvocationServicesSeed): import('@/plugins/runtime/context/storage').PluginStorageOwnerScope;
    daemonDatabase?: Pick<StablePluginDaemonDatabaseHost, 'bind'>;
    accountStorage?: StablePluginAccountStorageHost;
    secrets?: StableDeclaredPluginSecretsHost;
    secretRedactor?: PluginInvocationSecretRedactor;
}>;

/** One executable selection path for ordinary invocations and child-process placement. */
export async function resolvePluginInvocationExecutable(
    executable: ManagedExecutableRef,
    pluginId: string,
    exec: NonNullable<PluginInvocationServicesFactoryParams['exec']>,
    systemTools: ExecSystemToolServiceV1 | undefined,
    context?: unknown,
): Promise<import('./exec').ResolvedPluginExecutable> {
    const localToolId = executable.kind === 'systemTool'
        ? typeof executable.id === 'string' ? executable.id
            : executable.id.pluginId === pluginId ? executable.id.localId : null
        : null;
    if (systemTools && localToolId !== null) {
        const grant = await systemTools.resolve({ toolId: localToolId, purpose: 'Execute a plugin-declared system tool' });
        return {
            command: grant.launch.executablePath,
            ...(grant.launch.args ? { args: grant.launch.args } : {}),
            ...(grant.launch.env ? { env: grant.launch.env } : {}),
            ...(grant.allowedArguments ? { allowedArguments: grant.allowedArguments } : {}),
        };
    }
    return await exec.resolveExecutable(executable, pluginId, context);
}

type PluginInvocationServiceDescriptorContext = Readonly<{
    admittedSavedHealthCheck?: import('@happier-dev/protocol').ActionExecutorContext['admittedSavedHealthCheck'];
    seed: PluginInvocationServicesSeed;
    binding: PluginInvocationServiceBinding;
    params: PluginInvocationServicesFactoryParams;
    exec: ExecService;
    execAvailable: boolean;
    connectedAccounts: ConnectedAccountsService | null;
    managedProviderRuntime: ManagedProviderRuntimeOperationBinding | null;
    interactions: InteractionsService;
    fileSystem: ReturnType<typeof createPluginFileSystemService> | null;
    deploymentSource: PluginServices['deploymentSource'] | null;
    deploymentExecEnv: PluginServices['deploymentExecEnv'] | null;
}>;

/** Pair materialized handles and environment ports inside one admitted invocation. */
function createDeploymentInvocationServices(seed: PluginInvocationServicesSeed): Readonly<{
    deploymentSource: PluginServices['deploymentSource'] | null;
    deploymentExecEnv: PluginServices['deploymentExecEnv'] | null;
}> {
    const admission = seed.deploymentSource;
    if (!admission || !seed.retainCleanup) return { deploymentSource: null, deploymentExecEnv: null };
    const sourcePort = createDeploymentSourceMaterializationPort({ admit: admission.admit,
        onProgress: phase => phase === 'export' ? admission.onUploadPhase?.('source') : undefined, invocation: {
        identity: admission.identity, signal: seed.signal,
        assertCurrent() {
            if (seed.signal.aborted) throw new PluginError({ code: PLUGIN_SERVICE_UNAVAILABLE_CODE,
                message: 'Deployment source invocation has ended' });
        },
        retainCleanup: seed.retainCleanup,
    } });
    const environments = new WeakMap<Awaited<ReturnType<typeof sourcePort.materialize>>, PluginServices['deploymentExecEnv']>();
    return {
        deploymentSource: Object.freeze<PluginServices['deploymentSource']>({ async materialize(request, options) {
            const source = await sourcePort.materialize(request, options);
            await admission.onUploadPhase?.('build');
            if (admission.createExecEnv) environments.set(source, admission.createExecEnv(source, seed.signal, seed.retainCleanup!));
            return source;
        } }),
        deploymentExecEnv: admission.createExecEnv ? Object.freeze<PluginServices['deploymentExecEnv']>({ async prepare(request, options) {
            if (request.source === undefined) throw new PluginError({ code: 'unavailable',
                message: 'A deployment source from this invocation is required' });
            const environment = environments.get(request.source);
            if (!environment) throw new PluginError({ code: 'unavailable',
                message: 'A deployment source from this invocation is required' });
            const attachment = await environment.prepare(request, options);
            seed.retainCleanup!({ async dispose() { attachment.dispose(); } });
            return attachment;
        } }) : null,
    };
}

function createAvailablePluginFileSystemService(
    seed: PluginInvocationServicesSeed,
    params: PluginInvocationServicesFactoryParams,
): ReturnType<typeof createPluginFileSystemService> | null {
    const filesystemRoots = params.filesystemRoots
        ?? params.resolveFilesystemRoots?.(seed)
        ?? null;
    if (filesystemRoots === null) return null;
    return createPluginFileSystemService({
        roots: filesystemRoots,
        machineNative: params.exec?.executionKind === 'machine_native',
        signal: seed.signal,
        retirementSignal: seed.retirementSignal,
        isOccurrenceCurrent: seed.isOccurrenceCurrent,
    });
}

/**
 * Canonical host-private roster for the public invocation service surface.
 * Public-property projection, concrete and unavailable implementations, and
 * truthful availability are derived from this table so a service cannot drift
 * between independently maintained matrices.
 */
export const PLUGIN_SERVICE_DESCRIPTORS = Object.freeze({
    databaseEngines: {
        id: 'databaseEngines', publicProperty: 'databaseEngines', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(): PluginServices['databaseEngines'] { return undefined; },
        createAvailable({ seed }): PluginServices['databaseEngines'] | null { return seed.databaseEngines ?? null; },
    },
    localInference: {
        id: 'localInference', publicProperty: 'localInference', requiredInvocationPlacement: 'daemon',
        unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(): PluginServices['localInference'] { return undefined; },
        createAvailable({ seed }): PluginServices['localInference'] | null { return seed.localInference ?? null; },
    },
    worktreeEnvironment: {
        id: 'worktreeEnvironment', publicProperty: 'worktreeEnvironment', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(): PluginServices['worktreeEnvironment'] { return undefined; },
        createAvailable({ seed }): PluginServices['worktreeEnvironment'] | null { return seed.worktreeEnvironment ?? null; },
    },
    deploymentDatabases: {
        id: 'deploymentDatabases', publicProperty: 'deploymentDatabases', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(): PluginServices['deploymentDatabases'] { return undefined; },
        createAvailable({ seed }): PluginServices['deploymentDatabases'] | null { return seed.deploymentDatabases ?? null; },
    },
    reportAutomationReplyDelivered: {
        id: 'reportAutomationReplyDelivered', publicProperty: 'reportAutomationReplyDelivered', requiredInvocationPlacement: 'daemon',
        unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(): undefined { return undefined; },
        createAvailable({ seed, params }): PluginServices['reportAutomationReplyDelivered'] | null {
            return seed.surface === 'background' ? params.reportAutomationReplyDelivered?.bind(seed.signal) ?? null : null;
        },
    },
    machineConnectorSecrets: {
        id: 'machineConnectorSecrets', publicProperty: 'machineConnectorSecrets', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(): PluginServices['machineConnectorSecrets'] {
            return undefined;
        },
        createAvailable({ seed }): PluginServices['machineConnectorSecrets'] | null {
            return seed.machineConnectorSecrets ?? null;
        },
    },
    backgroundServices: {
        id: 'backgroundServices', publicProperty: 'backgroundServices', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['backgroundServices'] {
            return Object.freeze({ demand: unavailableMethod('backgroundServices', code, diagnostic) });
        },
        createAvailable({ seed, binding }): PluginServices['backgroundServices'] | null {
            if (!seed.demandBackgroundService) return null;
            const demandBackgroundService = seed.demandBackgroundService;
            const service: PluginServices['backgroundServices'] = { demand(localId, reason) {
                if (seed.signal.aborted || !seed.isOccurrenceCurrent()) {
                    throw new PluginError({ code: PLUGIN_SERVICE_UNAVAILABLE_CODE, message: 'Background service caller is no longer current' });
                }
                // An accepted background demand outlives its initiating Action;
                // the returned handle and the service occurrence own retirement.
                return demandBackgroundService(localId, reason);
            } };
            return Object.freeze(service);
        },
    },
    logger: {
        id: 'logger', publicProperty: 'logger', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginLoggerService {
            const fail = unavailableMethod('logger', code, diagnostic);
            return Object.freeze({ debug: fail, info: fail, warn: fail, error: fail, diagnostic: fail });
        },
        createAvailable({ seed, params }): PluginLoggerService {
            return params.resolveLogger?.(seed) ?? createPluginInvocationLogger({
                seed,
                sink: params.loggerSink,
                ...(params.secretRedactor ? { secretRedactor: params.secretRedactor } : {}),
                ...(params.now ? { now: params.now } : {}),
            });
        },
    },
    storage: {
        id: 'storage', publicProperty: 'storage', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): StorageService {
            return Object.freeze({
                ephemeral: storageScope(code, diagnostic),
                daemonSession: storageScope(code, diagnostic),
                daemon: daemonStorageScope(code, diagnostic),
            });
        },
        createAvailable({ seed, binding, params }): StorageService | null {
            if (params.storagePaths === undefined) return null;
            return createStablePluginStorageService({
                pluginId: seed.plugin.id,
                paths: params.storagePaths,
                ...(params.resolveEphemeralStorageScope
                    ? { ephemeralScope: params.resolveEphemeralStorageScope(seed) }
                    : {}),
                sessionId: seed.session?.id,
                occurrenceId: seed.occurrenceId,
                consumerId: seed.contribution.qualifiedId,
                signal: seed.signal,
                isOccurrenceCurrent: seed.isOccurrenceCurrent,
                ...(params.daemonDatabase ? { daemonDatabase: params.daemonDatabase } : {}),
                ...(binding.accountStorageCurrentness
                    ? { accountStorageCurrentness: binding.accountStorageCurrentness }
                    : {}),
                ...(params.accountStorage
                    ? {
                        accountStorage: params.accountStorage,
                        accountStorageRequester: {
                            accountId: seed.admittedRequesterAccountId,
                            approvalContext: seed.approvalContext,
                            externalActionContext: seed.externalActionContext,
                            sessionAccount: seed.requesterAccount,
                            agentCaller: seed.surface === 'agent' || seed.initiatingActionCaller?.kind === 'session',
                        },
                    }
                    : {}),
            });
        },
    },
    settings: {
        id: 'settings', publicProperty: 'settings', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): SettingsService {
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
        createAvailable({ seed, binding, params }): SettingsService | null {
            return params.settings?.bind(seed) ?? null;
        },
    },
    secrets: {
        id: 'secrets', publicProperty: 'secrets', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): SecretsService {
            const fail = unavailableMethod('secrets', code, diagnostic);
            return Object.freeze({ status: fail, get: fail, set: fail, delete: fail, saveShared: fail, readSavedSecret: fail });
        },
        createAvailable({ seed, params }): SecretsService | null {
            if (!params.secrets || !params.secretRedactor) return null;
            return params.secrets.bind({
                pluginId: seed.plugin.id,
                signal: seed.signal,
                isOccurrenceCurrent: seed.isOccurrenceCurrent,
                ...(seed.readDataRole ? { readDataRole: seed.readDataRole } : {}),
                ...(seed.sharedSaveAdmission ? { sharedSaveAdmission: seed.sharedSaveAdmission } : {}),
                registerRawForRedaction: (value) => params.secretRedactor!.registerRaw({
                    pluginId: seed.plugin.id,
                    occurrenceId: seed.occurrenceId,
                    correlationId: seed.correlationId,
                }, value),
            });
        },
    },
    events: {
        id: 'events', publicProperty: 'events', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): EventsService {
            const fail = unavailableMethod('events', code, diagnostic);
            return Object.freeze({
                plugin: Object.freeze({ emit: fail, subscribe: fail }),
                host: Object.freeze({ subscribe: fail }),
            });
        },
        createAvailable({ seed, params }): EventsService | null {
            if (!params.events) return null;
            return Object.freeze({
                plugin: createPluginInvocationPluginEventsService({ seed, ...params.events }),
                host: createPluginInvocationHostEventsService({ seed, ...params.events }),
            });
        },
    },
    http: {
        id: 'http', publicProperty: 'http', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable: (code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): HttpService => Object.freeze({
            request: unavailableMethod('http', code, diagnostic),
            requestStream: unavailableMethod('http', code, diagnostic),
            prepareRead: unavailableMethod('http', code, diagnostic),
            openWebSocket: unavailableMethod('http', code, diagnostic),
        }),
        createAvailable({ seed, binding, params }): HttpService | null {
            return params.http?.bind(seed, binding) ?? null;
        },
    },
    healthChecks: {
        id: 'healthChecks', publicProperty: 'healthChecks', requiredInvocationPlacement: 'daemon', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['healthChecks'] {
            return Object.freeze({ read: unavailableMethod('healthChecks', code, diagnostic), setup: unavailableMethod('healthChecks', code, diagnostic),
                readSource: unavailableMethod('healthChecks', code, diagnostic), listKinds: unavailableMethod('healthChecks', code, diagnostic),
                manageHeartbeat: unavailableMethod('healthChecks', code, diagnostic) });
        },
        createAvailable(context: PluginInvocationServiceDescriptorContext): PluginServices['healthChecks'] | null {
            if (!context.params.healthChecks) return null;
            const actions = PLUGIN_SERVICE_DESCRIPTORS.actions.createAvailable(context);
            const http = PLUGIN_SERVICE_DESCRIPTORS.http.createAvailable(context);
            return actions && http ? context.params.healthChecks.bind(context.seed, { actions, http,
                bindAdmittedActions: admittedSavedHealthCheck => PLUGIN_SERVICE_DESCRIPTORS.actions.createAvailable({ ...context, admittedSavedHealthCheck }),
            }) : null;
        },
    },
    fs: {
        id: 'fs', publicProperty: 'fs', requiredInvocationPlacement: 'daemon', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): FileSystemService {
            const fail = unavailableMethod('fs', code, diagnostic);
            return Object.freeze({ getPluginDataDirectory: fail, observeMachinePath: fail, prepareDownload: fail, readFile: fail, writeFile: fail, stat: fail, list: fail, remove: fail });
        },
        createAvailable({ fileSystem, seed }): FileSystemService | null {
            if (!fileSystem && !seed.fileDownload) return null;
            const base = fileSystem ?? PLUGIN_SERVICE_DESCRIPTORS.fs.createUnavailable();
            return Object.freeze({ ...base, async prepareDownload(input: Parameters<FileSystemService['prepareDownload']>[0],
                options?: Parameters<FileSystemService['prepareDownload']>[1]): ReturnType<FileSystemService['prepareDownload']> {
                const binding = seed.fileDownload;
                if (!binding || input.destination.destinationId !== binding.destinationId) return {
                    success: false, status: 'failed', errorCode: 'filesystem_transfer_custody_required',
                    error: 'An admitted file-writing Action and its exact destination are required.',
                };
                if (seed.signal.aborted || options?.signal?.aborted || !seed.isOccurrenceCurrent()) return {
                    success: false, status: 'cancelled', errorCode: 'cancelled', error: 'Download preparation cancelled.',
                };
                return await binding.publish(input, { retirementSignal: binding.retirementSignal,
                    operationAcceptance: binding.operationAcceptance,
                    operationOwnerUpdate: binding.operationOwnerUpdate,
                    isOccurrenceCurrent: seed.isOccurrenceCurrent,
                        signal: options?.signal ? AbortSignal.any([seed.signal, options.signal]) : seed.signal });
            } });
        },
    },
    exec: {
        id: 'exec', publicProperty: 'exec', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): ExecService {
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
        createAvailable({ binding, exec, execAvailable }): ExecService | null {
            return execAvailable ? exec : null;
        },
    },
    providers: {
        id: 'providers', publicProperty: 'providers', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['providers'] {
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
                migrations: Object.freeze({
                    preview: fail,
                    confirm: fail,
                    confirmConflict: fail,
                }),
            });
        },
        createAvailable({ seed, params }): PluginServices['providers'] | null {
            return params.providers?.bind({
                signal: seed.signal,
                isCurrent: seed.isOccurrenceCurrent,
            }) ?? null;
        },
    },
    deploymentSource: {
        id: 'deploymentSource', publicProperty: 'deploymentSource', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['deploymentSource'] {
            return Object.freeze({ materialize: unavailableMethod('deploymentSource', code, diagnostic) });
        },
        createAvailable({ deploymentSource }): PluginServices['deploymentSource'] | null { return deploymentSource; },
    },
    deploymentExecEnv: {
        id: 'deploymentExecEnv', publicProperty: 'deploymentExecEnv', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['deploymentExecEnv'] {
            return Object.freeze({ prepare: unavailableMethod('deploymentExecEnv', code, diagnostic) });
        },
        createAvailable({ deploymentExecEnv }): PluginServices['deploymentExecEnv'] | null { return deploymentExecEnv; },
    },
    deploymentTelemetry: {
        id: 'deploymentTelemetry', publicProperty: 'deploymentTelemetry', requiredInvocationPlacement: 'daemon',
        unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['deploymentTelemetry'] {
            const fail = unavailableMethod('deploymentTelemetry', code, diagnostic);
            return Object.freeze({ readAssignments: fail, subscribeAssignmentsChanged: fail, exposeEndpoint: fail });
        },
        createAvailable({ seed, params }): PluginServices['deploymentTelemetry'] | null {
            return params.deploymentTelemetry?.bind(seed.signal) ?? null;
        },
    },
    machineProvisioners: {
        id: 'machineProvisioners', publicProperty: 'machineProvisioners', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['machineProvisioners'] {
            return Object.freeze({
                materializeNativeCredentialHeaders: async () => ({ ok: false as const, code: 'native_credential_binding_unavailable' as const }),
                establishSshHostTrust: unavailableMethod('machineProvisioners', code, diagnostic),
                waitForNativeObservation: unavailableMethod('machineProvisioners', code, diagnostic),
                materializeGuestHostCredential: unavailableMethod('machineProvisioners', code, diagnostic),
                materializeBootstrapCredential: unavailableMethod('machineProvisioners', code, diagnostic),
                withBootstrapCredentialFile: unavailableMethod('machineProvisioners', code, diagnostic),
            });
        },
        createAvailable({ seed, params }): PluginServices['machineProvisioners'] | null {
            return createMachineProvisionersInvocationService({
                seed,
                credentialFiles: params.managedServiceCredentialFiles,
                ...(params.secretRedactor ? {
                    registerRawForRedaction: (value: string) => params.secretRedactor!.registerRaw({
                        pluginId: seed.plugin.id,
                        occurrenceId: seed.occurrenceId,
                        correlationId: seed.correlationId,
                    }, value),
                } : {}),
            });
        },
    },
    managedServices: {
        id: 'managedServices', publicProperty: 'managedServices', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(_code?: string, _diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['managedServices'] {
            return createUnavailableManagedServices();
        },
        createAvailable({ seed, binding, params, exec, connectedAccounts, managedProviderRuntime }): PluginServices['managedServices'] | null {
            return params.managedServices !== undefined
                && (managedProviderRuntime !== null || params.managedServices.isAvailable({
                    occurrenceId: seed.occurrenceId,
                    contributionQualifiedId: seed.contribution.qualifiedId,
                }))
                ? params.managedServices.bindWithExec?.(seed, exec, Object.freeze({
                    ...(seed.managedWorkloads ? { workloads: (async (request, options) => {
                        const result = await seed.managedWorkloads!(request, { signal: AbortSignal.any([
                            seed.signal, ...(options?.signal ? [options.signal] : []),
                        ]) });
                        if (result.kind === 'ready') seed.retainCleanup?.(result.workload);
                        return result;
                    }) satisfies PluginServices['managedServices']['observeWorkload'] } : {}),
                    connectedAccounts,
                    credentialFiles:
                        params.managedServiceCredentialFiles ?? null,
                    declaredSecretReadPort:
                        params.managedServiceDeclaredSecretReadPort?.bind(seed)
                        ?? null,
                    managedProvider: managedProviderRuntime
                        ? Object.freeze({
                            realm: managedProviderRuntime.realm,
                            providerLocalId:
                                managedProviderRuntime.providerLocalId,
                            ...(managedProviderRuntime.operationClaimId
                                === undefined
                                ? {}
                                : {
                                    operationClaimId:
                                        managedProviderRuntime
                                            .operationClaimId,
                                }),
                            isCurrent:
                                managedProviderRuntime.isCurrent,
                            ...(managedProviderRuntime.sharedGateway ? { sharedGateway: managedProviderRuntime.sharedGateway } : {}),
                            ...(managedProviderRuntime.isPhysicalOccurrenceCurrent
                                ? { isPhysicalOccurrenceCurrent: managedProviderRuntime.isPhysicalOccurrenceCurrent } : {}),
                        })
                        : null,
                    requestAuth:
                        managedProviderRuntime?.requestAuth ?? null,
                }))
                    ?? params.managedServices.bind(seed)
                : null;
        },
    },
    sessions: {
        id: 'sessions', publicProperty: 'sessions', requiredInvocationPlacement: 'daemon', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginServices['sessions'] {
            const fail = unavailableMethod('sessions', code, diagnostic);
            return Object.freeze({
                current: null,
                list: fail, get: fail, watch: fail,
                subagents: Object.freeze({ list: fail, get: fail, watch: fail }),
                external: createUnavailableExternalSessionsAuthorService(code, diagnostic),
            });
        },
        createAvailable({ seed, binding, params, interactions }): PluginServices['sessions'] | null {
            if (params.sessions === undefined) {
                return null;
            }
            const sessions = params.sessions.bind(
                seed,
                binding,
                interactions,
                params.filesystemRoots,
            );
            // The owner may carry host-only companions for Agent runtimes.
            // Rebuild the exact public service so none become author-visible
            // merely because structural typing accepted the richer object.
            return Object.freeze({
                current: sessions.current,
                list: sessions.list,
                get: sessions.get,
                watch: sessions.watch,
                subagents: sessions.subagents,
                external: sessions.external,
            });
        },
    },
    resources: {
        id: 'resources', publicProperty: 'resources', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginResourcesService {
            const fail = unavailableMethod('resources', code, diagnostic);
            return Object.freeze({ describe: fail, read: fail, invokeDemand: fail, notifyDemands: fail, async watch() { return fail(); } });
        },
        createAvailable({ seed, binding, params }): PluginResourcesService | null {
            if (
                params.resources === undefined
                || !params.resources.hasPlugin(seed.plugin.id)
            ) return null;
            return params.resources.bind({
                pluginId: seed.plugin.id,
                signal: seed.signal,
                isOccurrenceCurrent: seed.isOccurrenceCurrent,
                ...(seed.approvalContext?.runtimeAccountId && seed.occurrenceId ? { demandInvocation: {
                    accountId: seed.approvalContext.runtimeAccountId, occurrenceId: seed.occurrenceId,
                } } : {}),
            });
        },
    },
    mcp: {
        id: 'mcp', publicProperty: 'mcp', requiredInvocationPlacement: 'daemon', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginMcpService {
            const fail = unavailableMethod('mcp', code, diagnostic);
            return Object.freeze({
                list: async () => fail(),
                connect: async () => fail(),
                discover: async () => fail(),
            });
        },
        createAvailable({ seed, binding, params }): PluginMcpService | null {
            return params.mcp !== undefined
                ? params.mcp.bind(seed)
                : null;
        },
    },
    notifications: {
        id: 'notifications', publicProperty: 'notifications', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): PluginNotificationsService {
            const fail = unavailableMethod('notifications', code, diagnostic);
            return Object.freeze({ send: fail, listChannels: fail, listCategories: fail, preferences: fail, watchPreferences: fail });
        },
        createAvailable({ seed, binding, params }): PluginNotificationsService | null {
            return params.notifications !== undefined
                ? params.notifications.bind(seed)
                : null;
        },
    },
    connectedAccounts: {
        id: 'connectedAccounts', publicProperty: 'connectedAccounts', requiredInvocationPlacement: 'daemon', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): ConnectedAccountsService {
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
        createAvailable({ connectedAccounts }): ConnectedAccountsService | null {
            return connectedAccounts;
        },
    },
    actions: {
        id: 'actions', publicProperty: 'actions', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): ActionsService {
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
        createAvailable({ seed, params, admittedSavedHealthCheck }): ActionsService | null {
            if (params.invokeContributedAction === undefined) return null;
            const unavailable = PLUGIN_SERVICE_DESCRIPTORS.actions.createUnavailable();
            const actionRequestAttributionV1 = seed.actionRequestAttributionV1 ?? seed.approvalContext?.actionRequestAttributionV1;
            const actions = createPluginInvocationActionsService({
                seed: Object.freeze({
                    plugin: seed.plugin,
                    contribution: seed.contribution,
                    occurrenceId: seed.occurrenceId,
                    ...(seed.occurrenceId === undefined
                        ? {}
                        : { occurrenceId: seed.occurrenceId }),
                    ...(seed.sourceCustody === undefined
                        ? {}
                        : { sourceCustody: seed.sourceCustody }),
                    correlationId: seed.correlationId,
                    surface: seed.surface,
                    ...(seed.requestId === undefined ? {} : { requestId: seed.requestId }),
                    ...(seed.caller ? { caller: seed.caller } : {}),
                    ...(seed.initiatingActionCaller ? { initiatingActionCaller: seed.initiatingActionCaller } : {}),
                    ...(seed.startedBy ? { startedBy: seed.startedBy } : {}),
                    ...(seed.externalActionContext
                        ? { externalActionContext: seed.externalActionContext }
                        : {}),
                    ...(seed.approvalContext ? { approvalContext: seed.approvalContext } : {}),
                    admittedRequesterAccountId: seed.admittedRequesterAccountId,
                    ...(seed.requesterAccount ? { requesterAccount: seed.requesterAccount } : {}),
                    ...(seed.reviewedParent ? { reviewedParent: seed.reviewedParent } : {}),
                    ...(seed.reviewedParentByPress ? { reviewedParentByPress: seed.reviewedParentByPress } : {}),
                    ...(seed.currentIntentParent ? { currentIntentParent: seed.currentIntentParent } : {}),
                    ...(seed.presentUserIntent ? { presentUserIntent: seed.presentUserIntent } : {}),
                    ...(seed.finiteOperation ? { finiteOperation: seed.finiteOperation } : {}),
                    ...(seed.workflowActionContext ? { workflowActionContext: seed.workflowActionContext } : {}),
                    ...(seed.resolveCurrentPluginMaterializationRef
                        ? {
                            resolveCurrentPluginMaterializationRef:
                                seed.resolveCurrentPluginMaterializationRef,
                        }
                        : {}),
                    ...(seed.selectedActionInputCarrier
                        ? { selectedActionInputCarrier: seed.selectedActionInputCarrier }
                        : {}),
                    ...(seed.resolveCurrentPluginExecutionOrigin
                        ? { resolveCurrentPluginExecutionOrigin: seed.resolveCurrentPluginExecutionOrigin }
                        : {}),
                    ...(seed.isMountedCallerCurrent
                        ? { isMountedCallerCurrent: seed.isMountedCallerCurrent }
                        : {}),
                    ...(seed.resolveAccountSourceMachine ? { resolveAccountSourceMachine: seed.resolveAccountSourceMachine } : {}),
                    ...(seed.readCurrentTargetedDeclarations
                        ? { readCurrentTargetedDeclarations: seed.readCurrentTargetedDeclarations }
                        : {}),
                    ...(seed.session ? { session: seed.session } : {}),
                    ...(seed.sessionListAccess ? { sessionListAccess: seed.sessionListAccess } : {}),
                    // The Agent-placed Action path derives its caller permission mode and
                    // causal authority from this exact active-turn witness. Omitting it
                    // silently strips both and makes every Agent Action fail closed.
                    ...(seed.readActiveTurnAdmissionWitness
                        ? { readActiveTurnAdmissionWitness: seed.readActiveTurnAdmissionWitness }
                        : {}),
                    ...(actionRequestAttributionV1
                        ? { actionRequestAttributionV1 }
                        : {}),
                    signal: seed.signal,
                    ...(seed.retireReadObservation ? { retireReadObservation: seed.retireReadObservation } : {}),
                    isOccurrenceCurrent: seed.isOccurrenceCurrent,
                    ...(seed.readCurrentOccurrenceId ? { readCurrentOccurrenceId: seed.readCurrentOccurrenceId } : {}),
                    ...(seed.bypassActionInterception === true
                        ? { bypassActionInterception: true as const }
                        : {}),
                }),
                actionExecutor: params.actionExecutor ?? { execute: unavailableMethod('actions') },
                invokeContributedAction: params.invokeContributedAction,
                admittedSavedHealthCheck,
            });
            if (params.actionExecutor !== undefined) return actions;
            return Object.freeze({
                ...unavailable,
                executeAdmittedTargetedOperation: actions.executeAdmittedTargetedOperation,
                observeAdmittedTargetedOperation: actions.observeAdmittedTargetedOperation,
                executeAdmittedTargetedOperationWithExecutionOrigin: actions.executeAdmittedTargetedOperationWithExecutionOrigin,
            });
        },
    },
    targetedContributions: {
        id: 'targetedContributions', publicProperty: 'targetedContributions', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code?: string, diagnostic?: PluginServiceUnavailableDiagnostic): TargetedContributionsService {
            const fail = unavailableMethod('targetedContributions', code, diagnostic);
            return Object.freeze({ observeForSelf: fail });
        },
        createAvailable({ seed, params }): TargetedContributionsService | null {
            const owner = seed.readCurrentTargetedDeclarations ? createManifestTargetedContributionsService({
                readCurrentDeclarations: seed.readCurrentTargetedDeclarations,
                subscribeToCatalogChanges: () => () => {},
            }) : params.targetedContributions;
            return owner?.bind({
                pluginId: seed.plugin.id,
                signal: seed.signal,
                isCurrent: seed.isOccurrenceCurrent,
            }) ?? null;
        },
    },
    composerContent: {
        id: 'composerContent', publicProperty: 'composerContent', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(code: string = PLUGIN_SERVICE_UNAVAILABLE_CODE, diagnostic?: PluginServiceUnavailableDiagnostic): ComposerContentService {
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
        createAvailable({ seed, params, fileSystem }): ComposerContentService | null {
            return fileSystem ? params.composerContent?.bind({ seed, fileSystem }) ?? null : null;
        },
    },
    growthPlacement: {
        id: 'growthPlacement', publicProperty: 'growthPlacement', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(): undefined { return undefined; },
        createAvailable({ seed }): PluginServices['growthPlacement'] | null {
            return bindGrowthPlacement(seed) ?? null;
        },
    },
    interactions: {
        id: 'interactions', publicProperty: 'interactions', unavailableCode: PLUGIN_SERVICE_UNAVAILABLE_CODE, deniedCode: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
        createUnavailable(_code?: string): InteractionsService {
            const controller = new AbortController();
            return createPluginInteractionsService({
                currentSession: null,
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
            });
        },
        createAvailable({ interactions }): InteractionsService {
            return interactions;
        },
    },
} satisfies PluginServiceDescriptorMap);

export const PLUGIN_SERVICE_IDS = Object.freeze(
    Object.keys(PLUGIN_SERVICE_DESCRIPTORS) as PluginServiceId[],
);

export function createPluginInvocationServiceBinding(
    occurrenceId: string,
    id: string,
): PluginInvocationServiceBinding {
    return Object.freeze({
        kind: 'plugin_invocation_service_binding_v1',
        id,
        occurrenceId,
    });
}

export function createUnavailablePluginServices(params?: Readonly<{
    deniedServiceIds?: readonly PluginServiceId[];
    unavailableDiagnostics?: Readonly<Partial<Record<PluginServiceId, PluginServiceUnavailableDiagnostic>>>;
}>): PluginServices {
    const deniedServiceIds = new Set(params?.deniedServiceIds ?? []);
    const unavailableDiagnostics: Readonly<Partial<Record<PluginServiceId, PluginServiceUnavailableDiagnostic>>> =
        params?.unavailableDiagnostics ?? Object.freeze({});
    const services = Object.fromEntries(PLUGIN_SERVICE_IDS.map((serviceId) => [
        PLUGIN_SERVICE_DESCRIPTORS[serviceId].publicProperty,
        PLUGIN_SERVICE_DESCRIPTORS[serviceId].createUnavailable(
            deniedServiceIds.has(serviceId)
                ? PLUGIN_SERVICE_DESCRIPTORS[serviceId].deniedCode
                : unavailableDiagnostics[serviceId]?.code,
            deniedServiceIds.has(serviceId) ? undefined : unavailableDiagnostics[serviceId],
        ),
    ])) as Omit<PluginServices, 'availability'>;
    return Object.freeze({
        availability: (serviceId: PluginServiceId) => deniedServiceIds.has(serviceId)
            ? Object.freeze({
                status: 'denied' as const,
                code: PLUGIN_SERVICE_RESOURCE_NOT_SELECTED_CODE,
            })
            : Object.freeze({
                status: 'unavailable' as const,
                code: unavailableDiagnostics[serviceId]?.code
                    ?? PLUGIN_SERVICE_UNAVAILABLE_CODE,
            }),
        ...services,
    });
}

export function createPluginInvocationServicesFromDescriptors(
    seed: PluginInvocationServicesSeed,
    binding: PluginInvocationServiceBinding,
    params: PluginInvocationServicesFactoryParams,
): PluginServices {
    if (binding.occurrenceId !== seed.occurrenceId) {
        throw new Error('Plugin invocation service binding occurrence does not match the invocation context');
    }
    const configuredManagedProvider = params.managedProviderRuntime;
    const managedProviderRuntime = configuredManagedProvider
        && configuredManagedProvider.realm === 'managedProviderStart'
        && configuredManagedProvider.providerLocalId.trim().length > 0
        && seed.contribution.qualifiedId
            === `${seed.plugin.id}/providers/${configuredManagedProvider.providerLocalId}`
        ? Object.freeze({
            realm: 'managedProviderStart' as const,
            providerLocalId: configuredManagedProvider.providerLocalId,
            ...(configuredManagedProvider.sharedGateway ? { sharedGateway: configuredManagedProvider.sharedGateway } : {}),
            ...(configuredManagedProvider.isPhysicalOccurrenceCurrent
                ? { isPhysicalOccurrenceCurrent: configuredManagedProvider.isPhysicalOccurrenceCurrent } : {}),
            ...(configuredManagedProvider.operationClaimId === undefined
                ? {}
                : {
                    operationClaimId:
                        configuredManagedProvider.operationClaimId,
                }),
            requestAuth: configuredManagedProvider.requestAuth
                ? Object.freeze({
                    ...configuredManagedProvider.requestAuth,
                    isCurrent: () => (
                        seed.isOccurrenceCurrent()
                        && configuredManagedProvider.isCurrent()
                        && configuredManagedProvider.requestAuth!.isCurrent()
                    ),
                })
                : null,
            isCurrent: () => (
                seed.isOccurrenceCurrent()
                && configuredManagedProvider.isCurrent()
            ),
        }) satisfies ManagedProviderRuntimeOperationBinding
        : null;
    const execAvailable = params.exec !== undefined;
    const systemTools = execAvailable
        ? params.exec?.systemTools ?? params.exec?.systemToolsForPlugin?.(seed.plugin.id)
        : undefined;
    const exec = execAvailable
        ? createStablePluginExecService({
            ...(params.exec?.agentIsolation ? { agentIsolation: params.exec.agentIsolation } : {}),
            ...(params.exec?.agentLaunchKind ? { agentLaunchKind: params.exec.agentLaunchKind } : {}),
            ...(params.exec?.executionKind ? { executionKind: params.exec.executionKind } : {}),
            ...(params.exec?.requesterIdentity ? { requesterIdentity: params.exec.requesterIdentity } : {}),
            readSpawnFailureLimits: params.exec?.readSpawnFailureLimits,
            ...(params.exec?.posixProcessGroup ? { posixProcessGroup: params.exec.posixProcessGroup } : {}),
            ...(seed.processOwner ? { processOwner: seed.processOwner }
                : seed.session ? { processOwner: { kind: 'session', sessionId: seed.session.id } } : {}),
            signal: seed.signal,
            retirementSignal: seed.retirementSignal,
            isOccurrenceCurrent: seed.isOccurrenceCurrent,
            ...(binding.execOutputObserver ? { observeProcessOutput: binding.execOutputObserver } : {}),
            ...(binding.execChannelInput ? { bindProcessInput: binding.execChannelInput } : {}),
            ...(binding.execInvocationTimeoutMs === undefined ? {} : { invocationTimeoutMs: binding.execInvocationTimeoutMs }),
            async resolveExecutable(executable) {
                return await resolvePluginInvocationExecutable(
                    executable,
                    seed.plugin.id,
                    params.exec!,
                    systemTools,
                    managedProviderRuntime
                        ? Object.freeze({
                            kind: 'managedProviderRuntime' as const,
                            pluginId: seed.plugin.id,
                            providerLocalId: managedProviderRuntime.providerLocalId,
                            contributionQualifiedId: seed.contribution.qualifiedId,
                            occurrenceId: seed.occurrenceId,
                            isCurrent: managedProviderRuntime.isCurrent,
                        })
                        : undefined,
                );
            },
            ...(managedProviderRuntime?.isPhysicalOccurrenceCurrent ? {
                resolveManagedExecutable: (executable: ManagedExecutableRef, isCurrent: () => boolean) => params.exec!.resolveExecutable(
                    executable, seed.plugin.id, Object.freeze({
                        kind: 'managedProviderRuntime' as const,
                        pluginId: seed.plugin.id,
                        providerLocalId: managedProviderRuntime.providerLocalId,
                        contributionQualifiedId: seed.contribution.qualifiedId,
                        occurrenceId: seed.occurrenceId,
                        isCurrent,
                    }),
                ),
            } : {}),
            resolvePath: params.exec!.resolvePath,
            ...(params.exec!.defaultCwd ? { defaultCwd: params.exec!.defaultCwd } : {}),
            ...(params.exec!.agentCli ? { agentCli: params.exec!.agentCli } : {}),
            ...(systemTools ? { systemTools } : {}),
            ...(params.exec!.environment ? { environment: params.exec!.environment } : {}),
            ...(params.exec!.prepareAgentNativeLaunch ? { prepareAgentNativeLaunch: params.exec!.prepareAgentNativeLaunch } : {}),
            ...(params.exec!.assertLaunchCurrent ? { assertLaunchCurrent: params.exec!.assertLaunchCurrent } : {}),
            ...(params.recordRuntimeLimitMeasurement
                ? { recordRuntimeLimitMeasurement: params.recordRuntimeLimitMeasurement }
                : {}),
        })
        : PLUGIN_SERVICE_DESCRIPTORS.exec.createUnavailable();
    const connectedAccountsHost = binding.connectedAccountsOwner
        ? createStablePluginConnectedAccountsHost(binding.connectedAccountsOwner, {
            registerRawForRedaction: (current, value) => params.secretRedactor?.registerRaw({
                pluginId: current.plugin.id, occurrenceId: current.occurrenceId, correlationId: current.correlationId,
            }, value),
            registerExactForRedaction: (current, value) => params.secretRedactor?.registerExact({
                pluginId: current.plugin.id, occurrenceId: current.occurrenceId, correlationId: current.correlationId,
            }, value),
        }) : params.connectedAccounts;
    const connectedAccounts =
        connectedAccountsHost !== undefined
            ? connectedAccountsHost.bind(
                seed,
                binding.connectedAccountScopes ?? [],
                binding.exactPurposeBindingSubjectId
                    ? { exactPurposeBindingSubjectId: binding.exactPurposeBindingSubjectId }
                    : undefined,
            )
            : null;
    const interactions = createPluginInteractionsService({
        currentSession: seed.currentSession ?? null,
        ...(seed.reviewedParent ? { reviewedParent: seed.reviewedParent } : {}),
        signal: seed.signal,
        isOccurrenceCurrent: seed.isOccurrenceCurrent,
        ...(seed.readActiveTurnAdmissionWitness
            ? { readActiveTurnAdmissionWitness: seed.readActiveTurnAdmissionWitness }
            : {}),
        ...(seed.currentSession
            ? { requester: createInteractionTransientRequesterForInvocation(seed) }
            : {}),
        permissionOwner: Object.freeze({
            kind: 'plugin',
            pluginId: seed.plugin.id,
            runtimeId: seed.contribution.qualifiedId,
        }),
        ...(params.approvals ? { approvals: params.approvals.bind(seed) } : {}),
    });
    const deployment = createDeploymentInvocationServices(seed);
    const fileSystem = createAvailablePluginFileSystemService(seed, params);
    const context: PluginInvocationServiceDescriptorContext = Object.freeze({
        seed,
        binding,
        params,
        exec,
        execAvailable,
        connectedAccounts,
        managedProviderRuntime,
        interactions,
        fileSystem,
        ...deployment,
    });
    const available = new Map<PluginServiceId, PluginServices[PluginServiceId]>();
    for (const serviceId of PLUGIN_SERVICE_IDS) {
        const service = PLUGIN_SERVICE_DESCRIPTORS[serviceId].createAvailable(context);
        if (service !== null) available.set(serviceId, service);
    }
    const services = Object.fromEntries(PLUGIN_SERVICE_IDS.map((serviceId) => {
        const descriptor = PLUGIN_SERVICE_DESCRIPTORS[serviceId];
        return [
            descriptor.publicProperty,
            available.get(serviceId) ?? descriptor.createUnavailable(),
        ];
    })) as Omit<PluginServices, 'availability'>;
    return Object.freeze({
        availability: (serviceId: PluginServiceId) => {
            if (available.has(serviceId)) return Object.freeze({ status: 'available' as const });
            return Object.freeze({
                    status: 'unavailable' as const,
                    code: PLUGIN_SERVICE_UNAVAILABLE_CODE,
                });
        },
        ...services,
    });
}
