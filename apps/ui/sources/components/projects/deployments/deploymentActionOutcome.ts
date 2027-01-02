import * as React from 'react';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentFailureRecoveryDestinationV1, DeploymentRefusalRequestV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { readDeploymentTemplateInstantiationPartialV1 as readDeploymentPartialResult } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
export { readDeploymentPartialResult };
import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentDestinationV1, DeploymentEnvironmentTabV1 } from '@happier-dev/deployments';
import type { DeploymentDomainHealthCoverageV1, DeploymentPreviewEnrollmentV1, DeploymentSecretRecipientV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentNativeCleanupWarningV1 } from '@happier-dev/protocol/deployments/deploymentReceiptResultV1';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';

import { readActionApprovalRequestCreatedError } from '@/sync/ops/actions/actionResult';

/** The exact target of an existing recovery surface. */
export type DeploymentRecoveryTarget = Readonly<{ machineId?: string; deploymentId?: string; statefulService?: string; section?: DeploymentEnvironmentDestinationV1['section']; storedDefinition?: boolean; resumeRestore?: (revision: number) => void }>;

type DeploymentPressReview = Readonly<{
  request: (artifactId: string) => void;
  pendingId?: string | null;
  open?: () => void;
  openRecovery?: (destination: DeploymentFailureRecoveryDestinationV1, at?: DeploymentRecoveryTarget) => void;
}>;

export type DeploymentOutcomeController = Readonly<{
  outcome: DeploymentActionOutcome | null;
  pending: boolean;
  openReview: (() => void) | null;
  retry: () => Promise<void>;
  reviewAgain?: () => Promise<void>;
  openRecovery: ((destination: DeploymentFailureRecoveryDestinationV1, at?: DeploymentRecoveryTarget) => void) | null;
}>;

/** Whether the result still has an attention banner on the page that made this press. */
/** What was pressed, so the outcome names that: a failed backup is neither a setting nor a deployment. */
export type DeploymentPressCopy = 'deploy' | 'rollback' | 'promote' | 'cancel' | 'domain' | 'domainAdd' | 'domainDns' | 'setting' | 'check' | DeploymentBackupPress;
export type DeploymentBackupPress = 'backupRun' | 'backupVerify' | 'backupPrune';

export function hasDeploymentPressAttention(controller: DeploymentOutcomeController,
  copy: DeploymentPressCopy | undefined): boolean {
  switch (controller.outcome?.kind) {
    case 'approval': return controller.pending;
    case 'started': return copy !== 'cancel' && copy !== 'domain' && copy !== 'domainAdd' && copy !== 'domainDns' && copy !== 'setting' && copy !== 'check';
    case 'refused': return true;
    default: return false;
  }
}

function createDeploymentOutcomeController(outcome: DeploymentActionOutcome | null, review: DeploymentPressReview | null,
  retry: () => Promise<void>): DeploymentOutcomeController {
  return { outcome, pending: outcome?.kind === 'approval' && review?.pendingId === outcome.artifactId,
    openReview: review?.open ?? null, retry, openRecovery: review?.openRecovery ?? null };
}

/**
 * What a Deploy or Roll back press led to, for the page that pressed it. The Action owner decides; this only
 * reads its answer: a new receipt to open, a review the person still has to approve, accepted work that will
 * appear in the rail, or a typed refusal. Nothing here retries.
 */
export type DeploymentActionOutcome =
  | Readonly<{ kind: 'receipt'; deploymentId: string; cancellation?: 'pending_controller' }>
  | Readonly<{ kind: 'approval'; artifactId: string }>
  | Readonly<{ kind: 'started' }>
  | Readonly<{ kind: 'cancelled' }>
  /** A saved change that sent secrets: the page says whose computers received them. */
  | Readonly<{ kind: 'saved'; secretRecipients: readonly DeploymentSecretRecipientV1[] }>
  | Readonly<{
      kind: 'refused';
      reason: DeploymentRefusalReason;
      code: string;
      progress?: DeploymentPartialResult;
      failure?: ActionExecuteFailure;
      /** What the press asked for (an exact pull-request head), from the caller that made it: the remedy speaks to it. */
      request?: DeploymentRefusalRequestV1;
      /** The refused items of a press that changed several. */
      subject?: string;
    }>;

