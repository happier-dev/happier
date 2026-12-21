import { DatabaseConnectionRefV1Schema, DatabaseStatementAdmissionPricingV1ProtocolSchema, DatabaseStatementCostV1ProtocolSchema,
    DatabaseStatementV1Schema, DatabaseValueV1Schema, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    HAPPIER_CLOUD_TERMS_VERSION, HostedDataViewDeliveryBindingV1ProtocolSchema, HostedDataViewPublishInputV1ProtocolSchema,
    type ProtocolComposableSchema, type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ARTIFACT_KIND_V1, type ArtifactDocumentV1Schema, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';

import { DATABASE_PLUGIN_ID_V1 } from '../actionIdsDatabaseV1.js';
import { SavedDatabaseQueryRefV1Schema, type SavedDatabaseQueryTrustStatusV1 } from '../savedDatabaseQueryV1.js';

const closed = { policy: 'closed' } as const;
const id = defineProtocolString({ minLength: 1 });
const artifactVersion = defineProtocolNumber({ integer: true, minimum: 1 });
const artifactRevision = defineProtocolObject({
    headerVersion: artifactVersion,
    bodyVersion: artifactVersion,
} satisfies Record<keyof ArtifactRevisionV1, typeof artifactVersion>, closed);

const DatabaseQueryViewRefV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('database-query'), savedQuery: SavedDatabaseQueryRefV1Schema,
}, closed);
const analytics = TELEMETRY_ANALYTICS_SCHEMAS_V1;
const ProductAnalyticsViewRefV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('product-analytics'),
    collectorMachineId: id.optional(),
    query: defineProtocolUnion([
        defineProtocolObject({ operation: defineProtocolLiteral('trend'), input: analytics.trend.input }, closed),
        defineProtocolObject({ operation: defineProtocolLiteral('breakdown'), input: analytics.breakdown.input }, closed),
        defineProtocolObject({ operation: defineProtocolLiteral('funnel'), input: analytics.funnelRead.hostedInput }, closed),
    ]),
}, closed);
export const DataViewRefV1Schema = defineProtocolUnion([DatabaseQueryViewRefV1Schema, ProductAnalyticsViewRefV1Schema]);
export type DataViewRefV1 = ProtocolSchemaOutput<typeof DataViewRefV1Schema>;

export function resolveAnalyticsViewHostedSourceV1(source: DataViewRefV1) {
    if (source.kind === 'database-query') return { kind: 'database_query', savedQuery: source.savedQuery } as const;
    if (source.collectorMachineId !== undefined) return { kind: 'machine_only', code: 'data_view_invalid_request' } as const;
    return { kind: 'analytics_view', definition: source.query } as const;
}

export const AnalyticsViewSeriesMappingV1Schema = defineProtocolObject({
    periodColumn: id,
    measureColumn: id,
    granularity: defineProtocolUnion([
        defineProtocolLiteral('hour'), defineProtocolLiteral('day'), defineProtocolLiteral('week'),
    ]),
}, closed);
export type AnalyticsViewSeriesMappingV1 = ProtocolSchemaOutput<typeof AnalyticsViewSeriesMappingV1Schema>;

const analyticsViewChartPointFields = {
    value: defineProtocolNumber(),
    partial: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
};
const chartHasMore = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
export const AnalyticsViewChartPreviewV1Schema = defineProtocolObject({
    style: defineProtocolLiteral('line'),
    rows: defineProtocolArray(defineProtocolObject({ key: id, ...analyticsViewChartPointFields }, closed)),
    hasMore: chartHasMore,
}, closed);
export const AnalyticsViewReadChartV1Schema = defineProtocolUnion([
    AnalyticsViewChartPreviewV1Schema,
    defineProtocolObject({
        style: defineProtocolLiteral('bar'),
        rows: defineProtocolArray(defineProtocolObject({ key: defineProtocolString(), ...analyticsViewChartPointFields }, closed)),
        hasMore: chartHasMore,
    }, closed),
]);
export type AnalyticsViewChartPreviewV1 = ProtocolSchemaOutput<typeof AnalyticsViewChartPreviewV1Schema>;

const DatabaseTablePresentationV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('table'),
    series: AnalyticsViewSeriesMappingV1Schema.optional(),
}, closed);
const DatabaseChartPresentationV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('chart'),
    series: AnalyticsViewSeriesMappingV1Schema,
}, closed);
export const AnalyticsViewParametersV1Schema = defineProtocolArray(DatabaseValueV1Schema);
const AnalyticsViewTitleV1Schema = defineProtocolString({ minLength: 1 });

const ProductAnalyticsPresentationV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('chart'),
    measure: defineProtocolUnion([defineProtocolLiteral('events'), defineProtocolLiteral('uniqueActors'), defineProtocolLiteral('conversionFromStart')]),
}, closed);

