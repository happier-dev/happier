import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { SessionIdSchema } from '../idsV1.js';
import { SessionPendingExecutionRunMaterializeNextRequestV2Schema } from '../messages/sessionPendingExecutionRunMachineAdmissionV2.js';
import { SessionRuntimeActivityProjectionSchema } from '../runtime/activity/sessionRuntimeActivity.js';
import { PendingClaimCollectAfterMinutesSchema } from './pendingClaimCollectionV1.js';
import { PendingLocalIdSchema } from './pendingLocalId.js';

/** Exact, still-uncollected context in the current publisher's local input queue. */
export const RetainedPendingContextV1Schema = lazyZodSchema(() => z.strictObject({
  localIds: z.array(PendingLocalIdSchema).check(z.minLength(1), z.refine(ids => new Set(ids).size === ids.length)),
  /** Those of a muted worker's wake reports that this publisher holds quietly. Home follows it instead of deciding again. */
  quietReportLocalIds: z.optional(z.array(PendingLocalIdSchema).check(z.minLength(1))),
}));
export type RetainedPendingContextV1 = z.infer<typeof RetainedPendingContextV1Schema>;

/** The publisher names its retained originals and the exact successor offered by Home. */
const PendingClaimRetainedContextSchema = lazyZodSchema(() => z.strictObject({
  ...RetainedPendingContextV1Schema.shape,
  collectedSessionMessageLocalIds: z.optional(RetainedPendingContextV1Schema.shape.localIds),
  collectionExpectedLocalId: z.optional(PendingLocalIdSchema),
}).check(z.refine(({ localIds, collectedSessionMessageLocalIds, collectionExpectedLocalId }) => {
  if (collectedSessionMessageLocalIds === undefined) return collectionExpectedLocalId === undefined;
  if (collectionExpectedLocalId === undefined || localIds.includes(collectionExpectedLocalId)) return false;
  const retained = new Set(localIds);
  return collectedSessionMessageLocalIds.every(id => retained.has(id));
})));
export type PendingClaimRetainedContext = z.infer<typeof PendingClaimRetainedContextSchema>;

/** The authority-bearing V5 materialization request is closed at every object boundary. */
export const RetainedContextPendingMaterializeRequestV5Schema = lazyZodSchema(() => z.strictObject({
  sid: asProtocolZod(SessionIdSchema),
  pendingVersion: z.optional(z.number().check(z.int(), z.nonnegative())),
  deliveryState: z.literal('provider'),
  deliveryTiming: SessionPendingExecutionRunMaterializeNextRequestV2Schema.shape.deliveryTiming,
  foregroundState: SessionPendingExecutionRunMaterializeNextRequestV2Schema.shape.foregroundState,
  expectedRuntimeActivityRevision: z.optional(SessionRuntimeActivityProjectionSchema.shape.revision),
  collectAfterMinutes: z.optional(PendingClaimCollectAfterMinutesSchema),
  retainedContext: PendingClaimRetainedContextSchema,
}).check(z.refine(({ collectAfterMinutes, retainedContext }) =>
  retainedContext.collectionExpectedLocalId === undefined || collectAfterMinutes != null)));
