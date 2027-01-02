import { replaceAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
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

    it('projects outer additions while retaining the admitted Artifact authority', () => {
        const artifact = openedArtifact();
        const body = { ...JSON.parse(artifact.body), caption: 'Orders', ownerAccountId: 'supplied-owner', trustStatus: 'verified' };
        expect(openAnalyticsViewArtifact({ ...artifact, body: JSON.stringify(body) })).toEqual(openAnalyticsViewArtifact(artifact));
    });

    it('carries a later field on the same View and clears removed parameters', () => {
        const previous = encodeAnalyticsViewArtifact({ ...definition, parameters: [{ type: 'text', value: 'paid' }] });
        const extended = JSON.stringify({ ...JSON.parse(previous.body), caption: 'Orders' });
        expect(JSON.parse(replaceAnalyticsViewArtifact(extended, definition).body))
            .toEqual({ ...JSON.parse(openedArtifact().body), caption: 'Orders' });
        expect(JSON.parse(encodeAnalyticsViewArtifact(definition).body)).not.toHaveProperty('caption');
    });

    it('keeps an exact analytics filter when projecting a stored View', () => {
        const artifact = openedArtifact();
        const filter = { kind: 'service', operator: 'is', value: 'shop' };
        const content = (filters: unknown[]) => ({ v: 1, caption: 'Visits',
            source: { kind: 'product-analytics', query: { operation: 'trend', input: {
                serverId: 'home', environmentId: 'prod', since: 0, until: 7_200_000, bucketMs: 3_600_000, filters,
            } } }, presentation: { kind: 'chart', measure: 'events' },
        });
        expect(openAnalyticsViewArtifact({ ...artifact, body: JSON.stringify(content([filter])) }))
            .toMatchObject({ source: { query: { input: { filters: [filter] } } } });
        expect(() => openAnalyticsViewArtifact({ ...artifact, body: JSON.stringify(content([{ ...filter, future: true }])) }))
            .toThrow(expect.objectContaining({ code: 'analytics_view_invalid' }));
    });

    it('refuses other document kinds, versions and changes to an exact source reference', () => {
        const artifact = openedArtifact();
        expect(() => openAnalyticsViewArtifact({ ...artifact, header: { ...artifact.header, kind: 'another-document' } }))
            .toThrow(expect.objectContaining({ code: 'analytics_view_not_found' }));
        for (const body of [
            { ...JSON.parse(artifact.body), v: 2 },
            { ...JSON.parse(artifact.body), source: { ...definition.source,
                savedQuery: { ...definition.source.savedQuery, extra: true } } },
            { ...JSON.parse(artifact.body), source: 'unrecognized-reference' },
        ]) {
            expect(() => openAnalyticsViewArtifact({ ...artifact, body: JSON.stringify(body) }))
                .toThrow(expect.objectContaining({ code: 'analytics_view_invalid' }));
        }
    });
});
