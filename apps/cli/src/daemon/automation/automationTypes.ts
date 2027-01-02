import type {
  AutomationAccountCurrentnessWitnessV1,
  AutomationRunCause,
  AutomationTriggerId,
  AutomationV3WorkerResultDelivery,
  AutomationRunLifecycleSource,
  AutomationV3WorkerAssignmentsResponse,
} from '@happier-dev/protocol';
import type { AutomationKeptStartClaimV1, AutomationV3WorkerWorkflowAdmission, AutomationV3WorkerWorkflowSnapshot, HostedRestrictedRunDeliveryV2 } from '@happier-dev/protocol/automations/automationApiV3';
import type { WorkflowRunMetricCheckSubjectV1, WorkflowRunTriageSubjectIndexV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { WorkflowRunProviderSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';

export type AutomationV3ClaimedRun = Readonly<{
  id: string;
  automationId: string;
  leaseExpiresAt: number;
  attempt: number;
  revision: number;
  workflowResumeRequestedRevision?: number;
  recipeKind: 'legacy' | 'workflow-v2' | 'action-v1' | 'composer-v1';
  composerBirthRecoveryOnly?: true;
  triggerId: AutomationTriggerId | null;
  /** Server-owned metric Check now semantics, absent for ordinary Runs. */
  subject?: WorkflowRunMetricCheckSubjectV1;
  eventSubject?: WorkflowRunTriageSubjectIndexV1;
  /** Null is a retained pre-recipe Run and must fail closed in the worker. */
  executionInputEnvelope: string | null;
  automationEvidenceEnvelope?: string | null;
  triggerDefinitionEnvelope?: string | null;
  sharedChartCheckArtifactId?: string;
  requiresSealedReportOnly?: true;
  admittedSelectedSessionId?: string;
  /** Present only after the Run's one-time accepted-snapshot materialization. */
  workflowAcceptedSnapshotEnvelope?: string;
  workflowAdmission?: AutomationV3WorkerWorkflowAdmission;
  machineAdmission?: SocketRpcMachineAdmissionContextV1;
  /** Immutable Run-owned cause consumed with the frozen execution recipe. */
  cause: AutomationRunCause;
  invokedByOwner?: true;
  /** Host-stamped firing cause depth, carried by the frozen server receipt. */
  causeWorkDepth?: number;
  lastSucceededRun?: Readonly<{ runId: string; checkpointEnvelope: string }>;
  /** Missing wire fact normalizes to none at the private claim boundary. */
  resultDelivery: AutomationV3WorkerResultDelivery | Readonly<{ kind: 'none' }>;
}>;

export type DirectWorkflowV3ClaimedRun = Readonly<{
  id: string;
  automationId: null;
  leaseExpiresAt: number;
  attempt: number;
  revision: number;
  workflowResumeRequestedRevision?: number;
  origin: Readonly<{ kind: 'direct'; originSessionId?: string }>;
  workflowAcceptedSnapshotEnvelope: string;
  machineAdmission?: SocketRpcMachineAdmissionContextV1;
  triggerId: null;
}>;

export type AutomationV3ClaimedAutomation = Readonly<{
  id: string;
  name: string;
  enabled: boolean;
  workflowDefinitionId?: string | null;
  scopeSessionId?: string | null;
}>;

export type AutomationV3ClaimedRunPayload =
  | Readonly<{
    protocol: 'v3';
    run: AutomationV3ClaimedRun;
    automation: AutomationV3ClaimedAutomation;
    admittedScheduleTimezone?: string | null;
    workflowSnapshot?: AutomationV3WorkerWorkflowSnapshot;
    restrictedRunGrant?: HostedRestrictedRunDeliveryV2;
    keptStart?: AutomationKeptStartClaimV1;
    pressedWorkflowStart?: ExternalActionExecutionAuthorizationV1;
    workflowRunProviderSignIns?: WorkflowRunProviderSignInsV1;
    sealedRunSignIns?: string;
    /** C: exact Account currentness observed atomically with the claim. */
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
  }>
  | Readonly<{
    protocol: 'v3';
    run: DirectWorkflowV3ClaimedRun;
    automation: null;
    admittedScheduleTimezone?: never;
    keptStart?: never;
    pressedWorkflowStart?: ExternalActionExecutionAuthorizationV1;
    workflowRunProviderSignIns?: WorkflowRunProviderSignInsV1;
    workflowSnapshot?: AutomationV3WorkerWorkflowSnapshot;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
  }>;

export type AutomationClaimedRunPayload = AutomationV3ClaimedRunPayload;

export type AutomationClaimRunResponse =
  | Readonly<{
    protocol: 'v3';
    run: null;
    automation: null;
  }>
  | AutomationClaimedRunPayload;

/**
 * The worker's narrow wake cache. V3 exposes the durable claim deadline
 * directly.
 */
export type AutomationAssignmentChanges = Readonly<{
  automationIds: readonly string[];
  definitionIds: readonly string[];
  assignmentResidencyChanged?: true;
}>;

export type AutomationWorkerAssignmentsResponse = Readonly<{
  runLifecycleSources?: ReadonlyArray<Extract<AutomationRunLifecycleSource, { kind: 'execution_run' }>>;
  /** Omission is unknown deadline evidence from an older V3 server. */
  directRunClaimDeadlines?: AutomationV3WorkerAssignmentsResponse['directRunClaimDeadlines'];
  assignments: AutomationV3WorkerAssignmentsResponse['assignments'];
  hasAdditionalAssignmentResidency?: AutomationV3WorkerAssignmentsResponse['hasAdditionalAssignmentResidency'];
  /** Current server-owned execution capacity. */
  settings: Readonly<{
    maxActiveRunsPerMachine: number;
  }>;
}>;
