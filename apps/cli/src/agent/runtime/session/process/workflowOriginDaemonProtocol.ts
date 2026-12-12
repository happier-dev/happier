import { z } from 'zod/mini';
import { SessionInputCausalPermissionAuthorityV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WorkerUpdateV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { WorkflowInvocationRecordIdSchema, WorkflowRunIdV1Schema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { WorkflowRunStateV1Schema } from '@happier-dev/protocol/workflows/workflowRunStateV1';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';

const offer = z.strictObject({
  runId: asHostProtocolZod(WorkflowRunIdV1Schema),
  invocationRecordId: asHostProtocolZod(WorkflowInvocationRecordIdSchema),
});
const revision = z.int().check(z.nonnegative());
const workerUpdate = asHostProtocolZod(WorkerUpdateV1Schema).check(z.refine(update => update.workerKind === 'workflow_run'));

export const WorkflowOriginDaemonDemandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), cursor: z.optional(z.string()) }),
  z.strictObject({ kind: z.literal('step_current'), localInputId: z.string(), offer }),
  z.strictObject({ kind: z.literal('step_withdrawn'), localInputId: z.string(), offer }),
  z.strictObject({ kind: z.literal('worker_current'), worker: z.strictObject({
    runId: asHostProtocolZod(WorkflowRunIdV1Schema), revision,
    state: asHostProtocolZod(WorkflowRunStateV1Schema), attentionRequired: z.boolean(),
  }) }),
]);
export type WorkflowOriginDaemonDemand = z.infer<typeof WorkflowOriginDaemonDemandSchema>;

export const WorkflowOriginDaemonResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), nextCursor: z.optional(z.string()), incomplete: z.boolean(),
    steps: z.array(z.strictObject({ localInputId: z.string(), text: z.string(), workflowInvocation: offer,
      causalPermissionAuthority: asHostProtocolZod(SessionInputCausalPermissionAuthorityV1Schema),
      workDepth: z.int().check(z.nonnegative()),
    })),
    workers: z.array(z.strictObject({ update: workerUpdate, revision, attentionRequired: z.boolean(), wake: z.boolean() })),
  }),
  z.strictObject({ kind: z.literal('step_current'), current: z.boolean() }),
  z.strictObject({ kind: z.literal('step_withdrawn') }),
  z.strictObject({ kind: z.literal('worker_current'), current: z.boolean() }),
]);
export type WorkflowOriginDaemonResult = z.infer<typeof WorkflowOriginDaemonResultSchema>;
