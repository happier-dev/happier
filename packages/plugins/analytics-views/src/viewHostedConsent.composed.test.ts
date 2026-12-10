import { describe, expect, it } from 'vitest';
import {
    DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1, SAVED_DATABASE_QUERY_READ_ACTION_V1,
    SavedDatabaseQueryReadResultV1Schema, type SavedDatabaseQueryTrustStatusV1,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/plugin-sdk/protocol';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { HostedDataViewPublishInputV1Schema, type HostedDataViewPublishInputV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { plugin } from './manifest.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from './viewArtifact.js';
import {
    ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1, AnalyticsViewHostedConsentInputV1Schema,
    type AnalyticsViewHostedConsentInputV1,
} from './viewContract.js';

const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
const sourceRef = { ownerAccountId: 'query-owner', rowId: 'query', revision: 3 };
const viewOwner = 'view-owner';
const contentDigest = 'a'.repeat(64);
const connectionRef = { ownerAccountId: viewOwner, connectionId: 'orders-db' };
const sql = 'SELECT ? AS status';
const parameterDefinitions = [{ name: 'status', defaultValue: { type: 'text', value: 'all' } }];
const login = { resourceId: 'orders-login', revision: 7, displayName: 'Orders', source: 'standalone' };
const consent = { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true };
const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
const originalBody = JSON.stringify({
    v: 1, source: { kind: 'database-query', savedQuery: sourceRef }, presentation: { kind: 'table' },
    parameters: [{ type: 'text', value: 'paid' }],
});

async function createConsentFixture(options: {
    loseFirstReply?: boolean;
    conflict?: boolean;
    omitSql?: boolean;
    editor?: boolean;
    trustStatus?: SavedDatabaseQueryTrustStatusV1;
    noConsent?: boolean;
    termsRequired?: boolean;
    loginUnavailable?: boolean;
    engine?: string;
    series?: { periodColumn: string; measureColumn: string; granularity: 'day' };
} = {}) {
    let body = options.series ? JSON.stringify({
        ...JSON.parse(originalBody), presentation: { kind: 'table', series: options.series },
    }) : originalBody;
    let revision = { headerVersion: 1, bodyVersion: 1 };
    const effectOrder: string[] = [];
    const publishRequests: HostedDataViewPublishInputV1[] = [];
    const requester = options.editor ? 'team-editor' : viewOwner;
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const execute = async (action: string | PluginContributionRef, input: unknown): Promise<unknown> => {
        if (typeof action === 'object') {
            if (action.localId === DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1.localId) {
                expect(action).toEqual(DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1);
                expect(input).toEqual(connectionRef);
                return { engine: options.engine ?? 'postgresql', secretId: login.resourceId };
            }
            expect(action).toEqual(SAVED_DATABASE_QUERY_READ_ACTION_V1);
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
        if (action === SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1) {
            expect(input).toEqual({ purpose: 'data_view_query', resourceId: login.resourceId });
            if (options.loginUnavailable) throw new PluginError({ code: 'secret_requires_home_managed_storage' });
            return { resources: [login] };
        }
        if (action === 'dataViews.hosted.publish') {
            expect(requester).toBe(viewOwner);
            const request = HostedDataViewPublishInputV1Schema.parse(input);
            publishRequests.push(request);
            effectOrder.push('publish');
            if (request.deliveryIntent) return { ok: false, code: 'needs_machine_or_cloud_delivery_consent' };
            if (options.termsRequired && !request.termsAcceptance) return { ok: false, code: 'terms_acceptance_required' };
            if (options.loseFirstReply && publishRequests.length === 1) throw new PluginError({ code: 'transport_unavailable' });
            return { ok: true, id: request.id, revision: request.viewRevision };
        }
        throw new Error(`Unexpected fixture Action ${action}`);
    };
    const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
    return {
        effectOrder, publishRequests, readBody: () => JSON.parse(body), dispose: () => kit.dispose(),
        consent: (overrides: Partial<AnalyticsViewHostedConsentInputV1> = {}) => kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.hostedConsent, {
            viewRef: { artifactId, revision }, consent: { ...consent, cloudMayReadDatabaseLogin: !options.noConsent },
            ...(!options.termsRequired ? { termsAcceptance } : {}), ...overrides,
        }, {
            requesterAccount: { accountId: requester },
            authority: 'present_user', surface: 'ui',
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
    it('accepts a view revision with explicit source consent and rejects caller-supplied publication facts', () => {
        const input = {
            viewRef: { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } },
            consent, termsAcceptance,
        };
        expect(AnalyticsViewHostedConsentInputV1Schema.parse(input)).toEqual(input);
        expect(AnalyticsViewHostedConsentInputV1Schema.safeParse({ ...input, sourceRef }).success).toBe(false);
        expect(AnalyticsViewHostedConsentInputV1Schema.safeParse({ ...input, contentDigest }).success).toBe(false);
        expect(AnalyticsViewHostedConsentInputV1Schema.safeParse({ ...input, artifactAccess: { ownerAccountId: viewOwner } }).success).toBe(false);
        expect(AnalyticsViewHostedConsentInputV1Schema.safeParse({ ...input, credentialResourceId: login.resourceId }).success).toBe(false);
        expect(AnalyticsViewHostedConsentInputV1Schema.safeParse({ ...input, sql }).success).toBe(false);
    });

    it('attaches the client id before publication and reuses it after a lost reply', async () => {
        const fixture = await createConsentFixture({ loseFirstReply: true });
        try {
            await expect(fixture.consent()).rejects.toMatchObject({ code: 'transport_unavailable' });
            const { hostedDataViewId } = fixture.readBody();
            expect(typeof hostedDataViewId).toBe('string');
            expect(fixture.readBody()).toEqual({ ...JSON.parse(originalBody), hostedDataViewId });
            await expect(fixture.consent()).resolves.toEqual({ id: hostedDataViewId, revision: 2 });
            expect(fixture.effectOrder).toEqual(['write', 'publish', 'publish']);
            expect(fixture.publishRequests).toHaveLength(2);
            expect(fixture.publishRequests[0]).toEqual(fixture.publishRequests[1]);
            expect(fixture.publishRequests[0]).toMatchObject({
                id: hostedDataViewId, viewArtifactId: artifactId, viewRevision: 2, consent, termsAcceptance,
            });
            expect(JSON.parse(fixture.publishRequests[0]!.sourceJson)).toEqual({
                kind: 'database_query', savedQuery: sourceRef, contentDigest, engine: 'postgresql',
                credentialResourceId: login.resourceId, credentialRevision: login.revision,
                definition: { connectionRef, parameters: parameterDefinitions, statement: { sql, parameters: [{ type: 'text', value: 'paid' }] } },
            });
        } finally {
            await fixture.dispose();
        }
    });

    it.each(['draft', 'deprecated'] as const)('refuses hosted consent for the exact %s revision', async trustStatus => {
        const fixture = await createConsentFixture({ trustStatus });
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
    });

    it.each([
        { options: { conflict: true }, code: 'version_mismatch', effects: ['write'] },
        { options: { editor: true }, code: 'data_view_access_denied', effects: [] },
        { options: { omitSql: true }, code: 'analytics_view_source_definition_unavailable', effects: [] },
        { options: { noConsent: true }, code: 'data_view_consent_required', effects: [] },
        { options: { loginUnavailable: true }, code: 'secret_requires_home_managed_storage', effects: [] },
        { options: { engine: 'sqlite' }, code: 'data_view_invalid_request', effects: [] },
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

    it('publishes the revision’s SQL period mapping in the private source definition', async () => {
        const series = { periodColumn: 'period', measureColumn: 'orders', granularity: 'day' } as const;
        const fixture = await createConsentFixture({ series });
        try {
            await expect(fixture.consent({ deliveryIntent: 'alert' })).rejects.toMatchObject({
                code: 'needs_machine_or_cloud_delivery_consent',
            });
            expect(JSON.parse(fixture.publishRequests[0]!.sourceJson)).toMatchObject({ definition: { series } });
        } finally {
            await fixture.dispose();
        }
    });

    it.each(['alert', 'digest'] as const)('preserves the typed Home refusal for %s without linking the view', async deliveryIntent => {
        const fixture = await createConsentFixture();
        try {
            await expect(fixture.consent({ deliveryIntent })).rejects.toMatchObject({ code: 'needs_machine_or_cloud_delivery_consent' });
            expect(fixture.effectOrder).toEqual(['publish']);
            expect(fixture.readBody()).toEqual(JSON.parse(originalBody));
        } finally {
            await fixture.dispose();
        }
    });

    it('passes a Terms refusal through and retries with the current Terms acceptance', async () => {
        const fixture = await createConsentFixture({ termsRequired: true });
        try {
            await expect(fixture.consent()).rejects.toMatchObject({ code: 'terms_acceptance_required' });
            await expect(fixture.consent({ termsAcceptance })).resolves.toMatchObject({ revision: 2 });
            expect(fixture.effectOrder).toEqual(['write', 'publish', 'publish']);
        } finally {
            await fixture.dispose();
        }
    });
});
