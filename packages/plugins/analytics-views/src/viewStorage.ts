import {
    bindSavedDatabaseQueryParametersV1, resolveAnalyticsViewHostedSourceV1, resolveHostedDatabaseViewDeliveryProjectionV1,
    type DatabaseConnectionSavedSecretReadResultV1Schema, type SavedDatabaseQueryReadResultV1, type SavedDatabaseQueryRefV1,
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
    encodeAnalyticsViewArtifact,
    openAnalyticsViewArtifact,
} from './viewArtifact.js';
import {
    ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1,
    type AnalyticsViewHostedConsentResultV1Schema,
    isDatabaseQueryAnalyticsViewV1,
    type AnalyticsViewDefinitionInputV1, type AnalyticsViewHostedConsentInputV1, type AnalyticsViewHostedTrustRefusalV1,
    type AnalyticsViewUpdateInputV1, type AnalyticsViewUpdateResultV1,
} from './viewContract.js';

type ViewStorageContext = Readonly<{
    services: Readonly<{ actions: Pick<ActionsService, 'execute'> }>;
    signal: AbortSignal;
}>;

export function createAnalyticsView(
    context: ViewStorageContext,
    definition: AnalyticsViewDefinitionInputV1,
) {
    return context.services.actions.execute('artifact.create', encodeAnalyticsViewArtifact(definition), { signal: context.signal });
}

export function listAnalyticsViews(context: ViewStorageContext, selection: Readonly<{
    audience?: 'received';
    sharedWithTeamId?: string;
    cursor?: string;
}>) {
    return context.services.actions.execute('artifact.list', { ...selection, kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1 }, { signal: context.signal });
}

export async function readAnalyticsView(
    context: ViewStorageContext,
    artifactId: string,
) {
    const result = await context.services.actions.execute('artifact.get', { artifactId }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new PluginError({ code: 'analytics_view_artifact_approval_required', details: result });
    }
    return openAnalyticsViewArtifact(result.artifact);
}

async function writeAnalyticsView(
    context: ViewStorageContext,
    artifactId: string,
    expectedRevision: ArtifactRevisionV1,
    definition: Parameters<typeof encodeAnalyticsViewArtifact>[0],
) {
    const updated = await context.services.actions.execute('artifact.update', {
        artifactId, expectedRevision, ...encodeAnalyticsViewArtifact(definition),
    }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(updated)) {
        throw new PluginError({ code: 'analytics_view_artifact_approval_required', details: updated });
    }
    return updated;
}

export async function updateAnalyticsView(
    context: PluginInvocationContext,
    input: AnalyticsViewUpdateInputV1,
): Promise<AnalyticsViewUpdateResultV1> {
    const { artifactId, expectedRevision, ...definition } = input;
    const current = await readAnalyticsView(context, artifactId);
    const parameters = definition.parameters ?? (definition.source.kind === 'database-query' ? current.parameters : undefined);
    const executableChanged = !pluginJsonValuesEqual(current.source, definition.source) ||
        !pluginJsonValuesEqual(current.parameters ?? [], parameters ?? []);
    const { hostedDataViewId } = current;
    // The Artifact owner invalidates the hosted row in the same transaction as the body write.
    const updated = await writeAnalyticsView(context, artifactId, expectedRevision, { ...definition, parameters, hostedDataViewId });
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
    const current = await readAnalyticsView(context, artifactId);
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
    const databaseView = isDatabaseQueryAnalyticsViewV1(current);
    const projection = databaseView ? resolveHostedDatabaseViewDeliveryProjectionV1(current, deliveryIntent) : {};
    const publication = source.kind === 'database_query'
        ? { source: await readHostedDatabaseQuerySource(context, source.savedQuery, current.parameters ?? [],
            queryReadAction, connectionReadAction, projection, brokerPublication?.credential), consent }
        : { source: (source.definition.operation === 'funnel' || deliveryIntent === 'digest'
            || (deliveryIntent === 'alert' && source.definition.operation === 'trend')) && !databaseView
            ? { ...source, definition: { ...source.definition, measure: current.presentation.measure } } : source,
            consent: { cloudMayReadSource: true,
                ...(consent.deliveryBinding === undefined ? {} : { deliveryBinding: consent.deliveryBinding }) } };

    const hostedDataViewId = current.hostedDataViewId ?? brokerPublication?.id ?? crypto.randomUUID();
    const isBoundPublication = (deliveryIntent === undefined) === (consent.deliveryBinding === undefined);
    // Keep the publication identity stable if Home accepts the View and its response is lost.
    const viewRef = current.hostedDataViewId === undefined && isBoundPublication
        ? await writeAnalyticsView(context, artifactId, revision, { ...current, hostedDataViewId })
        : input.viewRef;
    const result = await context.services.actions.execute('dataViews.hosted.publish', {
        id: hostedDataViewId, viewArtifactId: artifactId, viewRevision: viewRef.revision.bodyVersion,
        consent: publication.consent,
        ...(termsAcceptance === undefined ? {} : { termsAcceptance }),
        ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
        sourceJson: JSON.stringify(publication.source),
    }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required', details: result });
    if (!result.ok) throw new PluginError({ code: result.code });
    if (brokerPublication && (result.id !== hostedDataViewId || result.revision !== viewRef.revision.bodyVersion)) {
        throw new PluginError({ code: 'data_view_revision_conflict' });
    }
    return { id: result.id, revision: result.revision,
        ...(brokerPublication && publication.source.kind === 'database_query' ? { brokerSource: publication.source } : {}) };
}

type HostedDatabaseQuerySource = NonNullable<ProtocolSchemaOutput<typeof AnalyticsViewHostedConsentResultV1Schema>['brokerSource']>;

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
