import { createWorkflowCleanupStop } from './workflowCleanupStop';
import { randomBytes } from 'node:crypto';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  automationRunGrantXWingContextV1,
  DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE,
  isTerminalAutomationRunStateV3,
  type AutomationV3WorkerClaimRequest,
} from '@happier-dev/protocol/automations/automationApiV3';
import {
  openMachineSecretGrantBoxV1,
  verifyPinnedHostedRestrictedRunGrantOriginV2,
  type RestrictedArmingDelegationV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { openAutomationKeptConversationEvidenceV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { openAutomationRunSignInsV1, type HandedOverRunSignInsV1 } from '@happier-dev/protocol/automations/automationRunSignInsV1';
import { isWorkflowProjectFilesCopyRefusalV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { isPlainRestrictedBackgroundStartBindingV1, readRestrictedWorkflowReviewStartBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { UNSEALED_PLAIN_GUEST_START_OMISSIONS_V1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { isRestrictedWorkflowStartBindingV1, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { RestrictedWorkflowBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { WorkflowRunProviderSignInsV1, WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';

import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AutomationWorkerHandle } from '../automation/automationWorker';
import type { LiveWorkListenerV1 } from '../lifecycle/managedActivity';
import type { AutomationClaimClient } from '../automation/automationClaimClient';
import type { AutomationClaimedRunPayload } from '../automation/automationTypes';
import type { WorkflowClaimCoordinationResult } from './production';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { invalidateActiveAutomationRun, type ActiveAutomationRun } from '../automation/automationRunInvalidation';
import { startAutomationLeaseHeartbeat } from '../automation/automationLeaseHeartbeat';
import { resolveScopedWorkflowStartRefusal } from '../automation/automationRunExecutor';
import {
  deriveKeptWorkflowObservationKeyV1, openAutomationKeptStartMaterialV1, readRestrictedWorkflowRunClaimPlaintext, useArmedWorkflowRunClaimV1,
  type KeptWorkflowSessionV1, type RestrictedWorkflowFirstStart,
} from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { toWorkflowClaimForCoordination, type WorkflowClaimForCoordination } from './worker';
import { openClaimedPlainWorkflowSignIns, openClaimedRestrictedWorkflowBirth, sealKeptRunStartEnvironments } from './restrictedWorkflowRunClaimPlaintext';
import { readKeptSignInsForStart } from '../connectedServices/sessionGrants/lendConnectedAccounts';

type RunGrant = NonNullable<AutomationV3WorkerClaimRequest['restrictedRunGrant']>;
type RegisteredInstallation = Readonly<{
  serverId: string;
  homeId: string;
  accountId: string;
  machineId: string;
  installationId: string;
}>;
type ClaimedRun = Readonly<{ run: Readonly<{ id: string; attempt: number }>; accountCurrentness: AutomationAccountCurrentnessWitnessV1; pressedWorkflowRun?: true }>;
/** One time this computer has the Run. The Home may take it away meanwhile, or the lease ends. */
type RunHold = { claim?: ClaimedRun; readonly lost: AbortController; readonly takenAway: AbortController };
/** The start broke off without an answer about it, so this computer takes the Run again once its lease has ended. */
class StartInterruptedError extends Error {}
const readHomeError = (error: unknown) => classifyServerEndpointError(error, { allowMessageHeuristics: false });
/** The Home answered no. Asking again gives the same answer. */
const isHomeRefusal = (error: unknown) => ['auth_failed', 'client_error'].includes(readHomeError(error).kind);
/** No answer from the Home, also when a step reports it as its own failure. */
const isConnectionLost = (error: unknown) => readHomeError(error).retryable || parseActionExecuteFailure(error)?.errorCode === 'server_unreachable';
/** What went wrong, for this computer's own log: no request content, no key and no task. */
export function describeRestrictedStartError(error: unknown): Record<string, unknown> {
  const cause = error instanceof StartInterruptedError ? error.cause : error;
  const { workflowStorageOperation } = (typeof cause === 'object' && cause !== null ? cause : {}) as { workflowStorageOperation?: { operation?: unknown } };
  return { ...serializeAxiosErrorForLog(cause),
    ...(typeof workflowStorageOperation?.operation === 'string' ? { operation: workflowStorageOperation.operation } : {}) };
}
const unavailable = { state: 'failed', reason: 'content_unavailable', admission: 'refused' } as const;
const rearmRequired = { state: 'failed', reason: 'automation_rearm_required', admission: 'refused' } as const;

type PrivateFirstStartTransport = RegisteredInstallation & Readonly<{
  leaseDurationMs: number;
  loadInstallationXWingSeed: () => Promise<Uint8Array>;
  claimRun: AutomationClaimClient['claimRun'];
  failRun: AutomationClaimClient['failRun'];
  heartbeatRun: AutomationClaimClient['heartbeatRun'];
  signal?: AbortSignal;
  /** Hands over what a Stop or an answered Wait needs to reach the Run while its steps are working. */
  onActive?: (run: ActiveAutomationRun, accountId: string) => void;
  /** Earlier starts that broke off here. If the same Run breaks off again, it ends with the reason. */
  interruptedRunIds?: Set<string>;
}>;
export type PressedRestrictedWorkflowStart = Readonly<{
  machineAdmission: SocketRpcMachineAdmissionContextV1;
  birth: RestrictedWorkflowBirthV1 | null;
  /** The accepted start, when it names the Review this Run belongs to. */
  reviewStart?: ExternalActionExecutionAuthorizationV1;
  providerSignIns?: WorkflowRunProviderSignInsV1;
  signIns?: WorkflowRunSignInsV1;
  kept?: Readonly<{ mode: 'plain'; signIns?: WorkflowRunSignInsV1; launchFacts: RestrictedWorkflowFirstStart['launchFacts'];
    roles?: RestrictedWorkflowFirstStart['roles']; approvalProfiles?: RestrictedWorkflowFirstStart['approvalProfiles'];
    launchProfiles?: RestrictedWorkflowFirstStart['launchProfiles']; jobPresetWorkSettings?: RestrictedWorkflowFirstStart['jobPresetWorkSettings'] }>
    | Readonly<{ mode: 'e2ee'; homeId: string; start: RestrictedWorkflowFirstStart; namedSessions?: readonly KeptWorkflowSessionV1[] }>;
}>;
type PressedFirstStart = Readonly<{
  managedEnrollment?: undefined;
  coordinate: (claim: WorkflowClaimForCoordination, start: PressedRestrictedWorkflowStart) => Promise<WorkflowClaimCoordinationResult>;
}>;
type ManagedFirstStart = Readonly<{
  managedEnrollment: Readonly<{ managedId: string; requestId: string }>;
  /** The sealed start carries this Run's key each time the computer takes the Run. */
  coordinate: (claim: WorkflowClaimForCoordination, start: RestrictedWorkflowFirstStart) => Promise<WorkflowClaimCoordinationResult>;
  /** Runs the setup that came inside the start, on this computer alone. Returns its error code, or null when it is done. */
  finishCreationSetup?: (setup: Readonly<{ creationSetup: NonNullable<RestrictedWorkflowFirstStart['creationSetup']>;
    delegation: RestrictedArmingDelegationV1; requestId: string; signal: AbortSignal }>) => Promise<string | null>;
  /** The setup this process started. It goes on while a Pause takes the Run away, and Continue joins its result. */
  creationSetupRun?: { result?: Promise<string | null> };
}> & (
  | Readonly<{ hostedDelegation: RestrictedArmingDelegationV1; readGrant?: never;
    installationPublicFacts: Pick<MachineInstallationPublicFactsV1, 'installationMlDsa65Pk' | 'installationXWingPk'> }>
  | Readonly<{ hostedDelegation?: never;
    readGrant: (scope: RegisteredInstallation & Readonly<{ runId: string; automationRunId: string }>) => Promise<RunGrant | null> }>
);

/** Runs with the exact installed identity on the private first-claim path. */
export async function runInstalledRestrictedWorkflowFirstStart(input: PrivateFirstStartTransport & (ManagedFirstStart | PressedFirstStart)):
  Promise<WorkflowClaimCoordinationResult | null> {
  const hold: RunHold = { lost: new AbortController(), takenAway: new AbortController() };
  let result: WorkflowClaimCoordinationResult | null;
  let brokeOff: StartInterruptedError | undefined;
  try {
    result = input.managedEnrollment === undefined
      ? await runInstalledPressedFirstStart(input, hold)
      : await runInstalledManagedFirstStart(input, hold);
  } catch (error) {
    if (!hold.claim || input.signal?.aborted) throw error;
    // Paused, stopped or given to another computer. The Home says when it is this one's again.
    if (hold.takenAway.signal.aborted || (hold.lost.signal.aborted && isHomeRefusal(hold.lost.signal.reason))) return null;
    const interrupted = new StartInterruptedError('restricted_start_interrupted', { cause: error });
    if (hold.lost.signal.aborted || !(input.interruptedRunIds?.has(hold.claim.run.id) || isHomeRefusal(error))) {
      input.interruptedRunIds?.add(hold.claim.run.id);
      throw interrupted;
    }
    if (!isHomeRefusal(error)) brokeOff = interrupted;
    logger.warnLocalFile('[Workflow] The Run\'s start failed on this computer', { runId: hold.claim.run.id, ...describeRestrictedStartError(error) });
    const code = readAxiosResponseErrorCode(error);
    // To the person that code says that they still have something to approve. Here only this computer's request was refused.
    result = { state: 'failed', reason: code && code !== 'present_user_required' ? code : 'admission_unavailable', admission: 'refused' };
  }
  const claimed = hold.claim;
  if (!claimed || !result) return result;
  if ('admission' in result || 'preInitializationFailure' in result) {
    // Only this computer knows that its start was refused. The Home ends the Run and deletes the computer made for it.
    // A report that doesn't reach the Home throws, and this computer takes the Run again.
    const outcome = resolveScopedWorkflowStartRefusal(result);
    logger.warnLocalFile('[Workflow] This computer refused the Run\'s start', { runId: claimed.run.id, ...outcome });
    input.signal?.throwIfAborted();
    const report = { protocol: 'v3' as const, runId: claimed.run.id, machineId: input.machineId, attempt: claimed.run.attempt,
      accountCurrentness: claimed.accountCurrentness, errorDetailEnvelope: null,
      ...(claimed.pressedWorkflowRun ? { pressedWorkflowRun: true } : {}), ...outcome };
    try {
      await input.failRun(report).catch(error => {
        // Older Homes reject the new codes on this credential before recording any outcome.
        if (!isWorkflowProjectFilesCopyRefusalV1(report.errorCode)
          || !isHomeRefusal(error) || readAxiosResponseErrorCode(error) !== 'credential_scope_denied') throw error;
        input.signal?.throwIfAborted();
        return input.failRun({ ...report, errorCode: 'target_unavailable' });
      });
    } catch (error) {
      if (!isHomeRefusal(error)) throw error;
      // A Run that has begun can't end this way. It goes on from its saved steps once the connection is back.
      if (brokeOff) throw brokeOff;
      // The Run is no longer this computer's to end: paused, stopped or taken by another one meanwhile.
      logger.warnLocalFile('[Workflow] The Home kept the Run', { runId: claimed.run.id, ...describeRestrictedStartError(error) });
      return null;
    }
  }
  input.interruptedRunIds?.delete(claimed.run.id);
  return result;
}

async function runInstalledManagedFirstStart(input: PrivateFirstStartTransport & ManagedFirstStart, hold: RunHold):
  Promise<WorkflowClaimCoordinationResult | null> {
  const { managedEnrollment, serverId, homeId, accountId, machineId, installationId, hostedDelegation, signal } = input;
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
  if (run?.id === runId) hold.claim = { run, accountCurrentness: claim.accountCurrentness };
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
  let signIns: HandedOverRunSignInsV1 | null = { accounts: [] };
  const sealedSignIns = 'sealedRunSignIns' in claim ? claim.sealedRunSignIns : undefined;
  try {
    plaintext = await openMachineSecretGrantBoxV1({ sealedContent: grant.sealedContent,
      recipientXWingSeed: seed, context: automationRunGrantXWingContextV1(grant) });
    if (sealedSignIns) signIns = await openAutomationRunSignInsV1({ sealedSignIns, recipientXWingSeed: seed, grant });
  } finally {
    seed.fill(0);
  }
  if (!plaintext) return unavailable;
  const parsed = signIns && readRestrictedWorkflowRunClaimPlaintext(plaintext, {
    ...grant,
    originProof: hostedDelegation ? hostedGrant?.originProof : undefined,
  }, signIns);
  plaintext.fill(0);
  // Only the person's own arm brings a setup, and only the Preset it names.
  if (!parsed || (parsed.creationSetup && !hostedDelegation)) return unavailable;
  try {
    const { observationReservation, ...firstStart } = parsed;
    if (observationReservation && (!hostedDelegation || run.cause.kind !== 'trigger'
      || run.cause.triggerId !== observationReservation.triggerId || run.triggerId !== observationReservation.triggerId)) return unavailable;
    return await withRunClaim(input, hold, run, async controls => {
      // Before anything looks at this computer: setup makes the folders and tools the steps expect. When this process
      // hasn't started the setup of a Run taken a second time, it was interrupted, and half a setup isn't continued.
      const setupRun = input.creationSetupRun ?? {};
      const creationSetupFailure = !parsed.creationSetup || !hostedDelegation ? null
        : await (setupRun.result ??= run.attempt > 1 || run.workflowAcceptedSnapshotEnvelope !== undefined
          ? Promise.resolve('machine_setup_setup_failed')
          : input.finishCreationSetup ? input.finishCreationSetup({ creationSetup: parsed.creationSetup,
            delegation: hostedDelegation, requestId: runId, signal: controls.setupSignal,
          }).catch(error => { delete setupRun.result; throw error; })
            : Promise.resolve('machine_setup_operation_unavailable'));
      controls.storageSignal.throwIfAborted();
      return await input.coordinate({ runId, automationId: automation.id, automationName: automation.name,
        attempt: run.attempt, expectedRevision: run.revision, accountCurrentness: claim.accountCurrentness,
        definitionEnvelope: run.executionInputEnvelope ?? undefined, automationCause: run.cause, causeWorkDepth: run.causeWorkDepth,
        admittedScheduleTimezone: claim.admittedScheduleTimezone, eventSubject: run.eventSubject,
        ...(run.invokedByOwner ? { invokedByOwner: true as const } : {}),
        scopeSessionId: automation.scopeSessionId, workflowDefinitionId: automation.workflowDefinitionId,
        ...(observationReservation ? { deriveObservationReservationKey: () => decodeBase64(observationReservation.key) } : {}),
        ...(creationSetupFailure === null ? {} : { creationSetupFailure }),
        // A Run whose start is already accepted goes on like any other claimed Run.
        ...(run.workflowAcceptedSnapshotEnvelope === undefined ? { restrictedFirstStart: { ...firstStart, grant } } : { restrictedRunGrant: grant,
          acceptedEnvelope: run.workflowAcceptedSnapshotEnvelope, lastSucceededRun: run.lastSucceededRun,
          automationEvidenceEnvelope: run.automationEvidenceEnvelope, triggerDefinitionEnvelope: run.triggerDefinitionEnvelope,
          ...(run.workflowResumeRequestedRevision === undefined ? {} : { workflowResumeRequestedRevision: run.workflowResumeRequestedRevision }),
        }), ...controls.claim }, firstStart);
    });
  } finally {
    parsed.runDataKey.fill(0);
  }
}

export async function openPressedWorkflowClaim(claim: AutomationClaimedRunPayload,
  input: Pick<PrivateFirstStartTransport, 'machineId' | 'homeId' | 'installationId' | 'accountId' | 'loadInstallationXWingSeed' | 'signal'>,
): Promise<PressedRestrictedWorkflowStart | null | undefined> {
  const { machineId, homeId, installationId, accountId, signal } = input;
  const { run, accountCurrentness, pressedWorkflowStart, workflowRunProviderSignIns } = claim;
  if (!pressedWorkflowStart) return undefined;
  const { machineAdmission, workflowAcceptedSnapshotEnvelope } = run;
  const binding = pressedWorkflowStart.binding;
  if (!machineAdmission || !workflowAcceptedSnapshotEnvelope || !isRestrictedWorkflowStartBindingV1(binding)
    || binding.workflowRequesterConfirmation?.runId !== run.id || binding.serverIdentityId !== homeId
    || binding.machineId !== machineId || binding.installationId !== installationId
    || binding.accountId !== machineAdmission.actorAccountId || binding.custodianAccountId !== accountId
    || machineAdmission.custodianAccountId !== accountId || machineAdmission.machineId !== machineId
    || machineAdmission.installationId !== installationId || machineAdmission.encryptionMode !== accountCurrentness.mode
    || binding.accountEncryptionMode !== accountCurrentness.mode || binding.admittedMachineRole !== machineAdmission.role) return undefined;

  signal?.throwIfAborted();
  const opening = { authorization: pressedWorkflowStart, machineId, installationId, serverIdentityId: homeId,
    loadInstallationXWingSeed: input.loadInstallationXWingSeed };
  const reviewStart = readRestrictedWorkflowReviewStartBindingV1(binding) ? pressedWorkflowStart : undefined;
  if (accountCurrentness.mode === 'e2ee') {
    const birth = await openClaimedRestrictedWorkflowBirth(opening);
    return birth ? { machineAdmission, birth, reviewStart } : null;
  }
  if (pressedWorkflowStart.requesterAccountContext) {
    const signIns = await openClaimedPlainWorkflowSignIns(opening);
    return signIns ? { machineAdmission, birth: null, signIns, reviewStart } : null;
  }
  return { machineAdmission, birth: null, reviewStart, ...(workflowRunProviderSignIns
    ? { providerSignIns: workflowRunProviderSignIns } : {}),
    ...(isPlainRestrictedBackgroundStartBindingV1(binding) ? { signIns: {
      defaultsByAgentTargetKey: {}, accounts: [], ...workflowRunProviderSignIns,
      startContentOmissions: UNSEALED_PLAIN_GUEST_START_OMISSIONS_V1,
    } } : {}) };
}

/** Use the saved start only for the requester and installation named by the existing Run claim. */
export async function coordinateInstalledKeptWorkflowClaim(
  claim: AutomationClaimedRunPayload,
  input: Pick<PrivateFirstStartTransport, 'machineId' | 'homeId' | 'installationId' | 'accountId' | 'loadInstallationXWingSeed'>,
  workflow: WorkflowClaimForCoordination,
  coordinate: PressedFirstStart['coordinate'],
): Promise<WorkflowClaimCoordinationResult> {
  const { keptStart, run, automation, accountCurrentness } = claim;
  const { homeId, machineId, installationId, accountId: custodianAccountId } = input;
  const machineAdmission = run.machineAdmission;
  if (!keptStart || !automation || !machineAdmission || keptStart.runId !== run.id || keptStart.homeId !== homeId
    || keptStart.automationId !== automation.id || keptStart.automationId !== run.automationId
    || keptStart.machineId !== machineId || keptStart.installationId !== installationId
    || keptStart.custodianAccountId !== custodianAccountId || keptStart.actorAccountId !== machineAdmission.actorAccountId
    || keptStart.role !== machineAdmission.role || keptStart.encryptionMode !== accountCurrentness.mode
    || keptStart.encryptionMode !== machineAdmission.encryptionMode || machineAdmission.custodianAccountId !== custodianAccountId
    || machineAdmission.machineId !== machineId || machineAdmission.installationId !== installationId) return unavailable;
  const { automationId, actorAccountId: accountId, templateVersion, armingGrantId, keptMaterial } = keptStart;
  workflow.signal?.throwIfAborted();
  const seed = keptMaterial.mode === 'e2ee' ? await input.loadInstallationXWingSeed() : undefined;
  try {
    const opened = await openAutomationKeptStartMaterialV1({ keptMaterial, sharedProjectId: keptStart.sharedProjectId,
      holder: { homeId, accountId, automationId, machineId, installationId }, installationXWingSeed: seed });
    workflow.signal?.throwIfAborted();
    if (!opened || opened.mode !== accountCurrentness.mode || opened.material.scope.templateVersion !== templateVersion
      || opened.material.scope.armingGrantId !== armingGrantId) return unavailable;
    const { savedWorkSettings } = opened;
    const { sharedWorkSettings } = keptStart;
    const scheduled = run.cause?.kind === 'trigger' && run.cause.triggerKind === 'schedule';
    const keptWorkSettings = workflow.acceptedEnvelope === undefined && (scheduled || savedWorkSettings || sharedWorkSettings)
      ? (await import('@/session/actions/workflowMaterializationHost'))
        .bindKeptWorkflowPrivateSettings(sharedWorkSettings ?? {}, savedWorkSettings)
      : undefined;
    const startClaim = keptWorkSettings ? { ...workflow, keptWorkSettings } : workflow;
    if (opened.mode === 'plain') {
      const { definition, workflowCopy, launchFacts, roles, approvalProfiles, launchProfiles, jobPresetWorkSettings, signIns } = opened.material;
      return await coordinate(workflow.acceptedEnvelope === undefined ? { ...startClaim,
        restrictedFirstStart: { mode: 'plain', runId: run.id, automationRunId: run.id, automationId, accountId,
          accountCurrentness, definition, workflowCopy, launchFacts, launchProfiles },
      } : workflow, { machineAdmission, birth: null, kept: { mode: 'plain', launchFacts, roles, approvalProfiles, launchProfiles, jobPresetWorkSettings,
        signIns: signIns && readKeptSignInsForStart(signIns, Date.now(), accountId === custodianAccountId) } });
    }
    if (!seed) return unavailable;
    const { material } = opened;
    let trigger: Awaited<ReturnType<typeof openAutomationKeptConversationEvidenceV1>> = null;
    if (workflow.acceptedEnvelope === undefined && run.cause?.kind === 'conversation' && run.cause.triggerId === undefined) {
      let envelope: unknown;
      try { envelope = JSON.parse(run.automationEvidenceEnvelope ?? 'null'); } catch { return unavailable; }
      trigger = await openAutomationKeptConversationEvidenceV1({
        envelope, occurrenceKey: run.cause.occurrenceKey, runKeySeed: material.runKeySeed,
        placement: { homeId, accountId, automationId, machineId, installationId }, installationXWingSeed: seed,
      });
      if (!trigger) return rearmRequired;
    }
    const cause = workflow.automationCause;
    const keptClaim = cause?.kind === 'trigger'
      ? { ...startClaim, deriveObservationReservationKey: () => deriveKeptWorkflowObservationKeyV1(material.runKeySeed, {
        ...material.scope, triggerId: cause.triggerId,
      }) }
      : startClaim;
    const makeRandomBytes = (length: number) => new Uint8Array(randomBytes(length));
    return await useArmedWorkflowRunClaimV1({
      material, runId: run.id, accountCurrentness, randomBytes: makeRandomBytes, trigger,
      use: async start => {
        workflow.signal?.throwIfAborted();
        const signIns = start.signIns && readKeptSignInsForStart(start.signIns, Date.now(), accountId === custodianAccountId);
        const prepared = { ...start, signIns: await sealKeptRunStartEnvironments(signIns, seed,
          { homeId, accountId, runId: run.id, installationId }, makeRandomBytes) };
        return await coordinate(keptClaim.acceptedEnvelope === undefined
          ? { ...keptClaim, restrictedFirstStart: { ...prepared, keptStart: true } } : keptClaim,
        { machineAdmission, birth: null, kept: { mode: 'e2ee', homeId, start: prepared, namedSessions: material.namedSessions } });
      },
    }) ?? rearmRequired;
  } finally { seed?.fill(0); }
}

async function runInstalledPressedFirstStart(input: PrivateFirstStartTransport & PressedFirstStart, hold: RunHold):
  Promise<WorkflowClaimCoordinationResult | null> {
  const { machineId, signal } = input;
  signal?.throwIfAborted();
  const claim = await input.claimRun({ machineId, scope: 'workflow', leaseDurationMs: input.leaseDurationMs }).catch(error => {
    // Older Homes did not allow an existing Restricted computer to make this claim.
    if (readAxiosResponseErrorCode(error) === 'credential_scope_denied') return null;
    throw error;
  });
  if (!claim?.run) return null;
  const { run, accountCurrentness } = claim;
  if (claim.keptStart && claim.automation && run.automationId !== null && run.machineAdmission) {
    hold.claim = { run, accountCurrentness, pressedWorkflowRun: true };
    return await withRunClaim(input, hold, run, controls => coordinateInstalledKeptWorkflowClaim(claim, input,
      { ...toWorkflowClaimForCoordination(claim), ...controls.claim }, input.coordinate), run.machineAdmission.actorAccountId);
  }
  if (!claim.pressedWorkflowStart) return null;
  const start = await openPressedWorkflowClaim(claim, input);
  if (start === undefined) return null;
  hold.claim = { run, accountCurrentness, ...(claim.automation ? { pressedWorkflowRun: true } : {}) };
  if (!start) return unavailable;
  return await withRunClaim(input, hold, run, controls => input.coordinate(
    { ...toWorkflowClaimForCoordination(claim), ...controls.claim }, start), start.machineAdmission.actorAccountId);
}

async function withRunClaim<T>(input: PrivateFirstStartTransport, hold: RunHold,
  run: Readonly<{ id: string; attempt: number; leaseExpiresAt: number }>,
  coordinate: (controls: Readonly<{
    claim: Pick<WorkflowClaimForCoordination, 'signal' | 'storageSignal' | 'endsRun' | 'registerReviewHoldRefresh' | 'cleanupStop'>;
    setupSignal: AbortSignal;
    storageSignal: AbortSignal;
  }>) => Promise<T>,
  requesterAccountId = input.accountId,
): Promise<T> {
  const { lost: lease, takenAway: stop } = hold;
  const { signal, heartbeatRun, leaseDurationMs, machineId } = input;
  const interruptedBefore = input.interruptedRunIds?.has(run.id) === true;
  const cleanupStop = createWorkflowCleanupStop();
  const storageSignal = AbortSignal.any([lease.signal, cleanupStop.signal, ...(signal ? [signal] : [])]);
  const active: ActiveAutomationRun & { refreshReviewHolds?: () => void } = { runId: run.id, attempt: run.attempt, controller: stop, cleanupStop };
  const heartbeat = startAutomationLeaseHeartbeat({
    heartbeatMs: leaseDurationMs / 2, leaseExpiresAtMs: run.leaseExpiresAt,
    onHeartbeat: (onProgress, renewalDeadlineAtMs, renewalSignal) => heartbeatRun({ protocol: 'v3', runId: run.id, machineId,
      attempt: run.attempt, leaseDurationMs, renewalDeadlineAtMs, signal: renewalSignal, onProgress,
      ...(hold.claim?.pressedWorkflowRun ? { pressedWorkflowRun: true } : {}) }),
    onError: error => lease.abort(error),
  });
  try {
    signal?.throwIfAborted();
    input.onActive?.(active, requesterAccountId);
    return await coordinate({
      claim: {
        signal: AbortSignal.any([storageSignal, stop.signal]),
        storageSignal,
        cleanupStop,
        endsRun: error => isHomeRefusal(error) || (interruptedBefore && !isConnectionLost(error)),
        registerReviewHoldRefresh: refresh => { active.refreshReviewHolds = () => { void refresh().catch(error =>
          logger.warnLocalFile('[workflow] Refreshing the review holds failed', error)); }; },
      },
      setupSignal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
      storageSignal,
    });
  } finally {
    heartbeat.stop();
  }
}

/** The registered guest receives the exact assignment over its existing Machine socket. */
export function createInstalledRestrictedWorkflowFirstStartWorker(input:
  PrivateFirstStartTransport & (ManagedFirstStart | PressedFirstStart) & Readonly<{
    pressedRunId?: string;
    canStart: () => boolean | Promise<boolean>;
    reportResult: (result: WorkflowClaimCoordinationResult) => void;
    reportError: (error: unknown) => void;
  }>): AutomationWorkerHandle {
  const lifetime = new AbortController();
  const signal = input.signal ? AbortSignal.any([lifetime.signal, input.signal]) : lifetime.signal;
  const listeners = new Set<LiveWorkListenerV1>();
  const publishActivity: LiveWorkListenerV1 = change => { for (const listener of listeners) listener(change); };
  const attribution = { serverId: input.homeId, accountId: input.accountId,
    machineId: input.machineId, installationId: input.installationId };
  const runId = input.managedEnrollment?.requestId ?? input.pressedRunId;
  const capacity = runId === undefined ? DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE : 1;
  type StartAttempt = { completion: Promise<void>; active?: { run: ActiveAutomationRun; accountId: string } };
  const attempts = new Set<StartAttempt>();
  const pendingClaim = () => [...attempts].some(attempt => !attempt.active);
  let received = false;
  let dispatchPending = false;
  let announcedInFlight = false;
  let retryAfterLease = false;
  let cancelRetry: (() => void) | undefined;
  let transportUnknown = false;
  let settled = false;
  const interruptedRunIds = new Set<string>();
  let paused = false;
  const creationSetupRun = {};
  const start = () => {
    if (!received || attempts.size >= capacity || pendingClaim() || settled || paused || signal.aborted) return;
    dispatchPending = false;
    announcedInFlight = false;
    const completion = Promise.resolve().then(async () => {
      if (!await input.canStart()) {
        // The current Machine connection can become available without another Run announcement.
        cancelRetry?.();
        if (!signal.aborted) cancelRetry = armDeadlineTimer(Date.now() + input.leaseDurationMs, start);
        return;
      }
      if (paused || signal.aborted) return;
      const progress = { signal, interruptedRunIds,
        onActive: (run: ActiveAutomationRun, accountId: string) => {
          attempt.active = { run, accountId };
          if (runId === undefined) {
            dispatchPending = true;
            start();
          }
          publishActivity();
        },
      };
      const result = await runInstalledRestrictedWorkflowFirstStart(input.managedEnrollment === undefined
        ? { ...input, ...progress } : { ...input, ...progress, creationSetupRun });
      transportUnknown = false;
      if (result === null) {
        if (announcedInFlight) dispatchPending = true;
        // After a restart the stopped process may still hold the Run, at most for one lease.
        else if (retryAfterLease) {
          cancelRetry?.();
          cancelRetry = armDeadlineTimer(Date.now() + input.leaseDurationMs, start);
        }
        retryAfterLease = false;
        return;
      }
      if (runId === undefined) {
        // A refusal before coordination still leaves other pressed Runs to claim.
        if (!attempt.active) dispatchPending = true;
      } else settled = result.state !== 'waiting_for_review' && result.state !== 'paused';
      input.reportResult(result);
    }).catch(error => {
      if (!signal.aborted) {
        transportUnknown = true;
        input.reportError(error);
        // Its own lease still holds the Run, at most this long. The next look may come just before it ends.
        if (error instanceof StartInterruptedError || isConnectionLost(error)) {
          retryAfterLease = true;
          cancelRetry?.();
          cancelRetry = armDeadlineTimer(Date.now() + input.leaseDurationMs, start);
        }
      }
    }).finally(() => {
      attempts.delete(attempt);
      if (dispatchPending) start();
      publishActivity('observation');
    });
    const attempt: StartAttempt = { completion };
    attempts.add(attempt);
    publishActivity('observation');
  };
  return {
    liveWorkProducer: {
      read: async () => {
        // A pending claim may still acquire work. Once held, coordination is live activity.
        const claimIsOnlyWork = () => attempts.size === 1 && pendingClaim();
        if (claimIsOnlyWork()) await new Promise<void>(resolve => {
          const observed = () => {
            if (claimIsOnlyWork()) return;
            listeners.delete(observed);
            resolve();
          };
          listeners.add(observed);
        });
        return { coverage: transportUnknown ? 'unknown' : 'complete',
          items: [...attempts].flatMap(({ active }) => active ? [{
            category: 'workflow_run', ownerRef: active.run.runId, attribution: { ...attribution, accountId: active.accountId }, state: 'active',
          }] : []),
        };
      },
      subscribe: listener => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    stop: async () => {
      lifetime.abort();
      cancelRetry?.();
      await Promise.all([...attempts].map(attempt => attempt.completion));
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
      if ((body.t === 'automation-run-updated' && (body.workflowControl || isTerminalAutomationRunStateV3(body.state)))
        || (body.t === 'automation-run-state-changed' && isTerminalAutomationRunStateV3(body.currentState))) {
        const active = [...attempts].find(attempt => attempt.active?.run.runId === body.runId)?.active?.run;
        if (active) invalidateActiveAutomationRun({ update, active, machineId: input.machineId });
      }
      if (body.t !== 'automation-run-updated' || body.stopAgain === true || body.state !== 'queued' || body.targetMachineId !== input.machineId
        || (runId === undefined ? body.automationId !== null : body.runId !== runId)) return;
      received = true;
      if (attempts.size === 0 || runId === undefined || (body.attempt ?? 0) > 0) dispatchPending = true;
      else announcedInFlight = true;
      start();
    },
    pause: () => { paused = true; },
    resume: () => { paused = false; start(); },
  };
}
