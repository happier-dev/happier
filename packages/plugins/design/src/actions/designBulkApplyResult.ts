import { z } from 'zod/v4';
import type { $ZodType } from 'zod/v4/core';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
    ActionFailureCauseV1Schema, isPluginError,
} from '@happier-dev/plugin-sdk/errors';
import { CanvasArtifactRefV1Schema, ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';

const row = { rowIndex: z.number().int().nonnegative(), title: z.string().min(1) };
const failureDetails: z.ZodType<JsonValue> = z.json();
// Keep declaration emit on public Zod types while reusing the SDK validators.
const failureCause: $ZodType<z.output<typeof ActionFailureCauseV1Schema>> = ActionFailureCauseV1Schema;
const artifactRef: $ZodType<z.output<typeof CanvasArtifactRefV1Schema>> = CanvasArtifactRefV1Schema;
const artifactRevision: $ZodType<z.output<typeof ArtifactRevisionV1Schema>> = ArtifactRevisionV1Schema;
const failure = z.strictObject({
    code: z.string().min(1),
    message: z.string().optional(),
    details: failureDetails.optional(),
    cause: z.optional(failureCause),
});
const outcome = z.union([
    z.strictObject({ ...row, status: z.literal('created'), ref: artifactRef, revision: artifactRevision }),
    z.strictObject({ ...row, status: z.enum(['failed', 'unknown']), failure }),
]);

export const DesignBulkRowOutcomesSchema = z.array(outcome);
export type DesignBulkRowOutcome = z.infer<typeof outcome>;

/** A lost write acknowledgement may conceal a saved Work. Only a settled refusal can be retried. */
export function settleDesignBulkWriteFailure(rowIndex: number, title: string, reason: unknown): Exclude<DesignBulkRowOutcome, { status: 'created' }> {
    const error = isPluginError(reason) ? reason : undefined;
    const code = error?.code ?? 'action_outcome_unknown';
    return { rowIndex, title, status: error?.data?.effectAttempted === false ? 'failed' : 'unknown', failure: {
        code,
        ...(error?.message ? { message: error.message } : {}),
        ...(error?.details === undefined ? {} : { details: error.details }),
        ...(error?.data?.failureCause === undefined ? {} : { cause: error.data.failureCause }),
    } };
}