function analyticsViewSchema<const Fields extends Record<string, ProtocolComposableSchema<unknown, unknown>>>(fields: Fields) {
    return defineProtocolObject({
        ...fields,
        source: DataViewRefV1Schema,
        presentation: defineProtocolUnion([
            DatabaseTablePresentationV1Schema, DatabaseChartPresentationV1Schema, ProductAnalyticsPresentationV1Schema,
        ]),
        parameters: AnalyticsViewParametersV1Schema.optional(),
    }, closed);
}

export const AnalyticsViewDefinitionInputV1Schema = analyticsViewSchema({ title: AnalyticsViewTitleV1Schema });
export type AnalyticsViewDefinitionInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewDefinitionInputV1Schema>;

type OpenedArtifact = Pick<ReturnType<typeof ArtifactDocumentV1Schema.parse>,
    'artifactId' | 'ownerAccountId' | 'access' | 'publicAudience' | 'sharedWithTeamScope' | 'revision' | 'header' | 'body'>;
type ArtifactFacts = Omit<OpenedArtifact, 'header' | 'body'>;

type ViewDefinition = Pick<AnalyticsViewDefinitionInputV1, 'source' | 'presentation' | 'parameters'>;

function resolveViewDefinition({ source, presentation, parameters }: ViewDefinition) {
    if (source.kind === 'database-query' && !('measure' in presentation)) return { source, presentation, parameters };
    if (source.kind === 'product-analytics' && 'measure' in presentation && parameters === undefined) {
        if (source.query.operation === 'funnel'
            ? source.collectorMachineId === undefined && source.query.input.bucketMs !== undefined
                && presentation.measure === 'conversionFromStart'
            : presentation.measure !== 'conversionFromStart') {
            return { source, presentation };
        }
    }
    throw new PluginError({ code: 'analytics_view_invalid' });
}

export function resolveAnalyticsViewDefinitionV1(definition: AnalyticsViewDefinitionInputV1) {
    const title = AnalyticsViewTitleV1Schema.parse(definition.title.trim());
    return { title, ...resolveViewDefinition(definition) };
}

export type AnalyticsViewDefinitionV1 = Readonly<ReturnType<typeof resolveAnalyticsViewDefinitionV1>>;
export type SavedAnalyticsViewV1 = Readonly<AnalyticsViewDefinitionV1 & ArtifactFacts & {
    v: 1;
    hostedDataViewId?: string | undefined;
}>;

export function isDatabaseQueryAnalyticsViewV1<View extends AnalyticsViewDefinitionV1>(view: View): view is Extract<View, {
    source: { kind: 'database-query' };
}> {
    return view.source.kind === 'database-query';
}

/** Pin the exact displayed data at SQL publication and when signing or renewing delivery. */
export function resolveHostedDatabaseViewDeliveryProjectionV1(
    view: Extract<SavedAnalyticsViewV1, { source: { kind: 'database-query' } }>,
    intent: 'alert' | 'digest' | undefined,
) {
    const { presentation } = view;
    if (intent === 'digest' && presentation.kind === 'table') return { reportTable: true as const };
    return intent !== undefined && presentation.series ? { series: presentation.series } : {};
}

const ViewArtifactBodyV1Schema = analyticsViewSchema({
    v: defineProtocolLiteral(1),
    hostedDataViewId: id.optional(),
});

export function encodeAnalyticsViewArtifact(definition: AnalyticsViewDefinitionInputV1 & Pick<SavedAnalyticsViewV1, 'hostedDataViewId'>) {
    const { title, ...body } = resolveAnalyticsViewDefinitionV1(definition);
    return {
        header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title },
        body: JSON.stringify({ v: 1, ...body, hostedDataViewId: definition.hostedDataViewId }),
    };
}

export function openAnalyticsViewArtifact(artifact: OpenedArtifact | null): SavedAnalyticsViewV1 {
    if (!artifact || artifact.header.kind !== ANALYTICS_VIEW_ARTIFACT_KIND_V1) {
        throw new PluginError({ code: 'analytics_view_not_found' });
    }
    const title = AnalyticsViewTitleV1Schema.safeParse(artifact.header.title);
    if (!title.success || typeof artifact.body !== 'string') throw new PluginError({ code: 'analytics_view_invalid' });
    try {
        const definition = ViewArtifactBodyV1Schema.parse(JSON.parse(artifact.body));
        const { artifactId, ownerAccountId, access, publicAudience, sharedWithTeamScope, revision } = artifact;
        return { ...resolveViewDefinition(definition), v: definition.v, hostedDataViewId: definition.hostedDataViewId,
            title: title.data, artifactId, ownerAccountId, access, publicAudience, revision,
            ...(sharedWithTeamScope ? { sharedWithTeamScope } : {}) };
    } catch {
        throw new PluginError({ code: 'analytics_view_invalid' });
    }
}

export const AnalyticsViewUpdateInputV1Schema = analyticsViewSchema({
    artifactId: id,
    expectedRevision: artifactRevision,
    title: AnalyticsViewTitleV1Schema,
});
export type AnalyticsViewUpdateInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewUpdateInputV1Schema>;

