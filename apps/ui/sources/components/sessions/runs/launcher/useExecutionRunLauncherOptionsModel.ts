import { buildBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/model-selection';
import { isNativeAutomaticModelSelectionInputV1 } from '@happier-dev/protocol/providers/selection/v1';
import { isSessionModelRefSourceBound, PersonalSessionModelRefSchema } from '@happier-dev/protocol/providers/selection/v2';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { backendTargetKeysMatch } from '@/agents/backendCatalog/backendTargetKeyV2';
import type { resolveSessionRoutePresentation } from '@/providers/session/resolveSessionRoutePresentation';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { PluginSourceCustodyV1Schema, pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { resolveEffectiveInputFields as resolveEffectiveActionInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import * as React from 'react';

import type { MergedBackendProjectionEntry, MergedProviderProjectionEntry } from '@/agents/backendCatalog/mergedProjectionTypes';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import type { ActionFieldOption } from '@/components/sessions/actions/ActionInputFields';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { getValueAtPath, setValueAtTopLevelPatch } from '@/components/sessions/actions/ActionInputFields';
import type { MachineCapabilitiesCacheState } from '@/hooks/server/useMachineCapabilitiesCache';
import { getPermissionModeOptionsForAuthoring } from '@/sync/domains/permissions/permissionModeOptions';
import { extractExecutionRunProfilesFromMachineCapabilitiesState } from '@/sync/domains/executionRuns/extractExecutionRunsBackendsFromMachineCapabilities';
import type { ExecutionRunsBackendSnapshotEntry } from '@/sync/domains/reviews/reviewEngineCatalog';
import { normalizeActionInputPatch } from '@/sync/domains/actions/normalizeActionInputPatch';
import { localizeBuiltinInputFieldTitles } from '@/text/builtinInputPrompts';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { resolveExecutionRunActionAllowedPermissionModes } from '@/sync/domains/actions/resolveExecutionRunActionAllowedPermissionModes';
import { resolveExecutionRunActionDefaultPermissionMode } from '@/sync/domains/actions/resolveExecutionRunActionDefaultPermissionMode';
import { toExecutionRunActionPermissionMode } from '@/sync/domains/actions/executionRunActionPermissionMode';

import { resolveExecutionRunLauncherActionId, resolveExecutionRunTargetFieldPath, type ExecutionRunIntent } from './executionRunLauncherModel';
import { isFreshExecutionRunBackendChoice, resolveExecutionRunLauncherBackendChoices, resolveInitialExecutionRunBackendTargetKey } from './resolveExecutionRunLauncherBackendChoices';
import { doesExecutionRunProfileMatchSelectedBackends, resolveExecutionRunLauncherProfileChoices } from './resolveExecutionRunLauncherProfileChoices';
import { resolveExecutionRunPermissionAgentId } from './resolveExecutionRunPermissionAgentId';
import { readReviewLauncherReviewers, readReviewLauncherEngineIds, selectReviewLauncherEngines, useReviewLauncherEngineConfiguration } from './reviewLauncherSelection';
import { clearExecutionRunChildSelection } from './executionRunChildChoice';
import { followExecutionRunCrewRowSetup, readExecutionRunCrewRowId } from './executionRunCrewRow';

export function useExecutionRunLauncherOptionsModel(rawParams: Readonly<{
    sessionId: string | null;
    intent: ExecutionRunIntent;
    actionInput: Record<string, unknown>;
    setActionInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
    /** Picker edits persist; catalog normalization stays read-only on mount. */
    setUserActionInput?: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
    singleTarget?: boolean;
    enabledAgentIds: readonly string[];
    executionRunsBackends: Readonly<Record<string, ExecutionRunsBackendSnapshotEntry>> | null | undefined;
    reviewEngines?: readonly ReviewEngineListItem[];
    acpCatalogSnapshot?: AcpCatalogSnapshotV1;
    initialBackendTarget: PersistedBackendTargetRefV2 | null;
    /** Only the first choice of a start that inherits nothing from a Session; it never claims a parent's model or sign-in. */
    preferredAgentTargetKey?: string | null;
    fallbackAgentId: string | null;
    machineCapabilitiesState: MachineCapabilitiesCacheState;
    mergedBackendProjectionById?: Readonly<Record<string, MergedBackendProjectionEntry>> | null;
    mergedProviderProjectionById?: Readonly<Record<string, MergedProviderProjectionEntry>> | null;
    /** The Machine's own Agent inventory, once it has answered. */
    machineAgents?: readonly MachineAgent[] | null;
    /** The person's own custom Agents come along with a start on this computer. */
    bringsOwnAgents?: boolean;
    /** Nobody has read this sleeping computer yet, and the start wakes it. */
    startsUnreadMachine?: boolean;
    /** Agents the person switched off. */
    backendEnabledByTargetKey?: Readonly<Record<string, boolean>> | null;
    /** Applied parent selection for draft presentation only; host admission still resolves omission. */
    inheritedModelSelection?: ProviderBoundModelRef | null;
    inheritedTeamCredentialModel?: TeamCredentialProviderModelSelectionV1 | null;
    inheritedRoutePresentation?: ReturnType<typeof resolveSessionRoutePresentation>;
    inheritedConnectedServicesSelection?: ConnectedServiceBindingsV2 | null;
}>) {
    const configuration = useReviewLauncherEngineConfiguration(rawParams.actionInput, rawParams.setActionInput, rawParams.intent === 'review');
    const userConfiguration = useReviewLauncherEngineConfiguration(rawParams.actionInput, rawParams.setUserActionInput ?? rawParams.setActionInput, rawParams.intent === 'review');
    const params = { ...rawParams, ...configuration, setUserActionInput: userConfiguration.setActionInput };
    const actionId = resolveExecutionRunLauncherActionId(params.intent);
    const catalogReady = params.intent === 'review' || params.acpCatalogSnapshot?.status === 'ready';
    // Only configured Agents depend on this catalog. Built-in and installed
    // Agent choices retain their own machine projection while it refreshes.
    const backendChoices = React.useMemo(() => resolveExecutionRunLauncherBackendChoices({
        enabledAgentIds: params.enabledAgentIds,
        executionRunsBackends: params.executionRunsBackends,
        reviewEngines: params.reviewEngines,
        acpCatalogSnapshot: params.acpCatalogSnapshot,
        intent: params.intent,
        mergedBackendProjectionById: params.mergedBackendProjectionById ?? null,
        mergedProviderProjectionById: params.mergedProviderProjectionById ?? null,
        machineAgents: params.machineAgents ?? null,
        bringsOwnAgents: params.bringsOwnAgents,
        startsUnreadMachine: params.startsUnreadMachine,
        backendEnabledByTargetKey: params.backendEnabledByTargetKey,
    }), [
        params.acpCatalogSnapshot,
        params.enabledAgentIds,
        params.executionRunsBackends,
        params.reviewEngines,
        params.intent,
        params.machineAgents,
        params.bringsOwnAgents,
        params.mergedBackendProjectionById,
        params.mergedProviderProjectionById,
        params.startsUnreadMachine,
        params.backendEnabledByTargetKey,
    ]);
    const profiles = React.useMemo(
        () => extractExecutionRunProfilesFromMachineCapabilitiesState(params.machineCapabilitiesState),
        [params.machineCapabilitiesState],
    );
    const profileChoices = React.useMemo(() => resolveExecutionRunLauncherProfileChoices({
        intent: params.intent,
        profiles,
        backendChoices,
    }), [backendChoices, params.intent, profiles]);
    const actionSpec = React.useMemo(() => getActionSpec(actionId), [actionId]);
    const language = usePreferredLanguage();
    const fields = React.useMemo(
        () => localizeBuiltinInputFieldTitles(
            resolveEffectiveActionInputFields(actionSpec, { sessionId: params.sessionId, ...params.actionInput }),
            language,
        ),
        [actionSpec, language, params.actionInput, params.sessionId],
    );
    const backendOptions = React.useMemo<readonly ActionFieldOption[]>(() => backendChoices.map((choice) => ({
        value: params.intent === 'review' ? choice.reviewEngineId ?? choice.backendId : choice.targetKey,
        label: choice.title,
        ...(choice.disabled ? { disabled: true as const } : {}),
    })), [backendChoices, params.intent]);
    const resolveFieldOptions = React.useCallback<ResolveSessionActionFieldOptions>((field): readonly ActionFieldOption[] => {
        const sourceId = typeof field.optionsSourceId === 'string' ? field.optionsSourceId : '';
        if (sourceId === 'review.engines.available' || sourceId === 'execution.backends.enabled') return backendOptions;
        return field.options ?? [];
    }, [backendOptions]);
    const targetFieldPath = resolveExecutionRunTargetFieldPath(params.intent);
    const targetField = fields.find((field) => field.path === targetFieldPath) ?? null;
    const selectedValues = React.useMemo(() => {
        if (params.intent === 'review') return readReviewLauncherEngineIds(params.actionInput);
        const raw = getValueAtPath(params.actionInput, targetFieldPath);
        return Array.isArray(raw) ? raw.map(String) : [];
    }, [params.actionInput, params.intent, targetFieldPath]);
    const selectedBackendChoices = React.useMemo(() => backendChoices.filter((choice) => (
        selectedValues.includes(choice.targetKey) || selectedValues.includes(choice.backendId)
        || (choice.reviewEngineId !== undefined && selectedValues.includes(choice.reviewEngineId))
    )), [backendChoices, selectedValues]);
    const selectedBackendChoice = (params.intent !== 'review' || selectedValues.length === 1) && selectedBackendChoices.length === 1 && selectedBackendChoices[0]?.disabled !== true
        ? selectedBackendChoices[0]!
        : null;
    const requestedProfileId = typeof params.actionInput.profileId === 'string' ? params.actionInput.profileId : '';
    const requestedProfileSourceCustody = PluginSourceCustodyV1Schema.safeParse(params.actionInput.profileSourceCustody);
    const selectedProfileChoice = requestedProfileSourceCustody.success
        ? profileChoices.find((choice) => choice.id === requestedProfileId
            && pluginSourceCustodyV1Equal(choice.sourceCustody, requestedProfileSourceCustody.data)) ?? null
        : null;
    const selectedProfileMatchesSelectedBackend = !selectedProfileChoice || doesExecutionRunProfileMatchSelectedBackends(
        selectedProfileChoice,
        selectedBackendChoices.map((choice) => choice.backendId),
    );
    const initialBackendTargetKey = React.useMemo(
        () => resolveInitialExecutionRunBackendTargetKey(params.initialBackendTarget, backendChoices),
        [backendChoices, params.initialBackendTarget],
    );
    // The Session's own Agent, shown while the Machine has not yet said whether it can run here.
    const initialBackendChoice = React.useMemo(
        () => params.initialBackendTarget
            ? backendChoices.find((choice) => backendTargetKeysMatch(choice.backendTarget, params.initialBackendTarget!)) ?? null
            : null,
        [backendChoices, params.initialBackendTarget],
    );
    // A crew's Subagent row brings its own Setup: no Agent, model or permission is filled in for the person.
    const startsCrewRow = readExecutionRunCrewRowId(params.intent, params.actionInput) !== null;
    // An unanswered Machine leaves every choice unavailable; that must not rewrite the person's
    // selection, which settles against the answer when it arrives.
    const machineAnswered = params.intent === 'review' ? params.reviewEngines !== undefined : params.executionRunsBackends != null || params.startsUnreadMachine === true;

    const withTargets = React.useCallback((previous: Record<string, unknown>, next: readonly string[], keepInitialChoice = false) => {
        const current = getValueAtPath(previous, targetFieldPath);
        const unchanged = Array.isArray(current) && current.length === next.length
            && current.every((value, index) => backendTargetKeysMatch(String(value), next[index]!));
        // Filling the first default keeps the model and route supplied with the draft.
        const firstDefault = keepInitialChoice && (!Array.isArray(current) || current.length === 0);
        const input = unchanged || firstDefault ? previous : clearExecutionRunChildSelection(previous);
        return { ...input, ...setValueAtTopLevelPatch(input, targetFieldPath, next) };
    }, [targetFieldPath]);

    React.useEffect(() => {
        if (!catalogReady || !machineAnswered) return;
        if (params.intent === 'review' && readReviewLauncherReviewers(params.actionInput).length > 0) return;
        const valueOf = (choice: typeof backendChoices[number]) => params.intent === 'review' ? choice.reviewEngineId ?? choice.backendId : choice.targetKey;
        // A saved choice that is not ready on the Machine stays chosen (it says why); defaults pick only fresh ones.
        const keptValues = backendChoices.filter((choice) => !choice.disabled).map(valueOf);
        const fresh = backendChoices.filter(isFreshExecutionRunBackendChoice);
        const preserved = selectedValues
            .filter((value) => keptValues.includes(value))
            .slice(0, params.singleTarget ? 1 : undefined);
        if (startsCrewRow && preserved.length === 0) {
            if (selectedValues.length > 0) params.setActionInput(followExecutionRunCrewRowSetup);
            return;
        }
        const initialChoice = initialBackendTargetKey
            ? fresh.find((choice) => choice.targetKey === initialBackendTargetKey)
            : params.preferredAgentTargetKey
            ? fresh.find((choice) => backendTargetKeysMatch(choice.targetKey, params.preferredAgentTargetKey!))
            : null;
        const preferred = initialChoice ? valueOf(initialChoice) : fresh[0] ? valueOf(fresh[0]) : undefined;
        const next = preserved.length > 0
            ? preserved
            : targetField?.requireExplicitSelection === true && !params.singleTarget
                ? []
                : preferred ? [preferred] : [];
        if (selectedValues.length === next.length && selectedValues.every((value, index) => value === next[index])) return;
        params.setActionInput(previous => params.intent === 'review' ? selectReviewLauncherEngines(previous, next, backendChoices)
            : withTargets(previous, next, true));
    }, [catalogReady, machineAnswered, backendChoices, initialBackendTargetKey, params.preferredAgentTargetKey, params.intent, params.setActionInput, params.singleTarget, selectedValues, startsCrewRow, targetField?.requireExplicitSelection, withTargets]);

    React.useEffect(() => {
        if (!catalogReady || !machineAnswered || !requestedProfileId) return;
        if (selectedProfileChoice && !selectedProfileChoice.disabled && selectedProfileMatchesSelectedBackend) return;
        params.setActionInput((previous) => {
            const next = { ...previous };
            delete next.profileId;
            delete next.profileSourceCustody;
            return next;
        });
    }, [catalogReady, machineAnswered, params.setActionInput, requestedProfileId, selectedProfileChoice, selectedProfileMatchesSelectedBackend]);

    // A model belongs to the Agent it was chosen for; choosing another Agent drops it.
    const draftModelSelection = React.useMemo(() => {
        const parsed = PersonalSessionModelRefSchema.safeParse(params.actionInput.modelSelection);
        return parsed.success ? parsed.data : null;
    }, [params.actionInput.modelSelection]);
    const draftModelAgentTargetKey = draftModelSelection?.agentTargetKey ?? null;
    const runner = params.intent === 'review' ? AgentExecutionTargetV1Schema.safeParse(params.actionInput.runnerAgentTarget) : null;
    const modelAgentTargetKey = runner?.success ? buildBackendTargetKeyV2(runner.data) : selectedBackendChoice?.targetKey;
    React.useEffect(() => {
        if (!draftModelAgentTargetKey) return;
        if (params.intent === 'review' && selectedValues.length !== 1) return;
        if (!modelAgentTargetKey || backendTargetKeysMatch(draftModelAgentTargetKey, modelAgentTargetKey)) return;
        rawParams.setActionInput(clearExecutionRunChildSelection);
    }, [draftModelAgentTargetKey, modelAgentTargetKey, params.intent, rawParams.setActionInput, selectedValues.length]);

    const permissionModeOptions = React.useMemo(() => {
        const agentId = resolveExecutionRunPermissionAgentId({ selectedBackendChoices, fallbackAgentId: params.fallbackAgentId });
        if (!agentId) return [];
        return getPermissionModeOptionsForAuthoring(agentId, true).map((option) => ({
            ...option,
            value: toExecutionRunActionPermissionMode(option.value),
        }));
    }, [params.fallbackAgentId, selectedBackendChoices]);
    const selectedPermissionMode = typeof params.actionInput.permissionMode === 'string' ? params.actionInput.permissionMode : '';
    const selectedNotifyParentOnCompletion = typeof params.actionInput.notifyParentOnCompletion === 'boolean'
        ? params.actionInput.notifyParentOnCompletion
        : undefined;
    const allowedPermissionModes = React.useMemo(() => resolveExecutionRunActionAllowedPermissionModes(actionId), [actionId]);
    const visiblePermissionModeOptions = React.useMemo(() => !allowedPermissionModes?.length
        ? permissionModeOptions
        : permissionModeOptions.filter((option) => allowedPermissionModes.some((mode) => mode === option.value)),
    [allowedPermissionModes, permissionModeOptions]);

    React.useEffect(() => {
        if (!allowedPermissionModes?.length || allowedPermissionModes.some((mode) => mode === selectedPermissionMode)) return;
        if (startsCrewRow && !selectedPermissionMode) return;
        const preferred = resolveExecutionRunActionDefaultPermissionMode(actionId);
        const next = preferred && allowedPermissionModes.includes(preferred) ? preferred : allowedPermissionModes[0];
        if (!next) return;
        params.setActionInput((previous) => ({ ...previous, ...setValueAtTopLevelPatch(previous, 'permissionMode', next) }));
    }, [actionId, allowedPermissionModes, params.setActionInput, selectedPermissionMode, startsCrewRow]);

    const onSelectBackend = React.useCallback((targetKey: string) => {
        const choice = backendChoices.find((candidate) => candidate.targetKey === targetKey);
        if (!choice || choice.disabled) return;
        const value = params.intent === 'review' ? choice.reviewEngineId ?? choice.backendId : choice.targetKey;
        (params.setUserActionInput ?? params.setActionInput)((previous) => {
            const currentRaw = getValueAtPath(previous, targetFieldPath);
            const current = params.intent === 'review' ? readReviewLauncherEngineIds(previous) : Array.isArray(currentRaw) ? currentRaw.map(String) : [];
            // A not-ready Agent can be let go of, never newly picked (its row opens setup instead).
            if (choice.setup && !current.includes(value)) return previous;
            const next = params.singleTarget
                ? [value]
                : current.includes(value)
                    ? current.filter((entry) => entry !== value)
                    : typeof targetField?.maxSelections === 'number' && current.length >= targetField.maxSelections
                        ? current
                        : [...current, value];
            return params.intent === 'review' ? selectReviewLauncherEngines(previous, next, backendChoices)
                : withTargets(previous, next);
        });
    }, [withTargets, backendChoices, params.intent, params.setActionInput, params.setUserActionInput, params.singleTarget, targetField?.maxSelections, targetFieldPath]);
    const onSelectProfile = React.useCallback((choice: (typeof profileChoices)[number]) => {
        if (!choice.compatibleAgentId) return;
        const backend = backendChoices.find((candidate) => candidate.backendId === choice.compatibleAgentId);
        if (!backend || !isFreshExecutionRunBackendChoice(backend)) return;
        const value = params.intent === 'review' ? backend.reviewEngineId ?? backend.backendId : backend.targetKey;
        (params.setUserActionInput ?? params.setActionInput)((previous) => ({
            ...(params.intent === 'review' ? { ...previous, ...selectReviewLauncherEngines(previous, [value], backendChoices) } : withTargets(previous, [value])),
            profileId: choice.id,
            profileSourceCustody: choice.sourceCustody,
        }));
    }, [withTargets, backendChoices, params.intent, params.setActionInput, params.setUserActionInput, profileChoices]);
    const onPatch = React.useCallback((patch: Record<string, unknown>) => {
        const normalized = normalizeActionInputPatch({ actionId, patch });
        (params.setUserActionInput ?? params.setActionInput)((previous) => ({ ...previous, ...normalized }));
    }, [actionId, params.setActionInput, params.setUserActionInput]);

    const targetMatchesParent = selectedBackendChoice !== null && params.initialBackendTarget !== null
        && backendTargetKeysMatch(selectedBackendChoice.targetKey, params.initialBackendTarget);
    const inheritsModel = params.actionInput.modelSelection === undefined
        && params.actionInput.modelId === undefined && params.actionInput.teamCredentialModel === undefined
        && targetMatchesParent;
    const hasOwnAccount = params.actionInput.connectedServices !== undefined
        || params.actionInput.connectedServicesByBackendTargetKey !== undefined
        || params.actionInput.connectedServicesDefaultServiceIds !== undefined;
    const inheritsAutomaticAccount = targetMatchesParent && draftModelSelection !== null
        && !isSessionModelRefSourceBound(draftModelSelection)
        && isNativeAutomaticModelSelectionInputV1(draftModelSelection);
    // Review targets are explicitly chosen; an empty default is a missing reviewer, not a
    // permission/scope failure. Send and the control that repairs it consume this one answer.
    // A crew row without a chosen Agent is complete: its own Setup names one.
    const targetRequirement = React.useMemo(() => (params.intent === 'review'
        ? readReviewLauncherReviewers(params.actionInput).length > 0 : selectedBackendChoice !== null || startsCrewRow && selectedValues.length === 0)
        ? null : { code: params.intent === 'review' ? 'reviewer_required' : 'agent_required', fieldPath: targetFieldPath },
    [params.intent, params.actionInput, selectedBackendChoice, selectedValues.length, startsCrewRow, targetFieldPath]);
    return {
        catalogReady,
        actionId,
        actionSpec,
        fields,
        backendChoices,
        initialBackendChoice,
        selectedBackendChoice,
        modelAgentTargetKey,
        targetRequirement,
        targetMatchesParent,
        draftModelSelection,
        inheritedDraftSelection: inheritsModel && !params.inheritedTeamCredentialModel ? params.inheritedModelSelection ?? null : null,
        inheritedDraftTeamCredentialModel: inheritsModel ? params.inheritedTeamCredentialModel ?? null : null,
        inheritedDraftRoutePresentation: inheritsModel && !hasOwnAccount ? params.inheritedRoutePresentation ?? null : null,
        inheritedDraftConnectedServicesSelection: !hasOwnAccount && (inheritsModel || inheritsAutomaticAccount)
            ? params.inheritedConnectedServicesSelection ?? null : null,
        selectedBackendTargetKeys: selectedBackendChoices.map((choice) => choice.targetKey),
        profileChoices,
        selectedProfileId: selectedProfileChoice?.id ?? '',
        selectedProfileChoice,
        selectedProfileMatchesSelectedBackend,
        selectedPermissionMode,
        selectedNotifyParentOnCompletion,
        visiblePermissionModeOptions,
        resolveFieldOptions,
        onSelectBackend,
        onSelectProfile,
        onPatch,
    };
}
