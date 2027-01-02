import {
    replaceAnalyticsViewArtifact, bindSavedDatabaseQueryParametersV1, resolveAnalyticsViewAlertSeriesV1, resolveAnalyticsViewHostedSourceV1,
    resolveHostedDatabaseViewDeliveryProjectionV1,
    resolveHostedProductAnalyticsViewDeliveryProjectionV1,
    type AnalyticsViewHostedDatabaseSourceV1Schema, type DatabaseConnectionSavedSecretReadResultV1Schema,
    type SavedDatabaseQueryReadResultV1, type SavedDatabaseQueryRefV1,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { DatabaseValueV1 } from '@happier-dev/plugin-sdk/database';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { parseSavedSecretRefV1, pluginJsonValuesEqual, type ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import {
    isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1,
    type ActionsService, type PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    ANALYTICS_VIEW_ARTIFACT_KIND_V1,
    openAnalyticsViewArtifact,
} from './viewArtifact.js';
import {
    ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1,
    isDatabaseQueryAnalyticsViewV1,
    type AnalyticsViewHostedConsentInputV1, type AnalyticsViewHostedTrustRefusalV1,
    type AnalyticsViewUpdateInputV1, type AnalyticsViewUpdateResultV1,
} from './viewContract.js';

type ViewStorageContext = Readonly<{
    services: Readonly<{ actions: Pick<ActionsService, 'execute'> }>;
    signal: AbortSignal;
    caller?: PluginInvocationContext['caller'];
    requesterAccount?: Readonly<{ accountId?: string }>;
}>;

type AnalyticsViewRead = ReturnType<typeof openAnalyticsViewArtifact>;
type AnalyticsViewRecord = Readonly<{ view: AnalyticsViewRead; body: string }>;
const inFlightAnalyticsViewReads = new Map<string, Readonly<{ signal: AbortSignal; pending: Promise<AnalyticsViewRecord> }>>();

function analyticsViewReadScopeKey(context: ViewStorageContext, artifactId: string): string | null {
    const accountId = context.requesterAccount?.accountId
        ?? (context.caller && 'accountId' in context.caller && typeof context.caller.accountId === 'string'
            ? context.caller.accountId : undefined);
    return accountId ? `${accountId}\0${artifactId}` : null;
}

export function listAnalyticsViews(context: ViewStorageContext, selection: Readonly<{
    audience?: 'received';
    sharedWithTeamId?: string;
    cursor?: string;
}>) {
    return context.services.actions.execute('artifact.list', { ...selection, kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1 }, { signal: context.signal });
}

export async function readPinnedAnalyticsView(
    context: ViewStorageContext, viewRef: { artifactId: string; revision: AnalyticsViewRead['revision'] },
) {
    return (await readPinnedAnalyticsViewRecord(context, viewRef)).view;
}

async function readPinnedAnalyticsViewRecord(
    context: ViewStorageContext, viewRef: { artifactId: string; revision: AnalyticsViewRead['revision'] },
): Promise<AnalyticsViewRecord> {
    const record = await readAnalyticsViewRecord(context, viewRef.artifactId);
    if (!pluginJsonValuesEqual(record.view.revision, viewRef.revision)) throw new PluginError({ code: 'version_mismatch' });
    return record;
}

export async function readAnalyticsView(context: ViewStorageContext, artifactId: string): Promise<AnalyticsViewRead> {
    return (await readAnalyticsViewRecord(context, artifactId)).view;
}

async function readAnalyticsViewRecord(context: ViewStorageContext, artifactId: string): Promise<AnalyticsViewRecord> {
    const scopeKey = analyticsViewReadScopeKey(context, artifactId);
    const existing = scopeKey ? inFlightAnalyticsViewReads.get(scopeKey) : undefined;
    if (existing && !existing.signal.aborted) {
        try {
            return await existing.pending;
        } catch (error) {
            // The surface that asked first closed; this one still wants the View.
            if (existing.signal.aborted && !context.signal.aborted) return readAnalyticsViewRecord(context, artifactId);
            throw error;
        }
    }
    const pending = (async () => {
        const result = await context.services.actions.execute('artifact.get', { artifactId }, { signal: context.signal });
        if (isPluginActionApprovalRequestCreated(result)) {
            throw new PluginError({ code: 'analytics_view_artifact_approval_required', details: result });
        }
        const view = openAnalyticsViewArtifact(result.artifact);
        const body = result.artifact?.body;
        if (typeof body !== 'string') throw new PluginError({ code: 'analytics_view_invalid' });
        return { view, body };
    })();
    if (!scopeKey) return pending;
    inFlightAnalyticsViewReads.set(scopeKey, { signal: context.signal, pending });
    try {
        return await pending;
    } finally {
        if (inFlightAnalyticsViewReads.get(scopeKey)?.pending === pending) {
            inFlightAnalyticsViewReads.delete(scopeKey);
        }
    }
}

async function writeAnalyticsView(
    context: ViewStorageContext,
    artifactId: string,
    expectedRevision: ArtifactRevisionV1,
    previous: string,
    definition: Parameters<typeof replaceAnalyticsViewArtifact>[1],
) {
    const updated = await context.services.actions.execute('artifact.update', {
        artifactId, expectedRevision, ...replaceAnalyticsViewArtifact(previous, definition),
    }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(updated)) {
        throw new PluginError({ code: 'analytics_view_artifact_approval_required', details: updated });
    }
    return updated;
}

async function inheritRepinnedViewParameters(
    context: ViewStorageContext,
    queryReadAction: PluginContributionRef,
    previous: SavedDatabaseQueryRefV1,
    target: SavedDatabaseQueryRefV1,
    values: readonly DatabaseValueV1[],
): Promise<DatabaseValueV1[]> {
    const result = await context.services.actions.execute(queryReadAction,
        { chartParametersFrom: previous, chartParametersTo: target }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new PluginError({ code: 'analytics_view_source_approval_required', details: result });
    }
    const { chartParameterSources, parameters } = result as SavedDatabaseQueryReadResultV1;
    if (parameters.length > 0 && chartParameterSources === undefined) {
        throw new PluginError({ code: 'database_saved_query_parameter_missing' });
    }
    const inherited = parameters.map((_, index) => {
        const previousIndex = chartParameterSources?.[index];
        return previousIndex == null ? undefined : values[previousIndex];
    });
    const lastOverride = inherited.reduce((last, value, index) => value === undefined ? last : index, -1);
    return parameters.map(({ defaultValue }, index) => {
        const value = inherited[index] ?? defaultValue;
        if (value === undefined) throw new PluginError({ code: 'database_saved_query_parameter_missing' });
        return value;
    }).slice(0, lastOverride + 1);
}

export async function updateAnalyticsView(
    context: PluginInvocationContext,
    input: AnalyticsViewUpdateInputV1,
    queryReadAction: PluginContributionRef,
): Promise<AnalyticsViewUpdateResultV1> {
    const { artifactId, expectedRevision, ...definition } = input;
    const { view: current, body } = await readPinnedAnalyticsViewRecord(context, { artifactId, revision: expectedRevision });
    const sourceChanged = !pluginJsonValuesEqual(current.source, definition.source);
    let parameters = definition.parameters;
    if (parameters === undefined && current.source.kind === 'database-query' && definition.source.kind === 'database-query') {
        parameters = sourceChanged && current.parameters?.length
            ? await inheritRepinnedViewParameters(context, queryReadAction, current.source.savedQuery, definition.source.savedQuery, current.parameters)
            : current.parameters;
    }
    const executableChanged = sourceChanged ||
        !pluginJsonValuesEqual(current.parameters ?? [], parameters ?? []);
    const { hostedDataViewId } = current;
    // The Artifact owner invalidates the hosted row in the same transaction as the body write.
    const updated = await writeAnalyticsView(context, artifactId, expectedRevision, body, { ...definition, parameters, hostedDataViewId });
    return { ...updated, executableChanged };
}

export async function consentToHostedAnalyticsView(
    context: PluginInvocationContext,
    input: AnalyticsViewHostedConsentInputV1,
    queryReadAction: PluginContributionRef,
    connectionReadAction: PluginContributionRef,
) {
    const { artifactId, revision } = input.viewRef;
    const { consent, termsAcceptance, deliveryIntent, brokerPublication } = input;
    if (!consent.cloudMayReadSource) {
        throw new PluginError({ code: 'data_view_consent_required' });
    }
    const { view: current, body } = await readAnalyticsViewRecord(context, artifactId);
    if (current.access !== 'owner') {
        throw new PluginError({ code: 'data_view_access_denied' });
    }
    if (!pluginJsonValuesEqual(current.revision, revision)) {
        throw new PluginError({ code: 'version_mismatch' });
    }
    const source = resolveAnalyticsViewHostedSourceV1(current.source);
    if (source.kind === 'machine_only') throw new PluginError({ code: source.code });
    if (brokerPublication && ((source.kind === 'database_query') !== (brokerPublication.credential !== undefined)
        || (current.hostedDataViewId !== undefined && current.hostedDataViewId !== brokerPublication.id))) {
        throw new PluginError({ code: 'data_view_invalid_request' });
    }
    if (source.kind === 'database_query' && !consent.cloudMayReadDatabaseLogin) {
        throw new PluginError({ code: 'data_view_consent_required' });
    }
    if (deliveryIntent === 'alert') {
        const series = resolveAnalyticsViewAlertSeriesV1(current);
        if (!series.ok) throw new PluginError({ code: series.code });
    }
    const databaseView = isDatabaseQueryAnalyticsViewV1(current);
    const projection = databaseView ? resolveHostedDatabaseViewDeliveryProjectionV1(current, deliveryIntent) : {};
    const publication = source.kind === 'database_query'
        ? { source: await readHostedDatabaseQuerySource(context, source.savedQuery, current.parameters ?? [],
            queryReadAction, connectionReadAction, projection, brokerPublication?.credential), consent }
        : { source: databaseView ? source : { ...source,
            definition: { ...source.definition, ...resolveHostedProductAnalyticsViewDeliveryProjectionV1(current, deliveryIntent) } },
            consent: { cloudMayReadSource: true,
                ...(consent.deliveryBinding === undefined ? {} : { deliveryBinding: consent.deliveryBinding }) } };

    const hostedDataViewId = current.hostedDataViewId ?? brokerPublication?.id ?? crypto.randomUUID();
    const isBoundPublication = (deliveryIntent === undefined) === (consent.deliveryBinding === undefined);
    // Keep the publication identity stable if Home accepts the View and its response is lost.
    const viewRef = current.hostedDataViewId === undefined && isBoundPublication
        ? await writeAnalyticsView(context, artifactId, revision, body, { ...current, hostedDataViewId })
        : input.viewRef;
    return { publication: {
        id: hostedDataViewId, viewArtifactId: artifactId, viewRevision: viewRef.revision.bodyVersion,
        consent: publication.consent,
        ...(termsAcceptance === undefined ? {} : { termsAcceptance }),
        ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
        sourceJson: JSON.stringify(publication.source),
    } };
}

type HostedDatabaseQuerySource = ProtocolSchemaOutput<typeof AnalyticsViewHostedDatabaseSourceV1Schema>;

async function readHostedDatabaseQuerySource(
    context: ViewStorageContext,
    savedQuery: SavedDatabaseQueryRefV1,
    parameters: readonly DatabaseValueV1[],
    queryReadAction: PluginContributionRef,
    connectionReadAction: PluginContributionRef,
    projection: Pick<HostedDatabaseQuerySource['definition'], 'series' | 'reportTable'>,
    brokerCredential: NonNullable<AnalyticsViewHostedConsentInputV1['brokerPublication']>['credential'],
) {
    const { actions } = context.services;
    const options = { signal: context.signal };
    const queryResult = await actions.execute(queryReadAction, savedQuery, options);
    if (isPluginActionApprovalRequestCreated(queryResult)) {
        throw new PluginError({ code: 'analytics_view_source_approval_required', details: queryResult });
    }
    // The Workbench Actions validate their declared results before the service returns them.
    const definition = queryResult as SavedDatabaseQueryReadResultV1;
    if (definition.status !== 'verified') {
        throw new PluginError({
            code: ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1, details: { status: definition.status },
        } satisfies AnalyticsViewHostedTrustRefusalV1);
    }
    const { sql } = definition;
    if (sql === undefined) {
        throw new PluginError({ code: 'analytics_view_source_definition_unavailable' });
    }
    const { connectionRef, statement } = bindSavedDatabaseQueryParametersV1(
        { parameters },
        { connectionRef: definition.connectionRef, parameters: definition.parameters, sql },
    );
    const referencedConnection = await actions.execute(connectionReadAction, connectionRef, options);
    if (isPluginActionApprovalRequestCreated(referencedConnection)) {
        throw new PluginError({ code: 'approval_required', details: referencedConnection });
    }
    const connection = referencedConnection as ProtocolSchemaOutput<typeof DatabaseConnectionSavedSecretReadResultV1Schema>;
    const { engine } = connection;
    if (engine !== 'postgresql' && engine !== 'mysql') throw new PluginError({ code: 'data_view_invalid_request' });
    const executable: Omit<HostedDatabaseQuerySource, 'credentialResourceId' | 'credentialRevision'> = {
        kind: 'database_query', savedQuery, contentDigest: definition.contentDigest,
        engine, definition: { statement, connectionRef, parameters: definition.parameters, ...projection },
    };
    if (brokerCredential) return { ...executable, credentialResourceId: brokerCredential.resourceId, credentialRevision: brokerCredential.revision };

    const { secretId, sharedSecretRef } = connection;
    const reference = sharedSecretRef === undefined ? undefined : parseSavedSecretRefV1(sharedSecretRef);
    const resourceId = reference?.kind === 'shared_resource' ? reference.resourceId : secretId;
    if (resourceId === undefined) throw new PluginError({ code: 'data_view_access_denied' });
    const request = parsePluginHostActionInvocation(SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1, { purpose: 'data_view_query', resourceId });
    const eligibility = await actions.execute(request.actionId, request.input, options);
    if (isPluginActionApprovalRequestCreated(eligibility)) {
        throw new PluginError({ code: 'approval_required', details: eligibility });
    }
    // The exact selector returns one eligible pin or the Saved Secret owner's typed refusal.
    const { resources } = eligibility as PluginActionResultById[typeof SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1];
    const credential = resources[0]!;

    return { ...executable, credentialResourceId: credential.resourceId, credentialRevision: credential.revision };
}
