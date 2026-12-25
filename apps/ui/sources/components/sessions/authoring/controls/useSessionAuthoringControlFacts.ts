import * as React from 'react';
import { useAcpCatalogForServer } from '@/sync/store/useAcpCatalog';

import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { supportsAgentWorkspaceWriteDenial } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';

import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { stripBackendTargetSourceKind } from '@/agents/backendCatalog/backendTargetRouteParams';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { resolveAgentExecutionTargetForBackendTarget } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { resolvePreferredBackendTarget } from '@/agents/backendCatalog/resolvePreferredBackendTarget';
import { useDaemonMergedProjectionInputs, type DaemonMergedProjectionInputsState } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { resolveAgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { resolveAgentScopedPluginSettingPresentation } from '@/agents/registry/agentScopedPluginSettingsDeclarations';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { supportsDirectTranscriptStorageForNewSession } from '@/components/sessions/new/modules/newSessionTranscriptStorage';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useDaemonScopedMachineCapabilitiesCache } from '@/hooks/server/useDaemonScopedMachineCapabilitiesCache';
import { CAPABILITIES_REQUEST_NEW_SESSION } from '@/capabilities/requests';
import { useAiLaunchProfilesWithReadState } from '@/sync/store/useAiLaunchProfiles';
import { useAgentUiSettings } from '@/agents/catalog/useAgentUiSettings';
import { useSetting, useServerScopedMachine } from '@/sync/domains/state/storage';
import { useLastUsedBackendSelection } from '@/hooks/session/useLastUsedBackendSelection';
import { useObservedMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { findMachineAgentInventoryItemForTargetV1, resolveMachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { getPreferredLanguage, t } from '@/text';
import { resolveWindowsTerminalAvailable } from '@/capabilities/windowsTerminalAvailability';

import type {
    SessionAuthoringAgentTargetOption,
    SessionAuthoringConnectedServicesContext,
    SessionAuthoringControlFacts,
    SessionAuthoringMcpContext,
} from './sessionAuthoringFieldControls';

type SessionAuthoringCatalogFacts = SessionAuthoringControlFacts & Readonly<{
    connectedServices: SessionAuthoringConnectedServicesContext;
    agentCatalog: Readonly<{
        phase: DaemonMergedProjectionInputsState['phase'];
        failureReason?: DaemonMergedProjectionInputsState['failureReason'] | 'unreachable' | 'failed';
    }>;
}>;

/**
 * The host-owned facts the controlled Session-authoring controls consume, for a
 * surface that authors a selection against one exact Machine.
 *
 * `SessionAuthoringControls` is deliberately a pure projection: a field whose
 * option source was never contributed renders as explicitly unavailable. New
 * Session contributes these facts from its own screen model, so every other
 * authoring host — the Workflow editor and the Automation wrappers that compose
 * it — needs the same facts from the same catalogs, or its Agent picker offers
 * nothing while the strict Workflow schema still requires an effective Agent.
 *
 * This adapter is that one owner. It resolves nothing new: the selectable Agent
 * targets come from the incumbent backend catalog for the exact Machine's daemon
 * projection, the profiles come from the Account settings collection, and the
 * Windows launch controls come from that Machine's reported platform. It is a
 * read-only projection — it never persists, remembers or applies a selection.
 */
export function useSessionAuthoringControlFacts(params: Readonly<{
    /** The exact Machine this selection will run on; `null` while unresolved. */
    machineId: string | null;
    serverId?: string | null;
    /** Set for a saved cloud computer: the one whose Agent readiness and models are offered; `null` while none is awake. */
    modelMachineId?: string | null;
    /** The project folder on that Machine; with the Machine it scopes the MCP preview. */
    directory?: string | null;
    requireWorkspaceWriteDenial?: boolean;
    /** The saved Agent, which stays listed by name, not selectable, when `requireWorkspaceWriteDenial` leaves it out. */
    savedAgentTargetKey?: string;
    catalogDemanded?: boolean;
    profilesDemanded?: boolean;
    forWorkflowStep?: boolean;
}>): SessionAuthoringCatalogFacts {
    const { machineId, requireWorkspaceWriteDenial, savedAgentTargetKey, catalogDemanded = true, profilesDemanded = true, forWorkflowStep } = params;
    const serverId = params.serverId ?? null;
    const modelMachineId = params.modelMachineId === undefined ? machineId : params.modelMachineId;
    const presetAsleep = params.modelMachineId === null;
    const directory = params.directory?.trim() ?? '';
    const selectedMachine = useServerScopedMachine(serverId, machineId);
    const preferredLanguage = getPreferredLanguage();
    const { snapshot: acpCatalog, catalog: acpCatalogStatus, refresh: refreshAcpCatalog } =
        useAcpCatalogForServer(params.serverId, undefined, { enabled: catalogDemanded });
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    const { lastUsedAgent, lastUsedBackendTarget } = useLastUsedBackendSelection();
    // The same scoped feature decisions New Session consults for this spawn target.
    const spawnFeatureScope = React.useMemo(
        () => (serverId === null ? undefined : { scopeKind: 'spawn' as const, serverId }),
        [serverId],
    );
    const directTranscriptsEnabled = useFeatureEnabled('sessions.direct', spawnFeatureScope);

    const [projectionRefreshKey, setProjectionRefreshKey] = React.useState(0);
    const daemonProjection = useDaemonMergedProjectionInputs({
        sections: ['agentsById', 'settingsById', 'familiesById.pluginUi', 'resourcesById'],
        machineId,
        serverId,
        enabled: catalogDemanded && machineId !== null,
        refreshKey: projectionRefreshKey,
    });
    const projectionInputs = daemonProjection.phase === 'ready' ? daemonProjection.inputs : null;
    const projectionFailed = daemonProjection.phase === 'error';
    const acpReadFailed = acpCatalogStatus.status === 'unavailable'
        && (acpCatalogStatus.reason === 'unreachable' || acpCatalogStatus.reason === 'failed');
    // Both reads contribute choices. A ready Machine projection cannot establish an empty catalog by itself.
    const catalogPhase = daemonProjection.phase === 'ready' && catalogDemanded
        ? acpReadFailed ? 'error' : acpCatalogStatus.status === 'loading' ? 'loading' : 'ready'
        : daemonProjection.phase;
    const catalogFailureReason = daemonProjection.phase === 'ready' && acpReadFailed
        ? acpCatalogStatus.reason
        : daemonProjection.failureReason;
    const retryAgentCatalog = React.useCallback(() => {
        if (acpReadFailed) void refreshAcpCatalog();
        if (projectionFailed) setProjectionRefreshKey(key => key + 1);
    }, [acpReadFailed, projectionFailed, refreshAcpCatalog]);
    // Retained declarations name stale picker rows. Capability and launch facts still come from the fresh projection.
    const catalogInputs = projectionInputs ?? (
        daemonProjection.phase === 'loading' || (projectionFailed && (
            daemonProjection.failureReason === 'transport-unavailable'
            || daemonProjection.failureReason === 'transport-error'
            || daemonProjection.failureReason === 'timeout'
        )) ? daemonProjection.inputs : null
    );
    const pluginUiProjection = projectionInputs?.pluginUiProjection ?? null;
    const localizePluginText = usePluginLocalizedTextResolver({ projection: pluginUiProjection, locale: preferredLanguage });

    const backendEntries = React.useMemo(() => {
        const catalogOptions = {
            enabledAgentIds: getEnabledAgentIds({ backendEnabledByTargetKey }),
            acpCatalogSnapshot: acpCatalog?.catalog,
            backendEnabledByTargetKey,
            collapseConfiguredBackendProviderSentinels: true,
        };
        const readEntries = (inputs: typeof projectionInputs, retained: boolean) => getResolvedBackendCatalogEntries({
            ...catalogOptions,
            ...(retained ? { retainedAcpCatalogRecord: acpCatalog?.data } : {}),
            mergedProviderProjectionById: inputs?.mergedProviderProjectionById ?? null,
            mergedBackendProjectionById: inputs?.mergedBackendProjectionById ?? null,
            ...(inputs?.discoveredBackendIds === undefined ? {} : { discoveredBackendIds: inputs.discoveredBackendIds }),
        });
        const current = readEntries(projectionInputs, false);
        const acpRetained = acpCatalog?.data && acpCatalog.catalog.status !== 'ready' && acpCatalog.catalog.status !== 'partial';
        if (catalogInputs === projectionInputs && !acpRetained) return { current, retained: [] };
        const currentKeys = new Set(current.map(entry => entry.backendTargetKey));
        const retained = readEntries(catalogInputs, true).filter(entry => !currentKeys.has(entry.backendTargetKey));
        return { current, retained };
    }, [acpCatalog, backendEnabledByTargetKey, catalogInputs, projectionInputs]);
    const settings = useAgentUiSettings({ agentIds: backendEntries.current.map(entry => entry.agentId), machineId, domain: 'transcriptStorage' });
    // Readiness already produced for this Machine (installed, signed in or a
    // connected default): observed only, so an unopened control never probes.
    const machineAgents = useObservedMachineAgents({ serverId, machineId: modelMachineId }).agents;
    const { agentTargets, retainedAgentTargets } = React.useMemo(() => {
        const agentTargets: SessionAuthoringAgentTargetOption[] = [];
        const retainedEntries = [...backendEntries.retained];
        const writeDenialMissing = new Set<string>();
        for (const entry of backendEntries.current) {
            const capabilities = projectionInputs?.pluginProjectionV2?.agentsById[entry.agentId]?.capabilities;
            // Without a Machine the Agent's own declaration answers.
            if (requireWorkspaceWriteDenial && !supportsAgentWorkspaceWriteDenial((capabilities ?? entry.agentCatalogEntry.capabilities)?.sessions)) {
                // Shown with its reason, never offered.
                retainedEntries.push(entry);
                writeDenialMissing.add(entry.backendTargetKey);
                continue;
            }
            // A configured backend with no machine projection has no resolvable
            // Agent contribution. Offering it would author a target the ingress
            // normalizer rejects, so it is left out rather than guessed.
            const target = resolveAgentExecutionTargetForBackendTarget({
                // The retained `sourceKind` carrier is not part of the strict
                // target vocabulary; the canonical stripper owns removing it.
                backendTarget: stripBackendTargetSourceKind(entry.backendTarget),
                daemonMergedProjectionInputs: projectionInputs,
            });
            if (target === null) continue;
            const runtimeBackendModeDescriptor = resolveAgentUiBehavior(entry.agentId, machineId)
                .newSession?.runtimeDescriptorV1?.backendMode;
            const runtimeBackendModePresentation = runtimeBackendModeDescriptor
                ? resolveAgentScopedPluginSettingPresentation({
                    agentId: entry.agentId,
                    setting: runtimeBackendModeDescriptor.settingKey,
                    projectionInputs,
                    localize: localizePluginText,
                })
                : null;
            const allowedRuntimeBackendModes = runtimeBackendModeDescriptor
                ? new Set(runtimeBackendModeDescriptor.values)
                : null;
            const runtimeBackendModeOptions = runtimeBackendModePresentation?.options.flatMap((option) => {
                const value = typeof option.value === 'string' ? option.value : null;
                if (!value || !allowedRuntimeBackendModes?.has(value)) return [];
                return [{
                    id: value,
                    label: option.title,
                    ...(option.description === undefined ? {} : { subtitle: option.description }),
                }];
            }) ?? [];
            const machineAgent = findMachineAgentInventoryItemForTargetV1(machineAgents, target);
            // Retained facts of a Machine not answering now decide nothing.
            const readiness = machineAgent && !machineAgent.stale
                ? resolveMachineAgentExecutionStateV1({ inventoryState: machineAgent.state }) : undefined;
            const noTools = capabilities?.tools?.noTools;
            agentTargets.push({
                pickerEntry: entry,
                ...(noTools === undefined ? {} : { noTools }),
                ...(capabilities?.connectedToNativeSwitchUnsupported
                    ? { connectedToNativeSwitchUnsupported: true } : {}),
                ...(readiness === undefined ? {} : { readiness }),
                ...(machineAgent ? { machineAgent } : {}),
                id: entry.backendTargetKey,
                label: entry.title,
                ...(entry.subtitle === null ? {} : { subtitle: entry.subtitle }),
                target,
                backendTarget: entry.backendTarget,
                // The catalog already resolved the operational Agent for this
                // target. Carrying only the strict target would force every
                // consumer to re-derive it, and the one that did could not name
                // a plugin Agent at all.
                agentId: entry.agentId,
                // The same Agent-behavior owner New Session asks, for the same
                // Machine, under the same scoped feature decision.
                supportsDirectTranscriptStorage: directTranscriptsEnabled
                    && supportsDirectTranscriptStorageForNewSession({
                        agentId: entry.agentId,
                        machineId,
                        settings,
                    }),
                // The Agent's own Connected Account declarations, exactly as the
                // authoritative machine catalog projection resolved them. The
                // binding keys are the canonical qualified keys of these
                // declarations, never a bundled scalar enum.
                connectedAccounts: entry.agentCatalogEntry.connectedAccounts,
                ...(runtimeBackendModePresentation === null
                    ? {}
                    : {
                        runtimeBackendMode: {
                            title: runtimeBackendModePresentation.title,
                            options: runtimeBackendModeOptions,
                        },
                    }),
            });
        }
        const retainedAgentTargets: SessionAuthoringAgentTargetOption[] = [];
        for (const entry of retainedEntries) {
            const capabilities = catalogInputs?.pluginProjectionV2?.agentsById[entry.agentId]?.capabilities;
            if (requireWorkspaceWriteDenial && entry.backendTargetKey !== savedAgentTargetKey && !writeDenialMissing.has(entry.backendTargetKey)
                && !supportsAgentWorkspaceWriteDenial(capabilities?.sessions)) continue;
            const target = resolveAgentExecutionTargetForBackendTarget({
                backendTarget: stripBackendTargetSourceKind(entry.backendTarget),
                daemonMergedProjectionInputs: catalogInputs,
            });
            if (!target) continue;
            retainedAgentTargets.push({
                id: entry.backendTargetKey, label: entry.title, target, agentId: entry.agentId,
                pickerEntry: entry,
                ...(writeDenialMissing.has(entry.backendTargetKey) ? { unavailableReason: t('errors.rolePolicyUnenforceable') } : {}),
            });
        }
        return { agentTargets, retainedAgentTargets };
    }, [backendEntries, catalogInputs, directTranscriptsEnabled, localizePluginText, machineAgents, machineId, projectionInputs, requireWorkspaceWriteDenial, savedAgentTargetKey, settings]);

    /**
     * Which Agent New Session would preselect here, resolved by that same owner
     * and then required to be one of the options above.
     *
     * It is offered only once this Machine's projection has resolved: before
     * then the catalog cannot name a plugin Agent, so a "default" computed from
     * it would be the bundled fallback wearing the contextual answer's name.
     */
    const contextualDefaultAgentTarget = React.useMemo<AgentExecutionTargetV1 | null>(() => {
        if (projectionInputs === null || agentTargets.length === 0 || !acpCatalog || acpCatalog.stale || acpCatalog.catalog.status !== 'ready') return null;
        const preferred = resolvePreferredBackendTarget({
            lastUsedAgent,
            lastUsedBackendTarget,
            machineAgents,
            acpCatalogSnapshot: acpCatalog.catalog,
            backendEnabledByTargetKey,
            daemonMergedProjectionInputs: projectionInputs,
        });
        if (!preferred) return null;
        const preferredKey = resolveBackendTargetKeyV2(preferred);
        return agentTargets.find((option) => option.id === preferredKey)?.target ?? null;
    }, [
        acpCatalog,
        agentTargets,
        backendEnabledByTargetKey,
        lastUsedAgent,
        lastUsedBackendTarget,
        machineAgents,
        projectionInputs,
    ]);

    const { profiles: launchProfiles, loading: profilesLoading, unavailableReason: profilesUnavailableReason } = useAiLaunchProfilesWithReadState(profilesDemanded);
    const profiles = React.useMemo(() => {
        if (!profilesDemanded) return [];
        return launchProfiles.map((profile) => ({
            id: profile.id,
            label: getProfileDisplayName(profile),
            ...(profile.description === undefined ? {} : { subtitle: profile.description }),
        }));
    }, [launchProfiles, profilesDemanded]);

    const targetIsWindows = selectedMachine?.metadata?.platform === 'win32';
    const machinePolicy = selectedMachine?.metadata?.organizationPolicySummaryV1;
    const permissionLimit = React.useMemo(() => machinePolicy?.status === 'managed' && machinePolicy.limits?.permissionCeiling
        ? { organization: machinePolicy.organization, ceiling: machinePolicy.limits.permissionCeiling } : undefined, [machinePolicy]);
    const machineName = selectedMachine === null ? null : getMachineDisplayName(selectedMachine);
    const { state: machineCapabilities } = useDaemonScopedMachineCapabilitiesCache({
        machineId: targetIsWindows ? machineId : null,
        serverId,
        enabled: targetIsWindows && machineId !== null,
        request: CAPABILITIES_REQUEST_NEW_SESSION,
    });
    const machineCapabilitiesSnapshot = machineCapabilities.status === 'loaded'
        || machineCapabilities.status === 'loading'
        || machineCapabilities.status === 'error'
        ? machineCapabilities.snapshot
        : undefined;
    const windowsTerminalAvailable = resolveWindowsTerminalAvailable({
        targetIsWindows,
        response: machineCapabilitiesSnapshot?.response,
    });

    // An MCP selection is previewed for an Agent against one exact Machine and
    // folder; without both there is no truthful preview, so the field stays
    // explicitly unavailable rather than showing an unscoped list.
    const mcp = React.useMemo<SessionAuthoringMcpContext | undefined>(() => (
        machineId === null || directory.length === 0
            ? undefined
            : { machineId, machineName, directory, serverId }
    ), [directory, machineId, machineName, serverId]);

    /**
     * The Home and execution Machine a Connected Service binding is authored against.
     * The Team credential resources it offers are
     * observed by the control that actually mounts, so a host that never shows
     * the field opens no Team subscriptions.
     */
    const connectedServices = React.useMemo<SessionAuthoringConnectedServicesContext>(
        () => ({ serverId, machineId }),
        [serverId, machineId],
    );

    return React.useMemo<SessionAuthoringCatalogFacts>(() => ({
        agentTargets,
        agentCatalog: { phase: catalogPhase, failureReason: catalogFailureReason },
        ...(retainedAgentTargets.length > 0 ? { retainedAgentTargets } : {}),
        ...(projectionFailed || acpReadFailed ? { retryAgentCatalog } : {}),
        agentPickerContext: { machineId: modelMachineId, serverId, directory, ...(presetAsleep ? { presetAsleep } : {}) },
        contextualDefaultAgentTarget,
        profiles,
        profilesLoading,
        profilesUnavailableReason,
        machineName,
        targetIsWindows,
        windowsTerminalAvailable,
        connectedServices,
        ...(permissionLimit === undefined ? {} : { permissionLimit }),
        ...(mcp === undefined ? {} : { mcp }),
        ...(forWorkflowStep ? { forWorkflowStep } : {}),
    }), [acpReadFailed, agentTargets, catalogFailureReason, catalogPhase, connectedServices, contextualDefaultAgentTarget, directory, forWorkflowStep, machineName, mcp, modelMachineId, permissionLimit, presetAsleep, profiles, profilesLoading, profilesUnavailableReason, projectionFailed, retainedAgentTargets, retryAgentCatalog, serverId, targetIsWindows, windowsTerminalAvailable]);
}
