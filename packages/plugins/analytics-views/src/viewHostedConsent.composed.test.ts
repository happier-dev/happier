import { describe, expect, it } from 'vitest';
import { SavedDatabaseQueryReadResultV1Schema, type SavedDatabaseQueryTrustStatusV1 } from '@happier-dev/database-protocol/v1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { defineAnalyticsViewsPlugin } from './defineAnalyticsViewsPlugin.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from './viewArtifact.js';
import {
    ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1, type AnalyticsViewHostedConsentInputV1,
} from './viewContract.js';
import type { HostedAnalyticsViewsTransport } from './viewStorage.js';

const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
const sourceRef = { ownerAccountId: 'query-owner', rowId: 'query', revision: 3 };
const viewOwner = 'view-owner';
const contentDigest = 'a'.repeat(64);
const connectionRef = { ownerAccountId: 'query-owner', connectionId: 'orders-db' };
const sql = 'SELECT ? AS status';
const parameterDefinitions = [{ name: 'status', defaultValue: { type: 'text', value: 'all' } }];
const definitionRead = { pluginId: DATABASE_PLUGIN_ID_V1, localId: 'fixture-definition' };
const originalBody = JSON.stringify({
    v: 1, source: { kind: 'database-query', savedQuery: sourceRef }, presentation: { kind: 'table' },
    parameters: [{ type: 'text', value: 'paid' }],
});

async function createConsentFixture(options: {
    loseFirstReply?: boolean;
    conflict?: boolean;
    expectedContentDigest?: string;
    omitSql?: boolean;
    hostedServiceUnavailable?: boolean;
    editor?: boolean;
    trustStatus?: SavedDatabaseQueryTrustStatusV1;
    surface?: 'ui' | 'agent';
} = {}) {
    let body = originalBody;
    let revision = { headerVersion: 1, bodyVersion: 1 };
    const effectOrder: string[] = [];
    const publishRequests: Array<AnalyticsViewHostedConsentInputV1 & { hostedDataViewId: string }> = [];
    const requester = options.editor ? 'team-editor' : viewOwner;
    const plugin = defineAnalyticsViewsPlugin(definitionRead, options.hostedServiceUnavailable ? undefined : {
        async invalidate() { throw new Error('Consent must not invalidate hosted data'); },
        async publish(input, definition, parameters, context) {
            expect(definition).toMatchObject({
                ...sourceRef, status: 'verified', sql, connectionRef, parameters: parameterDefinitions, contentDigest,
            });
            expect(parameters).toEqual([{ type: 'text', value: 'paid' }]);
            effectOrder.push('publish');
            expect(context.requesterAccount?.accountId).toBe(viewOwner);
            publishRequests.push(input);
            if (options.loseFirstReply && publishRequests.length === 1) {
                throw new PluginError({ code: 'analytics_view_hosted_publication_unavailable' });
            }
            return { id: input.hostedDataViewId, revision: 1 };
        },
    } satisfies HostedAnalyticsViewsTransport);
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const execute = async (action: string | typeof definitionRead, input: unknown): Promise<unknown> => {
        if (typeof action === 'object') {
            expect(action).toEqual(definitionRead);
            expect(input).toEqual(sourceRef);
            return SavedDatabaseQueryReadResultV1Schema.parse({
                ...sourceRef, queryId: 'orders', label: 'Recent orders', status: options.trustStatus ?? 'verified',
                visibility: 'shared', access: 'view', parameters: parameterDefinitions, connectionRef, contentDigest,
                ...(options.omitSql ? {} : { sql }),
            });
        }
        if (action === 'artifact.get') {
            return { artifact: {
                artifactId, revision, ownerAccountId: viewOwner,
                header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Recent orders' }, body,
                access: options.editor ? 'edit' : 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
            } };
        }
        if (action === 'artifact.update') {
            effectOrder.push('write');
            const update = ArtifactActionInputSchemasV1['artifact.update'].parse(input);
            expect(update.expectedRevision).toEqual(revision);
            if (options.conflict) throw new PluginError({ code: 'version_mismatch' });
            if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected the new view definition');
            body = update.body;
            revision = { headerVersion: revision.headerVersion + 1, bodyVersion: revision.bodyVersion + 1 };
            return { artifactId, revision };
        }
        throw new Error(`Unexpected fixture Action ${action}`);
    };
    const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
    return {
        effectOrder, publishRequests, readBody: () => JSON.parse(body), dispose: () => kit.dispose(),
        consent: (hostedDataViewId?: string) => kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.hostedConsent, {
            viewRef: { artifactId, revision }, sourceRef, contentDigest: options.expectedContentDigest ?? contentDigest,
            artifactAccess: { ownerAccountId: viewOwner, teamId: 'team' },
            ...(hostedDataViewId === undefined ? {} : { hostedDataViewId }),
        }, {
            requesterAccount: { accountId: requester },
            surface: options.surface ?? 'ui',
            ...(options.surface === 'agent' ? { agentCaller: true, sessionId: 'owner-agent-session' } : {}),
            services: { actions: {
                execute: execute as ActionsService['execute'],
                observe: unavailable,
                executeAdmittedTargetedOperation: unavailable,
                observeAdmittedTargetedOperation: unavailable,
                executeWithExecutionOrigin: unavailable,
                executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
            } },
        }),
    };
}

