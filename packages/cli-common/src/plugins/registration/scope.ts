import type { Disposable, JsonValue } from './contracts.js';
import type { PluginContributionRegistrationRight } from '@happier-dev/protocol';
import { PluginAgentExternalSessionLinkDataSchema } from '@happier-dev/protocol/plugins/contributions/agentExternalSessions';
import { PluginAgentAcpTransportSchema } from '@happier-dev/protocol/plugins/contributions/agentAcpTransport';
import { PluginContributionLocalIdSchema } from '@happier-dev/protocol/plugins/contribution-identity';
import { PROJECT_NATIVE_ADAPTER_ROLES_V1 } from '@happier-dev/protocol/plugins/contributions/projectNativeAdapters';
import { normalizeWorkItemsRuntime } from './staticRegistrationSnapshots.js';
import { snapshotConnectedAccountRuntime } from './connectedAccountSnapshots.js';
import { withPluginActionReadObserver } from './actionInputParser.js';
import { captureAgentExternalSessionHooks } from './externalSessionHooks.js';
import { validateAgentExternalSessionTakeoverContribution } from './externalSessionTakeover.js';
import { captureRegistrationMethods, requireStaticRegistrationObject } from './staticCapture.js';

export type PluginRegistrationFamily = (typeof REGISTRATION_FAMILY)[keyof typeof REGISTRATION_FAMILY];
export type PluginRuntimeRegistration = Readonly<{ family: PluginRegistrationFamily; localId: string; value: unknown }>;
export type PluginAgentRuntimeRegistration = Readonly<Record<string, unknown>>;

export type PluginRegistrationRight = PluginContributionRegistrationRight;

export type PluginRegistrationScopeTarget =
    | Readonly<{ realm: 'daemon' }>
    | Readonly<{ realm: 'account'; artifactId: string; exportName: string }>
    | Readonly<{
        realm: 'client';
        artifactId: string;
        exportName: string;
        platform: 'web' | 'ios' | 'android';
    }>;

type StagedAgentRuntimeRegistration = Readonly<Record<string, unknown>>;

const agentCallbackCaptures = {
    terminal: (value: unknown) => captureRegistrationMethods(value, 'Agent terminal', ['resolveLaunch']),
    externalSessions: (value: unknown) => {
        const label = 'Agent External Sessions';
        const receiver = requireStaticRegistrationObject(value, label);
        const methods = captureRegistrationMethods(receiver, label, [
            'resolveSource', 'listCandidates', 'resolveLinkIdentity', 'resolveLinkedIdentity', 'pageTranscript', 'readAfterTranscript',
        ], [
            'resolveManagedEndpointService', 'readAccounting', 'hydrateCandidates',
            'materializeTranscriptMedia', 'resolveNativeImportSource',
        ]);
        const nativeImport = Reflect.get(receiver, 'nativeImport');
        if (nativeImport !== undefined) {
            Object.assign(methods, {
                nativeImport: Object.freeze(captureRegistrationMethods(
                    nativeImport, `${label}.nativeImport`, ['importSession'],
                )),
            });
        }
        const acp = Reflect.get(receiver, 'acpHistory');
        const acpLabel = `${label}.acpHistory`;
        if (acp !== undefined) {
            const declaration = requireStaticRegistrationObject(acp, acpLabel);
            const sourceKind = Reflect.get(declaration, 'sourceKind');
            if (typeof sourceKind !== 'string' || !sourceKind || sourceKind !== sourceKind.trim()) {
                throw new TypeError(`${acpLabel}.sourceKind is invalid`);
            }
            const transport = PluginAgentAcpTransportSchema.parse(Reflect.get(declaration, 'transport'));
            const metadata = Reflect.get(declaration, 'requestMetadata');
            const emptyConfigDirectoryEnvKey = Reflect.get(declaration, 'emptyConfigDirectoryEnvKey');
            if (emptyConfigDirectoryEnvKey !== undefined && (
                transport.kind !== 'stdio' || typeof emptyConfigDirectoryEnvKey !== 'string'
                || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(emptyConfigDirectoryEnvKey)
            )) {
                throw new TypeError(`${acpLabel}.emptyConfigDirectoryEnvKey is invalid`);
            }
            Object.assign(methods, {
                acpHistory: Object.freeze({
                    sourceKind,
                    transport,
                    ...captureRegistrationMethods(declaration, acpLabel, ['acceptsListedSession']),
                    ...(metadata !== undefined && { requestMetadata: PluginAgentExternalSessionLinkDataSchema.parse(metadata) }),
                    ...(emptyConfigDirectoryEnvKey !== undefined && { emptyConfigDirectoryEnvKey }),
                }),
            });
        }
        const history = Reflect.get(receiver, 'localHistory');
        if (history === undefined) return methods;
        const historyLabel = `${label}.localHistory`;
        const historyReceiver = requireStaticRegistrationObject(history, historyLabel);
        const storage = Reflect.get(historyReceiver, 'storage');
        if (storage !== 'files' && storage !== 'database') throw new TypeError(`${historyLabel}.storage is invalid`);
        const retention = Reflect.get(historyReceiver, 'retention');
        return {
            ...methods,
            localHistory: Object.freeze({
                storage,
                ...captureRegistrationMethods(historyReceiver, historyLabel, ['describeLogs'], ['storageForSource', 'resolveRoots', 'findCandidates', 'keep', 'remove']),
                ...(retention !== undefined && { retention: Object.freeze(captureRegistrationMethods(retention, `${historyLabel}.retention`, ['read', 'write'])) }),
            }),
        };
    },
    externalSessionObservation: (value: unknown) => captureRegistrationMethods(value, 'Agent External Session observation', [
        'describeResource', 'observeResource', 'reconcileResource',
    ]),
    externalSessionHooks: captureAgentExternalSessionHooks,
    externalSessionTakeover: validateAgentExternalSessionTakeoverContribution,
};

