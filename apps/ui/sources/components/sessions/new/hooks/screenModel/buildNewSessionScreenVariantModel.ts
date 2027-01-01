import type { NewSessionTemporaryComputerLaunch } from '../../components/NewSessionLaunchSurface';

import type { NewSessionSimplePanelProps } from '@/components/sessions/new/components/NewSessionSimplePanel';
import type {
    NewSessionWizardAgentProps,
    NewSessionWizardFooterProps,
    NewSessionWizardLayoutProps,
    NewSessionWizardMachineProps,
    NewSessionWizardProfilesProps,
    NewSessionWizardProps,
} from '@/components/sessions/new/components/NewSessionWizard';
import type { NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';
import type {
    NewSessionScreenModel,
    NewSessionSimpleScreenProps,
    NewSessionManagedMachineDraftModel,
    NewSessionBotCreationModel,
    NewSessionInstructionsCreationModel,
} from '@/components/sessions/new/hooks/newSessionScreenModelTypes';
import { presentNewSessionManagedRun } from './newSessionManagedRun';
import { buildSessionIsolationProgressBadge } from './sessionIsolationProgressBadge';
import { buildSessionAuthoringCredentialOperands } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { credentialShareApprovalLabel, teamModelPayerLabel } from '@/sync/domains/teams/teamCredentialSharerPresentation';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveCapturedTeamCredentialApprovalSources } from '@happier-dev/protocol/actions/specs/teamCredentialApproval';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';

