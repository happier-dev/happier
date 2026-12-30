import { BrokerPressV1Schema, BrokerSealedSecretV1Schema } from '../broker/brokerJobV1.js';
import { BrokerPermissionRefV1Schema } from '../broker/brokerPermissionV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { SavedDatabaseQueryRefV1Schema } from '../databases/databaseTargetIdentityV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { isJsonObject, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { HostedDataViewReportSnapshotV1Schema } from '../reports/reportSnapshotV1.js';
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
    telegram: z.strictObject({
        entryDigest: BrokerPressV1Schema.shape.inputDigest,
        destination: StrictJsonValueSchema.check(z.refine(isJsonObject)),
    }),
    delivery: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('digest') }),
        z.strictObject({
            kind: z.literal('alert'), condition: WorkflowSeriesConditionV1Schema,
        }),
    ]),
}));
export type BrokerDataViewDeliveryOperandV1 = z.output<typeof BrokerDataViewDeliveryOperandV1Schema>;

export const BrokerDataViewDeliveryInputV1Schema = lazyZodSchema(() => z.strictObject({
    sealedOperand: BrokerSealedSecretV1Schema,
}));

export const BrokerDataViewDeliveryPinV1Schema = lazyZodSchema(() => z.strictObject({
    brokerId: BrokerPressV1Schema.shape.brokerId,
    permission: BrokerPermissionRefV1Schema,
    input: BrokerDataViewDeliveryInputV1Schema,
}));
export type BrokerDataViewDeliveryPinV1 = z.output<typeof BrokerDataViewDeliveryPinV1Schema>;

export const BrokerDataViewDeliveryRuntimeV1Schema = lazyZodSchema(() => z.strictObject({
    previousObservation: z.optional(WorkflowAlertConditionStateV1Schema),
}));

export const BrokerDataViewDeliveryResultV1Schema = lazyZodSchema(() => z.strictObject({
    rowCount: z.number().check(z.int(), z.nonnegative()),
    projection: z.strictObject({
        sourceKind: z.enum(['database_query', 'analytics_view']),
        sourceRevision: z.optional(DeploymentRevisionV1Schema),
        projection: StrictJsonValueSchema,
        reportSnapshot: z.optional(z.strictObject({
            projection: z.literal('displayed'), snapshot: HostedDataViewReportSnapshotV1Schema,
        })),
    }),
    observation: z.optional(WorkflowAlertConditionStateV1Schema),
    deliveryOutcome: z.optional(z.enum(['delivered', 'cooldown'])),
    cleanupCode: z.optional(z.string()),
}));
export type BrokerDataViewDeliveryResultV1 = z.output<typeof BrokerDataViewDeliveryResultV1Schema>;

export function createBrokerDataViewDeliveryOperandContextV1(permissionId: string, keyId: string): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:data-view-delivery:v1', permissionId, keyId,
    }));
}
