import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import * as zMini from '../zodRuntimePolicy.js';
import { DeploymentPreviewTemplateRefV1Schema } from '../deployments/deploymentEnvironmentRefV1.js';
import { WorkflowRoleOverridesV1Schema } from '../workflows/workflowRoleOverridesV1.js';
import { WorkflowResolvedInputsV1Schema } from '../workflows/workflowReferenceV1.js';
import { WorkflowLeafExecutionTargetV1Schema as WorkflowRunExecutionTargetV1Schema } from '../workflows/workflowExecutionTargetV1.js';
import { OptionalWorkflowVisibleTeamIdV1Schema as visibleTeamIdSchema } from '../workflows/workflowIdsV1.js';
import { PrivateProvisionBrokerArmReferenceV1Schema, WorkflowBrokerEventRentalArmV1Schema, WorkflowBrokerRentalArmReferenceV1Schema } from '../machines/managed/privateProvisionBrokerArmReferenceV1.js';
import { BrokerPermissionRefV1Schema } from '../broker/brokerPermissionV1.js';
import { AutomationStoredContentEnvelopeV1Schema } from './automationStoredContentEnvelopeV1.js';
import { ApprovalProfileIdV1Schema } from '../actions/approvalProfileIdV1.js';
import { AutomationDefinitionDisplayV1Schema } from './automationDefinitionDisplayV1.js';

export { visibleTeamIdSchema };

/** Authored run context shared by Session triggers and stored Workflow recipes. */
export const AutomationWorkflowTriggerContextV1Schema = lazyZodSchema(() => z.strictObject({
  /** Present for every new definition; omitted only by retained 0.2 storage. */
  display: z.optional(AutomationDefinitionDisplayV1Schema),
  approvalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
  privateProvisionArm: z.optional(z.union([PrivateProvisionBrokerArmReferenceV1Schema, WorkflowBrokerRentalArmReferenceV1Schema])),
  /** What the event Permission of this trigger is signed for. */
  brokerEventRental: z.optional(z.strictObject({ armingGrantId: z.uuid(), arm: WorkflowBrokerEventRentalArmV1Schema })),
  // Kept readable for existing development schedules that need to be allowed again.
  privateGscSchedule: z.optional(z.unknown()),
  brokerGscSchedule: z.optional(z.strictObject({
    brokerId: z.string().check(z.minLength(1)),
    permission: BrokerPermissionRefV1Schema,
    stop: AutomationStoredContentEnvelopeV1Schema,
  })),
  executionTarget: WorkflowRunExecutionTargetV1Schema,
  inputs: zMini.optional(WorkflowResolvedInputsV1Schema),
  visibleTeamId: visibleTeamIdSchema,
  roleOverrides: zMini.optional(WorkflowRoleOverridesV1Schema),
  /** Preview lifecycle source; the claimant reads current saved template intent. */
  deploymentPreview: z.optional(DeploymentPreviewTemplateRefV1Schema),
  /** Identifies the chat’s Repeat editor as the owner of this schedule. */
  repeatResult: z.optional(z.literal(true)),
  onComplete: z.optional(z.strictObject({ kind: z.literal('originating_session') })),
}));
