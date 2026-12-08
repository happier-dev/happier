import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { describe, expect, it } from 'vitest';
import { AnalyticsViewHostedConsentInputV1Schema, AnalyticsViewUpdateInputV1Schema, AnalyticsViewUpdateResultV1Schema } from './index.js';

const revision = { headerVersion: 3, bodyVersion: 2 };
const input = {
    artifactId: 'view', expectedRevision: revision, title: 'Release activity',
    source: { kind: 'database-query', savedQuery: { ownerAccountId: 'owner', rowId: 'query', revision: 1 } },
    presentation: { kind: 'table' },
};

describe('the public Analytics View update contract', () => {
    it('admits an exact saved-query revision without admitting caller-supplied trust or hosted ownership', () => {
        expect(AnalyticsViewUpdateInputV1Schema.jsonSchema.properties?.expectedRevision).toMatchObject({ type: 'object' });
        expect(AnalyticsViewUpdateInputV1Schema.safeParse(input).success).toBe(true);
        expect(AnalyticsViewUpdateInputV1Schema.safeParse({ ...input, hostedDataViewId: 'other' }).success).toBe(false);
        expect(AnalyticsViewUpdateInputV1Schema.safeParse({ ...input, source: { ...input.source, trustStatus: 'verified' } }).success).toBe(false);
        expect(AnalyticsViewUpdateInputV1Schema.safeParse({ ...input, expectedRevision: { ...revision, bodyVersion: 0 } }).success).toBe(false);
    });

    it('uses the Artifact revision owner’s admission bounds in both the edit and its receipt', () => {
        const revisions = [
            revision,
            { headerVersion: 1, bodyVersion: Number.MAX_SAFE_INTEGER },
            { headerVersion: 0, bodyVersion: 2 },
            { headerVersion: 3, bodyVersion: 2.5 },
            { headerVersion: 3, bodyVersion: Number.MAX_SAFE_INTEGER + 1 },
            { headerVersion: 3, bodyVersion: 2, id: 'foreign-field' },
            { headerVersion: 3 },
        ];
        for (const candidate of revisions) {
            const admitted = ArtifactRevisionV1Schema.safeParse(candidate).success;
            expect(AnalyticsViewUpdateInputV1Schema.safeParse({ ...input, expectedRevision: candidate }).success).toBe(admitted);
            expect(AnalyticsViewUpdateResultV1Schema.safeParse({ artifactId: 'view', revision: candidate, executableChanged: false }).success).toBe(admitted);
        }
    });

    it('requires the written revision and explicit executable-change fact', () => {
        expect(AnalyticsViewUpdateResultV1Schema.jsonSchema.required).toContain('executableChanged');
        expect(AnalyticsViewUpdateResultV1Schema.parse({ artifactId: 'view', revision, executableChanged: false })).toEqual({
            artifactId: 'view', revision, executableChanged: false,
        });
        expect(AnalyticsViewUpdateResultV1Schema.safeParse({ artifactId: 'view', revision }).success).toBe(false);
        expect(AnalyticsViewUpdateResultV1Schema.safeParse({ artifactId: 'view', executableChanged: true }).success).toBe(false);
    });
});

describe('the public Analytics View hosted consent contract', () => {
    it('admits the same explicit assertion for opt-in and renewal', () => {
        const assertion = {
            viewRef: { artifactId: 'view', revision },
            sourceRef: input.source.savedQuery,
            contentDigest: 'database-definition-digest',
            artifactAccess: { ownerAccountId: 'owner', teamId: 'team' },
        };
        expect(AnalyticsViewHostedConsentInputV1Schema.parse(assertion)).toEqual(assertion);
        expect(AnalyticsViewHostedConsentInputV1Schema.safeParse({ ...assertion, hostedDataViewId: 'hosted-view' }).success).toBe(true);
        expect(AnalyticsViewHostedConsentInputV1Schema.safeParse({ ...assertion, contentDigest: '' }).success).toBe(false);
        expect(AnalyticsViewHostedConsentInputV1Schema.safeParse({ ...assertion, sql: 'SELECT 1' }).success).toBe(false);
    });
});
