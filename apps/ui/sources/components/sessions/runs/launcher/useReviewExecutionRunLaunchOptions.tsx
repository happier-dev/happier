import * as React from 'react';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { SecretReferenceOverlayV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import type { PluginUiSelectActionInputHostActionV1, PluginUiSelectActionInputResultV1 } from '@happier-dev/protocol/plugins/ui';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHomeAiLaunchProfiles } from '@/sync/store/useAiLaunchProfiles';
import { retainDeep } from '@/sync/domains/state/structuralSharing';

import { ExecutionRunSecretReferenceOverlayField, readExecutionRunSecretRequirements, resolveExecutionRunSessionLaunchProfile, type ExecutionRunSecretReferenceOverlayState } from './ExecutionRunSecretReferenceOverlayField';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import type { useExecutionRunLaunchContext } from './useExecutionRunLaunchContext';
import { useExecutionRunTeamCredentialModel } from './useExecutionRunTeamCredentialModel';
import { useReviewLauncherEngineConfiguration } from './reviewLauncherSelection';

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

/** The launcher's Team credential and Secret controls, scoped to its exact Home and Agent. */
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
    const controls = readExecutionRunSecretRequirements(profile).length === 0 ? null :
        <ExecutionRunSecretReferenceOverlayField profile={profile} machineId={machineId} serverId={params.serverId}
            accountScope={accountBinding?.scope ?? null} defaultBindings={defaultSecretBindings}
            personalSecrets={settings.secrets} sharedEnabled={sharedSecrets} editable={!params.busy}
            initialOverlay={initialSecretOverlay} onChange={onSecretChange} />;
    return { controls, teamCredential, secretState: controls ? secretState : NO_SECRETS_ASKED };
}
