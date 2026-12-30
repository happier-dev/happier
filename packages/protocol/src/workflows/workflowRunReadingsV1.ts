import { AutomationTriggerIdSchema } from '../automations/automationTriggerIdentity.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { KEYSET_CURSOR_MAX_LENGTH_V1 } from '../pagination/keysetCursorV1.js';
import { z } from '../zodRuntimePolicy.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { WorkflowRunIdV1Schema } from './workflowIdsV1.js';
import { WorkflowRunInvocationIndexV1Schema, WorkflowRunStoredEnvelopeStringSchema } from './workflowProgressV1.js';
import { WorkflowCheckReadingV1Schema, WorkflowPublicCheckReadingV1Schema } from './workflowReadingV1.js';
import { AutomationIdV1Schema } from '../automations/automationIdV1.js';
import { BrokerDataViewSealedReadingV1Schema } from '../dataViews/brokerDataViewDeliveryV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema } from './workflowRunKeyV1.js';

const cursor = () => z.string().check(z.minLength(1), z.maxLength(KEYSET_CURSOR_MAX_LENGTH_V1));

export const WorkflowRunReadingsRequestV1Schema = lazyZodSchema(() => z.strictObject({
  operation: z.literal('readings'),
  triggerIds: z.array(AutomationTriggerIdSchema),
  page: z.optional(z.strictObject({ cursor: z.optional(cursor()) })),
}).check(z.superRefine(({ page, triggerIds }, context) => {
  if (page !== undefined && triggerIds.length !== 1) {
    context.addIssue({ code: 'custom', path: ['triggerIds'], message: 'A readings page requires one Trigger.' });
  }
})));
export type WorkflowRunReadingsRequestV1 = z.input<typeof WorkflowRunReadingsRequestV1Schema>;

const WorkflowRunReadingEntryV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    runId: WorkflowRunIdV1Schema,
    reading: WorkflowCheckReadingV1Schema,
  }),
  z.strictObject({
    runId: WorkflowRunIdV1Schema,
    automationId: asProtocolZod(AutomationIdV1Schema),
    reading: WorkflowPublicCheckReadingV1Schema,
    sealedReading: BrokerDataViewSealedReadingV1Schema,
  }),
  z.strictObject({
    runId: WorkflowRunIdV1Schema,
    keyCensus: WorkflowRunRecipientCensusResponseV1Schema,
    rootProgress: z.strictObject({
      index: WorkflowRunInvocationIndexV1Schema,
      contentEnvelope: WorkflowRunStoredEnvelopeStringSchema,
    }),
  }),
]));
export type WorkflowRunReadingEntryV1 = z.infer<typeof WorkflowRunReadingEntryV1Schema>;

export const WorkflowRunReadingsResultV1Schema = lazyZodSchema(() => z.strictObject({
  readingsByTriggerId: z.record(z.string(), z.array(WorkflowRunReadingEntryV1Schema)),
  page: z.optional(z.strictObject({ nextCursor: z.optional(cursor()) })),
}));
export type WorkflowRunReadingsResultV1 = z.infer<typeof WorkflowRunReadingsResultV1Schema>;
