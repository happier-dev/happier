import { buildBackendTargetKeyV2, convertBackendTargetRefV2ToV1, parseBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { isBackendTargetDisabledByAccountSettings, type AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { decodeScmDiffSummaryModelOverride, encodeScmDiffSummaryModelOverride, type ScmDiffSummaryCatalogMutationServicesV1,
    type ScmDiffSummaryCatalogUnavailableTargetV1 } from '@happier-dev/protocol/actions/settings/scmDiffSummarySettings';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildScmDiffSummaryModelProfiles } from '@happier-dev/protocol/actions/settings/scmDiffSummaryModels';
import type { TeamCredentialProviderModelCatalogEntryV1 } from '@happier-dev/protocol/teams';
import type { SessionLaunchCredentialReadiness } from '@/session/services/sessionLaunchCredentialReadiness';
import { type StoredCredentials } from '@/persistence';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { isPrimaryAgentContributionDefinition, readAgentStructuredOutputCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { projectNativeModelStructuredOutputCapabilities } from '@/capabilities/probes/nativeCatalogModels';
import { AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { probeAgentModelsBestEffort } from './cliActionDeps/resolveAgentProbeInventoryDeps';
import { createMachineInventoryProbe } from './cliActionDeps/probeMachineInventory';
import type { CliMachineActionCall } from './cliActionDeps/machineTransport';
import { probeAgentSignInStatus } from '@/capabilities/cliAuth/agentSignIn';
import { readAgentRoutingIdForContributionIdentity, indexAgentRoutingIdsByContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { refreshActiveAcpCatalog, readActiveAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createVoiceSettingsOwner, type VoiceSettingsOwner } from '@happier-dev/protocol/voice/settings/voiceSettings';
import { createExternalVoiceProviderSettingsDescriptor } from '@happier-dev/protocol/voice/settings/externalProviderSettings';
import { createExternalVoiceProviderSettingsOwner } from '@happier-dev/protocol/voice/settings/providerSettings';
import { BUNDLED_FIRST_PARTY_VOICE_SELECTION_OPTIONS } from '@happier-dev/protocol/voice/settings/generatedBundledVoiceSelectionOptions';
import { BUILT_IN_VOICE_SETTINGS_REGISTRY_ENTRIES } from '@happier-dev/protocol/voice/settings/builtInRegistry';
import { projectVoiceProviderDeclarationRegistryBase, type VoiceSettingsRegistryEntry } from '@happier-dev/protocol/voice/settings/providerRegistry';
import type { PortableVoiceSettingsBindingContextV1 } from '@happier-dev/protocol/actions/settings/catalogAccountSettingBindings';
import type { VoiceSettingsMutationServicesV1 } from '@happier-dev/protocol/voice/settings/voiceSettingBindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, isCustomAcpAgentContributionIdentityV1, listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { resolveVoiceAgentCatalogSelectionV1, type VoiceAgentCatalogEntryV1 } from '@happier-dev/protocol/voice/settings/voiceAgentSelection';
import { listSelectableBundledAgentExecutionTargets } from '@happier-dev/agents/definitions';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';
import { getAgentStaticModels } from '@happier-dev/agents/models';
import { readProviderStateSharingRiskAgentIdsV1, type ProviderStateSharingAgentV1 } from '@happier-dev/protocol/actions/settings/providerStateSharingMutations';
import { readActiveConnectedAccountCatalog } from '@/settings/connectedAccounts/hydrateConnectedAccountCatalog';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { SpawnFailureV1 } from '@happier-dev/protocol/machines/processes/spawnFailureV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { evaluateOrganizationPolicyLaunchCeiling } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { readLlmTaskPermissionModeV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';

export type CliSettingsCatalogServicesV1 = ScmDiffSummaryCatalogMutationServicesV1<AccountSettings>
    & VoiceSettingsMutationServicesV1<AccountSettings> & Readonly<{
        isCurrent(): Promise<boolean>;
        readProviderStateSharingRiskAgentIds(): readonly string[] | null;
    }>;

/** Native publication/activation facts distinguish no Agents from no authoritative catalog. */
export function projectCliProviderStateSharingRiskAgentIdsV1(
    registry: Pick<ReturnType<typeof readCurrentContributionRegistry>, 'agentDefinitionsById'>,
    readiness: Readonly<{ activated: boolean; unavailable: boolean }>,
): readonly string[] | null {
    if (readiness.unavailable || registry.agentDefinitionsById.size === 0 && !readiness.activated) return null;
    const agents: ProviderStateSharingAgentV1[] = [];
    for (const entry of registry.agentDefinitionsById.values()) {
        const definition = entry.richDefinition?.definition;
        if (!definition) return null;
        agents.push({ agentId: entry.id, capability: definition.capabilities.providerStateSharing });
    }
    return readProviderStateSharingRiskAgentIdsV1(agents);
}

/** The portable settings owner consumes the admitted Voice declarations. */
export function createCliVoiceSettingsBindingContext(projection?: PluginProjectionV2 | null): PortableVoiceSettingsBindingContextV1 {
    const current = readCurrentContributionRegistry();
    const generation = pluginReloadController.getState().generation;
    const entries = new Map<string, VoiceSettingsRegistryEntry>(BUILT_IN_VOICE_SETTINGS_REGISTRY_ENTRIES.map(entry => [entry.providerId, entry]));
    function addProvider(providerId: string, pluginId: string, declaration: NonNullable<VoiceSettingsRegistryEntry['declaration']>, firstParty: boolean) {
        const providerSettings = declaration.settings ? createExternalVoiceProviderSettingsDescriptor(declaration.settings) : null;
        entries.set(providerId, Object.freeze({ providerId, pluginId, declaration,
            source: { kind: firstParty ? 'bundled' as const : 'external' as const },
            kind: declaration.kind === 'conversation' ? 'voice.conversation-provider.v1' : 'voice.speech-engine.v1',
            ...projectVoiceProviderDeclarationRegistryBase({ declaration, providerSettings,
                ...(firstParty ? { selectionOptions: BUNDLED_FIRST_PARTY_VOICE_SELECTION_OPTIONS[providerId] } : {}),
            }),
        }));
    }
    const bundledContributions = [];
    for (const contribution of current.voiceProviders ?? []) {
        const providerId = buildQualifiedPluginContributionKey(contribution.identity);
        const firstParty = contribution.provenance === 'first_party';
        addProvider(providerId, contribution.pluginId, contribution.definition, firstParty);
        if (firstParty) bundledContributions.push({ pluginId: contribution.pluginId, providerId, declaration: contribution.definition });
    }
    for (const entry of Object.values(projection?.familiesById.voiceProviders?.entriesById ?? {})) {
        const declaration = VoiceProviderContributionSchema.safeParse(entry.definition);
        if (!entry.pluginId || !declaration.success || entries.has(entry.id)) continue;
        const providerId = buildQualifiedPluginContributionKey({ pluginId: entry.pluginId, localId: declaration.data.id });
        if (providerId === entry.id && providerId === entry.contributionKey) {
            addProvider(providerId, entry.pluginId, declaration.data, false);
        }
    }
    const registry = {
        get: (providerId: string) => BUILT_IN_VOICE_SETTINGS_REGISTRY_ENTRIES.find(entry => entry.providerId === providerId)
            ?? (readCurrentContributionRegistry() === current ? entries.get(providerId) ?? null : null),
        list: () => readCurrentContributionRegistry() === current ? [...entries.values()] : BUILT_IN_VOICE_SETTINGS_REGISTRY_ENTRIES,
    };
    const owner = createVoiceSettingsOwner({ bundledContributions,
        resolveExternalProviderSettingsOwner: providerId => createExternalVoiceProviderSettingsOwner(providerId, registry.get(providerId)?.providerSettings),
    });
    return { owner, registry, isCurrent: () => readCurrentContributionRegistry() === current && pluginReloadController.getState().generation === generation,
        captureLanguageOwner: providerId => {
        const selected = registry.get(providerId ?? '');
        const builtIn = BUILT_IN_VOICE_SETTINGS_REGISTRY_ENTRIES.some(entry => entry === selected);
        return voice => voice.providerId === providerId && selected !== null && (builtIn || readCurrentContributionRegistry() === current);
    } };
}

function buildTeamSummaryModels(backendTarget: Parameters<typeof buildScmDiffSummaryModelProfiles>[0]['backendTarget'], models: readonly TeamCredentialProviderModelCatalogEntryV1[]) {
    const backendTargetKey = buildBackendTargetKeyV2(backendTarget);
    return models.flatMap(({ descriptor, selection, application }) => {
        const { kind: _kind, ...ref } = selection;
        return buildScmDiffSummaryModelProfiles({ backendTarget, models: [descriptor], endpointProtocol: application.protocol })
            .map(({ effortValues: _effortValues, ...profile }) => {
                const modelSelector = { backendTargetKey, modelId: ref.modelId, modelSelection: { source: 'team_resource' as const, ...ref } };
                return { ...profile, modelSelector: { ...modelSelector, connectedServices: null },
                    catalogId: encodeScmDiffSummaryModelOverride(modelSelector) };
            });
    });
}

/** Native model evidence comes from the same current Agent catalog and probe as Action inventory. */
export function createCliSettingsCatalogServices(params: Readonly<{
    credentials?: StoredCredentials;
    machineId?: string;
    callMachineAction?: CliMachineActionCall;
    homeDomainAction?: ActionExecutorDeps['homeDomainAction'];
    savedSecretOperationContext?: SavedSecretOperationContextV1;
    serverHttpBaseUrl?: string;
    authorizeConnectedAccountRequest?: Parameters<typeof readActiveConnectedAccountCatalog>[0]['authorizeRequest'];
    signal?: AbortSignal;
    serverId?: string;
    expectedAccountId?: string;
    voiceOwner?: VoiceSettingsOwner;
    readMachineAgentProjection?: (machineId: string, signal?: AbortSignal) => Promise<PluginProjectionV2 | null>;
}>): CliSettingsCatalogServicesV1 {
    let remoteProof: Readonly<{ machineId: string; generation: number }> | null = null;
    let sharingProof: Readonly<{ registry: ReturnType<typeof readCurrentContributionRegistry>; generation: number }> | null = null;
    const operationContext = params.savedSecretOperationContext;
    const readAccountSnapshot = () => operationContext ? operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
    const accountIsCurrent = (lifetime: number) => operationContext ? readAccountSnapshot() !== null
        : getActiveAccountSettingsSnapshotLifetimeToken() === lifetime;
    const probeSummaryModels = (input: Parameters<typeof probeAgentModelsBestEffort>[0]) => runWithServerHttpBaseUrl(
        operationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        () => probeAgentModelsBestEffort({ ...input, ...(operationContext ? { savedSecretOperationContext: operationContext } : {}) }));
    const withSummaryLaunchReadiness = async <T>(agentIds: readonly string[], consume: (
        readiness: SessionLaunchCredentialReadiness,
        machine: Readonly<{ serverId: string; serverHttpBaseUrl: string; executionMachineId?: string; credentials?: StoredCredentials }>,
    ) => Promise<T>): Promise<T> => {
        const credentials = operationContext?.credentials ?? params.credentials;
        const serverId = params.serverId ?? configuration.activeServerId;
        const serverHttpBaseUrl = operationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
        const executionMachineId = params.machineId ?? (credentials && !params.authorizeConnectedAccountRequest
            ? await readRegisteredMachineId(serverId, readAccountIdFromToken(credentials.token)) ?? undefined
            : undefined);
        const homeDomainAction = params.homeDomainAction ?? (credentials && executionMachineId && !params.authorizeConnectedAccountRequest
            ? (await import('@/api/accountServerActionDeps')).createAccountServerActionDeps({
                token: credentials.token, credentials, machineId: executionMachineId,
                serverId, serverHttpBaseUrl }).homeDomainAction : undefined);
        const { withSessionLaunchCredentialReadiness } = await import('@/session/services/sessionLaunchCredentialReadiness');
        return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => withSessionLaunchCredentialReadiness({
            credentials, signal: params.signal, operationContext, executionMachineId, homeDomainAction,
            authorizeRequest: params.authorizeConnectedAccountRequest, agentIds,
        }, readiness => consume(readiness, { serverId, serverHttpBaseUrl, executionMachineId, credentials })));
    };
    const readSelectedSummaryCatalog = async (settings: AccountSettings, storedValue: string, capturedAcpCatalog?: AcpCatalogSnapshotV1, bypassCache = false): ReturnType<NonNullable<CliSettingsCatalogServicesV1['readScmDiffSummaryCatalog']>> => {
        const selector = decodeScmDiffSummaryModelOverride(storedValue);
        if (!selector?.backendTargetKey) return null;
        let executionTarget: ReturnType<typeof parseBackendTargetKeyV2>;
        try { executionTarget = parseBackendTargetKeyV2(selector.backendTargetKey); } catch { return null; }
        const registry = readCurrentContributionRegistry();
        const configured = executionTarget.kind === 'agent' && Boolean(executionTarget.definitionId);
        const agentId = executionTarget.kind === 'agent'
            ? readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(registry.agentDefinitionsById.values()),
                executionTarget.identity)
            : executionTarget.kind === 'backend' ? registry.agentDefinitionsById.get(executionTarget.backendId)?.id : undefined;
        if (!agentId) return null;
        const target: ReturnType<typeof readBackendTargetRefV2> = executionTarget.kind === 'backend' ? executionTarget
            : configured ? readBackendTargetRefV2(executionTarget) : { kind: 'backend', backendId: agentId, sourceKind: 'built_in' };
        if (isBackendTargetDisabledByAccountSettings(settings, target)) return null;
        const acpCatalog = configured ? capturedAcpCatalog ?? (params.credentials
            ? await refreshActiveAcpCatalog({ credentials: params.credentials, signal: params.signal, operationContext }) : undefined) : undefined;
        if (configured && acpCatalog?.status !== 'ready') return null;
        const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        const isCurrent = (current: AccountSettings) => !params.signal?.aborted
            && readCurrentContributionRegistry() === registry
            && accountIsCurrent(lifetime)
            && (!acpCatalog || readAccountSnapshot()?.acpCatalog === acpCatalog)
            && sameStrictJsonValue(current.backendEnabledByTargetKey, settings.backendEnabledByTargetKey, { omitUndefinedObjectMembers: true });
        const selection = selector.modelSelection;
        if (selection && 'source' in selection && selection.source === 'team_resource') {
            return withSummaryLaunchReadiness([], async ({ readTeamModels }) => ({
                profiles: buildTeamSummaryModels(executionTarget, await readTeamModels(agentId, selection.agentTargetKey)),
                isCurrent,
            }));
        }
        const probe = await probeSummaryModels({ agentId, cwd: sessionWorkingDirectory(), accountSettings: settings,
            catalogEntry: registry.catalogEntriesById[agentId], backendTarget: convertBackendTargetRefV2ToV1(target), bypassCache,
            ...(params.credentials ? { credentials: params.credentials } : {}),
            ...(acpCatalog ? { acpCatalogSnapshot: acpCatalog } : {}), ...(params.signal ? { signal: params.signal } : {}),
        });
        params.signal?.throwIfAborted();
        const profiles = probe.source === 'unavailable' ? [] : buildScmDiffSummaryModelProfiles({ backendTarget: executionTarget, models: probe.availableModels, endpointProtocol: null,
            catalogModels: getAgentStaticModels(agentId, { catalogOnly: true }) });
        return { profiles, ...(probe.spawnFailure ? { probeFailures: [{ backendTargetKey: selector.backendTargetKey, spawnFailure: probe.spawnFailure }] } : {}),
            isCurrent };
    };
    const services: CliSettingsCatalogServicesV1 = {
        isCurrent: async () => {
            if (params.signal?.aborted) return false;
            if (operationContext && !await operationContext.isCurrent()) return false;
            if (sharingProof) {
                const state = pluginReloadController.getState();
                if (readCurrentContributionRegistry() !== sharingProof.registry || state.generation !== sharingProof.generation
                    || (state.activeRegistry ? !pluginReloadController.isRuntimeRegistryCurrent(state.activeRegistry)
                        : state.lastResult?.ok === false)) return false;
            }
            const proof = remoteProof;
            if (!proof) return true;
            const latest = await params.readMachineAgentProjection?.(proof.machineId, params.signal);
            return !params.signal?.aborted && latest?.generation === proof.generation;
        },
        readProviderStateSharingRiskAgentIds: () => {
            const registry = readCurrentContributionRegistry();
            const state = pluginReloadController.getState();
            const generation = state.generation;
            if (params.signal?.aborted || sharingProof && (sharingProof.registry !== registry || sharingProof.generation !== generation)) return null;
            // The cold snapshot has no activated-empty proof; a failed/stale runtime is not an empty risk catalog.
            const activated = state.activeRegistry && pluginReloadController.isRuntimeRegistryCurrent(state.activeRegistry)
                && state.activeRegistry.contributes === registry;
            sharingProof ??= { registry, generation };
            return projectCliProviderStateSharingRiskAgentIdsV1(registry, { activated: Boolean(activated),
                unavailable: state.activeRegistry ? !activated : state.lastResult?.ok === false });
        },
        readAgentCatalog: async (settings, selectedValue) => {
            const bundledEntries = listSelectableBundledAgentExecutionTargets().map(({ agentId, target }) => ({
                agentId, backendTargetKey: buildBackendTargetKeyV2(target), identity: target.identity,
                projectionGeneration: null, isBuiltIn: true,
                enabled: !isBackendTargetDisabledByAccountSettings(settings, target),
            }));
            if (selectedValue && resolveVoiceAgentCatalogSelectionV1(bundledEntries, selectedValue)) {
                return { entries: bundledEntries, isCurrent: latest => !params.signal?.aborted
                    && sameStrictJsonValue(latest.backendEnabledByTargetKey, settings.backendEnabledByTargetKey, { omitUndefinedObjectMembers: true }) };
            }
            // Automatic Voice selection is UI-local (sticky/preferred computer), not this process.
            // Fixed computers use exact machine evidence; native fallback is admitted only for this computer.
            const voice = params.voiceOwner?.voiceSettingsParse(settings.voice);
            if (!voice || voice.executionMachine.mode !== 'fixed' || !voice.executionMachine.machineId
                || !params.serverId || !params.expectedAccountId || !params.credentials) return null;
            const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
            const projection = params.readMachineAgentProjection
                ? await params.readMachineAgentProjection(voice.executionMachine.machineId, params.signal) : null;
            if (params.readMachineAgentProjection && !projection) return null;
            const registry = projection ? null : readCurrentContributionRegistry();
            if (registry) {
                if (await readRegisteredMachineId(params.serverId, params.expectedAccountId) !== voice.executionMachine.machineId) return null;
            }
            const generation = projection?.generation ?? pluginReloadController.getState().generation;
            const entries: VoiceAgentCatalogEntryV1[] = projection ? Object.values(projection.agentsById).flatMap(entry => {
                if (!entry.identity) return [];
                const isBuiltIn = entry.isBuiltIn === true;
                return listAgentExecutionTargetsV1(entry.identity).map(target => {
                    const backendTargetKey = buildBackendTargetKeyV2(target);
                    return { agentId: entry.id, backendTargetKey, identity: target.identity,
                        projectionGeneration: isBuiltIn ? null : generation, isBuiltIn,
                        enabled: !isBackendTargetDisabledByAccountSettings(settings, backendTargetKey) };
                });
            }) : [...registry!.agentDefinitionsById.values()].flatMap(entry => {
                if (!entry.identity || !registry!.catalogEntriesById[entry.id]) return [];
                const isBuiltIn = entry.provenance === 'first_party';
                return listAgentExecutionTargetsV1(entry.identity).map(target => {
                    const backendTargetKey = buildBackendTargetKeyV2(target);
                    return { agentId: entry.id, backendTargetKey,
                        identity: target.identity, projectionGeneration: isBuiltIn ? null : generation, isBuiltIn,
                        enabled: !isBackendTargetDisabledByAccountSettings(settings, backendTargetKey),
                    };
                });
            });
            const configuredAgent = projection
                ? Object.values(projection.agentsById).find(entry => isCustomAcpAgentContributionIdentityV1(entry.identity))
                : [...registry!.agentDefinitionsById.values()].find(entry => isCustomAcpAgentContributionIdentityV1(entry.identity));
            const catalog = configuredAgent ? await refreshActiveAcpCatalog({ credentials: params.credentials, signal: params.signal }) : null;
            if (configuredAgent && catalog?.status !== 'ready') return null;
            if (configuredAgent && catalog?.status === 'ready') for (const definition of catalog.record.definitions) {
                for (const target of listAgentExecutionTargetsV1(CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, [definition.id])) {
                    entries.push({ agentId: configuredAgent.id, backendTargetKey: buildBackendTargetKeyV2(target),
                        identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, projectionGeneration: generation, isBuiltIn: false,
                        enabled: !isBackendTargetDisabledByAccountSettings(settings, target),
                    });
                }
            }
            if (projection) remoteProof = { machineId: voice.executionMachine.machineId, generation };
            return { entries, isCurrent: latest => !params.signal?.aborted
                && (!registry || readCurrentContributionRegistry() === registry && pluginReloadController.getState().generation === generation)
                && getActiveAccountSettingsSnapshotLifetimeToken() === lifetime && (!catalog || readActiveAcpCatalog() === catalog)
                && params.voiceOwner?.voiceSettingsParse(latest.voice).providerId === voice.providerId
                && sameStrictJsonValue(params.voiceOwner?.voiceSettingsParse(latest.voice).executionMachine, voice.executionMachine, { omitUndefinedObjectMembers: true })
                && sameStrictJsonValue(latest.backendEnabledByTargetKey, settings.backendEnabledByTargetKey, { omitUndefinedObjectMembers: true }),
            };
        },
        readScmDiffSummaryCatalog: async (settings, storedValue, options) => {
            params.signal?.throwIfAborted();
            if (options?.includeConfigured) {
                const automatic = await services.readScmDiffSummaryCatalog!(settings, '');
                if (!automatic) return null;
                const registry = readCurrentContributionRegistry();
                const configuredAgent = [...registry.agentDefinitionsById.values()].find(entry => isCustomAcpAgentContributionIdentityV1(entry.identity));
                const acpCatalog = configuredAgent && params.credentials
                    ? await refreshActiveAcpCatalog({ credentials: params.credentials, signal: params.signal, operationContext }) : undefined;
                const configuredTargets = acpCatalog?.status === 'ready'
                    ? acpCatalog.record.definitions.flatMap(definition => listAgentExecutionTargetsV1(CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, [definition.id]))
                        .filter(target => !isBackendTargetDisabledByAccountSettings(settings, target)).map(buildBackendTargetKeyV2) : [];
                const discoveryTargetKeys = [...new Set([...(automatic.discoveryTargetKeys ?? []), ...configuredTargets])];
                // Automatic authentication evidence ranks defaults; it does not
                // withdraw explicit models for connected or attached selections.
                // Authored model facts need no native launch. Dynamic evidence
                // still uses the selected/discovery probe below.
                const unavailableTargetKeys = new Set(automatic.unavailableTargets?.map(target => target.backendTargetKey));
                const explicitProfiles = [...registry.agentDefinitionsById.values()].flatMap(entry => entry.identity
                    ? listAgentExecutionTargetsV1(entry.identity).flatMap(target => unavailableTargetKeys.has(buildBackendTargetKeyV2(target))
                        ? buildScmDiffSummaryModelProfiles({ backendTarget: target, endpointProtocol: null,
                            models: projectNativeModelStructuredOutputCapabilities(getAgentStaticModels(entry.id, { catalogOnly: true }),
                                readAgentStructuredOutputCapabilities(entry.richDefinition?.definition)?.formats) }) : []) : []);
                const requestedTargets = new Set(configuredTargets);
                // Automatic authentication ranks defaults, not explicit model discovery.
                // Agents without authored models still need their native catalog when
                // the Session supplies a connected binding instead of a native login.
                for (const entry of registry.agentDefinitionsById.values()) {
                    if (!entry.identity || getAgentStaticModels(entry.id, { catalogOnly: true }).length) continue;
                    for (const target of listAgentExecutionTargetsV1(entry.identity)) {
                        const key = buildBackendTargetKeyV2(target);
                        if (unavailableTargetKeys.has(key) && discoveryTargetKeys.includes(key)) requestedTargets.add(key);
                    }
                }
                const selected = decodeScmDiffSummaryModelOverride(storedValue);
                if (selected?.backendTargetKey && discoveryTargetKeys.includes(selected.backendTargetKey)) requestedTargets.add(selected.backendTargetKey);
                if (options.discoveryTargetKey && discoveryTargetKeys.includes(options.discoveryTargetKey)) requestedTargets.add(options.discoveryTargetKey);
                const selection = selected?.modelSelection;
                const [selectedCatalogs, selectedTeamCatalog] = await Promise.all([
                    Promise.all([...requestedTargets].map(backendTargetKey => readSelectedSummaryCatalog(settings,
                        encodeScmDiffSummaryModelOverride({ backendTargetKey, modelId: selected?.backendTargetKey === backendTargetKey ? selected.modelId : 'default' }),
                        acpCatalog, backendTargetKey === options.discoveryTargetKey))),
                    selection && 'source' in selection && selection.source === 'team_resource' && requestedTargets.has(selection.agentTargetKey)
                        ? readSelectedSummaryCatalog(settings, storedValue, acpCatalog) : null,
                ]);
                const profiles = [...new Map([...automatic.profiles, ...explicitProfiles, ...selectedCatalogs.flatMap(catalog => catalog?.profiles ?? []),
                    ...(selectedTeamCatalog?.profiles ?? [])].map(profile => [profile.catalogId, profile])).values()];
                const failuresByTarget = new Map((automatic.probeFailures ?? []).map(failure => [failure.backendTargetKey, failure]));
                [...requestedTargets].forEach((target, index) => {
                    const catalog = selectedCatalogs[index];
                    if (!catalog) return;
                    failuresByTarget.delete(target);
                    for (const failure of catalog.probeFailures ?? []) failuresByTarget.set(failure.backendTargetKey, failure);
                });
                const probeFailures = [...failuresByTarget.values()];
                return { profiles, automaticProfiles: automatic.profiles, discoveryTargetKeys, ...(probeFailures.length ? { probeFailures } : {}),
                    ...(automatic.unavailableReason ? { unavailableReason: automatic.unavailableReason } : {}),
                    ...(automatic.unavailableTargets?.length ? { unavailableTargets: automatic.unavailableTargets } : {}),
                    isCurrent: current => automatic.isCurrent(current) && readCurrentContributionRegistry() === registry
                        && (!acpCatalog || readAccountSnapshot()?.acpCatalog === acpCatalog)
                        && selectedCatalogs.every(catalog => !catalog || catalog.isCurrent(current))
                        && (!selectedTeamCatalog || selectedTeamCatalog.isCurrent(current)) };
            }
            if (!storedValue) {
                const registry = readCurrentContributionRegistry();
                const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
                const policy = configuration.organizationPolicy;
                const permission = executionRunPermissionIntentV1(readLlmTaskPermissionModeV1('scm_diff_summary'));
                // Auto consumes the same Machine policy decision that admits the eventual Run.
                const agents = [...registry.agentDefinitionsById.values()].filter(({ id }) =>
                    evaluateOrganizationPolicyLaunchCeiling(policy, {
                        matchesRoutingId: configured => areSameAgentRoutingIdentity(id, configured),
                    }, permission).ok);
                const discoveryTargetKeys = new Set<string>();
                const noToolsByTarget = new Map<string, boolean>();
                const unavailableTargets: ScmDiffSummaryCatalogUnavailableTargetV1[] = [];
                const probeFailures: Array<{ backendTargetKey: string; spawnFailure: SpawnFailureV1 }> = [];
                const routingIds = indexAgentRoutingIdsByContributionIdentity(agents);
                return withSummaryLaunchReadiness(agents.map(entry => entry.id), async ({ purposeCatalog, readAgent },
                    { credentials, serverId, serverHttpBaseUrl, executionMachineId }) => {
                    const callMachineAction: CliMachineActionCall | undefined = params.callMachineAction
                        ?? (credentials && !params.authorizeConnectedAccountRequest ? async request => {
                            const { createCliMachineActionTransport } = await import('./cliActionDeps/machineTransport');
                            return createCliMachineActionTransport({ credentials, serverId, serverHttpBaseUrl }).callMachineAction(request);
                        } : undefined);
                    const probePersonalModels = createMachineInventoryProbe({ serverId, callMachineAction: callMachineAction
                        ? request => callMachineAction({ ...request, exactMachine: true }) : undefined });
                    const profiles = (await Promise.all(agents.map(async entry => {
                        const targets = entry.identity ? listAgentExecutionTargetsV1(entry.identity)
                            .filter(target => !isBackendTargetDisabledByAccountSettings(settings, target)) : [];
                        const staticModels = getAgentStaticModels(entry.id, { catalogOnly: true });
                        if (targets.length === 0) return [];
                        const targetKeys = targets.map(buildBackendTargetKeyV2);
                        const definition = entry.richDefinition?.definition;
                        const noTools = definition && isPrimaryAgentContributionDefinition(definition)
                            ? definition.capabilities.tools?.noTools : undefined;
                        for (const key of targetKeys) {
                            discoveryTargetKeys.add(key);
                            if (noTools !== undefined) noToolsByTarget.set(key, noTools);
                        }
                        return (await Promise.all(targets.map(async executionTarget => {
                            const agentId = readAgentRoutingIdForContributionIdentity(routingIds, executionTarget.identity);
                            if (!agentId) return [];
                            const target = readBackendTargetRefV2({ kind: 'backend', backendId: agentId, sourceKind: 'built_in' });
                            if (isBackendTargetDisabledByAccountSettings(settings, target)) return [];
                            const backendTargetKey = buildBackendTargetKeyV2(executionTarget);
                            const route = await readAgent(agentId, backendTargetKey);
                            if (route.kind === 'unavailable') {
                                unavailableTargets.push({ backendTargetKey, reason: route.reason });
                                return [];
                            }
                            if (route.kind === 'team') {
                                return buildTeamSummaryModels(executionTarget, route.models);
                            }
                            const observation = staticModels.length ? null : route.kind === 'personal'
                                ? await probePersonalModels({ agentId, backendTarget: target, method: 'probeModels', schema: AgentModelsProbeObservationSchema,
                                    args: { machineId: executionMachineId, backendTargetKey, signal: params.signal,
                                        probe: { cwd: sessionWorkingDirectory(), connectedServices: route.connectedServices } } })
                                : await probeSummaryModels({
                                    agentId, cwd: sessionWorkingDirectory(), accountSettings: settings,
                                    catalogEntry: registry.catalogEntriesById[agentId], backendTarget: convertBackendTargetRefV2ToV1(target),
                                    ...(params.credentials ? { credentials: params.credentials } : {}), signal: params.signal,
                                });
                            if (observation && 'ok' in observation) return [];
                            if (observation?.spawnFailure) probeFailures.push({ backendTargetKey, spawnFailure: observation.spawnFailure });
                            if (route.kind === 'personal' && observation?.source === 'unavailable') return [];
                            const models = observation?.availableModels ?? projectNativeModelStructuredOutputCapabilities(staticModels,
                                readAgentStructuredOutputCapabilities(entry.richDefinition?.definition)?.formats);
                            const modelProfiles = buildScmDiffSummaryModelProfiles({ backendTarget: executionTarget, models, endpointProtocol: null });
                            return route.kind === 'personal' ? modelProfiles.map(profile => {
                                const modelSelector = { ...profile.modelSelector, backendTargetKey, connectedServices: route.connectedServices };
                                return { ...profile, modelSelector, catalogId: encodeScmDiffSummaryModelOverride(modelSelector) };
                            }) : modelProfiles;
                        }))).flat();
                    }))).flat();
                    return { profiles, discoveryTargetKeys: [...discoveryTargetKeys], noToolsByTarget, ...(probeFailures.length ? { probeFailures } : {}),
                        ...(unavailableTargets.length ? { unavailableTargets } : {}),
                        ...(purposeCatalog && purposeCatalog.status !== 'ready' ? { unavailableReason: 'account_metadata_unavailable' as const } : {}),
                        isCurrent: current => !params.signal?.aborted
                        && readCurrentContributionRegistry() === registry
                        && accountIsCurrent(lifetime)
                        && (purposeCatalog?.status !== 'ready' || readAccountSnapshot()?.connectedPurposeCatalog === purposeCatalog)
                        && sameStrictJsonValue(current.backendEnabledByTargetKey, settings.backendEnabledByTargetKey, { omitUndefinedObjectMembers: true }) };
                });
            }
            return readSelectedSummaryCatalog(settings, storedValue);
        },
    };
    return services;
}
