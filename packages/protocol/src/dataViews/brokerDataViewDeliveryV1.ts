import { brokerBase64UrlSchemaV1 } from '../broker/brokerEntryV1.js';
import { BrokerPressV1Schema } from '../broker/brokerJobV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { SavedDatabaseQueryRefV1Schema } from '../databases/databaseTargetIdentityV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 as analytics, TELEMETRY_ANALYTICS_VISIT_MEASURES_V1 } from '../deployments/telemetryAnalyticsV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { isJsonObject, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { HostedDataViewReportSnapshotV1Schema } from '../reports/reportSnapshotV1.js';
import { WorkflowMetricNoticeCurveV1Schema, workflowThresholdPolicyShape } from '../workflows/workflowMetricAnomalyV1.js';
import { WorkflowAlertConditionStateV1Schema } from '../workflows/workflowProgressV1.js';
import { WorkflowCheckReadingV1Schema, type WorkflowCheckReadingV1, type WorkflowPublicCheckReadingV1 } from '../workflows/workflowReadingV1.js';
import { WorkflowSeriesConditionV1Schema } from '../workflows/workflowReferenceV1.js';
import { z } from '../zodRuntimePolicy.js';
import { BrokerHomeViewCheckInvestigationV1Schema } from './homeViewCheckV1.js';
import { BrokerDataViewSealedReadingV1Schema } from './brokerDataViewDeliveryReadingV1.js';

export const BrokerAnalyticsViewDefinitionV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({
        operation: z.literal('trend'), input: asProtocolZod(analytics.trend.input),
        measure: z.optional(z.enum(['events', 'uniqueActors'])),
    }),
    z.strictObject({
        operation: z.literal('overview'),
        input: asProtocolZod(analytics.overview.input).check(z.refine(input => input.includeVisitMetrics === true)),
        measure: z.optional(z.enum(TELEMETRY_ANALYTICS_VISIT_MEASURES_V1)),
    }),
    z.strictObject({
        operation: z.literal('breakdown'), input: asProtocolZod(analytics.breakdown.input),
        measure: z.optional(z.enum(['events', 'uniqueActors'])),
    }),
    z.strictObject({ operation: z.literal('retention'), input: asProtocolZod(analytics.retention.input) }),
    z.strictObject({
        operation: z.literal('funnel'),
        input: asProtocolZod(analytics.funnelRead.hostedInput).check(z.refine(input => input.steps !== undefined)),
        measure: z.optional(z.literal('conversionFromStart')),
    }),
]));

export const BrokerDataViewDeliveryOperandV1Schema = lazyZodSchema(() => z.strictObject({
    view: z.strictObject({ id: DeploymentIdentifierV1Schema, revision: DeploymentRevisionV1Schema }),
    source: z.discriminatedUnion('kind', [
        z.strictObject({
            kind: z.literal('database_query'), engine: z.enum(['postgresql', 'mysql']),
            savedQuery: SavedDatabaseQueryRefV1Schema,
            definition: StrictJsonValueSchema.check(z.refine(isJsonObject)),
            entryDigest: BrokerPressV1Schema.shape.inputDigest,
        }),
        z.strictObject({
            kind: z.literal('analytics_view'), projectId: DeploymentIdentifierV1Schema,
            environmentId: DeploymentIdentifierV1Schema, definition: BrokerAnalyticsViewDefinitionV1Schema,
        }),
    ]),
    telegram: z.optional(z.strictObject({
        entryDigest: BrokerPressV1Schema.shape.inputDigest,
        destination: StrictJsonValueSchema.check(z.refine(isJsonObject)),
    })),
    answerKey: z.optional(z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null))),
    delivery: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('digest') }),
        z.strictObject({ kind: z.literal('read') }),
        z.strictObject({
            kind: z.literal('alert'), condition: WorkflowSeriesConditionV1Schema,
            includeFacts: z.optional(z.literal(true)),
        }),
    ]),
}).check(z.refine(({ delivery, telegram, answerKey }) =>
    delivery.kind === 'alert' ? delivery.includeFacts !== true || answerKey === undefined
        : delivery.kind === 'read' ? telegram === undefined : telegram !== undefined && answerKey === undefined)));
export type BrokerDataViewDeliveryOperandV1 = z.output<typeof BrokerDataViewDeliveryOperandV1Schema>;

export { BrokerDataViewDeliveryInputV1Schema } from './brokerDataViewDeliveryPinV1.js';

export const BrokerDataViewDeliveryRuntimeV1Schema = lazyZodSchema(() => z.strictObject({
    previousObservation: z.optional(WorkflowAlertConditionStateV1Schema),
}));

export const BROKER_DATA_VIEW_READING_QUERY_PARAM_V1 = 'checkReading';

export {
    BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1,
    BrokerDataViewDeliveryReadingAnswerV1Schema,
    BrokerDataViewSealedReadingV1Schema, type BrokerDataViewSealedReadingV1,
} from './brokerDataViewDeliveryReadingV1.js';

export function projectBrokerDataViewReadingV1(
    reading: WorkflowCheckReadingV1, mode: 'e2ee',
): WorkflowPublicCheckReadingV1;
export function projectBrokerDataViewReadingV1(
    reading: WorkflowCheckReadingV1, mode: 'plain' | 'e2ee',
): WorkflowCheckReadingV1;
export function projectBrokerDataViewReadingV1(
    reading: WorkflowCheckReadingV1, mode: 'plain' | 'e2ee',
): WorkflowCheckReadingV1 {
    if (mode === 'plain') return reading;
    const { at, period, outcome, told } = reading;
    return { at, outcome, ...(period === undefined ? {} : { period }),
        ...(told === undefined ? {} : { told: Boolean(told) }) };
}

