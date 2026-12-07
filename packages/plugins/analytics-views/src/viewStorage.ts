import {
    SavedDatabaseQueryReadResultV1Schema, type SavedDatabaseQueryReadResultV1, type SavedDatabaseQueryRefV1,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { isPluginActionApprovalRequestCreated, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    ANALYTICS_VIEW_ARTIFACT_KIND_V1,
    encodeAnalyticsViewArtifact,
    openAnalyticsViewArtifact,
} from './viewArtifact.js';
import {
    ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1,
    type AnalyticsViewDefinitionInputV1, type AnalyticsViewHostedConsentInputV1, type AnalyticsViewHostedTrustRefusalV1,
    type AnalyticsViewUpdateInputV1, type AnalyticsViewUpdateResultV1, type SavedAnalyticsViewV1,
} from './viewContract.js';

type HostedConsentPublication = AnalyticsViewHostedConsentInputV1 & { hostedDataViewId: string };

export type HostedAnalyticsViewsTransport = Readonly<{
    invalidate(input: Readonly<{ hostedDataViewId: string; viewRevision: number }>, context: PluginInvocationContext): Promise<void>;
    publish(
        input: HostedConsentPublication,
        definition: SavedDatabaseQueryReadResultV1 & Readonly<{ sql: string }>,
        parameters: NonNullable<SavedAnalyticsViewV1['parameters']>,
        context: PluginInvocationContext,
    ): Promise<Readonly<{ id: string; revision: number }>>;
}>;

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
    hosted?: HostedAnalyticsViewsTransport,
): Promise<AnalyticsViewUpdateResultV1> {
    const { artifactId, expectedRevision, ...definition } = input;
    const current = await readAnalyticsView(context, artifactId);
    const parameters = definition.parameters ?? current.parameters;
    const executableChanged = !pluginJsonValuesEqual(current.source, definition.source) ||
        !pluginJsonValuesEqual(current.parameters ?? [], parameters ?? []);
    const { hostedDataViewId } = current;
    if (executableChanged && hostedDataViewId !== undefined) {
        // An already stale edit must not stop the hosted copy. The Artifact writer still owns CAS.
        if (!pluginJsonValuesEqual(current.revision, expectedRevision)) {
            throw new PluginError({ code: 'version_mismatch' });
        }
        if (!hosted) throw new PluginError({ code: 'analytics_view_hosted_invalidation_unavailable' });
        try {
            await hosted.invalidate({ hostedDataViewId, viewRevision: expectedRevision.bodyVersion + 1 }, context);
        } catch (error) {
            // A linked id is persisted before initial hosted publication can create its row.
            if (!(error instanceof PluginError) || error.code !== 'data_view_not_found') throw error;
        }
    }
    const updated = await writeAnalyticsView(context, artifactId, expectedRevision, { ...definition, parameters, hostedDataViewId });
    return { ...updated, executableChanged };
}

export async function consentToHostedAnalyticsView(
    context: PluginInvocationContext,
    input: AnalyticsViewHostedConsentInputV1,
    queryReadAction: PluginContributionRef,
    hosted?: HostedAnalyticsViewsTransport,
) {
    const { artifactId, revision } = input.viewRef;
    const current = await readAnalyticsView(context, artifactId);
    if (current.access !== 'owner' || current.ownerAccountId !== input.artifactAccess.ownerAccountId) {
        throw new PluginError({ code: 'data_view_access_denied' });
    }
    if (!pluginJsonValuesEqual(current.revision, revision)) {
        throw new PluginError({ code: 'version_mismatch' });
    }
    if (!pluginJsonValuesEqual(current.source.savedQuery, input.sourceRef) ||
        (input.hostedDataViewId !== undefined && input.hostedDataViewId !== current.hostedDataViewId)) {
        throw new PluginError({ code: 'data_view_revision_conflict' });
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
    if (definition.contentDigest !== input.contentDigest) {
        throw new PluginError({ code: 'data_view_revision_conflict' });
    }
    const { sql } = definition;
    if (sql === undefined) {
        throw new PluginError({ code: 'analytics_view_source_definition_unavailable' });
    }
    if (!hosted) throw new PluginError({ code: 'analytics_view_hosted_publication_unavailable' });
    const hostedDataViewId = current.hostedDataViewId ?? crypto.randomUUID();
    const viewRef = current.hostedDataViewId === undefined
        ? await writeAnalyticsView(context, artifactId, revision, { ...current, hostedDataViewId })
        : input.viewRef;
    return hosted.publish({ ...input, viewRef, hostedDataViewId }, { ...definition, sql }, current.parameters ?? [], context);
}
