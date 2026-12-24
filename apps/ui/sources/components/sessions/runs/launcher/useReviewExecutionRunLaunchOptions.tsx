import * as React from 'react';
import { PersonalSessionModelRefSchema } from '@happier-dev/protocol/providers/selection/v2';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { SecretReferenceOverlayV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import type { PluginUiSelectActionInputHostActionV1, PluginUiSelectActionInputResultV1 } from '@happier-dev/protocol/plugins/ui';

import type { SessionModelPickerProps } from '@/components/sessions/modelPicker/SessionModelPicker';
import { ExactModelChoicePicker } from '@/components/sessions/modelPicker/useExactModelChoice';
import { backendTargetKeysMatch } from '@/agents/backendCatalog/backendTargetKeyV2';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHomeAiLaunchProfiles } from '@/sync/store/useAiLaunchProfiles';
import { retainDeep } from '@/sync/domains/state/structuralSharing';

import { ExecutionRunSecretReferenceOverlayField, readExecutionRunSecretRequirements, resolveExecutionRunSessionLaunchProfile, type ExecutionRunSecretReferenceOverlayState } from './ExecutionRunSecretReferenceOverlayField';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import type { useExecutionRunLaunchContext } from './useExecutionRunLaunchContext';
import { useExecutionRunTeamCredentialModel } from './useExecutionRunTeamCredentialModel';
import { applyExecutionRunChildSelection, clearExecutionRunChildSelection, readExecutionRunOptionValues, setExecutionRunOptionValue } from './executionRunChildChoice';
import { useReviewLauncherEngineConfiguration } from './reviewLauncherSelection';
import { t } from '@/text';

export type ReviewInputSelectionProjection = Extract<PluginUiSelectActionInputHostActionV1, { action: 'review.start' }>['projection'];
export type ReviewInputSelection = Extract<PluginUiSelectActionInputResultV1, { kind: 'executionRunLaunch' | 'reviewComposition' }>;

/** Complete authoring settles before execution admission; the credential chooser retains its admission. */
export async function settleReviewInputSelection(params: Readonly<{
    launcher: ReturnType<typeof useExecutionRunLaunchContext>;
    draft: Record<string, unknown>;
    operationId: string;
    isCurrent: () => boolean;
    projection: ReviewInputSelectionProjection;
}>): Promise<ReviewInputSelection | null> {
    if (!params.isCurrent()) return null;
    const admitted = ReviewStartInputSchema.parse(params.launcher.prepareStartInput('review.start', params.draft));
    if (params.projection === 'composition') {
        return params.launcher.accountLifetime?.isCurrent() ? { kind: 'reviewComposition', input: admitted } : null;
    }
    const engines = admitted.reviewers.filter(reviewer => reviewer.kind === 'engine');
    const selected = engines.length === 1 ? { ...admitted, ...engines[0] } : admitted;
    await params.launcher.admitExactTarget({
        secretReferenceOverlay: selected.secretReferenceOverlay !== undefined,
        teamCredentialModel: selected.teamCredentialModel !== undefined,
    }, params.operationId);
    if (!params.isCurrent() || !params.launcher.accountLifetime?.isCurrent()) return null;
    return { kind: 'executionRunLaunch', input: {
        ...(selected.secretReferenceOverlay ? { secretReferenceOverlay: selected.secretReferenceOverlay } : {}),
        ...(selected.teamCredentialModel ? { teamCredentialModel: selected.teamCredentialModel } : {}),
        ...(selected.teamCredentialSessionBindingConsent ? { teamCredentialSessionBindingConsent: selected.teamCredentialSessionBindingConsent } : {}),
    } };
}

const NO_SECRETS_ASKED: ExecutionRunSecretReferenceOverlayState = { readiness: { ok: true } };

