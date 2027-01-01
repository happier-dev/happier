import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../json/storedReadSchema.js';

import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { DeploymentEnvironmentRefV1Schema, DeploymentPreviewTemplateRefV1Schema } from '../deployments/deploymentEnvironmentRefV1.js';
import {
  WorkflowMaterializedLeafV1Schema,
  WorkflowDefinitionSavedByV1Schema,
} from '../workflows/workflowDefinitionV1.js';
import { WorkflowDefinitionV1Schema, WorkflowStepSchema } from '../workflows/workflowV1.js';
import { WorkflowTriggerTestSelectionV1Schema } from '../workflows/workflowTestSelectionV1.js';
import { ArmedWorkflowVersionsV1Schema } from '../workflows/armedWorkflowCopyV1.js';
import { WorkflowAutomationDefinitionRefV1StringSchema } from '../workflows/workflowDefinitionRefV1.js';
import { ArtifactOwnerV1Schema } from '../artifacts/artifactOwnerV1.js';
import { AutomationActionTriggerSchema } from './automationActionTriggerV1.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import { SessionPlacementSelectionV1Schema } from '../sessions/creation/sessionPlacementSelectionV1.js';
import { WorkflowPoolPlacementV1Schema } from '../workflows/workflowWorkspaceV1.js';
import { AutomationTriggerIdSchema } from './automationTriggerIdentity.js';
import { WorkSpendingLimitV1Schema } from '../usage/workSpendingLimitV1.js';
import { WorkflowApprovedOperationV1Schema } from '../actions/approvedOperationV1.js';
import { StrictJsonValueSchema, isJsonObject } from '../json/strictJsonValue.js';
import { LeveledSettingChoicesV1Schema } from '../teams/leveledSettingChoicesV1.js';
import { BrokerDataViewDeliveryPinV1Schema } from '../dataViews/brokerDataViewDeliveryPinV1.js';
import { WorkflowSeriesConditionV1Schema } from '../workflows/workflowReferenceV1.js';
import {
  addAutomationStoredEnvelopeUtf8LimitIssue,
  AutomationStoredContentEnvelopeV1Schema,
  MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES,
} from './automationStoredContentEnvelopeV1.js';
import {
  AutomationDefinitionDisplayV1Schema,
  type AutomationDefinitionDisplayV1,
} from './automationDefinitionDisplayV1.js';

export {
  AutomationDefinitionDisplayV1Schema,
  type AutomationDefinitionDisplayV1,
} from './automationDefinitionDisplayV1.js';

import { OptionalWorkflowVisibleTeamIdV1Schema } from '../workflows/workflowIdsV1.js';
import { AutomationWorkflowTriggerContextV1Schema } from './automationWorkflowTriggerContextV1.js';
export { AutomationWorkflowTriggerContextV1Schema } from './automationWorkflowTriggerContextV1.js';

const UTF8_ENCODER = new TextEncoder();

// The standalone Workflow start settles a reached limit through the schedule pause disposition.
export const StandaloneScheduleSpendingLimitV1Schema = lazyZodSchema(() =>
  WorkSpendingLimitV1Schema.check(z.refine(limit => limit.period.kind === 'month' && limit.response === 'pause',
    'A standalone Workflow schedule uses a monthly pause limit')));


/** Server-visible structural relationship; never private Workflow content. */
export const AutomationManagedTargetV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: preservedBoundedNfcString(191, 'Home ids'),
  managedId: preservedBoundedNfcString(191, 'Managed resource ids'),
}));
export type AutomationManagedTargetV1 = z.infer<typeof AutomationManagedTargetV1Schema>;

