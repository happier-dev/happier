import type {
  ConnectedServiceBindingsV2,
  ExecutionRunResumeHandle,
  TeamCredentialProviderModelSelectionV1,
  WorkflowUsageV1,
} from '@happier-dev/protocol';

import { readConnectedServiceChildSelectionsFromEnv } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import type { createScopedSessionTeamModelReads } from '@/daemon/spawn/scopedSessionHomeCalls';
import type { ExactTurnUsageAccumulator } from '@/usage/exactTurnUsage';
import type { AgentSessionRuntimeEvent, AgentSessionVerifiedImageInput } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { appendExecutionRunControllerHostBarrier } from '@/agent/executionRuns/controllers/failureSignal';

export type ExecutionRunWorkflowObservation =
  | Readonly<{
      kind: 'project_setup';
      runId: string;
      localInputId: string;
      operation: import('@happier-dev/protocol/actions').ActionOperationSnapshotV1;
    }>
  | Readonly<{
      kind: 'input_accepted';
      runId: string;
      localInputId: string;
      acceptedAtMs: number;
      appliedConnectedServices?: ConnectedServiceBindingsV2;
    }>
  | Readonly<{
      kind: 'turn_started';
      runId: string;
      localInputId: string;
      turnId: string;
    }>
  | Readonly<{
      kind: 'provider_resume_identity';
      runId: string;
      localInputId: string;
      providerResumeIdentity: Extract<ExecutionRunResumeHandle, { kind: 'provider_session.v1' }>;
    }>
  | Readonly<{
      kind: 'usage';
      runId: string;
      localInputId: string;
      usage: WorkflowUsageV1;
    }>;

/** The Team's offer and the broker open, both signed for the one step that runs on this model, and the key of a Direct one. */
export type ExecutionRunTeamModelReads =
  Pick<ReturnType<typeof createScopedSessionTeamModelReads>, 'homeDomainAction' | 'brokerAuthority'> & Readonly<{
    /** Brought by the device of the person who started the Workflow, with the Run's own sign-ins. */
    lentDirectMaterial?: import('@happier-dev/protocol/teams').TeamCredentialDirectMaterialPayloadV1;
  }>;

/**
 * Host-private, exact-input projection into the Workflow invocation owner.
 * It is carried only over the direct in-process Action path and is never wire
 * input, public Run state, marker content, or a durable Execution Run store.
 */
export type ExecutionRunWorkflowObservationSink = Readonly<{
  /** Host-authored identity from the admitted Workflow invocation owner. */
  workflowRunId?: string;
  invocationPath?: import('@happier-dev/protocol/workflows/workflowProgressV1').WorkflowProgressEnvelopeV1['invocationPath'];
  /** Commit the Workflow's existing admission checkpoint before publishing a new native Run. */
  beforeInputAdmission?: () => Promise<void>;
  commit(observation: ExecutionRunWorkflowObservation): Promise<void>;
  /** One host-private read of the images already selected for this input. */
  openInputImages?: (signal: AbortSignal) => Promise<readonly ExecutionRunWorkflowInputImage[]>;
  /** Reads and opens the step's confirmed Team model when this computer has no sign-in of the person who started the Workflow. */
  openTeamModelReads?: (selection: TeamCredentialProviderModelSelectionV1) => Promise<ExecutionRunTeamModelReads>;
  /** Whether the current claim still needs this exact interrupted input. */
  canResumeInterruptedInput?: () => boolean;
  /** Observes the exact input's live request state through the existing Run wait. */
  onInputAttention?: (waiting: boolean) => Promise<void>;
}>;

export type ExecutionRunWorkflowInputImage = AgentSessionVerifiedImageInput & Readonly<{ id: string }>;

export type ExecutionRunWorkflowObservationBinding = Readonly<{
  workflowRunId?: string;
  localInputId: string;
  sink: ExecutionRunWorkflowObservationSink;
  usage: ExactTurnUsageAccumulator;
}>;

/** Project only native acceptance of the bound input, ordered with other host facts. */
export function projectExecutionRunWorkflowInputAcceptance(
  controller: ExecutionRunBackendController,
  runId: string,
  event: Pick<Extract<AgentSessionRuntimeEvent, { kind: 'input-accepted' }>, 'inputIds' | 'emittedAtMs'>,
  appliedSelectionEnv?: Readonly<Record<string, string>>,
): void {
  const binding = controller.workflowObservation;
  if (controller.cancelled || !binding || !event.inputIds.includes(binding.localInputId)) return;
  const selections = appliedSelectionEnv && readConnectedServiceChildSelectionsFromEnv(appliedSelectionEnv);
  const appliedConnectedServices: ConnectedServiceBindingsV2 | undefined = selections ? {
    v: 2,
    bindingsByServiceId: Object.fromEntries([...selections.values()].map(selection => [
      selection.serviceId,
      selection.kind === 'group'
        ? { source: 'connected', selection: 'group', groupId: selection.groupId, appliedProfileId: selection.activeProfileId }
        : { source: 'connected', selection: 'profile', profileId: selection.profileId },
    ])),
  } : undefined;
  controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(
    controller,
    () => binding.sink.commit({
      kind: 'input_accepted', runId, localInputId: binding.localInputId, acceptedAtMs: event.emittedAtMs,
      ...(appliedConnectedServices ? { appliedConnectedServices } : {}),
    }),
  );
}

/** A steered or merely accepted input does not establish a new native turn. */
export function projectExecutionRunWorkflowTurnStart(
  controller: ExecutionRunBackendController,
  runId: string,
  event: Pick<Extract<AgentSessionRuntimeEvent, { kind: 'turn-start' }>, 'startingInputId' | 'turnId'>,
): void {
  const binding = controller.workflowObservation;
  if (controller.cancelled || !binding || event.startingInputId !== binding.localInputId) return;
  controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(
    controller,
    () => binding.sink.commit({
      kind: 'turn_started', runId, localInputId: binding.localInputId, turnId: event.turnId,
    }),
  );
}

export function readExecutionRunWorkflowObservationSink(
  value: unknown,
): ExecutionRunWorkflowObservationSink | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return typeof (value as { commit?: unknown }).commit === 'function'
    ? value as ExecutionRunWorkflowObservationSink
    : null;
}
