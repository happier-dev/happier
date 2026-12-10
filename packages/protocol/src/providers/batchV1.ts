import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ProviderErrorV1Schema } from './errors.js';
import { ProviderConnectionIdSchema, ProviderMachineIdSchema } from './ids.js';

const jsonObject = lazyZodSchema(() => z.record(z.string(), StrictJsonValueSchema));
const nonempty = lazyZodSchema(() => z.string().check(z.minLength(1)));
const batchId = lazyZodSchema(() => z.string().check(z.regex(/^[a-zA-Z0-9_-]+$/u)));
const count = lazyZodSchema(() => z.int().check(z.nonnegative()));

export const ProviderBatchSubmitFieldsV1Schema = lazyZodSchema(() => z.strictObject({
  endpoint: nonempty,
  model: nonempty,
  requests: z.array(z.strictObject({ customId: nonempty, body: jsonObject })).check(z.minLength(1)),
}).check(z.superRefine(({ model, requests }, ctx) => {
  const customIds = new Set<string>();
  requests.forEach((request, index) => {
    if (customIds.has(request.customId)) {
      ctx.addIssue({ code: 'custom', path: ['requests', index, 'customId'], message: 'Duplicate request ID' });
    }
    customIds.add(request.customId);
    if (request.body.model !== undefined && request.body.model !== model) {
      ctx.addIssue({ code: 'custom', path: ['requests', index, 'body', 'model'], message: 'Request must use the Batch model' });
    }
  });
})));

const submit = lazyZodSchema(() => z.safeExtend(ProviderBatchSubmitFieldsV1Schema, { operation: z.literal('submit') }));
const status = lazyZodSchema(() => z.strictObject({ operation: z.literal('status'), batchId }));
const results = lazyZodSchema(() => z.strictObject({ operation: z.literal('results'), batchId, cursor: z.optional(nonempty) }));
const cancel = lazyZodSchema(() => z.strictObject({ operation: z.literal('cancel'), batchId }));

export const ProviderBatchOperationV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [submit, status, results, cancel]));
export type ProviderBatchOperationV1 = z.output<typeof ProviderBatchOperationV1Schema>;

const connectionFields = { machineId: ProviderMachineIdSchema, connectionId: ProviderConnectionIdSchema };
export const ProviderBatchRequestV1Schema = lazyZodSchema(() => z.strictObject({ ...connectionFields, batch: ProviderBatchOperationV1Schema }));
export const PROVIDER_BATCH_INPUT_SCHEMAS_V1 = {
  submit: lazyZodSchema(() => z.strictObject({ ...connectionFields, batch: submit })),
  status: lazyZodSchema(() => z.strictObject({ ...connectionFields, batch: status })),
  results: lazyZodSchema(() => z.strictObject({ ...connectionFields, batch: results })),
  cancel: lazyZodSchema(() => z.strictObject({ ...connectionFields, batch: cancel })),
} as const;
export type ProviderBatchRequestV1 = z.output<typeof ProviderBatchRequestV1Schema>;

const vendorFailure = lazyZodSchema(() => z.strictObject({ message: nonempty,
  code: z.optional(z.union([z.string(), z.int()])) }));

export const ProviderBatchJobV1Schema = lazyZodSchema(() => z.strictObject({
  id: batchId,
  state: nonempty,
  model: nonempty,
  endpoint: nonempty,
  provider: z.optional(nonempty),
  cancelAvailable: z.optional(z.literal(true)),
  requestCounts: z.strictObject({ total: count, completed: count, failed: count }),
  error: z.optional(vendorFailure),
}));
export type ProviderBatchJobV1 = z.output<typeof ProviderBatchJobV1Schema>;

export const ProviderBatchResultsV1Schema = lazyZodSchema(() => z.strictObject({
  rows: z.array(z.strictObject({ customId: nonempty, response: z.nullable(jsonObject), error: z.nullable(jsonObject) })),
  nextCursor: z.nullable(nonempty),
}));
export type ProviderBatchResultsV1 = z.output<typeof ProviderBatchResultsV1Schema>;

export const ProviderBatchResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.literal('success'), batch: ProviderBatchJobV1Schema }),
  z.strictObject({ status: z.literal('success'), results: ProviderBatchResultsV1Schema }),
  z.strictObject({ status: z.literal('vendor_refused'), httpStatus: z.int(), error: z.optional(vendorFailure),
    refreshedBatch: z.optional(ProviderBatchJobV1Schema) }),
  z.strictObject({ status: z.literal('error'), error: ProviderErrorV1Schema }),
]));
export type ProviderBatchResultV1 = z.output<typeof ProviderBatchResultV1Schema>;
