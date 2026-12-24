import type {
  AutomationAccountCurrentnessWitnessV1,
  AutomationRunCause,
} from '@happier-dev/protocol';
import type { AutomationV3WorkerClaimRequest, AutomationV3WorkerWorkflowSnapshot } from '@happier-dev/protocol/automations/automationApiV3';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { LiveWorkProducerV1 } from '../lifecycle/managedActivity';
import type { RestrictedWorkflowFirstStart } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';

/**
 * Origin-neutral claim seam shared by Automation and direct Workflow Runs.
 * The single production composition owner is
 * `createProductionWorkflowRunCoordinator` in `./production`; every consumer
 * types its coordinator against that owner's returned claim-to-result
 * contract rather than a parallel composition wrapper.
 */
export type WorkflowClaimForCoordination = Readonly<{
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
  restrictedFirstStart?: RestrictedWorkflowFirstStart & (Readonly<{
    grant: NonNullable<AutomationV3WorkerClaimRequest['restrictedRunGrant']>;
    teamArmingGrantId?: never;
  }> | Readonly<{
    grant?: never;
    teamArmingGrantId: string;
  }>);
  /** Restricted computer, start already accepted: beginning the Run still needs the sealed start. */
  restrictedRunGrant?: AutomationV3WorkerClaimRequest['restrictedRunGrant'];
  /** Automation origin carries sealed trigger context; direct origin carries an accepted snapshot. */
  definitionEnvelope?: string;
  /** A frozen v1 Action materialized by the Automation worker before moving into Workflow custody. */
  inlineAutomationAction?: Readonly<{ actionId: string; input: JsonObject; triggerEvidence: unknown }>;
  /** Automation-owned live source and optional session scope, copied from the claim receipt. */
  workflowDefinitionId?: string | null;
  scopeSessionId?: string | null;
  /** Closing checkpoint of the newest succeeded occurrence of this scoped trigger. */
  lastSucceededRun?: Readonly<{ runId: string; checkpointEnvelope: string }>;
  /** Frozen cause depth from the server claim receipt, never recomputed by the daemon. */
  causeWorkDepth?: number;
  acceptedEnvelope?: string;
  workflowSnapshot?: AutomationV3WorkerWorkflowSnapshot;
  /** Automation origin only: separately frozen occurrence evidence. */
  automationEvidenceEnvelope?: string | null;
  /** Automation origin only: trigger definition envelope carrying per-source defaults. */
  triggerDefinitionEnvelope?: string | null;
  /** Automation origin only: immutable bounded cause captured at admission. */
  automationCause?: AutomationRunCause;
  /** Exact live coordinator callback; the incumbent worker remains its owner. */
  registerReviewHoldRefresh?: (refresh: () => Promise<void>) => void;
  /** Projects this claim's actual coordinator custody through the incumbent worker map. */
  registerLiveWorkProducer?: (producer: LiveWorkProducerV1) => () => void;
  /** Reserve the incumbent Machine budget. The worker reports a full budget before waiting. */
  acquireMachineStartCapacity?: (signal: AbortSignal | undefined, onFull: () => Promise<void>) => Promise<void>;
  /** The claim's transport owner keeps custody until this optional delivery settles. */
  onSummaryDelivery?: (delivery: Promise<void>) => void;
  /** Worker lifetime; unlike Stop, shutdown also cancels terminal storage and summary delivery. */
  storageSignal?: AbortSignal;
  signal?: AbortSignal;
}>;
