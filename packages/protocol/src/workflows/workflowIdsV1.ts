import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import { WorkflowDecimalV1Schema } from './workflowDecimalV1.js';

/** Shared database-identity boundary; semantic schemas import these leaves without pulling progress/runtime graphs. */
export const WorkflowRunIdV1Schema = preservedBoundedNfcString(191, 'Workflow Run ids');
export const RepositoryWorkflowLookupKeyV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[0-9a-f]{64}$(?![\s\S])/u)));
/** New direct admissions use a caller-allocated UUID; stored/read ids also accept incumbent Automation CUIDs. */
export const WorkflowDirectRunAdmissionIdV1Schema = lazyZodSchema(() => z.string().check(z.uuid()));
export const WorkflowInvocationRecordIdSchema = preservedBoundedNfcString(191, 'Workflow invocation record ids');
export const WorkflowDefinitionIdV1Schema = preservedBoundedNfcString(191, 'Workflow definition ids');
export const WorkflowMachineIdV1Schema = preservedBoundedNfcString(191, 'Workflow Machine ids');
export const WorkflowVisibleTeamIdV1Schema = preservedBoundedNfcString(191, 'Team ids');
export const OptionalWorkflowVisibleTeamIdV1Schema = lazyZodSchema(() => z.optional(z.nullable(WorkflowVisibleTeamIdV1Schema)));

export const WorkflowArtifactRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  headerVersion: z.number().check(z.int(), z.nonnegative(), z.int()),
  bodyVersion: z.number().check(z.int(), z.nonnegative(), z.int()),
}));
export type WorkflowArtifactRevisionV1 = z.infer<typeof WorkflowArtifactRevisionV1Schema>;

export const WorkflowRunSeedAddressV1Schema = lazyZodSchema(() => z.strictObject({
  seededFromRunId: WorkflowRunIdV1Schema,
  sourceAttemptId: WorkflowInvocationRecordIdSchema,
}));

/** The committed Session card is addressed by the same parts as the delivery offer. */
export function workflowRunWorkerUpdateLocalIdPartsV1<RunId, Revision>(runId: RunId, revision: Revision) {
  return ['workflow-run:', runId, ':', revision] as const;
}

/** Lookup addresses only: the publication owner reopens these under the admitted requester. */
export const WorkflowAcceptedInvocationAddressV1Schema = z.strictObject({
  runId: WorkflowRunIdV1Schema,
  invocationRecordId: WorkflowInvocationRecordIdSchema,
  invocationAttempt: WorkflowDecimalV1Schema,
});