type StagedProviderRuntimeRegistration = Readonly<Record<string, unknown>>;

export type PluginRegistrationScopeParams = Readonly<{
    pluginId: string;
    target: PluginRegistrationScopeTarget;
    rights: readonly PluginRegistrationRight[];
    assertAvailable?(): void;
    onFailure?(message: string): void;
}>;

export type PluginRegistrationScope<TApi, TRegistration = PluginRuntimeRegistration> = Readonly<{
    api: TApi;
    commit(): readonly TRegistration[];
    registrations(): readonly TRegistration[];
    dispose(): Promise<void>;
}>;

type PluginDaemonRegistrationScopeTarget = Extract<
    PluginRegistrationScopeTarget,
    Readonly<{ realm: 'daemon' }>
>;

type PluginClientRegistrationScopeTarget = Extract<
    PluginRegistrationScopeTarget,
    Readonly<{ realm: 'client' }>
>;

type RegistrationState = 'staging' | 'committing' | 'committed' | 'disposed' | 'failed';

const REGISTRATION_FAMILY = Object.freeze({
    actions: 'actions',
    agents: 'agents',
    hooks: 'hooks',
    events: 'events',
    notifications: 'notificationChannels',
    connectedAccounts: 'connectedAccountDescriptors',
    providers: 'providers',
    scmHostingProviders: 'scmHostingProviders',
    scmBackends: 'scmBackends',
    mcpServers: 'mcp.servers',
    mcpDiscoverySources: 'mcp.discoverySources',
    interceptors: 'requestInterceptors',
    voiceProviders: 'voiceProviders',
    backgroundServices: 'backgroundServices',
    captureSources: 'captureSources',
    secretSources: 'secretSources',
    projectNativeAdapters: 'projectNativeAdapters',
    deploymentTargets: 'deploymentTargets',
    devicePools: 'devicePools',
    databaseEngines: 'databaseEngines',
    serviceLaunchEnvironments: 'serviceLaunchEnvironments',
    dragSources: 'dragSources',
    workItems: 'workItems',
    dropTargets: 'dropTargets',
    dynamicResources: 'resources',
    composerReferences: 'composerReferences',
    composerAttachments: 'composerAttachments',
} as const);

function registrationKey(family: string, localId: string): string {
    return `${family}\u0000${localId}`;
}

function freezeRegistration<TFamily extends PluginRegistrationFamily>(family: TFamily, localId: string, value: unknown) {
    return Object.freeze({ family, localId, value });
}

