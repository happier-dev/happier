import { BrokerPressV1Schema } from '../broker/brokerJobV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { SavedDatabaseQueryRefV1Schema } from '../databases/databaseTargetIdentityV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { isJsonObject, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { HostedDataViewReportSnapshotV1Schema } from '../reports/reportSnapshotV1.js';
import { workflowThresholdPolicyShape } from '../workflows/workflowMetricAnomalyV1.js';
import { WorkflowAlertConditionStateV1Schema } from '../workflows/workflowProgressV1.js';
import { WorkflowSeriesConditionV1Schema } from '../workflows/workflowReferenceV1.js';
import { z } from '../zodRuntimePolicy.js';
import { PrivateBrokerAnalyticsViewDefinitionV1Schema } from './privateBrokerDataViewV1.js';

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
            environmentId: DeploymentIdentifierV1Schema, definition: PrivateBrokerAnalyticsViewDefinitionV1Schema,
        }),
    ]),
    telegram: z.optional(z.strictObject({
        entryDigest: BrokerPressV1Schema.shape.inputDigest,
        destination: StrictJsonValueSchema.check(z.refine(isJsonObject)),
    })),
    delivery: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('digest') }),
        z.strictObject({
            kind: z.literal('alert'), condition: WorkflowSeriesConditionV1Schema,
            includeFacts: z.optional(z.literal(true)),
        }),
    ]),
}).check(z.refine(operand => operand.delivery.kind === 'alert' || operand.telegram !== undefined)));
export type BrokerDataViewDeliveryOperandV1 = z.output<typeof BrokerDataViewDeliveryOperandV1Schema>;

export { BrokerDataViewDeliveryInputV1Schema } from './brokerDataViewDeliveryPinV1.js';

export const BrokerDataViewDeliveryRuntimeV1Schema = lazyZodSchema(() => z.strictObject({
    previousObservation: z.optional(WorkflowAlertConditionStateV1Schema),
}));

const brokerDataViewRunProjectionSchema = lazyZodSchema(() => z.strictObject({
    rowCount: z.number().check(z.int(), z.nonnegative()),
    projection: z.strictObject({
        sourceKind: z.enum(['database_query', 'analytics_view']),
        sourceRevision: z.optional(DeploymentRevisionV1Schema),
        projection: StrictJsonValueSchema,
        reportSnapshot: z.optional(z.strictObject({
            projection: z.literal('displayed'), snapshot: HostedDataViewReportSnapshotV1Schema,
        })),
    }),
}));
const brokerDataViewTelegramResultSchema = lazyZodSchema(() => z.strictObject({
    ...brokerDataViewRunProjectionSchema.shape,
    observation: z.optional(WorkflowAlertConditionStateV1Schema),
    deliveryOutcome: z.optional(z.enum(['delivered', 'cooldown'])),
    cleanupCode: z.optional(z.string()),
}));
export const BrokerDataViewPrivateAlertResultV1Schema = lazyZodSchema(() => z.strictObject({
    decision: z.enum(['deliver', 'deliverRecovery', 'recovery', 'cooldown', 'skip']),
    runProjection: z.optional(brokerDataViewRunProjectionSchema),
    observation: z.optional(WorkflowAlertConditionStateV1Schema),
    facts: z.optional(z.array(z.strictObject({
        value: z.number(), limit: z.optional(z.number()),
        direction: z.optional(workflowThresholdPolicyShape.direction),
        periodStart: z.optional(z.number().check(z.int(), z.nonnegative())),
        periodEnd: z.number().check(z.int(), z.nonnegative()),
    })).check(z.minLength(1))),
    channel: z.optional(z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('delivered') }),
        z.strictObject({ kind: z.literal('failed'), code: z.string() }),
    ])),
    cleanupCode: z.optional(z.string()),
}).check(z.refine(result => (result.decision === 'skip') === (result.observation === undefined)
    && (result.facts === undefined || result.facts.every(({ periodEnd, limit, direction }) =>
        periodEnd <= (result.observation?.lastObservedPeriodTo ?? -1)
        && ((result.decision === 'deliver' && limit !== undefined)
            || (result.decision === 'deliverRecovery' && limit === undefined && direction === undefined))))
    && (result.channel === undefined || result.decision === 'deliver' || result.decision === 'deliverRecovery'))));
export type BrokerDataViewPrivateAlertResultV1 = z.output<typeof BrokerDataViewPrivateAlertResultV1Schema>;

export const BrokerDataViewDeliveryResultV1Schema = lazyZodSchema(() =>
    z.union([brokerDataViewTelegramResultSchema, BrokerDataViewPrivateAlertResultV1Schema]));
export type BrokerDataViewDeliveryResultV1 = z.output<typeof BrokerDataViewDeliveryResultV1Schema>;

export function createBrokerDataViewDeliveryOperandContextV1(permissionId: string, keyId: string): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:data-view-delivery:v1', permissionId, keyId,
    }));
}
