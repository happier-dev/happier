import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { AutomationScheduleSchema } from '../automations/automationSchedule.js';
import { AutomationTriggerRevisionSchema } from '../automations/automationTriggerIdentity.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedHexDigest } from '../crypto/canonicalDigest.js';
import { DatabaseConnectionRefV1Schema, SavedDatabaseQueryRefV1Schema } from '../databases/databaseTargetIdentityV1.js';
import {
    DeploymentBrokerEnrollmentPackageV1Schema, PrivateBrokerCredentialBindingV1Schema,
    PrivateBrokerCredentialEnvelopeV1Schema, SignedPrivateBrokerOperationV1Schema,
} from '../deployments/deploymentActionsV1.js';
import {
    DeploymentDigestV1Schema, DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema,
} from '../deployments/deploymentIdentifiersV1.js';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 as analytics, TELEMETRY_ANALYTICS_VISIT_MEASURES_V1 } from '../deployments/telemetryAnalyticsV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';

const engine = z.enum(['postgresql', 'mysql']);
const seasonality = z.enum(['none', 'weekday', 'hour', 'weekday_hour']);
export const PrivateBrokerDataViewSeriesV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('alert'), seasonality }),
    z.strictObject({ kind: z.literal('digest') }),
]));

export const PrivateBrokerDataViewPinV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({
        kind: z.literal('analytics_view'),
        environmentId: DeploymentIdentifierV1Schema,
    }),
    z.strictObject({
        kind: z.literal('database_query'), engine,
        connectionRef: DatabaseConnectionRefV1Schema, savedQuery: SavedDatabaseQueryRefV1Schema,
        queryContentDigest: z.string().check(z.regex(/^[0-9a-f]{64}$/u)),
    }),
]));
export type PrivateBrokerDataViewPinV1 = z.output<typeof PrivateBrokerDataViewPinV1Schema>;

export const PrivateBrokerDataViewEnrollmentPackageV1Schema = lazyZodSchema(() => z.strictObject({
    ...DeploymentBrokerEnrollmentPackageV1Schema.shape, target: PrivateBrokerDataViewPinV1Schema,
}));

export const PrivateBrokerAnalyticsViewDefinitionV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({
        operation: z.literal('trend'), input: asProtocolZod(analytics.trend.input),
        measure: z.optional(z.enum(['events', 'uniqueActors'])),
    }),
    z.strictObject({
        operation: z.literal('overview'),
        input: asProtocolZod(analytics.overview.input).check(z.refine(input => input.includeVisitMetrics === true)),
        measure: z.optional(z.enum(TELEMETRY_ANALYTICS_VISIT_MEASURES_V1)),
    }),
    z.strictObject({ operation: z.literal('breakdown'), input: asProtocolZod(analytics.breakdown.input) }),
    z.strictObject({ operation: z.literal('retention'), input: asProtocolZod(analytics.retention.input) }),
    z.strictObject({
        operation: z.literal('funnel'),
        input: asProtocolZod(analytics.funnelRead.hostedInput).check(z.refine(input => input.steps !== undefined)),
        measure: z.optional(z.literal('conversionFromStart')),
    }),
]));

const triggerScope = () => ({
    automationId: DeploymentIdentifierV1Schema, triggerId: DeploymentIdentifierV1Schema,
    triggerRevision: AutomationTriggerRevisionSchema,
});
const viewScope = () => ({
    dataViewId: DeploymentIdentifierV1Schema, dataViewRevision: DeploymentRevisionV1Schema,
});
const signedScope = () => ({
    ...PrivateBrokerCredentialBindingV1Schema.shape,
    issuedAt: DeploymentTimestampV1Schema, expiresAt: DeploymentTimestampV1Schema,
});
const databaseSource = lazyZodSchema(() => z.strictObject({
    kind: z.literal('database_query'), engine, connectionRef: DatabaseConnectionRefV1Schema,
    savedQuery: SavedDatabaseQueryRefV1Schema, contentDigest: DeploymentDigestV1Schema,
}));
export const PrivateBrokerDataViewArmV1Schema = lazyZodSchema(() => z.strictObject({
    ...signedScope(), ...triggerScope(), ...viewScope(), operation: z.literal('dataView.arm'),
    schedule: AutomationScheduleSchema, startsAt: DeploymentTimestampV1Schema,
    source: z.discriminatedUnion('kind', [
        z.strictObject({
            kind: z.literal('analytics_view'),
            definition: PrivateBrokerAnalyticsViewDefinitionV1Schema,
        }),
        databaseSource,
    ]),
    series: z.optional(PrivateBrokerDataViewSeriesV1Schema),
}));

export const PrivateBrokerDataViewRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    PrivateBrokerDataViewArmV1Schema,
    z.strictObject({ ...signedScope(), ...triggerScope(), operation: z.literal('dataView.disarm') }),
    z.strictObject({ ...signedScope(), operation: z.literal('dataView.enroll'), envelope: PrivateBrokerCredentialEnvelopeV1Schema }),
    z.strictObject({ ...signedScope(), operation: z.literal('dataView.rotate'), envelope: PrivateBrokerCredentialEnvelopeV1Schema }),
    z.strictObject({ ...signedScope(), operation: z.literal('dataView.withdraw') }),
]));
export const SignedPrivateBrokerDataViewArmV1Schema = lazyZodSchema(() => z.strictObject({
    request: PrivateBrokerDataViewRequestV1Schema, signature: SignedPrivateBrokerOperationV1Schema.shape.signature,
}));
export const PrivateBrokerDataViewArmResultV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));
export type PrivateBrokerDataViewArmV1 = z.output<typeof PrivateBrokerDataViewArmV1Schema>;
export type PrivateBrokerDataViewRequestV1 = z.output<typeof PrivateBrokerDataViewRequestV1Schema>;
export type SignedPrivateBrokerDataViewArmV1 = z.output<typeof SignedPrivateBrokerDataViewArmV1Schema>;
export type PrivateBrokerDataViewEnrollmentPackageV1 = z.output<typeof PrivateBrokerDataViewEnrollmentPackageV1Schema>;

export function createPrivateBrokerDataViewArmSigningInputV1(request: PrivateBrokerDataViewRequestV1): Uint8Array {
    return new TextEncoder().encode(`happier:private-deployment-broker:data-view:v1\0${createCanonicalJsonSigningInput(request)}`);
}

export function computePrivateBrokerDataViewSourceDigestV1(definition: unknown): string {
    return `sha256:${computeCanonicalDomainSeparatedHexDigest('happier:private-data-view-source:v1', [
        createCanonicalJsonSigningInput(definition),
    ])}`;
}

const PrivateBrokerDataViewCancelV1Schema = lazyZodSchema(() => z.strictObject({
    ...triggerScope(), homeId: DeploymentIdentifierV1Schema, accountId: DeploymentIdentifierV1Schema,
    issuedAt: DeploymentTimestampV1Schema,
}));
export const SignedPrivateBrokerDataViewCancelV1Schema = lazyZodSchema(() => z.strictObject({
    request: PrivateBrokerDataViewCancelV1Schema, signature: SignedPrivateBrokerOperationV1Schema.shape.signature,
}));
export type PrivateBrokerDataViewCancelV1 = z.output<typeof PrivateBrokerDataViewCancelV1Schema>;

export function createPrivateBrokerDataViewCancelSigningInputV1(request: PrivateBrokerDataViewCancelV1): Uint8Array {
    return new TextEncoder().encode(`happier:private-deployment-broker:data-view-cancel:v1\0${createCanonicalJsonSigningInput(request)}`);
}

export const PrivateBrokerDataViewAnalyticsAddressV1Schema = lazyZodSchema(() => z.strictObject({
    serverId: DeploymentIdentifierV1Schema, environmentId: DeploymentIdentifierV1Schema,
}));

export const PrivateBrokerDataViewRunV1Schema = lazyZodSchema(() => z.strictObject({
    ...triggerScope(), ...viewScope(),
    homeId: DeploymentIdentifierV1Schema, accountId: DeploymentIdentifierV1Schema,
    scheduledFor: DeploymentTimestampV1Schema, leaseExpiresAt: DeploymentTimestampV1Schema,
    databaseDefinition: z.optional(z.json()),
    analyticsAddress: z.optional(z.strictObject({
        ...PrivateBrokerDataViewAnalyticsAddressV1Schema.shape,
        projectSourceId: DeploymentIdentifierV1Schema,
    })),
}));
export type PrivateBrokerDataViewRunV1 = z.output<typeof PrivateBrokerDataViewRunV1Schema>;

export const PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1 = '/v1/data-views/broker/arming';
export const PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1 = '/v1/private/data-views/arming';
export const PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1 = '/v1/private/data-views/run';

export const PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1 = '/v1/data-views/broker/cancel';
export const PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1 = '/v1/private/data-views/cancel';
