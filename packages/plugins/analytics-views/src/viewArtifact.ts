import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    defineProtocolLiteral, defineProtocolObject, defineProtocolString,
} from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, type ArtifactDocumentV1Schema } from '@happier-dev/plugin-sdk/resources';
export { ANALYTICS_VIEW_ARTIFACT_KIND_V1 };

import {
    AnalyticsViewDefinitionInputV1Fields, AnalyticsViewTitleV1Schema, type SavedAnalyticsViewV1,
} from './viewContract.js';

const ViewArtifactBodyV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    source: AnalyticsViewDefinitionInputV1Fields.source,
    presentation: AnalyticsViewDefinitionInputV1Fields.presentation,
    parameters: AnalyticsViewDefinitionInputV1Fields.parameters,
    hostedDataViewId: defineProtocolString({ minLength: 1 }).optional(),
}, { policy: 'closed' });

type ArtifactFacts = Pick<SavedAnalyticsViewV1,
    'artifactId' | 'ownerAccountId' | 'access' | 'publicAudience' | 'sharedWithTeamScope' | 'revision'>;

type OpenedArtifact = ArtifactFacts & Pick<ReturnType<typeof ArtifactDocumentV1Schema.parse>, 'header' | 'body'>;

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