const observationFields = () => ({
  kind: z.literal('observationOnly'),
  deploymentEnvironment: z.optional(DeploymentEnvironmentRefV1Schema),
  brokerDelivery: z.optional(BrokerDataViewDeliveryPinV1Schema),
  brokerDeliveryReview: z.optional(z.string().check(z.minLength(1))),
  hostedDataViewAlert: z.optional(z.strictObject({
    condition: WorkflowSeriesConditionV1Schema,
    // The Channels owner parses its registered destination on receipt at Home.
    destination: StrictJsonValueSchema.check(z.refine(isJsonObject)),
  })),
  hostedDataViewDigest: z.optional(z.strictObject({
    destination: StrictJsonValueSchema.check(z.refine(isJsonObject)),
  })),
});
const hasSingleViewDelivery = (value: {
  hostedDataViewDigest?: unknown; hostedDataViewAlert?: unknown; brokerDelivery?: unknown; brokerDeliveryReview?: unknown;
}) => value.brokerDelivery === undefined
  ? value.brokerDeliveryReview === undefined && (value.hostedDataViewDigest === undefined || value.hostedDataViewAlert === undefined)
  : value.hostedDataViewDigest === undefined && value.hostedDataViewAlert === undefined;

export const AutomationObservationOnlyDraftV1Schema = lazyZodSchema(() =>
  z.strictObject(observationFields()).check(z.refine(hasSingleViewDelivery)));

/** Non-executable Event enrollment, stored by the existing Definition revision owner. */
export const AutomationObservationOnlyDefinitionV1Schema = lazyZodSchema(() => z.strictObject({
  ...observationFields(),
  // Historical reviews retain a permission reference after Home drops its execution input.
  brokerDelivery: z.optional(z.extend(BrokerDataViewDeliveryPinV1Schema, {
    input: z.optional(BrokerDataViewDeliveryPinV1Schema.shape.input),
  })),
  templateVersion: z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER)),
}).check(z.refine(hasSingleViewDelivery)));
export type AutomationObservationOnlyDefinitionV1 = z.infer<typeof AutomationObservationOnlyDefinitionV1Schema>;

