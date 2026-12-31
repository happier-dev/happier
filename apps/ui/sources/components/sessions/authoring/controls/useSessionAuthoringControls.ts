import * as React from 'react';
import { areSameAgentRoutingIdentity, getAgentSessionModeDescriptor, type AgentSessionModeDescriptor } from '@happier-dev/agents';
import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';

import type { AcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { isSessionModelRefSourceBound } from '@happier-dev/protocol/providers/selection/v2';

import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import {
    resolveChipOptionInteraction,
    shouldRenderChipForOptions,
    type ChipOptionInteraction,
} from '@/components/sessions/agentInput/chipOptionInteraction';
import {
    resolveSessionModeChipPresentation,
    type SessionModeChipPresentation,
} from '@/components/sessions/agentInput/controls/resolveSessionModeChipPresentation';
import {
    reportedModelSummary,
    type ReportedModelStatus,
} from '@/components/sessions/modelPicker/reportedModelPresentation';
import { describeEffectiveModelMode } from '@/sync/domains/models/describeEffectiveModelMode';
import type { CurrentSessionRunnerProcessIdentity } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import { buildExtendedContextModelControl } from '@/sync/domains/models/extendedContextModelControl';
import {
    findModelOptionForEffectiveModelId,
    getModelOptionsForSession,
    readObservedSessionModelOption,
    findBundledModelName,
    resolveSessionModelLabel,
    supportsFreeformModelSelectionForSession,
    type ModelOption,
} from '@/sync/domains/models/modelOptions';
import type { ModelCatalogNames } from '@/sync/domains/models/modelOptions';
import { describeEffectivePermissionMode } from '@/sync/domains/permissions/describeEffectivePermissionMode';
import {
    getPermissionModeBadgeLabelForAgentType,
    getPermissionModeLabelForAgentType,
    getPermissionModeOptionsForAuthoring,
    restrictPermissionModeOptions,
} from '@/sync/domains/permissions/permissionModeOptions';
import type { ModelMode, PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import {
    computeAcpConfigOptionControls,
    computeAcpConfigOptionControlsFromOverride,
    resolveSessionConfigOptionOverridesFromMetadata,
    type AcpConfigOptionControl,
    type SessionConfigOptionInput,
} from '@/sync/domains/sessionControl/configOptionsControl';
import { computeSessionModePickerControl, getSessionModePickerOptions, resolveRequestedSessionModeIdForMetadata, resolveSessionModeSelectionId } from '@/sync/domains/sessionControl/sessionModeControl';
import { useSetting } from '@/sync/domains/state/storage';
import type { Metadata } from '@happier-dev/session-core/state';
import { t } from '@/text';

/**
 * The one owner of effective Session-authoring policy.
 *
 * Model options, the effective permission and model descriptions, the ACP
 * session-mode composition and the configuration-option controls are the same
 * facts whether the values are being authored in the live composer or in a
 * workflow step. They were previously computed inline inside `AgentInput`, so a
 * second authoring surface could only have re-derived them — a split brain over
 * "what is actually selected". Both callers now read them here.
 *
 * This hook resolves facts only. Applying a selection stays with the caller that
 * owns the value, so nothing here can navigate, persist a remembered selection,
 * or write a preference merely because a value changed.
 */

type SessionModeOptionOverride = Readonly<{ id: string; name: string; description?: string }>;

export type SessionAuthoringSessionModeChipControl = Readonly<{
    options: ReadonlyArray<SessionModeOptionOverride>;
    selectedId: string | null;
    label: string;
    isPending: boolean;
}>;

export type SessionAuthoringAppliedModelPresentation = Readonly<{
    optionValue: string;
    label: string;
    status: ReportedModelStatus;
    summary: string;
}>;

export type SessionAuthoringControlsInput = Readonly<{
    /** The Agent identity whose static policy answers these questions. */
    agentId: string;
    /** Present when Session safety intent is previewed for an armed continuation. */
    permissionTargetAgentId?: string | null;
    sessionModeDescriptor?: AgentSessionModeDescriptor | null;
    metadata?: Metadata | null;
    composerOptionsInput?: ComposerOptionsInputV1 | null;
    sessionId?: string;
    sessionActive?: boolean;
    currentRunnerProcessIdentity?: CurrentSessionRunnerProcessIdentity | null;
    permissionMode?: PermissionMode | null;
    /** The currently applied mode when permissionMode is staged for the next message. */
    livePermissionMode?: PermissionMode;
    /** What the answer under way still works with, where that is freer than the mode chosen since. */
    runningPermissionMode?: PermissionMode;
    nativeSandbox?: Parameters<typeof describeEffectivePermissionMode>[0]['nativeSandbox'];
    /** An embed's allowed modes (`grant.permissionModes`); the options narrow to them. `null` = all. */
    allowedPermissionModes?: readonly PermissionMode[] | null;
    modelMode?: ModelMode | null;
    modelOptionsOverride?: readonly ModelOption[] | null;
    /** Capability facts, not handlers: the caller keeps its own mutation owner. */
    canChangeModel: boolean;
    canChangeSessionMode: boolean;
    canDiscoverSessionModes?: boolean;
    canChangeConfigOption: boolean;
    acpSessionModeOptionsOverride?: ReadonlyArray<SessionModeOptionOverride> | null;
    acpSessionModeSelectedIdOverride?: string | null;
    acpConfigOptionsOverride?: ReadonlyArray<SessionConfigOptionInput> | null;
    acpModelConfigOptionIdOverride?: string | null;
    acpConfigOptionOverridesOverride?: AcpConfigOptionOverridesV1 | null;
    modelCatalogNames?: ModelCatalogNames | null;
}>;

export type SessionAuthoringControls = Readonly<{
    modelOptions: readonly ModelOption[];
    permissionModeOptions: ReturnType<typeof getPermissionModeOptionsForAuthoring>;
    permissionModeOrder: readonly PermissionMode[];
    permissionModeSelection: PermissionMode;
    effectivePermissionPolicy: ReturnType<typeof describeEffectivePermissionMode>;
    effectivePermissionLabel: string;
    permissionChipLabel: string;
    /** Set while the chosen mode waits for the next message: the chip's label shows a mode that doesn't apply yet. */
    permissionFromNextMessageNote: string | null;
    effectiveModelPolicy: ReturnType<typeof describeEffectiveModelMode>;
    /** Null while the catalog has not answered and nothing retained names the model. */
    selectedModelLabel: string | null;
    appliedModelPresentation: SessionAuthoringAppliedModelPresentation | null;
    modelApplyTiming: string;
    modelNotes: readonly string[];
    canEnterCustomModel: boolean;
    shouldShowModelOptionDescriptions: boolean;
    selectedModelForControls: ModelOption | null;
    selectedModelOptionControls: readonly AcpConfigOptionControl[] | null;
    /** The selected model's effort step, named ("High"), so the composer chip reads "model · effort" (D23). */
    selectedEffortLabel: string | null;
    acpConfigOptionControls: readonly AcpConfigOptionControl[] | null;
    sessionModeChipControl: SessionAuthoringSessionModeChipControl | null;
    sessionModePickerOptions: ReadonlyArray<AgentInputChipPickerOption>;
    shouldRenderSessionModeChip: boolean;
    sessionModeChipPresentation: SessionModeChipPresentation | null;
    sessionModeChipInteraction: ChipOptionInteraction<string> | null;
}>;

export function useSessionAuthoringControls(
    input: SessionAuthoringControlsInput,
): SessionAuthoringControls {
    const {
        agentId,
        canChangeConfigOption,
        canChangeModel,
        canChangeSessionMode,
    } = input;
    const metadata = input.metadata ?? null;
    const permissionAgentId = input.permissionTargetAgentId ?? agentId;
    const permissionMetadata = input.permissionTargetAgentId ? null : metadata;
    const composerOptionsInput = input.composerOptionsInput === undefined ? metadata : input.composerOptionsInput;
    const modelOptionsOverride = input.modelOptionsOverride ?? null;
    const acpConfigOptionsOverride = input.acpConfigOptionsOverride ?? null;
    const acpConfigOptionOverridesOverride = input.acpConfigOptionOverridesOverride ?? null;

    const sessionPermissionModeApplyTiming = useSetting('sessionPermissionModeApplyTiming');

    const modelOptions = React.useMemo(() => modelOptionsOverride
        ?? getModelOptionsForSession(agentId, composerOptionsInput, { selectedModelId: input.modelMode ?? undefined }),
    [agentId, composerOptionsInput, modelOptionsOverride, input.modelMode]);

    const allowedPermissionModes = input.allowedPermissionModes ?? null;
    const permissionModeOptions = React.useMemo(() => restrictPermissionModeOptions(
        getPermissionModeOptionsForAuthoring(permissionAgentId, true), allowedPermissionModes,
    ), [permissionAgentId, allowedPermissionModes]);

    const permissionModeOrder = React.useMemo(() => {
        return permissionModeOptions.map((option) => option.value);
    }, [permissionModeOptions]);

    const effectivePermissionPolicy = React.useMemo(() => {
        return describeEffectivePermissionMode({
            agentType: permissionAgentId,
            sessionModeDescriptor: input.sessionModeDescriptor,
            selectedMode: input.livePermissionMode ?? input.permissionMode ?? 'default',
            nextPromptMode: input.livePermissionMode === undefined ? undefined : input.permissionMode ?? undefined,
            runningMode: input.runningPermissionMode,
            nativeSandbox: input.nativeSandbox,
            metadata: permissionMetadata,
            applyTiming: input.livePermissionMode === undefined ? sessionPermissionModeApplyTiming ?? 'immediate' : 'next_prompt',
        });
    }, [permissionAgentId, input.livePermissionMode, input.runningPermissionMode, input.permissionMode, input.nativeSandbox, input.sessionModeDescriptor, permissionMetadata, sessionPermissionModeApplyTiming]);
    const permissionModeSelection = effectivePermissionPolicy.nextPromptMode ?? effectivePermissionPolicy.effectiveMode;

    const effectivePermissionLabel = React.useMemo(() => {
        return effectivePermissionPolicy.nativeModeLabel ?? getPermissionModeLabelForAgentType(permissionAgentId, effectivePermissionPolicy.effectiveMode);
    }, [permissionAgentId, effectivePermissionPolicy.effectiveMode, effectivePermissionPolicy.nativeModeLabel]);

    const permissionChipLabel = React.useMemo(() => {
        return getPermissionModeBadgeLabelForAgentType(permissionAgentId, permissionModeSelection);
    }, [permissionAgentId, permissionModeSelection]);

    const permissionFromNextMessageNote = effectivePermissionPolicy.nextPromptMode === undefined ? null
        : t('agentInput.permissionMode.fromNextMessage', { mode: getPermissionModeLabelForAgentType(permissionAgentId, permissionModeSelection) });

    const effectiveModelPolicy = React.useMemo(() => {
        return describeEffectiveModelMode({
            agentType: agentId,
            selectedModelId: input.modelMode ?? 'default',
            metadata,
            composerOptionsInput,
            sessionActive: input.sessionActive,
            currentRunnerProcessIdentity: input.currentRunnerProcessIdentity,
        });
    }, [agentId, input.modelMode, metadata, composerOptionsInput, input.sessionActive, input.currentRunnerProcessIdentity]);

    const canEnterCustomModel = React.useMemo(() => {
        return supportsFreeformModelSelectionForSession(agentId, composerOptionsInput);
    }, [agentId, composerOptionsInput]);

    const selectedModelLabel = React.useMemo(() => {
        if (effectiveModelPolicy.selectedModelId === 'default') return null;
        const found = findModelOptionForEffectiveModelId(modelOptions, effectiveModelPolicy.selectedModelId);
        if (found && found.label !== found.value) return found.label;
        const label = resolveSessionModelLabel(agentId, composerOptionsInput, effectiveModelPolicy.selectedModelId);
        if (label) return label;
        const retained = input.modelCatalogNames?.retainedModelName?.(effectiveModelPolicy.selectedModelId);
        if (retained) return retained;
        if (input.modelCatalogNames?.namesPending && !canEnterCustomModel) return null;
        return findBundledModelName(effectiveModelPolicy.selectedModelId) ?? effectiveModelPolicy.selectedModelId;
    }, [agentId, canEnterCustomModel, composerOptionsInput, effectiveModelPolicy.selectedModelId, input.modelCatalogNames, modelOptions]);

    const appliedModelPresentation = React.useMemo<SessionAuthoringAppliedModelPresentation | null>(() => {
        const appliedModelId = effectiveModelPolicy.appliedModelId;
        const status = effectiveModelPolicy.appliedModelStatus;
        if (!appliedModelId || !status) return null;
        const found = findModelOptionForEffectiveModelId(modelOptions, appliedModelId);
        const label = found && found.label !== found.value ? found.label
            : resolveSessionModelLabel(agentId, composerOptionsInput, appliedModelId) ?? findBundledModelName(appliedModelId) ?? appliedModelId;
        return {
            optionValue: found?.value ?? appliedModelId,
            label,
            status,
            summary: reportedModelSummary(status, label),
        };
    }, [agentId, composerOptionsInput, effectiveModelPolicy.appliedModelId, effectiveModelPolicy.appliedModelStatus, modelOptions]);

    // One line under the section label: what is running, and when a change to it
    // takes effect. Anything a provider adds beyond that stays a note, so the
    // ordinary case is a label, a line and the models — never a paragraph.
    // A stopped session applies the change when it resumes; that is said here, once, never again as a note.
    const modelApplyTiming = React.useMemo(() => (
        effectiveModelPolicy.applyScope === 'spawn_only'
            ? t('agentInput.model.applyTimingNewSession')
            : input.sessionActive === false
                ? t('agentInput.model.selectedForResume')
                : t('agentInput.model.applyTimingNextMessage')
    ), [effectiveModelPolicy.applyScope, input.sessionActive]);

    const modelNotes = effectiveModelPolicy.notes;

    const shouldShowModelOptionDescriptions = React.useMemo(() => {
        return modelOptions.some((option) => {
            if (option.value === 'default') return false;
            return typeof option.description === 'string' && option.description.trim().length > 0;
        });
    }, [modelOptions]);

    const modePermissionMode = input.permissionMode ?? metadata?.permissionMode;
    const preflightAcpSessionModeOptions = React.useMemo(() => {
        const raw = input.acpSessionModeOptionsOverride;
        if (!Array.isArray(raw) || raw.length === 0) return null;
        const cleaned = raw
            .filter((mode) => mode && typeof mode.id === 'string' && typeof mode.name === 'string')
            .map((mode) => ({
                id: String(mode.id),
                name: String(mode.name),
                ...(typeof mode.description === 'string' ? { description: mode.description } : {}),
            }))
            .filter((mode) => mode.id.trim().length > 0 && mode.name.trim().length > 0);
        return cleaned.length > 0 ? cleaned : null;
    }, [input.acpSessionModeOptionsOverride]);

    const sessionModePickerControl = React.useMemo(() => {
        if (!canChangeSessionMode) return null;
        // When preflight options are provided (e.g. New Session), prefer the override surface so
        // selections can be reflected immediately without relying on session metadata updates.
        if (preflightAcpSessionModeOptions) return null;
        return computeSessionModePickerControl({ agentId, metadata, permissionMode: modePermissionMode });
    }, [agentId, canChangeSessionMode, modePermissionMode, metadata, preflightAcpSessionModeOptions]);

    const preflightAcpSessionModeEffective = React.useMemo(() => {
        const selected = typeof input.acpSessionModeSelectedIdOverride === 'string'
            ? resolveSessionModeSelectionId(agentId, input.acpSessionModeSelectedIdOverride.trim(), modePermissionMode)
            : '';
        const pickerOptions = preflightAcpSessionModeOptions
            ? getSessionModePickerOptions(preflightAcpSessionModeOptions, agentId, modePermissionMode)
            : [];
        const effectiveId = selected || (pickerOptions.some((option) => option.id === '') ? '' : 'default');
        const option = pickerOptions.find((candidate) => candidate.id === effectiveId) ?? null;
        return {
            id: effectiveId,
            name: option?.name ?? (effectiveId === 'default' ? t('common.default') : effectiveId),
        };
    }, [agentId, input.acpSessionModeSelectedIdOverride, modePermissionMode, preflightAcpSessionModeOptions]);

    const sessionModeChipControl = React.useMemo<SessionAuthoringSessionModeChipControl | null>(() => {
        if (!canChangeSessionMode) return null;
        if (sessionModePickerControl) {
            const clearOption = sessionModePickerControl.isExplicitOverride ? undefined
                : getSessionModePickerOptions(sessionModePickerControl.options, agentId, modePermissionMode).find((option) =>
                    resolveRequestedSessionModeIdForMetadata(sessionModePickerControl, option.id) === '');
            return {
                options: sessionModePickerControl.options,
                selectedId: (
                    clearOption?.id
                    ?? sessionModePickerControl.requestedModeId
                    ?? sessionModePickerControl.effectiveModeId
                ),
                label: sessionModePickerControl.effectiveModeName,
                isPending: sessionModePickerControl.isPending,
            };
        }
        if (preflightAcpSessionModeOptions) {
            return {
                options: preflightAcpSessionModeOptions,
                selectedId: preflightAcpSessionModeEffective.id,
                label: preflightAcpSessionModeEffective.name,
                isPending: false,
            };
        }
        return null;
    }, [
        agentId,
        canChangeSessionMode,
        modePermissionMode,
        preflightAcpSessionModeEffective.id,
        preflightAcpSessionModeEffective.name,
        preflightAcpSessionModeOptions,
        sessionModePickerControl,
    ]);

    const sessionModePickerOptions = React.useMemo<ReadonlyArray<AgentInputChipPickerOption>>(() => {
        if (!sessionModeChipControl) return [];
        const options = getSessionModePickerOptions(sessionModeChipControl.options, agentId, modePermissionMode);
        const planModeId = getAgentSessionModeDescriptor(agentId)?.planModeId;
        const defaultOption = input.sessionId && input.sessionActive && areSameAgentRoutingIdentity(agentId, 'codex')
            && planModeId && sessionModePickerControl?.currentModeId === planModeId
            ? options.find((option) => option.id === 'default')
            : undefined;
        return options.map((option) => ({
            id: option.id,
            label: option.name,
            subtitle: defaultOption && option.id === planModeId
                ? t('agentInput.mode.codexPlanActive', { name: defaultOption.name })
                : option.description,
        }));
    }, [agentId, input.sessionActive, input.sessionId, modePermissionMode, sessionModeChipControl, sessionModePickerControl]);

    const showModeDiscovery = canChangeSessionMode && input.canDiscoverSessionModes === true;
    const shouldRenderSessionModeChip = React.useMemo(() => {
        return shouldRenderChipForOptions({
            optionCount: sessionModePickerOptions.length,
            showWhenNoOptions: false,
            showWhenSingleOption: showModeDiscovery,
        });
    }, [sessionModePickerOptions.length, showModeDiscovery]);

    const sessionModeChipPresentation = React.useMemo(() => {
        return sessionModeChipControl ? resolveSessionModeChipPresentation(sessionModeChipControl) : null;
    }, [sessionModeChipControl]);

    const sessionModeChipInteraction = React.useMemo(() => {
        if (!sessionModeChipControl) return null;
        const selectableOptionIds = sessionModePickerOptions.map((option) => option.id);
        if (showModeDiscovery) return { kind: 'picker' as const, selectableOptionIds };
        return resolveChipOptionInteraction({
            currentOptionId: sessionModeChipControl.selectedId,
            selectableOptionIds,
        });
    }, [sessionModeChipControl, sessionModePickerOptions, showModeDiscovery]);

    const selectedModelForControls = React.useMemo(() => {
        const modelId = effectiveModelPolicy.selectedModelId;
        const offered = findModelOptionForEffectiveModelId(modelOptions, modelId);
        if (offered?.modelOptions?.length || input.sessionActive !== true) return offered;
        return readObservedSessionModelOption(agentId, composerOptionsInput, modelId) ?? offered;
    }, [agentId, composerOptionsInput, effectiveModelPolicy.selectedModelId, input.sessionActive, modelOptions]);

    const acpConfigOptionControls = React.useMemo(() => {
        if (!canChangeConfigOption) return null;
        const modelDescriptors = selectedModelForControls?.modelOptions?.length && !modelOptions.includes(selectedModelForControls)
            ? [...modelOptions, selectedModelForControls]
            : modelOptions;
        if (acpConfigOptionsOverride) {
            return computeAcpConfigOptionControlsFromOverride({
                agentId,
                configOptions: acpConfigOptionsOverride,
                overrides: acpConfigOptionOverridesOverride?.overrides ?? null,
                hideModelOption: canChangeModel && modelOptions.length > 0,
                modelConfigOptionId: input.acpModelConfigOptionIdOverride,
                modelDescriptors,
            });
        }
        return computeAcpConfigOptionControls({ agentId, metadata, modelDescriptors });
    }, [
        acpConfigOptionOverridesOverride,
        acpConfigOptionsOverride,
        agentId,
        canChangeConfigOption,
        canChangeModel,
        input.acpModelConfigOptionIdOverride,
        modelOptions,
        metadata,
        selectedModelForControls,
    ]);

    const runningDefaultModelId = effectiveModelPolicy.selectedModelId === 'default'
        && effectiveModelPolicy.appliedModelStatus === 'running'
        ? effectiveModelPolicy.appliedModelId
        : null;

    const selectedModelOptionControls = React.useMemo(() => {
        const configOptions = runningDefaultModelId
            ? readObservedSessionModelOption(agentId, composerOptionsInput, runningDefaultModelId)?.modelOptions
            : selectedModelForControls?.modelOptions;
        const baseControls = canChangeConfigOption && configOptions?.length
            ? [...(computeAcpConfigOptionControlsFromOverride({
                agentId,
                configOptions,
                modelScope: {
                    modelId: runningDefaultModelId ?? effectiveModelPolicy.selectedModelId,
                    activeMetadata: input.sessionActive === true ? composerOptionsInput : undefined,
                },
                overrides: acpConfigOptionOverridesOverride?.overrides ?? resolveSessionConfigOptionOverridesFromMetadata({
                    metadata: composerOptionsInput, configOptions,
                }),
            }) ?? [])]
            : [];
        const extendedContextControl = canChangeModel
            ? buildExtendedContextModelControl({
                model: selectedModelForControls,
                effectiveModelId: effectiveModelPolicy.selectedModelId,
            })
            : null;
        if (extendedContextControl) baseControls.push(extendedContextControl);
        return baseControls.length > 0 ? baseControls : null;
    }, [
        acpConfigOptionOverridesOverride,
        agentId,
        canChangeConfigOption,
        canChangeModel,
        effectiveModelPolicy.selectedModelId,
        input.sessionActive,
        runningDefaultModelId,
        selectedModelForControls,
        composerOptionsInput,
    ]);

    const selectedEffortLabel = React.useMemo(() => {
        const control = [...(selectedModelOptionControls ?? []), ...(acpConfigOptionControls ?? [])]
            .find(candidate => candidate.option.id === PROVIDER_REASONING_EFFORT_OPTION_ID);
        if (control?.requestedValue === undefined || control.disabled === true) return null;
        const selectedRef = readSessionModelSelectionV2FromMetadata(composerOptionsInput)?.ref;
        // The picker shows the Session's intent for source-backed models. The Agent's
        // catalog can still carry a default in the model's current option value.
        const hasSourceBoundSelection = selectedRef?.modelId === effectiveModelPolicy.selectedModelId
            && isSessionModelRefSourceBound(selectedRef);
        const shownValue = input.sessionActive === true && !hasSourceBoundSelection
            ? control.option.currentValue
            : control.effectiveValue;
        const choices = control.option.groups?.flatMap(group => group.options) ?? control.option.options ?? [];
        return choices.find(choice => choice.value === shownValue)?.name ?? null;
    }, [acpConfigOptionControls, composerOptionsInput, effectiveModelPolicy.selectedModelId, input.sessionActive, selectedModelOptionControls]);

    return {
        modelOptions,
        permissionModeOptions,
        permissionModeOrder,
        permissionModeSelection,
        effectivePermissionPolicy,
        effectivePermissionLabel,
        permissionChipLabel,
        permissionFromNextMessageNote,
        effectiveModelPolicy,
        selectedModelLabel,
        appliedModelPresentation,
        modelApplyTiming,
        modelNotes,
        canEnterCustomModel,
        shouldShowModelOptionDescriptions,
        selectedModelForControls,
        // CLI default uses the observed controls for its label, while editing follows the selection.
        selectedModelOptionControls: runningDefaultModelId ? null : selectedModelOptionControls,
        selectedEffortLabel,
        acpConfigOptionControls,
        sessionModeChipControl,
        sessionModePickerOptions,
        shouldRenderSessionModeChip,
        sessionModeChipPresentation,
        sessionModeChipInteraction,
    };
}