export function buildNewSessionScreenVariantModel(params: Readonly<{
    useEnhancedSessionWizard: boolean;
    spaceMembership?: NewSessionScreenModel['spaceMembership'];
    setSpaceMembership?: NewSessionScreenModel['setSpaceMembership'];
    sessionIsolation?: NewSessionScreenModel['sessionIsolation'];
    requesterIsolation?: NewSessionScreenModel['requesterIsolation'];
    creationReview?: Readonly<{
        draft: Parameters<typeof buildSessionAuthoringCredentialOperands>[0];
        serverId: string | null;
        teamCredentialPresentation?: ActionExecutorContext['teamCredentialPresentation'];
        /** What an inherited Team model does to the Session; a chosen one said it in the picker. */
        inheritedConsequence?: string | null;
    }>;
    popoverBoundaryRef: NewSessionSimplePanelProps['popoverBoundaryRef'];
    /** A Session that continues another says what comes along. */
    carriedOver?: string | null;
    temporaryComputerLaunch?: NewSessionTemporaryComputerLaunch;
    managedMachineDraft?: NewSessionManagedMachineDraftModel;
    botCreation?: NewSessionBotCreationModel;
    instructionsCreation?: NewSessionInstructionsCreationModel;
    simplePanelProps: NewSessionSimplePanelProps;
    checkoutCreationDraft: NewSessionCheckoutCreationDraft | null;
    setCheckoutCreationDraft: React.Dispatch<React.SetStateAction<NewSessionCheckoutCreationDraft | null>>;
    wizardLayoutProps: NewSessionWizardLayoutProps;
    wizardSectionPresentation?: NewSessionWizardProps['sectionPresentation'];
    wizardUseColumnLayout?: NewSessionWizardProps['useColumnLayout'];
    wizardProfilesProps: NewSessionWizardProfilesProps;
    wizardAgentProps: NewSessionWizardAgentProps;
    wizardMachineProps: NewSessionWizardMachineProps;
    wizardFooterProps: NewSessionWizardFooterProps;
}>): NewSessionScreenModel {
    const actionArgs = params.creationReview ? buildSessionAuthoringCredentialOperands(params.creationReview.draft) : null;
    const selectedSources = params.creationReview ? resolveCapturedTeamCredentialApprovalSources({
        selection: getActionSpec('session.spawn_new').approvalPresentation?.teamCredentialSources?.(actionArgs),
        context: { serverId: params.creationReview.serverId, teamCredentialPresentation: params.creationReview.teamCredentialPresentation },
    }) : [];
    const modelResourceId = actionArgs?.teamCredentialBindings?.find(({ slot }) => slot.kind === 'provider_model')?.resourceId;
    // The signed and inline Start reviews describe the same selected sources; here the model's also says who pays.
    const creationReviewSummary = [params.carriedOver, ...selectedSources.map((source) => source.resourceId === modelResourceId ? teamModelPayerLabel(source) : credentialShareApprovalLabel(source)), params.creationReview?.inheritedConsequence]
        .filter(Boolean).join(' ') || null;
    // A created machine and a policy sandbox are different starts; at most one reports progress for this Send. A one-off
    // the draft creates stands above the composer (owner ruling 2026-12-05); a sandbox start keeps its composer badge.
    const managedRun = presentNewSessionManagedRun(params.managedMachineDraft);
    const managedProgressBadge = managedRun ? null : buildSessionIsolationProgressBadge(params.sessionIsolation);
    // A Bot is an ordinary composer and an ordinary first turn (lab `b-new`): never the wizard.
    if (!params.useEnhancedSessionWizard || params.botCreation) {
        const simpleProps: NewSessionSimpleScreenProps = {
            ...params.simplePanelProps,
            creationReviewSummary,
            managedMachineDraft: params.managedMachineDraft,
            managedRun,
            ...(managedProgressBadge ? { statusBadges: [...(params.simplePanelProps.statusBadges ?? []), managedProgressBadge] } : {}),
            checkoutCreationDraft: params.checkoutCreationDraft,
            setCheckoutCreationDraft: params.setCheckoutCreationDraft,
            // The composer draws the requester's folder hint with its launch notices.
            requesterIsolation: params.requesterIsolation,
            // The composer says under its chips what Send will do on the chosen Machine.
            sessionIsolation: params.sessionIsolation,
        };

        return {
            variant: 'simple',
            spaceMembership: params.spaceMembership,
            setSpaceMembership: params.setSpaceMembership,
            sessionIsolation: params.sessionIsolation,
            requesterIsolation: params.requesterIsolation,
            popoverBoundaryRef: params.popoverBoundaryRef,
            temporaryComputerLaunch: params.temporaryComputerLaunch,
            managedMachineDraft: params.managedMachineDraft,
            botCreation: params.botCreation,
            instructionsCreation: params.instructionsCreation,
            simpleProps,
        };
    }

    return {
        variant: 'wizard',
        spaceMembership: params.spaceMembership,
        setSpaceMembership: params.setSpaceMembership,
        sessionIsolation: params.sessionIsolation,
        requesterIsolation: params.requesterIsolation,
        popoverBoundaryRef: params.popoverBoundaryRef,
        temporaryComputerLaunch: params.temporaryComputerLaunch,
        managedMachineDraft: params.managedMachineDraft,
        botCreation: params.botCreation,
        instructionsCreation: params.instructionsCreation,
        wizardProps: {
            layout: params.wizardLayoutProps,
            sectionPresentation: params.wizardSectionPresentation,
            useColumnLayout: params.wizardUseColumnLayout,
            profiles: params.wizardProfilesProps,
            agent: params.wizardAgentProps,
            machine: params.wizardMachineProps,
            // The wizard draws the requester's folder hint with its launch notices, as the composer does.
            footer: {
                ...params.wizardFooterProps,
                textOnlyReason: params.sessionIsolation?.agentEnvironment?.textOnlyReason,
                hostedByHome: params.sessionIsolation?.hostedByHome,
                homePictureLimits: params.sessionIsolation?.homePictureLimits,
                creationReviewSummary,
                requesterIsolation: params.requesterIsolation,
                sessionIsolation: params.sessionIsolation,
                managedRun,
                ...(managedProgressBadge ? { statusBadges: [...(params.wizardFooterProps.statusBadges ?? []), managedProgressBadge] } : {}),
            },
        },
    };
}