/** One atomic registration map for manifest-declared identities and families. */
export function createPluginRegistrationScope(
    params: PluginRegistrationScopeParams,
) {
    const rightsByKey = new Map<string, PluginRegistrationRight>();
    for (const right of params.rights) {
        if (!Object.values(REGISTRATION_FAMILY).includes(right.family as never)) {
            throw new Error(`Unknown contribution registration family '${right.family}'`);
        }
        if (!PluginContributionLocalIdSchema.safeParse(right.localId).success) {
            throw new Error(`Invalid contribution registration local id '${right.localId}'`);
        }
        const targetMatches = params.target.realm === 'daemon'
            ? right.target.realm === 'daemon'
            : params.target.realm === 'account'
                ? right.target.realm === 'account'
                    && right.target.artifactId === params.target.artifactId
                    && right.target.exportName === params.target.exportName
            : right.target.realm === 'client'
                && right.target.artifactId === params.target.artifactId
                && right.target.exportName === params.target.exportName
                && right.target.platforms.includes(params.target.platform);
        if (!targetMatches) {
            throw new Error(
                `Contribution registration right '${right.family}/${right.localId}' does not belong to the ${params.target.realm} registration realm`,
            );
        }
        const key = registrationKey(right.family, right.localId);
        if (rightsByKey.has(key)) {
            throw new Error(`Duplicate contribution registration right '${right.family}/${right.localId}'`);
        }
        rightsByKey.set(key, right);
    }

    const stagedByKey = new Map<string, PluginRuntimeRegistration>();
    const ownedMcpServerCleanups: Array<Readonly<{
        localId: string;
        dispose: Disposable['dispose'] | null;
    }>> = [];
    let published: readonly PluginRuntimeRegistration[] = Object.freeze([]);
    let state: RegistrationState = 'staging';
    let disposalPromise: Promise<void> | null = null;

    function fail(message: string): never {
        state = 'failed';
        stagedByKey.clear();
        params.onFailure?.(message);
        throw new Error(message);
    }

    function assertRegistrationOpen(): void {
        try {
            params.assertAvailable?.();
        } catch (error) {
            fail(error instanceof Error ? error.message : `Plugin '${params.pluginId}' registration is unavailable`);
        }
        if (state !== 'staging') {
            fail(`Plugin '${params.pluginId}' activation registration is ${state}`);
        }
    }

    function assertCommitActive(): void {
        if (state !== 'committing') {
            fail(`Plugin '${params.pluginId}' activation registration became ${state} during commit`);
        }
    }

    function assertRegistrationLocalId(localId: unknown): asserts localId is string {
        if (!PluginContributionLocalIdSchema.safeParse(localId).success) {
            fail(`Plugin '${params.pluginId}' registered an invalid contribution local id`);
        }
    }

    function register<TFamily extends PluginRegistrationFamily>(
        family: TFamily,
        localId: string,
        value: unknown,
    ): void {
        assertRegistrationOpen();
        assertRegistrationLocalId(localId);
        const key = registrationKey(family, localId);
        const right = rightsByKey.get(key);
        if (!right) {
            fail(`Plugin '${params.pluginId}' cannot register undeclared contribution '${family}/${localId}'`);
        }
        if (stagedByKey.has(key)) {
            fail(`Plugin '${params.pluginId}' registered duplicate contribution '${family}/${localId}'`);
        }
        const registration = freezeRegistration(family, localId, value);
        stagedByKey.set(key, registration);
        if (family === REGISTRATION_FAMILY.mcpServers) {
            ownedMcpServerCleanups.push({
                localId,
                dispose: () => (value as Disposable).dispose(),
            });
        }
    }

    function registerVoiceProvider(localId: string, runtime: unknown): void {
        register(REGISTRATION_FAMILY.voiceProviders, localId, runtime);
    }

    function registerProviderFields(
        localId: string,
        fields: StagedProviderRuntimeRegistration,
        duplicateLabel: string,
    ): void {
        assertRegistrationOpen();
        assertRegistrationLocalId(localId);
        const key = registrationKey(REGISTRATION_FAMILY.providers, localId);
        const right = rightsByKey.get(key);
        if (!right) {
            fail(`Plugin '${params.pluginId}' cannot register undeclared contribution 'providers/${localId}'`);
        }
        if (right.target.realm === 'account') {
            for (const [field, ids] of [['usageParsers', right.providerArms?.usageParserIds],
                ['catalogParsers', right.providerArms?.catalogParserIds]] as const) {
                for (const [id, parse] of Object.entries((fields[field] as Readonly<Record<string, unknown>> | undefined) ?? {})) {
                    if (!ids?.includes(id) || typeof parse !== 'function') {
                        fail(`Plugin '${params.pluginId}' registered an invalid Account Provider parser '${localId}/${id}'`);
                    }
                }
            }
        }
        const existing = stagedByKey.get(key);
        if (existing && existing.family !== REGISTRATION_FAMILY.providers) {
            fail(`Plugin '${params.pluginId}' registered conflicting contribution 'providers/${localId}'`);
        }
        const current = existing?.value as StagedProviderRuntimeRegistration | undefined;
        if (fields.batch !== undefined && current?.batch !== undefined) {
            fail(`Plugin '${params.pluginId}' registered duplicate Batch handler for Provider '${localId}'`);
        }
        if (fields.requestCostParser !== undefined && current?.requestCostParser !== undefined) {
            fail(`Plugin '${params.pluginId}' registered duplicate request cost parser for Provider '${localId}'`);
        }
        if (fields.managedRuntime !== undefined && current?.managedRuntime !== undefined) {
            fail(`Plugin '${params.pluginId}' registered duplicate ${duplicateLabel} for Provider '${localId}'`);
        }
        const catalogParsers = {
            ...((current?.catalogParsers as Readonly<Record<string, unknown>> | undefined) ?? {}),
        };
        const usageParsers = { ...((current?.usageParsers as Readonly<Record<string, unknown>> | undefined) ?? {}) };
        for (const [id, parse] of Object.entries((fields.usageParsers as Readonly<Record<string, unknown>> | undefined) ?? {})) {
            if (Object.hasOwn(usageParsers, id)) fail(`Plugin '${params.pluginId}' registered duplicate usage parser '${id}' for Provider '${localId}'`);
            usageParsers[id] = parse;
        }
        for (const [format, parse] of Object.entries((fields.catalogParsers as Readonly<Record<string, unknown>> | undefined) ?? {})) {
            if (Object.hasOwn(catalogParsers, format)) {
                fail(`Plugin '${params.pluginId}' registered duplicate catalog format '${format}' for Provider '${localId}'`);
            }
            catalogParsers[format] = parse;
        }
        stagedByKey.set(key, Object.freeze({
            family: REGISTRATION_FAMILY.providers,
            localId,
            value: Object.freeze({
                ...(fields.batch !== undefined ? { batch: fields.batch } : current?.batch !== undefined ? { batch: current.batch } : {}),
                ...(fields.requestCostParser !== undefined ? { requestCostParser: fields.requestCostParser }
                    : current?.requestCostParser !== undefined ? { requestCostParser: current.requestCostParser } : {}),
                ...(Object.keys(usageParsers).length > 0 ? { usageParsers: Object.freeze(usageParsers) } : {}),
                ...(fields.managedRuntime !== undefined
                    ? { managedRuntime: fields.managedRuntime }
                    : current?.managedRuntime !== undefined
                        ? { managedRuntime: current.managedRuntime }
                        : {}),
                ...(Object.keys(catalogParsers).length > 0
                    ? { catalogParsers: Object.freeze(catalogParsers) }
                    : {}),
            }),
        }));
    }

    function registerAgentFields(
        localId: string,
        fields: StagedAgentRuntimeRegistration,
        duplicateLabel: string,
    ): void {
        assertRegistrationOpen();
        assertRegistrationLocalId(localId);
        const key = registrationKey(REGISTRATION_FAMILY.agents, localId);
        const right = rightsByKey.get(key);
        if (!right) {
            fail(`Plugin '${params.pluginId}' cannot register undeclared contribution 'agents/${localId}'`);
        }
        if (right.requiredFields && !right.requiredFields.includes('externalSessions')
            && (fields.externalSessionHooks !== undefined || fields.externalSessionObservation !== undefined
                || fields.externalSessionTakeover !== undefined)) {
            fail(`Plugin '${params.pluginId}' cannot register ${duplicateLabel} without External Sessions entitlement for Agent '${localId}'`);
        }
        const existing = stagedByKey.get(key);
        if (existing && existing.family !== REGISTRATION_FAMILY.agents) {
            fail(`Plugin '${params.pluginId}' registered conflicting contribution 'agents/${localId}'`);
        }
        const current = existing?.value as StagedAgentRuntimeRegistration | undefined;
        const fieldsDeclareLaunch = fields.connectedAccountLaunch !== undefined || (fields.options as Readonly<Record<string, unknown>> | undefined)?.connectedAccountLaunch !== undefined;
        const currentDeclaresLaunch = current?.connectedAccountLaunch !== undefined || (current?.options as Readonly<Record<string, unknown>> | undefined)?.connectedAccountLaunch !== undefined;
        const fieldsDeclareCliAuth = fields.cliAuth !== undefined || (fields.options as Readonly<Record<string, unknown>> | undefined)?.cliAuth !== undefined;
        const currentDeclaresCliAuth = current?.cliAuth !== undefined || (current?.options as Readonly<Record<string, unknown>> | undefined)?.cliAuth !== undefined;
        if ((fields.factory !== undefined && current?.factory !== undefined)
            || (fields.options !== undefined && current?.options !== undefined)
            || (fieldsDeclareCliAuth && currentDeclaresCliAuth)
            || (fieldsDeclareLaunch && currentDeclaresLaunch)
            || (fields.terminal !== undefined && current?.terminal !== undefined)
            || (fields.externalSessions !== undefined && current?.externalSessions !== undefined)
            || (fields.externalSessionHooks !== undefined
                && current?.externalSessionHooks !== undefined)
            || (fields.externalSessionObservation !== undefined
                && current?.externalSessionObservation !== undefined)
            || (fields.externalSessionTakeover !== undefined
                && current?.externalSessionTakeover !== undefined)) {
            fail(`Plugin '${params.pluginId}' registered duplicate ${duplicateLabel} for Agent '${localId}'`);
        }
        const value = Object.freeze({
            ...(current?.factory !== undefined ? { factory: current.factory } : {}),
            ...(current?.options !== undefined ? { options: current.options } : {}),
            ...(current?.cliAuth !== undefined ? { cliAuth: current.cliAuth } : {}),
            ...(current?.connectedAccountLaunch !== undefined ? { connectedAccountLaunch: current.connectedAccountLaunch } : {}),
            ...(current?.terminal !== undefined ? { terminal: current.terminal } : {}),
            ...(current?.externalSessions !== undefined
                ? { externalSessions: current.externalSessions }
                : {}),
            ...(current?.externalSessionHooks !== undefined
                ? { externalSessionHooks: current.externalSessionHooks }
                : {}),
            ...(current?.externalSessionObservation !== undefined
                ? { externalSessionObservation: current.externalSessionObservation }
                : {}),
            ...(current?.externalSessionTakeover !== undefined
                ? { externalSessionTakeover: current.externalSessionTakeover }
                : {}),
            ...fields,
        });
        stagedByKey.set(key, Object.freeze({
            family: REGISTRATION_FAMILY.agents,
            localId,
            value,
        }));
    }

    const daemonActions = Object.freeze({
        register<I extends JsonValue = JsonValue, O extends JsonValue | void = JsonValue | void>(
            id: string,
            handler: Parameters<typeof withPluginActionReadObserver<I, O, never>>[0],
            options?: Readonly<{ observeRead?: import('./contracts.js').PluginActionReadObserver<I, never> }>,
        ) {
            return register(REGISTRATION_FAMILY.actions, id, options?.observeRead
                ? withPluginActionReadObserver(handler, options.observeRead) : handler);
        },
    });
    const clientActions = Object.freeze({
        register<I extends JsonValue = JsonValue, O extends JsonValue | void = JsonValue | void>(
            id: string,
            handler: Parameters<typeof withPluginActionReadObserver<I, O, never>>[0],
        ) {
            return register(REGISTRATION_FAMILY.actions, id, handler);
        },
    });
    const accountActions = Object.freeze({
        register<I extends JsonValue = JsonValue, O extends JsonValue | void = JsonValue | void>(
            id: string, handler: Parameters<typeof withPluginActionReadObserver<I, O, never>>[0],
            options?: Readonly<{ observeRead?: import('./contracts.js').PluginActionReadObserver<I, never> }>,
        ) {
            return register(REGISTRATION_FAMILY.actions, id, options?.observeRead
                ? withPluginActionReadObserver(handler, options.observeRead) : handler);
        },
    });
    const hooks = Object.freeze({
        register(id: string, handler: unknown) { return register(REGISTRATION_FAMILY.hooks, id, handler); },
    });
    const events = Object.freeze({
        register(id: string, handler: unknown) {
            return register(
                REGISTRATION_FAMILY.events,
                id,
                handler,
            );
        },
    });
    const voiceProviders = Object.freeze({
        register: (id: string, runtime: unknown) =>
            registerVoiceProvider(id, runtime),
    });
    const daemonApi = Object.freeze({
        actions: daemonActions,
        hooks,
        events,
        agents: Object.freeze({
            register: (id: string, factory: unknown, options?: unknown) => {
                return registerAgentFields(id, Object.freeze({
                    factory,
                    ...(options !== undefined ? { options } : {}),
                }), 'Agent runtime');
            },
            registerCliAuth: (id: string, contribution: unknown) => {
                return registerAgentFields(
                    id,
                    Object.freeze({ cliAuth: contribution }),
                    'Agent CLI auth contribution',
                );
            },
            registerConnectedAccountLaunch: (id: string, contribution: unknown) => {
                return registerAgentFields(
                    id,
                    Object.freeze({ connectedAccountLaunch: contribution }),
                    'Agent Connected Account launch contribution',
                );
            },
            registerTerminal: (id: string, contribution: unknown) => {
                return registerAgentFields(
                    id,
                    Object.freeze({ terminal: contribution }),
                    'Agent terminal contribution',
                );
            },
            registerExternalSessions: (id: string, contribution: unknown) => {
                return registerAgentFields(
                    id,
                    Object.freeze({ externalSessions: contribution }),
                    'Agent External Sessions contribution',
                );
            },
            registerExternalSessionHooks: (
                id: string,
                contribution: unknown,
            ) => {
                return registerAgentFields(
                    id,
                    Object.freeze({ externalSessionHooks: contribution }),
                    'Agent External Session hooks',
                );
            },
            registerExternalSessionObservation: (
                id: string,
                contribution: unknown,
            ) => {
                return registerAgentFields(
                    id,
                    Object.freeze({ externalSessionObservation: contribution }),
                    'Agent External Session observation',
                );
            },
            registerExternalSessionTakeover: (
                id: string,
                contribution: unknown,
            ) => {
                return registerAgentFields(
                    id,
                    Object.freeze({ externalSessionTakeover: contribution }),
                    'Agent External Session takeover',
                );
            },
        }),
        notifications: Object.freeze({
            registerChannel: (id: string, sender: unknown) =>
                register(REGISTRATION_FAMILY.notifications, id, sender),
        }),
        connectedAccounts: Object.freeze({
            register: (id: string, runtime: unknown) =>
                register(REGISTRATION_FAMILY.connectedAccounts, id, runtime),
        }),
        providers: Object.freeze({
            registerBatch: (id: string, batch: unknown) =>
                registerProviderFields(id, Object.freeze({ batch }), 'Provider Batch handler'),
            registerRequestCostParser: (id: string, parse: unknown) =>
                registerProviderFields(id, Object.freeze({ requestCostParser: parse }), 'Provider request cost parser'),
            registerUsageParser: (id: string, parserId: string, parse: unknown) => {
                assertRegistrationLocalId(parserId);
                return registerProviderFields(id, Object.freeze({ usageParsers: Object.freeze({ [parserId]: parse }) }), 'Provider usage parser');
            },
            register: (id: string, runtime: unknown) =>
                registerProviderFields(
                    id,
                    Object.freeze({ managedRuntime: runtime }),
                    'managed Provider runtime',
                ),
            registerCatalogParser: (
                id: string,
                format: string,
                parse: unknown,
            ) => {
                assertRegistrationLocalId(format);
                return registerProviderFields(
                    id,
                    Object.freeze({ catalogParsers: Object.freeze({ [format]: parse }) }),
                    'Provider catalog format',
                );
            },
        }),
        scm: Object.freeze({
            registerHostingProvider: (id: string, runtime: unknown) =>
                register(REGISTRATION_FAMILY.scmHostingProviders, id, runtime),
            registerBackend: (id: string, runtime: unknown) =>
                register(REGISTRATION_FAMILY.scmBackends, id, runtime),
        }),
        mcp: Object.freeze({
            registerServer: (id: string, runtime: unknown) =>
                register(REGISTRATION_FAMILY.mcpServers, id, runtime),
            registerDiscoverySource: (
                id: string,
                discover: unknown,
            ) => register(REGISTRATION_FAMILY.mcpDiscoverySources, id, discover),
        }),
        interceptors: Object.freeze({
            register: (id: string, interceptor: unknown) =>
                register(REGISTRATION_FAMILY.interceptors, id, interceptor),
        }),
        voiceProviders,
        composerReferences: Object.freeze({
            register: (id: string, runtime: unknown) =>
                register(REGISTRATION_FAMILY.composerReferences, id, runtime),
        }),
        composerAttachments: Object.freeze({
            register: (id: string, runtime: unknown) =>
                register(REGISTRATION_FAMILY.composerAttachments, id, runtime),
        }),
        resources: Object.freeze({
            registerDynamicResource: (id: string, runtime: unknown) =>
                register(REGISTRATION_FAMILY.dynamicResources, id, runtime),
        }),
        backgroundServices: Object.freeze({
            register: (id: string, runner: unknown) =>
                register(REGISTRATION_FAMILY.backgroundServices, id, runner),
        }),
        captureSources: Object.freeze({
            register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.captureSources, id, runtime),
        }),
        secretSources: Object.freeze({
            register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.secretSources, id, runtime),
        }),
        databaseEngines: Object.freeze({
            register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.databaseEngines, id, runtime),
        }),
        serviceLaunchEnvironments: Object.freeze({
            register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.serviceLaunchEnvironments, id, runtime),
        }),
        projectNativeAdapters: Object.freeze({
            register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.projectNativeAdapters, id, runtime),
        }),
        deploymentTargets: Object.freeze({
            register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.deploymentTargets, id, runtime),
        }),
        devicePools: Object.freeze({
            register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.devicePools, id, runtime),
        }),
    });
    const clientApi = Object.freeze({
        workItems: Object.freeze({ register: (id: 'work-items', runtime: unknown) => register(REGISTRATION_FAMILY.workItems, id, runtime) }),
        actions: clientActions,
        voiceProviders,
        dragSources: Object.freeze({ register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.dragSources, id, runtime) }),
        dropTargets: Object.freeze({ register: (id: string, runtime: unknown) => register(REGISTRATION_FAMILY.dropTargets, id, runtime) }),
    });
    const accountApi = Object.freeze({
        actions: accountActions, resources: daemonApi.resources, connectedAccounts: daemonApi.connectedAccounts,
        providers: Object.freeze({
            registerCatalogParser: daemonApi.providers.registerCatalogParser,
            registerUsageParser: daemonApi.providers.registerUsageParser,
        }),
    });
    const api = params.target.realm === 'account'
        ? accountApi : params.target.realm === 'client'
        ? clientApi
        : daemonApi;

    return Object.freeze<PluginRegistrationScope<typeof daemonApi | typeof clientApi | typeof accountApi>>({
        api,
        commit() {
            assertRegistrationOpen();
            const missing = [...rightsByKey.keys()].filter((key) => !stagedByKey.has(key));
            if (missing.length > 0) {
                const right = rightsByKey.get(missing[0]!)!;
                fail(`Plugin '${params.pluginId}' activation is missing registration '${right.family}/${right.localId}'`);
            }
            state = 'committing';
            const registrations = [...stagedByKey.values()].map(staged => {
                if (staged.family === REGISTRATION_FAMILY.agents) {
                    const { options, ...fields } = staged.value as StagedAgentRuntimeRegistration;
                    const value = { ...(options as Readonly<Record<string, unknown>> | undefined), ...fields };
                    const required = rightsByKey.get(registrationKey(staged.family, staged.localId))?.requiredFields;
                    if (required?.includes('factory') && value.factory === undefined) {
                        fail(`Plugin '${params.pluginId}' activation is missing Agent runtime for 'agents/${staged.localId}'`);
                    }
                    if (required?.includes('externalSessions') && value.externalSessions === undefined) {
                        fail(`Plugin '${params.pluginId}' activation is missing Agent External Sessions contribution for 'agents/${staged.localId}'`);
                    }
                    if (required?.includes('terminal') && value.terminal === undefined) {
                        fail(`Plugin '${params.pluginId}' activation is missing Agent terminal contribution for 'agents/${staged.localId}'`);
                    }
                    if (required && !required.includes('terminal') && value.terminal !== undefined) {
                        fail(`Plugin '${params.pluginId}' registered an undeclared Agent terminal contribution for 'agents/${staged.localId}'`);
                    }
                    try {
                        for (const [field, capture] of Object.entries(agentCallbackCaptures)) {
                            if (value[field] !== undefined) value[field] = capture(value[field]);
                        }
                    } catch {
                        fail(`Plugin '${params.pluginId}' registered an invalid 'agents/${staged.localId}' runtime`);
                    }
                    return freezeRegistration(staged.family, staged.localId, value);
                }
                if (staged.family === REGISTRATION_FAMILY.providers) {
                    const value = staged.value as StagedProviderRuntimeRegistration;
                    const right = rightsByKey.get(registrationKey(staged.family, staged.localId));
                    if (right?.target.realm === 'account') {
                        for (const [field, ids] of [['usageParsers', right.providerArms?.usageParserIds],
                            ['catalogParsers', right.providerArms?.catalogParserIds]] as const) {
                            const parsers = (value[field] as Readonly<Record<string, unknown>> | undefined) ?? {};
                            if (ids?.some(id => !Object.hasOwn(parsers, id))) {
                                fail(`Plugin '${params.pluginId}' activation is missing an Account Provider parser for '${staged.localId}'`);
                            }
                        }
                    }
                    if (value.managedRuntime === undefined) return staged;
                    try {
                        return freezeRegistration(staged.family, staged.localId, {
                            ...value,
                            managedRuntime: captureRegistrationMethods(value.managedRuntime, 'Managed Provider runtime', ['start']),
                        });
                    } catch {
                        fail(`Plugin '${params.pluginId}' registered an invalid 'providers/${staged.localId}' runtime`);
                    }
                }
                if (staged.family === REGISTRATION_FAMILY.dynamicResources
                    || staged.family === REGISTRATION_FAMILY.composerReferences) {
                    try {
                        const resource = staged.family === REGISTRATION_FAMILY.dynamicResources;
                        return freezeRegistration(staged.family, staged.localId,
                            captureRegistrationMethods(staged.value, staged.family,
                                resource ? ['read', 'observe'] : ['search', 'resolve'],
                                resource ? ['createProducer'] : []));
                    } catch {
                        fail(`Plugin '${params.pluginId}' registered an invalid '${staged.family}/${staged.localId}' runtime`);
                    }
                }
                if (staged.family === REGISTRATION_FAMILY.voiceProviders) {
                    const declaration = rightsByKey.get(registrationKey(staged.family, staged.localId))?.voiceProviderDeclaration;
                    if (declaration && (staged.value as { kind?: unknown } | null)?.kind !== declaration.kind) {
                        fail(`Plugin '${params.pluginId}' registered an invalid 'voiceProviders/${staged.localId}' runtime`);
                    }
                }
                if (staged.family === REGISTRATION_FAMILY.projectNativeAdapters) {
                    const roles = rightsByKey.get(registrationKey(staged.family, staged.localId))?.projectNativeAdapterRoles;
                    if (roles) {
                        try {
                            const receiver = requireStaticRegistrationObject(staged.value, 'Project native adapter');
                            if (PROJECT_NATIVE_ADAPTER_ROLES_V1.some(role => roles.includes(role) !== (Reflect.get(receiver, role) !== undefined))) {
                                throw new TypeError('Unexpected Project native adapter runtime role');
                            }
                            const nativeServiceLifecycle = Reflect.get(receiver, 'nativeServiceLifecycle');
                            const methods = captureRegistrationMethods(receiver, 'Project native adapter', roles.filter(role => role !== 'nativeServiceLifecycle'));
                            return freezeRegistration(staged.family, staged.localId, {
                                ...methods,
                                ...(nativeServiceLifecycle === undefined ? {} : { nativeServiceLifecycle }),
                            });
                        } catch {
                            fail(`Plugin '${params.pluginId}' Project native adapter '${staged.localId}' runtime roles do not match its declaration`);
                        }
                    }
                }
                if (staged.family === REGISTRATION_FAMILY.workItems) {
                    return { ...staged, value: normalizeWorkItemsRuntime(staged.value) };
                }
                if (staged.family === REGISTRATION_FAMILY.connectedAccounts) {
                    return { ...staged, value: snapshotConnectedAccountRuntime(staged.value) };
                }
                return staged;
            });
            assertCommitActive();
            published = Object.freeze(registrations);
            state = 'committed';
            return published;
        },
        registrations() {
            return published;
        },
        dispose() {
            if (disposalPromise) return disposalPromise;
            state = 'disposed';
            published = Object.freeze([]);
            stagedByKey.clear();
            const pending = [...ownedMcpServerCleanups].reverse();
            ownedMcpServerCleanups.length = 0;
            disposalPromise = (async () => {
                const errors: unknown[] = [];
                // Each scope owns its LIFO cleanup sequence; other plugin
                // scopes dispose independently without a phase-local timeout.
                for (const cleanup of pending) {
                    if (!cleanup?.dispose) continue;
                    const capturedDispose = cleanup.dispose;
                    try {
                        await Promise.resolve().then(capturedDispose);
                    } catch (error) {
                        errors.push(error);
                    }
                }
                if (errors.length === 1) throw errors[0];
                if (errors.length > 1) {
                    throw new AggregateError(errors, `Plugin '${params.pluginId}' registration cleanup failed`);
                }
            })();
            return disposalPromise;
        },
    });
}

export {
    AGENT_EXTERNAL_SESSION_HOOK_LIMITS,
    invalidAgentExternalSessionHooks,
    readAgentExternalSessionHookRecord,
    readAgentExternalSessionHookArray,
    normalizeAgentExternalSessionHookString,
    readBoundedAgentExternalSessionHookString,
    readAgentExternalSessionHookSafeInteger,
    requireUniqueAgentExternalSessionHookValues,
    validateAgentExternalSessionHooksContribution,
    snapshotVariant as snapshotAgentExternalSessionHookInstallationVariant,
} from './externalSessionHooks.js';
export type { AgentExternalSessionHookInstallationVariant } from './externalSessionHooks.js';
export { validateAgentExternalSessionTakeoverContribution } from './externalSessionTakeover.js';
