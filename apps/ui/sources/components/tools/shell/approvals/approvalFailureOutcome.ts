import { DEPLOYMENT_RESTORE_AMCHECK_CREATE_DENIED_V1 } from '@happier-dev/deployments/contracts/v1';
import { isExecutionRunSendRefusalMessageV1 } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDeploymentConnectionPermissionRemedy, readDeploymentRefusalRecovery } from '@/components/projects/deployments/deploymentPresentation';
import { readDeploymentComputerNotShared } from '@/components/projects/deployments/deploymentActionOutcome';
import { readDeploymentFailureRecoveryText } from '@/components/projects/deployments/deploymentRecoveryText';
import { readActionFailurePresentationV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { ParsedApprovalArtifactBodyV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { isSessionSpawnNewActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DaemonLocalServiceLauncherStartResponseV1Schema,
    type LocalServiceEstablishmentFailureV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { DeploymentExecutionFailureDetailsV1Schema, DeploymentReviewConflictFailureDetailsV1Schema, DeploymentSourceAdmissionFailureV1Schema,
    DeploymentReceiptSettlementFailureDetailsV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { DeploymentDomainFailureDetailsV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainFailureV1';
import { DeploymentTeardownEnvironmentPartialDetailsV1Schema, DeploymentBackupFailureDetailsV1Schema,
    readDeploymentBackupMaintenanceFailureEvidenceV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTemplateInstantiationPartialV1Schema } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { DeploymentFailureRecoveryV1Schema, projectDeploymentFailureRecoveryV1,
    readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { isDeploymentActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentMissingRequiredSecretsV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { FiniteCommandFailureDetailsV1Schema, MachineSetupFailureDetailsV1Schema } from '@happier-dev/protocol/actions/operations/v1';

import { MachineAccessRefusalCodeV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { isMachineAccessApproval, type MachineAccessApprovalNames } from '@/components/approvals/machineAccessApproval';
import { presentMachineShareFailure } from '@/components/sharing/machines/machineShareFailure';
import { OpenProjectRefusalV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { describeMissingMachinePrograms } from '@/sync/domains/machines/agentIsolationUnavailableCopy';
import { describeMachineSetupStoppedCommand } from '@/components/machines/setup/machineSetupReasonText';
import { presentSessionStartupFailureCause } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { t } from '@/text';
import { readRejectedInputFields } from '@/utils/errors/actionFailureDetails';
import { resolveActionTitle } from '@/text/actionTitles';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { isWorkflowOperationErrorCode, WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy';
import { resolveMachineAvailabilityReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/idsV1';
import { resolveWorkspaceSyncErrorTranslationKey } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';
import { resolveActionExecutionFailureMessage, resolveTeardownPreviewUnavailableMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readSessionSpawnNewFailure, resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { resolveLocalServiceOutput, type LocalServiceOutputRecovery } from '@/sync/domains/local/services/serviceFailure';
import { registerDeclineReasonPresenter } from '@/components/sessions/transcript/userMessageDisplayText';
import { readProviderRefusalCodeV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { isApprovalDecisionStale, presentApprovalFailure, presentRecordedApprovalFailure, readSecondOpinionComputerRefusal } from './approvalFailurePresentation';
import { readConfidentialFillSettlement, resolveConfidentialFillOutcome } from '@/components/approvals/confidentialSecretApprovalModel';
import type { TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';

/** Both Action executions and durable operation failures carry these same diagnostic facts. */
export type ApprovalFailureDiagnostics = Pick<ActionExecuteFailure, 'error' | 'errorCode' | 'details' | 'failureCause' | 'effectAttempted' | 'requestId'>;

/** Whether the failure's own words add to its reason. A code doesn't, and a Provider refusal's sentence is that reason in English. */
function saysMoreThanItsReason(failure: ApprovalFailureDiagnostics): boolean {
    return failure.error !== failure.errorCode && !readProviderRefusalCodeV1(failure);
}

type ParsedFailureDetails = Readonly<{
    presentation: ReturnType<typeof readActionFailurePresentationV1>;
    finiteCommand: ReturnType<typeof FiniteCommandFailureDetailsV1Schema.safeParse> | null;
    machineSetup: ReturnType<typeof MachineSetupFailureDetailsV1Schema.safeParse> | null;
    projectOpen: ReturnType<typeof OpenProjectRefusalV1Schema.safeParse> | null;
    execution: ReturnType<typeof DeploymentExecutionFailureDetailsV1Schema.safeParse> | null;
    conflict: ReturnType<typeof DeploymentReviewConflictFailureDetailsV1Schema.safeParse> | null;
    domain: ReturnType<typeof DeploymentDomainFailureDetailsV1Schema.safeParse> | null;
    environmentRemoval: ReturnType<typeof DeploymentTeardownEnvironmentPartialDetailsV1Schema.safeParse> | null;
    backup: ReturnType<typeof DeploymentBackupFailureDetailsV1Schema.safeParse> | null;
    directSourceAdmission: ReturnType<typeof DeploymentSourceAdmissionFailureV1Schema.safeParse> | null;
    authoredRecovery: unknown;
}>;

function asDetailsRecord(details: unknown): Record<string, unknown> | null {
    return details !== null && typeof details === 'object' && !Array.isArray(details)
        ? details as Record<string, unknown>
        : null;
}

function parseFailureDetails(failure: ApprovalFailureDiagnostics, scope?: 'deployment'): ParsedFailureDetails {
    const presentation = readActionFailurePresentationV1(failure.errorCode, failure.details);
    if (presentation) {
        return {
            presentation,
            finiteCommand: null,
            machineSetup: null,
            projectOpen: null,
            execution: null,
            conflict: null,
            domain: null,
            environmentRemoval: null,
            backup: null,
            directSourceAdmission: null,
            authoredRecovery: null,
        };
    }
    const detailsRecord = asDetailsRecord(failure.details);
    if (!detailsRecord) {
        return {
            presentation: null,
            finiteCommand: null,
            machineSetup: null,
            projectOpen: null,
            execution: null,
            conflict: null,
            domain: null,
            environmentRemoval: null,
            backup: null,
            directSourceAdmission: null,
            authoredRecovery: null,
        };
    }
    const hasFailure = 'failure' in detailsRecord;
    const hasStep = 'step' in detailsRecord;
    const finiteCommand = ('phase' in detailsRecord || 'exitCode' in detailsRecord || 'signal' in detailsRecord || hasStep)
        ? FiniteCommandFailureDetailsV1Schema.safeParse(detailsRecord)
        : null;
    const machineSetup = hasFailure ? MachineSetupFailureDetailsV1Schema.safeParse(detailsRecord) : null;
    const projectOpen = ('code' in detailsRecord || 'reason' in detailsRecord || 'remediation' in detailsRecord)
        ? OpenProjectRefusalV1Schema.safeParse(detailsRecord)
        : null;
    const execution = hasFailure ? DeploymentExecutionFailureDetailsV1Schema.safeParse(detailsRecord) : null;
    const conflict = 'currentEnvironmentRevision' in detailsRecord
        ? DeploymentReviewConflictFailureDetailsV1Schema.safeParse(detailsRecord)
        : null;
    const domain = hasStep ? DeploymentDomainFailureDetailsV1Schema.safeParse(detailsRecord) : null;
    const environmentRemoval = hasStep ? DeploymentTeardownEnvironmentPartialDetailsV1Schema.safeParse(detailsRecord) : null;
    const backup = scope === 'deployment' && hasStep
        ? DeploymentBackupFailureDetailsV1Schema.safeParse(detailsRecord)
        : null;
    const receiptFailure = execution?.success ? execution.data.failure : null;
    const directSourceAdmission = ('reason' in detailsRecord || 'phase' in detailsRecord)
        ? DeploymentSourceAdmissionFailureV1Schema.safeParse(detailsRecord)
        : null;
    const sourceAdmission = directSourceAdmission?.success ? directSourceAdmission.data : receiptFailure?.sourceAdmission;

    let authoredRecovery: unknown = conflict?.success ? conflict.data
        : domain?.success ? domain.data
        : environmentRemoval?.success ? environmentRemoval.data
        : sourceAdmission
        ?? (backup?.success ? backup.data : undefined);
    if (authoredRecovery === undefined) {
        const genericRecovery = DeploymentFailureRecoveryV1Schema.safeParse(detailsRecord);
        if (genericRecovery.success) {
            authoredRecovery = genericRecovery.data;
        } else {
            const settlementRecovery = DeploymentReceiptSettlementFailureDetailsV1Schema.safeParse(detailsRecord);
            if (settlementRecovery.success) {
                authoredRecovery = settlementRecovery.data;
            } else {
                const partial = DeploymentTemplateInstantiationPartialV1Schema.safeParse(detailsRecord);
                authoredRecovery = partial.success ? partial.data : receiptFailure;
            }
        }
    }

    return {
        presentation: null,
        finiteCommand,
        machineSetup,
        projectOpen,
        execution,
        conflict,
        domain,
        environmentRemoval,
        backup,
        directSourceAdmission,
        authoredRecovery,
    };
}

function buildActionFailureTechnicalDetails(
    failure: ApprovalFailureDiagnostics,
    parsed: ParsedFailureDetails,
    scope?: 'deployment',
): readonly TechnicalDetailsLine[] {
    const lines: TechnicalDetailsLine[] = [];
    const add = (key: string, label: string, value: string | number | boolean | null | undefined) => {
        if (value !== undefined && value !== null) lines.push({ key, label, value: String(value) });
    };
    if (parsed.presentation) {
        add('failure-code', t('common.error'), failure.errorCode);
        add('failure-request-id', t('approvals.failureTechnicalLabels.requestId'), failure.requestId);
        add('failure-effect-attempted', t('approvals.failureTechnicalLabels.effectAttempted'), failure.effectAttempted);
        return lines;
    }
    const presented = presentRecordedApprovalFailure(failure);
    if (presented.code !== null && saysMoreThanItsReason(failure)) {
        add('failure-message', t('detailPages.approval.failureTitle'), failure.error);
    }
    add('failure-code', t('common.error'), presented.code);
    const {
        finiteCommand,
        machineSetup,
        projectOpen,
        execution,
        conflict,
        domain,
        environmentRemoval,
        backup,
        directSourceAdmission,
        authoredRecovery,
    } = parsed;
    const setupFailure = machineSetup?.success ? machineSetup.data.failure : undefined;
    // Missing programs are said as the packages to install; every other setup failure keeps its own remedy.
    const setupRemedy = setupFailure && (('missingPrograms' in setupFailure && describeMissingMachinePrograms(setupFailure.missingPrograms))
        || ('remedy' in setupFailure ? setupFailure.remedy : undefined));
    const receiptFailure = execution?.success ? execution.data.failure : null;
    const sourceAdmission = directSourceAdmission?.success ? directSourceAdmission.data : receiptFailure?.sourceAdmission;
    const domainFailure = domain?.success && 'failure' in domain.data ? domain.data.failure : undefined;
    // A deployment failure no named schema matched still carries its typed cause (a Compose file the revision lacks):
    // the recovery owner reads it, so the stored remedy line and the reason are one decision.
    const unnamedDeploymentFacts = scope === 'deployment' ? asDetailsRecord(failure.details) ?? {} : {};
    const cause = failure.failureCause ?? receiptFailure?.failureCause;
    const recoveryFacts = (authoredRecovery as Record<string, unknown> | null) ?? unnamedDeploymentFacts;
    const recovery = scope === 'deployment' || authoredRecovery
        ? projectDeploymentFailureRecoveryV1(recoveryFacts, failure.errorCode, cause) : null;
    // The owner's own sentence is said in the App's language; a stored remedy code stays the code it is.
    const recoveryRemedy = recovery && recovery.remedy === readDeploymentFailureRecoveryV1(failure.errorCode, recoveryFacts, undefined, cause).remedy
        ? readDeploymentFailureRecoveryText(failure.errorCode, recoveryFacts, undefined, cause).remedy : recovery?.remedy;
    add('failure-phase', t('approvals.failureTechnicalLabels.phase'), finiteCommand?.success ? finiteCommand.data.phase
        : setupFailure && 'phase' in setupFailure ? setupFailure.phase : receiptFailure?.phase ?? (domain?.success && 'step' in domain.data ? domain.data.step
        : environmentRemoval?.success ? environmentRemoval.data.step : sourceAdmission?.phase ?? (backup?.success ? backup.data.step : undefined)));
    add('failure-step', t('approvals.failureTechnicalLabels.step'), finiteCommand?.success && finiteCommand.data.step !== undefined
        ? finiteCommand.data.step + 1 : setupFailure && 'stepId' in setupFailure ? setupFailure.stepId : undefined);
    add('failure-request-id', t('approvals.failureTechnicalLabels.requestId'), failure.requestId);
    add('failure-signal', t('approvals.failureTechnicalLabels.signal'), finiteCommand?.success && finiteCommand.data.signal !== 0
        ? finiteCommand.data.signal : undefined);
    add('failure-reason', t('approvals.failureTechnicalLabels.reason'), domainFailure?.reason ?? sourceAdmission?.reason);
    add('failure-cause-phase', t('approvals.failureTechnicalLabels.causePhase'), cause?.phase ?? sourceAdmission?.phase
        ?? (domainFailure && 'phase' in domainFailure ? domainFailure.phase : domainFailure?.nativeCommand?.phase));
    add('failure-error-class', t('approvals.failureTechnicalLabels.errorClass'), cause?.errorClass);
    // A cause code equal to the Error code says nothing new: the code is named once.
    const causeCode = cause?.errorCode ?? (domainFailure && 'errorCode' in domainFailure ? domainFailure.errorCode : undefined);
    add('failure-cause-code', t('approvals.failureTechnicalLabels.causeCode'), causeCode === presented.code ? undefined : causeCode);
    const nativeFailure = scope === 'deployment' && asDetailsRecord(failure.details) !== null
        ? readDeploymentBackupMaintenanceFailureEvidenceV1({ details: failure.details })?.nativeFailure : undefined;
    add('failure-native-exit-code', t('tools.structuredResult.exit'), finiteCommand?.success ? finiteCommand.data.exitCode : nativeFailure?.exitCode);
    add('failure-native-stderr', t('tools.structuredResult.stderr'), nativeFailure?.stderr);
    add('failure-native-stderr-truncated', t('browserDiagnostics.host.fields.truncated'), nativeFailure?.stderrTruncated);
    add('failure-http-status', t('approvals.failureTechnicalLabels.httpStatus'), cause?.httpStatus ?? receiptFailure?.validation?.httpStatus);
    add('failure-effect-attempted', t('approvals.failureTechnicalLabels.effectAttempted'), failure.effectAttempted ?? receiptFailure?.effectAttempted);
    // Refused input names the field its validator rejected, never the value.
    for (const { index, path, code } of readRejectedInputFields(failure.details)) {
        add(`failure-field-${index}`, t('approvals.failureTechnicalLabels.field'), `${path.join('.')} (${code})`);
    }
    add('failure-required-fact', t('approvals.failureTechnicalLabels.requiredFact'), recovery?.requiredFact);
    add('failure-domain', t('projects.deployments.domainFieldHost'),
        domain?.success && 'step' in domain.data && domain.data.step === 'removeDomain' ? domain.data.domainHostname ?? domain.data.domainId : undefined);
    add('failure-current-revision', t('approvals.failureTechnicalLabels.currentEnvironmentRevision'), conflict?.success ? conflict.data.currentEnvironmentRevision : undefined);
    add('failure-remedy', t('approvals.failureTechnicalLabels.remedy'), setupRemedy ?? (projectOpen?.success ? projectOpen.data.remediation?.label : recoveryRemedy));
    return lines;
}

/** Project only named facts and owner-redacted diagnostics from the failure schemas, never arbitrary details. */
export function presentActionFailureTechnicalDetails(failure: ApprovalFailureDiagnostics, scope?: 'deployment'): readonly TechnicalDetailsLine[] {
    return buildActionFailureTechnicalDetails(failure, parseFailureDetails(failure, scope), scope);
}

export type ApprovalServiceStartFailure = Readonly<{
    reasonCode: 'plugin_managed_service_establishment_failed';
    serviceName: string | null;
    establishmentFailure?: LocalServiceEstablishmentFailureV1;
    recovery: LocalServiceOutputRecovery | null;
}>;

let storedLauncherStartResponseSchema: ReturnType<typeof createStoredReadSchema<typeof DaemonLocalServiceLauncherStartResponseV1Schema>> | null = null;

/** Read the native receipt, never a current feed that could describe a later retry. */
function readServiceStartFailure(approval: ApprovalRequest, failure: ActionExecuteFailure): ApprovalServiceStartFailure | null {
    if (approval.actionId !== 'localServices.launcher.start' || failure.errorCode !== 'plugin_managed_service_establishment_failed') return null;
    storedLauncherStartResponseSchema ??= createStoredReadSchema(DaemonLocalServiceLauncherStartResponseV1Schema);
    const started = approval.v === 2 ? approval.settledReceiptV1?.serviceStart : undefined;
    const response = storedLauncherStartResponseSchema.safeParse(approval.execution?.result);
    if (!started || !response.success || response.data.status === 'succeeded'
        || response.data.reasonCode !== failure.errorCode || response.data.machineId !== started.machineId
        || response.data.targetId !== started.targetId) return null;
    const target = response.data.snapshot.targets.find(entry => entry.id === response.data.targetId) ?? null;
    return {
        reasonCode: failure.errorCode,
        serviceName: target?.title ?? started.name ?? null,
        ...(response.data.establishmentFailure ? { establishmentFailure: response.data.establishmentFailure } : {}),
        recovery: resolveLocalServiceOutput(target, response.data.establishmentFailure),
    };
}

/** The Action's title, which names what was asked wherever the request is shown. */
export function resolveApprovalActionTitle(approval: ApprovalRequest): string {
    const spec = findActionSpec(approval.actionId);
    return spec ? resolveActionTitle(spec.id, spec) : approval.actionId;
}

/** A request that never reached its effect must not name that effect as attempted. */
function readFailureHeadline(approval: ApprovalRequest, failure: ActionExecuteFailure): string {
    if (approval.status === 'outcome_unknown') return t('automations.detail.runMeta.dispatchState.outcomeUnknown');
    if ((approval.v === 2 && approval.execution?.effectAttempted === false) || isApprovalDecisionStale(failure)) {
        // Named like its sibling "Couldn't finish: <Action>": what was not run, said once here for every kind.
        return t('approvals.failureNotRun', { action: resolveApprovalActionTitle(approval) });
    }
    const actionId = approval.actionId;
    switch (actionId) {
        case 'daemon.filesystem.writeFile': return t('approvals.failureFileWrite');
        case 'daemon.filesystem.readFile': return t('approvals.failureFileRead');
        default: return actionId.startsWith('daemon.filesystem.') ? t('approvals.failureFileOther') : t('approvals.failureNamed', { action: resolveApprovalActionTitle(approval) });
    }
}

/**
 * A check's recorded reason is either the Workflow's own deliverable text or the typed code its wait settled with
 * (`workflow_failed` when it ended with neither). Codes read through the one failure-copy owner; a code it has no sentence
 * for says nothing here, so the lead beside it speaks instead of the code.
 */
export function presentAutomaticCheckReason(reason: string | null | undefined): string | null {
    const text = reason?.trim();
    if (!text) return null;
    if (!/^[a-z][a-z0-9_]*(?::[a-z0-9_]+)*$/.test(text)) return text;
    const presented = presentActionFailureOutcome({ error: text, errorCode: text }, 'workflowCheck').reason;
    return presented && presented !== text ? presented : null;
}
registerDeclineReasonPresenter(presentAutomaticCheckReason);

/** The same failure reason and diagnostic projection for direct Actions and settled approvals. */
export function presentActionFailureOutcome(failure: ApprovalFailureDiagnostics, scope?: 'deployment' | 'workflowCheck', fallbackReason?: string) {
    const deploymentScope = scope === 'deployment' ? scope : undefined;
    const parsedDetails = parseFailureDetails(failure, deploymentScope);
    const technicalDetails = buildActionFailureTechnicalDetails(failure, parsedDetails, deploymentScope);
    const refusal = parsedDetails.presentation;
    if (refusal) return {
        reason: refusal.message ?? t('common.requestFailed'), message: null, code: failure.errorCode ?? null,
        technicalDetails, recoveryAction: null,
    };
    const childSession = scope === 'deployment' ? readSessionSpawnNewFailure(failure.details) : null;
    if (childSession) return {
        reason: resolveSessionSpawnNewResultFailureMessage(childSession),
        message: null, code: failure.errorCode ?? null, technicalDetails, recoveryAction: null,
    };
    const cause = failure.failureCause;
    if (scope === 'deployment' && failure.errorCode === 'restore_failed' && cause && 'nativeErrorReason' in cause
        && cause.nativeErrorReason === DEPLOYMENT_RESTORE_AMCHECK_CREATE_DENIED_V1) return {
        reason: t('projects.deployments.receipt.restoreAmcheckCreateDenied'),
        message: null, code: failure.errorCode, technicalDetails, recoveryAction: null,
    };
    const computerNotShared = scope === 'deployment' ? readDeploymentComputerNotShared(cause, null) : null;
    if (computerNotShared) return {
        reason: computerNotShared, message: null, code: failure.errorCode ?? null, technicalDetails, recoveryAction: null,
    };
    if (scope === 'workflowCheck' && isWorkflowOperationErrorCode(failure.errorCode ?? null)) return {
        reason: formatWorkflowProblemMessage(new WorkflowActionError({ rawCode: failure.errorCode ?? null,
            message: failure.error, rawDetails: failure.details })),
        message: null, code: failure.errorCode ?? null, technicalDetails, recoveryAction: null,
    };
    if (scope === undefined && failure.errorCode === 'spawn_failed' && cause && !readProviderRefusalCodeV1(failure)) {
        const reason = presentSessionStartupFailureCause(cause.errorCode);
        if (reason) return { reason, message: null, code: failure.errorCode, technicalDetails, recoveryAction: null };
    }
    const presented = presentApprovalFailure(failure, fallbackReason ?? failure.errorCode, '');
    const { finiteCommand, machineSetup } = parsedDetails;
    const retiredDomain = technicalDetails.find(line => line.key === 'failure-domain')?.value;
    const remedy = technicalDetails.find(line => line.key === 'failure-remedy')?.value;
    const deploymentRecovery = scope === 'deployment'
        ? readDeploymentRefusalRecovery(failure.errorCode, failure.details, undefined, failure.failureCause?.errorCode,
            { failureCause: failure.failureCause })
        : null;
    // A deploy refused before review names the required secrets that have no value (names only, never values).
    const missingSecrets = scope === 'deployment' && failure.errorCode === 'secret_missing' && asDetailsRecord(failure.details) !== null
        ? DeploymentMissingRequiredSecretsV1Schema.safeParse(failure.details) : null;
    const targetReason = scope === 'deployment'
        ? (failure.errorCode === 'telemetry_role_inactive'
            || failure.errorCode === 'target_unavailable' || cause?.errorCode === 'target_unavailable'
            ? resolveActionExecutionFailureMessage(failure, '', { closedCodesOnly: true }) || null
            : resolveTeardownPreviewUnavailableMessage(failure.errorCode, failure.error, cause))
        : null;
    const stoppedSetupStep = failure.errorCode === 'machine_setup_setup_failed' && finiteCommand?.success && finiteCommand.data.step !== undefined
        ? describeMachineSetupStoppedCommand(t('projects.scripts.setup.step', { n: finiteCommand.data.step + 1 }), finiteCommand.data)
        : null;
    // With only a code, retain its shared Action copy ahead of the generic deployment remedy.
    const fallback = scope === 'deployment' && failure.details != null
        ? remedy || presented.reason : presented.reason || remedy;
    const reason = targetReason ?? stoppedSetupStep ?? (finiteCommand?.success && finiteCommand.data.exitCode !== null
            ? t('localServices.actions.failure.exitCode', { code: String(finiteCommand.data.exitCode) })
            : machineSetup?.success && remedy ? remedy
            : missingSecrets?.success
            ? t('projects.deployments.receipt.missingSecrets', { names: missingSecrets.data.missingRequiredSecretNames.join(', ') })
            : retiredDomain ? `${retiredDomain} · ${remedy}`
            : deploymentRecovery?.remedy || fallback || null);
    // A missing connection permission is the cause, said once as the reason: the executor's generic words and the
    // generic remedy for its code are the same cause in other words, so Technical details keep only its facts (R7 #11).
    const permissionRemedy = scope === 'deployment' ? readDeploymentConnectionPermissionRemedy(failure.errorCode, failure.details) : null;
    return {
        reason: permissionRemedy ?? reason,
        message: permissionRemedy || presented.code === null || !saysMoreThanItsReason(failure) ? null : failure.error,
        code: presented.code,
        technicalDetails: permissionRemedy
            ? technicalDetails.filter(line => line.key !== 'failure-message' && line.key !== 'failure-remedy')
            : technicalDetails.filter(line => line.key !== 'failure-message' || line.value !== reason),
        recoveryAction: deploymentRecovery?.nextAction ?? null,
    };
}

/**
 * A recorded failure whose code has no sentence of its own still says what happened, from its typed phase:
 * refused before it was authorized, refused by the target Machine, or stopped before it finished. The code and
 * the executor's words stay in Technical details. Only a failure that recorded nothing at all says no reason.
 */
function readUnwordedFailureReason(failure: ActionExecuteFailure, message: string | null): string | null {
    const phase = failure.failureCause ? readActionFailureCauseV1(failure.failureCause).phase : null;
    if (phase === 'execution_authorization') return t('approvals.failureNotAuthorized');
    if (phase === 'dispatch') return t('approvals.failureDispatchRefused');
    return message !== null ? t('approvals.failureUnworded') : null;
}

/** Why a failed request failed, for a list row; undefined when no worded reason was recorded. */
export function readFailedApprovalReason(parsed: ParsedApprovalArtifactBodyV1, share?: MachineAccessApprovalNames): string | undefined {
    const failure = readApprovalExecutionFailure(parsed.request);
    if (!failure) return undefined;
    if (parsed.family === 'built_in') return presentApprovalFailureOutcome(parsed.request, failure, null, share).reason ?? undefined;
    const { reason } = presentRecordedApprovalFailure(failure);
    return reason === t('approvals.failureNoReason') ? undefined : reason;
}

/** The reviewer's computer that was off when an approved second opinion ran. */
export function readApprovalOfflineMachineId(failure: ActionExecuteFailure | null): string | null {
    return failure ? readSecondOpinionComputerRefusal(failure.errorCode, failure.details)?.machineId ?? null : null;
}

/** This request is finished, so posting it again is no way out: the Agent asks again, and what exists already is used again. */
function readSecondOpinionRecovery(approval: ApprovalRequest, failure: ActionExecuteFailure, machineName?: string | null): string | null {
    if (approval.actionId !== DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1) return null;
    const computer = readSecondOpinionComputerRefusal(failure.errorCode, failure.details);
    const cause = computer ? resolveMachineAvailabilityReasonCopy(computer.reason, machineName ?? computer.machineName)
        : failure.errorCode === 'session_not_running' ? t('errors.sessionNotRunning') : null;
    return cause && `${cause} ${t('approvals.askAgentToRequestAgain')}`;
}

/** A new Session whose project files could not be copied first: the copy's own sentence for its typed refusal. */
function readSessionStartCopyRefusal(approval: ApprovalRequest, failure: ActionExecuteFailure): string | null {
    if (!isSessionSpawnNewActionIdV1(approval.actionId)) return null;
    const key = resolveWorkspaceSyncErrorTranslationKey(failure.failureCause?.errorCode)
        ?? resolveWorkspaceSyncErrorTranslationKey(failure.errorCode);
    return key && t(key);
}

/**
 * What a settled approval whose effect failed says to a person: a plain headline for the outcome, a readable
 * reason when the failure has one, and the executor's own words and code for the Details disclosure.
 */
export function presentApprovalFailureOutcome(approval: ApprovalRequest, failure: ActionExecuteFailure, machineName?: string | null,
    /** Who and what a sharing request is about, where the surface has read it. */
    share?: MachineAccessApprovalNames): Readonly<{
    headline: string;
    /** Readable failure copy or the typed projector's recovery; null when neither is recorded. */
    reason: string | null;
    /** The executor's raw error, kept apart from the headline; null when it adds nothing beyond the code. */
    message: string | null;
    code: string | null;
    technicalDetails: readonly TechnicalDetailsLine[];
    /** The same typed reason/output model used by the Service row and Browser. */
    serviceStartFailure?: ApprovalServiceStartFailure;
}> {
    // Executor prose stays in Details; only canonical copy or typed recovery leads the summary.
    const presented = presentActionFailureOutcome({ ...failure,
        requestId: failure.requestId ?? (approval.v === 2 ? approval.executionOriginV1.requestId : undefined),
    }, isDeploymentActionIdV1(approval.actionId) ? 'deployment' : undefined);
    const serviceStartFailure = readServiceStartFailure(approval, failure);
    const machineAccessRefusal = isMachineAccessApproval(approval.actionId)
        ? MachineAccessRefusalCodeV1Schema.safeParse(failure.errorCode).data : undefined;
    const machineShareReason = machineAccessRefusal
        ? presentMachineShareFailure(machineAccessRefusal, share?.machine ?? machineName ?? t('machines.sharing.approval.unnamed.machine'),
            share?.principal ?? undefined, undefined, approval.actionId).message
        : null;
    // A refused or unconfirmed confidential entry is named by what became of it, not as a failed Action.
    const fill = readConfidentialFillSettlement(approval);
    const fillOutcome = fill && fill.status !== 'filled' ? resolveConfidentialFillOutcome(fill) : null;
    const { technicalDetails } = presented;
    return {
        headline: fillOutcome?.title ?? readFailureHeadline(approval, failure),
        reason: fillOutcome ? fillOutcome.detail
            : serviceStartFailure ? resolveReasonCopy({ kind: 'localServiceAction', ...serviceStartFailure,
                serviceName: serviceStartFailure.serviceName ?? undefined }).body
                    : approval.actionId === 'doc.edit.propose' && approval.status === 'outcome_unknown'
                ? t('artifacts.browser.proposal.publicationUnknown')
                // Sign-in rules share this code, so only the friend request says what it means here.
                : approval.actionId === 'friends.add' && failure.errorCode === 'provider-required' ? t('friends.bothMustHaveGithub')
                // The Home refused the signed request before any effect: its cause, said once.
                : machineShareReason ?? readSecondOpinionRecovery(approval, failure, machineName)
                    ?? readSessionStartCopyRefusal(approval, failure)
                    // The sentence is the Agent's instruction; the person reads what its tool row says, too.
                    ?? (isExecutionRunSendRefusalMessageV1(failure.error) ? t('toolView.actionOutcome.cause.agentToldWhatInstead') : null)
                    ?? presented.reason ?? readUnwordedFailureReason(failure, presented.message),
        message: presented.message,
        code: presented.code,
        technicalDetails,
        ...(serviceStartFailure ? { serviceStartFailure } : {}),
    };
}
