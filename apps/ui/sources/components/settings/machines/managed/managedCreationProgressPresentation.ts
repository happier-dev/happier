import {
  describeActionOperationStatusLabel,
  resolveActionOperationStatus,
} from '@/components/inbox/actionOperations/actionOperationPresentation';
import { describeManagedLifecycleState } from '@/components/settings/machines/managed/managedLifecyclePresentation';
import { describeManagedInstallationFailure } from './managedCreationPresentation';
import { resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { ManagedMachineCreationProgress } from './managedMachineCreation';
import type { SetupStepState } from '@/components/ui/setupBlocks/SetupSteps';
import type { DeploymentStepV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import type { ActionOperationObservation } from '@/sync/domains/actionOperations/actionOperationStore';

export type ManagedCreationProgressStep = Readonly<{
  id: 'create' | 'install' | 'copy' | 'setup' | 'ready';
  state: Extract<SetupStepState, 'done' | 'running' | 'upcoming' | 'failed'>;
  startedAt?: number;
  settledAt?: number;
}>;

function creationStageId(phase: string | undefined): ManagedCreationProgressStep['id'] | null {
  return phase === 'setup' ? 'setup'
    : phase === 'project_files_copy' ? 'copy'
    : phase === 'ssh.installCli' || phase?.startsWith('ssh.installCli.') ? 'install'
    : phase === 'machines.managed.acquire' || phase === 'native.readiness.wait'
      || phase === 'ssh.readiness.wait' || phase === 'ssh.trust' ? 'create' : null;
}

/**
 * How one managed creation reads right now, from the creation owner's progress and its observed
 * operation only (no inferred stage journal). The Session composer badge and a Script row's
 * creation notice both read it, so a creation says the same thing wherever it is waited on.
 */
export function describeManagedCreationProgress(
  machineName: string,
  progress: ManagedMachineCreationProgress,
  /** The Session gets its folder's files: "Copying project files" takes its place before Setup (lab F6). */
  options?: Readonly<{ projectFiles?: boolean }>,
) {
  const setup =
    progress.kind === 'setup_pending' || progress.kind === 'failed'
      ? progress.machineSetup
      : undefined;
  const operation =
    progress.kind === 'acquiring' || progress.kind === 'failed' || progress.kind === 'session_starting'
      ? progress.operation
      : progress.kind === 'setup_pending' &&
          progress.operation?.scope.machineId === progress.machineId
        ? progress.operation
        : undefined;
  const observedStatus = operation
    ? resolveActionOperationStatus(
        operation,
        (progress.kind === 'acquiring' || progress.kind === 'failed' || progress.kind === 'session_starting'
          ? progress.operationObservation
          : undefined) ?? 'available',
      )
    : null;
  const failed = progress.kind === 'failed' || operation?.state === 'failed' || operation?.state === 'cancelled';
  const failureMessage = operation?.error && (progress.kind !== 'failed' || progress.code === operation.error.errorCode)
    ? describeManagedInstallationFailure(operation.error, operation.progress)
    : progress.kind === 'failed'
      ? resolveActionExecutionErrorMessage({ code: progress.code, failureCause: progress.failureCause },
        resolveSystemTaskFailureMessage({ code: progress.code }) ?? '') || null
      : null;
  const phaseProgress = operation?.progress?.kind === 'phase' ? operation.progress : null;
  const stageState: ManagedCreationProgressStep['state'] = operation?.state === 'succeeded' ? 'done'
    : failed ? 'failed' : observedStatus?.tone === 'active' ? 'running' : 'upcoming';
  const operationStage = phaseProgress ? { id: phaseProgress.phase, label: phaseProgress.label, state: stageState } : null;
  const steps: ManagedCreationProgressStep[] = [];
  if (progress.kind === 'session_starting') {
    const phase = operationStage?.id;
    // Setup needs the files, so the copy comes first; its step is reserved before it starts, so nothing moves.
    const ids: readonly ManagedCreationProgressStep['id'][] = options?.projectFiles || phase === 'project_files_copy'
      || operation?.progress?.steps?.some(step => creationStageId(step.id) === 'copy')
      ? ['create', 'install', 'copy', 'setup', 'ready'] : ['create', 'install', 'setup', 'ready'];
    const currentId = creationStageId(phase);
    const current = currentId ? ids.indexOf(currentId) : -1;
    // Only the observed phase is claimed: earlier effects may have been skipped or prepared.
    // Session success completes Ready; its receiver owns settling the required bound Setup.
    if (current >= 0 || operation?.state === 'succeeded' || operation?.progress?.steps?.some(step => creationStageId(step.id))) {
      for (const [index, id] of ids.entries()) {
        const recorded = operation?.progress?.steps?.filter(step => creationStageId(step.id) === id) ?? [];
        const last = recorded.at(-1);
        const startedAt = recorded.find(step => step.startedAt !== undefined)?.startedAt;
        const settledAt = last?.settledAt;
        steps.push({ id, state: last ? last.state === 'succeeded' ? 'done'
          : last.state === 'failed' || last.state === 'cancelled' ? 'failed'
            : last.state === 'running' ? 'running' : 'upcoming'
          : index === current ? stageState
            : id === 'ready' && operation?.state === 'succeeded' ? 'done' : 'upcoming',
          ...(startedAt !== undefined ? { startedAt } : {}),
          ...(settledAt !== undefined ? { settledAt } : {}),
        });
      }
    }
  }
  let label: string;
  if (progress.kind === 'failed') {
    const failedLabel = t('inbox.actionOperations.status.failed');
    label = setup ? `${t('managedMachines.creation.setup')} · ${failedLabel}` : failedLabel;
  } else if (observedStatus) {
    label = describeActionOperationStatusLabel(observedStatus.label);
  } else if (setup) {
    label = t('managedMachines.creation.setup');
  } else if (progress.kind === 'approval') {
    label = t('managedMachines.creation.approval', { name: machineName });
  } else {
    label = describeManagedLifecycleState(progress.kind === 'enrollment_pending'
      ? { kind: 'resourceReady' }
      : { kind: 'creationWaiting', name: machineName }).line;
  }
  const tone: 'warning' | 'neutral' | 'active' = failed
    ? 'warning'
    : setup?.state === 'pending' ||
        (observedStatus && observedStatus.tone !== 'active')
      ? 'neutral'
      : 'active';
  return { setup, operation, observedStatus, failed, failureMessage, label, tone, steps, operationStage };
}

/** Each creation stage's title (lab machine-pick-1204: "Create machine · Install Happier · Copying project files · Set up · Ready"). */
const CREATION_STAGE_TITLE: Readonly<Record<ManagedCreationProgressStep['id'], () => string>> = {
  create: () => t('managedMachines.creation.create'),
  install: () => t('managedMachines.creation.install'),
  copy: () => t('managedMachines.creation.copy'),
  setup: () => t('managedMachines.creation.setup'),
  ready: () => t('managedMachines.add.status.ready'),
};

const RUN_STEP_STATE: Readonly<Record<ManagedCreationProgressStep['state'], DeploymentStepV1['state']>> = {
  done: 'succeeded', running: 'running', upcoming: 'pending', failed: 'failed',
};

/**
 * The same creation as the transcript's run surface and the composer's one short line read it (machine-pick-1204 group
 * G): its title, its observed stages in the shared step-strip shape, the typed cause with its code once it failed, and
 * "Starting {name} · 2 of 4". Null until Send admits an operation with stages to show.
 */
export function presentManagedCreationRun(
  machineName: string,
  progress: ManagedMachineCreationProgress,
  options?: Readonly<{ projectFiles?: boolean }>,
) {
  const described = describeManagedCreationProgress(machineName, progress, options);
  if (described.steps.length === 0) return null;
  const steps: DeploymentStepV1[] = described.steps.map(step => ({
    id: step.id, label: CREATION_STAGE_TITLE[step.id](), state: RUN_STEP_STATE[step.state],
    ...(step.startedAt !== undefined && step.settledAt !== undefined
      ? { durationMs: step.settledAt - step.startedAt } : {}),
  }));
  const currentIndex = described.steps.findIndex(step => step.state === 'running' || step.state === 'failed');
  const code = progress.kind === 'failed' ? progress.code : described.operation?.error?.errorCode;
  const cause = described.failureMessage ?? (described.failed ? t('newSession.failedToStart') : null);
  return {
    title: described.failed ? t('managedMachines.creation.startFailed', { name: machineName })
      : t('managedMachines.creation.starting', { name: machineName }),
    steps,
    activeStepStartedAtMs: described.steps.find(step => step.state === 'running')?.startedAt ?? null,
    failure: described.failed && cause ? { cause: code ? t('errors.errorWithCode', { message: cause, code }) : cause } : null,
    line: described.failed ? t('managedMachines.creation.startFailedQueued')
      : currentIndex >= 0 ? t('managedMachines.creation.startingStep', { name: machineName, current: currentIndex + 1, total: steps.length })
      : t('managedMachines.creation.starting', { name: machineName }),
  };
}

/** The destination Session consumes the same retained creation record as the New Session surface. */
export function presentSessionManagedCreation(
  machineName: string,
  operation: QualifiedActionOperation & Readonly<{ observation?: ActionOperationObservation }>,
) {
  const { snapshot, serverId } = operation;
  const domainRef = snapshot.domainRef;
  if (domainRef?.kind !== 'spawnAttempt' || !domainRef.destinationSessionId) return null;
  const phases = [snapshot.progress?.kind === 'phase' ? snapshot.progress.phase : undefined,
    ...(snapshot.progress?.steps?.map(step => step.id) ?? [])];
  // Ordinary Session setup is not machine creation. The creation owner's recorded work establishes it.
  if (!phases.some(phase => {
    const stage = creationStageId(phase);
    return stage === 'create' || stage === 'install' || stage === 'copy';
  })) return null;
  const presentation = presentManagedCreationRun(machineName, {
    kind: 'session_starting', operation: snapshot, operationObservation: operation.observation,
    operationAddress: { serverId, machineId: snapshot.scope.machineId, operationId: snapshot.operationId },
  });
  if (!presentation) return null;
  const ready = snapshot.state === 'succeeded' && domainRef.firstTurnLocalId
    && snapshot.startedAt !== undefined && snapshot.settledAt !== undefined
    ? { operationId: snapshot.operationId, firstTurnLocalId: domainRef.firstTurnLocalId,
      machineName, durationMs: snapshot.settledAt - snapshot.startedAt } : null;
  return { operation, presentation, ready };
}
