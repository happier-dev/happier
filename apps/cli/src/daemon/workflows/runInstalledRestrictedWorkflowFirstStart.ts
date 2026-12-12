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
import type { MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';

import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import type { AutomationWorkerHandle } from '../automation/automationWorker';
import type { LiveWorkListenerV1 } from '../lifecycle/managedActivity';
import type { AutomationClaimClient } from '../automation/automationClaimClient';
import type { WorkflowClaimCoordinationResult } from './production';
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
const unavailable = { state: 'failed', reason: 'content_unavailable', admission: 'refused' } as const;
const rearmRequired = { state: 'failed', reason: 'automation_rearm_required', admission: 'refused' } as const;

type PrivateFirstStartTransport = RegisteredInstallation & Readonly<{
  leaseDurationMs: number;
  loadInstallationXWingSeed: () => Promise<Uint8Array>;
  claimRun: AutomationClaimClient['claimRun'];
  coordinate: (claim: WorkflowClaimForCoordination) => Promise<WorkflowClaimCoordinationResult>;
  signal?: AbortSignal;
}>;
type ManagedFirstStart = Readonly<{
  managedEnrollment?: Readonly<{ managedId: string; requestId: string }>;
}> & (
  | Readonly<{ hostedDelegation: RestrictedArmingDelegationV1; readGrant?: never;
    installationPublicFacts: Pick<MachineInstallationPublicFactsV1, 'installationEd25519Pk' | 'installationXWingPk'> }>
  | Readonly<{ hostedDelegation?: never;
    readGrant: (scope: RegisteredInstallation & Readonly<{ runId: string; automationRunId: string }>) => Promise<RunGrant | null> }>
);
type TeamFirstStart = Readonly<{
  teamArmedRunId: string;
  failRun: AutomationClaimClient['failRun'];
  loadInstallationEd25519SecretKey: () => Promise<Uint8Array>;
}>;

/** Runs with the exact installed identity on the private first-claim path. */
export async function runInstalledRestrictedWorkflowFirstStart(input: PrivateFirstStartTransport & (ManagedFirstStart | TeamFirstStart)):
  Promise<WorkflowClaimCoordinationResult | null> {
  if ('teamArmedRunId' in input) return await runInstalledTeamArmedFirstStart(input);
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
  if (!run || !automation || run.automationId === null || run.id !== runId || run.attempt !== 1
    || run.automationId !== grant.automationId || automation.id !== grant.automationId
    || run.recipeKind !== 'workflow-v2' || run.executionInputEnvelope === null || run.workflowAcceptedSnapshotEnvelope !== undefined) return unavailable;

  // Home has verified the Account proof and exact claimed attempt before the private open.
  signal?.throwIfAborted();
  const seed = await input.loadInstallationXWingSeed();
  let plaintext: Uint8Array | null;
  try {
    plaintext = await openMachineSecretGrantBoxV1({ sealedContent: grant.sealedContent,
      recipientXWingSeed: seed, context: automationRunGrantXWingContextV1(grant) });
  } finally {
    seed.fill(0);
  }
  if (!plaintext) return unavailable;
  const parsed = readRestrictedWorkflowRunClaimPlaintext(plaintext, grant);
  plaintext.fill(0);
  if (!parsed) return unavailable;
  try {
    signal?.throwIfAborted();
    return await input.coordinate({ runId, automationId: automation.id, automationName: automation.name,
      attempt: run.attempt, expectedRevision: run.revision, accountCurrentness: claim.accountCurrentness,
      definitionEnvelope: run.executionInputEnvelope, automationCause: run.cause, causeWorkDepth: run.causeWorkDepth,
      scopeSessionId: automation.scopeSessionId, workflowDefinitionId: automation.workflowDefinitionId,
      restrictedFirstStart: { ...parsed, grant }, ...(signal ? { signal } : {}) });
  } finally {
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
    || installation.installationId !== installationId || run.id !== runId || run.attempt !== 1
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
        }),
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
  let hostedDispatchPending = false;
  let transportUnknown = false;
  let settled = false;
  let paused = false;
  const start = () => {
    if (!received || inFlight || settled || paused || signal.aborted) return;
    hostedDispatchPending = false;
    inFlight = Promise.resolve().then(async () => {
      if (!await input.canStart() || paused || signal.aborted) return;
      const result = await runInstalledRestrictedWorkflowFirstStart({ ...input, signal });
      transportUnknown = false;
      if (result === null) return;
      settled = true;
      input.reportResult(result);
    }).catch(error => {
      if (!signal.aborted) {
        transportUnknown = true;
        input.reportError(error);
      }
    }).finally(() => {
      inFlight = undefined;
      if (hostedDispatchPending) start();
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
      await inFlight;
    },
    refreshAssignments: async () => {},
    catchUp: async () => {
      if (input.hostedDelegation) {
        received = true;
        hostedDispatchPending = true;
      }
      start();
    },
    handleServerUpdate: ({ body }) => {
      if (!runId || body.t !== 'automation-run-updated' || body.state !== 'queued'
        || body.targetMachineId !== input.machineId || body.runId !== runId || body.attempt !== 0) return;
      received = true;
      if (input.hostedDelegation) hostedDispatchPending = true;
      start();
    },
    pause: () => { paused = true; },
    resume: () => { paused = false; start(); },
  };
}
