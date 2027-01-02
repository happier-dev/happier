import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { WORK_SPENDING_LIMIT_REACHED_V1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { readWorkflowOperationProblemCopyV1, readWorkflowProjectFilesCopyProblemCopyV1, WORKFLOW_PR_HEAD_UNAVAILABLE_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_START_FILTERED_V1, WorkflowStartRefusalCodeV1Schema, WORKFLOW_TRIGGER_PREVIEW_SOURCE_PHASE_V1, WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { PROFILE_UPGRADE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowTargetUnavailableReasonV1';
import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { sealAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import type { ActionExecuteResult, ActionExecutorContext, ActionId, AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol';
import { type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { materializeAutomationRunExecutionRecipeV1, openAutomationComposerTemplateV1, parseAutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import {
  isAvailableE2eeAutomationAccountEncryptionV1,
  type AdmittedAutomationAccountEncryptionV1,
  type ValidatedAutomationAccountEncryptionV1,
} from '@/plugins/runtime/automations/automationAccountCurrentness';
import { getRandomBytes } from '@/api/encryption';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { startAutomationLeaseHeartbeat } from './automationLeaseHeartbeat';
import type { AutomationClaimClient, AutomationLeaseRenewalProgress } from './automationClaimClient';
import { logAutomationWarn } from './automationTelemetry';
import type { AutomationClaimedRunPayload, AutomationV3ClaimedAutomation } from './automationTypes';
import type { createProductionWorkflowRunCoordinator, WorkflowClaimCoordinationResult } from '@/daemon/workflows/production';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { toWorkflowClaimForCoordination, type WorkflowClaimForCoordination } from '@/daemon/workflows/worker';
import { readWorkflowPaidWorkAction } from '@/daemon/workflows/paidWorkAction';
import { isWorkflowJsonObject } from '@/daemon/workflows/workflowValues';
import { createAutomationStoredContentReader } from '@/daemon/workflows/openAutomationStoredContent';

import type { ScheduledComposerAttachments } from './automationComposerRun';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { releaseConfirmedScheduledAttachmentClaims } from './releaseConfirmedScheduledAttachmentClaims';

export type ClaimableRunPayload = AutomationClaimedRunPayload;

type ClaimableAutomationRunPayload = Exclude<ClaimableRunPayload, { automation: null }>;
type ClaimableV3AutomationRunPayload = Extract<
  ClaimableAutomationRunPayload,
  { protocol: 'v3'; automation: AutomationV3ClaimedAutomation }
>;
type ClaimableDirectWorkflowRunPayload = Extract<
  ClaimableRunPayload,
  { protocol: 'v3'; automation: null }
>;

function isDirectWorkflowRunClaim(
  claimed: ClaimableRunPayload,
): claimed is ClaimableDirectWorkflowRunPayload {
  return claimed.run.automationId === null;
}

/**
 * A Run's frozen input holds only its Workflow, never the Preset it was placed on: this computer's Home record alone says
 * whether setup is owed. An encrypted Account's Home-made computer holds no Account key, so it can't open its sealed setup.
 */
function mayOweCreationSetup(claimed: ClaimableAutomationRunPayload): boolean {
  return claimed.accountCurrentness.mode === 'plain' && claimed.run.recipeKind === 'workflow-v2';
}

type AutomationV3RunFailureSettlement = Readonly<{
  protocol: 'v3';
  runId: string;
  machineId: string;
  attempt: number;
  /** C before start or S after start; current V3 settlement always carries it. */
  accountCurrentness: AutomationAccountCurrentnessWitnessV1;
  producedSessionId?: string | null;
  errorCode: string;
  terminalState?: 'skipped';
  spendingLimitPausedUntil?: number;
  pressedWorkflowRun?: boolean;
  errorDetailEnvelope: string | null;
  errorMessage?: never;
}>;

type AutomationRunClaimClient = Readonly<{
  heartbeatRun: AutomationClaimClient['heartbeatRun'];
  failRun: (params: AutomationV3RunFailureSettlement) => Promise<void>;
}> & Partial<Pick<AutomationClaimClient, 'startRun' | 'succeedRun'>>;

type ResolveAutomationAccountEncryption = (
  signal: AbortSignal,
) => Promise<ValidatedAutomationAccountEncryptionV1>;

async function resolveMatchingAutomationCurrentness(params: Readonly<{
  signal: AbortSignal;
  expected: AutomationAccountCurrentnessWitnessV1;
  resolveAutomationAccountEncryption?: ResolveAutomationAccountEncryption;
}>): Promise<AdmittedAutomationAccountEncryptionV1 | null> {
  if (!params.resolveAutomationAccountEncryption || params.signal.aborted) return null;
  let resolved: ValidatedAutomationAccountEncryptionV1;
  try {
    resolved = await params.resolveAutomationAccountEncryption(params.signal);
  } catch {
    return null;
  }
  if (params.signal.aborted || resolved.kind !== 'available') return null;
  return sameAutomationAccountContentIdentityV1(resolved.witness, params.expected)
    ? resolved
    : null;
}

/**
 * Error codes remain structural. Every direct V3 terminal detail is sealed at
 * the daemon while the matching Account material is current; an unavailable
 * material path records no detail rather than falling back to a raw string.
 */
function createV3RunFailureSettlement(params: Readonly<{
  machineId: string;
  claimed: ClaimableV3AutomationRunPayload;
  accountEncryption: AdmittedAutomationAccountEncryptionV1;
  errorCode: string;
  errorMessage: string;
  failureCause?: ActionFailureCauseV1;
  producedSessionId?: string | null;
}>): AutomationV3RunFailureSettlement {
  let errorDetailEnvelope: string | null = null;
  try {
    const envelope = params.accountEncryption.witness.mode === 'plain'
      ? sealAutomationRunFailureDetailStoredEnvelopeV1({
        mode: 'plain',
        correspondence: {
          automationId: params.claimed.run.automationId,
          runId: params.claimed.run.id,
        },
        detail: params.errorMessage,
        ...(params.failureCause === undefined ? {} : { failureCause: params.failureCause }),
      })
      : isAvailableE2eeAutomationAccountEncryptionV1(params.accountEncryption)
        ? sealAutomationRunFailureDetailStoredEnvelopeV1({
          mode: 'e2ee',
          correspondence: {
            automationId: params.claimed.run.automationId,
            runId: params.claimed.run.id,
          },
          detail: params.errorMessage,
          ...(params.failureCause === undefined ? {} : { failureCause: params.failureCause }),
          material: params.accountEncryption.material.material,
          writePolicy: params.accountEncryption.writePolicy,
          randomBytes: getRandomBytes,
        })
        : null;
    errorDetailEnvelope = envelope === null ? null : JSON.stringify(envelope);
  } catch {
    // A rejected bounded/private detail does not change the structural Run
    // failure or create a raw-compatible fallback transport.
  }
  return {
    protocol: 'v3',
    runId: params.claimed.run.id,
    machineId: params.machineId,
    attempt: params.claimed.run.attempt,
    accountCurrentness: params.accountEncryption.witness,
    ...(params.producedSessionId === undefined ? {} : { producedSessionId: params.producedSessionId }),
    errorCode: params.errorCode,
    errorDetailEnvelope,
  };
}

async function failV3ClaimedRunBeforeStart(params: Readonly<{
  machineId: string;
  claimed: ClaimableV3AutomationRunPayload;
  claimClient: AutomationRunClaimClient;
  signal: AbortSignal;
  isCurrent: () => boolean;
  resolveAutomationAccountEncryption?: ResolveAutomationAccountEncryption;
  /** Reports the code alone when this computer can't seal the detail, instead of leaving the Run to be claimed again. */
  endsWithoutKey?: boolean;
  errorCode: string;
  terminalState?: 'skipped';
  errorMessage: string;
  failureCause?: ActionFailureCauseV1;
}>): Promise<void> {
  if (!params.isCurrent()) return;
  const currentness = await resolveMatchingAutomationCurrentness({
    signal: params.signal,
    expected: params.claimed.accountCurrentness,
    resolveAutomationAccountEncryption: params.resolveAutomationAccountEncryption,
  });
  if (!params.isCurrent()) return;
  if (!currentness && !params.endsWithoutKey) return;
  await params.claimClient.failRun({
    ...(!currentness ? {
      protocol: 'v3' as const, runId: params.claimed.run.id, machineId: params.machineId, attempt: params.claimed.run.attempt,
      accountCurrentness: params.claimed.accountCurrentness, errorCode: params.errorCode, errorDetailEnvelope: null,
    } : createV3RunFailureSettlement({
      machineId: params.machineId,
      claimed: params.claimed,
      accountEncryption: currentness,
      errorCode: params.errorCode,
      errorMessage: params.errorMessage,
      ...(params.failureCause === undefined ? {} : { failureCause: params.failureCause }),
    })),
    ...(params.terminalState !== undefined ? { terminalState: params.terminalState } : {}),
  });
}

export type ExecuteClaimedRunResult = Readonly<{
  custodySettled: boolean;
}>;

function readWorkflowSpendingLimitDisposition(result: WorkflowClaimCoordinationResult) {
  if (!('spendingLimitPausedUntil' in result)) return undefined;
  return { terminalState: 'skipped' as const, errorCode: WORK_SPENDING_LIMIT_REACHED_V1,
    spendingLimitPausedUntil: result.spendingLimitPausedUntil, errorDetailEnvelope: null };
}

export function resolveScopedWorkflowStartRefusal(result: WorkflowClaimCoordinationResult) {
  return readWorkflowSpendingLimitDisposition(result) ?? (result.state === 'skipped'
    ? { terminalState: 'skipped' as const, errorCode: WORKFLOW_START_FILTERED_V1 }
    : { errorCode: WorkflowStartRefusalCodeV1Schema.safeParse(result.reason).data ?? 'admission_unavailable' });
}

export function isCleanlySettledWorkflowCoordinationResult(result: WorkflowClaimCoordinationResult): boolean {
  if (!result || typeof result !== 'object') return false;
  if ('admission' in result && result.admission === 'refused') return true;
  if ('preInitializationFailure' in result && result.preInitializationFailure) return true;
  // Home may still have open invocations after the Run is marked failed.
  if ('unreadableStoredContent' in result) return false;
  return result.state === 'succeeded'
    || result.state === 'skipped'
    || result.state === 'failed'
    || result.state === 'waiting_for_review'
    || result.state === 'paused';
}

export async function executeClaimedRun(params: {
  machineId: string;
  claimClient: AutomationRunClaimClient;
  heartbeatMs: number;
  leaseDurationMs: number;
  /** Canonical Account-currentness/material owner for private admission diagnostics. */
  resolveAutomationAccountEncryption?: ResolveAutomationAccountEncryption;
  /** The Run is another person's, whose Account key never comes to this computer. */
  requesterRun?: boolean;
  /** Authenticated as the occurrence's requester. */
  credentials?: StoredCredentials;
  /** The daemon's canonical contributed Action executor, shared with interactive callers. */
  scheduledAttachments?: ScheduledComposerAttachments;
  actionExecutor?: Readonly<{ execute: (actionId: ActionId, input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult> }>;
  /** Worker-owned currentness signal for this exact claimed Run attempt. */
  signal?: AbortSignal;
  /** The expiry Home confirmed at each renewal: an unsettled Run can be claimed again from then on. */
  onLeaseRenewed?: (leaseExpiresAt: number) => void;
  /** Origin-neutral workflow coordinator supplied by daemon bootstrap. */
  coordinateWorkflowRun?: ReturnType<typeof createProductionWorkflowRunCoordinator>;
  registerReviewHoldRefresh?: Parameters<ReturnType<typeof createProductionWorkflowRunCoordinator>>[0]['registerReviewHoldRefresh'];
  acquireMachineStartCapacity?: Parameters<ReturnType<typeof createProductionWorkflowRunCoordinator>>[0]['acquireMachineStartCapacity'];
  /** Applies this computer's own unfinished creation setup; its failure ends the Run before any work starts. */
  finishOwnCreationSetup?: (requestId: string, signal: AbortSignal) => Promise<ActionExecuteFailure | null>;
  claimed: ClaimableRunPayload;
}): Promise<ExecuteClaimedRunResult> {
  const {
    machineId,
    claimClient,
    heartbeatMs,
    leaseDurationMs,
    claimed,
  } = params;
  const attempt = claimed.run.attempt;

  const executionController = new AbortController();
  let heartbeat: ReturnType<typeof startAutomationLeaseHeartbeat> | null = null;
  const abortExecution = (reason?: unknown) => {
    heartbeat?.stop();
    if (!executionController.signal.aborted) {
      executionController.abort(reason);
    }
  };
  const abortFromWorker = () => abortExecution(params.signal?.reason);
  if (params.signal?.aborted) {
    abortExecution(params.signal.reason);
  } else {
    params.signal?.addEventListener('abort', abortFromWorker, { once: true });
  }
  const isCurrent = () => !executionController.signal.aborted;
  const workflowCustodyResult = (result: WorkflowClaimCoordinationResult): ExecuteClaimedRunResult => ({
    // Renewal can be refused after the same claim's terminal write. The
    // worker's own cancellation still transfers custody to recovery.
    custodySettled: !params.signal?.aborted
      && isCleanlySettledWorkflowCoordinationResult(result)
      && (isCurrent() || result.settledTerminalCustody === true),
  });
  const claimedAutomationId = claimed.run.automationId;
  const scopedStart = Boolean(claimed.pressedWorkflowStart || claimed.keptStart);
  const settleScopedStart = async (result: WorkflowClaimCoordinationResult) => {
    if (!isCurrent() || !('admission' in result || 'preInitializationFailure' in result)) return;
    const outcome = resolveScopedWorkflowStartRefusal(result);
    await claimClient.failRun({ protocol: 'v3', runId: claimed.run.id, machineId, attempt,
      accountCurrentness: claimed.accountCurrentness, errorDetailEnvelope: null, pressedWorkflowRun: true, ...outcome });
  };
  const settleWorkflowRefusal = async (result: WorkflowClaimCoordinationResult) => {
    if (!isCurrent() || !('preInitializationFailure' in result || 'unreadableStoredContent' in result)) return;
    if ('recipientReason' in result && !isDirectWorkflowRunClaim(claimed)) {
      const encryption = await resolveMatchingAutomationCurrentness({
        signal: executionController.signal,
        expected: claimed.accountCurrentness,
        resolveAutomationAccountEncryption: params.resolveAutomationAccountEncryption,
      });
      if (!isCurrent()) return;
      if (encryption) {
        await claimClient.failRun(createV3RunFailureSettlement({
          machineId,
          claimed,
          accountEncryption: encryption,
          errorCode: result.reason,
          errorMessage: `Workflow Run recipient key is unavailable (${result.recipientReason})`,
          failureCause: {
            phase: 'workflow.trigger_admission',
            errorClass: 'Error',
            errorCode: result.reason,
            httpStatus: null,
            nativeErrorReason: result.recipientReason,
          },
        }));
        return;
      }
    }
    await claimClient.failRun({
      protocol: 'v3', runId: claimed.run.id, machineId, attempt,
      accountCurrentness: claimed.accountCurrentness, errorCode: result.reason, errorDetailEnvelope: null,
    });
  };

  try {
    if (!isCurrent()) return { custodySettled: false };
    const renewLease = async (onProgress: (progress: AutomationLeaseRenewalProgress) => void, renewalDeadlineAtMs: number, signal: AbortSignal) => {
      const leaseExpiresAt = await claimClient.heartbeatRun({
        protocol: claimed.protocol,
        runId: claimed.run.id,
        machineId,
        attempt,
        leaseDurationMs,
        renewalDeadlineAtMs,
        ...(scopedStart ? { pressedWorkflowRun: true } : {}),
        signal,
        onProgress,
      });
      params.onLeaseRenewed?.(leaseExpiresAt);
      return leaseExpiresAt;
    };
    // Claim delivery and receipt replay consume the server-granted lease.
    // The same heartbeat owner handles every renewal, including the first.
    const leaseExpiresAtMs = claimed.run.leaseExpiresAt;
    heartbeat = startAutomationLeaseHeartbeat({
      heartbeatMs, leaseExpiresAtMs, onHeartbeat: renewLease,
      onObservation: observation => {
        if (observation.event === 'renewal_started' || observation.event === 'renewed') return;
        logger.warnLocalFile('[DAEMON AUTOMATION] Claim lease observation', {
          runId: claimed.run.id, machineId, attempt, ...observation,
        });
      },
      onTransientError: (error) => logAutomationWarn('Lease heartbeat failed; retaining the confirmed lease', error, {
        runId: claimed.run.id, automationId: claimedAutomationId,
      }),
      onError: (error) => {
        abortExecution();
        logAutomationWarn('Lease heartbeat failed', error, {
          runId: claimed.run.id,
          automationId: claimedAutomationId,
        });
      },
    });
    if (!isCurrent()) return { custodySettled: false };

    try {
      if (isDirectWorkflowRunClaim(claimed)) {
        if (!params.coordinateWorkflowRun) throw new Error('Workflow Run coordinator is unavailable');
        const result = await params.coordinateWorkflowRun({
          ...toWorkflowClaimForCoordination(claimed),
          registerReviewHoldRefresh: params.registerReviewHoldRefresh,
          acquireMachineStartCapacity: params.acquireMachineStartCapacity,
          signal: executionController.signal,
        });
        if (scopedStart) await settleScopedStart(result);
        else await settleWorkflowRefusal(result);
        return workflowCustodyResult(result);
      }
      if (!scopedStart && params.finishOwnCreationSetup && mayOweCreationSetup(claimed)) {
        const failure = await params.finishOwnCreationSetup(claimed.run.id, executionController.signal);
        if (failure) await failV3ClaimedRunBeforeStart({
          machineId, claimed, claimClient, signal: executionController.signal, isCurrent,
          resolveAutomationAccountEncryption: params.resolveAutomationAccountEncryption,
          errorCode: failure.errorCode, errorMessage: failure.error,
          ...(failure.failureCause === undefined ? {} : { failureCause: failure.failureCause }),
        });
        if (failure || !isCurrent()) return { custodySettled: isCurrent() };
      }
      const coordinateAutomationRun = async (
        inlineAutomationAction?: WorkflowClaimForCoordination['inlineAutomationAction'],
      ) => {
        if (!params.coordinateWorkflowRun) {
          throw new Error('Workflow Run coordinator is unavailable');
        }
        const result = await params.coordinateWorkflowRun({
          ...toWorkflowClaimForCoordination(claimed),
          ...(inlineAutomationAction ? { inlineAutomationAction } : {}),
          registerReviewHoldRefresh: params.registerReviewHoldRefresh,
          acquireMachineStartCapacity: params.acquireMachineStartCapacity,
          signal: executionController.signal,
        });
        if (scopedStart) {
          await settleScopedStart(result);
          return workflowCustodyResult(result);
        }
        await settleWorkflowRefusal(result);
        const spendingLimitDisposition = readWorkflowSpendingLimitDisposition(result);
        if (spendingLimitDisposition) {
          if (isCurrent()) await claimClient.failRun({ protocol: 'v3', runId: claimed.run.id, machineId, attempt,
            accountCurrentness: claimed.accountCurrentness, ...spendingLimitDisposition });
        } else if ('admission' in result && result.admission === 'refused') {
          const previewSaveRequired = result.reason === WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 && result.stage === 'preview_source';
          const issueFields = result.workflowActionInputFields === undefined ? '' : ` (${result.workflowActionInputFields.join(', ')})`;
          const refusalMessage = result.targetUnavailableReason === 'agent_not_installed'
            ? result.agentInstallErrorCode === undefined ? 'Selected Agent is not installed on this Machine (agent_not_installed)'
              : `Could not install the selected Agent on this Machine (${result.agentInstallErrorCode})`
            : readWorkflowProjectFilesCopyProblemCopyV1(result.reason)?.text ?? (
              result.reason === WORKFLOW_PR_HEAD_UNAVAILABLE_V1
                ? readWorkflowOperationProblemCopyV1(WORKFLOW_PR_HEAD_UNAVAILABLE_V1).text
                : result.reason === WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1
                  ? previewSaveRequired ? 'Open the Environment and change a Previews setting, for example turn Previews off and on.'
                    : 'Open the Trigger and save it.'
                  : `Workflow trigger admission refused: ${result.targetUnavailableReason ?? result.workflowInputReason ?? result.reason}${issueFields}`
            );
          const failureCause: ActionFailureCauseV1 | undefined = result.failureCause ?? (result.targetUnavailableReason !== undefined ? {
            phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'target_unavailable', httpStatus: null,
            ...(result.agentInstallErrorCode === undefined ? {} : { nativeErrorReason: result.agentInstallErrorCode }),
            diagnostic: { reason: result.targetUnavailableReason,
              ...(result.targetUnavailablePlatformReason === undefined ? {}
                : { platformReason: result.targetUnavailablePlatformReason }),
              ...(result.targetUnavailableAgentId === undefined ? {} : { agentId: result.targetUnavailableAgentId }),
              ...(result.targetUnavailableSettingSource === undefined ? {}
                : { settingSource: result.targetUnavailableSettingSource }),
              ...(result.targetUnavailableSettingId === undefined ? {} : { settingId: result.targetUnavailableSettingId }) },
          } : result.workflowInputReason !== undefined ? {
            phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'invalid_input', httpStatus: null,
            workflowInputReason: result.workflowInputReason,
          } : previewSaveRequired ? {
            phase: WORKFLOW_TRIGGER_PREVIEW_SOURCE_PHASE_V1, errorClass: 'Error', errorCode: result.reason, httpStatus: null,
          } : undefined);
          await failV3ClaimedRunBeforeStart({
            machineId, claimed, claimClient, signal: executionController.signal, isCurrent,
            resolveAutomationAccountEncryption: params.resolveAutomationAccountEncryption,
            endsWithoutKey: params.requesterRun,
            // Lists read only the code; the sealed detail stays with the Run's own page.
            errorCode: failureCause && 'nativeErrorReason' in failureCause && failureCause.nativeErrorReason === PROFILE_UPGRADE_REQUIRED_V1
              ? PROFILE_UPGRADE_REQUIRED_V1 : result.reason,
            ...(failureCause === undefined ? {} : { failureCause }),
            ...(result.state === 'skipped' ? { terminalState: 'skipped' as const } : {}),
            errorMessage: `${result.message ?? refusalMessage}${result.blockId === undefined ? '' : ` (block ${result.blockId})`}`,
          });
        }
        return workflowCustodyResult(result);
      };
      if (claimed.run.recipeKind === 'composer-v1') {
        const { signal } = executionController;
        const encryption = await resolveMatchingAutomationCurrentness({
          signal, expected: claimed.accountCurrentness,
          resolveAutomationAccountEncryption: params.resolveAutomationAccountEncryption,
        });
        if (!encryption || !isCurrent()) return { custodySettled: false };
        const attemptIdentity = { protocol: 'v3' as const, runId: claimed.run.id, machineId, attempt };
        let accountCurrentness: AutomationAccountCurrentnessWitnessV1 = encryption.witness;
        const fail = async (errorCode: string, producedSessionId?: string, unavailableAttachmentName?: string) => {
          if (!isCurrent()) return { custodySettled: false };
          const errorDetailEnvelope = unavailableAttachmentName
            ? createV3RunFailureSettlement({
              machineId, claimed, accountEncryption: encryption, errorCode, errorMessage: unavailableAttachmentName,
            }).errorDetailEnvelope : null;
          await claimClient.failRun({
            ...attemptIdentity, accountCurrentness, producedSessionId, errorCode, errorDetailEnvelope,
          });
          return { custodySettled: isCurrent() };
        };
        const parsed = parseAutomationRunExecutionRecipeV1(claimed.run.executionInputEnvelope);
        const { scopeSessionId } = claimed.automation;
        if (scopeSessionId === undefined || parsed.kind !== 'available'
          || (parsed.recipe.target.kind !== 'composerMessage' && parsed.recipe.target.kind !== 'composerSessionStart')) {
          return await fail('invalid_template');
        }
        const { template, target } = parsed.recipe;
        const opened = await openAutomationComposerTemplateV1({ template, target, scopeSessionId, encryption });
        if (!isCurrent()) return { custodySettled: false };
        if (opened.kind !== 'available') return await fail('invalid_template');
        if (!params.credentials || !claimClient.startRun || !claimClient.succeedRun) return await fail('target_unavailable');

        const started = await claimClient.startRun({ ...attemptIdentity, accountCurrentness });
        if (!started || !isCurrent()) return { custodySettled: false };
        accountCurrentness = started;
        const { deliverAutomationComposerRun } = await import('./automationComposerRun');
        if (!isCurrent()) return { custodySettled: false };
        const { cause } = claimed.run;
        const result = await deliverAutomationComposerRun({
          composer: opened.composer, attempt, credentials: params.credentials,
          birthRecoveryOnly: claimed.run.composerBirthRecoveryOnly,
          caller: { kind: 'automationRun', runId: claimed.run.id, automationId: claimed.run.automationId, cause },
          scheduledFor: cause.kind === 'trigger' && cause.triggerKind === 'schedule' ? cause.evidence.scheduledFor : undefined,
          actionExecutor: params.actionExecutor, scheduledAttachments: params.scheduledAttachments, signal,
        });
        if (!isCurrent() || result.kind === 'unconfirmed') return { custodySettled: false };
        if (result.kind === 'refused') return await fail(result.code, result.producedSessionId, result.unavailableAttachmentName);
        await claimClient.succeedRun({ ...attemptIdentity, accountCurrentness, producedSessionId: result.producedSessionId });
        const handles = opened.composer.stagedAttachments;
        if (handles?.length && params.scheduledAttachments && claimed.run.automationId) {
          const accountId = readAccountIdFromToken(params.credentials.token);
          if (accountId) await releaseConfirmedScheduledAttachmentClaims(params.scheduledAttachments.stages,
            { accountId, automationId: claimed.run.automationId }, handles);
        }
        return { custodySettled: isCurrent() };
      }
      if (claimed.run.recipeKind === 'action-v1') {
        const encryption = await resolveMatchingAutomationCurrentness({
          signal: executionController.signal, expected: claimed.accountCurrentness,
          resolveAutomationAccountEncryption: params.resolveAutomationAccountEncryption,
        });
        if (!encryption || !isCurrent()) return { custodySettled: false };
        let settlementCurrentness: AutomationAccountCurrentnessWitnessV1 = encryption.witness;
        const fail = async (errorCode: string, errorMessage: string, failureCause?: ActionFailureCauseV1) => {
          if (isCurrent()) await claimClient.failRun({ ...createV3RunFailureSettlement({
            machineId, claimed, accountEncryption: encryption, errorCode, errorMessage, failureCause,
          }), accountCurrentness: settlementCurrentness });
        };
        const { executionInputEnvelope } = claimed.run;
        const parsed = parseAutomationRunExecutionRecipeV1(executionInputEnvelope);
        if (executionInputEnvelope === null || parsed.kind !== 'available') {
          await fail('invalid_template', 'Automation Action recipe is invalid');
          return { custodySettled: isCurrent() };
        }
        const recipe = parsed.recipe;
        let openedContent: Readonly<{ template: unknown; triggerEvidence: unknown }> | undefined;
        if (isAvailableE2eeAutomationAccountEncryptionV1(encryption) && recipe.template.t === 'encrypted') {
          const reader = createAutomationStoredContentReader(encryption, executionController.signal);
          try {
            openedContent = {
              template: await reader.openEnvelope(recipe.template, 'automation_template_payload', 'trusted_stored_field'),
              triggerEvidence: recipe.triggerEvidence?.t === 'encrypted'
                ? await reader.openEnvelope(recipe.triggerEvidence, 'automation_trigger_evidence') : null,
            };
          } finally {
            reader.dispose();
          }
        }
        if (!isCurrent()) return { custodySettled: false };
        const materialized = materializeAutomationRunExecutionRecipeV1({ recipe,
          cause: claimed.run.cause, accountCurrentness: encryption.witness, runId: claimed.run.id, openedContent });
        if (materialized.kind !== 'available' || materialized.target.kind !== 'contributedAction') {
          await fail('invalid_template', 'Automation Action input is unavailable or invalid');
          return { custodySettled: isCurrent() };
        }
        const actionId = formatQualifiedPluginActionId(materialized.target.action);
        if (claimed.run.cause.kind !== 'manual' && readWorkflowPaidWorkAction(actionId, materialized.target.input)) {
          if (!isWorkflowJsonObject(materialized.target.input)) {
            await fail('invalid_input', 'Paid Automation Action input must be an object');
            return { custodySettled: isCurrent() };
          }
          return await coordinateAutomationRun({
            actionId, input: materialized.target.input,
            triggerEvidence: openedContent?.triggerEvidence
              ?? (recipe.triggerEvidence?.t === 'plain' ? recipe.triggerEvidence.v : null),
          });
        }
        if (!params.actionExecutor || !claimClient.startRun || !claimClient.succeedRun) {
          await fail('target_unavailable', 'Automation Action executor is unavailable');
          return { custodySettled: isCurrent() };
        }
        const started = await claimClient.startRun({ protocol: 'v3', runId: claimed.run.id,
          machineId, attempt, accountCurrentness: encryption.witness });
        if (!started || !isCurrent()) return { custodySettled: false };
        settlementCurrentness = started;
        const result = await params.actionExecutor.execute('action.invoke', {
          action: materialized.target.action, input: materialized.target.input,
        }, { surface: 'agent', authority: 'account_automation', signal: executionController.signal,
          actionCaller: { kind: 'automationRun', runId: claimed.run.id,
            automationId: claimed.run.automationId, cause: claimed.run.cause } });
        if (!isCurrent()) return { custodySettled: false };
        if (result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
          await fail('approval_required', 'Automation Action requires present-user approval');
        } else if (result.ok) {
          await claimClient.succeedRun({ protocol: 'v3', runId: claimed.run.id,
            machineId, attempt, accountCurrentness: started });
        } else {
          await fail(result.errorCode, result.error, result.failureCause);
        }
        return { custodySettled: isCurrent() };
      }
      if (claimed.run.recipeKind === 'workflow-v2'
        || (claimed.run.recipeKind === 'legacy' && claimed.run.executionInputEnvelope !== null)) {
        return await coordinateAutomationRun();
      }
      // Definitions convert through the Account owner. Already-frozen ordinary
      // predecessor input enters that same Workflow admission owner above;
      // unsupported historical shapes never gain a second execution authority.
      await failV3ClaimedRunBeforeStart({
        machineId, claimed, claimClient, signal: executionController.signal, isCurrent,
        resolveAutomationAccountEncryption: params.resolveAutomationAccountEncryption,
        endsWithoutKey: params.requesterRun,
        errorCode: 'invalid_template',
        errorMessage: 'Automation Run requires a Workflow execution recipe',
      });
      return { custodySettled: isCurrent() };
    } catch (error) {
      // Transport failures leave the exact delivery eligible for recovery by its next claim.
      if (!isDirectWorkflowRunClaim(claimed) && claimed.run.recipeKind === 'composer-v1') return { custodySettled: false };
      // The canonical execution owner retains target outcomes and recovery.
      // A failed dispatch leaves the incumbent lease available for reclaim,
      // unless a deterministic JS executor defect prevents recovery on reclaim.
      if (isCurrent()) {
        logAutomationWarn('Automation Run execution failed before a proven terminal outcome', error, {
          runId: claimed.run.id,
          automationId: claimedAutomationId,
        });
        const deterministicDefect = error instanceof TypeError
          || error instanceof ReferenceError
          || error instanceof SyntaxError
          || error instanceof RangeError
          || error instanceof URIError
          || error instanceof EvalError;
        if (deterministicDefect && scopedStart && !isDirectWorkflowRunClaim(claimed)) {
          await settleScopedStart({ state: 'failed', reason: 'admission_unavailable', admission: 'refused' }).catch(() => undefined);
        } else if (deterministicDefect && !isDirectWorkflowRunClaim(claimed)) {
          try {
            const defectMessage = (error.message.trim().length > 0
              ? `${error.name}: ${error.message.trim()}`
              : error.name).slice(0, 500);
            const currentness = await resolveMatchingAutomationCurrentness({
              signal: executionController.signal,
              expected: claimed.accountCurrentness,
              resolveAutomationAccountEncryption: params.resolveAutomationAccountEncryption,
            });
            if (isCurrent()) {
              await claimClient.failRun(currentness
                ? createV3RunFailureSettlement({
                  machineId,
                  claimed,
                  accountEncryption: currentness,
                  errorCode: 'workflow_execution_failed',
                  errorMessage: defectMessage,
                })
                : {
                  protocol: 'v3',
                  runId: claimed.run.id,
                  machineId,
                  attempt,
                  accountCurrentness: claimed.accountCurrentness,
                  errorCode: 'workflow_execution_failed',
                  errorDetailEnvelope: null,
                });
              return { custodySettled: isCurrent() };
            }
          } catch {
            // If the Run already initialized or storage refused settlement,
            // fall through so lease recovery remains intact.
          }
        }
      }
      return { custodySettled: false };
    }
  } finally {
    heartbeat?.stop();
    params.signal?.removeEventListener('abort', abortFromWorker);
  }
}