describe('hosted consent through the declared analytics view Action', () => {
    it('attaches the client id before publication and reuses it after a lost reply', async () => {
        const fixture = await createConsentFixture({ loseFirstReply: true });
        try {
            await expect(fixture.consent()).rejects.toMatchObject({ code: 'analytics_view_hosted_publication_unavailable' });
            const { hostedDataViewId } = fixture.readBody();
            expect(typeof hostedDataViewId).toBe('string');
            expect(fixture.readBody()).toEqual({ ...JSON.parse(originalBody), hostedDataViewId });
            await expect(fixture.consent(hostedDataViewId)).resolves.toMatchObject({ id: hostedDataViewId });
            expect(fixture.effectOrder).toEqual(['write', 'publish', 'publish']);
            expect(fixture.publishRequests).toEqual([1, 2].map(() => ({
                hostedDataViewId,
                viewRef: { artifactId, revision: { headerVersion: 2, bodyVersion: 2 } },
                sourceRef, contentDigest,
                artifactAccess: { ownerAccountId: viewOwner, teamId: 'team' },
            })));
        } finally {
            await fixture.dispose();
        }
    });

    it.each([{ trustStatus: 'draft', surface: 'ui' }, { trustStatus: 'deprecated', surface: 'agent' }] as const)(
        'refuses hosted consent for the exact $trustStatus revision on $surface',
        async ({ trustStatus, surface }) => {
            const fixture = await createConsentFixture({ trustStatus, surface });
            try {
                await expect(fixture.consent()).rejects.toMatchObject({
                    code: ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1, details: { status: trustStatus },
                });
                expect(fixture.readBody()).toEqual(JSON.parse(originalBody));
                expect(fixture.effectOrder).toEqual([]);
                expect(fixture.publishRequests).toEqual([]);
            } finally {
                await fixture.dispose();
            }
        },
    );

    it.each([
        { options: { conflict: true }, code: 'version_mismatch', effects: ['write'] },
        { options: { editor: true }, code: 'data_view_access_denied', effects: [] },
        { options: { expectedContentDigest: 'b'.repeat(64) }, code: 'data_view_revision_conflict', effects: [] },
        { options: { omitSql: true }, code: 'analytics_view_source_definition_unavailable', effects: [] },
        { options: { hostedServiceUnavailable: true }, code: 'analytics_view_hosted_publication_unavailable', effects: [] },
    ])('leaves the view and hosted owner unchanged on $code', async ({ options, code, effects }) => {
        const fixture = await createConsentFixture(options);
        try {
            await expect(fixture.consent()).rejects.toMatchObject({ code });
            expect(fixture.readBody()).toEqual(JSON.parse(originalBody));
            expect(fixture.effectOrder).toEqual(effects);
        } finally {
            await fixture.dispose();
        }
    });
});
