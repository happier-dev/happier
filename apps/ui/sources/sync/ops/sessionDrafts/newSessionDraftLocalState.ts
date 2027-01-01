import { SessionRecordRefV1Schema } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { ReviewTaskHandoverBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundAddressV1';
import type {
    NewSessionComposerAttachmentSeedV1,
    NewSessionDraft,
} from '@/sync/domains/state/persistence';
import { PluginUiNewSessionActionDefaultV1Schema, PluginUiNewSessionSeedOriginV1Schema } from '@happier-dev/protocol/plugins/ui';
import { SessionSpaceMembershipTargetV1Schema } from '@happier-dev/protocol/actions';
import { readSessionInstructionsAuthoringDraft } from '@/sync/domains/state/sessionInstructionsDraft';
import { nullable } from 'zod/mini';
import { ManagedMachineAcquisitionDraftSchema, ManagedMachineSelectionDraftSchema } from '@/sync/domains/state/newSessionManagedMachineDraft';

/**
 * A host-created, draft-addressed attachment request waiting for the mounted
 * Composer projection to admit it. This is local custody, not a synchronized
 * Composer attachment: the mounted Composer mints the canonical attachment
 * record and clears the request after that transaction succeeds.
 */
export type NewSessionDraftLocalState = Readonly<Pick<NewSessionDraft,
    | 'intro'
    | 'botTemplate'
    | 'openedSetup'
    | 'instructionsDraft'
    | 'isolationOverride'
    | 'entryIntent'
    | 'selectedSecretId'
    | 'selectedSecretIdByProfileIdByEnvVarName'
    | 'sessionOnlySecretValueEncByProfileIdByEnvVarName'
    | 'sessionConfigOptionOverrides'
    | 'backendNewSessionOptionStateByTargetKey'
    | 'windowsRemoteSessionLaunchModeOverride'
    | 'placementExplicit'
    | 'permissionModeExplicit'
    | 'placementCandidates'
    | 'placementProjectQuery'
    | 'teamCredentialBindings'
    | 'composerAttachmentSeeds'
    | 'reviewHandover'
    | 'recordAssociation'
    | 'authoringOrigin'
    | 'actionDefault'
    | 'postCreateAction'
    | 'workSuggestion'
    | 'creationReview'
    | 'taskComposer'
    | 'spaceMembership'
    | 'managedMachineSelection'
    | 'managedMachineAcquisition'
    | 'targetServerId'
> & { pendingAutomationId?: string }>;

/** Device-local New Session choices that must not enter the synchronized document. */
export function buildNewSessionDraftLocalState(draft: NewSessionDraft): NewSessionDraftLocalState {
    const automation = draft.automationDraft;
    return {
        ...(automation?.enabled && automation.creationMode === 'composer' && automation.pendingAutomationId
            ? { pendingAutomationId: automation.pendingAutomationId } : {}),
        ...(draft.intro === undefined ? {} : { intro: draft.intro }),
        ...(draft.openedSetup === undefined ? {} : { openedSetup: draft.openedSetup }),
        ...(draft.isolationOverride === undefined ? {} : { isolationOverride: draft.isolationOverride }),
        ...(draft.placementExplicit === true ? { placementExplicit: true } : {}),
        ...(draft.permissionModeExplicit === true ? { permissionModeExplicit: true } : {}),
        ...(draft.instructionsDraft === undefined ? {} : { instructionsDraft: readSessionInstructionsAuthoringDraft(draft.instructionsDraft) }),
        entryIntent: draft.automationDraft?.enabled && draft.automationDraft.creationMode === 'composer'
            ? 'composer'
            : draft.entryIntent === 'composer' ? 'session' : draft.entryIntent ?? null,
        selectedSecretId: draft.selectedSecretId ?? null,
        selectedSecretIdByProfileIdByEnvVarName: draft.selectedSecretIdByProfileIdByEnvVarName ?? null,
        sessionOnlySecretValueEncByProfileIdByEnvVarName: draft.sessionOnlySecretValueEncByProfileIdByEnvVarName ?? null,
        sessionConfigOptionOverrides: draft.sessionConfigOptionOverrides ?? null,
        backendNewSessionOptionStateByTargetKey:
            draft.backendNewSessionOptionStateByTargetKey
            ?? draft.agentNewSessionOptionStateByAgentId
            ?? null,
        windowsRemoteSessionLaunchModeOverride: draft.windowsRemoteSessionLaunchModeOverride ?? null,
        ...(draft.managedMachineSelection === undefined ? {} : {
            managedMachineSelection: nullable(ManagedMachineSelectionDraftSchema).parse(draft.managedMachineSelection),
        }),
        ...(draft.managedMachineAcquisition === undefined ? {} : {
            managedMachineAcquisition: nullable(ManagedMachineAcquisitionDraftSchema).parse(draft.managedMachineAcquisition),
        }),
        ...(draft.managedMachineSelection === undefined && draft.managedMachineAcquisition === undefined ? {} : {
            // The local profile routing id is distinct from selection.homeId.
            targetServerId: draft.targetServerId ?? null,
        }),
        ...(draft.placementCandidates === undefined ? {} : { placementCandidates: draft.placementCandidates }),
        ...(draft.placementProjectQuery === undefined ? {} : { placementProjectQuery: draft.placementProjectQuery }),
        ...(draft.teamCredentialBindings === undefined ? {} : { teamCredentialBindings: draft.teamCredentialBindings }),
        ...(draft.composerAttachmentSeeds === undefined ? {} : { composerAttachmentSeeds: draft.composerAttachmentSeeds }),
        ...(draft.actionDefault === undefined ? {} : {
            actionDefault: PluginUiNewSessionActionDefaultV1Schema.parse(draft.actionDefault),
        }),
        ...(draft.postCreateAction === undefined ? {} : { postCreateAction: draft.postCreateAction }),
        ...(draft.workSuggestion === undefined ? {} : { workSuggestion: draft.workSuggestion }),
        ...(draft.creationReview === undefined ? {} : { creationReview: draft.creationReview }),
        ...(draft.taskComposer === true ? { taskComposer: true } : {}),
        ...(draft.reviewHandover === undefined ? {} : {
            reviewHandover: ReviewTaskHandoverBindingV1Schema.parse(draft.reviewHandover),
        }),
        ...(draft.recordAssociation === undefined ? {} : {
            recordAssociation: SessionRecordRefV1Schema.parse(draft.recordAssociation),
        }),
        ...(draft.authoringOrigin === undefined ? {} : {
            authoringOrigin: PluginUiNewSessionSeedOriginV1Schema.parse(draft.authoringOrigin),
        }),
        ...(draft.spaceMembership === undefined ? {} : {
            spaceMembership: nullable(SessionSpaceMembershipTargetV1Schema).parse(draft.spaceMembership),
        }),
    };
}
