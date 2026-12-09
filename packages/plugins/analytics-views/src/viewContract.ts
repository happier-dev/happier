import { SavedDatabaseQueryRefV1Schema, type SavedDatabaseQueryTrustStatusV1 } from '@happier-dev/database-protocol/v1';
import { DatabaseValueV1Schema } from '@happier-dev/plugin-sdk/database';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    HAPPIER_CLOUD_TERMS_VERSION, type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import type { ArtifactDocumentV1Schema, ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';

const closed = { policy: 'closed' } as const;
const id = defineProtocolString({ minLength: 1 });
const artifactVersion = defineProtocolNumber({ integer: true, minimum: 1 });
const artifactRevision = defineProtocolObject({
    headerVersion: artifactVersion,
    bodyVersion: artifactVersion,
} satisfies Record<keyof ArtifactRevisionV1, typeof artifactVersion>, closed);

export const DataViewRefV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('database-query'), savedQuery: SavedDatabaseQueryRefV1Schema,
}, closed);
export type DataViewRefV1 = ProtocolSchemaOutput<typeof DataViewRefV1Schema>;

export const AnalyticsViewSeriesMappingV1Schema = defineProtocolObject({
    periodColumn: id,
    measureColumn: id,
    granularity: defineProtocolUnion([
        defineProtocolLiteral('hour'), defineProtocolLiteral('day'), defineProtocolLiteral('week'),
    ]),
}, closed);
export type AnalyticsViewSeriesMappingV1 = ProtocolSchemaOutput<typeof AnalyticsViewSeriesMappingV1Schema>;

export const AnalyticsViewPresentationV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('table'),
    series: AnalyticsViewSeriesMappingV1Schema.optional(),
}, closed);
export const AnalyticsViewParametersV1Schema = defineProtocolArray(DatabaseValueV1Schema);
export const AnalyticsViewTitleV1Schema = defineProtocolString({ minLength: 1 });

export const AnalyticsViewDefinitionInputV1Fields = {
    title: AnalyticsViewTitleV1Schema,
    source: DataViewRefV1Schema,
    presentation: AnalyticsViewPresentationV1Schema,
    parameters: AnalyticsViewParametersV1Schema.optional(),
} as const;

export const AnalyticsViewDefinitionInputV1Schema = defineProtocolObject(AnalyticsViewDefinitionInputV1Fields, closed);
export type AnalyticsViewDefinitionInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewDefinitionInputV1Schema>;

type ArtifactFacts = Pick<ReturnType<typeof ArtifactDocumentV1Schema.parse>,
    'artifactId' | 'ownerAccountId' | 'access' | 'publicAudience' | 'sharedWithTeamScope' | 'revision'>;

export type SavedAnalyticsViewV1 = Readonly<AnalyticsViewDefinitionInputV1 & ArtifactFacts & {
    v: 1;
    hostedDataViewId?: string;
}>;

export const AnalyticsViewUpdateInputV1Schema = defineProtocolObject({
    artifactId: id,
    expectedRevision: artifactRevision,
    ...AnalyticsViewDefinitionInputV1Fields,
}, closed);
export type AnalyticsViewUpdateInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewUpdateInputV1Schema>;

export const AnalyticsViewUpdateResultV1Schema = defineProtocolObject({
    artifactId: id,
    revision: artifactRevision,
    executableChanged: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
}, closed);
export type AnalyticsViewUpdateResultV1 = ProtocolSchemaOutput<typeof AnalyticsViewUpdateResultV1Schema>;

const viewRef = defineProtocolObject({ artifactId: id, revision: artifactRevision }, closed);

const rangeInstant = defineProtocolNumber({ integer: true, minimum: 0 });
export const AnalyticsViewSeriesInputV1Schema = defineProtocolObject({
    viewRef,
    range: defineProtocolObject({ from: rangeInstant, to: rangeInstant }, closed),
}, closed);
export type AnalyticsViewSeriesInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewSeriesInputV1Schema>;

const consentFlag = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);

/** A person's consent for this View revision. The source and login come from their owners. */
export const AnalyticsViewHostedConsentInputV1Schema = defineProtocolObject({
    viewRef,
    consent: defineProtocolObject({ cloudMayReadSource: consentFlag, cloudMayReadDatabaseLogin: consentFlag }, closed),
    termsAcceptance: defineProtocolObject({ version: defineProtocolLiteral(HAPPIER_CLOUD_TERMS_VERSION) }, closed).optional(),
    deliveryIntent: defineProtocolUnion([defineProtocolLiteral('alert'), defineProtocolLiteral('digest')]).optional(),
}, closed);
export type AnalyticsViewHostedConsentInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewHostedConsentInputV1Schema>;

export const AnalyticsViewHostedConsentResultV1Schema = defineProtocolObject({ id, revision: artifactVersion }, closed);

export const ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1 = 'hosted_requires_verified_revision';
export type AnalyticsViewHostedTrustRefusalV1 = Readonly<{
    code: typeof ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1;
    details: Readonly<{ status: Exclude<SavedDatabaseQueryTrustStatusV1, 'verified'> }>;
}>;
