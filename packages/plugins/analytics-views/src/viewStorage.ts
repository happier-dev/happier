import {
    bindSavedDatabaseQueryParametersV1, DatabaseConnectionSavedSecretReadResultV1Schema, SavedDatabaseQueryReadResultV1Schema,
    type SavedDatabaseQueryRefV1,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { parseSavedSecretRefV1, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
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

export async function readAnalyticsViewSourceDefinition(
    context: ViewStorageContext,
    action: PluginContributionRef,
    reference: SavedDatabaseQueryRefV1,
) {
    const result = await context.services.actions.execute(action, reference, { signal: context.signal });
    return isPluginActionApprovalRequestCreated(result) ? result : SavedDatabaseQueryReadResultV1Schema.parse(result);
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
    const { consent, termsAcceptance, deliveryIntent } = input;
    if (!consent.cloudMayReadSource || !consent.cloudMayReadDatabaseLogin) {
        throw new PluginError({ code: 'data_view_consent_required' });
    }
    const current = await readAnalyticsView(context, artifactId);
    if (current.access !== 'owner') {
        throw new PluginError({ code: 'data_view_access_denied' });
    }
    if (!pluginJsonValuesEqual(current.revision, revision)) {
        throw new PluginError({ code: 'version_mismatch' });
    }
    if (current.source.kind !== 'database-query') {
        throw new PluginError({ code: 'data_view_invalid_request' });
    }
    const definition = await readAnalyticsViewSourceDefinition(context, queryReadAction, current.source.savedQuery);
    if (isPluginActionApprovalRequestCreated(definition)) {
        throw new PluginError({ code: 'analytics_view_source_approval_required', details: definition });
    }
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
        { parameters: current.parameters ?? [] }, { ...definition, sql },
    );
    const { actions } = context.services;
    const options = { signal: context.signal };
    const referencedConnection = await actions.execute(connectionReadAction, connectionRef, options);
    if (isPluginActionApprovalRequestCreated(referencedConnection)) {
        throw new PluginError({ code: 'approval_required', details: referencedConnection });
    }
    const { engine, secretId, sharedSecretRef } = DatabaseConnectionSavedSecretReadResultV1Schema.parse(referencedConnection);
    if (engine !== 'postgresql' && engine !== 'mysql') throw new PluginError({ code: 'data_view_invalid_request' });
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

    const hostedDataViewId = current.hostedDataViewId ?? crypto.randomUUID();
    // Delivery requests go to Home's existing refusal before any View link is written.
    const viewRef = current.hostedDataViewId === undefined && deliveryIntent === undefined
        ? await writeAnalyticsView(context, artifactId, revision, { ...current, hostedDataViewId })
        : input.viewRef;
    const series = deliveryIntent === 'alert' && current.presentation.kind === 'table' ? current.presentation.series : undefined;
    const publication = {
        id: hostedDataViewId, viewArtifactId: artifactId, viewRevision: viewRef.revision.bodyVersion,
        consent,
        ...(termsAcceptance === undefined ? {} : { termsAcceptance }),
        ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
        sourceJson: JSON.stringify({
            kind: 'database_query', savedQuery: current.source.savedQuery, contentDigest: definition.contentDigest,
            engine, credentialResourceId: credential.resourceId, credentialRevision: credential.revision,
            definition: { statement, connectionRef, parameters: definition.parameters, ...(series ? { series } : {}) },
        }),
    };
    const result = await actions.execute('dataViews.hosted.publish', publication, options);
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required', details: result });
    if (!result.ok) throw new PluginError({ code: result.code });
    return { id: result.id, revision: result.revision };
}
