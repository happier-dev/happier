import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '../../actions/actionIds.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SettingsDeclarationValueV1Schema } from '../../actions/settingsDeclarationActionFamily.js';
import { ProviderConnectionIdSchema } from '../../providers/ids.js';
import { SessionSpawnNewInitialInputV1Schema, SessionSpawnNewInputV2BaseSchema } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { requireSessionInputContent } from '../../sessions/messages/sessionInputAuthoringV1.js';
import { SessionModelMutationExpectedV1Schema } from '../../sessions/control/modelTransitionV1.js';
import { ReachPlaceV1Schema } from '../../reach/reachPlaceV1.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';

const identity = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
/** A Coach proposal prepares a review prompt, not an arbitrary Session birth request. */
const preparedReview = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.pick(SessionSpawnNewInputV2BaseSchema, {
    executionTarget: true, directory: true, agentTarget: true,
}), {
    initialInput: z.strictObject({ text: SessionSpawnNewInitialInputV1Schema.shape.text._zod.def.innerType }).check(z.superRefine(requireSessionInputContent)),
})));
/** A supported remedy is supplied by its admitted owner, never invented by a detector. */
export const UsageCoachRemedySchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('setting'), anchor: identity, value: SettingsDeclarationValueV1Schema }),
    z.strictObject({ kind: z.literal('model'), sessionId: identity, modelId: identity,
        providerConnectionId: z.optional(z.nullable(ProviderConnectionIdSchema)), expected: z.optional(SessionModelMutationExpectedV1Schema) }),
    z.strictObject({ kind: z.literal('mcp_binding'), bindingId: identity, serverId: identity,
        target: ReachPlaceV1Schema, agentId: z.optional(identity), enabled: z.boolean(),
        expectedRevision: z.union([z.number().check(z.int(), z.nonnegative(), z.int()), z.literal('absent')]) }),
    z.strictObject({ kind: z.literal('prepared_session'), input: preparedReview }),
    z.strictObject({ kind: z.literal('recovery'), sessionId: identity,
        actionId: z.enum(Object.values(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1)) }),
]));
export type UsageCoachRemedy = z.infer<typeof UsageCoachRemedySchema>;

/**
 * Whether two resolutions of one finding change the same thing. The owner conditions are left out: they are
 * re-read for the owner's atomic write, and an unrelated catalog edit moves them without changing the effect.
 */
export function isSameUsageCoachEffect(left: UsageCoachRemedy, right: UsageCoachRemedy): boolean {
    const effect = (remedy: UsageCoachRemedy) => {
        if (remedy.kind === 'mcp_binding') { const { expectedRevision: _condition, ...rest } = remedy; return rest; }
        if (remedy.kind === 'model') { const { expected: _condition, ...rest } = remedy; return rest; }
        return remedy;
    };
    // One side was stored: JSON drops the undefined members a fresh remedy still carries.
    return sameStrictJsonValue(effect(left), effect(right), { omitUndefinedObjectMembers: true });
}

/** The remedy an approval's private preview recorded when it was created. */
export function readUsageCoachReviewFacts(preview: unknown): Readonly<{ usageCoachRemedy?: UsageCoachRemedy }> {
    const recorded = preview !== null && typeof preview === 'object' && 'usageCoachRemedy' in preview
        ? UsageCoachRemedySchema.safeParse(preview.usageCoachRemedy) : null;
    return recorded?.success ? { usageCoachRemedy: recorded.data } : {};
}
