import { z } from 'zod/mini';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SessionInputCausalPermissionAuthorityV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WorkflowTurnPurposeV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { HostedRunStartedByV1Schema } from '@happier-dev/protocol/sessions/relations/startedByV1';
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

const scopedHomeReport = z.optional(z.literal(true));
export const WorkflowOriginDaemonDemandSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('page'), scopedHomeReport, cursor: z.optional(z.string()),
    sessionEncryptionMode: z.optional(z.enum(['plain', 'e2ee'])),
  }),
  z.strictObject({ kind: z.literal('step_current'), scopedHomeReport, localInputId: z.string(), offer }),
  z.strictObject({ kind: z.literal('step_withdrawn'), scopedHomeReport, localInputId: z.string(), offer }),
  z.strictObject({ kind: z.literal('worker_acknowledged'), scopedHomeReport, runId: asHostProtocolZod(WorkflowRunIdV1Schema), revision }),
  z.strictObject({ kind: z.literal('worker_current'), scopedHomeReport, worker: z.strictObject({
    runId: asHostProtocolZod(WorkflowRunIdV1Schema), revision,
    state: asHostProtocolZod(WorkflowRunStateV1Schema), attentionRequired: z.boolean(),
  }) }),
]);
export type WorkflowOriginDaemonDemand = z.infer<typeof WorkflowOriginDaemonDemandSchema>;

export const WorkflowOriginDaemonWorkerOfferSchema = z.strictObject({ update: workerUpdate, promptUpdate: z.optional(workerUpdate), revision, attentionRequired: z.boolean(), wake: z.boolean(),
      finishedAtMs: z.optional(z.int()),
      stored: z.optional(z.literal(true)),
      starter: z.optional(asHostProtocolZod(HostedRunStartedByV1Schema)),
      actionRequestAttributionV1: z.optional(asHostProtocolZod(ActionRequestAttributionV1Schema)),
      causalPermissionAuthority: z.optional(asHostProtocolZod(SessionInputCausalPermissionAuthorityV1Schema)),
    });

export const WorkflowOriginDaemonResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), nextCursor: z.optional(z.string()), incomplete: z.boolean(),
    steps: z.array(z.strictObject({ localInputId: z.string(), text: z.string(),
      workflowInvocation: z.extend(offer, { turnPurpose: z.optional(asHostProtocolZod(WorkflowTurnPurposeV1Schema)) }),
      causalPermissionAuthority: asHostProtocolZod(SessionInputCausalPermissionAuthorityV1Schema),
      workDepth: z.int().check(z.nonnegative()), actionRequestAttributionV1: z.optional(asHostProtocolZod(ActionRequestAttributionV1Schema)),
    })),
    workers: z.array(WorkflowOriginDaemonWorkerOfferSchema),
  }),
  z.strictObject({ kind: z.literal('step_current'), current: z.boolean() }),
  z.strictObject({ kind: z.literal('step_withdrawn') }),
  z.strictObject({ kind: z.literal('worker_acknowledged') }),
  z.strictObject({ kind: z.literal('worker_current'), current: z.boolean() }),
]);
export type WorkflowOriginDaemonResult = z.infer<typeof WorkflowOriginDaemonResultSchema>;
