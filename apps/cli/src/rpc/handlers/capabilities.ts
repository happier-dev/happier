import type { CliProbeDependencies, CliProbeRequestContext } from '@/capabilities/probes/agentPreflight';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { parseCapabilityId, readCapabilityInvokeFailure, type CapabilitiesDescribeRequest, type InstalledPluginCapabilityEntryV1 } from '@happier-dev/protocol/capabilities';
import { createCapabilityChecklists } from '@/capabilities/checklists';
import { buildDetectContext } from '@/capabilities/context/buildDetectContext';
import { buildCliCapabilityData } from '@/capabilities/probes/cliBase';
import { projectIdentityFreeDetectedCapability, projectIdentityFreeSystemTaskResponse } from '@/capabilities/cliAuth/identityFreeSignIn';
import { tmuxCapability } from '@/capabilities/registry/toolTmux';
import { windowsTerminalCapability } from '@/capabilities/registry/toolWindowsTerminal';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { systemTasksCapability } from '@/capabilities/registry/toolSystemTasks';
import { createAcpAgentInventoryCapability } from '@/capabilities/registry/machineAgentsInventory';
import { readColdMemberInventory, readColdMemberPreflight } from '@/capabilities/registry/coldMemberInventory';
import { readAgentPreflightInventoryRequest } from '@/capabilities/probes/resolveModelProbeRuntimeTarget';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { ghDepCapability } from '@/capabilities/registry/depGh';
import { azDepCapability } from '@/capabilities/registry/depAz';
import {
    createInstallableCapabilities,
    createInstallablesRegistryFromResolvedContributions,
} from '@/capabilities/registry/installables';
import { createCapabilitiesService } from '@/capabilities/service';
import type { Capability, CapabilityEffects, CapabilityEffectExecution } from '@/capabilities/service';
import { CapabilityError } from '@/capabilities/errors';
import type {
    CapabilitiesDescribeResponse,
    CapabilitiesDetectRequest,
    CapabilitiesDetectResponse,
    CapabilitiesInvokeRequest,
    CapabilitiesInvokeResponse,
} from '@/capabilities/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createPreflightCatalogCleanupScope } from '@/capabilities/probes/preflightCatalogCleanupScope';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import { PluginScaffoldUiModeSchema, PluginScaffoldTemplateSchema } from '@happier-dev/protocol/actions/actionSpecs';
import type { CapabilityId } from '@happier-dev/protocol';
import type { AgentProviderCatalogObservationService } from '@/providers/probe/agentCatalogObservation';
import { resolvePreflightSessionControlsProbeAdapter } from '@/capabilities/probes/resolvePreflightSessionControlsProbeAdapter';
import { withAgentPreflightCatalog } from '@/capabilities/probes/withAgentPreflightCatalog';
import { invokeAgentCliInstallCapability } from '@/capabilities/cliUpdate/invokeAgentCliInstallCapability';
import { withAgentCliUpdateFacts } from '@/capabilities/cliUpdate/agentCliUpdates';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import {
    readInstalledPluginCatalogEntry,
    type PluginCatalogEntry,
} from '@/plugins/projection/catalog/installed';
import {
    listUserPluginChanges,
    readUserPluginChangeStatus,
} from '@/plugins/daemon/changeClient';
import { controlDaemonPluginDevelopment } from '@/daemon/controlClient';
import { readCurrentDaemonPluginCatalog } from '@/plugins/daemon/currentCatalog';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveInvokerName } from '@/cli/runtime/resolveInvokerName';
import {
    TEAM_CONTROLLER_ARMING_KEY_METHOD_V1,
    TeamControllerArmingKeyServerOriginV1Schema,
    type TeamControllerArmingScopeV1,
    type attestTeamControllerArmingKeyV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { ManagedInstallationServerOriginV1Schema } from '@happier-dev/protocol/machines/managed/managedInstallationV1';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { createFilesystemEffectAdmission, type FilesystemEffectAdmission } from './fileSystem/accessPolicy/filesystemEffectAdmission';
import { SavedSecretVaultInvocationV1Schema, type SavedSecretVaultInvocationResultV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { observeCurrentAgentSessionFactory, type AgentSessionFactoryObservations, type AgentSessionFactorySource } from '@/agent/catalog/runtimeEntry';
import { acquireAuthoritativePluginRuntimeRegistryLease, tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createStablePluginManagedDependenciesHost } from '@/plugins/runtime/invocation/services/managedDependencies';
import { createV2ManagedDependencySourceModel } from '@/plugins/runtime/invocation/services/managedDependencySourceModel';
import { createProductionManagedDependencySourceAdapter } from '@/plugins/runtime/invocation/services/managedDependencySourceAdapters';
import { getRuntimeInstallableAdapter } from '@/packagedRuntime/installables/registry';
import { createUnavailableManagedServices } from '@/plugins/runtime/invocation/services/managedServicesAdapter';
import { bindToHostedSessionScope, sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

/** Installed inventory served to the Plugins UI; omit daemon-only catalog detail. */
function projectInstalledPluginCapabilityEntry(entry: PluginCatalogEntry): InstalledPluginCapabilityEntryV1 {
    return {
        pluginId: entry.pluginId,
        desiredGeneration: entry.desiredGeneration,
        appliedGeneration: entry.appliedGeneration,
        admittedIntegrity: entry.admittedIntegrity,
        rollbackAvailability: entry.rollbackAvailability,
        title: entry.title,
        description: entry.description,
        version: entry.version,
        enabled: entry.enabled,
        ...(entry.accountEnabled === undefined ? {} : { accountEnabled: entry.accountEnabled }),
        ...(entry.machineEnabled === undefined ? {} : { machineEnabled: entry.machineEnabled }),
        ...(entry.organizationPolicy ? { organizationPolicy: entry.organizationPolicy } : {}),
        source: entry.source,
        install: entry.install,
        compatibility: entry.compatibility,
        diagnostics: entry.diagnostics,
    };
}

/** Plugin reload generation of this process; fences registry snapshots against in-process reloads. */
function readPluginReloadGeneration(): number {
    try {
        return pluginReloadController.getState().generation;
    } catch {
        return 0;
    }
}

function buildCapabilityId(kind: 'cli' | 'tool' | 'dep', suffix: string): CapabilityId {
    // `CapabilityId` is intentionally a namespaced string type (`cli.${string}` / etc). TS does not
    // infer template-literal types for dynamic template strings, so we assert at this boundary.
    return `${kind}.${suffix}` as CapabilityId;
}

function titleCase(value: string): string {
    if (!value) return value;
    return `${value[0].toUpperCase()}${value.slice(1)}`;
}

const CONFIGURED_ACP_CLI_CAPABILITY_ID = 'configuredAcp';

function resolvePublicCliCapabilityAgentId(agentId: string): string {
    // `customAcp` is legacy/compat only. Expose a stable capability id that does not
    // leak the legacy sentinel into active runtime selection surfaces.
    return agentId === 'customAcp' ? CONFIGURED_ACP_CLI_CAPABILITY_ID : agentId;
}

function resolvePublicCliCapabilityTitle(agentId: string): string {
    if (agentId === 'customAcp') return 'Configured ACP CLI';
    return `${titleCase(agentId)} CLI`;
}

export async function invokeCliProbeOrInstallMethod(
    agentId: AgentCatalogEntry['id'],
    method: string,
    params?: Record<string, unknown>,
    dependencies: CliProbeDependencies = {},
    requestContext: CliProbeRequestContext = {},
): Promise<CapabilitiesInvokeResponse | null> {
    if (method === 'install') {
        return invokeAgentCliInstallCapability(
            agentId,
            params,
            dependencies.agentRegistrySnapshot?.agents.find((entry) => entry.id === agentId)?.runtimeSpec ?? undefined,
        );
    }

    if (
        method !== 'probeModels'
        && method !== 'probeModes'
        && method !== 'probeConfigOptions'
        && method !== 'probeCatalogs'
        && method !== 'probePassiveRealtimeSetup'
    ) {
        return null;
    }

    // Probes are a rare capabilities RPC; their owner loads on the first probe.
    const { invokeCliPreflightMethod, resolveCliProbeInvokeParams } = await import('@/capabilities/probes/agentPreflight');
    const { AgentPreflightDeadlineError } = await import('@/capabilities/probes/preflightDeadline');
    const { timeoutMs } = resolveCliProbeInvokeParams(params);
    const callerSignal = requestContext.signal;
    const deadline = new AbortController();
    requestContext = {
        ...requestContext,
        ...(callerSignal ? { signal: callerSignal } : {}),
        deadlineSignal: deadline.signal,
        deadlineAtMs: Date.now() + timeoutMs,
        cleanupScope: createPreflightCatalogCleanupScope(),
    };
    const deadlineTimer = setTimeout(() => deadline.abort(new AgentPreflightDeadlineError()), timeoutMs);
    try {
      return await withAgentPreflightCatalog({
        agentId,
        signal: callerSignal,
        isCurrent: dependencies.isAgentRegistryCurrent,
        cleanupScope: requestContext.cleanupScope,
    }, async (catalog) => {
        const result = await invokeCliPreflightMethod(agentId, method, params, {
            ...dependencies,
            ...(catalog.registrySnapshot ? {
                agentCatalogEntry: catalog.catalogEntry,
                agentRuntimeCacheKey: catalog.runtimeCacheKey,
                agentRegistrySnapshot: catalog.registrySnapshot,
                createAgentInvocationServices: catalog.createAgentInvocationServices,
                resolveContributedCatalogParsers: catalog.resolveContributedCatalogParsers,
            } : {}),
            isAgentRegistryCurrent: catalog.isCurrent,
        }, requestContext);
        if (method === 'probeModels' && params?.runtimeDescriptorV1 != null && result.ok
            && result.result !== null && typeof result.result === 'object' && !Array.isArray(result.result)) {
            // A successful model response has validated the requested descriptor
            // and used that context. Predecessor daemons omit this acknowledgement.
            return { ...result, result: { ...result.result, runtimeDescriptorV1Accepted: true } };
        }
        return result;
      });
    } catch (error) {
        if (method !== 'probeCatalogs' || readCapabilityInvokeFailure(error)) throw error;
        logger.infoFile('[capabilities] Native preflight catalog probe unavailable');
        return { ok: false, error: { code: 'preflight-catalog-unavailable', message: 'Could not discover the selected backend catalogs.' } };
    } finally {
        if (deadlineTimer) clearTimeout(deadlineTimer);
        await requestContext.cleanupScope?.dispose();
    }
}

type PluginMarketplaceCapabilityMethod =
    | 'create'
    | 'edit'
    | 'changeStatus';

function resolveMarketplaceActionMethod(method: string): PluginMarketplaceCapabilityMethod | null {
    if (
        method === 'create'
        || method === 'edit'
        || method === 'changeStatus'
    ) {
        return method;
    }
    return null;
}

/**
 * Rejoins one daemon-issued pending change by its id, without creating or
 * deciding anything.
 *
 * This is the read a present user needs before answering a change some other
 * client prepared: the snapshot listing can be minutes old, and the honest
 * arms — still applying, already expired, daemon gone — are only knowable from
 * the change owner at decision time. It travels verbatim so the caller renders
 * exactly what `happier plugins change status` renders.
 */
async function invokePluginChangeStatusAction(
    params: Record<string, unknown> | undefined,
): Promise<CapabilitiesInvokeResponse> {
    const pendingChangeId = typeof params?.pendingChangeId === 'string' ? params.pendingChangeId.trim() : '';
    if (!pendingChangeId) {
        return { ok: false, error: { message: 'pendingChangeId is required', code: 'plugin_change_missing' } };
    }
    const status = await readUserPluginChangeStatus({ pendingChangeId });
    return { ok: true, result: { action: 'changeStatus', pendingChangeId, status } };
}
async function invokePluginDevelopmentAction(
    action: Extract<PluginMarketplaceCapabilityMethod, 'create' | 'edit'>,
    params: Record<string, unknown> | undefined,
): Promise<CapabilitiesInvokeResponse> {
    if (action === 'create') {
        const targetDir = typeof params?.targetDir === 'string' ? params.targetDir.trim() : '';
        const pluginId = typeof params?.pluginId === 'string' ? params.pluginId.trim() : '';
        const displayName = typeof params?.displayName === 'string' ? params.displayName.trim() : '';
        // The scaffold UI mode has one vocabulary owner. Resolving it here
        // through the same schema the CLI flag and the `plugins.scaffold`
        // action input use keeps this third caller from silently scaffolding a
        // non-UI plugin when the client asked for a UI surface.
        const requestedUi = params?.ui;
        const ui = requestedUi === undefined || requestedUi === null
            ? undefined
            : PluginScaffoldUiModeSchema.safeParse(requestedUi);
        if (ui && !ui.success) {
            return {
                ok: false,
                error: {
                    message: `Unsupported plugin scaffold UI mode: ${String(requestedUi)}`,
                    code: 'plugin_scaffold_invalid_input',
                },
            };
        }
        const requestedTemplate = params?.template;
        const template = requestedTemplate === undefined || requestedTemplate === null
            ? undefined
            : PluginScaffoldTemplateSchema.safeParse(requestedTemplate);
        if (template && !template.success) {
            return {
                ok: false,
                error: {
                    message: `Unsupported plugin scaffold template: ${String(requestedTemplate)}`,
                    code: 'plugin_scaffold_invalid_input',
                },
            };
        }
        const { scaffoldLocalPlugin } = await import('@/plugins/scaffold/scaffold');
        const result = await scaffoldLocalPlugin({
            targetDir,
            pluginId,
            displayName,
            invokerName: resolveInvokerName() ?? 'happier',
            ...(ui ? { ui: ui.data } : {}),
            ...(template ? { template: template.data } : {}),
            ...(params?.themes !== undefined ? { themes: params.themes } : {}),
        });
        if (!result.ok) {
            return {
                ok: false,
                error: {
                    message: result.diagnostics.map((diagnostic) => diagnostic.message).join('\n'),
                    code: result.diagnostics[0]?.code ?? 'plugin-scaffold-failed',
                },
            };
        }
        return {
            ok: true,
            result: {
                action,
                pluginId: result.pluginId,
                sourceRootPath: result.targetDir,
                sourceEntryPath: result.sourceEntryPath,
                ...(result.uiEntryPath ? { uiEntryPath: result.uiEntryPath } : {}),
            },
        };
    }

    const pluginId = typeof params?.pluginId === 'string' ? params.pluginId.trim() : '';
    if (!pluginId) {
        return { ok: false, error: { message: 'pluginId is required', code: 'plugin-not-found' } };
    }

    const entry = await readInstalledPluginCatalogEntry({
        pluginId,
        happyHomeDir: configuration.happyHomeDir,
    });
    if (!entry) {
        return { ok: false, error: { message: `Installed plugin '${pluginId}' was not found`, code: 'plugin-not-found' } };
    }
    if (entry.source.kind !== 'path' || entry.source.devWatch !== true) {
        return {
            ok: false,
            error: {
                message: `Plugin '${pluginId}' is not an approved local development source`,
                code: 'plugin-development-source-unavailable',
            },
        };
    }

    const sourceRootPath = entry.source.locator;
    return {
        ok: true,
        result: {
            action,
            pluginId,
            sourceRootPath,
            sessionDirectory: entry.source.resolvedPath,
        },
    };
}

async function invokePluginMarketplaceAction(
    method: string,
    params: Record<string, unknown> | undefined,
): Promise<CapabilitiesInvokeResponse> {
    const action = resolveMarketplaceActionMethod(method);
    if (!action) {
        return { ok: false, error: { message: `Unsupported method: ${method}`, code: 'unsupported-method' } };
    }
    if (action === 'changeStatus') return await invokePluginChangeStatusAction(params);
    return await invokePluginDevelopmentAction(action, params);
}

async function resolveCliPassiveRealtimeSetupProbeSupport(
    agentId: AgentCatalogEntry['id'],
): Promise<boolean> {
    const adapter = await resolvePreflightSessionControlsProbeAdapter(agentId).catch(() => null);
    return Boolean(adapter?.probePassiveRealtimeSetupRaw);
}

function createGenericCliCapability(
    agentId: AgentCatalogEntry['id'],
    dependencies: CliProbeDependencies,
): Capability {
    const publicAgentId = resolvePublicCliCapabilityAgentId(agentId);
    let passiveSetupSupport: Promise<boolean> | undefined;
    return {
        descriptor: {
            id: buildCapabilityId('cli', publicAgentId),
            kind: 'cli',
            title: resolvePublicCliCapabilityTitle(agentId),
            methods: {
                install: { title: 'Install' },
                probeModels: { title: 'Probe models' },
                probeModes: { title: 'Probe modes' },
                probeConfigOptions: { title: 'Probe config options' },
                probeCatalogs: { title: 'Probe commands and skills' },
            },
        },
        optionalMethods: {
            probePassiveRealtimeSetup: {
                descriptor: { title: 'Probe passive realtime setup' },
                isAvailable: () => passiveSetupSupport ??= resolveCliPassiveRealtimeSetupProbeSupport(agentId),
            },
        },
        effects: {
            detect: ['private_read', 'process'],
            invoke: {
                install: ['private_read', 'file_write', 'process'],
                probeModels: ['private_read', 'process'], probeModes: ['private_read', 'process'],
                probeConfigOptions: ['private_read', 'process'], probeCatalogs: ['private_read', 'process'],
                probePassiveRealtimeSetup: ['private_read', 'process'],
            },
        },
        detect: async ({ request, context }) => {
            const entry = context.cliSnapshot?.clis?.[agentId];
            return buildCliCapabilityData({ request, entry, agentInstallExecutionScope: context.agentInstallExecutionScope,
                askedByGuest: context.askedByGuest });
        },
        invoke: async ({ method, params, signal, machineAdmission }) => {
            const sharedResult = await invokeCliProbeOrInstallMethod(
                agentId,
                method,
                params,
                dependencies,
                { signal, machineAdmission },
            );
            if (sharedResult) return sharedResult;
            return { ok: false, error: { message: `Unsupported method: ${method}`, code: 'unsupported-method' } };
        },
    };
}

function createPluginMarketplaceCapability(
    readPluginCatalog: () => Promise<readonly PluginCatalogEntry[]>,
): Capability {
    return {
        effects: { detect: ['private_read'], invoke: {
            create: ['file_write'], edit: ['private_read'], changeStatus: ['private_read'],
        } },
        descriptor: {
            id: 'tool.plugins',
            kind: 'tool',
            title: 'Plugins',
            methods: {
                create: { title: 'Create' },
                edit: { title: 'Edit' },
                changeStatus: { title: 'Plugin change status' },
            },
        },
        detect: async () => {
            const [installedPlugins, pendingChanges, developmentResult] = await Promise.all([
                readPluginCatalog(),
                listUserPluginChanges(),
                controlDaemonPluginDevelopment({ kind: 'status' }),
            ]);
            if (pendingChanges.kind === 'unavailable') {
                throw new Error(`plugin_change_list_unavailable:${pendingChanges.code}`);
            }
            // A change an Agent (or another client) prepared has no caller left
            // to hand its issued id to. Projecting the daemon's outstanding
            // decisions here makes it discoverable on the same plugin-truth
            // read the app already refreshes, instead of requiring the id to
            // travel out of band.
            return {
                installedPlugins: installedPlugins.map(projectInstalledPluginCapabilityEntry),
                developmentActions: { create: true },
                developmentStatus: developmentResult.status,
                pendingChanges: pendingChanges.changes,
            };
        },
        invoke: async ({ method, params }) => invokePluginMarketplaceAction(method, params),
    };
}

export async function createCliCapabilitiesService(dependencies: Readonly<{
    /** Supplied only by the host-owned native member effect configuration. */
    agentInstallExecutionScope?: 'member';
    agentSharedManagedToolsRoot?: string;
    sessionFactorySource?: AgentSessionFactorySource;
    secretSources?: CliProbeDependencies['secretSources'];
    savedSecretOperationContext?: CliProbeDependencies['savedSecretOperationContext'];
    accountContext?: CliProbeDependencies['accountContext'];
    installedSignInToken?: CliProbeDependencies['installedSignInToken'];
    observeCliSnapshot?: (input: Readonly<{
        snapshot: NonNullable<Awaited<ReturnType<typeof buildDetectContext>>['cliSnapshot']>;
        observedAgentIds: readonly string[];
        checkedAt: number;
    }>) => Promise<void>;
    createApiClient?: CliProbeDependencies['createApiClient'];
    readPluginCatalog?: () => Promise<readonly PluginCatalogEntry[]>;
    getAgentCatalogObservation?: () => Readonly<{
        machineId: string;
        service: AgentProviderCatalogObservationService;
    }> | null;
    activatePurposeBindings?: CliProbeDependencies['activatePurposeBindings'];
    connectedAccountsOwner?: CliProbeDependencies['connectedAccountsOwner'];
    isAgentRegistryCurrent?: () => boolean;
    resolveNativeCatalogTarget?: CliProbeDependencies['resolveNativeCatalogTarget'];
    hasSessionAgentTransition?: () => boolean;
}> = {}, signal?: AbortSignal): Promise<ReturnType<typeof createCapabilitiesService>> {
    const environment = sessionProcessEnvironment();
    const cwd = sessionWorkingDirectory();
    // The applied runtime already owns Account and Machine enablement. Consume
    // its admitted declarations, as the roster does, without another Home read.
    // Standalone callers without an applied runtime resolve their own snapshot.
    const registryLease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
    const resolvedContributionRegistry = registryLease?.registry.contributes ?? (
        await resolveMergedContributionRegistry({ happyHomeDir: configuration.happyHomeDir, signal }).catch(() => {
            signal?.throwIfAborted();
        })
    ) ?? getResolvedContributionRegistry();
    const snapshotReloadGeneration = readPluginReloadGeneration();
    await registryLease?.release();
    signal?.throwIfAborted();
    const cliProbeDependencies: CliProbeDependencies = {
        ...dependencies,
        agentRegistrySnapshot: resolvedContributionRegistry,
        isAgentRegistryCurrent: dependencies.isAgentRegistryCurrent
            ?? (() => readPluginReloadGeneration() === snapshotReloadGeneration),
    };

    // Every `cli.<agentId>` capability carries K6 update facts, not a software mutation;
    // the variation lives in each agent's manifest `cli.install` facts.
    const cliCapabilities = resolvedContributionRegistry.agents.map(entry =>
        withAgentCliUpdateFacts(createGenericCliCapability(entry.id, cliProbeDependencies), entry.id, {
            env: environment,
            resolveRuntimeSpec: () => {
                if (!entry.runtimeSpec) throw new Error('Agent CLI runtime is unavailable.');
                return entry.runtimeSpec;
            },
        }));

    const hasSessionAgentTransition = dependencies.hasSessionAgentTransition;
    const daemonCapabilities: Capability[] = hasSessionAgentTransition ? [{
        descriptor: { id: 'tool.sessionAgentTransition', kind: 'tool', title: 'Agent transitions' },
        effects: { detect: [] },
        detect: async () => ({ supportsInputPermissionIntent: hasSessionAgentTransition() }),
    }] : [];
    const explicitCapabilities: Capability[] = [
        createAcpAgentInventoryCapability(),
        ...daemonCapabilities,
        tmuxCapability,
        windowsTerminalCapability,
        createPluginMarketplaceCapability(
            dependencies.readPluginCatalog ?? (async () => await readCurrentDaemonPluginCatalog({
                happyHomeDir: configuration.happyHomeDir,
                reloadController: pluginReloadController,
                includeRequiredRefusals: true,
            })),
        ),
        ghDepCapability,
        azDepCapability,
        executionRunsCapability,
        systemTasksCapability,
    ];
    const existingCapabilityIds = new Set([
        ...cliCapabilities.map((capability) => capability.descriptor.id),
        ...explicitCapabilities.map((capability) => capability.descriptor.id),
    ]);
    const installablesRegistry = createInstallablesRegistryFromResolvedContributions(
        resolvedContributionRegistry.managedDependencies ?? [],
    );
    // Standalone Sessions have a resolved catalog but no applied daemon runtime.
    // Use the same source-selection owner for their read-only status snapshot.
    const standaloneDependencies = registryLease ? null : createStablePluginManagedDependenciesHost({
        env: environment,
        installablesRegistry,
        sourceModel: createV2ManagedDependencySourceModel({
            platform: process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux',
            architecture: process.arch, contributions: resolvedContributionRegistry.managedDependencies ?? [],
        }),
        isCurrent: cliProbeDependencies.isAgentRegistryCurrent,
        getSettings: () => ({}), resolveAdapter: getRuntimeInstallableAdapter,
        resolveSourceAdapter: input => createProductionManagedDependencySourceAdapter({ ...input, env: environment, cwd }),
        async removeManagedInstall() { throw new Error('Capability status does not remove managed dependencies'); },
    });
    const installableCapabilities = await createInstallableCapabilities({
        installablesRegistry,
        existingCapabilityIds,
        managedDependencyContributions: resolvedContributionRegistry.managedDependencies,
    });

    const service = createCapabilitiesService({
        capabilities: [
            ...cliCapabilities,
            ...installableCapabilities,
            ...explicitCapabilities,
        ],
        checklists: createCapabilityChecklists(
            installablesRegistry,
            resolvedContributionRegistry,
        ),
        buildContext: async (requests, factorySource) => {
            const context = await buildDetectContext(requests, factorySource ?? dependencies.sessionFactorySource,
                dependencies.agentInstallExecutionScope === 'member' ? { sourcePolicy: 'member',
                    ...(dependencies.agentSharedManagedToolsRoot ? { memberSharedManagedToolsRoot: dependencies.agentSharedManagedToolsRoot } : {}),
                } : undefined, environment, cwd);
            if (context.cliSnapshot && dependencies.observeCliSnapshot) {
                const observedAgentIds = requests.filter(request => request.id.startsWith('cli.')).map(request => request.id.slice(4));
                if (observedAgentIds.length) await dependencies.observeCliSnapshot({
                    snapshot: context.cliSnapshot, observedAgentIds, checkedAt: Date.now(),
                }).catch(error => logger.warn('[CAPABILITIES] Failed to publish Machine Agent install facts', error));
            }
            let lease: ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease> | undefined;
            return { ...context, ...(dependencies.agentInstallExecutionScope
                ? { agentInstallExecutionScope: dependencies.agentInstallExecutionScope } : {}),
                async readManagedDependencyStatus(dependency, includeLatestVersion) {
                    const host = standaloneDependencies ?? (await (lease ??= acquireAuthoritativePluginRuntimeRegistryLease())).registry.managedDependencies;
                    if (host) return await host.bind(dependency.pluginId).status(dependency.localId, { includeLatestVersion });
                    return await createUnavailableManagedServices().dependencies.status(dependency.localId);
                },
                async dispose() {
                    // Each requested status has already surfaced a failed acquisition.
                    const acquired = await lease?.catch(() => undefined);
                    await acquired?.release();
                },
            };
        },
    });
    return { ...service, detect: bindToHostedSessionScope(service.detect), invoke: bindToHostedSessionScope(service.invoke) };
}

export function registerCapabilitiesHandlers(
    rpcHandlerManager: RpcHandlerRegistrar,
    dependencies: Parameters<typeof createCliCapabilitiesService>[0] & Readonly<{
        filesystemEffectAdmission?: FilesystemEffectAdmission;
        attestTeamControllerArmingKey?: (
            scope: TeamControllerArmingScopeV1,
            signal: AbortSignal,
        ) => Promise<Awaited<ReturnType<typeof attestTeamControllerArmingKeyV1>> | ActionExecuteFailure | null>;
        /**
         * Start building the service at registration. Only the Machine registrar asks: the daemon
         * builds it from its admitted registry lease. A Session host holds no lease, so a warm build
         * there resolves the full merged plugin registry on the first Session's startup path.
         */
        warmOnRegister?: boolean;
    }> = {},
): Pick<import('@/capabilities/service').CapabilitiesService, 'invoke'> & Readonly<{
    invokeRpc: (request: CapabilitiesInvokeRequest, context?: RpcHandlerContext) => Promise<CapabilitiesInvokeResponse>;
    stopWarmup: () => Promise<void>;
}> {
    const admission = dependencies.filesystemEffectAdmission ?? createFilesystemEffectAdmission();
    let servicePromise: Promise<ReturnType<typeof createCapabilitiesService>> | null = null;
    let servicePluginReloadGeneration: number | null = null;

    const getService = (signal?: AbortSignal): Promise<ReturnType<typeof createCapabilitiesService>> => {
        const currentGeneration = readPluginReloadGeneration();
        if (servicePromise && servicePluginReloadGeneration === currentGeneration) return servicePromise;
        servicePromise = null;
        servicePluginReloadGeneration = currentGeneration;
        const pending = createCliCapabilitiesService({
            ...dependencies,
            isAgentRegistryCurrent: () => readPluginReloadGeneration() === currentGeneration,
        }, signal).catch((error) => {
            if (servicePromise === pending) {
                servicePromise = null;
                if (servicePluginReloadGeneration === currentGeneration) {
                    servicePluginReloadGeneration = null;
                }
            }
            throw error;
        });
        servicePromise = pending;
        return pending;
    };

    // Warm capability loaders at daemon boot to avoid late dynamic-import failures
    // if the local CLI dist is rebuilt while the daemon process is already running.
    const warmupStop = dependencies.warmOnRegister === true ? new AbortController() : undefined;
    const warmup = warmupStop
        ? getService(warmupStop.signal).then(() => undefined, () => undefined)
        : undefined;

    rpcHandlerManager.registerHandler<unknown, SavedSecretVaultInvocationResultV1>(RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE, async (data, context) => {
        const parsed = SavedSecretVaultInvocationV1Schema.safeParse(data);
        if (!parsed.success) return { ok: false, code: 'unsupported' };
        const input = parsed.data;
        if (context?.contentMode !== input.accountEncryptionMode) return { ok: false, code: 'access_denied' };
        const sources = dependencies.secretSources;
        if (!sources) return { ok: false, code: 'source_unavailable', repair: 'configure' };
        const options = { signal: context.signal };
        const admission = context.machineAdmission;
        const foreign = !!admission && admission.actorAccountId !== admission.custodianAccountId;
        if (input.operation === 'verify') {
            // This private route uses the installed Account's plugin runtime. Foreign users
            // reach verification through the Action receiver with their admitted Account custody.
            if (foreign) return { ok: false, code: 'access_denied' };
            const { contribution, ...source } = input.source;
            return sources.verify(contribution, source, options);
        }
        // Their own vault sign-in can't be reached from here, and this Account's must not stand in for it.
        if (foreign) return { ok: false, code: 'source_unavailable', repair: 'configure' };
        if (input.operation === 'list') {
            const { contribution, ...source } = input.source;
            return sources.listFields(contribution, source, options);
        }
        return sources.store(input.target.contribution, {
            account: input.target.account, vaultId: input.target.vaultId,
            title: input.title, value: input.value,
        }, options);
    });

    rpcHandlerManager.registerHandler<CapabilitiesDescribeRequest, CapabilitiesDescribeResponse>(RPC_METHODS.CAPABILITIES_DESCRIBE, async (request) => {
        const capabilityId = request?.capabilityId;
        return (await getService()).describe(capabilityId === undefined ? undefined : parseCapabilityId(capabilityId));
    });

    rpcHandlerManager.registerHandler<CapabilitiesDetectRequest, CapabilitiesDetectResponse>(RPC_METHODS.CAPABILITIES_DETECT, async (data, ingress) => {
        const service = await getService();
        try {
            const admission = ingress?.machineAdmission;
            const response = await service.detect(data, { accountId: admission?.actorAccountId,
                askedByGuest: admission !== undefined && !isCustodianMachineAdmission(admission),
                executeEffects: effectExecution(RPC_METHODS.CAPABILITIES_DETECT, data, ingress) });
            if (ingress?.machineAdmission?.role !== 'use') return response;
            return { ...response, results: Object.fromEntries(Object.entries(response.results).map(([id, result]) => [id,
                result?.ok
                    ? { ...result, data: projectIdentityFreeDetectedCapability(id, result.data) } : result,
            ])) };
        } catch (error) {
            if (error instanceof CapabilityError && error.code !== undefined) throw new RpcError(error.message, error.code);
            throw error;
        }
    });

    async function invokeRpc(data: CapabilitiesInvokeRequest, context?: RpcHandlerContext): Promise<CapabilitiesInvokeResponse> {
        if (data?.id === 'tool.systemTasks' && data.method === TEAM_CONTROLLER_ARMING_KEY_METHOD_V1) {
            const origin = TeamControllerArmingKeyServerOriginV1Schema.safeParse(context?.authorization);
            const attestation = context && origin.success && await context.verifyMachineAdmissionCurrent?.()
                ? await dependencies.attestTeamControllerArmingKey?.(origin.data.scope, context.signal) : null;
            if (attestation && 'errorCode' in attestation) {
                return { ok: false, error: { code: attestation.errorCode, message: attestation.error } };
            }
            return attestation ? { ok: true, result: attestation } : {
                ok: false, error: { code: RPC_ERROR_CODES.FORBIDDEN, message: 'Controller arming key unavailable' },
            };
        }
        const service = await getService();
        const managed = ManagedInstallationServerOriginV1Schema.safeParse(context?.authorization);
        const response = await service.invoke(
            data,
            { signal: context?.signal, machineAdmission: context?.machineAdmission,
                executeEffects: effectExecution(RPC_METHODS.CAPABILITIES_INVOKE, data, context),
                ...(context?.machineAdmission && context.verifyMachineAdmissionCurrent ? {
                    machineSystemTaskResponse: { admission: context.machineAdmission,
                        callerAuthority: context.callerAuthority,
                        verifyCurrent: context.verifyMachineAdmissionCurrent, signal: context.signal },
                } : {}),
                ...(managed.success ? { managedInstallationAuthorization: managed.data } : {}) },
        );
        return context?.machineAdmission?.role === 'use' && data?.id === 'tool.systemTasks'
            ? projectIdentityFreeSystemTaskResponse(response, data.method) : response;
    }
    rpcHandlerManager.registerHandler(RPC_METHODS.CAPABILITIES_INVOKE, invokeRpc);

    function effectExecution(method: string, data: unknown,
        context?: import('@/api/rpc/types').RpcHandlerContext): CapabilityEffectExecution {
        return async <T>(effects: CapabilityEffects, execute: (source?: AgentSessionFactorySource) => Promise<T>, detectRequest?: CapabilitiesDetectRequest): Promise<T> => {
            if (effects.includes('machine_install')) {
                if (context?.machineAdmission?.role !== 'manage') {
                    throw new CapabilityError('Machine software installation requires Manage', RPC_ERROR_CODES.FORBIDDEN);
                }
                // Native Machine administration consumes the Home's admitted
                // role; it does not borrow a requester's private filesystem or
                // re-evaluate access after finite work has started.
                context.signal.throwIfAborted();
                return await execute();
            }
            // The service selected the entire effective request before any
            // private discovery. Its native owner runs that same request as the
            // requester, rather than lending this daemon's private environment.
            if (admission.executeRpc) {
                const names = [...new Set(detectRequest?.requests?.flatMap(request =>
                    request.id.startsWith('cli.') ? [request.id.slice(4)] : []) ?? [])];
                const lease = names.length ? tryAcquireAuthoritativePluginRuntimeRegistryLease() : null;
                let capabilitySessionFactories: AgentSessionFactoryObservations = {};
                try {
                    // The same applied runtime decides factory readiness once.
                    // Its facts travel over the existing private requester pipe;
                    // CLI and dependency discovery still run as that requester.
                    if (lease) {
                        const observations = await Promise.allSettled(names.map(name =>
                            observeCurrentAgentSessionFactory(name, { registry: lease.registry })));
                        capabilitySessionFactories = Object.fromEntries(observations.flatMap((observation, index) => {
                            if (observation.status === 'rejected' || observation.value && !observation.value.isCurrent()) return [];
                            return [[names[index]!, observation.value ? {
                                nativeAuthenticationRequired: observation.value.nativeAuthenticationRequired,
                            } : null]];
                        }));
                    }
                } finally { await lease?.release(); }
                const result = await admission.executeRpc(method, detectRequest ?? data,
                    context && names.length ? { ...context, capabilitySessionFactories } : context,
                    () => execute(names.length ? { observations: capabilitySessionFactories,
                        isCurrent: () => context?.signal?.aborted !== true } : undefined),
                    failure => { throw new CapabilityError(failure.error, failure.errorCode); }).catch<unknown>(async error => {
                    if (!isPluginError(error) || error.code !== 'member_not_prepared') throw error;
                    if (detectRequest) return readColdMemberInventory(detectRequest, context?.machineAdmission?.actorAccountId);
                    const preflightRequest = readAgentPreflightInventoryRequest(method, data);
                    const preflight = preflightRequest && await readColdMemberPreflight(preflightRequest);
                    if (preflight) return preflight;
                    throw error;
                });
                // This private pipe returns the same installed capability
                // service's response; no external caller supplies this value.
                return result as T;
            }
            if (effects.includes('private_read') || effects.includes('file_write')) {
                const failure = await admission.rpc(context);
                if (failure) throw new CapabilityError(failure.error, failure.errorCode);
            } else if (effects.includes('process')) {
                // No current capability has a process-only transport. Never
                // turn a future classification into unrestricted daemon spawn.
                throw new CapabilityError('Requester-bound capability execution is unavailable', 'agent_isolation_unavailable');
            }
            return await execute();
        };
    }
    return {
        invokeRpc,
        invoke: async (request, context) => (await getService()).invoke(request, context),
        stopWarmup: async () => {
            warmupStop?.abort();
            await warmup;
        },
    };

}
