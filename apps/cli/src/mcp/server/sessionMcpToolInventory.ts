import { canAskForRestrictedMember, withRestrictedMemberQuestion } from './restrictedMemberQuestion';
import { isDeepStrictEqual } from 'node:util';
import { isSessionHappierToolsEnabled } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import type { ActionId } from '@happier-dev/protocol';
import { readSessionMemoryEnabledV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { resolveSessionDefaultWorkspaceAddress } from '@/agent/tools/happierTools/actionToolContext';
import { resolveExecutionRunPublicBackendId } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { getActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { createSessionActionSettingsView, prepareSessionActionApprovalProfiles, type RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createMcpActionEnablementWithServerFeatureAvailability, isSessionWakeControlAvailable, resolveMcpVoiceActionTransport } from './createMcpActionEnablement';
import { mergeRequiredDirectActionIds, resolveProjectComputeDirectActionIds } from './projectComputeToolExposure';
import { prepareHappierMcpToolInventory } from './registerHappierMcpBuiltInTools';
import { readCliFeatureBuildPolicyInputs } from '@/features/featureBuildPolicy';
import { readCliLocalFeaturePolicySnapshot } from '@/features/featureLocalPolicy';
import { resolveCliFeatureDecisionEnvironment } from '@/features/featureDecisionInputs';
import { configuration } from '@/configuration';
import { filterPluginToolsForActiveAgentComposition } from '@/mcp/sessionMcpToolContext';
import { createDaemonPluginToolCatalogReader } from './daemonPluginToolCatalogReader';
import { projectOccurrenceBoundExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { logger } from '@/ui/logger';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';

const MAX_SHARED_BUILT_IN_INVENTORIES = 32;
// Share only immutable, context-independent first-party built-in presentation
// metadata across Sessions. Never retains plugin tools, Account/Session secrets,
// clients, or execution authority.
const sharedBuiltInPreparedInventories = new Map<string, ReturnType<typeof prepareHappierMcpToolInventory>>();

function buildSharedBuiltInInventoryKey(params: Readonly<{
    surface: 'agent' | 'voice';
    hasSessionId: boolean;
    hasSessionServerId: boolean;
    hasSessionMachineId: boolean;
    hasSessionRootPath: boolean;
    hasSessionWorkspace: boolean;
    builtInTools: readonly ReturnType<typeof createHappierToolInventory>['tools'][number][];
    actionToolNameToId: ReadonlyMap<string, string>;
}>): string {
    const contextMask = `${params.hasSessionId ? 1 : 0}${params.hasSessionServerId ? 1 : 0}${params.hasSessionMachineId ? 1 : 0}${params.hasSessionRootPath ? 1 : 0}${params.hasSessionWorkspace ? 1 : 0}`;
    const toolKeys = params.builtInTools
        .map((tool) => `${tool.name}:${params.actionToolNameToId.get(tool.name) ?? ''}`)
        .join(',');
    return `${params.surface}|${contextMask}|${toolKeys}`;
}

function isSharedPreparedInventoryMatching(
    cached: ReturnType<typeof prepareHappierMcpToolInventory>,
    rawBuiltInTools: readonly ReturnType<typeof createHappierToolInventory>['tools'][number][],
): boolean {
    if (cached.tools.length !== rawBuiltInTools.length) return false;
    for (let index = 0; index < rawBuiltInTools.length; index += 1) {
        const left = cached.tools[index];
        const right = rawBuiltInTools[index];
        if (
            left.name !== right.name
            || left.actionId !== right.actionId
            || left.inputSchema !== right.inputSchema
            || left.outputSchema !== right.outputSchema
            || left.title !== right.title
            || left.description !== right.description
            || left.contextualDefaults !== right.contextualDefaults
        ) {
            return false;
        }
    }
    return true;
}

const BUILD_POLICY_ENV_KEYS = [
    'HAPPIER_FEATURE_POLICY_ENV',
    'HAPPIER_EMBEDDED_POLICY_ENV',
    'HAPPIER_BUILD_FEATURES_ALLOW',
    'HAPPIER_BUILD_FEATURES_DENY',
] as const;

const LOCAL_POLICY_ENV_KEYS = [
    'HAPPIER_FEATURE_WORKFLOWS__ENABLED',
    'HAPPIER_FEATURE_AUTOMATIONS__ENABLED',
    'HAPPIER_FEATURE_BUG_REPORTS__ENABLED',
    'HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED',
    'HAPPIER_FEATURE_VOICE__ENABLED',
    'HAPPIER_FEATURE_VOICE_AGENT__ENABLED',
    'HAPPIER_FEATURE_VOICE_DAEMON_INFERENCE__ENABLED',
    'HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED',
    'HAPPIER_FEATURE_LOCAL_SERVICES__ENABLED',
    'HAPPIER_FEATURE_LOCAL_SERVICES_INVENTORY__ENABLED',
    'HAPPIER_FEATURE_LOCAL_SERVICES_MANAGED__ENABLED',
] as const;

function areStringArraysEqual(
    left: readonly string[] | undefined,
    right: readonly string[] | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) return false;
    }
    return true;
}

function areWorkspaceAddressesEqual(
    left: ReturnType<typeof resolveSessionDefaultWorkspaceAddress>,
    right: ReturnType<typeof resolveSessionDefaultWorkspaceAddress>,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return left.serverId === right.serverId
        && left.workspaceId === right.workspaceId
        && left.machineId === right.machineId
        && left.rootPath === right.rootPath;
}

/** Retain the bridge's admitted inventory until its actual policy/catalog inputs change. */
export function createSessionMcpToolInventory(params: Readonly<{
    client: HappyMcpSessionClient;
    happierToolsEnabled?: boolean;
    actionSettingsProvider: RuntimeActionSettingsProvider;
    hasAuthenticatedRuntime: boolean;
    authorityScope?: 'account' | 'session';
    requiredDirectActionIds?: readonly ActionId[];
    readSessionToolsBootstrap?: () => boolean;
    pluginRuntimeRegistryLease?: PluginRuntimeRegistryLease;
    /** Containing bridge lifetime, independent of replaceable native incarnations. */
    lifetimeSignal?: AbortSignal;
}>) {
    const env = resolveCliFeatureDecisionEnvironment();
    const listeners = new Set<() => Promise<void>>();
    // Compute env-derived policies once at construction; only re-evaluate if their
    // underlying env keys (e.g. test `vi.stubEnv`) or organizationPolicy actually change.
    let cachedBuildPolicyEnv = BUILD_POLICY_ENV_KEYS.map((key) => env[key]);
    let cachedOrganizationPolicy = configuration.organizationPolicy;
    let buildPolicy = readCliFeatureBuildPolicyInputs(env);
    let cachedLocalPolicyEnv = LOCAL_POLICY_ENV_KEYS.map((key) => env[key]);
    let localPolicy = readCliLocalFeaturePolicySnapshot(env);
    const readBuildPolicy = () => {
        const nextOrganizationPolicy = configuration.organizationPolicy;
        let changed = nextOrganizationPolicy !== cachedOrganizationPolicy;
        if (!changed) {
            for (let index = 0; index < BUILD_POLICY_ENV_KEYS.length; index += 1) {
                if (env[BUILD_POLICY_ENV_KEYS[index]] !== cachedBuildPolicyEnv[index]) {
                    changed = true;
                    break;
                }
            }
        }
        if (changed) {
            cachedOrganizationPolicy = nextOrganizationPolicy;
            cachedBuildPolicyEnv = BUILD_POLICY_ENV_KEYS.map((key) => env[key]);
            buildPolicy = readCliFeatureBuildPolicyInputs(env);
        }
        return buildPolicy;
    };
    const readLocalPolicy = () => {
        let changed = false;
        for (let index = 0; index < LOCAL_POLICY_ENV_KEYS.length; index += 1) {
            if (env[LOCAL_POLICY_ENV_KEYS[index]] !== cachedLocalPolicyEnv[index]) {
                changed = true;
                break;
            }
        }
        if (changed) {
            cachedLocalPolicyEnv = LOCAL_POLICY_ENV_KEYS.map((key) => env[key]);
            localPolicy = readCliLocalFeaturePolicySnapshot(env);
        }
        return localPolicy;
    };
    const actionInvocation = params.client.getRunActionInvocation?.();
    const surface = actionInvocation?.surface === 'voice' ? 'voice' : 'agent';
    const voiceActionTransport = resolveMcpVoiceActionTransport(actionInvocation, env);
    const daemonCatalog: Readonly<{
        read: NonNullable<HappyMcpSessionClient['readDaemonPluginToolCatalog']>;
        dispose?: () => void;
    }> = params.client.readDaemonPluginToolCatalog
        ? { read: params.client.readDaemonPluginToolCatalog }
        : createDaemonPluginToolCatalogReader({
            subscribeChanges: listener => params.client.subscribeDaemonPluginCatalogChanges?.(listener),
            getConnectionEpoch: params.client.getEphemeralStreamConnectionEpoch
                ? () => params.client.getEphemeralStreamConnectionEpoch?.() : undefined,
            isSignalReady: () => params.client.isDaemonPluginCatalogSignalReady?.(),
            getLifetimeSignal: () => params.lifetimeSignal ?? params.client.getRuntimeLifetimeSignal?.(),
        });
    let cachedLeaseRegistry: PluginRuntimeRegistryLease['registry'] | undefined;
    let cachedLeaseCatalog: readonly ProjectedPluginToolCatalogEntry[] | undefined;
    const readRawPluginToolCatalog = async (signal?: AbortSignal): Promise<readonly ProjectedPluginToolCatalogEntry[]> => {
        signal?.throwIfAborted();
        await prepareSessionActionApprovalProfiles(params.actionSettingsProvider, params.client.getMetadataSnapshot?.(), signal);
        if (!(params.happierToolsEnabled ?? isSessionHappierToolsEnabled(params.client.getMetadataSnapshot?.()))) return [];
        if (params.pluginRuntimeRegistryLease) {
            const registry = params.pluginRuntimeRegistryLease.registry;
            if (cachedLeaseRegistry !== registry || !cachedLeaseCatalog) {
                cachedLeaseRegistry = registry;
                cachedLeaseCatalog = projectOccurrenceBoundExecutablePluginToolCatalog(registry);
            }
            return cachedLeaseCatalog;
        }
        return daemonCatalog.read(signal);
    };
    const readPluginToolCatalog = async (signal?: AbortSignal) => filterPluginToolsForActiveAgentComposition(
        await readRawPluginToolCatalog(signal),
        params.client.getActiveAgentCompositionToolSelection?.(),
    );
    const sessionActionSettings = withRestrictedMemberQuestion(createSessionActionSettingsView(params.actionSettingsProvider,
        () => params.client.getMetadataSnapshot?.(), surface, params.client.readCodingPromptBehavior),
        () => canAskForRestrictedMember(params.client, surface, params.authorityScope));
    const readInputs = (pluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[]) => {
        const location = params.client.getCurrentSessionLocation?.();
        const metadata = params.client.getMetadataSnapshot?.();
        const backendTarget = params.client.getBackendTarget?.() ?? null;
        const agentId = backendTarget
            ? resolveExecutionRunPublicBackendId(backendTarget)
            : (typeof metadata?.flavor === 'string' && metadata.flavor.trim().length > 0 ? metadata.flavor.trim() : null);
        const serverFeatures = params.client.getServerFeaturesSnapshot?.();
        const serverBinding = params.client.getServerBinding?.();
        const serverIdentityId = readServerIdentityIdFromFeaturesSnapshot(serverFeatures) ?? null;
        const projectAccountRows = getActiveProjectAccountRowsSnapshot();
        const sessionWorkspace = resolveSessionDefaultWorkspaceAddress({
            serverId: serverBinding?.serverId ?? null,
            serverIdentityId,
            metadata,
            machineId: location?.machineId ?? null,
            rootPath: location?.path ?? null,
            workspaceRefs: projectAccountRows?.workspaceRefs,
            workspaceRefsScopeKey: projectAccountRows?.scopeKey ?? null,
        });
        const requiredDirectActionIds = mergeRequiredDirectActionIds(
            params.requiredDirectActionIds,
            resolveProjectComputeDirectActionIds({
                surface,
                sessionRootPath: location?.path ?? null,
                sessionWorkspace,
                projectAccountRows,
            }),
        );
        return {
            actionsSettings: sessionActionSettings.getActionsSettings(),
            serverFeatures,
            agentId,
            sessionMemoryEnabled: surface === 'voice' ? undefined : readSessionMemoryEnabledV1(metadata),
            happierToolsEnabled: params.happierToolsEnabled ?? isSessionHappierToolsEnabled(metadata),
            sessionToolsBootstrap: params.readSessionToolsBootstrap?.(),
            sessionWakeAvailable: isSessionWakeControlAvailable(params.client),
            sessionServerId: serverBinding?.serverId ?? null,
            sessionMachineId: location?.machineId ?? null,
            sessionRootPath: location?.path ?? null,
            sessionWorkspace,
            requiredDirectActionIds,
            buildPolicy: readBuildPolicy(),
            localPolicy: readLocalPolicy(),
            pluginToolCatalog,
        };
    };
    type InventoryInputs = ReturnType<typeof readInputs>;
    let previous: InventoryInputs | undefined;
    let previousRaw: Pick<InventoryInputs, 'actionsSettings' | 'serverFeatures' | 'buildPolicy' | 'localPolicy' | 'pluginToolCatalog'> | undefined;
    let inventory: ReturnType<typeof prepareHappierMcpToolInventory> | undefined;
    const areInputsEqual = (inputs: InventoryInputs): boolean => {
        if (!previous || !previousRaw) return false;
        if (
            previous.agentId !== inputs.agentId
            || previous.sessionMemoryEnabled !== inputs.sessionMemoryEnabled
            || previous.happierToolsEnabled !== inputs.happierToolsEnabled
            || previous.sessionToolsBootstrap !== inputs.sessionToolsBootstrap
            || previous.sessionWakeAvailable !== inputs.sessionWakeAvailable
            || previous.sessionServerId !== inputs.sessionServerId
            || previous.sessionMachineId !== inputs.sessionMachineId
            || previous.sessionRootPath !== inputs.sessionRootPath
            || !areStringArraysEqual(previous.requiredDirectActionIds, inputs.requiredDirectActionIds)
            || !areWorkspaceAddressesEqual(previous.sessionWorkspace, inputs.sessionWorkspace)
        ) {
            return false;
        }
        if (
            previousRaw.buildPolicy !== inputs.buildPolicy
            && !isDeepStrictEqual(previous.buildPolicy, inputs.buildPolicy)
        ) {
            return false;
        }
        if (
            previousRaw.localPolicy !== inputs.localPolicy
            && !isDeepStrictEqual(previous.localPolicy, inputs.localPolicy)
        ) {
            return false;
        }
        if (
            previousRaw.actionsSettings !== inputs.actionsSettings
            && !isDeepStrictEqual(previous.actionsSettings, inputs.actionsSettings)
        ) {
            return false;
        }
        if (
            previousRaw.serverFeatures !== inputs.serverFeatures
            && !isDeepStrictEqual(previous.serverFeatures, inputs.serverFeatures)
        ) {
            return false;
        }
        if (
            previousRaw.pluginToolCatalog !== inputs.pluginToolCatalog
            && !isDeepStrictEqual(previous.pluginToolCatalog, inputs.pluginToolCatalog)
        ) {
            return false;
        }
        previousRaw = {
            actionsSettings: inputs.actionsSettings,
            serverFeatures: inputs.serverFeatures,
            buildPolicy: inputs.buildPolicy,
            localPolicy: inputs.localPolicy,
            pluginToolCatalog: inputs.pluginToolCatalog,
        };
        return true;
    };
    const readInventory = (pluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[]) => {
        const inputs = readInputs(pluginToolCatalog);
        // Daemon transport and scoped policy readers can return new objects for
        // the same snapshot. Short-circuit on reference equality first, then
        // compare their actual facts (including occurrence fences) before rebuilding.
        if (!inventory || !areInputsEqual(inputs)) {
            const previousInventory = inventory;
            const snapshot = structuredClone(inputs);
            const isActionEnabled = createMcpActionEnablementWithServerFeatureAvailability({
                actionSettingsProvider: { getActionsSettings: () => inputs.actionsSettings },
                surface,
                hasAuthenticatedRuntime: params.hasAuthenticatedRuntime,
                voiceActionTransport,
                authorityScope: params.authorityScope,
                sessionToolsBootstrap: inputs.sessionToolsBootstrap,
                readAgentId: () => inputs.agentId,
                readSessionMemoryEnabled: () => inputs.sessionMemoryEnabled,
                readSessionWakeAvailable: () => inputs.sessionWakeAvailable,
                readServerFeaturesSnapshot: () => inputs.serverFeatures,
                env,
            });
            const rawInventory = createHappierToolInventory({
                surface, isActionEnabled, actionsSettings: inputs.actionsSettings,
                sessionToolsBootstrap: inputs.sessionToolsBootstrap,
                happierToolsEnabled: inputs.happierToolsEnabled,
                pluginToolCatalog, requiredDirectActionIds: inputs.requiredDirectActionIds,
            });
            const builtInTools = rawInventory.tools.filter((tool) => !tool.toolId);
            const pluginTools = rawInventory.tools.filter((tool) => Boolean(tool.toolId));
            const sharedKey = buildSharedBuiltInInventoryKey({
                surface,
                hasSessionId: params.client.sessionId.trim().length > 0,
                hasSessionServerId: Boolean(inputs.sessionServerId?.trim()),
                hasSessionMachineId: typeof inputs.sessionMachineId === 'string' && inputs.sessionMachineId.trim().length > 0,
                hasSessionRootPath: typeof inputs.sessionRootPath === 'string' && inputs.sessionRootPath.trim().length > 0,
                hasSessionWorkspace: inputs.sessionWorkspace !== null,
                builtInTools,
                actionToolNameToId: rawInventory.actionToolNameToId,
            });
            const shared = sharedBuiltInPreparedInventories.get(sharedKey);
            if (shared && isSharedPreparedInventoryMatching(shared, builtInTools)) {
                if (pluginTools.length === 0) {
                    inventory = shared;
                } else {
                    const pluginActionToolNameToId = new Map<string, string>();
                    for (const tool of pluginTools) {
                        const actionId = rawInventory.actionToolNameToId.get(tool.name);
                        if (actionId) pluginActionToolNameToId.set(tool.name, actionId);
                    }
                    const preparedPlugins = prepareHappierMcpToolInventory({
                        sessionId: params.client.sessionId,
                        sessionServerId: inputs.sessionServerId,
                        sessionMachineId: inputs.sessionMachineId,
                        sessionRootPath: inputs.sessionRootPath,
                        sessionWorkspace: inputs.sessionWorkspace,
                        inventory: {
                            ...rawInventory,
                            tools: pluginTools,
                            actionToolNameToId: pluginActionToolNameToId,
                        },
                    });
                    const pluginRegByTool = new Map(preparedPlugins.registrations.map((reg) => [reg.tool, reg] as const));
                    let builtInIndex = 0;
                    const mergedRegistrations: ReturnType<typeof prepareHappierMcpToolInventory>['registrations'][number][] = [];
                    for (const tool of rawInventory.tools) {
                        if (!tool.toolId) {
                            mergedRegistrations.push(shared.registrations[builtInIndex++]!);
                        } else {
                            const reg = pluginRegByTool.get(tool);
                            if (reg) mergedRegistrations.push(reg);
                        }
                    }
                    inventory = {
                        ...rawInventory,
                        tools: mergedRegistrations.map(({ tool }) => tool),
                        actionToolNameToId: new Map(
                            mergedRegistrations.flatMap(({ tool, actionId }) => (actionId ? [[tool.name, actionId] as const] : [])),
                        ),
                        registrations: mergedRegistrations,
                    };
                }
            } else {
                const prepared = prepareHappierMcpToolInventory({
                    sessionId: params.client.sessionId,
                    sessionServerId: inputs.sessionServerId,
                    sessionMachineId: inputs.sessionMachineId,
                    sessionRootPath: inputs.sessionRootPath,
                    sessionWorkspace: inputs.sessionWorkspace,
                    inventory: rawInventory,
                });
                const builtInRegistrations = pluginTools.length === 0
                    ? prepared.registrations
                    : prepared.registrations.filter((reg) => !reg.tool.toolId);
                const immutableBuiltIn = Object.freeze({
                    ...prepared,
                    tools: Object.freeze(builtInRegistrations.map((reg) => reg.tool)),
                    actionToolNameToId: pluginTools.length === 0
                        ? prepared.actionToolNameToId
                        : new Map(
                            builtInRegistrations.flatMap(({ tool, actionId }) => (actionId ? [[tool.name, actionId] as const] : [])),
                        ),
                    registrations: Object.freeze([...builtInRegistrations]),
                });
                if (sharedBuiltInPreparedInventories.size >= MAX_SHARED_BUILT_IN_INVENTORIES) {
                    const oldestKey = sharedBuiltInPreparedInventories.keys().next().value;
                    if (oldestKey !== undefined) sharedBuiltInPreparedInventories.delete(oldestKey);
                }
                sharedBuiltInPreparedInventories.set(sharedKey, immutableBuiltIn);
                inventory = pluginTools.length === 0 ? immutableBuiltIn : prepared;
            }
            previous = snapshot;
            previousRaw = {
                actionsSettings: inputs.actionsSettings,
                serverFeatures: inputs.serverFeatures,
                buildPolicy: inputs.buildPolicy,
                localPolicy: inputs.localPolicy,
                pluginToolCatalog: inputs.pluginToolCatalog,
            };
            const presentation = (value: NonNullable<typeof inventory>) => value.registrations.map(({ tool, meta }) => ({
                ...meta,
                name: tool.name,
                inputSchema: zodSchemaToJsonSchemaObject(meta.inputSchema, { target: 'draft-7', reused: 'ref' }),
                ...(meta.outputSchema ? { outputSchema: zodSchemaToJsonSchemaObject(meta.outputSchema, { target: 'draft-7', reused: 'ref' }) } : {}),
            }));
            if (previousInventory && listeners.size > 0 && !isDeepStrictEqual(presentation(previousInventory), presentation(inventory))) {
                void Promise.all([...listeners].map(notify => notify()))
                    .catch(error => logger.warnLocalFile('[happierMCP] Tool catalog notification failed', error));
            }
        }
        return inventory;
    };
    const unsubscribeCatalogChanges = daemonCatalog.read.subscribeChanges?.(() => {
        void readPluginToolCatalog(params.lifetimeSignal).then(readInventory)
            .catch(error => logger.warnLocalFile('[happierMCP] Tool catalog refresh failed', error));
    });
    return Object.assign(readInventory, {
        readPluginToolCatalog,
        subscribeChanges(listener: () => Promise<void>) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        dispose: () => { listeners.clear(); unsubscribeCatalogChanges?.(); daemonCatalog.dispose?.(); },
    });
}
