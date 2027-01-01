import * as React from 'react';
import { buildBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';
import { isMachineAgentExecutionStateBlockingV1, resolveMachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { projectMachineAgentForAuthoredSelection } from '@/agents/machineAgents/machineAgentModel';
import type { SessionAgentPickerSelection } from '@/components/sessions/agentPicker/buildSessionAgentPickerDetailContent';
import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import { useAgentUiSettings } from '@/agents/catalog/useAgentUiSettings';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { t } from '@/text';
import { formatMachineAgentExecutionState } from '@/components/machines/agents/machineAgentCopy';
import { resolveSessionAgentPickerSelectionFields } from '@/components/sessions/agentPicker/sessionAgentPickerSelectionFields';
import type { SessionAuthoringControlFacts, SessionAuthoringFieldOption } from './sessionAuthoringFieldControls';
import { buildRolesRailPickerOption, type RolesRailPickerOptionParams } from '@/components/roles/rail/buildRolesRailPickerOption';
import { buildSessionAgentPickerOptions } from '@/components/sessions/agentPicker/buildSessionAgentPickerOptions';
import { presentMachineAgentSetupRow, resolveMachineAgentSetupRow } from '@/components/sessions/agentPicker/machineAgentSetupRow';
import { MachineAgentSetupPane } from '@/components/machines/agents/MachineAgentSetupPane';
import { MachineAgentInventoryDemand } from '@/components/sessions/agentPicker/MachineAgentInventoryDemand';
import { SessionAuthoringEngineDetail } from './SessionAuthoringEngineDetail';
import { isAgentExecutableSelectable } from '@/components/sessions/new/modules/newSessionAgentSelection';
import { readTeamCredentialProviderModelSelection, replaceProviderModelCredentialBinding } from '@/sync/domains/teams/teamCredentialProviderModelSelection';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

const EMPTY_TARGETS: NonNullable<SessionAuthoringControlFacts['agentTargets']> = [];
export const SESSION_AUTHORING_INHERIT_OPTION_ID = 'inherit';
const ENGINE_CATALOG_UNAVAILABLE = 'session-authoring-engine-catalog-unavailable';

/** The Session engine picker, adapted only at its controlled authoring writer. */
export function useSessionAuthoringEnginePicker(params: Readonly<{
    values: WorkflowStepExecutionSelection;
    facts?: SessionAuthoringControlFacts;
    /** The allowed engines for staging changes to existing Sessions. */
    engineOptions?: readonly SessionAuthoringFieldOption[];
    /** Failed reads of the contributing Machines, when the host intersects several catalogs. */
    catalogRetries?: readonly (() => void)[];
    disabled?: boolean;
    canonicalReasoningEffort?: boolean;
    /** A running Run takes only the Agent, its model and a Role: no effort, mode, Team model or setting that would be dropped. */
    agentAndModelOnly?: boolean;
    onChangeFields?: (fields: Partial<WorkflowStepExecutionSelection>) => void;
    roleSelection?: RolesRailPickerOptionParams;
    /** A host-owned choice ahead of the Agents (a background task's Auto). */
    leadingOptions?: readonly AgentInputChipPickerOption[];
    /**
     * Declares "Same as session" / "Same as parent": no Agent of its own, so the
     * work follows the Session (or parent) it runs in. Selected while no Agent
     * is authored; choosing it clears the Agent, model, mode and effort.
     */
    inherit?: Readonly<{ kind: 'session' | 'parent'; subtitle?: string }>;
    /**
     * The host writes to several Sessions that run different models (bulk Compose): until an Agent is staged, no
     * model reads as chosen and the running line names the mix. A staged Agent shows its own choice as usual.
     */
    mixedSelection?: Readonly<{ label: string; applyTiming?: string }>;
}>) {
    const latest = React.useRef(params);
    latest.current = params;
    const selectedKey = params.values.agentTarget ? buildBackendTargetKeyV2(params.values.agentTarget) : null;
    const catalogTargets = params.facts?.agentTargets ?? EMPTY_TARGETS;
    const retainedTargets = params.facts?.retainedAgentTargets ?? EMPTY_TARGETS;
    const engineOptions = React.useMemo(() => params.engineOptions
        && new Map(params.engineOptions.map(option => [option.id, option])), [params.engineOptions]);
    const targets = React.useMemo(() => {
        const allTargets = retainedTargets.length > 0 ? [...catalogTargets, ...retainedTargets] : catalogTargets;
        return engineOptions ? allTargets.filter(option => engineOptions.has(option.id)) : allTargets;
    }, [catalogTargets, engineOptions, retainedTargets]);
    const settings = useAgentUiSettings({ agentIds: targets.map(target => target.agentId).filter((id): id is string => Boolean(id)),
        machineId: params.facts?.agentPickerContext?.machineId, domain: 'runtime' });
    const selected = targets.find(option => buildBackendTargetKeyV2(option.target) === selectedKey);
    const catalogRetries = params.catalogRetries;
    const retryAgentCatalog = params.facts?.retryAgentCatalog;
    const catalogFailure = React.useMemo<AgentInputChipPickerOption | null>(() => {
        const retries = catalogRetries ?? (retryAgentCatalog ? [retryAgentCatalog] : []);
        if (retries.length === 0) return null;
        const title = `${t('workflows.page.sections.agentTitle')} · ${t('common.unavailable')}`;
        return {
            id: ENGINE_CATALOG_UNAVAILABLE,
            label: title,
            view: true,
            closeOnSelectImmediate: false,
            renderDetailContent: () => <SurfaceStateCard testID={ENGINE_CATALOG_UNAVAILABLE} kind="error"
                size="line" layout="inline" title={title}
                action={{ testID: `${ENGINE_CATALOG_UNAVAILABLE}:action`, label: t('common.retry'),
                    onPress: () => { for (const retry of retries) retry(); } }} />,
        };
    }, [catalogRetries, retryAgentCatalog]);
    const context = params.facts?.agentPickerContext;
    const inheritKind = params.inherit?.kind;
    const inheritSubtitle = params.inherit?.subtitle;
    const inheritOption = React.useMemo<AgentInputChipPickerOption | null>(() => inheritKind ? {
        id: SESSION_AUTHORING_INHERIT_OPTION_ID,
        label: inheritKind === 'session' ? t('agentInput.agent.sameAsSession') : t('agentInput.agent.sameAsParent'),
        ...(inheritSubtitle ? { subtitle: inheritSubtitle } : {}),
        closeOnSelectImmediate: true,
        onSelectImmediate: () => {
            if (latest.current.disabled || !latest.current.onChangeFields) return;
            latest.current.onChangeFields({ agentTarget: undefined, modelSelection: null, acpSessionModeId: null,
                sessionConfigOptionOverrides: null,
                ...(latest.current.values.teamCredentialBindings?.some(binding => binding.slot.kind === 'provider_model')
                    ? { teamCredentialBindings: replaceProviderModelCredentialBinding(latest.current.values.teamCredentialBindings,
                        { v: 1, slot: { kind: 'provider_model' }, resourceId: null }) } : {}),
            });
        },
    } : null, [inheritKind, inheritSubtitle]);
    const options = React.useMemo<readonly AgentInputChipPickerOption[]>(() => {
        // Setup needs the exact Machine the inventory row describes; the chosen Agent is never re-presented as setup.
        const machineId = context?.machineId;
        const serverId = context?.serverId;
        const readSetupRow = (backendTargetKey: string) => {
            if (backendTargetKey === selectedKey || !machineId || !serverId) return null;
            const agent = targets.find(target => target.id === backendTargetKey)?.machineAgent;
            if (isAgentExecutableSelectable(agent)) return null;
            const setup = resolveMachineAgentSetupRow(agent);
            return setup ? { ...setup, machineId, serverId } : null;
        };
        return buildSessionAgentPickerOptions({
            entries: targets.flatMap(option => option.pickerEntry ? [option.pickerEntry] : []),
            leadingOptions: [...(params.roleSelection ? [buildRolesRailPickerOption(params.roleSelection)] : []),
                ...(inheritOption ? [inheritOption] : []), ...(params.leadingOptions ?? []), ...(catalogFailure ? [catalogFailure] : [])],
            identityScope: { machineId: context?.machineId ?? null, serverId: context?.serverId ?? null, current: true },
            resolvePresentation: entry => {
                const option = engineOptions?.get(entry.backendTargetKey);
                if (option?.disabled) return { subtitle: option.subtitle, disabled: true, muted: false };
                const retained = retainedTargets.find(target => target.id === entry.backendTargetKey);
                if (retained) {
                    return { subtitle: retained.unavailableReason ?? t('common.unavailable'), disabled: true, muted: false };
                }
                // New Session's executable selection rule precedes the selected credentials' admission.
                const setup = readSetupRow(entry.backendTargetKey);
                if (setup) {
                    const presentation = presentMachineAgentSetupRow(setup, { backendTargetKey: entry.backendTargetKey });
                    return params.disabled === true ? { ...presentation, disabled: true } : presentation;
                }
                return { subtitle: entry.subtitle ?? undefined, disabled: params.disabled === true, muted: false };
            },
            resolveBehavior: ({ entry }) => {
                const fieldOption = engineOptions?.get(entry.backendTargetKey);
                if (fieldOption?.disabled) return {};
                const option = targets.find(target => target.id === entry.backendTargetKey)!;
                if (retainedTargets.some(target => target.id === entry.backendTargetKey)) return {};
                const setup = readSetupRow(entry.backendTargetKey);
                if (setup) {
                    const { machineId, serverId } = setup;
                    return {
                        closeOnSelectImmediate: false,
                        renderDetailContent: () => <MachineAgentSetupPane agent={setup.agent} serverId={serverId}
                            machineId={machineId} machineName={latest.current.facts?.machineName ?? ''} />,
                    };
                }
                const readSelection = (): SessionAgentPickerSelection => {
                    const values = latest.current.values;
                    const matches = values.agentTarget !== undefined && values.agentTarget !== null
                        && buildBackendTargetKeyV2(values.agentTarget) === buildBackendTargetKeyV2(option.target);
                    const teamModel = matches ? readTeamCredentialProviderModelSelection(values) : null;
                    return {
                        modelId: matches ? teamModel?.modelId ?? values.modelSelection?.ref.modelId ?? 'default' : 'default',
                        modelSelection: matches ? values.modelSelection : null,
                        sessionModeId: matches ? values.acpSessionModeId ?? null : null,
                        configOverrides: matches ? Object.fromEntries(Object.entries(values.sessionConfigOptionOverrides?.overrides ?? {})
                            .flatMap(([id, override]) => typeof override.value === 'string' ? [[id, override.value] as const] : [])) : {},
                    };
                };
                const apply = (selection: SessionAgentPickerSelection | undefined, sourceFields?: Partial<WorkflowStepExecutionSelection>) => {
                    if (latest.current.disabled || !latest.current.onChangeFields) return;
                    const values = latest.current.values;
                    const matches = values.agentTarget !== undefined && values.agentTarget !== null
                        && buildBackendTargetKeyV2(values.agentTarget) === buildBackendTargetKeyV2(option.target);
                    // Typed overrides of the same Agent stay authored; changing Agent clears them.
                    const fields = selection && resolveSessionAgentPickerSelectionFields({
                        agentTarget: option.target, selection, updatedAt: Date.now(),
                        retainedOverrides: matches ? values.sessionConfigOptionOverrides : null,
                    });
                    if (latest.current.agentAndModelOnly) {
                        latest.current.onChangeFields({ agentTarget: option.target, modelSelection: fields?.modelSelection });
                        return;
                    }
                    // An empty detail snapshot represents absent settings in an existing-Session change set.
                    const authoredFields = fieldOption ? {
                        modelSelection: fields?.modelSelection,
                        acpSessionModeId: fields?.acpSessionModeId ?? undefined,
                        sessionConfigOptionOverrides: fields?.sessionConfigOptionOverrides ?? undefined,
                    } : fields;
                    latest.current.onChangeFields({
                        agentTarget: option.target,
                        ...authoredFields,
                        ...(!matches && values.teamCredentialBindings?.some(binding => binding.slot.kind === 'provider_model')
                            ? { teamCredentialBindings: replaceProviderModelCredentialBinding(values.teamCredentialBindings,
                                { v: 1, slot: { kind: 'provider_model' }, resourceId: null }) } : {}),
                        ...sourceFields,
                    });
                };
                const backendTarget: PersistedBackendTargetRefV2 = option.backendTarget ?? option.target;
                return {
                    closeOnSelectImmediate: false,
                    onSelectImmediate: () => {
                        if (!fieldOption) {
                            const selection = readSelection();
                            const values = latest.current.values;
                            const teamModel = readTeamCredentialProviderModelSelection(values);
                            return apply(selection, teamModel?.agentTargetKey === option.id
                                ? { modelSelection: values.modelSelection ?? null } : undefined);
                        }
                        const target = latest.current.values.agentTarget;
                        if (target && buildBackendTargetKeyV2(target) === option.id) return;
                        apply(undefined);
                    },
                    renderDetailContent: () => <SessionAuthoringEngineDetail values={latest.current.values}
                        teamCredentialUsePrimaryTeamId={latest.current.facts?.teamCredentialUsePrimaryTeamId}
                        forWorkflowStep={latest.current.facts?.forWorkflowStep}
                        presetAsleep={context?.presetAsleep === true}
                        onSelectionChange={apply} detail={{
                        ...(latest.current.mixedSelection && !latest.current.values.agentTarget
                            ? { mixedSelection: latest.current.mixedSelection } : {}),
                        agentCatalogEntry: entry.agentCatalogEntry,
                        backendTarget, runtimeCarrierAgentId: option.agentId,
                        selectedMachineId: context?.machineId ?? null,
                        capabilityServerId: context?.serverId ?? '', cwd: context?.directory ?? null,
                        ...('connectedServices' in latest.current.values ? { connectedServices: latest.current.values.connectedServices } : {}),
                        selectedProfileId: latest.current.values.profileId,
                        runtimeDescriptorV1: latest.current.values.runtimeDescriptorV1,
                        canonicalReasoningEffort: latest.current.canonicalReasoningEffort,
                        // Opening the picker must not count as a change of a step that is going out.
                        ...(latest.current.agentAndModelOnly ? { agentAndModelOnly: true, reconcileSelection: false } : {}),
                        settings, selection: readSelection(),
                    }} />,
                };
            },
        });
    }, [targets, retainedTargets, engineOptions, context, params.disabled, params.roleSelection, params.leadingOptions, inheritOption, catalogFailure, selectedKey, settings,
        params.values.teamCredentialBindings, params.values.modelSelection, params.values.acpSessionModeId, params.values.sessionConfigOptionOverrides]);
    const onSelect = React.useCallback((id: string) => {
        options.find(option => option.id === id)?.onSelectImmediate?.();
    }, [options]);
    const selectedAgent = projectMachineAgentForAuthoredSelection(selected?.machineAgent, params.values);
    const selectedReadiness = selectedAgent
        ? resolveMachineAgentExecutionStateV1({ inventoryState: selectedAgent.state })
        : selected?.readiness;
    const selectedBlocked = selectedReadiness !== undefined && isMachineAgentExecutionStateBlockingV1(selectedReadiness);
    const inheritSelected = inheritOption !== null && !params.values.agentTarget;
    const demandMachineId = context?.machineId ?? null;
    const demandServerId = context?.serverId ?? null;
    const readinessDemand = React.useMemo(() => demandMachineId
        ? <MachineAgentInventoryDemand serverId={demandServerId} machineId={demandMachineId} /> : null, [demandMachineId, demandServerId]);
    return {
        /** Render while the picker is open: its Machine's readiness is read then, never while closed. */
        readinessDemand,
        options, selectedOptionId: inheritSelected ? SESSION_AUTHORING_INHERIT_OPTION_ID : selected?.id ?? null, onSelect,
        agentId: selected?.agentId,
        onAgentClick: React.useCallback(() => {}, []),
        /** The chosen Agent is known not to be ready here: shown as such, and its run fails with that reason. */
        selectedNotReadyReason: selectedBlocked ? formatMachineAgentExecutionState(selectedReadiness) : null,
        label: inheritSelected ? inheritOption.label
            : selected ? (selectedBlocked ? `${selected.label} · ${formatMachineAgentExecutionState(selectedReadiness)}` : selected.label)
                : (selectedKey !== null ? params.facts?.othersWork ? formatAgentLikeIdForDisplay(selectedKey) : t('workflows.input.unavailable') : t('common.default')),
    };
}
