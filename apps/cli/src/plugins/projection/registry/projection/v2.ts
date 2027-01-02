import { z } from 'zod/mini';
import type {
    PluginContributionIntrospectionProjectionV1,
    PluginDiagnosticRecordV1,
    PluginActionPresentUserGatePolicy,
    PluginProjectionBrandAssetV2,
    PluginProjectionInstalledPackageV2,
    PluginProjectionV2,
    PluginMachineExecutionOriginV1,
} from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readDeclaredAgentTitle } from '@happier-dev/agents/declaredAgentTitle';
import { readMountedActionContributions } from './mountedActions';
import { projectPluginContributionSource } from './sourceMetadata';
import { isDynamicPluginResourceContributionV2, PluginResourceKindV2Schema, PluginDynamicResourceScopeV1Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { PluginActionDeclaredExecutionV2Schema, PluginActionScopeV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { getPluginMachineExecutionOriginRef, PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginSettingsProjectionError } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { AgentProviderRequirementsV1Schema } from '@happier-dev/protocol/providers/compatibility/v1';

import type { PluginCatalogEntry } from '@/plugins/projection/catalog/installed';
import { isWriterClaimLayoutRefusal, type PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import type { PluginFinalPolicyCurrentRuntime } from '@/plugins/runtime/policy/facts';
import { projectTargetActionPresentUserAuthorizationFacts } from '@/plugins/runtime/policy/evaluate';
import type {
    ResolvedActionContribution,
    ResolvedContributionRegistry,
    ResolvedContributionProvenance,
    ResolvedContributionSource,
    ResolvedContributionSourceKind,
    ResolvedAgentContribution,
} from '../types';
import {
    buildPluginProjectionFamilyV2,
    buildPluginProjectionFamiliesByIdV2,
} from '@/plugins/projection/families';
import { managedDependenciesProjectionFamily } from '../managedDependencies';
import { accountCollectionsProjectionFamily } from '../accountCollections';
import { mcpProjectionFamily } from '../mcp';
import { scmBackendProjectionFamily } from '../scmBackends';
import { scmHostingProviderProjectionFamily } from '../scmHostingProviders';
import {
    pluginUiProjectionFamily,
    type PluginUiProjectionHostRuntimeContext,
} from '../ui/projection';
import { collectResolvedGeneratedReactNativeClientContributionArtifactOwners } from '../ui/generatedUiArtifactOwners';
import { pluginBrowserProjectionFamily } from '../browser';
import { providerProjectionFamily } from '../providers';
import { readAgentPrimaryRuntime } from '../agentContributionDefinition';
import { connectedAccountProjectionFamily } from '../connectedAccounts';
import { voiceProviderProjectionFamily } from '../voiceDeclarations';
import { rolesProjectionFamily } from '../roles';
import { systemToolsProjectionFamily } from '../systemTools';
import { workflowsProjectionFamily } from '../workflows';
import { inputTypesProjectionFamily } from '../inputTypes';
import { botTemplatesProjectionFamily } from '../botTemplates';
import { crewsProjectionFamily } from '../crews';
import { atmospherePicturesProjectionFamily } from '../atmospherePictures';
import { soundsProjectionFamily } from '../sounds';
import { themesProjectionFamily } from '../themes';
import { registrySourcesProjectionFamily } from '../registrySources';
import { backupDestinationsProjectionFamily } from '../backupDestinations';
import { deploymentTargetsProjectionFamily } from '../deploymentTargets';
import { subjectKindsProjectionFamily } from '../subjectKinds';
import { healthCheckKindsProjectionFamily } from '../healthCheckKinds';
import { storeKindsProjectionFamily } from '../storeKinds';
import { machineRecipesProjectionFamily, machineSetupPresetsProjectionFamily } from '../machineRecipes';
import { languageServersProjectionFamily } from '../languageServers';
import { skillsProjectionFamily } from '../skills';
import { machineProvisionersProjectionFamily } from '../machineProvisioners';
import { accessProvidersProjectionFamily } from '../accessProviders';
import { dragSourcesProjectionFamily, dropTargetsProjectionFamily } from '../entityDragDrop';
import { workItemsProjectionFamily } from '../workItems';
import { notificationCategoriesProjectionFamily } from '../notificationCategories';
import {
    composerAttachmentsProjectionFamily,
    composerControlsProjectionFamily,
    composerRegionsProjectionFamily,
} from '../composer';
import {
    buildPluginContributionIntrospectionQualifiedId,
    enrichPluginDiagnosticRecord,
    projectPluginCompatibilityDiagnostics,
    projectPluginContributionIntrospection,
} from '@/plugins/projection/introspection/project';
import { mapPluginSourceToDiagnosticSource } from '@/plugins/projection/introspection/source';
import {
    CLIENT_READ_INTROSPECTION_FAMILIES,
    type PluginTargetActivationIntrospectionSnapshot,
} from '@/plugins/projection/introspection/targetActivationFacts';
import {
    PluginLocalSettingsDeclarationError,
    admitLocalSettingsDeclarations,
} from '@/plugins/settings/localSettingsContributions';
import { resolveNotificationChannelSettingsContributions } from '@/plugins/settings/notificationChannelSettings';
import { deriveRegistryConnectedAccountPurposeAuthorizations } from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';

function readOptionalString(value: unknown): string | undefined {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized.length > 0 ? normalized : undefined;
}

function readLocalizedText(value: unknown): string | undefined {
    if (typeof value === 'string') return readOptionalString(value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return readOptionalString((value as Readonly<{ fallback?: unknown }>).fallback);
}

function qualifiedProjectionKey(pluginId: string, localId: string): string {
    return buildQualifiedPluginContributionKey(createPluginContributionIdentity({ pluginId, localId }));
}

function readAgentTitle(agent: ResolvedAgentContribution): string | undefined {
    return readDeclaredAgentTitle(agent.richDefinition?.definition.title) ?? undefined;
}

function readAgentSubtitle(agent: ResolvedAgentContribution): string | undefined {
    const rich = agent.richDefinition;
    if (!rich) return undefined;
    return readLocalizedText(rich.definition.description);
}

function readAgentProjectionDefinition(
    agent: ResolvedAgentContribution,
): Readonly<Record<string, unknown>> {
    return (agent.richDefinition?.definition ?? agent.definition) as Readonly<Record<string, unknown>>;
}

function readAgentProjectionCatalogAgentId(
    definition: Readonly<Record<string, unknown>>,
): string | undefined {
    return readOptionalString(definition.catalogAgentId);
}

function readAgentProviderOwnedEnvironmentKeys(
    definition: Readonly<Record<string, unknown>>,
): readonly string[] {
    const providerRequirements = definition.providerRequirements;
    if (!providerRequirements || typeof providerRequirements !== 'object' || Array.isArray(providerRequirements)) return [];
    const authIsolation = Reflect.get(providerRequirements, 'authIsolation');
    if (!authIsolation || typeof authIsolation !== 'object' || Array.isArray(authIsolation)) return [];
    const ownedEnvKeys = Reflect.get(authIsolation, 'ownedEnvKeys');
    return Array.isArray(ownedEnvKeys)
        ? ownedEnvKeys.filter((key): key is string => typeof key === 'string')
        : [];
}

/**
 * Carries the Agent's declared client UI-behavior descriptor onto the wire.
 * The daemon never interprets it: the client owns the single fail-closed
 * descriptor interpreter, and this is the only runtime channel an installed
 * Agent has to reach it.
 */
/**
 * Collects the Agents that own an MCP discovery source.
 *
 * Ownership is the declaration's `metadata.agentId` — never the contribution's
 * plugin-chosen local id — exactly as the daemon's detection resolves it in
 * `apps/cli/src/mcp/providerDetection/detectProviderMcpServers.ts`.
 */
/**
 * Carries the Agent's declared client UI-behavior descriptor onto the wire.
 * The daemon never interprets it: the client owns the single fail-closed
 * descriptor interpreter, and this is the only runtime channel an installed
 * Agent has to reach it.
 */
function projectAgentUiBehavior(
    agent: ResolvedAgentContribution,
): PluginProjectionV2['agentsById'][string]['ui'] {
    return agent.richDefinition?.definition.ui;
}

function projectAgentExternalSessions(
    agent: ResolvedAgentContribution,
    generation: number,
    externalSessionNativeImport: boolean,
): PluginProjectionV2['agentsById'][string]['externalSessions'] {
    const identity = agent.identity;
    const definition = agent.richDefinition?.definition;
    const surfaces = definition?.capabilities.surfaces ?? [];
    const externalSession = definition?.surfaces?.externalSession;
    const sources = externalSession?.sources ?? [];
    if (
        !identity
        || !surfaces.includes('externalSessions')
        || sources.length === 0
    ) {
        return undefined;
    }
    return {
        agent: identity,
        generation,
        operations: {
            listCandidates: true,
            resolveLinkIdentity: true,
            pageTranscript: true,
            readAfterTranscript: true,
        },
        sources: externalSessionNativeImport ? sources : sources.map(source => {
            if (!source.nativeImportFrom && !source.nativeImportExcludedLinkData) return source;
            const released: typeof source = { ...source };
            delete released.nativeImportFrom;
            delete released.nativeImportExcludedLinkData;
            return released;
        }),
    };
}

function resolveActionSurfaces(
    surfaces: Readonly<Record<string, unknown>>,
): ('agent' | 'mcp' | 'cli' | 'ui' | 'plugin' | 'voice')[] {
    const projected = new Set<'agent' | 'mcp' | 'cli' | 'ui' | 'plugin' | 'voice'>();
    if (surfaces.cli === true) {
        projected.add('cli');
    }
    if (surfaces.mcp === true) {
        projected.add('mcp');
    }
    if (surfaces.agent === true) {
        projected.add('agent');
    }
    if (surfaces.ui === true) {
        projected.add('ui');
    }
    if (surfaces.plugin === true) {
        projected.add('plugin');
    }
    if (surfaces.voice === true) {
        projected.add('voice');
    }
    return [...projected];
}

const ActionScopesV2Schema = z.array(PluginActionScopeV2Schema).check(z.minLength(1));

function resolveActionScopes(
    action: ResolvedActionContribution,
): PluginProjectionV2['actionsById'][string]['scopes'] {
    // Scope is a manifest-declared semantic fact. Surface only controls where
    // an Action can be invoked; deriving scope from it silently rewrites the
    // current qualified Action's host context.
    return ActionScopesV2Schema.parse(
        action.definition.scopes,
    );
}

type ValidatedExecutionOriginCache = Map<string, PluginMachineExecutionOriginV1 | undefined>;
type IndexedPurposeScopes = ReadonlyMap<string, ReturnType<typeof deriveRegistryConnectedAccountPurposeAuthorizations>[number]>;
type ParsedActionExecutions = Map<ResolvedActionContribution, ReturnType<typeof PluginActionDeclaredExecutionV2Schema.safeParse>>;

function resolveValidatedExecutionOrigin(
    pluginId: string,
    pluginExecutionOriginsByPluginId: Readonly<Record<string, PluginMachineExecutionOriginV1>> | undefined,
    cache: ValidatedExecutionOriginCache,
): PluginMachineExecutionOriginV1 | undefined {
    if (!pluginExecutionOriginsByPluginId) return undefined;
    if (cache.has(pluginId)) return cache.get(pluginId);
    const raw = pluginExecutionOriginsByPluginId[pluginId];
    if (raw === undefined) {
        cache.set(pluginId, undefined);
        return undefined;
    }
    const parsedOrigin = PluginMachineExecutionOriginV1Schema.safeParse(raw);
    const validated = parsedOrigin.success && getPluginMachineExecutionOriginRef(parsedOrigin.data).pluginId === pluginId
        ? Object.freeze(parsedOrigin.data)
        : undefined;
    cache.set(pluginId, validated);
    return validated;
}

function indexPurposeScopes(
    purposeScopes: ReturnType<typeof deriveRegistryConnectedAccountPurposeAuthorizations>,
): IndexedPurposeScopes {
    const byKey = new Map<string, ReturnType<typeof deriveRegistryConnectedAccountPurposeAuthorizations>[number]>();
    for (const scope of purposeScopes) {
        const key = `${scope.consumer.pluginId}\u0000${scope.consumer.localId}`;
        if (!byKey.has(key)) byKey.set(key, scope);
    }
    return byKey;
}

function resolveActionDeclaredExecution(
    action: ResolvedActionContribution,
    cache?: ParsedActionExecutions,
): ReturnType<typeof PluginActionDeclaredExecutionV2Schema.safeParse> {
    if (cache) {
        const cached = cache.get(action);
        if (cached) return cached;
        const parsed = PluginActionDeclaredExecutionV2Schema.safeParse(action.definition.execution);
        cache.set(action, parsed);
        return parsed;
    }
    return PluginActionDeclaredExecutionV2Schema.safeParse(action.definition.execution);
}

type PluginContributionMetadata = Readonly<{
    pluginId: string;
    pluginVersion?: string;
    provenance?: ResolvedContributionProvenance;
    sourceKind?: ResolvedContributionSourceKind;
    displayName?: string;
    manifestPath?: string;
    sourceSpec?: Readonly<{
        kind?: string;
        locator?: string;
        resolvedVersion?: string;
        devWatch?: boolean;
    }>;
}>;

function collectPluginContributionMetadata(
    registry: ResolvedContributionRegistry,
): ReadonlyMap<string, PluginContributionMetadata> {
    const metadata = new Map<string, PluginContributionMetadata>();

    function upsert(entry: Readonly<{
        provenance?: ResolvedContributionProvenance;
        source?: ResolvedContributionSource;
        pluginId?: string;
        manifestPath?: string;
        sourceSpec?: PluginContributionMetadata['sourceSpec'];
        pluginVersion?: string;
        displayName?: string;
    }>): void {
        const pluginId = readOptionalString(entry.pluginId);
        if (!pluginId) {
            return;
        }
        const existing = metadata.get(pluginId);
        const mergedProvenance = existing?.provenance === 'first_party' || entry.provenance === 'first_party'
            ? 'first_party'
            : existing?.provenance ?? entry.provenance;
        const mergedSourceKind = existing?.sourceKind === 'bundled' || entry.source?.kind === 'bundled'
            ? 'bundled'
            : existing?.sourceKind ?? entry.source?.kind;
        metadata.set(pluginId, {
            pluginId,
            pluginVersion: readOptionalString(entry.pluginVersion) ?? existing?.pluginVersion,
            provenance: mergedProvenance,
            sourceKind: mergedSourceKind,
            displayName: readOptionalString(entry.displayName) ?? existing?.displayName,
            manifestPath: readOptionalString(entry.manifestPath) ?? existing?.manifestPath,
            sourceSpec: entry.sourceSpec ?? existing?.sourceSpec,
        });
    }

    for (const agent of registry.agents) {
        upsert({
            provenance: agent.provenance,
            source: agent.source,
            pluginId: agent.pluginId,
            manifestPath: agent.manifestPath,
            sourceSpec: agent.sourceSpec,
            displayName: readAgentTitle(agent),
        });
    }
    for (const action of registry.actions) {
        upsert(action);
    }
    for (const category of registry.notifications ?? []) {
        upsert(category);
    }
    for (const resource of registry.resources) {
        upsert(resource);
    }
    for (const setting of registry.settings ?? []) {
        upsert(setting);
    }
    for (const channel of registry.notificationChannels ?? []) {
        upsert(channel);
    }
    for (const target of registry.browserTargets ?? []) {
        upsert(target);
    }
    for (const action of registry.browserActions ?? []) {
        upsert(action);
    }
    for (const target of registry.activationTargets) {
        upsert(target);
    }
    for (const provider of registry.scmHostingProviders ?? []) {
        upsert({
            provenance: provider.provenance,
            source: provider.source,
            pluginId: provider.pluginId,
            manifestPath: provider.manifestPath,
            sourceSpec: provider.sourceSpec,
            displayName: readLocalizedText(provider.definition.title),
        });
    }
    for (const dependency of registry.managedDependencies ?? []) {
        const title = 'key' in dependency.definition
            ? dependency.definition.display.name
            : typeof dependency.definition.title === 'string'
                ? dependency.definition.title
                : dependency.definition.title.fallback;
        upsert({
            provenance: dependency.provenance,
            source: dependency.source,
            pluginId: dependency.pluginId,
            manifestPath: dependency.manifestPath,
            sourceSpec: dependency.sourceSpec,
            displayName: title,
        });
    }
    for (const systemTool of registry.systemTools ?? []) {
        const title = typeof systemTool.definition.title === 'string'
            ? systemTool.definition.title
            : systemTool.definition.title.fallback;
        upsert({
            provenance: systemTool.provenance,
            source: systemTool.source,
            pluginId: systemTool.pluginId,
            manifestPath: systemTool.manifestPath,
            sourceSpec: systemTool.sourceSpec,
            displayName: title,
        });
    }
    for (const server of registry.mcpServers ?? []) {
        upsert(server);
    }
    for (const source of registry.mcpDiscoverySources ?? []) {
        upsert(source);
    }
    for (const point of registry.pluginContributionPoints ?? []) {
        upsert(point);
    }
    for (const contribution of registry.targetedPluginContributions ?? []) {
        upsert(contribution);
    }
    for (const attachment of registry.composerAttachments ?? []) {
        upsert(attachment);
    }
    for (const control of registry.composerControls ?? []) {
        upsert(control);
    }
    for (const region of registry.composerRegions ?? []) {
        upsert(region);
    }
    for (const role of registry.roles ?? []) {
        upsert(role);
    }
    for (const picture of registry.atmospherePictures ?? []) {
        upsert(picture);
    }
    for (const sound of registry.sounds ?? []) {
        upsert(sound);
    }
    for (const theme of registry.themes ?? []) {
        upsert(theme);
    }
    for (const source of registry.registrySources ?? []) {
        upsert(source);
    }
    for (const server of registry.languageServers ?? []) {
        upsert(server);
    }
    for (const skill of registry.skills ?? []) {
        upsert(skill);
    }
    const pluginDeclarationsByPluginId = registry.machineRecipes?.length
        ? new Map((registry.pluginDeclarations ?? []).map((declaration) => [declaration.pluginId, declaration] as const))
        : null;
    for (const recipe of registry.machineRecipes ?? []) {
        const declaration = pluginDeclarationsByPluginId?.get(recipe.pluginId);
        upsert({ ...recipe, sourceSpec: declaration?.sourceSpec });
    }

    return metadata;
}

function collectPluginDiagnosticMetadata(params: Readonly<{
    registry: ResolvedContributionRegistry;
    installedPackages: readonly PluginCatalogEntry[];
}>): ReadonlyMap<string, PluginDiagnosticRecordV1['plugin']> {
    const metadataByPluginId = new Map<string, PluginDiagnosticRecordV1['plugin']>();
    for (const entry of params.installedPackages) {
        metadataByPluginId.set(entry.pluginId, {
            id: entry.pluginId,
            version: entry.version,
            source: mapPluginSourceToDiagnosticSource(entry.source),
        });
    }
    for (const metadata of collectPluginContributionMetadata(params.registry).values()) {
        const sourceKind = metadata.sourceKind ?? metadata.sourceSpec?.kind;
        if (!metadata.pluginVersion || !sourceKind) continue;
        const candidate: PluginDiagnosticRecordV1['plugin'] = {
            id: metadata.pluginId,
            version: metadata.pluginVersion,
            source: mapPluginSourceToDiagnosticSource({
                kind: sourceKind,
                ...(metadata.sourceSpec?.devWatch === true ? { devWatch: true } : {}),
            }),
        };
        const existing = metadataByPluginId.get(metadata.pluginId);
        if (existing && (
            existing.version !== candidate.version || existing.source !== candidate.source
        )) {
            throw new Error(`Diagnostic metadata for '${metadata.pluginId}' is not current with its installed package`);
        }
        metadataByPluginId.set(metadata.pluginId, candidate);
    }
    for (const contribution of params.registry.introspectionContributions ?? []) {
        const candidate = {
            id: contribution.pluginId,
            version: contribution.pluginVersion,
            source: contribution.source,
        };
        if (!metadataByPluginId.has(candidate.id)) metadataByPluginId.set(candidate.id, candidate);
    }
    return metadataByPluginId;
}

function projectAttributedPluginDiagnostics(params: Readonly<{
    registry: ResolvedContributionRegistry;
    installedPackages: readonly PluginCatalogEntry[];
    diagnosticsByPluginId: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
    occurredAtMs: number;
    selection?: 'settings';
}>): readonly PluginDiagnosticRecordV1[] {
    let metadataByPluginId: ReturnType<typeof collectPluginDiagnosticMetadata> | undefined;
    const records: PluginDiagnosticRecordV1[] = [];
    for (const pluginId of Object.keys(params.diagnosticsByPluginId).sort()) {
        const diagnostics = (params.diagnosticsByPluginId[pluginId] ?? []).filter((diagnostic) => (
            diagnostic.contribution !== undefined || isWriterClaimLayoutRefusal(diagnostic.code)
        ));
        if (diagnostics.length === 0) continue;
        metadataByPluginId ??= collectPluginDiagnosticMetadata(params);
        const plugin = metadataByPluginId.get(pluginId);
        if (!plugin) {
            throw new Error(`Missing current plugin metadata for attributed diagnostic '${pluginId}'`);
        }
        records.push(...projectPluginCompatibilityDiagnostics({
            diagnostics,
            plugin,
            defaultStage: 'normalization',
            occurrenceId: params.registry.occurrenceIdsByPluginId?.[pluginId],
            host: 'daemon',
            platform: process.platform,
            occurredAtMs: params.occurredAtMs,
            selection: params.selection,
        }));
    }
    return Object.freeze(records);
}

function buildDiagnostics(params: Readonly<{
    installedPackages: readonly PluginCatalogEntry[];
    diagnosticRecords: readonly PluginDiagnosticRecordV1[];
}>): PluginDiagnosticRecordV1[] {
    return [
        ...params.installedPackages.flatMap((entry) => entry.contributionIntrospection.diagnostics),
        ...params.diagnosticRecords,
    ];
}

function toInstalledPackage(
    entry: PluginCatalogEntry,
    immutableGenerationId: string | undefined,
    occurrenceId: string | undefined,
): PluginProjectionInstalledPackageV2 {
    return {
        id: entry.pluginId,
        displayName: entry.title,
        version: readOptionalString(entry.version),
        enabled: entry.enabled,
        source: {
            kind: readOptionalString(entry.source.kind) ?? 'unknown',
            locator: readOptionalString(entry.source.locator) ?? entry.pluginId,
        },
        ...(immutableGenerationId ? { immutableGenerationId } : {}),
        ...(occurrenceId ? { occurrenceId } : {}),
        ...(entry.manifest?.executionTarget ? { executionTarget: entry.manifest.executionTarget } : {}),
    };
}

function buildInstalledPackagesById(params: Readonly<{
    registry: ResolvedContributionRegistry;
    installedPackages: readonly PluginCatalogEntry[];
    pluginDiagnosticsByPluginId: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
    brandAssetsByPluginId?: Readonly<Record<string, PluginProjectionBrandAssetV2>>;
    pluginFinalPolicyCurrentRuntimesById?: ReadonlyMap<string, PluginFinalPolicyCurrentRuntime>;
    pluginExecutionOriginsByPluginId?: Readonly<Record<string, PluginMachineExecutionOriginV1>>;
    validatedExecutionOrigins?: ValidatedExecutionOriginCache;
    parsedActionExecutions?: ParsedActionExecutions;
}>): PluginProjectionV2['installedPackagesById'] {
    const installedPackagesById: PluginProjectionV2['installedPackagesById'] = {};
    const metadataByPluginId = collectPluginContributionMetadata(params.registry);
    const brandAssetsByPluginId = params.brandAssetsByPluginId ?? {};
    const validatedExecutionOrigins = params.validatedExecutionOrigins ?? new Map();
    const pointPluginIds = new Set((params.registry.pluginContributionPoints ?? []).map((point) => point.pluginId));
    const daemonActionPluginIds = new Set<string>();
    for (const action of params.registry.actions) {
        if (!action.pluginId) continue;
        const execution = resolveActionDeclaredExecution(action, params.parsedActionExecutions);
        if (execution.success && execution.data.target === 'daemon') {
            daemonActionPluginIds.add(action.pluginId);
        }
    }
    const executionTargetsByPluginId = new Map((params.registry.pluginDeclarations ?? [])
        .filter((plugin) => plugin.manifest.executionTarget !== undefined)
        .map((plugin) => [plugin.pluginId, plugin.manifest.executionTarget!]));
    // The current occurrence's custody and whether it declares contribution
    // points or daemon actions, so lightweight consumers can gate targeted
    // reads and Machine demand without full action/point catalogs.
    const readOccurrenceFacts = (
        pluginId: string,
        occurrenceId: string | undefined,
    ): Pick<PluginProjectionInstalledPackageV2, 'sourceCustody' | 'declaresContributionPoints' | 'declaresDaemonActions' | 'executionOrigin'> => {
        if (!occurrenceId) return {};
        const current = params.pluginFinalPolicyCurrentRuntimesById?.get(pluginId);
        const executionOrigin = resolveValidatedExecutionOrigin(
            pluginId,
            params.pluginExecutionOriginsByPluginId,
            validatedExecutionOrigins,
        );
        return {
            ...(current?.occurrenceId === occurrenceId
                ? {
                    sourceCustody: current.sourceCustody,
                    declaresContributionPoints: pointPluginIds.has(pluginId),
                    declaresDaemonActions: daemonActionPluginIds.has(pluginId),
                }
                : {}),
            ...(executionOrigin ? { executionOrigin } : {}),
        };
    };

    for (const entry of params.installedPackages) {
        const brand = brandAssetsByPluginId[entry.pluginId];
        const immutableGenerationId = readOptionalString(
            params.registry.immutableGenerationIdsByPluginId?.[entry.pluginId],
        );
        const occurrenceId = readOptionalString(params.registry.occurrenceIdsByPluginId?.[entry.pluginId]);
        installedPackagesById[entry.pluginId] = {
            ...toInstalledPackage(entry, immutableGenerationId, occurrenceId),
            ...readOccurrenceFacts(entry.pluginId, occurrenceId),
            ...(brand ? { brand } : {}),
        };
    }

    const fallbackPluginIds = new Set<string>([
        ...metadataByPluginId.keys(),
        ...Object.keys(params.pluginDiagnosticsByPluginId),
        ...Object.keys(brandAssetsByPluginId),
    ]);
    for (const pluginId of fallbackPluginIds) {
        if (installedPackagesById[pluginId]) {
            continue;
        }
        const metadata = metadataByPluginId.get(pluginId);
        const source = projectPluginContributionSource({ ...metadata, pluginId });
        const brand = brandAssetsByPluginId[pluginId];
        const immutableGenerationId = readOptionalString(
            params.registry.immutableGenerationIdsByPluginId?.[pluginId],
        );
        const occurrenceId = readOptionalString(params.registry.occurrenceIdsByPluginId?.[pluginId]);
        installedPackagesById[pluginId] = {
            id: pluginId,
            displayName: metadata?.displayName ?? pluginId,
            version: readOptionalString(metadata?.sourceSpec?.resolvedVersion),
            enabled: true,
            source,
            ...(immutableGenerationId ? { immutableGenerationId } : {}),
            ...(occurrenceId ? { occurrenceId } : {}),
            ...readOccurrenceFacts(pluginId, occurrenceId),
            ...(executionTargetsByPluginId.has(pluginId) ? { executionTarget: executionTargetsByPluginId.get(pluginId) } : {}),
            ...(brand ? { brand } : {}),
        };
    }

    return installedPackagesById;
}

export function projectAgentConnectedAccounts(
    agent: ResolvedAgentContribution,
): NonNullable<PluginProjectionV2['agentsById'][string]['connectedAccounts']> {
    const declarations = agent.richDefinition?.definition.connectedAccounts;
    if (!declarations?.length) return [];
    const identity = agent.identity;
    if (!identity) {
        throw new Error(`Agent '${agent.id}' is missing its manifest-qualified identity`);
    }
    return declarations.map((declaration) => ({
        ...declaration,
        service: typeof declaration.service === 'string'
            ? createPluginContributionIdentity({ pluginId: identity.pluginId, localId: declaration.service })
            : declaration.service,
    }));
}

export function buildAgentsById(
    registry: ResolvedContributionRegistry,
    generation: number,
    externalSessionNativeImport = false,
): PluginProjectionV2['agentsById'] {
    const agentsById: PluginProjectionV2['agentsById'] = {};
    for (const agent of registry.agents) {
        const identity = agent.identity;
        if (!identity) {
            throw new Error(`Agent '${agent.id}' is missing its manifest-qualified identity`);
        }
        const projectionDefinition = readAgentProjectionDefinition(agent);
        const providerRequirements = AgentProviderRequirementsV1Schema.safeParse(projectionDefinition.providerRequirements);
        const externalSessions = projectAgentExternalSessions(agent, generation, externalSessionNativeImport);
        const capabilities = agent.richDefinition?.definition.capabilities;
        const connectedServiceIds = agent.catalogEntry?.connectedServiceIds ?? [];
        const connectedAccounts = projectAgentConnectedAccounts(agent);
        const uiBehavior = projectAgentUiBehavior(agent);
        const cli = agent.cliMetadata;
        agentsById[agent.id] = {
            id: agent.id,
            ...(agent.richDefinition?.definition.sessionModeDescriptor
                ? { sessionModeDescriptor: agent.richDefinition.definition.sessionModeDescriptor }
                : {}),
            ...(agent.richDefinition?.definition.requestCoverage
                ? { requestCoverage: agent.richDefinition.definition.requestCoverage }
                : {}),
            identity,
            ...(readAgentPrimaryRuntime(agent.richDefinition?.definition)?.cloud === true ? { cloudSession: true } : {}),
            title: readAgentTitle(agent),
            subtitle: readAgentSubtitle(agent),
            channel: agent.provenance === 'external' ? 'plugin' : undefined,
            isBuiltIn: agent.provenance === 'first_party',
            settingsBackendId: readOptionalString(projectionDefinition.settingsBackendId),
            catalogAgentId: readAgentProjectionCatalogAgentId(projectionDefinition),
            iconAgentId: readOptionalString(projectionDefinition.iconAgentId),
            ...(agent.catalogEntry?.acpRegistryIds ? { acpRegistryIds: [...agent.catalogEntry.acpRegistryIds] } : {}),
            ...(connectedServiceIds.length > 0
                ? { connectedServiceIds: [...connectedServiceIds] }
                : {}),
            ...(connectedAccounts.length > 0 ? { connectedAccounts } : {}),
            ...(providerRequirements.success ? { providerRequirements: providerRequirements.data } : {}),
            providerOwnedEnvironmentKeys: [...readAgentProviderOwnedEnvironmentKeys(projectionDefinition)],
            ...(capabilities ? { capabilities } : {}),
            // Placement is daemon-local. Keep the existing login shape for older App readers.
            ...(cli ? { cli: { ...cli, auth: { ...cli.auth,
                loginLaunches: cli.auth.loginLaunches.map(({ connectedAccountAuthentication: _placement, ...launch }) => launch),
            } } } : {}),
            ...(externalSessions ? { externalSessions } : {}),
            ...(uiBehavior ? { ui: uiBehavior } : {}),
        };
    }
    return agentsById;
}

function buildActionsById(
    registry: ResolvedContributionRegistry,
    purposeScopes: ReturnType<typeof deriveRegistryConnectedAccountPurposeAuthorizations>,
    pluginExecutionOriginsByPluginId?: Readonly<Record<string, PluginMachineExecutionOriginV1>>,
    resolveActionPresentUserGatePolicy?: (
        pluginId: string,
        localId: string,
    ) => PluginActionPresentUserGatePolicy | null,
    pluginFinalPolicyCurrentRuntimesById?: ReadonlyMap<string, PluginFinalPolicyCurrentRuntime>,
    runtimeFactsByQualifiedId?: PluginTargetActivationIntrospectionSnapshot['runtimeFactsByQualifiedId'],
    caches?: Readonly<{
        validatedExecutionOrigins?: ValidatedExecutionOriginCache;
        purposeScopesByKey?: IndexedPurposeScopes;
        parsedActionExecutions?: ParsedActionExecutions;
    }>,
    secretInputPaths = false,
): PluginProjectionV2['actionsById'] {
    const actionsById: PluginProjectionV2['actionsById'] = {};
    const validatedExecutionOrigins = caches?.validatedExecutionOrigins ?? new Map();
    const purposeScopesByKey = caches?.purposeScopesByKey ?? indexPurposeScopes(purposeScopes);
    for (const action of registry.actions) {
        if (!action.pluginId) {
            continue;
        }
        const occurrenceId = registry.occurrenceIdsByPluginId?.[action.pluginId];
        if (!occurrenceId) continue;
        // Same owner as manifest ingestion and the raw catalog projection: an
        // absent realm is the daemon realm, a declared-but-invalid one is not.
        const execution = resolveActionDeclaredExecution(action, caches?.parsedActionExecutions);
        if (!execution.success) {
            throw new Error(
                `Action '${action.pluginId}/${action.definition.id}' declares an unresolvable execution target`,
            );
        }
        const executionOrigin = resolveValidatedExecutionOrigin(
            action.pluginId,
            pluginExecutionOriginsByPluginId,
            validatedExecutionOrigins,
        );
        const localizedPresentation = action.localizedPresentation;
        const inputHints = localizedPresentation?.inputHints ?? action.definition.inputHints;
        let authorization: ReturnType<typeof projectTargetActionPresentUserAuthorizationFacts> | undefined;
        if (pluginFinalPolicyCurrentRuntimesById?.has(action.pluginId)) {
            try {
                const resolvedAuthorization = resolveActionPresentUserGatePolicy?.(
                    action.pluginId,
                    action.definition.id,
                )
                    ?.authorization;
                if (resolvedAuthorization) {
                    authorization = projectTargetActionPresentUserAuthorizationFacts(
                        resolvedAuthorization,
                        resolvedAuthorization.serviceAvailability,
                    );
                }
            } catch {
                // The additive wire field fails closed when the current policy
                // owner cannot resolve all exact Action facts.
            }
        }
        const activationUnavailable = runtimeFactsByQualifiedId?.get(
            buildPluginContributionIntrospectionQualifiedId({
                pluginId: action.pluginId,
                family: 'actions',
                identity: { kind: 'localId', localId: action.definition.id },
            }),
        )?.registration.state === 'unavailable';
        const matchedPurposeScope = purposeScopesByKey.get(`${action.pluginId}\u0000${action.definition.id}`);
        actionsById[qualifiedProjectionKey(action.pluginId, action.definition.id)] = {
            id: action.definition.id,
            pluginId: action.pluginId,
            occurrenceId,
            connectedAccountPurposes: matchedPurposeScope?.authorizedPurposes.map(scope => ({
                purpose: scope.purpose.purpose, serviceRefs: [...scope.serviceRefs],
            })),
            title: localizedPresentation?.title ?? action.definition.title,
            ...(action.definition.confirmVerb === undefined ? {} : { confirmVerb: action.definition.confirmVerb }),
            ...(action.definition.irreversible === undefined ? {} : { irreversible: action.definition.irreversible }),
            ...(action.definition.personOnly ? { personOnly: action.definition.personOnly } : {}),
            description: localizedPresentation?.description ?? readOptionalString(action.definition.description),
            ...(action.definition.icon ? { icon: action.definition.icon } : {}),
            scopes: resolveActionScopes(action),
            surfaces: resolveActionSurfaces(action.definition.surfaces),
            ...(action.definition.toolExposure === undefined ? {} : { toolExposure: action.definition.toolExposure }),
            execution: execution.data,
            ...(action.definition.operation
                ? { operation: action.definition.operation }
                : {}),
            ...(executionOrigin ? { executionOrigin } : {}),
            ...(action.definition.placementBindings
                ? { placementBindings: [...action.definition.placementBindings] }
                : {}),
            ...(action.definition.slash ? { slash: { tokens: [...action.definition.slash.tokens] } } : {}),
            ...(inputHints ? { inputHints } : {}),
            ...(secretInputPaths && action.definition.secretInputPaths ? { secretInputPaths: [...action.definition.secretInputPaths] } : {}),
            ...(action.definition.sessionTarget === undefined ? {} : { sessionTarget: action.definition.sessionTarget }),
            ...(action.definition.widgetMetric === undefined ? {} : { widgetMetric: action.definition.widgetMetric }),
            ...(action.definition.workflowReading ? { workflowReading: action.definition.workflowReading } : {}),
            ...(action.definition.priority === undefined ? {} : { priority: action.definition.priority }),
            dangerLevel: action.definition.dangerLevel,
            ...(action.definition.approvalScope === undefined ? {} : { approvalScope: action.definition.approvalScope }),
            ...(action.definition.confirmationWhen === undefined ? {} : { confirmationWhen: action.definition.confirmationWhen }),
            ...(action.definition.readOnly === undefined ? {} : { readOnly: action.definition.readOnly }),
            ...(action.definition.returnsContent === undefined ? {} : { returnsContent: action.definition.returnsContent }),
            ...(action.definition.confirmation
                ? { confirmation: action.definition.confirmation }
                : {}),
            available: !activationUnavailable,
            ...(authorization ? { authorization } : {}),
        };
    }
    return actionsById;
}

export function buildResourcesById(
    registry: ResolvedContributionRegistry,
    purposeScopes: ReturnType<typeof deriveRegistryConnectedAccountPurposeAuthorizations>,
    pluginExecutionOriginsByPluginId?: Readonly<Record<string, PluginMachineExecutionOriginV1>>,
    caches?: Readonly<{
        validatedExecutionOrigins?: ValidatedExecutionOriginCache;
        purposeScopesByKey?: IndexedPurposeScopes;
    }>,
): PluginProjectionV2['resourcesById'] {
    const resourcesById: PluginProjectionV2['resourcesById'] = {};
    const validatedExecutionOrigins = caches?.validatedExecutionOrigins ?? new Map();
    const purposeScopesByKey = caches?.purposeScopesByKey ?? indexPurposeScopes(purposeScopes);
    const requestedAccountPlugins = new Set(registry.resources.flatMap(resource =>
        resource.pluginId && resource.definition.execution?.target === 'account' ? [resource.pluginId] : []));
    const compiledAccountResources = new Set(registry.pluginDeclarations?.flatMap(plugin => {
        if (!requestedAccountPlugins.has(plugin.pluginId)) return [];
        const ids = plugin.compiledAccountResourceIds ?? plugin.readCompiledAccountResourceIds?.();
        return ids?.map(id => qualifiedProjectionKey(plugin.pluginId, id)) ?? [];
    }));
    for (const resource of registry.resources) {
        if (!resource.pluginId) {
            continue;
        }
        const dynamic = isDynamicPluginResourceContributionV2(
            resource.definition as unknown as Readonly<Record<string, unknown>>,
        );
        const resourceKind = PluginResourceKindV2Schema.safeParse(resource.definition.type);
        if (!resourceKind.success) {
            throw new Error(
                `Invalid resource kind for '${resource.pluginId}/${resource.definition.id}'`,
            );
        }
        const key = qualifiedProjectionKey(resource.pluginId, resource.definition.id);
        const occurrenceId = registry.occurrenceIdsByPluginId?.[resource.pluginId];
        const executionOrigin = occurrenceId
            ? resolveValidatedExecutionOrigin(resource.pluginId, pluginExecutionOriginsByPluginId, validatedExecutionOrigins)
            : undefined;
        const matchedPurposeScope = purposeScopesByKey.get(`${resource.pluginId}\u0000${resource.definition.id}`);
        resourcesById[key] = {
            id: resource.definition.id,
            pluginId: resource.pluginId,
            ...(occurrenceId ? { occurrenceId } : {}),
            ...(executionOrigin ? { executionOrigin } : {}),
            resourceKind: resourceKind.data,
            ...(!dynamic && resource.definition.path ? { path: resource.definition.path } : {}),
            scope: dynamic ? PluginDynamicResourceScopeV1Schema.parse(resource.definition.scope) : 'global',
            ...(resource.definition.execution ? { execution: resource.definition.execution } : {}),
            ...(resource.definition.execution?.target === 'account'
                ? { accountRuntimeDeclared: compiledAccountResources.has(key) } : {}),
            ...(resource.definition.sessionInbox ? { sessionInbox: resource.definition.sessionInbox } : {}),
            connectedAccountPurposes: matchedPurposeScope?.authorizedPurposes.map(scope => ({
                purpose: scope.purpose.purpose, serviceRefs: [...scope.serviceRefs],
            })),
            digest: readOptionalString(resource.definition.digest),
            contentType: readOptionalString(resource.definition.contentType),
        };
    }
    return resourcesById;
}

function buildSettingsById(
    registry: ResolvedContributionRegistry,
    diagnostics: PluginDiagnosticRecordV1[],
    installedPackages: readonly PluginCatalogEntry[] = [],
): PluginProjectionV2['settingsById'] {
    const settingsById: PluginProjectionV2['settingsById'] = {};
    let metadata: ReturnType<typeof collectPluginDiagnosticMetadata> | undefined;
    let admission: ReturnType<typeof admitLocalSettingsDeclarations>;
    try {
        admission = admitLocalSettingsDeclarations({ settings: [
            ...(registry.settings ?? []),
            ...resolveNotificationChannelSettingsContributions(registry.notificationChannels ?? []),
        ] });
    } catch (error) {
        if (error instanceof PluginLocalSettingsDeclarationError && error.code === 'PLUGIN_SETTINGS_PLUGIN_ID_REQUIRED') {
            throw new PluginSettingsProjectionError(error.message, error.pluginId, error.contributionId, error.fieldId ?? null);
        }
        throw error;
    }
    for (const declaration of admission.declarations) {
        settingsById[qualifiedProjectionKey(declaration.pluginId, declaration.definition.id)] = declaration.projection;
    }
    for (const error of admission.errors) {
        metadata ??= collectPluginDiagnosticMetadata({ registry, installedPackages });
        const plugin = metadata.get(error.pluginId);
        if (!plugin) throw error;
        diagnostics.push(enrichPluginDiagnosticRecord({
            code: error.code,
            severity: 'error',
            message: error.message,
            details: { fieldId: error.fieldId ?? null },
        }, {
            ordinal: diagnostics.length, plugin,
            contribution: createPluginContributionIdentity({ pluginId: plugin.id, localId: error.contributionId }),
            stage: 'normalization', occurrenceId: registry.occurrenceIdsByPluginId?.[plugin.id],
            host: 'daemon', platform: process.platform, occurredAtMs: Date.now(),
        }));
    }
    return settingsById;
}

/** Exact mounted Action facts use the same projection and policy owners as full discovery. */
export function buildPluginMountedActionsProjectionV2(params: Pick<
    Parameters<typeof buildPluginProjectionV2>[0],
    'registry' | 'generation' | 'pluginExecutionOriginsByPluginId' | 'resolveActionPresentUserGatePolicy'
    | 'pluginFinalPolicyCurrentRuntimesById' | 'introspectionRuntimeSnapshot' | 'requestedLocale' | 'pluginUiHostRuntime'
    | 'actionSecretInputPaths'
> & Readonly<{ actions: readonly PluginContributionIdentityV1[]; callerPluginIds?: readonly string[] }>): PluginProjectionV2 {
    const callerPluginIds = new Set(params.callerPluginIds);
    const actions = readMountedActionContributions(params.registry, params.actions, params.callerPluginIds ?? []);
    const pluginIds = new Set([...params.actions.map(action => action.pluginId), ...(params.callerPluginIds ?? [])]);
    const uiTranslationsV2 = params.registry.uiTranslationsV2?.filter(contribution => pluginIds.has(contribution.pluginId));
    const translationResourceKeys = new Set(uiTranslationsV2?.flatMap(contribution => 'resourceId' in contribution.definition
        ? [qualifiedProjectionKey(contribution.pluginId, contribution.definition.resourceId)] : []));
    // Carry only the declarations used by these admitted callers and selected Actions.
    const registry: ResolvedContributionRegistry = {
        actions, agents: [], voiceProviders: [], backupDestinations: [], uiTranslationsV2,
        composerAttachments: params.registry.composerAttachments?.filter(attachment => callerPluginIds.has(attachment.pluginId)),
        // Mounted Resources need their declared scope even when the
        // full Resource namespace was not requested.
        resources: params.registry.resources.filter(resource => resource.pluginId !== undefined && (
            callerPluginIds.has(resource.pluginId)
            || translationResourceKeys.has(qualifiedProjectionKey(resource.pluginId, resource.definition.id))
        )),
        activationTargets: params.registry.activationTargets.filter(target => pluginIds.has(target.pluginId)),
        occurrenceIdsByPluginId: params.registry.occurrenceIdsByPluginId,
        immutableGenerationIdsByPluginId: params.registry.immutableGenerationIdsByPluginId,
        connectedAccountDescriptorsById: new Map(), catalogEntriesById: {},
        agentDefinitionsById: new Map(), providersByContributionKey: new Map(), pluginDiagnosticsByPluginId: {},
    };
    const purposeScopes = deriveRegistryConnectedAccountPurposeAuthorizations(registry);
    const validatedExecutionOrigins: ValidatedExecutionOriginCache = new Map();
    const purposeScopesByKey = indexPurposeScopes(purposeScopes);
    const parsedActionExecutions: ParsedActionExecutions = new Map();
    const pluginUi = buildPluginProjectionFamilyV2({ registry, generation: params.generation,
        requestedLocale: params.requestedLocale,
        pluginUiHostRuntime: params.pluginUiHostRuntime,
        pluginExecutionOriginsByPluginId: params.pluginExecutionOriginsByPluginId }, pluginUiProjectionFamily);
    const composerAttachments = buildPluginProjectionFamilyV2({ registry, generation: params.generation }, composerAttachmentsProjectionFamily);
    return {
        ...createEmptyPluginProjectionV2(params.generation),
        familiesById: {
            ...(Object.keys(pluginUi.entriesById).length > 0 ? { pluginUi } : {}),
            ...(Object.keys(composerAttachments.entriesById).length > 0 ? { composerAttachments } : {}),
        },
        resourcesById: buildResourcesById(registry, purposeScopes, params.pluginExecutionOriginsByPluginId, {
            validatedExecutionOrigins,
            purposeScopesByKey,
        }),
        installedPackagesById: buildInstalledPackagesById({ registry, installedPackages: [], pluginDiagnosticsByPluginId: {},
            pluginExecutionOriginsByPluginId: params.pluginExecutionOriginsByPluginId,
            pluginFinalPolicyCurrentRuntimesById: params.pluginFinalPolicyCurrentRuntimesById,
            validatedExecutionOrigins,
            parsedActionExecutions }),
        actionsById: buildActionsById(registry, purposeScopes,
            params.pluginExecutionOriginsByPluginId, params.resolveActionPresentUserGatePolicy,
            params.pluginFinalPolicyCurrentRuntimesById, params.introspectionRuntimeSnapshot?.runtimeFactsByQualifiedId, {
                validatedExecutionOrigins,
                purposeScopesByKey,
                parsedActionExecutions,
            }, params.actionSecretInputPaths),
    };
}

export function buildPluginWorkflowMaterializationProjectionV2(params: Pick<
    Parameters<typeof buildPluginProjectionV2>[0],
    'registry' | 'generation' | 'pluginExecutionOriginsByPluginId' | 'resolveActionPresentUserGatePolicy'
    | 'pluginFinalPolicyCurrentRuntimesById' | 'introspectionRuntimeSnapshot'
> & Readonly<{
    actionPluginIds?: readonly string[];
}>): PluginProjectionV2 {
    const selectedActionPluginIds = params.actionPluginIds ? new Set(params.actionPluginIds) : null;
    const actionRegistry = selectedActionPluginIds
        ? {
            ...params.registry,
            actions: params.registry.actions.filter(
                (action) => action.pluginId !== undefined && selectedActionPluginIds.has(action.pluginId),
            ),
        }
        : params.registry;
    const purposeRegistry = selectedActionPluginIds
        ? {
            agents: [],
            activationTargets: params.registry.activationTargets.filter(
                (target) => selectedActionPluginIds.has(target.pluginId),
            ),
        }
        : params.registry;
    return {
        ...createEmptyPluginProjectionV2(params.generation),
        agentsById: buildAgentsById(params.registry, params.generation),
        actionsById: buildActionsById(
            actionRegistry,
            deriveRegistryConnectedAccountPurposeAuthorizations(purposeRegistry),
            params.pluginExecutionOriginsByPluginId,
            params.resolveActionPresentUserGatePolicy,
            params.pluginFinalPolicyCurrentRuntimesById,
            params.introspectionRuntimeSnapshot?.runtimeFactsByQualifiedId,
        ),
    };
}

function narrowIntrospectionToClientReadFamilies(
    introspection: PluginContributionIntrospectionProjectionV1,
): PluginContributionIntrospectionProjectionV1 {
    const contributions = introspection.contributions.filter((record) => (
        CLIENT_READ_INTROSPECTION_FAMILIES.has(record.contribution.family)
    ));
    return {
        ...introspection,
        contributions,
        diagnostics: contributions.flatMap((record) => record.diagnostics),
    };
}

function createEmptyPluginProjectionV2(generation: number): PluginProjectionV2 {
    return {
        v: 2,
        generation,
        installedPackagesById: {},
        agentsById: {},
        actionsById: {},
        resourcesById: {},
        settingsById: {},
        familiesById: {},
        diagnostics: [],
    };
}

export function buildPluginSettingsProjectionV2(params: Readonly<{
    registry: ResolvedContributionRegistry;
    generation: number;
}>): PluginProjectionV2 {
    const diagnostics = [...projectAttributedPluginDiagnostics({
        registry: params.registry,
        installedPackages: [],
        diagnosticsByPluginId: params.registry.pluginDiagnosticsByPluginId,
        occurredAtMs: Date.now(),
        selection: 'settings',
    })];
    return {
        ...createEmptyPluginProjectionV2(params.generation),
        settingsById: buildSettingsById(params.registry, diagnostics),
        familiesById: {
            voiceProviders: buildPluginProjectionFamilyV2({
                ...params,
                registry: { ...params.registry, voiceProviders: params.registry.voiceProviders?.filter(entry => entry.provenance === 'external') },
            }, voiceProviderProjectionFamily),
        },
        diagnostics,
    };
}

export function buildPluginConnectedAccountAdmissionProjectionV2(params: Readonly<{
    registry: ResolvedContributionRegistry;
    generation: number;
    installedPackages?: readonly PluginCatalogEntry[];
    pluginDiagnosticsByPluginId?: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
    brandAssetsByPluginId?: Readonly<Record<string, PluginProjectionBrandAssetV2>>;
    pluginExecutionOriginsByPluginId?: Readonly<Record<string, PluginMachineExecutionOriginV1>>;
    resolveActionPresentUserGatePolicy?: (
        pluginId: string,
        localId: string,
    ) => PluginActionPresentUserGatePolicy | null;
    pluginFinalPolicyCurrentRuntimesById?: ReadonlyMap<string, PluginFinalPolicyCurrentRuntime>;
    introspectionRuntimeSnapshot?: PluginTargetActivationIntrospectionSnapshot;
    requestedLocale?: string;
}>): PluginProjectionV2 {
    const installedPackages = params.installedPackages ?? [];
    const pluginDiagnosticsByPluginId = params.pluginDiagnosticsByPluginId
        ?? params.registry.pluginDiagnosticsByPluginId;
    const purposeScopes = deriveRegistryConnectedAccountPurposeAuthorizations(params.registry);
    const validatedExecutionOrigins: ValidatedExecutionOriginCache = new Map();
    const purposeScopesByKey = indexPurposeScopes(purposeScopes);
    const parsedActionExecutions: ParsedActionExecutions = new Map();
    const familyContext = {
        registry: params.registry,
        generation: params.generation,
        pluginDiagnosticsByPluginId,
        ...(params.pluginExecutionOriginsByPluginId
            ? { pluginExecutionOriginsByPluginId: params.pluginExecutionOriginsByPluginId }
            : {}),
        ...(params.requestedLocale === undefined ? {} : { requestedLocale: params.requestedLocale }),
    };
    const agentsById: PluginProjectionV2['agentsById'] = {};
    for (const agent of params.registry.agents) {
        const connectedAccounts = projectAgentConnectedAccounts(agent);
        if (!connectedAccounts.length) continue;
        agentsById[agent.id] = {
            id: agent.id,
            identity: agent.identity,
            providerOwnedEnvironmentKeys: [],
            connectedAccounts,
        };
    }
    return {
        ...createEmptyPluginProjectionV2(params.generation),
        agentsById,
        installedPackagesById: buildInstalledPackagesById({
            registry: params.registry,
            installedPackages,
            pluginDiagnosticsByPluginId,
            validatedExecutionOrigins,
            parsedActionExecutions,
            ...(params.brandAssetsByPluginId
                ? { brandAssetsByPluginId: params.brandAssetsByPluginId }
                : {}),
            ...(params.pluginExecutionOriginsByPluginId
                ? { pluginExecutionOriginsByPluginId: params.pluginExecutionOriginsByPluginId }
                : {}),
            ...(params.pluginFinalPolicyCurrentRuntimesById
                ? { pluginFinalPolicyCurrentRuntimesById: params.pluginFinalPolicyCurrentRuntimesById }
                : {}),
        }),
        actionsById: buildActionsById(
            params.registry,
            purposeScopes,
            params.pluginExecutionOriginsByPluginId,
            params.resolveActionPresentUserGatePolicy,
            params.pluginFinalPolicyCurrentRuntimesById,
            params.introspectionRuntimeSnapshot?.runtimeFactsByQualifiedId,
            { validatedExecutionOrigins, purposeScopesByKey, parsedActionExecutions },
        ),
        resourcesById: buildResourcesById(
            params.registry,
            purposeScopes,
            params.pluginExecutionOriginsByPluginId,
            { validatedExecutionOrigins, purposeScopesByKey },
        ),
        familiesById: Object.freeze({
            connectedAccounts: buildPluginProjectionFamilyV2(
                familyContext,
                connectedAccountProjectionFamily,
            ),
            scmHostingProviders: buildPluginProjectionFamilyV2(
                familyContext,
                scmHostingProviderProjectionFamily,
            ),
            machineProvisioners: buildPluginProjectionFamilyV2(
                familyContext,
                machineProvisionersProjectionFamily,
            ),
            accessProviders: buildPluginProjectionFamilyV2(
                familyContext,
                accessProvidersProjectionFamily,
            ),
        }),
    };
}

export function buildPluginProjectionV2(params: Readonly<{
    registry: ResolvedContributionRegistry;
    generation: number;
    externalSessionNativeImport?: boolean;
    actionSecretInputPaths?: boolean;
    installedPackages?: readonly PluginCatalogEntry[];
    pluginDiagnosticsByPluginId?: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
    /** Immutable admitted brand facts from the Resource owner, never paths or bytes. */
    brandAssetsByPluginId?: Readonly<Record<string, PluginProjectionBrandAssetV2>>;
    pluginUiHostRuntime?: PluginUiProjectionHostRuntimeContext;
    /** Exact machine materialization facts for the same registry lease. */
    pluginExecutionOriginsByPluginId?: Readonly<Record<string, PluginMachineExecutionOriginV1>>;
    /** Read-only current manifest Action policy owner for the same runtime lease. */
    resolveActionPresentUserGatePolicy?: (
        pluginId: string,
        localId: string,
    ) => PluginActionPresentUserGatePolicy | null;
    /** Current applied-policy facts; absent partial fixtures fail projection closed. */
    pluginFinalPolicyCurrentRuntimesById?: ReadonlyMap<string, PluginFinalPolicyCurrentRuntime>;
    introspectionRuntimeSnapshot?: PluginTargetActivationIntrospectionSnapshot;
    /** The requesting client's display locale, when it named one. */
    requestedLocale?: string;
}>): PluginProjectionV2 {
    const installedPackages = params.installedPackages ?? [];
    const purposeScopes = deriveRegistryConnectedAccountPurposeAuthorizations(params.registry);
    const pluginDiagnosticsByPluginId = params.pluginDiagnosticsByPluginId ?? params.registry.pluginDiagnosticsByPluginId;
    if (params.introspectionRuntimeSnapshot && params.introspectionRuntimeSnapshot.generation !== params.generation) {
        throw new Error(
            `Introspection runtime generation '${params.introspectionRuntimeSnapshot.generation}' does not match projection generation '${params.generation}'`,
        );
    }
    const runtimeDiagnosticRecords = params.introspectionRuntimeSnapshot?.diagnosticRecords ?? [];
    const attributedDiagnosticRecords = projectAttributedPluginDiagnostics({
        registry: params.registry,
        installedPackages,
        diagnosticsByPluginId: pluginDiagnosticsByPluginId,
        occurredAtMs: Date.now(),
    });
    const diagnostics = buildDiagnostics({
        installedPackages,
        diagnosticRecords: [
            ...attributedDiagnosticRecords,
            ...runtimeDiagnosticRecords,
        ],
    });
    const familyDescriptors = [
        providerProjectionFamily,
        connectedAccountProjectionFamily,
        scmHostingProviderProjectionFamily,
        scmBackendProjectionFamily,
        managedDependenciesProjectionFamily,
        mcpProjectionFamily,
        pluginUiProjectionFamily,
        pluginBrowserProjectionFamily,
        rolesProjectionFamily,
        systemToolsProjectionFamily,
        workflowsProjectionFamily,
        botTemplatesProjectionFamily,
        crewsProjectionFamily,
        inputTypesProjectionFamily,
        atmospherePicturesProjectionFamily,
        soundsProjectionFamily,
        themesProjectionFamily,
        registrySourcesProjectionFamily,
        backupDestinationsProjectionFamily,
        deploymentTargetsProjectionFamily,
        subjectKindsProjectionFamily,
        healthCheckKindsProjectionFamily,
        storeKindsProjectionFamily,
        machineRecipesProjectionFamily,
        machineSetupPresetsProjectionFamily,
        languageServersProjectionFamily,
        skillsProjectionFamily,
        machineProvisionersProjectionFamily,
        accessProvidersProjectionFamily,
        dragSourcesProjectionFamily,
        workItemsProjectionFamily,
        notificationCategoriesProjectionFamily,
        dropTargetsProjectionFamily,
        voiceProviderProjectionFamily,
        accountCollectionsProjectionFamily,
        composerAttachmentsProjectionFamily,
        composerControlsProjectionFamily,
        composerRegionsProjectionFamily,
    ];
    let diagnosticMetadataByPluginId: ReturnType<typeof collectPluginDiagnosticMetadata> | undefined;
    const familiesById = buildPluginProjectionFamiliesByIdV2({
        registry: params.registry,
        generation: params.generation,
        readPluginBrandAsset: pluginId => params.brandAssetsByPluginId?.[pluginId],
        pluginDiagnosticsByPluginId,
        ...(params.pluginExecutionOriginsByPluginId
            ? { pluginExecutionOriginsByPluginId: params.pluginExecutionOriginsByPluginId }
            : {}),
        pluginUiHostRuntime: params.pluginUiHostRuntime,
        ...(params.requestedLocale === undefined ? {} : { requestedLocale: params.requestedLocale }),
        onInvalidEntry: ({ family, entryId, entry, issues }) => {
            diagnosticMetadataByPluginId ??= collectPluginDiagnosticMetadata({ registry: params.registry, installedPackages });
            const pluginId = readOptionalString(entry.pluginId);
            const plugin = pluginId ? diagnosticMetadataByPluginId.get(pluginId) : undefined;
            if (!plugin) throw new Error(`Missing current plugin metadata for invalid projected entry '${entryId}'`);
            const definition = 'definition' in entry ? entry.definition : undefined;
            const localId = ('descriptorId' in entry ? readOptionalString(entry.descriptorId) : undefined)
                ?? ('contributionId' in entry ? readOptionalString(entry.contributionId) : undefined)
                ?? (definition && typeof definition === 'object' ? readOptionalString(Reflect.get(definition, 'id')) : undefined);
            diagnostics.push(enrichPluginDiagnosticRecord({
                code: 'plugin_compatibility_projection_invalid',
                severity: 'error',
                message: `Invalid contribution projection omitted: ${entryId}`,
                details: { family, entryId, issues: issues.map((issue) => ({ ...issue, path: [...issue.path] })) },
            }, {
                ordinal: diagnostics.length,
                plugin,
                ...(localId ? { contribution: createPluginContributionIdentity({ pluginId: plugin.id, localId }) } : {}),
                stage: 'normalization',
                occurrenceId: params.registry.occurrenceIdsByPluginId?.[plugin.id],
                host: 'daemon', platform: process.platform, occurredAtMs: Date.now(),
            }));
        },
    }, familyDescriptors);

    // Generated UI admission already decided these refusals for this client.
    // Publish that same evidence through the diagnostic records Details reads;
    // do not revalidate artifacts or retain a separate plugin health snapshot.
    const pluginUi = familiesById.pluginUi;
    if (pluginUi?.family === 'pluginUi') {
        let clientArtifactOwnersByKey: Map<string, PluginContributionIdentityV1> | undefined;
        for (const entry of Object.values(pluginUi.entriesById)) {
            if (!('contributionKind' in entry)
                || (entry.contributionKind !== 'reactNativeBundle' && entry.contributionKind !== 'hostedWeb')) continue;
            const runtime = entry.runtime;
            if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) continue;
            const codes: unknown = Reflect.get(runtime, 'diagnostics');
            if (!Array.isArray(codes) || codes.length === 0) continue;
            const pluginId = readOptionalString(entry.pluginId);
            const localId = readOptionalString(entry.contributionId);
            if (!pluginId || !localId) continue;
            diagnosticMetadataByPluginId ??= collectPluginDiagnosticMetadata({ registry: params.registry, installedPackages });
            const plugin = diagnosticMetadataByPluginId.get(pluginId);
            // Partial catalog-free projections can omit attribution metadata.
            // Keep their renderer result without inventing a plugin version/source.
            if (!plugin) continue;
            if (!clientArtifactOwnersByKey) {
                clientArtifactOwnersByKey = new Map();
                for (const owner of collectResolvedGeneratedReactNativeClientContributionArtifactOwners(params.registry)) {
                    const key = `${owner.pluginId}\u0000${owner.contributionId}`;
                    if (!clientArtifactOwnersByKey.has(key)) clientArtifactOwnersByKey.set(key, owner.contributionIdentity);
                }
            }
            const contribution = clientArtifactOwnersByKey.get(`${pluginId}\u0000${localId}`)
                ?? createPluginContributionIdentity({ pluginId, localId });
            for (const code of new Set(codes)) {
                if (typeof code !== 'string' || !code) continue;
                diagnostics.push(enrichPluginDiagnosticRecord({
                    code,
                    severity: Reflect.get(runtime, 'state') === 'blocked' ? 'error' : 'warning',
                    message: 'This plugin UI contribution is unavailable.',
                }, {
                    ordinal: diagnostics.length, plugin,
                    contribution,
                    stage: 'ui', occurrenceId: params.registry.occurrenceIdsByPluginId?.[pluginId],
                    host: 'daemon', platform: process.platform, occurredAtMs: Date.now(),
                }));
            }
        }
    }

    const validatedExecutionOrigins: ValidatedExecutionOriginCache = new Map();
    const purposeScopesByKey = indexPurposeScopes(purposeScopes);
    const parsedActionExecutions: ParsedActionExecutions = new Map();

    return {
        v: 2,
        generation: params.generation,
        installedPackagesById: buildInstalledPackagesById({
            registry: params.registry,
            installedPackages,
            pluginDiagnosticsByPluginId,
            validatedExecutionOrigins,
            parsedActionExecutions,
            ...(params.pluginExecutionOriginsByPluginId
                ? { pluginExecutionOriginsByPluginId: params.pluginExecutionOriginsByPluginId }
                : {}),
            ...(params.brandAssetsByPluginId
                ? { brandAssetsByPluginId: params.brandAssetsByPluginId }
                : {}),
            ...(params.pluginFinalPolicyCurrentRuntimesById
                ? { pluginFinalPolicyCurrentRuntimesById: params.pluginFinalPolicyCurrentRuntimesById }
                : {}),
        }),
        agentsById: buildAgentsById(params.registry, params.generation, params.externalSessionNativeImport),
        actionsById: buildActionsById(
            params.registry,
            purposeScopes,
            params.pluginExecutionOriginsByPluginId,
            params.resolveActionPresentUserGatePolicy,
            params.pluginFinalPolicyCurrentRuntimesById,
            params.introspectionRuntimeSnapshot?.runtimeFactsByQualifiedId,
            { validatedExecutionOrigins, purposeScopesByKey, parsedActionExecutions },
            params.actionSecretInputPaths,
        ),
        resourcesById: buildResourcesById(
            params.registry,
            purposeScopes,
            params.pluginExecutionOriginsByPluginId,
            { validatedExecutionOrigins, purposeScopesByKey },
        ),
        settingsById: buildSettingsById(params.registry, diagnostics, installedPackages),
        familiesById,
        contributionIntrospection: projectPluginContributionIntrospection({
            generation: params.generation,
            candidates: params.registry.introspectionContributions ?? [],
            diagnostics,
            runtimeFactsByQualifiedId: params.introspectionRuntimeSnapshot?.runtimeFactsByQualifiedId,
            occurrenceIdsByPluginId: params.registry.occurrenceIdsByPluginId,
            includeFamilies: CLIENT_READ_INTROSPECTION_FAMILIES,
        }),
        diagnostics,
    };
}
