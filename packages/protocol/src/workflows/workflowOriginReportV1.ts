import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowRunIdV1Schema, workflowRunWorkerUpdateLocalIdPartsV1 } from './workflowIdsV1.js';

export const SCOPED_WORKFLOW_ORIGIN_REPORT_ROUTE = '/v2/sessions/:sessionId/workflow-origin-report';
export const WORKFLOW_ORIGIN_REPORT_GRANT_KIND = 'workflow_origin_report';

export function bindScopedWorkflowOriginReportPath(sessionId: string): string {
  return SCOPED_WORKFLOW_ORIGIN_REPORT_ROUTE.replace(':sessionId', encodeURIComponent(sessionId));
}

export function workflowOriginReportLocalIdPrefix(runId: string): string {
  return workflowRunWorkerUpdateLocalIdPartsV1(runId, '').join('');
}

export function workflowOriginReportLocalId(runId: string, revision: number): string {
  return workflowRunWorkerUpdateLocalIdPartsV1(runId, revision).join('');
}

export const ScopedWorkflowOriginReportRequestSchema = lazyZodSchema(() => {
  const identity = { runId: WorkflowRunIdV1Schema, revision: z.int().check(z.positive()) };
  return z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('pull'), cursor: z.optional(WorkflowRunIdV1Schema) }),
    z.strictObject({ operation: z.literal('current'), ...identity }),
    z.strictObject({ operation: z.literal('ack'), ...identity }),
  ]);
});
export type ScopedWorkflowOriginReportRequest = z.infer<typeof ScopedWorkflowOriginReportRequestSchema>;

export const ScopedWorkflowOriginReportEnvelopeSchema = lazyZodSchema(() => z.strictObject({
  t: z.literal('encrypted'), c: z.string().check(z.minLength(1)),
}));

export const ScopedWorkflowOriginReportResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  report: z.optional(z.strictObject({
    runId: WorkflowRunIdV1Schema, revision: z.int().check(z.positive()),
    content: ScopedWorkflowOriginReportEnvelopeSchema,
  })),
  nextCursor: z.optional(WorkflowRunIdV1Schema),
  current: z.optional(z.boolean()),
})));
