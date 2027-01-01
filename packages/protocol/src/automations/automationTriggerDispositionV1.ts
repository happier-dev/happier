import { readInputPath } from '../inputs/inputPredicates.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { TriageEntryRefV1Schema } from '../tasks/entryRefV1.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationEventFilterRuleIndexV1Schema } from './automationEventFilterV1.js';
import { AutomationEventSourceInstanceIdV1Schema } from './automationEventJsonBoundsV1.js';
import { readAdmittedEventTriageEntryV1 } from './automationSubjectV1.js';

export const AutomationMissedIssueEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
    entryRef: asProtocolZod(TriageEntryRefV1Schema),
    sourceInstanceId: AutomationEventSourceInstanceIdV1Schema,
}));
export type AutomationMissedIssueEvidenceV1 = z.infer<typeof AutomationMissedIssueEvidenceV1Schema>;

/** Retain an issue address only when the admitted source occurrence identifies an assignment. */
export function readAdmittedAutomationMissedIssueEvidenceV1(params: Readonly<{
    pluginId: string; payload: unknown; sourceInstanceId: string;
}>): AutomationMissedIssueEvidenceV1 | undefined {
    if (readInputPath(params.payload, 'reviewTarget.assignment') !== true) return;
    const entryRef = readAdmittedEventTriageEntryV1({ ...params, subjects: [] });
    if (entryRef) return { entryRef, sourceInstanceId: params.sourceInstanceId };
}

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

/** An admitted schedule occurrence ended before start at its saved spending limit. */
export const WORK_SPENDING_LIMIT_REACHED_V1 = 'work_spending_limit_reached';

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
    filterRuleIndex: z.optional(AutomationEventFilterRuleIndexV1Schema),
    contentLocked: z.boolean(),
    payloadExcerpt: z.optional(z.string()),
});
export type AutomationTriggerDispositionEntryV1 = z.infer<typeof AutomationTriggerDispositionEntryV1Schema>;