export const AnalyticsViewUpdateResultV1Schema = defineProtocolObject({
    artifactId: id,
    revision: artifactRevision,
    executableChanged: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
}, closed);
export type AnalyticsViewUpdateResultV1 = ProtocolSchemaOutput<typeof AnalyticsViewUpdateResultV1Schema>;

const viewRef = defineProtocolObject({ artifactId: id, revision: artifactRevision }, closed);

const rangeInstant = defineProtocolNumber({ integer: true, minimum: 0 });
export const AnalyticsViewRangeV1Schema = defineProtocolObject({ from: rangeInstant, to: rangeInstant }, closed);
export const AnalyticsViewArtifactIdV1Schema = id;

export const DATABASE_WORKBENCH_CHART_EDITOR_V1 = { pluginId: DATABASE_PLUGIN_ID_V1, localId: 'saved-query-chart-editor' } as const;
export const ANALYTICS_VIEW_DETAIL_SURFACE_V1 = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view-detail' } as const;
export const DatabaseWorkbenchChartEditLaunchV1Schema = defineProtocolObject({
    editChartArtifactId: AnalyticsViewArtifactIdV1Schema,
}, closed);
export const analyticsViewInputFields = {
    artifactId: AnalyticsViewArtifactIdV1Schema,
    parameters: AnalyticsViewParametersV1Schema.optional(),
    range: AnalyticsViewRangeV1Schema.optional(),
};
const analyticsViewReadOptions = {
    range: analyticsViewInputFields.range,
    includeTrust: defineProtocolLiteral(true).optional(),
    pricing: DatabaseStatementAdmissionPricingV1ProtocolSchema.optional(),
};
export const AnalyticsViewReadInputV1Schema = defineProtocolUnion([
    defineProtocolObject({ ...analyticsViewInputFields, ...analyticsViewReadOptions }, closed),
    defineProtocolObject({ definition: AnalyticsViewDefinitionInputV1Schema, ...analyticsViewReadOptions }, closed),
]);

export const AnalyticsViewSeriesInputV1Schema = defineProtocolObject({
    viewRef,
    range: AnalyticsViewRangeV1Schema,
    pricing: DatabaseStatementAdmissionPricingV1ProtocolSchema.optional(),
}, closed);
export type AnalyticsViewSeriesInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewSeriesInputV1Schema>;

export const AnalyticsViewSourceEstimateV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('source-estimate'), cost: DatabaseStatementCostV1ProtocolSchema.optional(),
}, closed);
export type AnalyticsViewSourceEstimateV1 = ProtocolSchemaOutput<typeof AnalyticsViewSourceEstimateV1Schema>;
const consentFlag = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const brokerCredential = defineProtocolObject({ resourceId: id, revision: artifactVersion }, closed);
export const AnalyticsViewHostedDatabaseSourceV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('database_query'),
    savedQuery: SavedDatabaseQueryRefV1Schema,
    contentDigest: id,
    engine: defineProtocolUnion([defineProtocolLiteral('postgresql'), defineProtocolLiteral('mysql')]),
    credentialResourceId: id,
    credentialRevision: artifactVersion,
    definition: defineProtocolObject({
        connectionRef: DatabaseConnectionRefV1Schema,
        statement: DatabaseStatementV1Schema,
        parameters: defineProtocolArray(defineProtocolObject({ name: id, defaultValue: DatabaseValueV1Schema.optional() }, closed)),
        series: AnalyticsViewSeriesMappingV1Schema.optional(),
        reportTable: defineProtocolLiteral(true).optional(),
    }, closed),
}, closed);

/** A person's consent for this View revision. The source and login come from their owners. */
export const AnalyticsViewHostedConsentInputV1Schema = defineProtocolObject({
    viewRef,
    consent: defineProtocolObject({
        cloudMayReadSource: consentFlag,
        cloudMayReadDatabaseLogin: consentFlag.optional(),
        deliveryBinding: HostedDataViewDeliveryBindingV1ProtocolSchema.optional(),
    }, closed),
    termsAcceptance: defineProtocolObject({ version: defineProtocolLiteral(HAPPIER_CLOUD_TERMS_VERSION) }, closed).optional(),
    deliveryIntent: defineProtocolUnion([defineProtocolLiteral('alert'), defineProtocolLiteral('digest')]).optional(),
    brokerPublication: defineProtocolObject({ id, credential: brokerCredential.optional() }, closed).optional(),
}, closed);
export type AnalyticsViewHostedConsentInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewHostedConsentInputV1Schema>;

export const AnalyticsViewHostedConsentResultV1Schema = defineProtocolObject({
    publication: HostedDataViewPublishInputV1ProtocolSchema,
}, closed);

export const ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1 = 'hosted_requires_verified_revision';
export type AnalyticsViewHostedTrustRefusalV1 = Readonly<{
    code: typeof ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1;
    details: Readonly<{ status: Exclude<SavedDatabaseQueryTrustStatusV1, 'verified'> }>;
}>;