export type DeploymentPartialResult = NonNullable<ReturnType<typeof readDeploymentPartialResult>>;

/** The failed step opens its existing editor; its completed steps are never replayed here. */
export function deploymentPartialRecoveryTab(progress: DeploymentPartialResult): DeploymentEnvironmentTabV1 {
  switch (progress.phase) {
    case 'generation':
    case 'bindings': return 'variables';
    case 'domains': return 'domains';
    case 'target': {
      const input = progress.continuation?.input;
      return input && 'role' in input && input.role === 'data' ? 'overview' : 'settings';
    }
    case 'metadata': return 'settings';
    case 'environment':
    case 'repository':
    case 'deploy': return 'overview';
  }
}

/** The refusals a person can act on differently; everything else says what was refused by its code. */
export type DeploymentRefusalReason =
  | 'repository'
  | 'permission'
  | 'machine'
  | 'unsupported'
  | 'other';

type ReceiptResult =
  | Readonly<{ ok: true; deploymentId?: string; cancellation?: 'pending_controller' }>
  | Readonly<{ ok: false; error: string; subject?: string; deploymentId?: string; details?: unknown; diagnostic?: unknown; signInTeamId?: string;
      failureCause?: ActionExecuteFailure['failureCause']; effectAttempted?: boolean }>;

/** A typed refusal code and the way a person can act on it; the one classifier for every deployment press. */
export function readDeploymentRefusal(code: string): Extract<DeploymentActionOutcome, { kind: 'refused' }> {
  const reason: DeploymentRefusalReason =
    code === 'repository_required'
      ? 'repository'
      : code === 'deployment_access_denied' || code === 'action_not_allowed'
        ? 'permission'
        : code === 'machine_unavailable'
          ? 'machine'
          : code === 'unsupported' || code === 'unsupported_action'
            ? 'unsupported'
            : 'other';
  return { kind: 'refused', reason, code };
}

export function readDeploymentActionResult(
  result: ReceiptResult,
  inProgress: 'receipt' | 'refused' = 'receipt',
): DeploymentActionOutcome {
  if (result.ok)
    return typeof result.deploymentId === 'string'
      ? { kind: 'receipt', deploymentId: result.deploymentId, ...(result.cancellation ? { cancellation: result.cancellation } : {}) }
      : { kind: 'started' };
  const details = result.details !== undefined ? result.details
    : result.diagnostic !== undefined ? { diagnostic: result.diagnostic }
      : result.signInTeamId !== undefined ? { signInTeamId: result.signInTeamId } : undefined;
  const failure: ActionExecuteFailure = { ok: false, error: result.error, errorCode: result.error,
    details, failureCause: result.failureCause, effectAttempted: result.effectAttempted };
  // Deploy follows existing work; disposition must explain why nothing was removed.
  if (result.error === 'deployment_in_progress' && result.deploymentId) {
    if (inProgress === 'receipt') return { kind: 'receipt', deploymentId: result.deploymentId };
    return { ...readDeploymentRefusal(result.error), failure: { ...failure, details: details ?? result } };
  }
  const progress = readDeploymentPartialResult(failure);
  return { ...readDeploymentRefusal(result.error), ...(progress ? { progress } : {}), ...(result.subject ? { subject: result.subject } : {}),
    ...(details !== undefined || result.failureCause !== undefined || result.effectAttempted !== undefined ? { failure } : {}) };
}