export function parseAutomationObservationOnlyDefinitionV1(serialized: unknown): AutomationObservationOnlyDefinitionV1 | null {
  if (typeof serialized !== 'string') return null;
  let value: unknown;
  try { value = JSON.parse(serialized); } catch { return null; }
  const parsed = AutomationObservationOnlyDefinitionV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Private repository routing only; this configuration never establishes deploy consent. */
export const AutomationDeploymentTriggerFilterV1Schema = lazyZodSchema(() => z.strictObject({
  branch: z.optional(z.string().check(z.minLength(1))),
  paths: z.optional(z.array(z.string().check(z.minLength(1)))),
  brokerManaged: z.optional(z.literal(true)),
}));
export const AutomationDeploymentTriggerV1Schema = lazyZodSchema(() => z.strictObject({
  triggerId: AutomationTriggerIdSchema,
  ...AutomationDeploymentTriggerFilterV1Schema.shape,
}));
export type AutomationDeploymentTriggerV1 = z.infer<typeof AutomationDeploymentTriggerV1Schema>;

/** Private authority-bearing projection: an unknown restriction must never be erased on a stored read. */
export const WorkflowTriggerActorConsentV1Schema = lazyZodSchema(() => z.strictObject({
  actionIds: AutomationActionTriggerSchema.shape.actionIds,
  phase: AutomationActionTriggerSchema.shape.phase,
  subject: AutomationActionTriggerSchema.shape.subject,
  agentSteps: z.array(z.strictObject({
    sourceKey: WorkflowMaterializedLeafV1Schema.shape.sourceKey,
    blockId: WorkflowMaterializedLeafV1Schema.shape.blockId,
    document: WorkflowStepSchema.shape.document,
    input: WorkflowStepSchema.shape.input,
    inputMode: WorkflowStepSchema.shape.inputMode,
    selection: WorkflowMaterializedLeafV1Schema.shape.selection,
    executionTarget: WorkflowMaterializedLeafV1Schema.shape.executionTarget,
    participant: WorkflowMaterializedLeafV1Schema.shape.participant,
    role: WorkflowMaterializedLeafV1Schema.shape.role,
  })),
  /** Authored identities corresponding to the approved Action effects, absent from earlier 0.3 consent. */
  actionStepRefs: z.optional(z.array(z.strictObject({
    sourceKey: WorkflowMaterializedLeafV1Schema.shape.sourceKey,
    blockId: WorkflowMaterializedLeafV1Schema.shape.blockId,
  }))),
  /** Child Workflow body revisions are pinned even when a child has no executable leaf yet. */
  childRevisions: z.optional(z.array(z.strictObject({
    sourceKey: WorkflowMaterializedLeafV1Schema.shape.sourceKey,
    bodyVersion: z.number().check(z.int(), z.nonnegative()),
  }))),
}));
defineStoredReadProjection(WorkflowTriggerActorConsentV1Schema, () => WorkflowTriggerActorConsentV1Schema);

export const AutomationStoredWorkflowDefinitionV2Schema = lazyZodSchema(() => z.strictObject({
  ...AutomationWorkflowTriggerContextV1Schema.shape,
  settings: z.optional(LeveledSettingChoicesV1Schema),
  testSelection: z.optional(WorkflowTriggerTestSelectionV1Schema),
  /** Lifetime Session selected when this Trigger was saved. Earlier definitions omit it. */
  scopeSessionId: z.optional(z.string().check(z.minLength(1))),
  /** The explicit Session in a scheduled Repeat supplies execution placement. */
  selectedSessionId: z.optional(preservedBoundedNfcString(191, 'Session ids')),
  /** The schedule uses its lifetime Session only as the report address. */
  reportOnly: z.optional(z.literal(true)),
  /** Preview Environment selected when this Trigger was saved, including whose it is. */
  deploymentPreview: z.optional(z.strictObject({
    ...DeploymentPreviewTemplateRefV1Schema.shape,
    owner: z.optional(ArtifactOwnerV1Schema),
  })),
  // Encrypted triggers remember who owned each fixed Environment when it was saved.
  fixedEnvironmentOwners: z.optional(z.record(z.string().check(z.minLength(1)), ArtifactOwnerV1Schema)),
  /** Explicit choice on the trigger set, including Account settings. Older values may be inherited. */
  approvalProfileChosen: z.optional(z.literal(true)),
  workspace: z.optional(z.strictObject({
    directory: z.string().check(z.minLength(1)),
    workspaceRefId: zMini.optional(preservedBoundedNfcString(191, 'Workspace reference ids')),
    sessionPlacement: z.optional(z.union([SessionPlacementSelectionV1Schema, WorkflowPoolPlacementV1Schema])),
  })),
  inlineDefinition: zMini.optional(WorkflowDefinitionV1Schema),
  /** Host-noted: who wrote `inlineDefinition`. A saved Workflow keeps this itself. */
  inlineSavedBy: zMini.optional(WorkflowDefinitionSavedByV1Schema),
  /** Named target selected when this Trigger was saved. Catalog entries have no Artifact owner. */
  workflowTarget: z.optional(z.strictObject({
    workflowDefinitionId: WorkflowAutomationDefinitionRefV1StringSchema,
    owner: z.nullable(ArtifactOwnerV1Schema),
  })),
  /** Turned off, and nothing is signed for it. The person chose the private Broker to start it, so turning it on signs for that again. */
  startedByBroker: z.optional(z.literal(true)),
  /** The versions of the named Workflow, and of those inside it, that this Trigger's sealed start holds. */
  armedWorkflow: z.optional(ArmedWorkflowVersionsV1Schema),
  /** Preset selected when this Trigger was saved, including whose it is. */
  presetTarget: z.optional(z.strictObject({
    homeId: z.string().check(z.minLength(1)),
    presetId: z.string().check(z.minLength(1)),
    owner: ArtifactOwnerV1Schema,
  })),
  deploymentTriggers: z.optional(z.array(AutomationDeploymentTriggerV1Schema)),
  spendingLimits: z.optional(z.record(AutomationTriggerIdSchema, StandaloneScheduleSpendingLimitV1Schema)),
  /** Host-produced person consent; never an authored trigger operand. */
  actionApprovals: z.optional(z.array(z.strictObject({
    triggerId: AutomationTriggerIdSchema,
    operation: WorkflowApprovedOperationV1Schema,
  }))),
  /** Triggers a person set to Ask: their Runs ask at each step, also in a Workflow the person saved. */
  actionAsks: z.optional(z.array(AutomationTriggerIdSchema)),
  /** Actor-reviewed shared trigger facts; private content never enters summaries. */
  actorConsent: z.optional(WorkflowTriggerActorConsentV1Schema),
}));
export type AutomationStoredWorkflowDefinitionV2 = z.infer<typeof AutomationStoredWorkflowDefinitionV2Schema>;
export type WorkflowTriggerContextV1 = AutomationStoredWorkflowDefinitionV2;
export const AutomationStoredWorkflowDefinitionV2ReadSchema: typeof AutomationStoredWorkflowDefinitionV2Schema = createStoredReadSchema(AutomationStoredWorkflowDefinitionV2Schema);

/**
 * The current Automation definition recipe for managed workflows.
 *
 * The V1 one-shot recipe is retained only for historical reads. This recipe has no synthetic
 * one-shot target. The assignment owns the machine; this payload owns run
 * context and an inline target's definition. Workflow references resolve live
 * at claim and are never copied into this payload.
 */
function createAutomationStoredWorkflowDefinitionRecipeV2Schema(definitionSchema: z.ZodMiniType<{ workspace?: unknown; reportOnly?: true; selectedSessionId?: string }>) {
  return z.strictObject({
    v: z.literal(2),
    templateVersion: z.number().check(z.int(), z.nonnegative(), z.int()),
    workflow: AutomationStoredContentEnvelopeV1Schema,
    /** Account triggers whose execution does not come from a saved Workflow Machine. */
    placement: z.optional(z.enum(['action_invocation', 'source_session', 'hosted_deploy_on_push'])),
    managedTarget: z.optional(z.nullable(AutomationManagedTargetV1Schema)),
    /** Content-free managed preset placement for unattended/scheduled sandbox acquisition. */
    presetTarget: z.optional(z.strictObject({
      homeId: preservedBoundedNfcString(191, 'Home ids'),
      presetId: preservedBoundedNfcString(191, 'Preset ids'),
      controllerMachineId: z.optional(preservedBoundedNfcString(191, 'Controller machine ids')),
    })),
    /** Content-free Machine Pool of the trigger's own Account. The Pool chooses the Run's computer at admission. */
    poolTarget: z.optional(lazyZodSchema(() => zMini.pick(WorkflowPoolPlacementV1Schema, { homeId: true, poolId: true }))),
    /** The selected Session supplies committed execution placement at admission. */
    selectedSessionId: z.optional(preservedBoundedNfcString(191, 'Session ids')),
    /** The writer's report-only schedule admission, readable without opening its private Workflow. */
    reportOnly: z.optional(z.literal(true)),
    /** A private Broker may start this. Readable without its content, so it can be turned off when that can't be opened. */
    privateProvisionArm: z.optional(z.literal(true)),
    /** Selected Run audience, readable without opening the private trigger context. */
    visibleTeamId: OptionalWorkflowVisibleTeamIdV1Schema,
    deploymentEnvironment: z.optional(DeploymentEnvironmentRefV1Schema),
    triggerEvidence: z.null(),
  }).check(z.superRefine((value, context) => {
    addAutomationStoredEnvelopeUtf8LimitIssue(
      value,
      context,
      'Automation workflow definition recipe exceeds its UTF-8 byte limit',
    );
    if (value.placement === 'source_session'
      && (value.presetTarget || value.poolTarget || value.deploymentEnvironment || value.privateProvisionArm || value.managedTarget)) {
      context.addIssue({ code: 'custom', path: ['placement'], message: 'A source Session supplies the entire placement' });
    }
    if (value.selectedSessionId && (value.placement || value.reportOnly || value.presetTarget || value.poolTarget
      || value.deploymentEnvironment || value.privateProvisionArm || value.managedTarget)) {
      context.addIssue({ code: 'custom', path: ['selectedSessionId'], message: 'A picked Session supplies the execution placement' });
    }
    if (value.placement === 'hosted_deploy_on_push'
      && (!value.deploymentEnvironment || value.deploymentEnvironment.previewRole
        || value.presetTarget || value.poolTarget || value.privateProvisionArm || value.managedTarget)) {
      context.addIssue({ code: 'custom', path: ['placement'], message: 'A hosted Deploy on push requires its Environment' });
    }
    if (value.workflow.t === 'plain') {
      const definition = definitionSchema.safeParse(value.workflow.v);
      if (!definition.success || (definition.data.workspace === undefined) !== (value.placement !== undefined)) {
        context.addIssue({
          code: "custom",
          path: ['workflow'],
          message: 'Automation workflow definition is invalid for its placement',
        });
      } else if (value.selectedSessionId !== definition.data.selectedSessionId) {
        context.addIssue({ code: 'custom', path: ['selectedSessionId'], message: 'Selected Session metadata must match its Workflow' });
      } else if (value.reportOnly && !definition.data.reportOnly) {
        context.addIssue({ code: 'custom', path: ['reportOnly'], message: 'Report-only metadata must match its Workflow' });
      }
    }
  }));
}

// Writes admit the canonical plain payload. Stored reads re-read the opaque plain payload through
// the tolerant definition reader, so an extra stored field is dropped instead of hiding the recipe.
export const AutomationStoredWorkflowDefinitionRecipeV2Schema = defineStoredReadProjection(
  createAutomationStoredWorkflowDefinitionRecipeV2Schema(AutomationStoredWorkflowDefinitionV2Schema),
  () => z.pipe(createStoredReadSchema(
    createAutomationStoredWorkflowDefinitionRecipeV2Schema(AutomationStoredWorkflowDefinitionV2ReadSchema),
  ), z.transform((recipe) => recipe.workflow.t === 'plain'
    ? {
      ...recipe,
      workflow: AutomationStoredContentEnvelopeV1Schema.parse({
        t: 'plain',
        v: AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.workflow.v),
      }),
    }
    : recipe)),
);
export type AutomationStoredWorkflowDefinitionRecipeV2 = z.infer<
  typeof AutomationStoredWorkflowDefinitionRecipeV2Schema
