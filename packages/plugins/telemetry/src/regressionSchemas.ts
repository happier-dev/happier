import { HealthCheckResultV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject,
    defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { TriageEntryRefV1Schema } from '@happier-dev/triage-protocol/v1';
import { keyFlowMeasureSchema } from './healthSchemas.js';

const text = defineProtocolString({ minLength: 1 });
const duration = defineProtocolNumber({ integer: true, minimum: 1 });
const compareAddress = { serverId: text, environmentId: text, windowMs: duration };
const productMeasureSchema = defineProtocolObject({
    kind: defineProtocolUnion([defineProtocolLiteral('events'), defineProtocolLiteral('funnelConversion'), defineProtocolLiteral('product')]),
}, { policy: 'closed' });
const comparedMeasureSchema = defineProtocolUnion([keyFlowMeasureSchema, productMeasureSchema]);
export const regressionCompareInputSchema = defineProtocolUnion([
    defineProtocolObject({ ...compareAddress, serviceName: text, measure: keyFlowMeasureSchema }, { policy: 'closed' }),
    /** A saved Key flow check names the service and measure; without one the product events are compared. */
    defineProtocolObject({ ...compareAddress, healthCheck: text.optional() }, { policy: 'closed' }),
    defineProtocolObject({ ...compareAddress, serviceName: text.optional(), measure: defineProtocolObject({
        kind: defineProtocolLiteral('events'),
    }, { policy: 'closed' }) }, { policy: 'closed' }),
    defineProtocolObject({ ...compareAddress, serviceName: text.optional(), funnelId: text.optional(), measure: defineProtocolObject({
        kind: defineProtocolUnion([defineProtocolLiteral('funnelConversion'), defineProtocolLiteral('product')]),
    }, { policy: 'closed' }) }, { policy: 'closed' }),
]);
const evidence = { liveDeploymentId: text.optional(), previousDeploymentId: text.optional(),
    before: HealthCheckResultV1ProtocolSchema.optional(), after: HealthCheckResultV1ProtocolSchema.optional() };
const worseEvent = defineProtocolObject({ name: text, changePercent: defineProtocolNumber() }, { policy: 'closed' });
/** The result in words, when there is something the numbers alone would hide. */
const summary = text.optional();
const comparable = { status: defineProtocolLiteral('comparable'), summary, change: defineProtocolNumber(),
    changePercent: defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]),
    /** How much worse the live release is, whichever way that measure hurts; negative when it got better. */
    worsePercent: defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]),
    /** The named event that fell further than the total, when `worsePercent` comes from it. */
    worseEvent: worseEvent.optional(),
    changePercentUnavailableReason: defineProtocolLiteral('zero_baseline').optional(),
    /** The verdict on an error or conversion rate that started at zero, where no percentage can decide. */
    fromZero: defineProtocolUnion([defineProtocolLiteral('regression'), defineProtocolLiteral('clean')]).optional() };
const inconclusive = { status: defineProtocolLiteral('inconclusive'), summary, reasons: defineProtocolArray(text) };
const funnelConversion = defineProtocolUnion([
    defineProtocolObject({ ...evidence, ...comparable }, { policy: 'closed' }),
    defineProtocolObject({ ...evidence, ...inconclusive }, { policy: 'closed' }),
]).optional();
const nullableNumber = defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]);
const impactRow = defineProtocolObject({
    key: defineProtocolString(), before: nullableNumber, after: nullableNumber, change: nullableNumber,
}, { policy: 'closed' });
const beforeAfter = defineProtocolObject({ before: defineProtocolNumber(), after: defineProtocolNumber() }, { policy: 'closed' });
const nullableBeforeAfter = defineProtocolObject({ before: nullableNumber, after: nullableNumber }, { policy: 'closed' });
const productDetails = defineProtocolObject({
    pages: defineProtocolArray(impactRow).optional(),
    sources: defineProtocolArray(impactRow).optional(),
    events: defineProtocolArray(impactRow).optional(),
    devices: defineProtocolArray(impactRow).optional(),
    deviceShares: defineProtocolArray(defineProtocolObject({
        id: defineProtocolUnion([defineProtocolLiteral('desktop'), defineProtocolLiteral('mobile'), defineProtocolLiteral('tablet')]),
        before: defineProtocolNumber(),
        after: defineProtocolNumber(),
    }, { policy: 'closed' })),
    funnel: defineProtocolArray(defineProtocolObject({
        before: defineProtocolNumber(),
        after: defineProtocolNumber(),
        actors: beforeAfter.optional(),
        dropoffFromPrevious: beforeAfter.optional(),
        medianSecondsFromPrevious: nullableBeforeAfter.optional(),
    }, { policy: 'closed' })).optional(),
    medianSecondsToConvert: nullableBeforeAfter.optional(),
    visitors: beforeAfter.optional(),
    repositoryComparison: defineProtocolObject({ projectSourceId: text, beforeSha: text, afterSha: text }, { policy: 'closed' }).optional(),
}, { policy: 'closed' }).optional();
export const regressionCompareResultSchema = defineProtocolUnion([
    defineProtocolObject({ ...evidence, ...comparable, funnelConversion, productDetails,
        /** What was compared, for the steps that report it. */
        serviceName: text.optional(), measure: comparedMeasureSchema.optional(),
        projectSourceId: text.optional(),
    }, { policy: 'closed' }),
    defineProtocolObject({ ...evidence, ...inconclusive, funnelConversion, productDetails }, { policy: 'closed' }),
]);
export const regressionScheduleInputSchema = defineProtocolObject({ serverId: text, environmentId: text,
    deploymentId: text, observationDelayMs: duration,
}, { policy: 'closed' });
export const regressionScheduleResultSchema = defineProtocolObject({
    kind: defineProtocolLiteral('schedule'),
    enabled: defineProtocolLiteral(true),
    schedule: defineProtocolObject({
        kind: defineProtocolLiteral('once'),
        scheduledAt: defineProtocolNumber({ integer: true, minimum: 0 }),
    }, { policy: 'closed' }),
}, { policy: 'closed' });

export const settleIncidentsInputSchema = defineProtocolObject({ environmentId: text, projectSourceId: text,
    deploymentId: text, comparison: defineProtocolUnion([defineProtocolLiteral('clean'), defineProtocolLiteral('regression')]),
}, { policy: 'closed' });
export const settleIncidentsResultSchema = defineProtocolObject({
    incidents: defineProtocolArray(defineProtocolObject({ taskId: text, sentryIssueRef: TriageEntryRefV1Schema,
        prRef: defineProtocolObject({ url: text }, { policy: 'closed' }), sentry: defineProtocolJsonValue().optional(),
    }, { policy: 'closed' })),
    unsettled: defineProtocolArray(defineProtocolObject({
        taskId: text, reason: text,
    }, { policy: 'closed' })).optional(),
}, { policy: 'closed' });

export const publishComparisonInputSchema = defineProtocolObject({ serverId: text, environmentId: text,
    serviceName: text.optional(), measure: comparedMeasureSchema,
    deploymentId: text, comparison: defineProtocolUnion([defineProtocolLiteral('clean'), defineProtocolLiteral('regression')]),
    changePercent: defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]),
    /** The absolute change; it is the rate itself when the window before was zero. */
    change: defineProtocolNumber().optional(),
    worseEvent: worseEvent.optional(),
}, { policy: 'closed' });
export const publishComparisonResultSchema = defineProtocolObject({ published: defineProtocolLiteral(true) }, { policy: 'closed' });
