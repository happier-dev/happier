import {
  automationRunGrantXWingContextV1,
  type AutomationV3WorkerClaimRequest,
} from '@happier-dev/protocol/automations/automationApiV3';
import { openMachineSecretGrantBoxV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';

import type { AutomationWorkerHandle } from '../automation/automationWorker';
import type { LiveWorkListenerV1 } from '../lifecycle/managedActivity';
import type { AutomationClaimClient } from '../automation/automationClaimClient';
import type { WorkflowClaimCoordinationResult } from './production';
import { readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { WorkflowClaimForCoordination } from './worker';

type RunGrant = NonNullable<AutomationV3WorkerClaimRequest['restrictedRunGrant']>;
type RegisteredInstallation = Readonly<{
  serverId: string;
  homeId: string;
  accountId: string;
  machineId: string;
  installationId: string;
}>;
const unavailable = { state: 'failed', reason: 'content_unavailable', admission: 'refused' } as const;

/** Runs after the daemon has verified its own Restricted registration. */
export async function runInstalledRestrictedWorkflowFirstStart(input: RegisteredInstallation & Readonly<{
  managedEnrollment?: Readonly<{ managedId: string; requestId: string }>;
  leaseDurationMs: number;
  readGrant: (scope: RegisteredInstallation & Readonly<{ runId: string; automationRunId: string }>) => Promise<RunGrant | null>;
  loadInstallationXWingSeed: () => Promise<Uint8Array>;
  claimRun: AutomationClaimClient['claimRun'];
  coordinate: (claim: WorkflowClaimForCoordination) => Promise<WorkflowClaimCoordinationResult>;
  signal?: AbortSignal;
}>): Promise<WorkflowClaimCoordinationResult | null> {
  const { managedEnrollment, serverId, homeId, accountId, machineId, installationId, signal } = input;
  if (!managedEnrollment) return null;
  const { requestId: runId, managedId } = managedEnrollment;
  signal?.throwIfAborted();
  const grant = await input.readGrant({ serverId, homeId, accountId, machineId, installationId, runId, automationRunId: runId });
  if (!grant) return null;
  if (grant.homeId !== homeId || grant.accountId !== accountId || grant.machineId !== machineId
    || grant.installationId !== installationId || grant.runId !== runId || grant.automationRunId !== runId
    || grant.managedId !== managedId) return unavailable;
  signal?.throwIfAborted();
  const claim = await input.claimRun({ machineId, scope: 'workflow', leaseDurationMs: input.leaseDurationMs,
    restrictedRunGrant: grant });
  const { run, automation } = claim;
  if (run === null && automation === null) return null;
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

/** The registered guest receives the exact assignment over its existing Machine socket. */
export function createInstalledRestrictedWorkflowFirstStartWorker(input:
  Parameters<typeof runInstalledRestrictedWorkflowFirstStart>[0] & Readonly<{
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
  let transportUnknown = false;
  let settled = false;
  let paused = false;
  const start = () => {
    if (!received || inFlight || settled || paused || signal.aborted) return;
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
    catchUp: async () => { start(); },
    handleServerUpdate: ({ body }) => {
      if (!runId || body.t !== 'automation-run-updated' || body.state !== 'queued'
        || body.targetMachineId !== input.machineId || body.runId !== runId || body.attempt !== 0) return;
      received = true;
      start();
    },
    pause: () => { paused = true; },
    resume: () => { paused = false; start(); },
  };
}