export function readDeploymentActionError(
  error: unknown,
): DeploymentActionOutcome {
  const approval = readActionApprovalRequestCreatedError(error);
  if (approval) return { kind: 'approval', artifactId: approval.artifactId };
  const code = (error as { code?: unknown } | null)?.code;
  const failure: ActionExecuteFailure = (error instanceof WorkflowActionError ? error.actionFailure : undefined)
    ?? { ok: false, errorCode: typeof code === 'string' && code ? code : 'unknown_error',
    error: error instanceof Error ? error.message : typeof code === 'string' ? code : 'unknown_error',
    ...(error instanceof HappyError ? { details: error.details, failureCause: error.failureCause, effectAttempted: error.effectAttempted,
      ...(error.requestId ? { requestId: error.requestId } : {}) } : {}),
    ...(error instanceof WorkflowActionError ? { details: error.rawDetails, requestId: error.requestId } : {}) };
  const progress = readDeploymentPartialResult(failure);
  return { ...readDeploymentRefusal(failure.errorCode ?? 'unknown_error'), ...(progress ? { progress } : {}),
    ...(progress || failure.details !== undefined || failure.failureCause !== undefined
      || failure.effectAttempted !== undefined || failure.requestId !== undefined ? { failure } : {}) };
}

/** The computer itself refused this person: nobody shared it with them. Their access to the Environment is as it was. */
export function readDeploymentComputerNotShared(cause: ActionExecuteFailure['failureCause'], machine: string | null): string | null {
  return cause?.phase === 'rpc.admission.machine' && cause.errorCode === 'access_denied'
    ? t('projects.deployments.overviewStatus.computerNotShared', { machine }) : null;
}

export function readDeploymentInventoryFailure(error: unknown): ActionExecuteFailure | null {
  const outcome = readDeploymentActionError(error);
  return outcome.kind === 'refused'
    ? outcome.failure ?? { ok: false, errorCode: outcome.code, error: outcome.code } : null;
}

/** Run one press through the Action owner and read its answer. */
export async function runDeploymentAction(
  press: () => Promise<ReceiptResult>,
  actionId?: typeof DEPLOYMENT_DEPLOY_ACTION_ID_V1,
): Promise<DeploymentActionOutcome> {
  let outcome: DeploymentActionOutcome;
  try {
    outcome = readDeploymentActionResult(await press());
  } catch (error) {
    outcome = readDeploymentActionError(error);
  }
  if (actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 && outcome.kind === 'refused' && outcome.code === 'cancelled') {
    return { kind: 'cancelled' };
  }
  return outcome;
}

/** The person's own Cancel on a press's review is their answer, not a refusal to report where they pressed. */
const isDeclinedPress = (outcome: DeploymentActionOutcome | null) =>
  outcome?.kind === 'refused' && isActionApprovalDeclinedErrorCode(outcome.code);

type DeploymentPressOptions = Readonly<{
  openReceipt?: boolean;
  request?: DeploymentRefusalRequestV1;
  signal?: AbortSignal;
  controlKey?: string;
  reviewAgain?: () => Promise<void>;
}>;

/**
 * One page control's press through the Action owner, as Deploy, Deploy again, Roll back and Cancel use it: one
 * press at a time, a new receipt opens (unless the press acts on the receipt already shown), a held review goes
 * to the page's approval continuation, and the answer stays for the banner where the person pressed.
 */
export function useDeploymentPress(
  review: DeploymentPressReview,
  onOpenReceipt: (deploymentId: string) => void,
) {
  const [running, setRunning] = React.useState(false);
  const [outcome, setOutcome] = React.useState<DeploymentActionOutcome | null>(null);
  const busy = React.useRef(false);
  const { request } = review;
  const lastPress = React.useRef<(() => Promise<ReceiptResult>) | null>(null);
  const lastOptions = React.useRef<DeploymentPressOptions | undefined>(undefined);
  const press = React.useCallback(async (
    run: () => Promise<ReceiptResult>,
    options?: DeploymentPressOptions,
  ) => {
    if (busy.current || options?.signal?.aborted) return;
    lastPress.current = run;
    lastOptions.current = options;
    busy.current = true;
    setRunning(true);
    setOutcome(null);
    const result = await runDeploymentAction(run);
    busy.current = false;
    setRunning(false);
    if (options?.signal?.aborted) return;
    // Stopping the deploy is the person's answer too; its receipt and History say that it was stopped.
    if (isDeclinedPress(result) || (result.kind === 'refused' && result.code === 'cancelled')) return;
    if (result.kind === 'receipt' && options?.openReceipt !== false) {
      onOpenReceipt(result.deploymentId);
      return;
    }
    if (result.kind === 'approval') request(result.artifactId);
    setOutcome(result.kind === 'refused' && options?.request ? { ...result, request: options.request } : result);
  }, [onOpenReceipt, request]);
  const retry = React.useCallback(async () => {
    if (lastPress.current) await press(lastPress.current, lastOptions.current);
  }, [press]);
  const banner = { ...createDeploymentOutcomeController(outcome, review, retry),
    reviewAgain: lastOptions.current?.reviewAgain };
  return { running, outcome, reviewPending: banner.pending, press, banner,
    isLastPress: (controlKey: string) => lastOptions.current?.controlKey === controlKey };
}

