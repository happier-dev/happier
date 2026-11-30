import { InputPathSchema, InputPredicateSchema } from '../inputs/inputPredicates.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionLocalIdSchema } from '../plugins/contributionIdentity.js';
import { PluginLocalizedStringV2Schema } from '../plugins/contributions/publicTypes.js';
import { z } from '../zodRuntimePolicy.js';

export const PluginWidgetMetricUnitV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('count') }),
    z.strictObject({ kind: z.literal('currency'), code: z.string().check(z.regex(/^[A-Z]{3}$/u)) }),
    z.strictObject({ kind: z.literal('duration') }),
    z.strictObject({ kind: z.literal('bytes') }),
    z.strictObject({ kind: z.literal('percent') }),
    z.strictObject({ kind: z.literal('rate'), per: z.enum(['second', 'minute', 'hour']) }),
]));

/** Display-only binding into an existing, admitted Action result. */
export const PluginActionWidgetMetricV1Schema = lazyZodSchema(() => z.strictObject({
    template: z.enum(['figure', 'line', 'bars', 'meter', 'steps', 'status', 'list']),
    title: z.optional(PluginLocalizedStringV2Schema),
    dataPath: InputPathSchema,
    dataWhen: z.optional(InputPredicateSchema),
    unit: z.optional(PluginWidgetMetricUnitV1Schema),
    unitPath: z.optional(InputPathSchema),
    sensitive: z.optional(z.literal(true)),
    sensitivePath: z.optional(InputPathSchema),
    asOfPath: z.optional(InputPathSchema),
    comparePath: z.optional(InputPathSchema),
    priorPeriodsPath: z.optional(InputPathSchema),
    window: z.optional(z.strictObject({ startPath: InputPathSchema, endPath: InputPathSchema })),
    /** The path selects the rows of an existing domain series instead of chart props. */
    points: z.optional(z.strictObject({
        timePath: InputPathSchema,
        valuePath: InputPathSchema,
        fallbackValuePath: z.optional(InputPathSchema),
    })),
    /** Same-plugin Action exposing paged identities for a dynamic metric source. */
    listActionId: z.optional(asProtocolZod(PluginContributionLocalIdSchema)),
}).check(z.superRefine((metric, context) => {
    if (metric.unit !== undefined && metric.unitPath !== undefined) {
        context.addIssue({ code: 'custom', path: ['unitPath'], message: 'Choose one metric unit source.' });
    }
    if (metric.points !== undefined && metric.template !== 'line' && metric.template !== 'bars') {
        context.addIssue({ code: 'custom', path: ['points'], message: 'Point fields require a Line or Bars template.' });
    }
})));
