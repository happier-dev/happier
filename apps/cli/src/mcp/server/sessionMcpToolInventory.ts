import { isDeepStrictEqual } from 'node:util';
import { isSessionHappierToolsEnabled } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import type { ActionId } from '@happier-dev/protocol';
import { readSessionMemoryEnabledV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { resolveSessionDefaultWorkspaceAddress } from '@/agent/tools/happierTools/actionToolContext';
import { readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { getActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { createSessionActionSettingsView, type RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveSessionApprovalProfileReferenceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { createMcpActionEnablementWithServerFeatureAvailability } from './createMcpActionEnablement';
import { mergeRequiredDirectActionIds, resolveProjectComputeDirectActionIds } from './projectComputeToolExposure';
import { prepareHappierMcpToolInventory } from './registerHappierMcpBuiltInTools';
import { readCliFeatureBuildPolicyInputs } from '@/features/featureBuildPolicy';
import { readCliLocalFeaturePolicySnapshot } from '@/features/featureLocalPolicy';
import { resolveCliFeatureDecisionEnvironment } from '@/features/featureDecisionInputs';
import { configuration } from '@/configuration';
import { readDaemonPluginCatalog } from '@/daemon/controlClient';
import { DaemonPluginToolCatalogUnavailableError } from '../pluginToolCatalogError';
import { DaemonPluginCatalogProjectionSchema, type DaemonPluginCatalogProjection } from '@/plugins/daemon/catalogProjection';
import { projectOccurrenceBoundExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';

const MAX_SHARED_BUILT_IN_INVENTORIES = 32;
// Share only immutable, context-independent first-party built-in presentation
// metadata across Sessions. Never retains plugin tools, Account/Session secrets,
// clients, or execution authority.
const sharedBuiltInPreparedInventories = new Map<string, ReturnType<typeof prepareHappierMcpToolInventory>>();

function buildSharedBuiltInInventoryKey(params: Readonly<{
    surface: 'agent' | 'voice';
    hasSessionId: boolean;
    hasSessionMachineId: boolean;
    hasSessionRootPath: boolean;
    hasSessionWorkspace: boolean;
    builtInTools: readonly ReturnType<typeof createHappierToolInventory>['tools'][number][];
    actionToolNameToId: ReadonlyMap<string, string>;
}>): string {
    const contextMask = `${params.hasSessionId ? 1 : 0}${params.hasSessionMachineId ? 1 : 0}${params.hasSessionRootPath ? 1 : 0}${params.hasSessionWorkspace ? 1 : 0}`;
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
    const surface = params.client.getRunActionInvocation?.()?.surface === 'voice' ? 'voice' : 'agent';
    let latestProjection: DaemonPluginCatalogProjection | undefined;
    let catalog: Readonly<{ tools: readonly ProjectedPluginToolCatalogEntry[];
        projection: DaemonPluginCatalogProjection | undefined; connectionEpoch: number | undefined; signalReady: boolean }> | undefined;
    let readingCatalog: Promise<void> | undefined;
    let unsubscribe: (() => void) | undefined;
    let lifetime: AbortSignal | null | undefined;
    let disposed = false;
    const dispose = () => {
        disposed = true;
        unsubscribe?.();
        lifetime?.removeEventListener('abort', dispose);
    };
    const subscribe = () => {
        if (unsubscribe || disposed) return;
        unsubscribe = params.client.subscribeDaemonPluginCatalogChanges?.(projection => {
            if (latestProjection?.runtimeId === projection.runtimeId
                && latestProjection.contributionRegistryProjectionRevision >= projection.contributionRegistryProjectionRevision) return;
            latestProjection = projection;
        });
        // Native handlers are registered before their runtime exists. Bind its
        // existing lifetime at first use, not during that earlier registration.
        lifetime = params.lifetimeSignal ?? params.client.getRuntimeLifetimeSignal?.();
        if (lifetime?.aborted) dispose();
        else lifetime?.addEventListener('abort', dispose, { once: true });
    };
    const canRetainCatalog = () => !disposed && Boolean(unsubscribe && params.client.getEphemeralStreamConnectionEpoch);
    const isCatalogCurrent = () => catalog?.projection !== undefined && canRetainCatalog()
        && catalog.signalReady && params.client.isDaemonPluginCatalogSignalReady?.() === true
        && catalog.connectionEpoch === params.client.getEphemeralStreamConnectionEpoch?.()
        && (catalog.projection === latestProjection || isDeepStrictEqual(catalog.projection, latestProjection));
    const awaitCatalogRead = (pending: Promise<void>, signal?: AbortSignal) => {
        if (!signal) return pending;
        return new Promise<void>((resolve, reject) => {
            const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
            signal.addEventListener('abort', abort, { once: true });
            void pending.then(
                () => { signal.removeEventListener('abort', abort); resolve(); },
                (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); },
            );
            if (signal.aborted) abort();
        });
    };
    const readPluginToolCatalog = async (signal?: AbortSignal): Promise<readonly ProjectedPluginToolCatalogEntry[]> => {
        signal?.throwIfAborted();
        if (resolveSessionApprovalProfileReferenceV1(params.client.getMetadataSnapshot?.() ?? {})) {
            await params.actionSettingsProvider.prepareApprovalProfiles?.(signal);
        }
        if (!(params.happierToolsEnabled ?? isSessionHappierToolsEnabled(params.client.getMetadataSnapshot?.()))) return [];
        if (params.pluginRuntimeRegistryLease) {
            return projectOccurrenceBoundExecutablePluginToolCatalog(params.pluginRuntimeRegistryLease.registry);
        }
        subscribe();
        while (!isCatalogCurrent()) {
            signal?.throwIfAborted();
            if (!readingCatalog) {
                const hintAtStart = latestProjection;
                const connectionEpoch = params.client.getEphemeralStreamConnectionEpoch?.();
                const signalReady = params.client.isDaemonPluginCatalogSignalReady?.() === true;
                // Catalog work is shared by concurrent RPC callers. Only the
                // containing lifetime can cancel its producer. A cancelled turn must not
                // retire discovery or another caller's shared catalog work;
                // each request's signal cancels that request's wait below.
                const producerSignal = params.lifetimeSignal ?? params.client.getRuntimeLifetimeSignal?.() ?? undefined;
                readingCatalog = (async () => {
                    const response = await readDaemonPluginCatalog({ selection: 'tools', ...(producerSignal ? { signal: producerSignal } : {}) }).catch(() => ({ kind: 'unavailable' as const }));
                    if (response.kind !== 'available') throw new DaemonPluginToolCatalogUnavailableError();
                    const parsed = DaemonPluginCatalogProjectionSchema.safeParse(response.projection);
                    const projection = parsed.success ? parsed.data : undefined;
                    catalog = { tools: response.tools, projection, connectionEpoch, signalReady };
                    // A read supersedes a hint observed before it, not one that
                    // arrived while it was pending. The latter needs a fresh read.
                    if (latestProjection === hintAtStart || projection?.runtimeId === latestProjection?.runtimeId
                        && projection !== undefined && latestProjection !== undefined
                        && projection.contributionRegistryProjectionRevision >= latestProjection.contributionRegistryProjectionRevision) {
                        latestProjection = projection;
                    }
                })().finally(() => { readingCatalog = undefined; });
            }
            await awaitCatalogRead(readingCatalog, signal);
            signal?.throwIfAborted();
            // Incumbent daemons without this signal contract retain the original
            // per-request freshness behavior. No guessed revision or TTL.
            if (!canRetainCatalog() || !catalog?.projection || !catalog.signalReady) break;
        }
        if (!catalog) throw new DaemonPluginToolCatalogUnavailableError();
        return catalog.tools;
    };
    const sessionActionSettings = createSessionActionSettingsView(params.actionSettingsProvider,
        () => params.client.getMetadataSnapshot?.(), surface);
    const readInputs = (pluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[]) => {
        const location = params.client.getCurrentSessionLocation?.();
        const metadata = params.client.getMetadataSnapshot?.();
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
            sessionMemoryEnabled: surface === 'voice' ? undefined : readSessionMemoryEnabledV1(metadata),
            happierToolsEnabled: params.happierToolsEnabled ?? isSessionHappierToolsEnabled(metadata),
            sessionToolsBootstrap: params.readSessionToolsBootstrap?.(),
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
            previous.sessionMemoryEnabled !== inputs.sessionMemoryEnabled
            || previous.happierToolsEnabled !== inputs.happierToolsEnabled
            || previous.sessionToolsBootstrap !== inputs.sessionToolsBootstrap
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
            const snapshot = structuredClone(inputs);
            const isActionEnabled = createMcpActionEnablementWithServerFeatureAvailability({
                actionSettingsProvider: { getActionsSettings: () => inputs.actionsSettings },
                surface,
                hasAuthenticatedRuntime: params.hasAuthenticatedRuntime,
                authorityScope: params.authorityScope,
                sessionToolsBootstrap: inputs.sessionToolsBootstrap,
                readSessionMemoryEnabled: () => inputs.sessionMemoryEnabled,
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
        }
        return inventory;
    };
    return Object.assign(readInventory, { readPluginToolCatalog, dispose });
}
