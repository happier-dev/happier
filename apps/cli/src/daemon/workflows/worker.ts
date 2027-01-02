import type { AdmitWorkflowSessionCopySource } from './workflowSessionProjectCopy';
import type { WorkflowCleanupStop } from './workflowCleanupStop';
import type { WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowRunRevisionAdmittedSubmissionV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type {
  AutomationAccountCurrentnessWitnessV1,
  AutomationRunCause,
} from '@happier-dev/protocol';
import type { AutomationV3WorkerClaimRequest, AutomationV3WorkerWorkflowAdmission, AutomationV3WorkerWorkflowSnapshot } from '@happier-dev/protocol/automations/automationApiV3';
import type { WorkflowRunMetricCheckSubjectV1, WorkflowRunTriageSubjectIndexV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { LiveWorkProducerV1 } from '../lifecycle/managedActivity';
import type { RestrictedWorkflowFirstStart } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import type { AutomationClaimedRunPayload } from '../automation/automationTypes';
import type { RunStorageSnapshot } from './production';

/** Carry the admitted claim into the coordinator on both Full and Restricted installations. */
export function toWorkflowClaimForCoordination(claim: AutomationClaimedRunPayload): WorkflowClaimForCoordination {
  const { run } = claim;
  const common = {
    runId: run.id,
    attempt: run.attempt,
    expectedRevision: run.revision,
    ...(run.workflowResumeRequestedRevision === undefined ? {} : {
      workflowResumeRequestedRevision: run.workflowResumeRequestedRevision,
    }),
    accountCurrentness: claim.accountCurrentness,
    ...(run.machineAdmission ? { machineAdmission: run.machineAdmission } : {}),
    acceptedEnvelope: run.workflowAcceptedSnapshotEnvelope,
    ...(claim.workflowSnapshot ? { workflowSnapshot: claim.workflowSnapshot } : {}),
  };
  if (claim.automation === null) return common;
  return {
    ...common,
    automationId: claim.run.automationId,
    automationName: claim.automation.name,
    definitionEnvelope: claim.run.executionInputEnvelope ?? undefined,
    workflowDefinitionId: claim.automation.workflowDefinitionId,
    scopeSessionId: claim.automation.scopeSessionId,
    causeWorkDepth: claim.run.causeWorkDepth,
    lastSucceededRun: claim.run.lastSucceededRun,
    automationEvidenceEnvelope: claim.run.automationEvidenceEnvelope,
    ...(claim.run.admittedSelectedSessionId === undefined ? {} : { admittedSelectedSessionId: claim.run.admittedSelectedSessionId }),
    ...(claim.run.triggerDefinitionEnvelope === undefined ? {} : { triggerDefinitionEnvelope: claim.run.triggerDefinitionEnvelope }),
    ...(claim.run.requiresSealedReportOnly ? { requiresSealedReportOnly: true } : {}),
    ...(claim.run.subject === undefined ? {} : { subject: claim.run.subject }),
    ...(claim.run.eventSubject === undefined ? {} : { eventSubject: claim.run.eventSubject }),
    ...(claim.run.workflowAdmission === undefined ? {} : { workflowAdmission: claim.run.workflowAdmission }),
    automationCause: claim.run.cause,
    ...(claim.run.sharedChartCheckArtifactId ? { sharedChartCheckArtifactId: claim.run.sharedChartCheckArtifactId } : {}),
    ...(claim.admittedScheduleTimezone === undefined ? {} : { admittedScheduleTimezone: claim.admittedScheduleTimezone }),
    ...(claim.run.invokedByOwner ? { invokedByOwner: true } : {}),
  };
}

export type PlainRestrictedWorkflowFirstStart = Readonly<{
  mode: 'plain';
  grant?: never;
  runId: string;
  automationRunId: string;
  automationId: string;
  accountId: string;
  accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}> & Pick<RestrictedWorkflowFirstStart, 'definition' | 'workflowCopy' | 'launchFacts' | 'launchProfiles'>;

/** A step works, no step works and one waits for a person's answer, or neither. */
export type WorkflowStepActivity = 'working' | 'waits_for_person' | 'idle';

/**
 * Origin-neutral claim seam shared by Automation and direct Workflow Runs.
 * The single production composition owner is
 * `createProductionWorkflowRunCoordinator` in `./production`; every consumer
 * types its coordinator against that owner's returned claim-to-result
 * contract rather than a parallel composition wrapper.
 */
export type WorkflowClaimForCoordination = Readonly<{
  /** Reports each change of what this Run's steps do, read from their saved rows. */
  onStepActivity?: (activity: WorkflowStepActivity) => void;
  machineAdmission?: SocketRpcMachineAdmissionContextV1;
  runId: string;
  automationId?: string;
  /** Automation origin only: the Automation's own name, the Run's name when its source carries none. */
  automationName?: string;
  attempt: number;
  /** Claimed parent revision used by the one pre-root accepted-snapshot CAS. */
  expectedRevision: number;
  /** Recorded boundary Resume, consumed atomically by this successful claim. */
  workflowResumeRequestedRevision?: number;
  accountCurrentness: AutomationAccountCurrentnessWitnessV1;
  keptWorkSettings?: import('@happier-dev/protocol/teams/managedDefaults').ManagedSessionDefaultsContext;
  restrictedFirstStart?: PlainRestrictedWorkflowFirstStart | (RestrictedWorkflowFirstStart & { mode?: 'e2ee' } & (Readonly<{
    grant: NonNullable<AutomationV3WorkerClaimRequest['restrictedRunGrant']>;
  }> | Readonly<{
    grant?: never;
    /** The person's own schedule on somebody else's computer. Their own sign-in starts it, so it needs no grant. */
    retainedTriggerId: string;
  }> | Readonly<{ grant?: never; keptStart: true }>));
  /**
   * This computer was made for the Run and its setup didn't finish: it failed, or the computer stopped during it. The
   * Run ends with this code, unless a step had begun, which proves that an earlier attempt did finish it.
   */
  creationSetupFailure?: string;
  /**
   * This computer was made for the Run, so nobody else goes on with it after an error. True when the error is the end of
   * a Run that has begun, false when this computer takes it again.
   */
  endsRun?: (error: unknown) => boolean;
  /** Restricted computer, start already accepted: beginning the Run still needs the sealed start. */
  restrictedRunGrant?: AutomationV3WorkerClaimRequest['restrictedRunGrant'];
  /** Opens a fresh observation key from the verified local kept start. Keep it off the wire and out of Run custody. */
  deriveObservationReservationKey?: () => Uint8Array;
  /** Automation origin carries sealed trigger context; direct origin carries an accepted snapshot. */
  definitionEnvelope?: string;
  /** A frozen v1 Action materialized by the Automation worker before moving into Workflow custody. */
  inlineAutomationAction?: Readonly<{ actionId: string; input: JsonObject; triggerEvidence: unknown }>;
  /** Automation-owned live source and optional session scope, copied from the claim receipt. */
  workflowDefinitionId?: string | null;
  scopeSessionId?: string | null;
  workflowAdmission?: AutomationV3WorkerWorkflowAdmission;
  /** Closing checkpoint of the newest succeeded occurrence of this scoped trigger. */
  lastSucceededRun?: Readonly<{ runId: string; checkpointEnvelope: string }>;
  /** Frozen cause depth from the server claim receipt, never recomputed by the daemon. */
  causeWorkDepth?: number;
  acceptedEnvelope?: string;
  workflowSnapshot?: AutomationV3WorkerWorkflowSnapshot;
  /** Accepted snapshot read while binding the saved start to the original owner key envelope. */
  loadedSnapshot?: RunStorageSnapshot;
  /** Automation origin only: separately frozen occurrence evidence. */
  automationEvidenceEnvelope?: string | null;
  /** Automation origin only: trigger definition envelope carrying per-source defaults. */
  triggerDefinitionEnvelope?: string | null;
  requiresSealedReportOnly?: true;
  admittedSelectedSessionId?: string;
  /** Automation origin only: immutable bounded cause captured at admission. */
  automationCause?: AutomationRunCause;
  sharedChartCheckArtifactId?: string;
  /** Automation origin only: server-owned metric Check now semantics. */
  subject?: WorkflowRunMetricCheckSubjectV1;
  eventSubject?: WorkflowRunTriageSubjectIndexV1;
  /** Omitted by older Homes. Present null means the admission had no recorded zone. */
  admittedScheduleTimezone?: string | null;
  /** Manual cause only: the Run's owner pressed Run now. The accepted snapshot keeps it. */
  invokedByOwner?: true;
  cleanupStop?: WorkflowCleanupStop;
  /** Exact live coordinator callback; the incumbent worker remains its owner. */
  registerReviewHoldRefresh?: (refresh: () => Promise<void>) => void;
  registerSessionCopySource?: (admit: AdmitWorkflowSessionCopySource) => void;
  registerRunRevisionSubmission?: (submit: (request: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) => void;
  /** Projects this claim's actual coordinator custody through the incumbent worker map. */
  registerLiveWorkProducer?: (producer: LiveWorkProducerV1) => () => void;
  /** Reserve the incumbent Machine budget. The worker reports a full budget before waiting. */
  acquireMachineStartCapacity?: (signal: AbortSignal | undefined, onFull: () => Promise<void>) => Promise<void>;
  /** Worker lifetime; unlike Stop, shutdown also cancels terminal storage. */
  storageSignal?: AbortSignal;
  signal?: AbortSignal;
}>;