const NO_CLEANUP_WARNINGS: readonly DeploymentNativeCleanupWarningV1[] = Object.freeze([]);

type SettledChange = Readonly<{ ok: true; previewEnrollment?: DeploymentPreviewEnrollmentV1; secretRecipients?: readonly DeploymentSecretRecipientV1[];
  healthCoverage?: DeploymentDomainHealthCoverageV1; nativeCleanupWarnings?: readonly DeploymentNativeCleanupWarningV1[] }> | Extract<ReceiptResult, { ok: false }>;

/**
 * One Environment change that settles in place (a Domain, the controller, who may deploy): no receipt to open. A held
 * review opens the page's approval; a refusal is kept for the banner; success re-reads what the change moved.
 */
export function useDeploymentChangePress(
  review: DeploymentPressReview | null,
  onSettled: () => void,
) {
  const [running, setRunning] = React.useState(false);
  const [outcome, setOutcome] = React.useState<DeploymentActionOutcome | null>(null);
  const [followup, setFollowup] = React.useState<Extract<DeploymentPreviewEnrollmentV1, { status: 'unavailable' }> | null>(null);
  const [cleanupWarnings, setCleanupWarnings] = React.useState<readonly DeploymentNativeCleanupWarningV1[]>(NO_CLEANUP_WARNINGS);
  const busy = React.useRef(false);
  const lastPress = React.useRef<(() => Promise<SettledChange>) | null>(null);
  // The page section whose control pressed, so its outcome shows where the person acted.
  const [outcomeAt, setOutcomeAt] = React.useState<string | null>(null);
  const lastAt = React.useRef<string | null>(null);
  const press = React.useCallback(async (run: () => Promise<SettledChange>, at?: string) => {
    if (busy.current) return false;
    lastPress.current = run;
    lastAt.current = at ?? null;
    setOutcomeAt(at ?? null);
    busy.current = true;
    setRunning(true);
    setOutcome(null);
    setFollowup(null);
    setCleanupWarnings(NO_CLEANUP_WARNINGS);
    let next: DeploymentActionOutcome | null = null;
    let saved: DeploymentActionOutcome | null = null;
    try {
      const result = await run();
      if (!result.ok) next = readDeploymentActionResult(result);
      else {
        if (result.secretRecipients) saved = { kind: 'saved', secretRecipients: result.secretRecipients };
        if (result.nativeCleanupWarnings?.length) setCleanupWarnings(result.nativeCleanupWarnings);
        const enrollment = result.previewEnrollment ?? result.healthCoverage;
        if (enrollment?.status === 'unavailable') setFollowup(enrollment);
      }
    } catch (error) {
      next = readDeploymentActionError(error);
      if (next.kind === 'approval') review?.request(next.artifactId);
    }
    busy.current = false;
    setRunning(false);
    setOutcome(isDeclinedPress(next) ? null : next ?? saved);
    if (next === null) onSettled();
    return next === null;
  }, [review, onSettled]);
  // A person can request a new review through the same Action entry point;
  // the refused approval itself is never replayed or accepted here.
  const retry = React.useCallback(async () => {
    if (lastPress.current) await press(lastPress.current, lastAt.current ?? undefined);
  }, [press]);
  const banner = createDeploymentOutcomeController(outcome, review, retry);
  return { running, outcome, outcomeAt, followup, cleanupWarnings, press, retry, banner, dismissOutcome: () => setOutcome(null) };
}
