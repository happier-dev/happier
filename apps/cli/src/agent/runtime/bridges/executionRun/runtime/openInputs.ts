import { resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { PermissionMode } from '@/api/permissionModes';
import { isNativeAutomaticModelSelectionInputV1, readAgentDefaultModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import { isSessionModelRefSourceBound, PersonalSessionModelRefSchema, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { ConnectedServiceBindingsV2Schema, projectConnectedServiceBindingsForChild } from '@happier-dev/protocol/connect/connected-service-bindings';
import { qualifiedConnectedAccountPreferenceServiceKey } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { resolveAgentStartBaselineSelectionV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { TeamCredentialProviderModelSelectionV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { parseBackendTargetKeyV2, resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AcpConfigOptionOverridesV1, BackendTargetRefV2Input, ConnectedServiceBindingsV2, ProviderBoundModelRef, TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import { describeSessionSelectionUnavailableV1 } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import type {
    AgentSessionConfigurationSnapshot,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { executionRunPermissionIntentV1 as permissionMode } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import type { SessionReasoningEffortChoice } from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import { readDeclaredCatalogConnectedAccountServiceIds, resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { readProviderConnectedAccountSessionBindings } from '@/providers/modelManagement/connectedAccountCatalog';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import type { ConnectedServiceAppliedParentSelectionUnavailableReason } from '@/daemon/connectedServices/runs/materializeContract';
import { createExecutionRunCodedError } from '../errors';
import { projectExecutionRunChildChoiceV1 } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { areExecutionRunBackendTargetsEqual, resolveExecutionRunRuntimeBackendId } from '../backendTargets';

export type ExecutionRunAppliedParentSelection = Readonly<
    | {
        status: 'unavailable';
        /** A Session's known Agent even when it could not supply an applied model or credential route. */
        backendTarget?: BackendTargetRefV2Input;
        reason?: ConnectedServiceAppliedParentSelectionUnavailableReason;
        /** The parent's typed model refusal, carried unchanged to the start refusal. */
        failureCause?: ActionFailureCauseV1;
    }
    | {
        status: 'applied';
        backendTarget: BackendTargetRefV2Input;
        modelId: string | null;
        modelSelection?: PersonalSessionModelRef;
        teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
        connectedServices: ConnectedServiceBindingsV2 | null;
        permissionMode?: PermissionMode;
        /** The effort the Session was given, as its Agent names the option. */
        reasoningEffort?: SessionReasoningEffortChoice;
    }
>;

export type ExecutionRunAppliedParentSelectionReader = (
    options?: Readonly<{ waitForReady?: boolean; signal?: AbortSignal; accountOnly?: true;
        /** Only for a Run in this Session, which may use the directly shared model the Session runs on. Every other start is refused `direct_custody`. */
        includeDirectTeamModel?: true }>,
) => ExecutionRunAppliedParentSelection | Promise<ExecutionRunAppliedParentSelection>;

export type ResolvedExecutionRunChildSelection = Readonly<{
    modelId?: string;
    modelSelection?: PersonalSessionModelRef;
    teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
    connectedServices?: ConnectedServiceBindingsV2 | null;
    providerConnectedServices?: ConnectedServiceBindingsV2;
    /** Only with the Session's own model on its own Agent. */
    reasoningEffort?: SessionReasoningEffortChoice;
    selectionSource: 'explicit' | 'inherited' | 'independent' | 'retained';
    /** Transient model intent; lifecycle provenance remains independent. */
    modelSelectionSource?: 'explicit' | 'inherited';
    inheritedFromDifferentAgent: boolean;
}>;

/** The Account's exact per-Agent launch choice; null leaves the Agent's own default in charge. */
export function resolveExecutionRunAgentDefaultSelection(input: Readonly<{
    backendTarget: BackendTargetRefV2Input;
    runnerAgentTarget?: import('@happier-dev/protocol').AgentExecutionTargetV1;
    accountSettings?: Readonly<{ providerDefaultModelSelectionsByAgentTargetKeyV1?: unknown }> | null;
}>): ProviderBoundModelRef | null {
    return readAgentDefaultModelSelectionV1(input.accountSettings?.providerDefaultModelSelectionsByAgentTargetKeyV1,
        input.runnerAgentTarget ?? input.backendTarget)?.ref ?? null;
}

export function readExecutionRunAppliedParentModelId(parent: ExecutionRunAppliedParentSelection): string | null {
    return parent.status === 'applied'
        ? parent.teamCredentialModel?.modelId ?? parent.modelSelection?.modelId ?? parent.modelId
        : null;
}

/** The V1 child-choice prompt can show legacy Provider connections only. */
export function readExecutionRunParentChoiceModel(
    parent: ExecutionRunAppliedParentSelection | undefined,
): ProviderBoundModelRef | null {
    const model = parent?.status === 'applied' ? parent.modelSelection : undefined;
    return model && !('source' in model) ? model : null;
}

function childSelectionRefusal(code: 'execution_run_parent_selection_unavailable' | 'execution_run_child_choice_required', message: string,
    failureCause?: ActionFailureCauseV1) {
    return Object.assign(createExecutionRunCodedError(code, message), { code, ...(failureCause ? { failureCause } : {}) });
}

function projectInheritedConnectedServices(
    bindings: ConnectedServiceBindingsV2 | null,
    backendTarget: BackendTargetRefV2Input,
    sameAgent: boolean,
    agentCatalogEntry: Pick<AgentCatalogEntry, 'connectedAccountServiceIds'> | null | undefined,
    providerServiceIds?: ReadonlySet<string>,
    brokeredTeamModelResourceId?: string,
): ConnectedServiceBindingsV2 | null {
    if (bindings === null) return null;
    const parsed = providerServiceIds
        ? projectConnectedServiceBindingsForChild(bindings)
        : ConnectedServiceBindingsV2Schema.parse(bindings);
    const declaredServiceIds = sameAgent && !brokeredTeamModelResourceId ? null : agentCatalogEntry === undefined
        ? resolveCatalogAgentConnectedAccountServiceIds(resolveExecutionRunRuntimeBackendId(backendTarget))
        : readDeclaredCatalogConnectedAccountServiceIds(agentCatalogEntry);
    const bindingsByServiceId: ConnectedServiceBindingsV2['bindingsByServiceId'] = {};
    for (const [serviceId, binding] of Object.entries(parsed.bindingsByServiceId)) {
        const undeclaredService = declaredServiceIds && !declaredServiceIds.includes(serviceId);
        // A Provider-only source already carried by the applied Team model opens through the broker.
        if (undeclaredService && binding.source === 'team_resource' && binding.deliveryMode === 'brokered'
            && binding.resourceId === brokeredTeamModelResourceId) continue;
        if (!sameAgent && undeclaredService && !providerServiceIds?.has(serviceId)) {
            if (providerServiceIds || binding.source === 'native') continue;
            throw childSelectionRefusal('execution_run_child_choice_required',
                'Choose a connected account or pool supported by the child Agent.');
        }
        bindingsByServiceId[serviceId] = binding;
    }
    if (providerServiceIds) return { v: 2, bindingsByServiceId };
    const targetKey = resolveBackendTargetKeyV2(backendTarget);
    return resolveAgentStartBaselineSelectionV1({ targetKey,
        profileId: undefined, connectedServices: undefined,
    }, { agentTarget: parseBackendTargetKeyV2(targetKey), connectedServices: { v: 2, bindingsByServiceId } }).connectedServices ?? null;
}

/** For a person and for a caller that can name a model: the friendly Run start has no option for one. */
export const EXECUTION_RUN_PARENT_SELECTION_UNAVAILABLE_MESSAGE =
    'The Session can’t confirm which model it is running with, so the Run can’t use the same one. Send the Session a message, then start the Run again. A caller that can choose a model may name one instead.';

export const EXECUTION_RUN_INCOMPATIBLE_PARENT_CHOICE_MESSAGE =
    "Choose a model and an account for this Run. Its Agent can't use the ones of its starter.";

/** Resolves child omissions once, before credential or Provider materialization. */
export type ExecutionRunChildSelectionInput = Readonly<{
    backendTarget: BackendTargetRefV2Input;
    runnerAgentTarget?: import('@happier-dev/protocol').AgentExecutionTargetV1;
    agentCatalogEntry?: Pick<AgentCatalogEntry, 'connectedAccountServiceIds'> | null;
    providerRegistry?: ProviderContributionRegistryView;
    lifecycle: 'attached' | 'independent' | 'retained';
    modelId?: string;
    modelSelection?: PersonalSessionModelRef | null;
    teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
    connectedServices?: ConnectedServiceBindingsV2 | null;
    connectedServicesDefaultServiceIds?: readonly string[];
    parent?: ExecutionRunAppliedParentSelection;
    childSelection?: 'agentDefault';
    agentDefaultSelection?: ProviderBoundModelRef | null;
}>;

/** A Crew row that names a model or accounts keeps them; one that names none runs on its Session's, like any attached Run. */
export function crewRowNamesOwnSelection(input: Pick<ExecutionRunChildSelectionInput,
    'modelId' | 'modelSelection' | 'teamCredentialModel' | 'connectedServices' | 'connectedServicesDefaultServiceIds'>
    & Readonly<{ startedCrewRow?: unknown }>): boolean {
    return input.startedCrewRow !== undefined && (input.modelId !== undefined || input.modelSelection !== undefined
        || input.teamCredentialModel !== undefined || input.connectedServices !== undefined
        || input.connectedServicesDefaultServiceIds !== undefined);
}

type ExecutionRunParentReadInput = Pick<ExecutionRunChildSelectionInput,
    'lifecycle' | 'childSelection' | 'modelSelection' | 'modelId' | 'teamCredentialModel' | 'connectedServices'
    | 'connectedServicesDefaultServiceIds'>;

/** Only omissions that inherit parent custody need to join its startup. */
export function executionRunChildSelectionParentRead(input: ExecutionRunParentReadInput): 'required' | 'when_ready' | 'none' {
    if (input.lifecycle !== 'attached' || input.childSelection === 'agentDefault' || input.modelSelection === null
        || (input.modelSelection && isSessionModelRefSourceBound(input.modelSelection)) || input.teamCredentialModel !== undefined) {
        return 'none';
    }
    const namesPool = Object.values(input.connectedServices?.bindingsByServiceId ?? {}).some(binding =>
        binding.source === 'connected' && binding.selection === 'group');
    const namesModel = input.modelSelection !== undefined || input.modelId !== undefined;
    if (namesPool) return namesModel ? 'none' : 'when_ready';
    return namesModel && (input.connectedServices !== undefined || (input.connectedServicesDefaultServiceIds?.length ?? 0) > 0)
        ? 'none' : 'required';
}

export function executionRunChildSelectionNeedsAppliedParent(input: ExecutionRunParentReadInput): boolean {
    return executionRunChildSelectionParentRead(input) === 'required';
}

/** Validate the authored choice before managed defaults materialize explicit launch fields. */
export function assertExecutionRunAgentDefaultChoice(input: Pick<ExecutionRunChildSelectionInput,
    'childSelection' | 'modelId' | 'modelSelection' | 'teamCredentialModel' | 'connectedServices'
    | 'connectedServicesDefaultServiceIds'>): void {
    if (input.childSelection === 'agentDefault'
        && (input.modelId !== undefined || input.modelSelection !== undefined || input.teamCredentialModel !== undefined
            || input.connectedServices !== undefined || input.connectedServicesDefaultServiceIds !== undefined)) {
        throw new Error('Account default choice conflicts with an explicit child selection');
    }
}

/** An explicit native Automatic model can inherit the account on its own. */
export function isExecutionRunNativeAutomaticModelSelection(selection?: PersonalSessionModelRef | null): boolean {
    return !!selection && !isSessionModelRefSourceBound(selection) && isNativeAutomaticModelSelectionInputV1(selection);
}

export function resolveExecutionRunChildSelection(input: ExecutionRunChildSelectionInput): ResolvedExecutionRunChildSelection {
    if (input.runnerAgentTarget) input = { ...input, backendTarget: input.runnerAgentTarget };
    try {
        if (input.childSelection === 'agentDefault') {
            assertExecutionRunAgentDefaultChoice(input);
            return { ...resolveExecutionRunChildSelectionInput({ ...input, lifecycle: 'independent',
                modelSelection: input.agentDefaultSelection ?? null }), selectionSource: 'explicit', modelSelectionSource: 'explicit' };
        }
        return { ...resolveExecutionRunChildSelectionInput(input),
            modelSelectionSource: input.modelId?.trim() || input.modelSelection || input.teamCredentialModel ? 'explicit' : 'inherited' };
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'execution_run_child_choice_required') {
            Object.assign(error, { details: { childChoice: projectExecutionRunChildChoiceV1({
                agentTargetKey: resolveBackendTargetKeyV2(input.backendTarget),
                parentRouteCompatibility: 'incompatible',
                parentModelSelection: readExecutionRunParentChoiceModel(input.parent),
            }) } });
        }
        throw error;
    }
}

export function canInheritExecutionRunParentRouteAcrossAgents(parent: ExecutionRunAppliedParentSelection | undefined): parent is Extract<ExecutionRunAppliedParentSelection, { status: 'applied' }> {
    if (parent?.status !== 'applied') return false;
    return parent.teamCredentialModel
        ? parent.teamCredentialModel.deliveryMode !== 'direct'
        : !!parent.modelSelection && isSessionModelRefSourceBound(parent.modelSelection);
}

function resolveExecutionRunChildSelectionInput(input: ExecutionRunChildSelectionInput): ResolvedExecutionRunChildSelection {
    const { modelSelection: selection, modelId } = resolveExecutionRunModelInput(input);
    const teamCredentialModel = input.teamCredentialModel
        ? TeamCredentialProviderModelSelectionV1Schema.parse(input.teamCredentialModel)
        : undefined;
    if (teamCredentialModel) {
        if (input.modelSelection !== undefined) throw new Error('Execution-run has conflicting Provider and Team model selections');
        if (!areExecutionRunBackendTargetsEqual(teamCredentialModel.agentTargetKey, input.backendTarget)) {
            throw new Error('Execution-run model selection does not target its backend');
        }
        if (modelId !== undefined && modelId !== teamCredentialModel.modelId) {
            throw new Error('Execution-run model selection does not match modelId');
        }
    }
    const nativeAutomatic = isExecutionRunNativeAutomaticModelSelection(selection);
    const explicit: ResolvedExecutionRunChildSelection = {
        ...(teamCredentialModel || (modelId && !nativeAutomatic) ? { modelId: teamCredentialModel?.modelId ?? modelId } : {}),
        ...(selection && !nativeAutomatic ? { modelSelection: selection } : {}),
        ...(teamCredentialModel ? { teamCredentialModel } : {}),
        ...(input.connectedServices !== undefined ? {
            connectedServices: input.connectedServices === null ? null : ConnectedServiceBindingsV2Schema.parse(input.connectedServices),
        } : {}),
        selectionSource: input.lifecycle === 'attached' ? 'explicit' : input.lifecycle,
        inheritedFromDifferentAgent: false,
    };
    const parentRead = executionRunChildSelectionParentRead(input);
    const parent = input.parent;
    if (parentRead === 'when_ready' && parent?.status === 'applied' && parent.modelId
        && !parent.teamCredentialModel && !(parent.modelSelection && isSessionModelRefSourceBound(parent.modelSelection))
        && areExecutionRunBackendTargetsEqual(parent.backendTarget, input.backendTarget)) {
        return { ...explicit, modelId: parent.modelId,
            ...(parent.reasoningEffort ? { reasoningEffort: parent.reasoningEffort } : {}) };
    }
    if (parentRead !== 'required') return explicit;

    const hasExplicitCredentialRoute = input.connectedServices !== undefined
        || (input.connectedServicesDefaultServiceIds?.length ?? 0) > 0;
    if (!parent || parent.status !== 'applied') {
        if (parent?.reason === 'direct_custody') {
            resolveAgentStartBaselineSelectionV1({
                ...input, targetKey: resolveBackendTargetKeyV2(input.backendTarget),
                profileId: undefined, connectedServices: input.connectedServices,
            }, { directParentCustody: true });
        }
        if (parent?.backendTarget && !areExecutionRunBackendTargetsEqual(parent.backendTarget, input.backendTarget)) {
            throw childSelectionRefusal('execution_run_child_choice_required',
                EXECUTION_RUN_INCOMPATIBLE_PARENT_CHOICE_MESSAGE);
        }
        throw childSelectionRefusal('execution_run_parent_selection_unavailable',
            describeSessionSelectionUnavailableV1('the Run', parent?.failureCause),
            parent?.failureCause);
    }
    const sameAgent = areExecutionRunBackendTargetsEqual(parent.backendTarget, input.backendTarget);
    const inheritedEffort = sameAgent && !modelId && parent.reasoningEffort ? { reasoningEffort: parent.reasoningEffort } : {};
    // Explicit native/account choices replace the parent's credential route.
    if (hasExplicitCredentialRoute) {
        if (!sameAgent && !modelId) {
            throw childSelectionRefusal('execution_run_child_choice_required',
                'Choose a native model supported by the child Agent.');
        }
        const resolvedModelId = modelId ?? (sameAgent ? parent.modelId : null);
        return {
            ...explicit,
            ...(resolvedModelId ? { modelId: resolvedModelId } : {}),
            ...inheritedEffort,
        };
    }
    if (parent.modelSelection && parent.teamCredentialModel) {
        throw childSelectionRefusal('execution_run_parent_selection_unavailable', 'The parent applied route is inconsistent.');
    }
    const parentModelId = readExecutionRunAppliedParentModelId(parent);
    const parentModelTargetKey = parent.teamCredentialModel?.agentTargetKey ?? parent.modelSelection?.agentTargetKey;
    if ((parent.modelId !== null && parent.modelId !== parentModelId)
        || (parentModelTargetKey && !areExecutionRunBackendTargetsEqual(parentModelTargetKey, parent.backendTarget))) {
        throw childSelectionRefusal('execution_run_parent_selection_unavailable', 'The parent applied model and route are inconsistent.');
    }
    if (selection) {
        return { ...explicit,
            connectedServices: projectInheritedConnectedServices(parent.connectedServices, input.backendTarget, sameAgent, input.agentCatalogEntry),
            inheritedFromDifferentAgent: !sameAgent,
        };
    }
    const inheritedTeam = parent.teamCredentialModel
        ? TeamCredentialProviderModelSelectionV1Schema.parse(parent.teamCredentialModel)
        : undefined;
    // The key of a directly shared model was given for the Session's own Agent; no other Agent takes it over.
    if (inheritedTeam?.deliveryMode === 'direct' && !sameAgent) {
        throw childSelectionRefusal('execution_run_child_choice_required',
            "Choose an account for this Run. Its starter runs on a Team credential that can't be passed on.");
    }
    const sameAgentTeam = sameAgent && inheritedTeam && inheritedTeam.deliveryMode !== 'vendor-native' ? inheritedTeam : undefined;
    if (sameAgentTeam?.deliveryMode === 'direct' && modelId !== undefined && modelId !== sameAgentTeam.modelId) {
        throw childSelectionRefusal('execution_run_child_choice_required',
            "Choose an account for this Run, or leave the model as it is. Its starter's shared account works only with the starter's model.");
    }
    const inheritedModel = parent.modelSelection;
    if (!sameAgent && !canInheritExecutionRunParentRouteAcrossAgents(parent) && !modelId) {
        throw childSelectionRefusal('execution_run_child_choice_required',
            EXECUTION_RUN_INCOMPATIBLE_PARENT_CHOICE_MESSAGE);
    }
    const resolvedModelId = modelId ?? parentModelId ?? undefined;
    const agentTargetKey = sameAgent && parentModelTargetKey
        ? parentModelTargetKey
        : resolveBackendTargetKeyV2(input.backendTarget);
    // Launch re-admits the Provider purpose independently of the Agent's sign-in declarations.
    const inheritsProviderAcrossAgents = !sameAgent && modelId === undefined && inheritedModel && 'source' in inheritedModel;
    const providerServiceIds = inheritedModel && 'source' in inheritedModel ? new Set(
        !sameAgent && !inheritsProviderAcrossAgents && input.providerRegistry ? readProviderConnectedAccountSessionBindings({
            registry: input.providerRegistry, connectedServices: parent.connectedServices, purpose: inheritedModel.purpose,
        }).map(({ binding: { target } }) => qualifiedConnectedAccountPreferenceServiceKey(
            target.kind === 'account' ? target.account.service : target.service,
        )) : [],
    ) : undefined;
    const connectedServices = projectInheritedConnectedServices(
        parent.connectedServices, input.backendTarget, sameAgent, input.agentCatalogEntry, providerServiceIds,
        sameAgentTeam?.resourceId,
    );
    const providerConnectedServices = inheritsProviderAcrossAgents && parent.connectedServices
        ? { v: 2 as const, bindingsByServiceId: Object.fromEntries(
            Object.entries(projectConnectedServiceBindingsForChild(parent.connectedServices).bindingsByServiceId)
                .filter(([, binding]) => binding.source === 'connected'),
        ) }
        : null;
    return {
        ...(providerConnectedServices ? { providerConnectedServices } : {}),
        ...(resolvedModelId ? { modelId: resolvedModelId } : {}),
        ...(inheritedTeam ? { teamCredentialModel: { ...inheritedTeam, agentTargetKey, modelId: resolvedModelId ?? inheritedTeam.modelId } } : {}),
        ...(!inheritedTeam && resolvedModelId ? {
            modelSelection: { ...(inheritedModel ?? { providerConnectionId: null }), agentTargetKey, modelId: resolvedModelId },
        } : {}),
        connectedServices,
        ...inheritedEffort,
        selectionSource: modelId ? 'explicit' : 'inherited',
        inheritedFromDifferentAgent: !sameAgent,
    };
}

function resolveExecutionRunModelInput(input: Readonly<{
    backendTarget: BackendTargetRefV2Input;
    modelId?: string;
    modelSelection?: PersonalSessionModelRef | null;
}>): Readonly<{ modelSelection?: PersonalSessionModelRef; modelId?: string }> {
    const modelSelection = input.modelSelection ? PersonalSessionModelRefSchema.parse(input.modelSelection) : undefined;
    if (modelSelection && !areExecutionRunBackendTargetsEqual(modelSelection.agentTargetKey, input.backendTarget)) {
        throw new Error('Execution-run model selection does not target its backend');
    }
    const modelId = input.modelId?.trim() || undefined;
    if (modelSelection && modelId !== undefined && modelId !== modelSelection.modelId) {
        throw new Error('Execution-run model selection does not match modelId');
    }
    return { ...(modelSelection ? { modelSelection } : {}), ...(modelSelection || modelId ? { modelId: modelSelection?.modelId ?? modelId } : {}) };
}

export function buildExecutionRunConfiguration(input: Readonly<{
    backendTarget: BackendTargetRefV2Input;
    runnerAgentTarget?: import('@happier-dev/protocol').AgentExecutionTargetV1;
    modelId?: string;
    modelSelectionSource?: ResolvedExecutionRunChildSelection['modelSelectionSource'];
    modelSelection?: PersonalSessionModelRef | null;
    /** Matching attached Session metadata, absent when the selected runner differs. */
    sessionMetadata?: import('@/api/types').Metadata | null;
    /** Exact prepared Provider options, null for a model with no options and absent when unknown. */
    providerModelOptions?: Parameters<typeof projectAgentSessionConfigurationFromMetadataSnapshot>[0]['providerModelOptions'];
    /** Already-admitted Session projection; Run preserves it through every open. */
    configuration?: AgentSessionConfigurationSnapshot;
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
    acpSessionModeId?: string;
    permissionMode: string;
    allowedTools?: AgentSessionConfigurationSnapshot['allowedTools'];
    unlistedTools?: AgentSessionConfigurationSnapshot['unlistedTools'];
    workspaceWrites?: RoleWorkspaceWritesV1;
    nativeSandbox?: AgentSessionConfigurationSnapshot['nativeSandbox'];
    updatedAtMs: number;
}>): Readonly<{
    modelSelection?: PersonalSessionModelRef;
    configuration: AgentSessionConfigurationSnapshot;
}> {
    const { modelSelection, modelId } = resolveExecutionRunModelInput({ ...input,
        backendTarget: input.runnerAgentTarget ?? input.backendTarget });
    const selectedModelId = modelId ?? null;
    const configurationModelSelection = modelSelection ?? (modelId === undefined ? undefined : {
        agentTargetKey: resolveBackendTargetKeyV2(input.runnerAgentTarget ?? input.backendTarget),
        providerConnectionId: null,
        modelId,
    });
    const sessionConfiguration = input.configuration;
    const noTools = input.permissionMode.trim() === 'no_tools';
    const resolvedModelSelectionSource = input.modelSelectionSource ?? 'inherited';
    const hasResolvedRunModel = modelSelection !== undefined || modelId !== undefined;
    const resolvedPermissionIntent = permissionMode(input.permissionMode);
    const workspaceWrites: AgentSessionConfigurationSnapshot['workspaceWrites'] = resolveWorkspaceWritesV1(input.workspaceWrites, sessionConfiguration?.workspaceWrites);
    const unlistedTools = noTools || input.unlistedTools === 'deny' || sessionConfiguration?.unlistedTools === 'deny'
        ? 'deny'
        : input.unlistedTools ?? sessionConfiguration?.unlistedTools;
    const allowedTools = noTools ? [] : input.allowedTools ?? sessionConfiguration?.allowedTools;
    const controls = {
        ...(input.nativeSandbox !== undefined ? { nativeSandbox: input.nativeSandbox } : {}),
        ...(workspaceWrites !== undefined ? { workspaceWrites } : {}),
        ...(allowedTools !== undefined ? { allowedTools } : {}),
        ...(unlistedTools !== undefined ? { unlistedTools } : {}),
    };
    const configuration = sessionConfiguration
        ? AgentSessionConfigurationSnapshotV1Schema.parse({
            ...sessionConfiguration,
            ...controls,
            model: hasResolvedRunModel && (sessionConfiguration.model.value !== selectedModelId
                || sessionConfiguration.model.selectionSource !== resolvedModelSelectionSource)
                ? { value: selectedModelId, updatedAtMs: input.updatedAtMs, selectionSource: resolvedModelSelectionSource }
                : sessionConfiguration.model,
            permissionIntent: sessionConfiguration.permissionIntent.value === resolvedPermissionIntent
                ? sessionConfiguration.permissionIntent
                : { value: resolvedPermissionIntent, updatedAtMs: input.updatedAtMs },
        })
        : projectAgentSessionConfigurationFromMetadataSnapshot({
            ...(input.sessionMetadata ? { metadata: input.sessionMetadata } : {}),
            ...(configurationModelSelection
                ? { modelSelection: configurationModelSelection }
                : resolvedModelSelectionSource === 'explicit' ? { modelSelection: null } : {}),
            ...(input.providerModelOptions !== undefined ? { providerModelOptions: input.providerModelOptions } : {}),
            includeMetadataConfigurationOptions: false,
            ...(input.sessionConfigOptionOverrides ? { configurationOptions: input.sessionConfigOptionOverrides } : {}),
            mode: {
                value: input.acpSessionModeId ?? null,
                updatedAtMs: input.acpSessionModeId === undefined ? 0 : input.updatedAtMs,
            },
            model: {
                value: selectedModelId,
                updatedAtMs: selectedModelId === null ? 0 : input.updatedAtMs,
                selectionSource: resolvedModelSelectionSource,
            },
            permissionIntent: { value: resolvedPermissionIntent, updatedAtMs: input.updatedAtMs },
            ...controls,
        });
    return Object.freeze({
        ...(modelSelection ? { modelSelection } : {}),
        configuration,
    });
}