/** The review launcher's model and Secret controls, scoped to its exact Home and Agent. */
export function useReviewExecutionRunLaunchOptions(params: Readonly<{
    launcher: ReturnType<typeof useExecutionRunLaunchContext>;
    sessionId: string | null;
    serverId: string | null;
    backendChoices: readonly ExecutionRunLauncherBackendChoice[];
    selectedBackendChoice: ExecutionRunLauncherBackendChoice | null;
    actionInput: Record<string, unknown>;
    setActionInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
    inheritedSelection?: Parameters<typeof useExecutionRunTeamCredentialModel>[0]['inheritedSelection'];
    onSelectionChange?: () => void;
    busy: boolean;
    /** The plugin host's credential-only settlement cannot carry a personal model choice. */
    credentialSelectionOnly?: boolean;
}>) {
    const { launcher } = params;
    const { actionInput: launchInput, setActionInput: setLaunchInput } = useReviewLauncherEngineConfiguration(params.actionInput, params.setActionInput, Array.isArray(params.actionInput.reviewers));
    const { settings, session, accountBinding, machineId } = launcher;
    const [secretState, setSecretState] = React.useState(NO_SECRETS_ASKED);
    const sharedSecrets = useFeatureEnabled('teams', { scopeKind: 'spawn', serverId: params.serverId });
    const profiles = useHomeAiLaunchProfiles(accountBinding?.scope ?? null);
    const profile = React.useMemo(() => resolveExecutionRunSessionLaunchProfile(session?.metadata, profiles), [session?.metadata, profiles]);
    const defaultSecretBindings = profile?.secretBindings ?? null;
    const initialSecretOverlay = React.useMemo(() => {
        const parsed = SecretReferenceOverlayV1Schema.safeParse(launchInput.secretReferenceOverlay);
        return parsed.success ? parsed.data : undefined;
    }, [launchInput.secretReferenceOverlay]);
    const onSecretChange = React.useCallback((state: ExecutionRunSecretReferenceOverlayState) => {
        setSecretState(previous => retainDeep(previous, state));
        if (!profile || !state.readiness.ok) return;
        setLaunchInput(previous => {
            const next = { ...previous };
            if (state.overlay) next.secretReferenceOverlay = state.overlay;
            else delete next.secretReferenceOverlay;
            return retainDeep(previous, next);
        });
    }, [profile, setLaunchInput]);
    const chosenBackend = params.selectedBackendChoice;
    const teamCredential = useExecutionRunTeamCredentialModel({ sessionId: params.sessionId, serverId: params.serverId,
        machineId,
        selectedBackendChoice: chosenBackend, hasBackendChoices: params.backendChoices.length > 0, actionInput: launchInput,
        setActionInput: setLaunchInput, inheritedSelection: params.inheritedSelection, onSelectionChange: params.onSelectionChange });
    const selectedModel = React.useMemo(() => {
        const parsed = PersonalSessionModelRefSchema.safeParse(launchInput.modelSelection);
        return parsed.success ? parsed.data : null;
    }, [launchInput.modelSelection]);
    const inheritedModel = launcher.inheritedModelSelection;
    const connectedServices = React.useMemo(() => {
        if (launchInput.connectedServices == null) return launchInput.connectedServices;
        const parsed = ConnectedServiceBindingsV2Schema.safeParse(launchInput.connectedServices);
        return parsed.success ? parsed.data : undefined;
    }, [launchInput.connectedServices]);
    const displayedModel = selectedModel ?? (chosenBackend && inheritedModel
        && backendTargetKeysMatch(inheritedModel.agentTargetKey, chosenBackend.backendTarget) ? inheritedModel : null);
    const onSelectModel = React.useCallback<SessionModelPickerProps['onSelect']>((selection, binding) => {
        params.onSelectionChange?.();
        params.setActionInput(previous => selection
            ? applyExecutionRunChildSelection(previous, selection, binding) : clearExecutionRunChildSelection(previous));
    }, [params.onSelectionChange, params.setActionInput]);
    const inheritedOptionValues = !selectedModel && !teamCredential.selected && displayedModel ? launcher.inheritedOptionValues : undefined;
    const optionValues = React.useMemo(() => ({ ...inheritedOptionValues, ...readExecutionRunOptionValues(launchInput) }), [inheritedOptionValues, launchInput]);
    const onSelectOptionValue = React.useCallback((optionId: string, value: string) => {
        params.onSelectionChange?.();
        params.setActionInput(previous => setExecutionRunOptionValue(previous, optionId, value));
    }, [params.onSelectionChange, params.setActionInput]);
    // Native, Provider and Team offers share the exact Agent's existing catalog owner.
    const modelChoice = params.credentialSelectionOnly ? teamCredential.picker
        : chosenBackend ? <ExactModelChoicePicker agentTargetKey={chosenBackend.targetKey} agentId={chosenBackend.agentId}
            machineId={machineId} serverId={params.serverId} selected={displayedModel}
            includeProviderConnectedAccounts connectedServices={connectedServices}
            title={t('agentInput.model.title')} fallbackLabel={t('settingsAgents.defaultModelTitle')}
            clearOptionLabel={t('settingsAgents.defaultModelTitle')}
            teamModelChoice={teamCredential.pickerProps} showTitle={false} multiColumn={false} fillAvailableSpace={false}
            modelOptionOverrides={optionValues} onSelectOptionControlValue={onSelectOptionValue}
            onSelect={onSelectModel} /> : null;
    const controls = readExecutionRunSecretRequirements(profile).length === 0 ? null :
        <ExecutionRunSecretReferenceOverlayField profile={profile} machineId={machineId} serverId={params.serverId}
            accountScope={accountBinding?.scope ?? null} defaultBindings={defaultSecretBindings}
            personalSecrets={settings.secrets} sharedEnabled={sharedSecrets} editable={!params.busy}
            initialOverlay={initialSecretOverlay} onChange={onSecretChange} />;
    return { controls, modelChoice, teamCredential, secretState: controls ? secretState : NO_SECRETS_ASKED };
}
