import { DatabaseConnectionRefV1Schema, DatabaseContinuationV1Schema, DatabaseStatementAdmissionPricingV1ProtocolSchema, DatabaseStatementCostV1ProtocolSchema,
    DatabaseStatementV1Schema, DatabaseValueV1Schema, TELEMETRY_ANALYTICS_SCHEMAS_V1, TELEMETRY_ANALYTICS_VISIT_MEASURES_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    HAPPIER_CLOUD_TERMS_VERSION, HostedDataViewDeliveryBindingV1ProtocolSchema, HostedDataViewPublishInputV1ProtocolSchema,
    replaceStoredObject, WorkflowMetricPeriodV1ProtocolSchema, type WorkflowReadingBindingV1, type ProtocolComposableSchema, type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ARTIFACT_KIND_V1, type ArtifactDocumentV1Schema, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';

import { DATABASE_PLUGIN_ID_V1 } from '../actionIdsDatabaseV1.js';
import { SavedDatabaseQueryRefV1Schema, type SavedDatabaseQueryTrustStatusV1 } from '../savedDatabaseQueryV1.js';

import { DatabaseSourcePlacementResultV1Schema } from './databaseSourcePlacementV1.js';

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
export const ProductAnalyticsViewQueryV1Schema = defineProtocolUnion([
    defineProtocolObject({ operation: defineProtocolLiteral('trend'), input: analytics.trend.input }, closed),
    defineProtocolObject({ operation: defineProtocolLiteral('overview'), input: analytics.overview.input }, closed),
    defineProtocolObject({ operation: defineProtocolLiteral('breakdown'), input: analytics.breakdown.input }, closed),
    defineProtocolObject({ operation: defineProtocolLiteral('funnel'), input: analytics.funnelRead.hostedInput }, closed),
]);
export const PRODUCT_ANALYTICS_VIEW_COLLECTOR_ADMISSION_ACTION_V1 = { pluginId: 'happier.telemetry', localId: 'analytics/view-read-admission' } as const;

const ProductAnalyticsViewRefV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('product-analytics'),
    collectorMachineId: id.optional(),
    query: ProductAnalyticsViewQueryV1Schema,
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
    countColumn: id.optional(),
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

const [visits, bounceRate] = TELEMETRY_ANALYTICS_VISIT_MEASURES_V1;
export type AnalyticsViewVisitMeasureV1 = typeof TELEMETRY_ANALYTICS_VISIT_MEASURES_V1[number];

export function isAnalyticsViewVisitMeasureV1(measure: unknown): measure is AnalyticsViewVisitMeasureV1 {
    return measure === visits || measure === bounceRate;
}

const ProductAnalyticsPresentationV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('chart'),
    measure: defineProtocolUnion([
        defineProtocolLiteral('events'), defineProtocolLiteral('uniqueActors'), defineProtocolLiteral(visits),
        defineProtocolLiteral(bounceRate), defineProtocolLiteral('conversionFromStart'),
    ]),
}, closed);

export const ANALYTICS_SELECTION_READING_ACTION_V1 = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'read-analytics-selection' } as const;

const ProductAnalyticsSelectionV1Schema = defineProtocolObject({
    source: ProductAnalyticsViewRefV1Schema,
    presentation: ProductAnalyticsPresentationV1Schema,
}, closed);
export type ProductAnalyticsSelectionV1 = ProtocolSchemaOutput<typeof ProductAnalyticsSelectionV1Schema>;

const productAnalyticsRangeInput = 'range';
export const ProductAnalyticsReadingInputV1Schema = defineProtocolObject({
    selection: ProductAnalyticsSelectionV1Schema,
    [productAnalyticsRangeInput]: WorkflowMetricPeriodV1ProtocolSchema,
}, closed);
export type ProductAnalyticsReadingInputV1 = ProtocolSchemaOutput<typeof ProductAnalyticsReadingInputV1Schema>;

