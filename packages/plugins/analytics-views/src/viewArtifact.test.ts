import { describe, expect, it } from 'vitest';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, encodeAnalyticsViewArtifact, openAnalyticsViewArtifact } from './viewArtifact.js';

const definition = {
    title: 'Recent orders',
    source: { kind: 'database-query', savedQuery: { ownerAccountId: 'query-owner', rowId: 'query', revision: 3 } },
    presentation: { kind: 'table' },
} as const;

function openedArtifact() {
    return {
        artifactId: '11111111-1111-4111-8111-111111111111',
        ownerAccountId: 'view-owner',
        revision: { headerVersion: 4, bodyVersion: 2 },
        access: 'view' as const,
        publicAudience: 'none' as const,
        ...encodeAnalyticsViewArtifact(definition),
    };
}

describe('saved analytics view Artifact', () => {
    it('reopens the exact query revision and takes ownership, visibility and revision from the admitted Artifact', () => {
        const artifact = openedArtifact();
        expect(artifact.header).toEqual({ kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: definition.title });
        expect(JSON.parse(artifact.body)).toEqual({ v: 1, source: definition.source, presentation: definition.presentation });
        expect(openAnalyticsViewArtifact(artifact)).toEqual({
            v: 1, ...definition, artifactId: artifact.artifactId, revision: artifact.revision,
            ownerAccountId: 'view-owner', access: 'view', publicAudience: 'none',
        });
    });

    it('refuses other document kinds, unexpected authority fields, and source references the parser rejects', () => {
        const artifact = openedArtifact();
        expect(() => openAnalyticsViewArtifact({ ...artifact, header: { ...artifact.header, kind: 'another-document' } }))
            .toThrow(expect.objectContaining({ code: 'analytics_view_not_found' }));
        for (const body of [
            { ...JSON.parse(artifact.body), ownerAccountId: 'supplied-owner' },
            { ...JSON.parse(artifact.body), trustStatus: 'verified' },
            { ...JSON.parse(artifact.body), source: 'unrecognized-reference' },
        ]) {
            expect(() => openAnalyticsViewArtifact({ ...artifact, body: JSON.stringify(body) }))
                .toThrow(expect.objectContaining({ code: 'analytics_view_invalid' }));
        }
    });
});
