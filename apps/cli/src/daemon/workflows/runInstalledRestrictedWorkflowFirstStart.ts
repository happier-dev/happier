import { randomBytes } from 'node:crypto';
import {
  automationRunGrantXWingContextV1,
  type AutomationV3WorkerClaimRequest,
} from '@happier-dev/protocol/automations/automationApiV3';
import {
  openMachineSecretGrantBoxV1,
  verifyPinnedHostedRestrictedRunGrantOriginV2,
  type RestrictedArmingDelegationV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { openAutomationRunSignInsV1 } from '@happier-dev/protocol/automations/automationRunSignInsV1';
import { WORKFLOW_START_FILTERED_V1, WorkflowStartRefusalCodeV1Schema } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sameAutomationAccountContentIdentityV1, type AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';

import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { logger } from '@/ui/logger';
import type { AutomationWorkerHandle } from '../automation/automationWorker';
import type { LiveWorkListenerV1 } from '../lifecycle/managedActivity';
import type { AutomationClaimClient } from '../automation/automationClaimClient';
import type { WorkflowClaimCoordinationResult } from './production';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { invalidateActiveAutomationRun, type ActiveAutomationRun } from '../automation/automationRunInvalidation';
import { startAutomationLeaseHeartbeat } from '../automation/automationLeaseHeartbeat';
import type { RestrictedWorkflowFirstStart } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { WorkflowClaimForCoordination } from './worker';
import { useTeamArmedWorkflowFirstStart } from './restrictedWorkflowRunClaimPlaintext';

type RunGrant = NonNullable<AutomationV3WorkerClaimRequest['restrictedRunGrant']>;
type RegisteredInstallation = Readonly<{
  serverId: string;
  homeId: string;
  accountId: string;
  machineId: string;
  installationId: string;
}>;
type ClaimedRun = Readonly<{ run: Readonly<{ id: string; attempt: number }>; accountCurrentness: AutomationAccountCurrentnessWitnessV1 }>;
const unavailable = { state: 'failed', reason: 'content_unavailable', admission: 'refused' } as const;
const rearmRequired = { state: 'failed', reason: 'automation_rearm_required', admission: 'refused' } as const;

type PrivateFirstStartTransport = RegisteredInstallation & Readonly<{
  leaseDurationMs: number;
  loadInstallationXWingSeed: () => Promise<Uint8Array>;
  claimRun: AutomationClaimClient['claimRun'];
  failRun: AutomationClaimClient['failRun'];
  /** `start` is what the person sealed for this Run. It carries the Run's key each time this computer takes the Run. */
  coordinate: (claim: WorkflowClaimForCoordination, start: RestrictedWorkflowFirstStart) => Promise<WorkflowClaimCoordinationResult>;
  signal?: AbortSignal;
}>;
type ManagedFirstStart = Readonly<{
  managedEnrollment?: Readonly<{ managedId: string; requestId: string }>;
  heartbeatRun: AutomationClaimClient['heartbeatRun'];
  /** Runs the setup that came inside the start, on this computer alone. Returns its error code, or null when it is done. */
  finishCreationSetup?: (setup: Readonly<{ creationSetup: NonNullable<RestrictedWorkflowFirstStart['creationSetup']>;
    delegation: RestrictedArmingDelegationV1; requestId: string; signal: AbortSignal }>) => Promise<string | null>;
  /** The setup this process started. It goes on while a Pause takes the Run away, and Continue joins its result. */
  creationSetupRun?: { result?: Promise<string | null> };
  /** Hands over what a Stop or an answered Wait needs to reach the Run while its steps are working. */
  onActive?: (run: ActiveAutomationRun) => void;
}> & (
  | Readonly<{ hostedDelegation: RestrictedArmingDelegationV1; readGrant?: never;
    installationPublicFacts: Pick<MachineInstallationPublicFactsV1, 'installationEd25519Pk' | 'installationXWingPk'> }>
  | Readonly<{ hostedDelegation?: never;
    readGrant: (scope: RegisteredInstallation & Readonly<{ runId: string; automationRunId: string }>) => Promise<RunGrant | null> }>
);
type TeamFirstStart = Readonly<{
  teamArmedRunId: string;
  loadInstallationEd25519SecretKey: () => Promise<Uint8Array>;
}>;

/** Runs with the exact installed identity on the private first-claim path. */
export async function runInstalledRestrictedWorkflowFirstStart(input: PrivateFirstStartTransport & (ManagedFirstStart | TeamFirstStart)):
  Promise<WorkflowClaimCoordinationResult | null> {
  if ('teamArmedRunId' in input) return await runInstalledTeamArmedFirstStart(input);
  let claimed: ClaimedRun | undefined;
  const result = await runInstalledManagedFirstStart(input, claim => { claimed = claim; });
  if (!claimed || !result || !('admission' in result || 'preInitializationFailure' in result)) return result;
  // Only this computer knows that its start was refused. The Home ends the Run and deletes the computer made for it.
  // A failed report throws, so this computer asks for the Run again when it reconnects or restarts.
  const outcome = result.state === 'skipped' ? { terminalState: 'skipped' as const, errorCode: WORKFLOW_START_FILTERED_V1 }
    : { errorCode: WorkflowStartRefusalCodeV1Schema.safeParse(result.reason).data ?? 'admission_unavailable' };
  logger.warnLocalFile('[Workflow] This computer refused the Run\'s start', { runId: claimed.run.id, ...outcome });
  input.signal?.throwIfAborted();
  await input.failRun({ protocol: 'v3', runId: claimed.run.id, machineId: input.machineId, attempt: claimed.run.attempt,
    accountCurrentness: claimed.accountCurrentness, errorDetailEnvelope: null, ...outcome });
  return result;
}

async function runInstalledManagedFirstStart(input: PrivateFirstStartTransport & ManagedFirstStart, onClaimed: (claim: ClaimedRun) => void):
  Promise<WorkflowClaimCoordinationResult | null> {
  const { managedEnrollment, serverId, homeId, accountId, machineId, installationId, hostedDelegation, signal } = input;
  if (!managedEnrollment) return null;
  const { requestId: runId, managedId } = managedEnrollment;
  signal?.throwIfAborted();
  const matchesInstallationAndRun = (grant: RunGrant) => grant.homeId === homeId && grant.accountId === accountId
    && grant.machineId === machineId && grant.installationId === installationId
    && grant.runId === runId && grant.automationRunId === runId && grant.managedId === managedId;
  const localGrant = await input.readGrant?.({
    serverId, homeId, accountId, machineId, installationId, runId, automationRunId: runId,
  });
  if (!hostedDelegation && !localGrant) return null;
  if (localGrant && !matchesInstallationAndRun(localGrant)) return unavailable;
  signal?.throwIfAborted();
  const claim = await input.claimRun({
    machineId, scope: 'workflow', leaseDurationMs: input.leaseDurationMs,
    ...(localGrant ? { restrictedRunGrant: localGrant } : {}),
  }).catch(error => {
    if (hostedDelegation && readAxiosResponseErrorCode(error) === rearmRequired.reason) return null;
    throw error;
  });
  if (!claim) return rearmRequired;
  const { run, automation } = claim;
  if (run === null && automation === null) return null;
  if (run?.id === runId) onClaimed({ run, accountCurrentness: claim.accountCurrentness });
  const hostedGrant = 'restrictedRunGrant' in claim ? claim.restrictedRunGrant : undefined;
  if (hostedDelegation) {
    if (!hostedGrant || !matchesInstallationAndRun(hostedGrant)) return rearmRequired;
    const { sealedContent, originProof, automationId, templateVersion, armingGrantId } = hostedGrant;
    if (!await verifyPinnedHostedRestrictedRunGrantOriginV2({
      scope: { homeId, accountId, machineId, installationId, ...input.installationPublicFacts,
        automationId, templateVersion, armingGrantId, runId, automationRunId: runId, managedId },
      sealedContent, proof: originProof, delegation: hostedDelegation,
    })) return rearmRequired;
  }
  const grant = hostedDelegation ? hostedGrant : localGrant;
  if (!grant) return unavailable;
  if (!run || !automation || run.automationId === null || run.id !== runId
    || run.automationId !== grant.automationId || automation.id !== grant.automationId
    || run.recipeKind !== 'workflow-v2' || run.executionInputEnvelope === null) return unavailable;

  // Home has verified the Account proof and exact claimed attempt before the private open.
  signal?.throwIfAborted();
  const seed = await input.loadInstallationXWingSeed();
  let plaintext: Uint8Array | null;
  let accounts: WorkflowRunSignInsV1['accounts'] | null = [];
  const sealedSignIns = 'sealedRunSignIns' in claim ? claim.sealedRunSignIns : undefined;
  try {
    plaintext = await openMachineSecretGrantBoxV1({ sealedContent: grant.sealedContent,
      recipientXWingSeed: seed, context: automationRunGrantXWingContextV1(grant) });
    if (sealedSignIns) accounts = await openAutomationRunSignInsV1({ sealedSignIns, recipientXWingSeed: seed, grant });
  } finally {
    seed.fill(0);
  }
  if (!plaintext) return unavailable;
  const parsed = accounts && readRestrictedWorkflowRunClaimPlaintext(plaintext, grant, accounts);
  plaintext.fill(0);
  // Only the person's own arm brings a setup, and only the Preset it names.
  if (!parsed || (parsed.creationSetup && !hostedDelegation)) return unavailable;
  const lease = new AbortController();
  const storageSignal = signal ? AbortSignal.any([signal, lease.signal]) : lease.signal;
  const stop = new AbortController();
  const active: ActiveAutomationRun & { refreshReviewHolds?: () => void } = { runId, attempt: run.attempt, controller: stop };
  const { heartbeatRun, leaseDurationMs } = input;
  const heartbeat = startAutomationLeaseHeartbeat({
    heartbeatMs: leaseDurationMs / 2, leaseExpiresAtMs: run.leaseExpiresAt,
    onHeartbeat: (onProgress, renewalDeadlineAtMs, renewalSignal) => heartbeatRun({ protocol: 'v3', runId, machineId,
      attempt: run.attempt, leaseDurationMs, renewalDeadlineAtMs, signal: renewalSignal, onProgress }),
    onError: error => lease.abort(error),
  });
  try {
    signal?.throwIfAborted();
    input.onActive?.(active);
    const runSignal = AbortSignal.any([storageSignal, stop.signal]);
    // Before anything looks at this computer: setup makes the folders and tools the steps expect. When this process
    // hasn't started the setup of a Run taken a second time, it was interrupted, and half a setup isn't continued.
    const setupRun = input.creationSetupRun ?? {};
    const creationSetupFailure = !parsed.creationSetup || !hostedDelegation ? null
      : await (setupRun.result ??= run.attempt > 1 || run.workflowAcceptedSnapshotEnvelope !== undefined
        ? Promise.resolve('machine_setup_setup_failed')
        : input.finishCreationSetup ? input.finishCreationSetup({ creationSetup: parsed.creationSetup,
          delegation: hostedDelegation, requestId: runId, signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
        }).catch(error => { delete setupRun.result; throw error; })
          : Promise.resolve('machine_setup_operation_unavailable'));
    lease.signal.throwIfAborted();
    return await input.coordinate({ runId, automationId: automation.id, automationName: automation.name,
      attempt: run.attempt, expectedRevision: run.revision, accountCurrentness: claim.accountCurrentness,
      definitionEnvelope: run.executionInputEnvelope, automationCause: run.cause, causeWorkDepth: run.causeWorkDepth,
      scopeSessionId: automation.scopeSessionId, workflowDefinitionId: automation.workflowDefinitionId,
      ...(creationSetupFailure === null ? {} : { creationSetupFailure }),
      // A Run whose start is already accepted goes on like any other claimed Run.
      ...(run.workflowAcceptedSnapshotEnvelope === undefined ? { restrictedFirstStart: { ...parsed, grant } } : { restrictedRunGrant: grant,
        acceptedEnvelope: run.workflowAcceptedSnapshotEnvelope, lastSucceededRun: run.lastSucceededRun,
        automationEvidenceEnvelope: run.automationEvidenceEnvelope, triggerDefinitionEnvelope: run.triggerDefinitionEnvelope,
        ...(run.workflowResumeRequestedRevision === undefined ? {} : { workflowResumeRequestedRevision: run.workflowResumeRequestedRevision }),
      }), signal: runSignal, storageSignal,
      registerReviewHoldRefresh: refresh => { active.refreshReviewHolds = () => { void refresh().catch(error =>
        logger.warnLocalFile('[workflow] Refreshing the review holds failed', error)); }; } }, parsed);
  } finally {
    heartbeat.stop();
    parsed.runDataKey.fill(0);
  }
}

async function runInstalledTeamArmedFirstStart(input: PrivateFirstStartTransport & TeamFirstStart):
  Promise<WorkflowClaimCoordinationResult | null> {
  const { teamArmedRunId: runId, homeId, accountId, machineId, installationId, signal } = input;
  signal?.throwIfAborted();
  const claim = await input.claimRun({ machineId, teamArmedRunId: runId, scope: 'workflow',
    leaseDurationMs: input.leaseDurationMs }).catch(error => {
    if (readAxiosResponseErrorCode(error) === rearmRequired.reason) return null;
    throw error;
  });
  if (claim === null) return rearmRequired;
  const { run, automation } = claim;
  if (run === null && automation === null) return null;
  if (!run || !automation || !('teamArmedStart' in claim) || !claim.teamArmedStart) return rearmRequired;
  const { teamArmedStart: start } = claim;
  const { frozenInputs, grant, teamController } = start;
  const { installation } = teamController;
  const occurrence = frozenInputs.triggerOccurrence;
  if (installation.homeId !== homeId || installation.accountId !== accountId || installation.machineId !== machineId
    || installation.installationId !== installationId || run.id !== runId
    || automation.id !== grant.automationId || automation.scopeSessionId != null
    || run.automationId !== grant.automationId || grant.accountId === accountId || grant.homeId !== homeId
    || run.recipeKind !== 'workflow-v2' || run.executionInputEnvelope !== frozenInputs.definitionEnvelope
    || frozenInputs.runId !== runId || frozenInputs.automationRunId !== runId
    || run.workflowAcceptedSnapshotEnvelope !== undefined
    || !sameAutomationAccountContentIdentityV1(claim.accountCurrentness, frozenInputs.accountCurrentness)) return rearmRequired;
  if (occurrence && (run.cause.kind !== 'trigger' || occurrence.triggerRevision !== run.cause.triggerRevision
    || occurrence.triggerId !== run.cause.triggerId || occurrence.occurrenceKey !== run.cause.occurrenceKey)) return rearmRequired;
  if (run.cause.kind !== 'manual' && (run.cause.kind !== 'trigger' || (run.cause.triggerKind !== 'schedule' && !occurrence))) {
    return rearmRequired;
  }

  signal?.throwIfAborted();
  const installationXWingSeed = await input.loadInstallationXWingSeed();
  let result: WorkflowClaimCoordinationResult | null;
  try {
    const installationEd25519SecretKey = await input.loadInstallationEd25519SecretKey();
    try {
      result = await useTeamArmedWorkflowFirstStart({ ...start, installationXWingSeed, installationEd25519SecretKey,
        randomBytes, signal, use: async material => await input.coordinate({ runId, automationId: automation.id,
          automationName: automation.name, attempt: run.attempt, expectedRevision: run.revision,
          accountCurrentness: claim.accountCurrentness, definitionEnvelope: run.executionInputEnvelope ?? undefined,
          automationCause: run.cause, causeWorkDepth: run.causeWorkDepth, workflowDefinitionId: automation.workflowDefinitionId,
          restrictedFirstStart: { ...material, accountCurrentness: claim.accountCurrentness, teamArmingGrantId: grant.armingGrantId }, signal,
        }, material),
      });
    } finally {
      installationEd25519SecretKey.fill(0);
    }
  } finally {
    installationXWingSeed.fill(0);
  }
  if (result !== null) return result;
  signal?.throwIfAborted();
  await input.failRun({ protocol: 'v3', runId, machineId, attempt: run.attempt,
    accountCurrentness: claim.accountCurrentness, errorCode: rearmRequired.reason, errorDetailEnvelope: null });
  return rearmRequired;
}

/** The registered guest receives the exact assignment over its existing Machine socket. */
export function createInstalledRestrictedWorkflowFirstStartWorker(input:
  PrivateFirstStartTransport & ManagedFirstStart & Readonly<{
    canStart: () => boolean | Promise<boolean>;
    reportResult: (result: WorkflowClaimCoordinationResult) => void;
    reportError: (error: unknown) => void;
  }>): AutomationWorkerHandle {
  const lifetime = new AbortController();
  const signal = input.signal ? AbortSignal.any([lifetime.signal, input.signal]) : lifetime.signal;
  const listeners = new Set<LiveWorkListenerV1>();
  const runId = input.managedEnrollment?.requestId;
  let inFlight: Promise<void> | undefined;
  let received = false;
  let dispatchPending = false;
  let announcedInFlight = false;
  let retryAfterLease = false;
  let cancelRetry: (() => void) | undefined;
  let transportUnknown = false;
  let settled = false;
  let paused = false;
  let active: ActiveAutomationRun | null = null;
  const creationSetupRun = {};
  const start = () => {
    if (!received || inFlight || settled || paused || signal.aborted) return;
    dispatchPending = false;
    announcedInFlight = false;
    inFlight = Promise.resolve().then(async () => {
      if (!await input.canStart() || paused || signal.aborted) return;
      const result = await runInstalledRestrictedWorkflowFirstStart({ ...input, signal, creationSetupRun, onActive: run => { active = run; } });
      transportUnknown = false;
      if (result === null) {
        if (announcedInFlight) dispatchPending = true;
        // After a restart the stopped process may still hold the Run, at most for one lease.
        else if (retryAfterLease) cancelRetry = armDeadlineTimer(Date.now() + input.leaseDurationMs, start);
        retryAfterLease = false;
        return;
      }
      // The person's answer or Continue brings this Run back to this computer.
      settled = result.state !== 'waiting_for_review' && result.state !== 'paused';
      input.reportResult(result);
    }).catch(error => {
      if (!signal.aborted) {
        transportUnknown = true;
        input.reportError(error);
      }
    }).finally(() => {
      active = null;
      inFlight = undefined;
      if (dispatchPending) start();
      for (const listener of listeners) listener('observation');
    });
    for (const listener of listeners) listener();
  };
  return {
    liveWorkProducer: {
      read: async () => {
        await inFlight;
        return { coverage: transportUnknown ? 'unknown' : 'complete', items: [] };
      },
      subscribe: listener => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    stop: async () => {
      lifetime.abort();
      cancelRetry?.();
      await inFlight;
    },
    refreshAssignments: async () => {},
    catchUp: async () => {
      received = true;
      dispatchPending = true;
      cancelRetry?.();
      retryAfterLease = true;
      start();
    },
    handleServerUpdate: update => {
      const { body } = update;
      if (body.t === 'automation-run-updated' && body.workflowControl) {
        invalidateActiveAutomationRun({ update, active, machineId: input.machineId });
      }
      if (!runId || body.t !== 'automation-run-updated' || body.state !== 'queued'
        || body.targetMachineId !== input.machineId || body.runId !== runId) return;
      received = true;
      if (!inFlight || (body.attempt ?? 0) > 0) dispatchPending = true;
      else announcedInFlight = true;
      start();
    },
    pause: () => { paused = true; },
    resume: () => { paused = false; start(); },
  };
}
