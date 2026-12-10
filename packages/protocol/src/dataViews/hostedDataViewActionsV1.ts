import { z } from '../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { HostedTermsAcceptanceSchema } from '../auth/hostedTermsAcceptance.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

const id = z.string().check(z.minLength(1));
const positiveInt = z.number().check(z.int(), z.positive());

export const HostedDataViewDeliveryBindingV1Schema = z.strictObject({
  connectionId: id,
  connectionRevision: positiveInt,
  destinationDigest: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  credentialResourceId: id,
  credentialRevision: positiveInt,
});
export const HostedDataViewDeliveryBindingV1ProtocolSchema = projectZodProtocolSchema(HostedDataViewDeliveryBindingV1Schema);
export type HostedDataViewDeliveryBindingV1 = z.infer<typeof HostedDataViewDeliveryBindingV1Schema>;

export const HOSTED_DATA_VIEW_PUBLISH_PATH_V1 = '/v3/data-views/hosted' as const;
export const HOSTED_DATA_VIEW_INVALIDATE_PATH_V1 = '/v3/data-views/hosted/invalidate' as const;
export const HOSTED_DATA_VIEW_RESULT_PATH_V1 = '/v3/data-views/hosted/runs/:runId/result' as const;

export const HostedDataViewReadResultInputV1Schema = z.strictObject({ runId: id });
export const HostedDataViewReadResultFailureV1Schema = z.strictObject({
  ok: z.literal(false),
  code: z.enum(['data_view_result_not_found', 'data_view_result_unavailable']),
});
export const HostedDataViewReadResultSuccessV1Schema = z.strictObject({
  ok: z.literal(true),
  runId: id,
  viewId: id,
  viewRevision: positiveInt,
  sourceKind: z.enum(['database_query', 'analytics_view']),
  rowCount: z.number().check(z.int(), z.nonnegative()),
  projection: StrictJsonValueSchema,
});
export const HostedDataViewReadResultV1Schema = z.discriminatedUnion('ok', [
  HostedDataViewReadResultSuccessV1Schema, HostedDataViewReadResultFailureV1Schema,
]);
export type HostedDataViewReadResultV1 = z.infer<typeof HostedDataViewReadResultV1Schema>;

/** The keyholding VIEW Action serializes its admitted source once; Home opens it at the route boundary. */
export const HostedDataViewPublishInputV1Schema = z.strictObject({
  id,
  viewArtifactId: id,
  viewRevision: positiveInt,
  expectedRevision: z.optional(positiveInt),
  visibleTeamId: z.optional(z.nullable(id)),
  sourceJson: id,
  deliveryIntent: z.optional(z.enum(['alert', 'digest'])),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
  consent: z.strictObject({
    cloudMayReadSource: z.boolean(),
    cloudMayReadDatabaseLogin: z.optional(z.boolean()),
    deliveryBinding: z.optional(HostedDataViewDeliveryBindingV1Schema),
  }),
});
export type HostedDataViewPublishInputV1 = z.infer<typeof HostedDataViewPublishInputV1Schema>;

export const HostedDataViewPublishFailureV1Schema = z.strictObject({ ok: z.literal(false), code: z.enum([
  'data_view_invalid_request', 'data_view_consent_required', 'data_view_access_denied',
  'needs_machine_or_cloud_delivery_consent',
  'data_view_not_found', 'data_view_revision_conflict', 'terms_acceptance_required',
]) });
export const HostedDataViewPublishSuccessV1Schema = z.strictObject({
  ok: z.literal(true), id, revision: positiveInt,
});
export const HostedDataViewPublishResultV1Schema = z.union([
  HostedDataViewPublishSuccessV1Schema, HostedDataViewPublishFailureV1Schema,
]);

export const HostedDataViewInvalidateInputV1Schema = z.strictObject({
  hostedDataViewId: id, viewRevision: positiveInt,
});
export type HostedDataViewInvalidateInputV1 = z.infer<typeof HostedDataViewInvalidateInputV1Schema>;
export const HostedDataViewInvalidateFailureV1Schema = z.strictObject({ ok: z.literal(false), code: z.enum([
  'data_view_not_found', 'data_view_access_denied', 'data_view_revision_conflict',
]) });
export const HostedDataViewInvalidateSuccessV1Schema = z.strictObject({
  ok: z.literal(true), status: z.enum(['invalidated', 'already_invalidated']),
});
export const HostedDataViewInvalidateResultV1Schema = z.union([
  HostedDataViewInvalidateSuccessV1Schema, HostedDataViewInvalidateFailureV1Schema,
]);

export const HOSTED_DATA_VIEW_REMOVE_PATH_V1 = '/v3/data-views/hosted/remove' as const;
export const HostedDataViewRemoveInputV1Schema = z.strictObject({ viewArtifactId: id });
export const HostedDataViewRemoveSuccessV1Schema = z.strictObject({ ok: z.literal(true) });
export const HostedDataViewRemoveFailureV1Schema = z.strictObject({ ok: z.literal(false), code: z.literal('data_view_not_found') });
export const HostedDataViewRemoveResultV1Schema = z.union([
  HostedDataViewRemoveSuccessV1Schema, HostedDataViewRemoveFailureV1Schema,
]);

export const HostedDataViewActionFailureV1Schema = z.union([
  HostedDataViewRemoveFailureV1Schema,
  HostedDataViewPublishFailureV1Schema, HostedDataViewInvalidateFailureV1Schema, HostedDataViewReadResultFailureV1Schema,
]);
