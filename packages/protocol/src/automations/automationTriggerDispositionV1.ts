import { z } from '../zodRuntimePolicy.js';

export const AUTOMATION_TRIGGER_DISPOSITION_CODES_V1 = [
    'source_unavailable',
    'no_matching_event',
    'filter_rejected',
    'admitted_ran',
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

export type AutomationTriggerDispositionCountsV1 = Readonly<Record<AutomationTriggerDispositionCodeV1, number>>;

export type AutomationTriggerDispositionTrailV1 = Readonly<{
    triggerId: string;
    entries: readonly AutomationTriggerDispositionEntryV1[];
    counts: AutomationTriggerDispositionCountsV1;
    emptyDisposition: 'no_matching_event' | null;
    contentLockedCount: number;
}>;

export function createEmptyDispositionCountsV1(): Record<AutomationTriggerDispositionCodeV1, number> {
    return {
        source_unavailable: 0,
        no_matching_event: 0,
        filter_rejected: 0,
        admitted_ran: 0,
        failed: 0,
    };
}

/**
 * Projects a bounded, newest-first trigger disposition trail while preserving the
 * E2EE Content locked boundary for viewers who do not hold decryption keys.
 */
export function projectTriggerDispositionTrailV1(params: Readonly<{
    triggerId: string;
    automationId?: string;
    entries: readonly AutomationTriggerDispositionEntryV1[];
    canDecryptContent: boolean;
    sourceUnavailable?: Readonly<{ code?: string; observedAt: number }> | null;
    limit?: number;
}>): AutomationTriggerDispositionTrailV1 {
    const limit = Math.max(
        1,
        Math.min(
            params.limit ?? DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1,
            DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1,
        ),
    );

    const matching = params.entries.filter((entry) => entry.triggerId === params.triggerId);
    const sorted = [...matching].sort((a, b) => b.observedAt - a.observedAt);

    if (params.sourceUnavailable) {
        const latest = sorted[0];
        if (!latest || latest.disposition !== 'source_unavailable' || latest.observedAt < params.sourceUnavailable.observedAt) {
            sorted.unshift({
                v: 1,
                id: `source_unavailable:${params.triggerId}:${params.sourceUnavailable.observedAt}`,
                triggerId: params.triggerId,
                automationId: params.automationId ?? latest?.automationId ?? 'unknown',
                disposition: 'source_unavailable',
                observedAt: params.sourceUnavailable.observedAt,
                ...(params.sourceUnavailable.code ? { reasonCode: params.sourceUnavailable.code } : {}),
                contentLocked: !params.canDecryptContent,
            });
        }
    }

    const bounded = sorted.slice(0, limit).map((entry): AutomationTriggerDispositionEntryV1 => {
        if (!params.canDecryptContent || entry.contentLocked) {
            const { payloadExcerpt: _omitted, ...safeMetadata } = entry;
            return {
                ...safeMetadata,
                contentLocked: true,
            };
        }
        return {
            ...entry,
            contentLocked: false,
        };
    });

    const counts = createEmptyDispositionCountsV1();
    let contentLockedCount = 0;
    for (const entry of bounded) {
        counts[entry.disposition] += 1;
        if (entry.contentLocked) contentLockedCount += 1;
    }

    return {
        triggerId: params.triggerId,
        entries: bounded,
        counts,
        emptyDisposition: bounded.length === 0 ? 'no_matching_event' : null,
        contentLockedCount,
    };
}
