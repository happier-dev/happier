import * as React from 'react';

import { getAgentCore, isBundledAgentId } from '@/agents/catalog/catalog';
import { getAgentModelConfig } from '@happier-dev/agents';
import { coerceNewSessionModelMode } from '@/components/sessions/new/hooks/newSessionModelModePolicy';
import type { ModelMode } from '@/sync/domains/permissions/permissionTypes';
import { buildAcpConfigOptionOverridesV1, type AcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import { SessionCapabilitySelectionV1Schema, type SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { projectSessionModelRefToExecutionModelSelection, SessionModelSelectionSchema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { type SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import { resolveManagedSessionDefaults, type ManagedSessionDefaultsContext, type TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { AgentSessionConfigurationSnapshotV1 } from '@happier-dev/protocol/runtime/agentSessionConfigurationV1';
import { buildSessionConfigOptionOverridesFromServerStart } from '@happier-dev/protocol/sessions/metadata/metadataOverridesV1';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { RememberedEngineSelectionV1 } from '@/sync/domains/session/authoring/rememberedEngineSelections';
import { backendTargetKeysMatch, resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { resolveAgentExecutionTargetForBackendTarget } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { resolveSessionModelSelectionForAgentTarget } from '@/components/sessions/authoring/sessionModelSelectionValue';
import { resolveNewSessionTeamModelRequirement, type NewSessionTeamModelCatalog, type NewSessionTeamModelRequirement } from './useNewSessionTeamCredentialModelState';

type PersistedAuthoringDraftLike = Readonly<{
    agentTarget?: AgentExecutionTargetV1 | null;
    modelId?: string | null;
    modelSelection?: SessionModelSelection | null;
    acpSessionModeId?: string | null;
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1 | null;
    capabilitySelection?: unknown;
    runtimeDescriptorV1?: RuntimeDescriptorV1 | null;
}> | null | undefined;

type TempAuthoringDraftLike = Readonly<{
    agentTarget?: AgentExecutionTargetV1 | null;
    modelId?: string | null;
    modelSelection?: SessionModelSelection | null;
    acpSessionModeId?: string | null;
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1 | null;
    capabilitySelection?: unknown;
    runtimeDescriptorV1?: RuntimeDescriptorV1 | null;
}> | null | undefined;

type TargetScopedState<Value> = Readonly<{
    backendTargetKey: string | null;
    value: Value;
}>;

/** No option at all, said over a Preset's: a draft that stores nothing would follow the Preset again. */
const NO_OPTIONS: AcpConfigOptionOverridesV1 = buildAcpConfigOptionOverridesV1({ updatedAt: 0, overrides: {} });

function useTargetScopedAuthoringState<Value>(backendTargetKey: string | null, resolvedValue: Value) {
    const signature = JSON.stringify(resolvedValue);
    const [source, setSource] = React.useState(() => ({ backendTargetKey, signature }));
    const [state, setState] = React.useState<TargetScopedState<Value> & Readonly<{ authored: boolean }>>(() => ({
        backendTargetKey,
        value: resolvedValue,
        authored: false,
    }));
    const setAuthoredState = React.useCallback<React.Dispatch<React.SetStateAction<TargetScopedState<Value>>>>((next) => {
        setState((current) => ({
            ...(typeof next === 'function' ? next(current) : next),
            authored: true,
        }));
    }, []);
    /** A correction from outside keeps whether a person chose the value. */
    const correctState = React.useCallback((next: (current: TargetScopedState<Value>) => TargetScopedState<Value>) => {
        setState(current => ({ ...next(current),
            authored: current.authored && current.backendTargetKey === backendTargetKey }));
    }, [backendTargetKey]);
    let value = state.backendTargetKey === backendTargetKey ? state.value : resolvedValue;
    let authored = state.backendTargetKey === backendTargetKey && state.authored;
    if (source.backendTargetKey !== backendTargetKey || source.signature !== signature) {
        setSource({ backendTargetKey, signature });
        // A picker may author this field before its draft arrives, or stage it
        // for the next target. Remembered/draft echoes must not replace that
        // choice. Untouched fields hydrate before autosave can commit.
        const shouldHydrate = source.backendTargetKey !== backendTargetKey
            ? state.backendTargetKey !== backendTargetKey
            : state.backendTargetKey === backendTargetKey && !state.authored;
        if (shouldHydrate
            && (state.backendTargetKey !== backendTargetKey || JSON.stringify(state.value) !== signature)) {
            value = resolvedValue;
            authored = false;
            setState({ backendTargetKey, value, authored: false });
        }
    }
    return [value, setAuthoredState, authored, correctState] as const;
}

type TargetScopedEngineSelection = Readonly<{
    applyModel?: boolean;
    modelMode: ModelMode;
    modelSelection?: SessionModelSelection | null;
    acpSessionModeId: string | null;
    sessionConfigOptionOverrides: AcpConfigOptionOverridesV1 | null;
}>;

function resolveAgentTargetKeySafe(agentTarget: AgentExecutionTargetV1 | null | undefined): string | null {
    if (!agentTarget) return null;
    try {
        return resolveBackendTargetKeyV2(agentTarget);
    } catch {
        return null;
    }
}

function resolveTargetScopedAuthoringDraft(params: Readonly<{
    draft: TempAuthoringDraftLike | PersistedAuthoringDraftLike;
    backendTargetKey?: string | null;
    allowTargetlessDraftEngineSelection?: boolean;
}>): NonNullable<TempAuthoringDraftLike | PersistedAuthoringDraftLike> | null {
    if (!params.draft) return null;
    const draftBackendTargetKey = resolveAgentTargetKeySafe(params.draft.agentTarget);
    if (!draftBackendTargetKey) {
        if (params.allowTargetlessDraftEngineSelection === false) return null;
        if (!params.backendTargetKey) return params.draft;
        if (!params.allowTargetlessDraftEngineSelection) return null;
        // Automatic, skills and MCP servers name no Agent, so they stay chosen under an inferred one. A draft without a choice omits the model.
        const { modelSelection, capabilitySelection } = params.draft;
        return modelSelection !== null && !capabilitySelection ? null
            : { ...(modelSelection === null ? { modelSelection } : {}), ...(capabilitySelection ? { capabilitySelection } : {}) };
    }
    if (!params.backendTargetKey) return null;
    return backendTargetKeysMatch(draftBackendTargetKey, params.backendTargetKey) ? params.draft : null;
}

type ResolvedAuthoringModelState = Readonly<{
    modelMode: ModelMode;
    modelSelection: SessionModelSelection | null;
}>;

function readDraftModelSelection(params: Readonly<{
    draft: TempAuthoringDraftLike | PersistedAuthoringDraftLike;
    agentTargetKey: string;
}>): Readonly<{ present: boolean; selection: SessionModelSelection | null }> {
    if (!params.draft) return { present: false, selection: null };
    if (params.draft.modelSelection !== undefined) {
        if (params.draft.modelSelection === null) return { present: true, selection: null };
        const selection = resolveSessionModelSelectionForAgentTarget(SessionModelSelectionSchema.parse(params.draft.modelSelection), params.agentTargetKey);
        return { present: selection !== null, selection };
    }
    if (typeof params.draft.modelId !== 'string') return { present: false, selection: null };
    const modelId = params.draft.modelId.trim();
    if (!modelId || modelId === 'default') return { present: true, selection: null };
    return {
        present: true,
        selection: SessionModelSelectionSchema.parse({
            v: 1,
            updatedAt: 0,
            ref: {
                agentTargetKey: params.agentTargetKey,
                providerConnectionId: null,
                modelId,
            },
        }),
    };
}

function resolveAuthoringModelState(params: Readonly<{
    agentType: string;
    agentTargetKey: string;
    hydratedTempAuthoringDraft: TempAuthoringDraftLike;
    hydratedPersistedAuthoringDraft: PersistedAuthoringDraftLike;
    rememberedEngineSelection?: RememberedEngineSelectionV1 | null;
    inheritedStartModel?: SessionModelSelection | null;
}>): ResolvedAuthoringModelState {
    const core = isBundledAgentId(params.agentType) ? getAgentCore(params.agentType) : null;
    const temp = readDraftModelSelection({
        draft: params.hydratedTempAuthoringDraft,
        agentTargetKey: params.agentTargetKey,
    });
    const persisted = readDraftModelSelection({
        draft: params.hydratedPersistedAuthoringDraft,
        agentTargetKey: params.agentTargetKey,
    });
    const rememberedSelection = resolveSessionModelSelectionForAgentTarget(params.rememberedEngineSelection?.modelSelection, params.agentTargetKey);
    const candidate = temp.present
        ? temp.selection
        : persisted.present
            ? persisted.selection
            : params.inheritedStartModel === undefined ? rememberedSelection : params.inheritedStartModel;
    const modelMode = coerceNewSessionModelMode({
        modelMode: candidate?.ref.modelId ?? (temp.present || persisted.present ? 'default' : null),
        modelSelection: candidate,
        preflight: null,
        modelConfig: {
            defaultMode: core?.model?.defaultMode ?? 'default',
            allowedModes: core?.model?.allowedModes ?? [],
            supportsFreeform: core?.model?.supportsFreeform ?? false,
            freeformModelIdPrefixes: core?.model?.freeformModelIdPrefixes ?? [],
            dynamicProbe: core?.model?.dynamicProbe ?? 'auto',
        },
    });
    return {
        modelMode,
        modelSelection: candidate
            && candidate.ref.modelId === modelMode
            && (modelMode !== 'default' || (candidate.v === 2 ? candidate.ref.source !== 'native' : candidate.ref.providerConnectionId !== null))
            ? candidate
            : null,
    };
}

function resolveAuthoringAcpSessionModeId(params: Readonly<{
    hydratedTempAuthoringDraft: TempAuthoringDraftLike;
    hydratedPersistedAuthoringDraft: PersistedAuthoringDraftLike;
    rememberedEngineSelection?: RememberedEngineSelectionV1 | null;
    inheritedStartConfiguration?: AgentSessionConfigurationSnapshotV1 | null;
}>): string | null {
    if (typeof params.hydratedTempAuthoringDraft?.acpSessionModeId === 'string') {
        const trimmed = params.hydratedTempAuthoringDraft.acpSessionModeId.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    const raw = params.hydratedPersistedAuthoringDraft?.acpSessionModeId;
    // A draft that names no mode follows its Preset or Crew row.
    if (raw === null && !params.inheritedStartConfiguration) return null;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    const rememberedRaw = params.inheritedStartConfiguration ? params.inheritedStartConfiguration.mode.value
        : params.rememberedEngineSelection?.acpSessionModeId;
    if (typeof rememberedRaw === 'string') {
        const trimmed = rememberedRaw.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    return null;
}

export function useNewSessionAgentAuthoringOptionsState(params: Readonly<{
    agentType: string;
    backendTargetKey?: string | null;
    agentTarget?: AgentExecutionTargetV1 | null;
    allowTargetlessDraftEngineSelection?: boolean;
    hydratedTempAuthoringDraft: TempAuthoringDraftLike;
    hydratedPersistedAuthoringDraft: PersistedAuthoringDraftLike;
    rememberedEngineSelection?: RememberedEngineSelectionV1 | null;
    inheritedStartModel?: SessionModelSelection | null;
    /** The mode and options of the start's Preset or Crew row, for the Agent on screen. */
    inheritedStartConfiguration?: AgentSessionConfigurationSnapshotV1 | null;
    managedDefaults?: ManagedSessionDefaultsContext;
    explicitTeamCredentialModel?: TeamCredentialProviderModelSelectionV1 | null;
    teamCredentialCatalog?: NewSessionTeamModelCatalog;
    teamCredentialAccess?: Parameters<typeof resolveNewSessionTeamModelRequirement>[0]['restoredAccess'];
}>): Readonly<{
    modelMode: ModelMode;
    setModelMode: React.Dispatch<React.SetStateAction<ModelMode>>;
    /** The catalog names the model in use differently: the value changes, whether a person chose it does not. */
    correctModelMode: (value: ModelMode) => void;
    modelSelection: SessionModelSelection | null;
    modelSelectionV2: SessionModelSelectionV2 | null;
    /** A catalog update can hide the choice without changing the admitted launch intent. */
    modelSelectionForAuthoring: SessionModelSelection | null;
    modelSelectionForPersistence: SessionModelSelection | null | undefined;
    modelIsManagedDefault: boolean;
    teamCredentialModel: TeamCredentialProviderModelSelectionV1 | null;
    teamCredentialModelIntent: TeamCredentialProviderModelSelectionV1 | null;
    teamCredentialModelRequirement: NewSessionTeamModelRequirement;
    setModelSelection: (selection: SessionModelSelection | null) => void;
    setModelSelectionForBackendTarget: (backendTargetKey: string, selection: SessionModelSelection | null) => void;
    /** The layer the model came from, for the picker row's provenance. */
    modelSource: ReturnType<typeof resolveManagedSessionDefaults>['model']['source'];
    modelStartSource: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').SessionStartComposerSourcesV1['model'];
    acpSessionModeId: string | null;
    setAcpSessionModeId: React.Dispatch<React.SetStateAction<string | null>>;
    sessionConfigOptionOverrides: AcpConfigOptionOverridesV1 | null;
    setSessionConfigOptionOverrides: React.Dispatch<React.SetStateAction<AcpConfigOptionOverridesV1 | null>>;
    correctSessionConfigOptionOverrides: (value: AcpConfigOptionOverridesV1 | null) => void;
    setEngineSelectionForBackendTarget: (backendTargetKey: string, selection: TargetScopedEngineSelection) => void;
    /** The mode and effort chosen in this composer; an inherited or remembered value is absent. */
    authoredEngineOptions: Readonly<{ acpSessionModeId?: string | null; sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1 | null }>;
    /** Whether mode and options are still the ones the Preset or Crew row brings: nothing chosen here or in the draft, and
     *  none taken away because another model doesn't have it. Absent without a Preset or row. */
    engineOptionsInherited: boolean | undefined;
    setAcpConfigOptionOverride: (configId: string, value: string) => void;
    capabilitySelection: SessionCapabilitySelectionV1;
    setCapabilitySelection: React.Dispatch<React.SetStateAction<SessionCapabilitySelectionV1>>;
}> {
    const currentBackendTargetKey = params.backendTargetKey ?? null;
    const targetScopedTempAuthoringDraft = React.useMemo(() => resolveTargetScopedAuthoringDraft({
        draft: params.hydratedTempAuthoringDraft,
        backendTargetKey: currentBackendTargetKey,
        allowTargetlessDraftEngineSelection: params.allowTargetlessDraftEngineSelection,
    }), [
        params.allowTargetlessDraftEngineSelection,
        currentBackendTargetKey,
        params.hydratedTempAuthoringDraft,
    ]);
    const targetScopedPersistedAuthoringDraft = React.useMemo(() => resolveTargetScopedAuthoringDraft({
        draft: params.hydratedPersistedAuthoringDraft,
        backendTargetKey: currentBackendTargetKey,
        allowTargetlessDraftEngineSelection: params.allowTargetlessDraftEngineSelection,
    }), [
        params.allowTargetlessDraftEngineSelection,
        currentBackendTargetKey,
        params.hydratedPersistedAuthoringDraft,
    ]);

    const effectiveModelTargetKey = React.useMemo(() => {
        if (currentBackendTargetKey !== null) return currentBackendTargetKey;
        const bundledAgentTarget = isBundledAgentId(params.agentType)
            ? resolveAgentExecutionTargetForBackendTarget({
                backendTarget: { kind: 'backend', backendId: params.agentType },
            })
            : null;
        return resolveBackendTargetKeyV2(bundledAgentTarget ?? { kind: 'backend', backendId: params.agentType });
    }, [currentBackendTargetKey, params.agentType]);
    const inheritedStartModel = params.inheritedStartModel === null ? null
        : resolveSessionModelSelectionForAgentTarget(params.inheritedStartModel, effectiveModelTargetKey) ?? undefined;
    const resolvedModelState = React.useMemo(() => resolveAuthoringModelState({
        ...params,
        agentTargetKey: effectiveModelTargetKey,
        hydratedTempAuthoringDraft: targetScopedTempAuthoringDraft,
        hydratedPersistedAuthoringDraft: targetScopedPersistedAuthoringDraft,
        inheritedStartModel,
    }), [
        effectiveModelTargetKey,
        params.agentType,
        params.rememberedEngineSelection?.modelSelection?.ref.modelId,
        params.rememberedEngineSelection?.modelSelection,
        params.rememberedEngineSelection?.modelSelection?.updatedAt,
        inheritedStartModel,
        targetScopedPersistedAuthoringDraft?.modelId,
        targetScopedPersistedAuthoringDraft?.modelSelection,
        targetScopedTempAuthoringDraft?.modelId,
        targetScopedTempAuthoringDraft?.modelSelection,
    ]);
    const [currentModelState, setModelState, modelAuthored, correctModelState] = useTargetScopedAuthoringState(currentBackendTargetKey, resolvedModelState);
    const explicitTeam = params.explicitTeamCredentialModel;
    const explicitTeamSelection = React.useMemo<SessionModelSelectionV2 | undefined>(() => explicitTeam
        && explicitTeam.agentTargetKey === effectiveModelTargetKey
        && (!modelAuthored || (currentModelState.modelSelection && (currentModelState.modelSelection.v === 2 ? currentModelState.modelSelection.ref.source === 'native' : currentModelState.modelSelection.ref.providerConnectionId === null)
            && currentModelState.modelMode === explicitTeam.modelId))
        ? { v: 2, updatedAt: currentModelState.modelSelection?.updatedAt ?? 0, ref: {
            source: 'team_resource', teamId: explicitTeam.teamId, resourceId: explicitTeam.resourceId,
            expectedResourceRevision: explicitTeam.expectedResourceRevision, deliveryMode: explicitTeam.deliveryMode,
            agentTargetKey: effectiveModelTargetKey, modelId: explicitTeam.modelId,
            ...(explicitTeam.nativeDelivery ? { nativeDelivery: explicitTeam.nativeDelivery } : {}),
        } } : undefined, [explicitTeam, effectiveModelTargetKey, modelAuthored, currentModelState.modelSelection, currentModelState.modelMode]);
    const hasExplicitModel = modelAuthored || explicitTeamSelection !== undefined
        || targetScopedTempAuthoringDraft?.modelSelection !== undefined
        || typeof targetScopedTempAuthoringDraft?.modelId === 'string'
        || targetScopedPersistedAuthoringDraft?.modelSelection !== undefined
        || typeof targetScopedPersistedAuthoringDraft?.modelId === 'string';
    const modelSelectionForPersistence = hasExplicitModel
        ? explicitTeamSelection ?? currentModelState.modelSelection
        : undefined;
    // Display the inherited model without writing it into the draft.
    const selectedModel = hasExplicitModel || inheritedStartModel !== undefined ? explicitTeamSelection ?? currentModelState.modelSelection
        ?? { v: 1 as const, updatedAt: 0, ref: { agentTargetKey: effectiveModelTargetKey,
            providerConnectionId: null, modelId: currentModelState.modelMode } } : undefined;
    const modelDecision = resolveManagedSessionDefaults({ ...params.managedDefaults,
        agentTargetKey: effectiveModelTargetKey,
        explicitChoices: { ...(params.agentTarget ? { defaultAgentTarget: params.agentTarget } : {}),
            ...(selectedModel ? { modelByAgentTargetKey: { [effectiveModelTargetKey]: selectedModel } } : {}) },
    }).model;
    const managedModel = modelDecision.value;
    const modelIsManagedDefault = modelDecision.source !== 'none' && modelDecision.source !== 'explicit';
    const modelSelectionV2 = managedModel?.v === 2 ? managedModel : null;
    // The explicit marker lets Automatic compete with defaults while its
    // authored representation remains null for existing draft/launch readers.
    const modelSelection = modelDecision.source === 'explicit' && !explicitTeamSelection
        ? currentModelState.modelSelection
        : managedModel
            ? managedModel
            : currentModelState.modelSelection;
    const modelMode = managedModel?.ref.modelId ?? currentModelState.modelMode;
    const rememberedModel = params.rememberedEngineSelection?.modelSelection;
    const followsRememberedModel = modelSelection && rememberedModel
        && modelSelection.ref.agentTargetKey === rememberedModel.ref.agentTargetKey
        && modelSelection.ref.modelId === rememberedModel.ref.modelId;
    const teamRef = modelSelectionV2?.ref.source === 'team_resource' ? modelSelectionV2.ref : null;
    const teamCredentialModel = React.useMemo(() => teamRef
        ? projectSessionModelRefToExecutionModelSelection(teamRef).teamCredentialModel ?? null
        : null, [teamRef]);
    const teamCredentialModelRequirement = resolveNewSessionTeamModelRequirement({
        selection: teamCredentialModel,
        catalog: params.teamCredentialCatalog,
        restoredAccess: !modelIsManagedDefault && !modelAuthored && explicitTeamSelection ? params.teamCredentialAccess : undefined,
        inheritedAccess: modelIsManagedDefault || (!hasExplicitModel && inheritedStartModel !== undefined)
            ? params.teamCredentialAccess : undefined,
    });

    const nextModelState = React.useCallback((next: React.SetStateAction<ModelMode>) =>
        (current: TargetScopedState<ResolvedAuthoringModelState>): TargetScopedState<ResolvedAuthoringModelState> => {
            const currentValue = current.backendTargetKey === currentBackendTargetKey
                ? current.value
                : resolvedModelState;
            const value = typeof next === 'function'
                ? (next as (value: ModelMode) => ModelMode)(currentValue.modelMode)
                : next;
            const preserveSelection = currentValue.modelSelection?.ref.modelId === value;
            return {
                backendTargetKey: currentBackendTargetKey,
                value: {
                    modelMode: value,
                    modelSelection: value === 'default'
                        ? null
                        : preserveSelection
                            ? currentValue.modelSelection
                            : SessionModelSelectionSchema.parse({
                                v: 1,
                                updatedAt: Date.now(),
                                ref: {
                                    agentTargetKey: effectiveModelTargetKey,
                                    providerConnectionId: null,
                                    modelId: value,
                                },
                            }),
                },
            };
        }, [currentBackendTargetKey, effectiveModelTargetKey, resolvedModelState]);
    const setModelMode = React.useCallback<React.Dispatch<React.SetStateAction<ModelMode>>>(
        next => setModelState(nextModelState(next)), [nextModelState, setModelState]);
    /** The catalog's own name for the model in use; nobody chose anything. */
    const correctModelMode = React.useCallback((next: ModelMode) => correctModelState(nextModelState(next)), [correctModelState, nextModelState]);

    const setModelSelection = React.useCallback((selection: SessionModelSelection | null) => {
        const parsed = resolveSessionModelSelectionForAgentTarget(selection === null ? null : SessionModelSelectionSchema.parse(selection), effectiveModelTargetKey);
        setModelState({
            backendTargetKey: currentBackendTargetKey,
            value: {
                modelMode: parsed?.ref.modelId ?? getAgentModelConfig(params.agentType)?.defaultMode ?? 'default',
                modelSelection: parsed,
            },
        });
    }, [currentBackendTargetKey, effectiveModelTargetKey, params.agentType]);

    const setModelSelectionForBackendTarget = React.useCallback((
        backendTargetKey: string,
        selection: SessionModelSelection | null,
    ) => {
        const targetKey = backendTargetKey.trim();
        if (!targetKey) {
            throw new Error('Session authoring model selection requires backend target');
        }
        const parsed = resolveSessionModelSelectionForAgentTarget(selection === null ? null : SessionModelSelectionSchema.parse(selection), targetKey);
        setModelState({
            backendTargetKey: targetKey,
            value: {
                modelMode: parsed?.ref.modelId ?? 'default',
                modelSelection: parsed,
            },
        });
    }, []);

    const resolvedAcpSessionModeId = React.useMemo(() => resolveAuthoringAcpSessionModeId({
        ...params,
        hydratedTempAuthoringDraft: targetScopedTempAuthoringDraft,
        hydratedPersistedAuthoringDraft: targetScopedPersistedAuthoringDraft,
    }), [
        params.inheritedStartConfiguration,
        params.rememberedEngineSelection?.acpSessionModeId,
        targetScopedPersistedAuthoringDraft?.acpSessionModeId,
        targetScopedTempAuthoringDraft?.acpSessionModeId,
    ]);
    const [acpSessionModeId, setAcpSessionModeIdState, acpSessionModeAuthored] = useTargetScopedAuthoringState(currentBackendTargetKey, resolvedAcpSessionModeId);

    const setAcpSessionModeId = React.useCallback<React.Dispatch<React.SetStateAction<string | null>>>((next) => {
        setAcpSessionModeIdState((current) => {
            const currentValue = current.backendTargetKey === currentBackendTargetKey
                ? current.value
                : resolvedAcpSessionModeId;
            const value = typeof next === 'function'
                ? (next as (value: string | null) => string | null)(currentValue)
                : next;
            return {
                backendTargetKey: currentBackendTargetKey,
                value,
            };
        });
    }, [currentBackendTargetKey, resolvedAcpSessionModeId]);

    const clearedOptions = params.inheritedStartConfiguration ? NO_OPTIONS : null;
    const initialSessionConfigOptionOverrides = React.useMemo(() => {
        if (targetScopedTempAuthoringDraft && 'sessionConfigOptionOverrides' in targetScopedTempAuthoringDraft) {
            return targetScopedTempAuthoringDraft.sessionConfigOptionOverrides ?? null;
        }
        if (targetScopedPersistedAuthoringDraft && 'sessionConfigOptionOverrides' in targetScopedPersistedAuthoringDraft
            && (targetScopedPersistedAuthoringDraft.sessionConfigOptionOverrides || !params.inheritedStartConfiguration)) {
            return targetScopedPersistedAuthoringDraft.sessionConfigOptionOverrides ?? null;
        }
        if (params.inheritedStartConfiguration) return buildSessionConfigOptionOverridesFromServerStart(params.inheritedStartConfiguration);
        return params.rememberedEngineSelection?.sessionConfigOptionOverrides ?? null;
    }, [
        params.inheritedStartConfiguration,
        params.rememberedEngineSelection?.sessionConfigOptionOverrides,
        targetScopedPersistedAuthoringDraft?.sessionConfigOptionOverrides,
        targetScopedTempAuthoringDraft?.sessionConfigOptionOverrides,
    ]);

    const [
        sessionConfigOptionOverrides,
        setSessionConfigOptionOverridesState,
        sessionConfigOptionsAuthored,
        correctSessionConfigOptionOverridesState,
    ] = useTargetScopedAuthoringState(currentBackendTargetKey, initialSessionConfigOptionOverrides);

    const setSessionConfigOptionOverrides = React.useCallback<React.Dispatch<React.SetStateAction<AcpConfigOptionOverridesV1 | null>>>((next) => {
        setSessionConfigOptionOverridesState((current) => {
            const currentValue = current.backendTargetKey === currentBackendTargetKey
                ? current.value
                : initialSessionConfigOptionOverrides;
            const value = typeof next === 'function'
                ? (next as (value: AcpConfigOptionOverridesV1 | null) => AcpConfigOptionOverridesV1 | null)(currentValue)
                : next;
            return {
                backendTargetKey: currentBackendTargetKey,
                value,
            };
        });
    }, [currentBackendTargetKey, initialSessionConfigOptionOverrides]);

    const correctSessionConfigOptionOverrides = React.useCallback((value: AcpConfigOptionOverridesV1 | null) => {
        correctSessionConfigOptionOverridesState(() => ({ backendTargetKey: currentBackendTargetKey, value: value ?? clearedOptions }));
    }, [clearedOptions, correctSessionConfigOptionOverridesState, currentBackendTargetKey]);

    const setEngineSelectionForBackendTarget = React.useCallback((
        backendTargetKey: string,
        selection: TargetScopedEngineSelection,
    ) => {
        const targetKey = backendTargetKey.trim();
        if (!targetKey) return;
        if (selection.applyModel !== false) {
            const candidate = selection.modelSelection === undefined
                ? selection.modelMode === 'default'
                    ? null
                    : SessionModelSelectionSchema.parse({
                        v: 1,
                        updatedAt: Date.now(),
                        ref: {
                            agentTargetKey: targetKey,
                            providerConnectionId: null,
                            modelId: selection.modelMode,
                        },
                    })
                : selection.modelSelection;
            const nextModelSelection = resolveSessionModelSelectionForAgentTarget(candidate, targetKey);
            setModelState({
                backendTargetKey: targetKey,
                value: {
                    modelMode: nextModelSelection?.ref.modelId ?? (candidate ? 'default' : selection.modelMode),
                    modelSelection: nextModelSelection,
                },
            });
        }
        setAcpSessionModeIdState({
            backendTargetKey: targetKey,
            value: selection.acpSessionModeId,
        });
        setSessionConfigOptionOverridesState({
            backendTargetKey: targetKey,
            value: selection.sessionConfigOptionOverrides ?? clearedOptions,
        });
    }, [clearedOptions]);

    const resolvedCapabilitySelection = React.useMemo(() => {
        return SessionCapabilitySelectionV1Schema.parse(
            targetScopedTempAuthoringDraft?.capabilitySelection ?? targetScopedPersistedAuthoringDraft?.capabilitySelection ?? {},
        );
    }, [
        targetScopedPersistedAuthoringDraft?.capabilitySelection,
        targetScopedTempAuthoringDraft?.capabilitySelection,
    ]);
    const [capabilitySelection, setCapabilitySelectionState] = useTargetScopedAuthoringState(currentBackendTargetKey, resolvedCapabilitySelection);

    const setCapabilitySelection = React.useCallback<React.Dispatch<React.SetStateAction<SessionCapabilitySelectionV1>>>((next) => {
        setCapabilitySelectionState((current) => {
            const currentValue = current.backendTargetKey === currentBackendTargetKey
                ? current.value
                : resolvedCapabilitySelection;
            const value = typeof next === 'function'
                ? (next as (value: SessionCapabilitySelectionV1) => SessionCapabilitySelectionV1)(currentValue)
                : next;
            return {
                backendTargetKey: currentBackendTargetKey,
                value: SessionCapabilitySelectionV1Schema.parse(value),
            };
        });
    }, [currentBackendTargetKey, resolvedCapabilitySelection]);

    const setAcpConfigOptionOverride = React.useCallback((configId: string, value: string) => {
        const normalizedConfigId = typeof configId === 'string' ? configId.trim() : '';
        const normalizedValue = typeof value === 'string' ? value.trim() : '';
        if (!normalizedConfigId || !normalizedValue) return;
        const updatedAt = Date.now();
        setSessionConfigOptionOverrides((current) => buildAcpConfigOptionOverridesV1({
            updatedAt,
            overrides: {
                ...(current?.overrides ?? {}),
                [normalizedConfigId]: {
                    updatedAt,
                    value: normalizedValue,
                },
            },
        }));
    }, [setSessionConfigOptionOverrides]);

    const authoredEngineOptions = React.useMemo(() => ({
        ...(acpSessionModeAuthored ? { acpSessionModeId } : {}),
        ...(sessionConfigOptionsAuthored ? { sessionConfigOptionOverrides } : {}),
    }), [acpSessionModeAuthored, acpSessionModeId, sessionConfigOptionOverrides, sessionConfigOptionsAuthored]);
    const engineOptionsInherited = params.inheritedStartConfiguration ? !acpSessionModeAuthored && !sessionConfigOptionsAuthored
        && JSON.stringify(sessionConfigOptionOverrides) === JSON.stringify(initialSessionConfigOptionOverrides)
        && ![targetScopedTempAuthoringDraft, targetScopedPersistedAuthoringDraft].some(draft => draft
            && (draft.acpSessionModeId != null || draft.sessionConfigOptionOverrides != null)) : undefined;

    return {
        modelMode: teamCredentialModelRequirement.ready ? modelMode : 'default',
        setModelMode,
        correctModelMode,
        modelSelection: teamCredentialModelRequirement.ready ? modelSelection : null,
        modelSelectionV2: teamCredentialModelRequirement.ready ? modelSelectionV2 : null,
        modelSelectionForAuthoring: modelSelection,
        modelSelectionForPersistence,
        modelIsManagedDefault,
        modelSource: modelDecision.source,
        modelStartSource: modelDecision.source === 'explicit' ? 'composer'
            : modelDecision.source === 'none' && followsRememberedModel ? 'member' : modelDecision.source,
        teamCredentialModel: teamCredentialModelRequirement.ready ? teamCredentialModel : null,
        teamCredentialModelIntent: teamCredentialModel,
        teamCredentialModelRequirement,
        setModelSelection,
        setModelSelectionForBackendTarget,
        acpSessionModeId,
        setAcpSessionModeId,
        sessionConfigOptionOverrides,
        setSessionConfigOptionOverrides,
        correctSessionConfigOptionOverrides,
        setEngineSelectionForBackendTarget,
        authoredEngineOptions,
        engineOptionsInherited,
        setAcpConfigOptionOverride,
        capabilitySelection,
        setCapabilitySelection,
    };
}
