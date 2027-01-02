import { isFileEditorMutationActionId } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { localizeContributedApproval } from './contributedApprovalCopy';
import { isDiscussionTaskReturnApproval } from '@happier-dev/protocol/approvals/approvalRequestV1';
import * as React from 'react';
import { readPetImportConfirmationV1 } from '@happier-dev/protocol/pets/importActionV1';
import { ActionIdSchema, isWorkspaceSyncConflictResolveActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionOperationFailureV1 } from '@happier-dev/protocol/actions/operations/v1';
import { isProjectSetupTrustRequestV1, PROJECT_ACTION_INPUT_SCHEMAS_V1, readProjectSetupTrustRequestOperationV1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { canRequestApprovalPage, isSessionStartApprovalAfterPersonMessage, readPluginInstallApprovalPendingReview } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { resolveApprovalRequestApproveAdmission, resolveApprovalVisualPreview } from './approvalFieldValues';
import { resolveApprovalExecutor, type ApprovalExecutor, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { MACHINE_ADD_SSH_ACTION_IDS } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { readMachineAddSshRefusal } from '@/components/machines/add/machineAddSshTask';
import { getSystemTasksRunner } from '@/components/systemTasks/systemTasksRuntime';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { isComputerApprovalAction } from './computerApprovalModel';
import { isConfidentialSecretApprovalAction, readConfidentialActionInputsApproval, readConfidentialSecretApproval } from './confidentialSecretApprovalModel';
import { readResourceProposalApproval } from './resourceProposal/readResourceProposalApproval';
import { readPromptDocUpdateApproval } from './promptDocApprovalModel';
import { readCapabilityEnableApproval } from '@/components/sessions/capabilities/capabilityEnableApprovalModel';
import { isSessionStartForOwnAnswer } from './approvalRequesterLabels';
import { readExperimentStartApproval } from './useExperimentStartApprovalChoice';
import { readApprovalFileSource } from './approvalFileSource';
import { readApprovalAutomaticChecksDecision } from './approvalAutomaticChecksDecision';
import { describeDeploymentBackupConfigureDecision, readDeploymentReviewApproval } from './DeploymentReviewApprovalFacts';
import { readActionApprovalConfirmLabel, readActionApprovalSubject, readTeamSeatApprovalWithheld } from './actionApprovalPresentation';
import { useApprovalAccountSignInReading, useApprovalReferenceLookup } from './approvalReferenceReading';
import { useHelperQuestionApproval, type HelperQuestionApproval } from './useHelperQuestionApproval';
import { DocEditProposeResolvedInputV1Schema, type DocEditProposeResolvedInputV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';

/** Review reads protocol admission, executor availability and the retained setup fact used at decision time. */
export type ActionApprovalReviewAdmission = ReturnType<typeof resolveApprovalRequestApproveAdmission>
    | Readonly<{ status: 'unavailable'; reason: 'cannot_run'; cause: ApprovalUnavailableCause;
        presentation: ReturnType<typeof resolveApprovalRequestApproveAdmission>['presentation'] }>
    /** The request buys a seat whose price this app may not show. */
    | Readonly<{ status: 'unavailable'; reason: 'price_not_shown'; message: string;
        presentation: ReturnType<typeof resolveApprovalRequestApproveAdmission>['presentation'] }>
    /** The request connects over SSH, which this App can't do; another App may still approve it. */
    | Readonly<{ status: 'unavailable'; reason: 'ssh_unavailable'; message: string;
        presentation: ReturnType<typeof resolveApprovalRequestApproveAdmission>['presentation'] }>
    /** The request acts on something this review can't name (a device the person's own list can't confirm). */
    /** The App is still reading what the request acts on. The read settles, named or not, and Approve comes back. */
    | Readonly<{ status: 'unavailable'; reason: 'subject_resolving';
        presentation: ReturnType<typeof resolveApprovalRequestApproveAdmission>['presentation'] }>
    | Readonly<{ status: 'unavailable'; reason: 'subject_unnamed'; message: string;
        presentation: ReturnType<typeof resolveApprovalRequestApproveAdmission>['presentation'] }>;

type ApprovalUnavailableCause = Extract<ApprovalExecutor, { kind: 'unavailable' }>['reason']
    | 'project_setup_review_unavailable' | ActionOperationFailureV1['errorCode'];

/** The reason every review surface shows while the request cannot run. */
export function readApprovalCannotRunReason(admission: ActionApprovalReviewAdmission | null | undefined): string | null {
    if (admission?.status === 'unavailable' && admission.reason === 'live_invocation_unavailable') {
        return t('approvals.cannotRun');
    }
    // A request kept in the earlier format can't be approved; the card says so instead of a silent grey Approve.
    // Details that cannot be shown safely already say why on their own.
    if (admission?.status === 'unavailable' && admission.reason === 'legacy_request' && !admission.presentation.unrepresentable) {
        return t('approvals.cannotRunLegacy');
    }
    if (admission?.status === 'unavailable' && (admission.reason === 'subject_unnamed' || admission.reason === 'price_not_shown'
        || admission.reason === 'ssh_unavailable')) return admission.message;
    if (admission?.status !== 'unavailable' || admission.reason !== 'cannot_run') return null;
    if (admission.cause === 'project_setup_effect_changed') return t('projects.authoring.effectChanged');
    return admission.cause === 'missing_machine' ? t('approvals.cannotRunNoMachine') : t('approvals.cannotRun');
}

/** Why Approve is off, for every surface's button hint. A subject still being read says so and nothing else. */
export function readApprovalWithheldHint(admission: ActionApprovalReviewAdmission | null | undefined): string {
    return admission?.status === 'unavailable' && admission.reason === 'subject_resolving' ? t('common.loading')
        : readApprovalCannotRunReason(admission) ?? t('approvals.approveUnavailableHint');
}

export type ActionApprovalReview = Readonly<{
    admission: ActionApprovalReviewAdmission | null;
    confidentialAction: boolean;
    confidential: ReturnType<typeof readConfidentialSecretApproval>;
    /** Declared secret inputs the consuming Action is waiting for; chosen privately, never by plain Approve. */
    confidentialInputs: ReturnType<typeof readConfidentialActionInputsApproval>;
    capabilityEnable: ReturnType<typeof readCapabilityEnableApproval>;
    petImport: ReturnType<typeof readPetImportConfirmationV1>;
    promptDocUpdate: ReturnType<typeof readPromptDocUpdateApproval>;
    docEditProposal: DocEditProposeResolvedInputV1 | null;
    resourceProposal: ReturnType<typeof readResourceProposalApproval>;
    visualPreview: ReturnType<typeof resolveApprovalVisualPreview>;
    simple: boolean;
    /** The Action's declared button word ("Delete"); null leaves each surface its own default. */
    approveVerb: string | null;
    /** The experiment an agent proposes; Approve then opens the window that chooses how to try. */
    experiment: ReturnType<typeof readExperimentStartApproval>;
    /** Only an Action that declares it cannot be undone; never inferred from danger or policy. */
    irreversible: boolean;
    workspaceFileSource: ReturnType<typeof readApprovalFileSource>;
    /** An Agent answering its own helper's question, read where the helper runs; null while that can't be read. */
    helperQuestion: HelperQuestionApproval | null;
}>;

function readRetainedSetupRequest(request: ApprovalRequest | null) {
    if (!request || request.status !== 'open' || !isProjectSetupTrustRequestV1(request.actionId, request.actionArgs)) return null;
    const parsed = PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.prepare'].safeParse(request.actionArgs);
    return parsed.success ? parsed.data : null;
}

function resolveReviewApproveAdmission(request: ApprovalRequest, retainedOperation: ActionOperationProjection | null,
    unnamedSubject: string | null, subjectResolving: boolean): ActionApprovalReviewAdmission {
    const admission = resolveApprovalRequestApproveAdmission(request);
    if (admission.status !== 'available') return admission;
    if (unnamedSubject !== null) return { status: 'unavailable', reason: 'subject_unnamed', message: unnamedSubject, presentation: admission.presentation };
    const seatWithheld = readTeamSeatApprovalWithheld(request);
    if (seatWithheld !== null) return { status: 'unavailable', reason: 'price_not_shown', message: seatWithheld, presentation: admission.presentation };
    const sshRefusal = MACHINE_ADD_SSH_ACTION_IDS.some(id => id === request.actionId) ? readMachineAddSshRefusal(getSystemTasksRunner()) : null;
    if (sshRefusal !== null) return { status: 'unavailable', reason: 'ssh_unavailable', presentation: admission.presentation,
        message: t(sshRefusal === 'browser' ? 'approvals.cannotRunSshInBrowser' : 'approvals.cannotRun') };
    const executor = resolveApprovalExecutor(request);
    if (executor.kind === 'unavailable') return { status: 'unavailable', reason: 'cannot_run', cause: executor.reason, presentation: admission.presentation };
    const setup = readRetainedSetupRequest(request);
    if (setup) {
        const operation = retainedOperation && !retainedOperation.isUnavailableProjection
            ? readProjectSetupTrustRequestOperationV1(setup, { kind: 'found', operation: retainedOperation.snapshot })
            : null;
        if (operation?.state === 'failed' || !operation?.setupReview) return {
            status: 'unavailable', reason: 'cannot_run',
            cause: operation?.error?.errorCode ?? 'project_setup_review_unavailable',
            presentation: admission.presentation,
        };
    }
    return subjectResolving ? { status: 'unavailable', reason: 'subject_resolving', presentation: admission.presentation } : admission;
}

/**
 * Review consumes the existing retained-operation push; it never probes the target again. A device sign-out also reads
 * the person's own device list on `serverId` (the approval's Home): one it can't read keeps Approve off on every surface.
 * Any other subject the App looks up holds Approve only until that read settles.
 */
export function useActionApprovalReview(request: ApprovalRequest, serverId?: string | null): ActionApprovalReview;
export function useActionApprovalReview(request: ApprovalRequest | null, serverId?: string | null): ActionApprovalReview | null;
export function useActionApprovalReview(request: ApprovalRequest | null, serverId?: string | null): ActionApprovalReview | null {
    const language = usePreferredLanguage(request !== null);
    const subject = request?.status === 'open' ? readActionApprovalSubject(request) : undefined;
    const subjectServerId = serverId ?? (request?.v === 2 ? request.executionOriginV1?.serverId : null) ?? null;
    const signInReading = useApprovalAccountSignInReading(subject?.kind === 'accountSignIn' ? subject : undefined, subjectServerId);
    const subjectResolving = useApprovalReferenceLookup(subject, subjectServerId).resolving;
    // Approve stays off until the person's list has named the device, not only once it has failed to.
    const unnamedSubject = signInReading?.withholdsApproval || signInReading?.resolving ? signInReading.text : null;
    const setup = React.useMemo(() => readRetainedSetupRequest(request), [request]);
    const retained = useActionOperation({
        serverId: setup ? resolveServerProfileScopeIdForIdentifier(setup.workspace.serverId) : null,
        operationId: setup?.heldOperationId ?? '',
    });
    const effectiveRetained = setup ? retained : null;
    const review = React.useMemo(
        () => (request ? readActionApprovalReview(request, effectiveRetained, unnamedSubject, subjectResolving) : null),
        [request, effectiveRetained, language, unnamedSubject, subjectResolving],
    );
    const helperQuestion = useHelperQuestionApproval(request, subjectServerId);
    return React.useMemo(() => review && helperQuestion
        // A question that is gone is no longer one quick Approve away.
        ? { ...review, helperQuestion, simple: review.simple && !helperQuestion.closed } : review, [helperQuestion, review]);
}

/** The doc-edit family reads one resolved proposal for retained and immediate review. */
export function readApprovalDocEditProposal(request: Pick<ApprovalRequest, 'actionId' | 'actionArgs'>): DocEditProposeResolvedInputV1 | null {
    const parsed = request.actionId === 'doc.edit.propose' ? DocEditProposeResolvedInputV1Schema.safeParse(request.actionArgs) : null;
    return parsed?.success ? parsed.data : null;
}

/** Shared presentation only; the approval decision Action still owns execution admission. */
export function readActionApprovalReview(request: ApprovalRequest, retainedOperation: ActionOperationProjection | null = null,
    unnamedSubject: string | null = null, subjectResolving = false): ActionApprovalReview {
    const display = localizeContributedApproval(request);
    const admission = request.status === 'open' ? resolveReviewApproveAdmission(display, retainedOperation, unnamedSubject, subjectResolving) : null;
    const confidentialAction = isConfidentialSecretApprovalAction(request.actionId);
    const confidential = readConfidentialSecretApproval(request);
    const confidentialInputs = readConfidentialActionInputsApproval(request);
    const capabilityEnable = readCapabilityEnableApproval(request);
    const petImport = readPetImportConfirmationV1(request);
    const promptDocUpdate = readPromptDocUpdateApproval(request);
    const docEditProposal = readApprovalDocEditProposal(request);
    const resourceProposal = readResourceProposalApproval(request);
    const visualPreview = resolveApprovalVisualPreview(request);
    const experiment = readExperimentStartApproval(request);
    const actionId = ActionIdSchema.safeParse(request.actionId);
    const spec = actionId.success ? getActionSpec(actionId.data) : null;
    // Specialized review owns its picker, private entry, refreshed resource selection or visual.
    // A compact row cannot substitute an unchanged decision for one of those interactions.
    const requiresReview = isFileEditorMutationActionId(request.actionId) || confidentialAction || confidentialInputs !== null || isComputerApprovalAction(request.actionId)
        || capabilityEnable !== null || promptDocUpdate !== null || docEditProposal !== null || resourceProposal !== null
        // What a page may reach and do is read on the page before deciding.
        || canRequestApprovalPage(request.actionId, request.actionArgs)
        || visualPreview !== null || petImport !== null || request.handoffTargetReplacementApproval !== undefined
        || (request.v === 2 && readApprovalAutomaticChecksDecision(request.automaticChecks) !== null)
        // Text the Action declares must be read in full is decided on the page, never from a row that can't show it.
        || (spec?.approvalPresentation?.fullReviewInputPaths?.length ?? 0) > 0
        // Someone else's message made the Agent ask for this start: the page says so, a compact row or card can't.
        || isSessionStartApprovalAfterPersonMessage(request.actionId, request.v === 2 ? request.executionOriginV1 : undefined)
        // The command line shows none of it, so the App shows all of it before the answer.
        || isSessionStartForOwnAnswer(request)
        // A Task's result is posted only to readers the person was shown; every other Discussion draft goes as it stands.
        // A person may change how an experiment is tried; every other Workflow start is answered as it stands too.
        || (request.actionId === 'discussion.post' ? isDiscussionTaskReturnApproval(request)
            : request.actionId === 'workflow.run.start' ? experiment !== null : Boolean(spec?.approvalNarrowing))
        || Boolean(spec?.approvalInputCustody === 'live_only'
            || spec?.approvalResultCustody === 'live_only')
        || readPluginInstallApprovalPendingReview(request.preview) !== null
        // Remembering a Project's setup is a consequence the person reads on the page before deciding; a one-tap row hides it.
        || isProjectSetupTrustRequestV1(request.actionId, request.actionArgs)
        // A deploy's reviewed effect (Machine, services, risks, rollout) is read on the page before deciding.
        || readDeploymentReviewApproval(request) !== null
        // The comparison shows the reviewed versions and where Keep Both writes the alternatives.
        || isWorkspaceSyncConflictResolveActionIdV1(request.actionId)
        // A device sign-out is decided where the device is named from the person's own list, never by a one-tap row.
        || readActionApprovalSubject(request)?.kind === 'accountSignIn';
    // Where a request is decided never changes while its subject is being read, so a row's button can't turn into another.
    const simple = request.v === 2 && request.status === 'open'
        && (admission?.status === 'available' || admission?.reason === 'subject_resolving')
        && spec !== null && spec.inputSchema.safeParse(request.actionArgs).success && !requiresReview;
    return { admission, confidentialAction, confidential, confidentialInputs, capabilityEnable, petImport, promptDocUpdate, docEditProposal, resourceProposal,
        visualPreview, simple, workspaceFileSource: readApprovalFileSource(request),
        experiment, approveVerb: experiment ? t('experiments.chooseHow') : petImport ? t('settingsPets.store.add')
            : describeDeploymentBackupConfigureDecision(request.actionId, request.actionArgs)?.approve
            ?? (spec ? readActionApprovalConfirmLabel(spec.id, display.preview) : null),
        irreversible: spec?.irreversible === true, helperQuestion: null };
}
