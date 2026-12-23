import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '../../actions/workflowTriggerActionIds.js';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '../../actions/notificationConfigurationActionIds.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { getUsageQueryKey, normalizeUsageQuery, resolveUsageQueryPeriod, UsageQuerySchema, type UsageQuery } from '../../inputs/usageQuery.js';
import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { agent, literal, result } from '../../workflows/builtins/definitionParts.js';

/** A read-only recipe, not a schedule, assignment or grant to create an Automation. */
export const UsageCoachDigestSuggestionSchema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('recurring_automation'), queryKey: z.string().check(z.minLength(1)), query: UsageQuerySchema,
    lookbackMs: z.number().check(z.int(), z.positive()), actionId: z.literal(WORKFLOW_TRIGGER_ADD_ACTION_ID),
    requiredInputs: z.tuple([z.literal('project'), z.literal('trigger')]),
    target: z.strictObject({ kind: z.literal('inline'), definition: WorkflowDefinitionV1Schema }),
}).check(z.refine(value => value.queryKey === getUsageQueryKey(value.query), {
    message: 'The digest must use the admitted usage query', path: ['queryKey'],
})));
export type UsageCoachDigestSuggestion = z.infer<typeof UsageCoachDigestSuggestionSchema>;

/** Existing Automation/Workflow owners choose destinations, cadence, admission and delivery. */
export function createUsageCoachDigestSuggestion(
    value: UsageQuery, period: Readonly<{ startMs: number; endMs: number }>,
): UsageCoachDigestSuggestion | undefined {
    const lookbackMs = period.endMs - period.startMs;
    if (lookbackMs <= 0) return undefined;
    const query = normalizeUsageQuery(value);
    // A recurring review replays a rolling lookback; All time has none, only the witnessed data's own extent.
    if (resolveUsageQueryPeriod(query, period.endMs).startMs === undefined) return undefined;
    return {
        kind: 'recurring_automation', queryKey: getUsageQueryKey(query), query, lookbackMs,
        actionId: WORKFLOW_TRIGGER_ADD_ACTION_ID, requiredInputs: ['project', 'trigger'],
        target: { kind: 'inline', definition: {
            version: 1, defaults: {}, inputs: [],
            blocks: [
                agent('digest', 'Review recent usage', 'scout',
                    'Read the supplied usage query and lookbackMs. At execution time, query usage.query with the same filters and clauses, '
                    + 'replacing only period with { startMs: nowMs - lookbackMs, endMs: nowMs }, where nowMs is the current time. '
                    + 'Summarize the returned Coach findings, evidence and coverage. Keep reported, estimated, API-equivalent and invoice costs distinct. '
                    + 'State unavailable or insufficient evidence honestly. Do not infer model quality or guaranteed savings, inspect prompt content, '
                    + 'apply remedies or change settings. Return a concise usage digest.',
                    [literal(projectNativeJsonValueForTransport({ query, lookbackMs }))], true),
                { kind: 'action', id: 'notify', name: 'Notify me', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
                    input: { title: literal('Usage digest'), message: result('digest') },
                    // Without a phone, email or webhook nothing is delivered. The run still reports the digest.
                    onFailure: { then: 'continue' } },
            ],
            finalOutput: result('digest'),
        } },
    };
}