export const BrokerDataViewRunProjectionV1Schema = lazyZodSchema(() => z.strictObject({
        sourceKind: z.enum(['database_query', 'analytics_view']),
        sourceRevision: z.optional(DeploymentRevisionV1Schema),
        projection: StrictJsonValueSchema,
        reportSnapshot: z.optional(z.strictObject({
            projection: z.literal('displayed'), snapshot: HostedDataViewReportSnapshotV1Schema,
        })),
}));
export const BrokerDataViewRunResultPayloadV1Schema = lazyZodSchema(() => z.strictObject({
    rowCount: z.number().check(z.int(), z.nonnegative()),
    projection: BrokerDataViewRunProjectionV1Schema,
}));
export const BROKER_DATA_VIEW_RUN_ANSWER_KIND_V1 = 'data-view-delivery-run';
export const BrokerDataViewSealedRunProjectionV1Schema = lazyZodSchema(() => z.strictObject({
    permissionId: z.uuid(),
    sealedAnswer: z.string().check(brokerBase64UrlSchemaV1),
    plannedAt: DeploymentTimestampV1Schema,
}));
const brokerDataViewReadResultSchema = lazyZodSchema(() => z.union([
    z.strictObject({ kind: z.literal('read'), ...BrokerDataViewRunResultPayloadV1Schema.shape, cleanupCode: z.optional(z.string()) }),
    z.strictObject({ kind: z.literal('read'), sealedProjection: BrokerDataViewSealedRunProjectionV1Schema, cleanupCode: z.optional(z.string()) }),
]));
const brokerDataViewTelegramResultSchema = lazyZodSchema(() => z.strictObject({
    ...BrokerDataViewRunResultPayloadV1Schema.shape,
    observation: z.optional(WorkflowAlertConditionStateV1Schema),
    deliveryOutcome: z.optional(z.enum(['delivered', 'cooldown'])),
    cleanupCode: z.optional(z.string()),
}));
export const BrokerDataViewPrivateAlertResultV1Schema = lazyZodSchema(() => z.strictObject({
    decision: z.enum(['deliver', 'deliverRecovery', 'recovery', 'cooldown', 'recordAvailability', 'skip']),
    missingUpdatesSince: z.optional(z.number().check(z.int(), z.nonnegative())),
    crossings: z.optional(z.array(z.number().check(z.int(), z.nonnegative())).check(z.minLength(1))),
    investigation: z.optional(BrokerHomeViewCheckInvestigationV1Schema),
    reading: z.optional(WorkflowCheckReadingV1Schema),
    sealedReading: z.optional(BrokerDataViewSealedReadingV1Schema),
    runProjection: z.optional(BrokerDataViewRunResultPayloadV1Schema),
    observation: z.optional(WorkflowAlertConditionStateV1Schema),
    facts: z.optional(z.array(z.strictObject({
        value: z.number(), limit: z.optional(z.number()),
        direction: z.optional(workflowThresholdPolicyShape.direction), secondLimit: z.optional(z.number()),
        periodStart: z.optional(z.number().check(z.int(), z.nonnegative())),
        periodEnd: z.number().check(z.int(), z.nonnegative()),
    })).check(z.minLength(1))),
    metricCurve: z.optional(WorkflowMetricNoticeCurveV1Schema),
    channel: z.optional(z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('delivered') }),
        z.strictObject({ kind: z.literal('failed'), code: z.string() }),
    ])),
    cleanupCode: z.optional(z.string()),
}).check(z.refine(({ decision, observation, facts, metricCurve, channel, missingUpdatesSince, crossings }) => {
    if ((decision === 'skip') !== (observation === undefined)) return false;
    if (missingUpdatesSince !== undefined && observation?.missingUpdatesSince !== missingUpdatesSince) return false;
    if (crossings && (decision !== 'deliver' || crossings.some((at, index) =>
        at > (observation?.lastObservedPeriodTo ?? -1) || (index > 0 && at <= crossings[index - 1]!)))) return false;
    const delivers = decision === 'deliver' || decision === 'deliverRecovery';
    if ((facts !== undefined || metricCurve !== undefined || channel !== undefined) && !delivers) return false;
    return facts?.every(({ periodEnd, limit, direction, secondLimit }, index) =>
        periodEnd <= (observation?.lastObservedPeriodTo ?? -1)
        && (limit !== undefined || (index === facts.length - 1 && direction === undefined))
        && (secondLimit === undefined || (limit !== undefined && direction !== undefined))) ?? true;
})));
export type BrokerDataViewPrivateAlertResultV1 = z.output<typeof BrokerDataViewPrivateAlertResultV1Schema>;

export const BrokerDataViewDeliveryResultV1Schema = lazyZodSchema(() =>
    z.union([brokerDataViewTelegramResultSchema, BrokerDataViewPrivateAlertResultV1Schema, brokerDataViewReadResultSchema]));
export type BrokerDataViewDeliveryResultV1 = z.output<typeof BrokerDataViewDeliveryResultV1Schema>;

export function createBrokerDataViewDeliveryOperandContextV1(permissionId: string, keyId: string): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:data-view-delivery:v1', permissionId, keyId,
    }));
}
