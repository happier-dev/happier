import * as React from 'react';

import {
    getAgentResumeExperimentsFromSettings,
    getNewSessionRelevantInstallableDepKeys,
    type AgentId,
} from '@/agents/catalog/catalog';
import {
    type ResolvedBackendCatalogEntry,
} from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { getInstallablesRegistryEntries } from '@/capabilities/installablesRegistry';
import type { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { hasAgentCliOverride } from '@happier-dev/protocol/plugins/contributions/agentCliMetadata';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities';
import { findMachineAgentForBackendTargetKey } from '@/agents/machineAgents/machineAgentCatalog';
import { projectMachineAgentsToCliAvailability } from '@/agents/machineAgents/machineAgentCliAvailability';
import { useDaemonScopedMachineCapabilitiesCache } from '@/hooks/server/useDaemonScopedMachineCapabilitiesCache';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { getProfileEnvironmentVariables, isProfileCompatibleWithBackendTarget } from '@/sync/domains/profiles/profileCompatibility';
import { useResumeCapabilityOptions } from '@/agents/hooks/useResumeCapabilityOptions';
import { canAgentResume } from '@/agents/runtime/resumeCapabilities';
import {
    isAgentSelectableForNewSession,
    resolveBackendEntryUnavailabilityReasonForNewSession,
    resolveProfileAvailabilityForNewSession,
} from '@/components/sessions/new/modules/newSessionAgentSelection';
import { runAfterInteractionsWithFallback } from '@/utils/timing/runAfterInteractionsWithFallback';
import { machineRunsSessionsWithoutTerminalHost, resolveTerminalHost } from '@/sync/domains/settings/terminalSettings';
import { resolveWindowsTerminalAvailable } from '@/capabilities/windowsTerminalAvailability';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import { useSettingsSelector } from '@/sync/store/hooks';
import { resolveAgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { getAgentUiSettingsKeys } from '@/agents/catalog/useAgentUiSettings';
import type {
    AgentPluginSettingsReadiness,
    AgentPluginSettingsSnapshot,
} from '@/agents/registry/registryUiBehavior';
import type { PersistedBackendTargetRefV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { BackendNewSessionOptionStateByTargetKey } from '@/utils/sessions/backendNewSessionOptionState';
import { describeMachineDestinationEligibility, isMachineStartedOnSend, resolveMachineDestinationPurposeEligibility } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { resolveMachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { resolveNewSessionBehaviorAgentId } from '@/components/sessions/new/modules/newSessionBehaviorAgent';
import { useMachineManagedPresence } from '@/components/machines/useMachineManagedPresence';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import { resolvePluginProjectScopeRefusalV1 } from '@happier-dev/protocol/plugins/availability/v1';

type ProfileAvailability = Readonly<{ available: boolean; reason?: string }>;
const EMPTY_PROFILE_AVAILABILITY_MAP: ReadonlyMap<string, ProfileAvailability> = new Map();

function usesPresetProgram(environment: Readonly<Record<string, string>> | undefined, agentId: string): boolean {
    return hasAgentCliOverride(agentId, key => environment?.[key]);
}

export function useNewSessionAvailabilityState(params: Readonly<{
    selectedMachineId: string | null;
    selectedMachine: Machine | null;
    projectDirectory?: string | null;
    /** The selection owner and launch admission consume the same credential-qualified inventory. */
    machineAgents: ReturnType<typeof useMachineAgents>;
    /** Embedded composers read cached availability until the person reaches for them. */
    machineProbesEnabled?: boolean;
    windowsTerminalRequested?: boolean;
    capabilityServerId: string;
    externalSessionsFeatureEnabled: boolean;
    settings: Parameters<typeof resolveTerminalHost>[0]['settings'] & Pick<Settings, 'backendEnabledByTargetKey'>;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    pluginSettingsAgentId?: string | null;
    pluginSettingsReadiness?: AgentPluginSettingsReadiness | null;
    /** Explicit bundled behavior backing for static New Session controls. */
    staticAgentId?: AgentId | null;
    /**
     * The selected target's operational Agent identity, which an installed
     * (non-bundled) Agent has even though it has no bundled catalog backing.
     */
    runtimeCarrierAgentId?: string | null;
    /** Current daemon projection for the selected machine's public managed dependencies. */
    pluginProjectionV2?: Pick<PluginProjectionV2, 'familiesById'> | null;
    /** @deprecated Direct callers without a projected backend entry are bundled-only. */
    agentType?: AgentId;
    resumeSessionId: string | null;
    backendNewSessionOptionStateByTargetKey: Readonly<BackendNewSessionOptionStateByTargetKey>;
    resolvedBackendEntries: readonly ResolvedBackendCatalogEntry[];
    offersCloudPlacement?: (entry: ResolvedBackendCatalogEntry) => boolean;
    /** The person chose a new computer. The start installs the Agent there. */
    startsOnNewComputer?: boolean;
    selectedBackendEntry: ResolvedBackendCatalogEntry | null;
    setBackendTarget: React.Dispatch<React.SetStateAction<PersistedBackendTargetRefV2>>;
    machines: ReadonlyArray<Machine>;
    allProfiles: ReadonlyArray<AIBackendProfile>;
    selectedProfile?: AIBackendProfile | null;
}>) {
    const { binding } = useServerCredentialAccountScopeBinding(params.capabilityServerId);
    const scope = binding?.isCurrent() ? binding.scope : null;
    const machineProbesEnabled = params.machineProbesEnabled !== false;
    const staticAgentId = params.staticAgentId ?? params.agentType ?? null;
    const behaviorAgentId = resolveNewSessionBehaviorAgentId({
        runtimeCarrierAgentId: params.runtimeCarrierAgentId,
        staticAgentId,
        agentType: params.agentType,
    });
    const selectedAgentSettingsReady = params.pluginSettingsReadiness === null
        || params.pluginSettingsReadiness === undefined
        || params.pluginSettingsReadiness.ready;
    const machineAgents = params.machineAgents;
    const tmuxRequested = !machineRunsSessionsWithoutTerminalHost(params.selectedMachine?.metadata)
        && resolveTerminalHost({ settings: params.settings, machineId: params.selectedMachineId }) === 'tmux';
    const availabilitySettingsKeys = React.useMemo(() => getAgentUiSettingsKeys({
        agentIds: behaviorAgentId ? [behaviorAgentId] : [],
        machineId: params.selectedMachineId,
        domain: 'availability',
    }), [behaviorAgentId, params.selectedMachineId]);
    const relevantInstallableDepKeys = useSettingsSelector(React.useCallback((settings) => {
        if (!params.selectedMachineId || !behaviorAgentId) return [];

        const experiments = getAgentResumeExperimentsFromSettings(behaviorAgentId, settings, params.selectedMachineId, params.pluginSettings);
        return getNewSessionRelevantInstallableDepKeys({
            agentId: behaviorAgentId,
            settings,
            experiments,
            pluginSettings: params.pluginSettings,
            resumeSessionId: params.resumeSessionId ?? '',
            machineId: params.selectedMachineId,
        });
    }, [behaviorAgentId, params.pluginSettings, params.pluginProjectionV2, params.resumeSessionId, params.selectedMachineId]), availabilitySettingsKeys);
    const selectedInstallables = React.useMemo(() => relevantInstallableDepKeys.length === 0 ? []
        : getInstallablesRegistryEntries({ pluginProjection: params.pluginProjectionV2 ?? undefined })
            .filter((entry) => relevantInstallableDepKeys.includes(entry.key)), [params.pluginProjectionV2, relevantInstallableDepKeys]);
    const systemRequest = React.useMemo(() => ({ requests: [
        ...(tmuxRequested ? [{ id: 'tool.tmux' as const }] : []),
        ...(params.windowsTerminalRequested ? [{ id: 'tool.windowsTerminal' as const }] : []),
        ...selectedInstallables.map((entry) => ({ id: entry.capabilityId })),
    ] }), [params.windowsTerminalRequested, selectedInstallables, tmuxRequested]);
    const { state: selectedMachineCapabilities, refresh: refreshSelectedMachineCapabilities, cacheKeySalt } = useDaemonScopedMachineCapabilitiesCache({
        machineId: params.selectedMachineId,
        serverId: params.capabilityServerId,
        enabled: false,
        request: systemRequest,
    });
    const selectedMachineCapabilitiesSnapshot = React.useMemo(() => {
        return selectedMachineCapabilities.status === 'loaded'
            ? selectedMachineCapabilities.snapshot
            : selectedMachineCapabilities.status === 'loading'
                ? selectedMachineCapabilities.snapshot
                : selectedMachineCapabilities.status === 'error'
                    ? selectedMachineCapabilities.snapshot
                    : undefined;
    }, [selectedMachineCapabilities]);

    const cliAvailability = React.useMemo(() => projectMachineAgentsToCliAvailability({
        ...machineAgents,
        systemToolCapabilities: selectedMachineCapabilitiesSnapshot?.response,
    }), [machineAgents, selectedMachineCapabilitiesSnapshot]);

    const { resumeCapabilityOptions: resumeCapabilityOptionsResolved } = useResumeCapabilityOptions({
        agentId: behaviorAgentId,
        machineId: params.selectedMachineId,
        serverId: params.capabilityServerId,
        settings: params.settings,
        pluginSettings: params.pluginSettings,
        load: machineProbesEnabled,
    });

    const resumeBackendTarget = params.selectedBackendEntry?.backendTarget;
    const showResumePicker = React.useMemo(() => (
        behaviorAgentId !== null && canAgentResume(behaviorAgentId, { ...resumeCapabilityOptionsResolved, backendTarget: resumeBackendTarget })
    ), [behaviorAgentId, resumeBackendTarget, resumeCapabilityOptionsResolved]);

    const wizardInstallableDeps = React.useMemo(() => {
        const results = selectedMachineCapabilitiesSnapshot?.response.results;
        return selectedInstallables.map((entry) => {
            const depStatus = entry.getStatus(results);
            const detectResult = entry.getDetectResult(results);
            return { entry, depStatus, detectResult };
        });
    }, [
        selectedInstallables,
        selectedMachineCapabilitiesSnapshot,
    ]);

    const {
        selectedMachineStartsOnSend, machineAgentsById, getBackendEntryMachineAgent,
        isAgentSelectable, getBackendEntryPlacementAvailability, getBackendEntryUnavailabilityReason, isBackendEntrySelectable,
    } = useNewSessionMachineAgentAvailability(params, scope);

    const readPresenceMachines = React.useCallback(() => [params.selectedMachine], [params.selectedMachine]);
    const readReachability = React.useCallback((nowMs: number) => (
        params.selectedMachineId && params.selectedMachine
            ? resolveMachineReachability(scope, params.selectedMachine, nowMs) : 'unknown'
    ), [params.selectedMachineId, params.selectedMachine, scope]);
    const presenceTargets = React.useMemo(() => [{ serverId: scope?.serverId, machineIds: params.selectedMachineId ? [params.selectedMachineId] : [] }],
        [scope?.serverId, params.selectedMachineId]);
    const selectedMachineReachability = useMachinePresenceSnapshot(readPresenceMachines, readReachability, presenceTargets);
    const selectedMachineOnline = selectedMachineReachability === 'reachable';
    const selectedMachineManagedPresence = useMachineManagedPresence(params.capabilityServerId, params.selectedMachine);

    // The picker row's own refusal, for the composer whose Send it turns off. An unreachable Machine says that instead.
    const selectedMachineStartRefusal = React.useMemo(() => {
        if (!params.selectedMachine || !selectedMachineOnline) return undefined;
        const eligibility = resolveMachineDestinationPurposeEligibility('session', undefined, params.selectedMachine, scope);
        return describeMachineDestinationEligibility(eligibility, params.selectedMachine, undefined, 'session');
    }, [params.selectedMachine, scope, selectedMachineOnline]);

    const selectedMachineSpawnReadiness = React.useMemo(() => {
        const rpcAvailable = selectedMachineCapabilities.status === 'loaded' ? true
            : selectedMachineOnline ? 'unknown' : undefined;
        return resolveMachineSpawnReadiness({
            selectedMachineId: params.selectedMachineId,
            machine: params.selectedMachine,
            scope,
            rpcAvailable,
            keyAvailable: rpcAvailable,
            machineReachable: selectedMachineOnline,
            requireExactSpawnReadiness: true,
        });
    }, [
        params.selectedMachine,
        params.selectedMachineId,
        selectedMachineCapabilities.status,
        selectedMachineOnline,
        selectedMachineReachability,
        scope,
    ]);

    const initialRefreshKey = React.useMemo(() => {
        const machineId = String(params.selectedMachineId ?? '').trim();
        if (!machineId) return null;
        const serverId = String(params.capabilityServerId ?? '').trim() || 'active';
        return JSON.stringify([serverId, machineId, cacheKeySalt, systemRequest]);
    }, [params.capabilityServerId, params.selectedMachineId, cacheKeySalt, systemRequest]);

    const initialRefreshHandledKeyRef = React.useRef<string | null>(null);

    React.useEffect(() => {
        if (!machineProbesEnabled) return;
        if (!initialRefreshKey) return;
        if (!selectedMachineOnline) {
            initialRefreshHandledKeyRef.current = null;
            return;
        }

        // Guard against effect churn (e.g. refresh callback identity changes due to
        // upstream server switching / hot reload / hook rebuilds). The initial “probe wave”
        // should run once per daemon-scoped cache namespace while the machine remains online.
        if (initialRefreshHandledKeyRef.current === initialRefreshKey) return;
        initialRefreshHandledKeyRef.current = initialRefreshKey;

        return runAfterInteractionsWithFallback(() => {
            refreshSelectedMachineCapabilities();
        });
    }, [initialRefreshKey, machineProbesEnabled, refreshSelectedMachineCapabilities, selectedMachineOnline]);

    const onWindowsTerminalIntent = React.useCallback(() => {
        if (!machineProbesEnabled || !selectedMachineOnline) return;
        refreshSelectedMachineCapabilities({ request: { requests: [{ id: 'tool.windowsTerminal' }] } });
    }, [machineProbesEnabled, refreshSelectedMachineCapabilities, selectedMachineOnline]);

    const getCompatibleProfileBackendEntries = React.useCallback((profile: AIBackendProfile) => {
        // Fail closed: malformed/untyped projection entries must not crash profile availability resolution.
        return params.resolvedBackendEntries.filter((entry) => (
            entry.backendTarget
            && isProfileCompatibleWithBackendTarget(profile, entry.backendTarget)
        ));
    }, [params.resolvedBackendEntries]);

    const isProfileAvailable = React.useCallback((profile: AIBackendProfile): ProfileAvailability => {
        const environment = getProfileEnvironmentVariables(profile);
        return resolveProfileAvailabilityForNewSession({
            candidateBackendEntries: getCompatibleProfileBackendEntries(profile),
            machineAgentsById,
            machineAgentsStatus: machineAgents.status,
            machineReachability: selectedMachineReachability,
            machineStartsOnSend: selectedMachineStartsOnSend,
            usesPresetProgramForEntry: entry => usesPresetProgram(environment, entry.agentId),
        });
    }, [getCompatibleProfileBackendEntries, machineAgentsById, machineAgents.status, selectedMachineReachability, selectedMachineStartsOnSend]);

    const profileAvailabilityById = React.useMemo(() => {
        if (params.allProfiles.length === 0) return EMPTY_PROFILE_AVAILABILITY_MAP as Map<string, ProfileAvailability>;
        const map = new Map<string, ProfileAvailability>();
        for (const profile of params.allProfiles) {
            map.set(profile.id, isProfileAvailable(profile));
        }
        return map;
    }, [isProfileAvailable, params.allProfiles]);

    const selectedMachineIsWindows = params.selectedMachine?.metadata?.platform === 'win32';
    const windowsTerminalAvailable = React.useMemo(() => resolveWindowsTerminalAvailable({
        targetIsWindows: selectedMachineIsWindows,
        response: selectedMachineCapabilitiesSnapshot?.response,
    }), [selectedMachineCapabilitiesSnapshot, selectedMachineIsWindows]);

    return {
        cliAvailability,
        selectedMachineOnline,
        selectedMachineReachability,
        selectedMachineManagedPresence,
        selectedMachineCapabilities,
        capabilitiesCacheKeySalt: cacheKeySalt,
        selectedMachineCapabilitiesSnapshot,
        selectedMachineSpawnReadiness,
        selectedMachineStartRefusal,
        selectedMachineStartsOnSend,
        selectedAgentSettingsReady,
        tmuxRequested,
        showResumePicker,
        wizardInstallableDeps,
        machineAgents,
        machineAgentsById,
        getBackendEntryMachineAgent,
        isAgentSelectable,
        isBackendEntrySelectable,
        getBackendEntryUnavailabilityReason,
        getBackendEntryPlacementAvailability,
        getCompatibleProfileBackendEntries,
        profileAvailabilityById,
        selectedMachineIsWindows,
        windowsTerminalAvailable,
        onWindowsTerminalIntent,
    };
}

/** Eligibility and placement of an Agent on the chosen computer, shared by New Session and plan steps. */
export function useNewSessionMachineAgentAvailability(
    params: Pick<Parameters<typeof useNewSessionAvailabilityState>[0],
        'selectedMachineId' | 'selectedMachine' | 'projectDirectory' | 'machineAgents' | 'selectedProfile'
        | 'resolvedBackendEntries' | 'offersCloudPlacement' | 'startsOnNewComputer'>,
    scope: ServerAccountScope | null,
) {
    const { machineAgents } = params;
    // A configured definition is a distinct inventory row, even when its Agent is shared.
    const machineAgentsById = React.useMemo(() => Object.fromEntries(machineAgents.agents.map((agent) => [buildMachineAgentInventoryKey(agent), agent])), [machineAgents.agents]);
    const getBackendEntryMachineAgent = React.useCallback((entry: ResolvedBackendCatalogEntry) =>
        findMachineAgentForBackendTargetKey(machineAgents.agents, entry.backendTargetKey), [machineAgents.agents]);
    const selectedMachineStartsOnSend = isMachineStartedOnSend(params.selectedMachine, scope);
    const selectedPresetEnvironment = React.useMemo(() =>
        params.selectedProfile ? getProfileEnvironmentVariables(params.selectedProfile) : undefined, [params.selectedProfile]);
    const isAgentSelectable = React.useCallback((agentId: AgentId): boolean => {
        return isAgentSelectableForNewSession({
            agentId,
            machineAgentsById,
            machineAgentsStatus: machineAgents.status,
            machineStartsOnSend: selectedMachineStartsOnSend,
            usesPresetProgram: usesPresetProgram(selectedPresetEnvironment, agentId),
        });
    }, [machineAgentsById, machineAgents.status, selectedMachineStartsOnSend, selectedPresetEnvironment]);

    const hasPluginAgents = params.resolvedBackendEntries.some(entry => entry.agentCatalogEntry?.identity);
    const accountAvailability = usePluginAccountAvailabilityReader(scope, undefined, { enabled: scope !== null && hasPluginAgents });
    const hasProjectLimitedAgent = scope !== null && params.resolvedBackendEntries.some(entry => {
        const pluginId = entry.agentCatalogEntry?.identity?.pluginId;
        return pluginId && accountAvailability?.readCurrentAccountIntent(pluginId)?.projectScope;
    });
    const acceptedProjectKey = useProjectAccountRows(rows => {
        if (!params.projectDirectory || !params.selectedMachineId || rows?.coverage !== 'complete'
            || !areServerAccountScopesEqual(rows.scope, scope)) return null;
        const metadata = { machineId: params.selectedMachineId, path: params.projectDirectory };
        const project = rows.sessionProjectKeyResolver?.(metadata, rows.scope.serverId)
            ?? resolveSessionProjectKeyV1(metadata, rows.scope.serverId, rows.workspaceRefs, workspaceRefResolutionContextV1());
        return project?.kind === 'resolved' ? project.projectKey.projectKey : null;
    }, hasProjectLimitedAgent && !!params.projectDirectory);
    const getBackendEntryPlacementAvailability = React.useCallback((entry: ResolvedBackendCatalogEntry) => {
        const pluginId = entry.agentCatalogEntry?.identity?.pluginId;
        const projectScope = pluginId ? accountAvailability?.readCurrentAccountIntent(pluginId)?.projectScope : undefined;
        // Model preflight reports its scoped outcome in the detail. It can fail for reasons other
        // than the executable, so the daemon's launch refusal still owns validation of this choice.
        const hasPresetProgram = usesPresetProgram(selectedPresetEnvironment, entry.agentId);
        const programSelection = hasPresetProgram ? { hasPresetProgram: true as const } : {};
        const machineRefusal = resolvePluginProjectScopeRefusalV1(projectScope, acceptedProjectKey)
            ?? resolveBackendEntryUnavailabilityReasonForNewSession({ entry, machineAgentsById, machineAgentsStatus: machineAgents.status,
                machineStartsOnSend: selectedMachineStartsOnSend, usesPresetProgram: hasPresetProgram });
        const machineAgent = getBackendEntryMachineAgent(entry);
        // Cloud stands in for a missing Agent only when it could start with what the person already connected.
        // Otherwise picking the Agent offers its setup here; Cloud stays a choice under Where.
        const knownMissing = machineAgent && !machineAgent.installed && (!machineAgent.stale || selectedMachineStartsOnSend) && !machineAgent.unavailableReason;
        // A Cloud that runs through the Agent on a Machine starts nothing without that Agent.
        const needsLocalAgent = resolveAgentUiBehavior(entry.agentId, params.selectedMachineId).cloud?.readiness.kind === 'native';
        const connectedForCloud = !needsLocalAgent && machineAgent?.signIn.connectedServices.some(service => service.connected) === true;
        const startsInCloud = !params.startsOnNewComputer
            && (needsLocalAgent ? machineAgent?.installed === true : !knownMissing || connectedForCloud);
        const cloudPlacementAllowed = startsInCloud && params.offersCloudPlacement?.(entry)
            && resolvePluginProjectScopeRefusalV1(projectScope, null) === null;
        if (cloudPlacementAllowed) {
            // An unanswered native probe should not send a Cloud-capable Agent into local setup.
            // An Agent last seen installed stays here when one later answer is missed.
            const knownLocal = hasPresetProgram || entry.kind === 'configuredBackend' || machineAgent?.installed;
            // Without a connected account, the Machine's answer can still turn this into setup here.
            if (machineRefusal !== null || !knownLocal) {
                return { preferred: 'cloud', reason: null, ...programSelection, ...(connectedForCloud ? {} : { provisional: true as const }) } as const;
            }
        }
        if (machineRefusal === null) return { preferred: 'machine', reason: null, ...programSelection } as const;
        return { preferred: null, reason: machineRefusal, ...programSelection } as const;
    }, [selectedMachineStartsOnSend, selectedPresetEnvironment, acceptedProjectKey, accountAvailability, getBackendEntryMachineAgent, machineAgentsById, machineAgents.status, params.offersCloudPlacement, params.startsOnNewComputer, params.selectedMachineId]);
    const getBackendEntryUnavailabilityReason = React.useCallback((entry: ResolvedBackendCatalogEntry) =>
        getBackendEntryPlacementAvailability(entry).reason, [getBackendEntryPlacementAvailability]);
    const isBackendEntrySelectable = React.useCallback((entry: ResolvedBackendCatalogEntry) =>
        getBackendEntryUnavailabilityReason(entry) === null, [getBackendEntryUnavailabilityReason]);

    return {
        selectedMachineStartsOnSend, machineAgentsById, getBackendEntryMachineAgent, isAgentSelectable,
        getBackendEntryPlacementAvailability, getBackendEntryUnavailabilityReason, isBackendEntrySelectable,
    };
}
