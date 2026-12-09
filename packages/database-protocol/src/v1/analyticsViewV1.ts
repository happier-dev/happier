import { DatabaseValueV1Schema } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    HAPPIER_CLOUD_TERMS_VERSION, type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, type ArtifactDocumentV1Schema, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';

import { SavedDatabaseQueryRefV1Schema, type SavedDatabaseQueryTrustStatusV1 } from '../savedDatabaseQueryV1.js';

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

const AnalyticsViewPresentationV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('table'),
    series: AnalyticsViewSeriesMappingV1Schema.optional(),
}, closed);
export const AnalyticsViewParametersV1Schema = defineProtocolArray(DatabaseValueV1Schema);
const AnalyticsViewTitleV1Schema = defineProtocolString({ minLength: 1 });

const AnalyticsViewDefinitionInputV1Fields = {
    title: AnalyticsViewTitleV1Schema,
    source: DataViewRefV1Schema,
    presentation: AnalyticsViewPresentationV1Schema,
    parameters: AnalyticsViewParametersV1Schema.optional(),
} as const;

export const AnalyticsViewDefinitionInputV1Schema = defineProtocolObject(AnalyticsViewDefinitionInputV1Fields, closed);
export type AnalyticsViewDefinitionInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewDefinitionInputV1Schema>;

type OpenedArtifact = Pick<ReturnType<typeof ArtifactDocumentV1Schema.parse>,
    'artifactId' | 'ownerAccountId' | 'access' | 'publicAudience' | 'sharedWithTeamScope' | 'revision' | 'header' | 'body'>;
type ArtifactFacts = Omit<OpenedArtifact, 'header' | 'body'>;

export type SavedAnalyticsViewV1 = Readonly<AnalyticsViewDefinitionInputV1 & ArtifactFacts & {
    v: 1;
    hostedDataViewId?: string;
}>;

const ViewArtifactBodyV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    source: AnalyticsViewDefinitionInputV1Fields.source,
    presentation: AnalyticsViewDefinitionInputV1Fields.presentation,
    parameters: AnalyticsViewDefinitionInputV1Fields.parameters,
    hostedDataViewId: id.optional(),
}, closed);

export function encodeAnalyticsViewArtifact(definition: Pick<SavedAnalyticsViewV1, 'title' | 'source' | 'presentation' | 'parameters' | 'hostedDataViewId'>) {
    const { source, presentation, parameters, hostedDataViewId } = definition;
    return {
        header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: AnalyticsViewTitleV1Schema.parse(definition.title.trim()) },
        body: JSON.stringify({ v: 1, source, presentation, parameters, hostedDataViewId }),
    };
}

export function openAnalyticsViewArtifact(artifact: OpenedArtifact | null): SavedAnalyticsViewV1 {
    if (!artifact || artifact.header.kind !== ANALYTICS_VIEW_ARTIFACT_KIND_V1) {
        throw new PluginError({ code: 'analytics_view_not_found' });
    }
    const title = AnalyticsViewTitleV1Schema.safeParse(artifact.header.title);
    if (!title.success || typeof artifact.body !== 'string') throw new PluginError({ code: 'analytics_view_invalid' });
    try {
        const { v, presentation, source, parameters, hostedDataViewId } = ViewArtifactBodyV1Schema.parse(JSON.parse(artifact.body));
        const { artifactId, ownerAccountId, access, publicAudience, sharedWithTeamScope, revision } = artifact;
        return { v, source, presentation, title: title.data, artifactId, ownerAccountId, access,
            publicAudience, revision, ...(parameters === undefined ? {} : { parameters }),
            ...(hostedDataViewId === undefined ? {} : { hostedDataViewId }),
            ...(sharedWithTeamScope ? { sharedWithTeamScope } : {}) };
    } catch {
        throw new PluginError({ code: 'analytics_view_invalid' });
    }
}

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
