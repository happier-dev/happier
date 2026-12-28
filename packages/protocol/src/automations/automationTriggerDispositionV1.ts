import { z } from '../zodRuntimePolicy.js';

export const AUTOMATION_TRIGGER_DISPOSITION_CODES_V1 = [
    'source_unavailable',
    'no_matching_event',
    'filter_rejected',
    'admitted_ran',
    'cancelled',
    'failed',
] as const;

export const AutomationTriggerDispositionCodeV1Schema = z.enum(AUTOMATION_TRIGGER_DISPOSITION_CODES_V1);
export type AutomationTriggerDispositionCodeV1 = z.infer<typeof AutomationTriggerDispositionCodeV1Schema>;

/** The Home ended the sign-in a trigger's computer had, because this person's access to that computer became Restricted. */
export const MACHINE_RESTRICTED_TRIGGER_REASON_V1 = 'machine_restricted';

export const DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1 = 50;

export const AutomationTriggerDispositionEntryV1Schema = z.strictObject({
    v: z.literal(1),
    id: z.string().check(z.minLength(1)),
    triggerId: z.string().check(z.minLength(1)),
    automationId: z.string().check(z.minLength(1)),
    disposition: AutomationTriggerDispositionCodeV1Schema,
    observedAt: z.number().check(z.int(), z.nonnegative()),
    runId: z.optional(z.string().check(z.minLength(1))),
    reasonCode: z.optional(z.string().check(z.minLength(1))),
    filterRuleIndex: z.optional(z.number().check(z.int(), z.nonnegative())),
    contentLocked: z.boolean(),
    payloadExcerpt: z.optional(z.string()),
});
export type AutomationTriggerDispositionEntryV1 = z.infer<typeof AutomationTriggerDispositionEntryV1Schema>;