function analyticsViewShape<const Fields extends Record<string, ProtocolComposableSchema<unknown, unknown>>>(fields: Fields) {
    return {
        ...fields,
        source: DataViewRefV1Schema,
        presentation: defineProtocolUnion([
            DatabaseTablePresentationV1Schema, DatabaseChartPresentationV1Schema, ProductAnalyticsPresentationV1Schema,
        ]),
        parameters: AnalyticsViewParametersV1Schema.optional(),
    };
}

function analyticsViewSchema<const Fields extends Record<string, ProtocolComposableSchema<unknown, unknown>>>(fields: Fields) {
    return defineProtocolObject(analyticsViewShape(fields), closed);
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
        const { collectorMachineId, query } = source;
        const { operation, input } = query;
        const { measure } = presentation;
        switch (operation) {
            case 'overview':
                if (input.includeVisitMetrics && isAnalyticsViewVisitMeasureV1(measure)) return { source, presentation };
                break;
            case 'funnel':
                if (measure === 'conversionFromStart' && (collectorMachineId
                    ? input.funnelId !== undefined && input.comparisonBucketMs !== undefined
                    : input.steps !== undefined && input.bucketMs !== undefined)) return { source, presentation };
                break;
            case 'trend':
            case 'breakdown':
                if (measure === 'events' || measure === 'uniqueActors') return { source, presentation };
                break;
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

/** Whether the effective Artifact access opens the saved chart editor. */
export function canEditAnalyticsViewChartV1(access: unknown): boolean {
    return access === 'owner' || access === 'edit';
}

export function isDatabaseQueryAnalyticsViewV1<View extends ReturnType<typeof resolveViewDefinition>>(view: View): view is Extract<View, {
    source: { kind: 'database-query' };
}> {
    return view.source.kind === 'database-query';
}

/** Resolve the period of a View that can supply an alert series. */
export function resolveAnalyticsViewAlertSeriesV1(view: ReturnType<typeof resolveViewDefinition>) {
    if (isDatabaseQueryAnalyticsViewV1(view)) {
        const series = view.presentation.series;
        return series === undefined
            ? { ok: false, code: 'period_measure_mapping_required' } as const
            : { ok: true, granularity: series.granularity } as const;
    }
    const { query } = view.source;
    const bucketMs = productAnalyticsReadingBucketMs(query);
    return bucketMs === undefined
        ? { ok: false, code: 'series_unavailable' } as const
        : { ok: true, granularity: bucketMs } as const;
}

function productAnalyticsReadingBucketMs(query: ProductAnalyticsSelectionV1['source']['query']) {
    switch (query.operation) {
        case 'breakdown': return undefined;
        case 'funnel': return query.input.bucketMs ?? query.input.comparisonBucketMs;
        default: return query.input.bucketMs;
    }
}

/** Pin the selected numeric chart while letting each look supply its period. */
export function bindProductAnalyticsReadingV1(selection: ProductAnalyticsSelectionV1): WorkflowReadingBindingV1 | null {
    const { source: { query }, presentation: { measure } } = selection;
    const granularity = productAnalyticsReadingBucketMs(query);
    if (granularity === undefined) return null;
    resolveViewDefinition(selection);
    return {
        action: ANALYTICS_SELECTION_READING_ACTION_V1,
        inputs: { selection },
        measure,
        unit: measure === 'bounceRate' || measure === 'conversionFromStart' ? 'ratio' : 'count',
        subject: query.input.environmentId,
        granularity,
        rangeInput: productAnalyticsRangeInput,
    };
}

/** Pin the exact displayed data at SQL publication and when signing or renewing delivery. */
export function resolveHostedDatabaseViewDeliveryProjectionV1(
    view: Extract<SavedAnalyticsViewV1, { source: { kind: 'database-query' } }>,
    intent: 'alert' | 'digest' | 'read' | undefined,
): Readonly<{ reportTable?: true; series?: AnalyticsViewSeriesMappingV1 }> {
    const { presentation } = view;
    if (intent === 'digest' && presentation.kind === 'table') return { reportTable: true };
    const pinsSeries = intent !== undefined && (intent !== 'read' || presentation.kind === 'chart');
    return pinsSeries && presentation.series ? { series: presentation.series } : {};
}

/** Pin the exact displayed measure when publishing a Product Analytics deliverable. */
export function resolveHostedProductAnalyticsViewDeliveryProjectionV1(
    view: Extract<SavedAnalyticsViewV1, { source: { kind: 'product-analytics' } }>,
    intent: 'alert' | 'digest' | undefined,
) {
    const { operation } = view.source.query;
    return operation === 'funnel' || intent === 'digest'
        || (intent === 'alert' && (operation === 'trend' || operation === 'overview'))
        ? { measure: view.presentation.measure } : {};
}

const viewArtifactBodyShape = analyticsViewShape({
    v: defineProtocolLiteral(1),
    hostedDataViewId: id.optional(),
});
// The SDK's shallow object policy keeps the query (especially its filters) exact.
const viewArtifactBodyStoredReadSchema = defineProtocolObject(viewArtifactBodyShape, { policy: 'additive-open/drop' });

type EncodedAnalyticsViewArtifact = Readonly<{
    header: { kind: typeof ANALYTICS_VIEW_ARTIFACT_KIND_V1; title: string };
    body: string;
}>;
type AnalyticsViewArtifactInput = AnalyticsViewDefinitionInputV1 & Pick<SavedAnalyticsViewV1, 'hostedDataViewId'>;

export function encodeAnalyticsViewArtifact(definition: AnalyticsViewArtifactInput): EncodedAnalyticsViewArtifact {
    const { title, ...body } = resolveAnalyticsViewDefinitionV1(definition);
    return {
        header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title },
        body: JSON.stringify({ v: 1, ...body, hostedDataViewId: definition.hostedDataViewId }),
    };
}

/** Replace the same revision-pinned Artifact using the checked new definition. */
export function replaceAnalyticsViewArtifact(previous: string, definition: AnalyticsViewArtifactInput): EncodedAnalyticsViewArtifact {
    const encoded = encodeAnalyticsViewArtifact(definition);
    const body = replaceStoredObject(viewArtifactBodyShape, JSON.parse(previous), JSON.parse(encoded.body));
    return { ...encoded, body: JSON.stringify(body) };
}

function openAnalyticsViewBody(body: string) {
    return viewArtifactBodyStoredReadSchema.parse(JSON.parse(body));
}

/** The check offer only needs the opened View body; its authority is admitted on press. */
export function canWatchAnalyticsViewBodyV1(body: unknown): boolean {
    if (typeof body !== 'string') return false;
    try {
        return resolveAnalyticsViewAlertSeriesV1(resolveViewDefinition(openAnalyticsViewBody(body))).ok;
    } catch {
        return false;
    }
}

export function openAnalyticsViewArtifact(artifact: OpenedArtifact | null): SavedAnalyticsViewV1 {
    if (!artifact || artifact.header.kind !== ANALYTICS_VIEW_ARTIFACT_KIND_V1) {
        throw new PluginError({ code: 'analytics_view_not_found' });
    }
    const title = AnalyticsViewTitleV1Schema.safeParse(artifact.header.title);
    if (!title.success || typeof artifact.body !== 'string') throw new PluginError({ code: 'analytics_view_invalid' });
    try {
        const definition = openAnalyticsViewBody(artifact.body);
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
export const ANALYTICS_VIEW_DETAIL_RESOURCE_ID_V1 = 'view-detail';
export const ANALYTICS_VIEW_HOSTED_DOCUMENT_RESOURCE_ID_V1 = 'view-hosted-document';
export const ANALYTICS_VIEW_HOSTED_DETAIL_RESOURCE_ID_V1 = 'view-hosted-detail';
export const ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1 = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'source-placement' } as const;
export const AnalyticsViewSourcePlacementInputV1Schema = defineProtocolObject({
    artifactId: AnalyticsViewArtifactIdV1Schema,
    revision: artifactRevision.optional(),
}, closed);
export const AnalyticsViewSourcePlacementResultV1Schema = defineProtocolUnion([
    DatabaseSourcePlacementResultV1Schema,
    defineProtocolObject({ kind: defineProtocolLiteral('hosted') }, closed),
]);
export const DatabaseWorkbenchChartEditLaunchV1Schema = defineProtocolObject({
    editChartArtifactId: AnalyticsViewArtifactIdV1Schema,
}, closed);
export const analyticsViewInputFields = {
    artifactId: AnalyticsViewArtifactIdV1Schema,
    parameters: AnalyticsViewParametersV1Schema.optional(),
    range: AnalyticsViewRangeV1Schema.optional(),
};
const analyticsViewDetailInputSchema = defineProtocolObject(analyticsViewInputFields, closed);
type AnalyticsViewDetailInput = ProtocolSchemaOutput<typeof analyticsViewDetailInputSchema>;

/**
 * The detail page's own address, which survives a reload where its one-shot launch input does not. Filter values stay
 * out of it, and so does a View opened with them: its address alone would show other numbers.
 */
export function analyticsViewDetailLocationV1(input: AnalyticsViewDetailInput): Readonly<{ subPath?: string }> {
    if (input.parameters !== undefined) return {};
    const { artifactId, range } = input;
    return { subPath: [encodeURIComponent(artifactId), ...(range ? [range.from, range.to] : [])].join('/') };
}

/** The View an address names, or undefined at the page's root and for an address this page never wrote. */
export function readAnalyticsViewDetailLocationV1(subPath: string | undefined): AnalyticsViewDetailInput | undefined {
    if (!subPath) return undefined;
    const [artifactId = '', from, to, ...rest] = subPath.split('/');
    if (rest.length > 0) return undefined;
    try {
        const parsed = analyticsViewDetailInputSchema.safeParse({
            artifactId: decodeURIComponent(artifactId),
            ...(from === undefined ? {} : { range: { from: Number(from), to: Number(to) } }),
        });
        return parsed.success ? parsed.data : undefined;
    } catch {
        return undefined;
    }
}
const analyticsViewReadOptions = {
    range: analyticsViewInputFields.range,
    includeTrust: defineProtocolLiteral(true).optional(),
    pricing: DatabaseStatementAdmissionPricingV1ProtocolSchema.optional(),
};
export { artifactRevision as AnalyticsViewRevisionV1Schema };

export const AnalyticsViewTablePageV1Schema = defineProtocolObject({
    revision: artifactRevision,
    cursor: DatabaseContinuationV1Schema,
}, closed);

export const AnalyticsViewReadInputV1Schema = defineProtocolUnion([
    defineProtocolObject({ ...analyticsViewInputFields, ...analyticsViewReadOptions, page: AnalyticsViewTablePageV1Schema.optional() }, closed),
    defineProtocolObject({ definition: AnalyticsViewDefinitionInputV1Schema, ...analyticsViewReadOptions }, closed),
]);

export const AnalyticsViewSeriesInputV1Schema = defineProtocolObject({
    viewRef,
    range: AnalyticsViewRangeV1Schema,
    pricing: DatabaseStatementAdmissionPricingV1ProtocolSchema.optional(),
}, closed);
export type AnalyticsViewSeriesInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewSeriesInputV1Schema>;

export const AnalyticsViewReadAdmissionV1Schema = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('runnable'), requesterAccountId: id }, closed),
    defineProtocolObject({ kind: defineProtocolLiteral('view-only'), refusal: id }, closed),
]);
export type AnalyticsViewReadAdmissionV1 = ProtocolSchemaOutput<typeof AnalyticsViewReadAdmissionV1Schema>;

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
