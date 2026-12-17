import { z } from 'zod/mini';
import {
    DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
    DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
    DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { DatabaseCaptureSourceV1Schema, DatabaseCaptureWorktreeSourceV1Schema } from './databaseCaptureSource.js';
import { DatabaseCaptureCostsReadInputV1Schema } from './databaseCaptureCosts.js';
import { DatabaseWorktreeTargetV1Schema } from './schemas/databaseTargets.js';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';

const id = z.string().check(z.minLength(1));
const time = z.number().check(z.int(), z.nonnegative());
export const DatabaseCaptureCursorV1Schema = z.strictObject({ at: time, id });
export const DatabaseCapturePageV1Schema = z.strictObject({
    limit: z.number().check(z.int(), z.positive()),
    before: z.optional(DatabaseCaptureCursorV1Schema),
});
export const databaseCaptureSourceInput = { source: DatabaseCaptureSourceV1Schema };
export const databaseCaptureWorktreeTarget = lazyZodSchema(() => DatabaseWorktreeTargetV1Schema);
export const databaseCaptureQueryScope = {
    databaseTarget: z.optional(databaseCaptureWorktreeTarget),
};
export const databaseCaptureSelectedPage = {
    ...databaseCaptureSourceInput, page: DatabaseCapturePageV1Schema, since: z.optional(time), until: z.optional(time),
};
const { serviceName, serviceVersion } = DatabaseCaptureCostsReadInputV1Schema.shape;
export const DatabaseCaptureEndpointCursorV1Schema = z.strictObject({ serviceName: z.string(), method: id, route: id });
export const DatabaseCaptureTracesListInputV1Schema = z.strictObject({
    ...databaseCaptureSelectedPage,
    appLlmCalls: z.optional(z.strictObject({ serviceName, serviceVersion })),
    endpoint: z.optional(DatabaseCaptureEndpointCursorV1Schema),
});
export const captureTraceReadInput = z.strictObject({
    ...databaseCaptureSourceInput, ...databaseCaptureQueryScope,
    evidence: z.optional(z.literal('application')),
    traceId: id, page: z.strictObject({ limit: DatabaseCapturePageV1Schema.shape.limit }),
});
export const DatabaseCaptureTraceGetInputV1Schema = z.extend(captureTraceReadInput, {
    /** Select one retained finding from this exact trace. */
    findingId: z.optional(id),
    /** A person-selected finding whose exact binding is needed to author a Workflow. */
    workflowFindingId: z.optional(id),
});
export const DatabaseWorktreeCaptureFindingSelectionV1Schema = z.extend(z.pick(captureTraceReadInput, {
    traceId: true, page: true,
}), {
    source: DatabaseCaptureWorktreeSourceV1Schema, databaseTarget: databaseCaptureWorktreeTarget, findingId: id,
});
export const DatabaseCaptureEndpointsListInputV1Schema = z.strictObject({
    ...databaseCaptureSourceInput,
    page: z.strictObject({ limit: DatabaseCapturePageV1Schema.shape.limit, before: z.optional(DatabaseCaptureEndpointCursorV1Schema) }),
    since: z.optional(time), until: z.optional(time),
    endpoint: z.optional(DatabaseCaptureEndpointCursorV1Schema),
    route: z.optional(z.strictObject({ method: id, route: id })),
    /** A finite ranked selection. The lexical continuation cursor applies to the default order. */
    orderBy: z.optional(z.literal('meanDurationDesc')),
});
const captureTraceFindingVerification = z.strictObject({
    observationKey: id,
    httpStatusCode: z.optional(z.number()),
    readBefore: z.strictObject({ action: z.literal(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1), input: captureTraceReadInput }),
    findAfter: z.strictObject({ action: z.literal(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1), input: DatabaseCaptureTracesListInputV1Schema }),
});
const captureEndpointRead = z.strictObject({
    action: z.literal(DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1), input: DatabaseCaptureEndpointsListInputV1Schema,
});
export const DatabaseCaptureFindingVerificationV1Schema = z.union([
    captureTraceFindingVerification,
    z.strictObject({ observationKey: id, readBefore: captureEndpointRead, findAfter: captureEndpointRead }),
]);