>;
export const AutomationStoredWorkflowDefinitionRecipeV2ReadSchema: typeof AutomationStoredWorkflowDefinitionRecipeV2Schema =
  createStoredReadSchema(AutomationStoredWorkflowDefinitionRecipeV2Schema);

export type AutomationStoredWorkflowDefinitionRecipeV2Result =
  | Readonly<{
    kind: 'available';
    recipe: AutomationStoredWorkflowDefinitionRecipeV2;
    serialized: string;
  }>
  | Readonly<{ kind: 'contentInvalid' }>;

export function parseAutomationStoredWorkflowDefinitionRecipeV2(
  serialized: unknown,
): AutomationStoredWorkflowDefinitionRecipeV2Result {
  if (
    typeof serialized !== 'string'
    || UTF8_ENCODER.encode(serialized).byteLength > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES
  ) return { kind: 'contentInvalid' };
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    return { kind: 'contentInvalid' };
  }
  const parsed = AutomationStoredWorkflowDefinitionRecipeV2ReadSchema.safeParse(value);
  return parsed.success
    ? { kind: 'available', recipe: parsed.data, serialized }
    : { kind: 'contentInvalid' };
}

export function serializeAutomationStoredWorkflowDefinitionRecipeV2(
  recipe: unknown,
): AutomationStoredWorkflowDefinitionRecipeV2Result {
  const parsed = AutomationStoredWorkflowDefinitionRecipeV2Schema.safeParse(recipe);
  if (!parsed.success) return { kind: 'contentInvalid' };
  const serialized = createCanonicalJsonSigningInput(parsed.data);
  return UTF8_ENCODER.encode(serialized).byteLength > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES
    ? { kind: 'contentInvalid' }
    : { kind: 'available', recipe: parsed.data, serialized };
}
