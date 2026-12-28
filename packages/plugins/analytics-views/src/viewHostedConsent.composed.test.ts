import { describe, expect, it } from 'vitest';
import {
    DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1, SAVED_DATABASE_QUERY_READ_ACTION_V1,
    DatabaseConnectionSavedSecretReadResultV1Schema, SavedDatabaseQueryReadResultV1Schema, type SavedDatabaseQueryTrustStatusV1,
    type DataViewRefV1,
} from '@happier-dev/database-protocol/v1';
import type { PluginContributionRef } from '@happier-dev/plugin-sdk';
import { SHARED_HOSTED_CREDENTIAL_LIST_ACTION_V1, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/plugin-sdk/protocol';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectActionExecutionObservation, projectActionObservationInput } from '@happier-dev/protocol/actions/executor/approvalResults';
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
const sourceConsent = { cloudMayReadSource: true };
const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
const originalBody = JSON.stringify({
    v: 1, source: { kind: 'database-query', savedQuery: sourceRef }, presentation: { kind: 'table' },
    parameters: [{ type: 'text', value: 'paid' }],
});
const nativeSource = {
    kind: 'product-analytics', query: { operation: 'trend', input: {
        serverId: 'home', environmentId: 'prod', since: 0, until: 7_200_000, bucketMs: 3_600_000,
    } },
} as const satisfies DataViewRefV1;

async function createConsentFixture(options: {
    conflict?: boolean;
    omitSql?: boolean;
    editor?: boolean;
    trustStatus?: SavedDatabaseQueryTrustStatusV1;
    noConsent?: boolean;
    loginUnavailable?: boolean;
    engine?: string;
    analyticsSource?: Extract<DataViewRefV1, { kind: 'product-analytics' }>;
    analyticsMeasure?: 'visits' | 'bounceRate';
    series?: { periodColumn: string; measureColumn: string; granularity: 'day' };
    chart?: boolean;
} = {}) {
    let body = options.analyticsSource === undefined
        ? (options.series ? JSON.stringify({
            ...JSON.parse(originalBody), presentation: { kind: options.chart ? 'chart' : 'table', series: options.series },
        }) : originalBody)
        : JSON.stringify({ v: 1, source: options.analyticsSource, presentation: { kind: 'chart', measure: options.analyticsMeasure ?? 'events' } });
    let revision = { headerVersion: 1, bodyVersion: 1 };
    const effectOrder: string[] = [];
    const publishRequests: HostedDataViewPublishInputV1[] = [];
    let queryLabelReads = 0;
    let teamReadSecretRefReads = 0;
    const requester = options.editor ? 'team-editor' : viewOwner;
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const execute = async (action: string | PluginContributionRef, input: unknown): Promise<unknown> => {
        if (typeof action === 'object') {
            expect(options.analyticsSource).toBeUndefined();
            if (action.localId === DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1.localId) {
                expect(action).toEqual(DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1);
                expect(input).toEqual(connectionRef);
                const result = DatabaseConnectionSavedSecretReadResultV1Schema.parse({
                    engine: options.engine ?? 'postgresql', secretId: login.resourceId, teamReadSecretRef: 'team-read-login', teamIds: [],
                });
                return new Proxy(result, { getOwnPropertyDescriptor(target, key) {
                    if (key === 'teamReadSecretRef') teamReadSecretRefReads += 1;
                    return Reflect.getOwnPropertyDescriptor(target, key);
                } });
            }
            expect(action).toEqual(SAVED_DATABASE_QUERY_READ_ACTION_V1);
            expect(input).toEqual(sourceRef);
            const result = SavedDatabaseQueryReadResultV1Schema.parse({
                ...sourceRef, queryId: 'orders', label: 'Recent orders', status: options.trustStatus ?? 'verified',
                visibility: 'shared', access: 'view', parameters: parameterDefinitions, connectionRef, contentDigest,
                ...(options.omitSql ? {} : { sql }),
            });
            return new Proxy(result, { getOwnPropertyDescriptor(target, key) {
                if (key === 'label') queryLabelReads += 1;
                return Reflect.getOwnPropertyDescriptor(target, key);
            } });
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
            expect(options.analyticsSource).toBeUndefined();
            expect(input).toEqual({ purpose: 'data_view_query', resourceId: login.resourceId });
            if (options.loginUnavailable) throw new PluginError({ code: 'secret_requires_home_managed_storage' });
            return { resources: [login] };
        }
        if (action === 'dataViews.hosted.publish') {
            publishRequests.push(HostedDataViewPublishInputV1Schema.parse(input));
            throw new PluginError({ code: 'present_user_required' });
        }
        throw new Error(`Unexpected fixture Action ${action}`);
    };
    const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
    return {
        effectOrder, publishRequests, readBody: () => JSON.parse(body), dispose: () => kit.dispose(),
        countUnconsumedResultFieldReads: () => ({ queryLabel: queryLabelReads, teamReadSecretRef: teamReadSecretRefReads }),
        consent: (overrides: Partial<AnalyticsViewHostedConsentInputV1> = {}) => kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.hostedConsent, {
            viewRef: { artifactId, revision }, consent: { ...consent, cloudMayReadDatabaseLogin: !options.noConsent },
            ...(!options.analyticsSource ? { termsAcceptance } : {}), ...overrides,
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

function preparedPublication(result: unknown) {
    return HostedDataViewPublishInputV1Schema.parse(
        typeof result === 'object' && result !== null ? Reflect.get(result, 'publication') : undefined,
    );
}

describe('hosted consent through the declared analytics view Action', () => {
    it('returns the exact reviewed SQL publication so its app parent can submit it', async () => {
        const fixture = await createConsentFixture({ loginUnavailable: true });
        const credential = { resourceId: 'broker:orders-login', revision: 4 };
        const id = '814a27d7-6557-4aeb-ae6f-fde6721d8600';
        const deliveryBinding = { connectionId: 'selected-connection', connectionRevision: 3,
            destinationDigest: 'a'.repeat(64), credentialResourceId: 'telegram-login', credentialRevision: 2 };
        const reviewedConsent = { ...consent, deliveryBinding };
        try {
            const input = {
                brokerPublication: { id, credential }, deliveryIntent: 'digest', consent: reviewedConsent,
            } as const;
            const result = await fixture.consent(input);
            const action = { pluginId: plugin.manifest.id, localId: ANALYTICS_VIEW_ACTION_IDS.hostedConsent };
            const invocation = { action, input };
            expect(projectActionObservationInput(ACTION_INVOKE_ACTION_ID_V1, invocation)).toEqual({ action });
            expect(projectActionExecutionObservation(ACTION_INVOKE_ACTION_ID_V1, {
                ok: true, result,
            }, invocation)).toEqual({ ok: true, result: { redacted: true } });
            expect(fixture.effectOrder).toEqual(['write']);
            expect(fixture.publishRequests).toEqual([]);
            const publication = preparedPublication(result);
            expect(result).toEqual({ publication });
            expect(publication).toMatchObject({ id, viewArtifactId: artifactId, viewRevision: 2,
                consent: reviewedConsent, termsAcceptance, deliveryIntent: 'digest' });
            expect(JSON.parse(publication.sourceJson)).toMatchObject({
                kind: 'database_query', savedQuery: sourceRef, contentDigest, engine: 'postgresql',
                credentialResourceId: credential.resourceId, credentialRevision: credential.revision,
                definition: { connectionRef, statement: { sql, parameters: [{ type: 'text', value: 'paid' }] },
                    parameters: parameterDefinitions, reportTable: true },
            });
        } finally {
            await fixture.dispose();
        }
    });

    it('prepares the displayed SQL chart with a separate delivery binding and Broker credential', async () => {
        const series = { periodColumn: 'period', measureColumn: 'orders', granularity: 'day' } as const;
        const fixture = await createConsentFixture({ loginUnavailable: true, chart: true, series });
        const edition = { id: '814a27d7-6557-4aeb-ae6f-fde6721d8600', credential: { resourceId: 'broker:orders-login', revision: 4 } };
        const deliveryBinding = { connectionId: 'selected-connection', connectionRevision: 3,
            destinationDigest: 'a'.repeat(64), credentialResourceId: 'telegram-login', credentialRevision: 2 };
        try {
            const result = await fixture.consent({ deliveryIntent: 'digest', consent: { ...consent, deliveryBinding },
                brokerPublication: edition });
            const publication = preparedPublication(result);
            expect(JSON.parse(publication.sourceJson)).toMatchObject({
                definition: { series }, credentialResourceId: edition.credential.resourceId,
            });
            expect(publication).toMatchObject({ id: edition.id, viewRevision: 2, deliveryIntent: 'digest',
                consent: { ...consent, deliveryBinding } });
        } finally {
            await fixture.dispose();
        }
    });

    it.each(['alert', 'digest'] as const)('binds native %s publication to the selected Channels destination and reuses the View on retry', async deliveryIntent => {
        const fixture = await createConsentFixture({ analyticsSource: nativeSource });
        const deliveryBinding = { connectionId: 'selected-connection', connectionRevision: 3,
            destinationDigest: 'a'.repeat(64), credentialResourceId: 'telegram-login', credentialRevision: 2 };
        const input = { deliveryIntent, consent: { ...sourceConsent, deliveryBinding } } as const;
        try {
            const first = preparedPublication(await fixture.consent(input));
            expect(first).toMatchObject({ viewArtifactId: artifactId, viewRevision: 2,
                deliveryIntent, consent: { ...sourceConsent, deliveryBinding } });
            expect(preparedPublication(await fixture.consent(input))).toEqual(first);
            expect(fixture.effectOrder).toEqual(['write']);
        } finally {
            await fixture.dispose();
        }
    });

    it.each([
        { analyticsMeasure: 'visits', deliveryIntent: 'alert' },
        { analyticsMeasure: 'bounceRate', deliveryIntent: 'digest' },
    ] as const)('pins $analyticsMeasure in its hosted $deliveryIntent consent', async ({ analyticsMeasure, deliveryIntent }) => {
        const analyticsSource = { kind: 'product-analytics', query: { operation: 'overview',
            input: { ...nativeSource.query.input, since: 7_200_000, until: 14_400_000, includeVisitMetrics: true, limit: 1 } } } as const;
        const fixture = await createConsentFixture({ analyticsSource, analyticsMeasure });
        const deliveryBinding = { connectionId: 'selected-connection', connectionRevision: 3,
            destinationDigest: 'a'.repeat(64), credentialResourceId: 'telegram-login', credentialRevision: 2 };
        const reviewedConsent = { ...sourceConsent, deliveryBinding };
        try {
            const result = fixture.consent({ deliveryIntent, consent: reviewedConsent });
            await expect(result).resolves.toHaveProperty('publication');
            const publication = preparedPublication(await result);
            expect(publication).toMatchObject({ viewArtifactId: artifactId, viewRevision: 2, deliveryIntent,
                consent: reviewedConsent });
            expect(JSON.parse(publication.sourceJson)).toEqual({
                kind: 'analytics_view', definition: { ...analyticsSource.query, measure: analyticsMeasure },
            });
            expect(fixture.publishRequests).toEqual([]);
        } finally {
            await fixture.dispose();
        }
    });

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

    it.each([
        { label: 'omitted', input: sourceConsent },
        { label: 'false', input: { ...sourceConsent, cloudMayReadDatabaseLogin: false } },
    ])('enrolls native analytics with the login bit $label', async ({ input }) => {
        const fixture = await createConsentFixture({ analyticsSource: nativeSource });
        try {
            const publication = preparedPublication(await fixture.consent({ consent: input }));
            const { hostedDataViewId } = fixture.readBody();
            expect(typeof hostedDataViewId).toBe('string');
            expect(fixture.readBody()).toEqual({ v: 1, source: nativeSource, hostedDataViewId,
                presentation: { kind: 'chart', measure: 'events' } });
            expect(fixture.effectOrder).toEqual(['write']);
            expect(fixture.publishRequests).toEqual([]);
            expect(publication).toMatchObject({ id: hostedDataViewId, viewArtifactId: artifactId, viewRevision: 2 });
            expect(publication.consent).toEqual(sourceConsent);
            expect(JSON.parse(publication.sourceJson)).toEqual({ kind: 'analytics_view', definition: nativeSource.query });
        } finally {
            await fixture.dispose();
        }
    });

    it.each([
        { analyticsSource: undefined, refusal: 'period_measure_mapping_required' },
        { analyticsSource: { kind: 'product-analytics', query: { operation: 'breakdown', input: {
            serverId: 'home', environmentId: 'prod', since: 0, until: 7_200_000, dimension: { kind: 'path' }, limit: 3,
        } } }, refusal: 'series_unavailable' },
    ] as const)('publishes the View and its digest but refuses an alert with $refusal', async ({ analyticsSource, refusal }) => {
        const fixture = await createConsentFixture(analyticsSource === undefined ? {} : { analyticsSource });
        const sourceApproval = analyticsSource === undefined ? consent : sourceConsent;
        const deliveryBinding = { connectionId: 'selected-connection', connectionRevision: 3,
            destinationDigest: 'a'.repeat(64), credentialResourceId: 'telegram-login', credentialRevision: 2 };
        const reviewedConsent = { ...sourceApproval, deliveryBinding };
        try {
            expect(preparedPublication(await fixture.consent({ consent: sourceApproval }))).toHaveProperty('id');
            expect(preparedPublication(await fixture.consent({ deliveryIntent: 'digest', consent: reviewedConsent })))
                .toMatchObject({ deliveryIntent: 'digest' });
            await expect(fixture.consent({ deliveryIntent: 'alert', consent: reviewedConsent }))
                .rejects.toMatchObject({ code: refusal });
        } finally {
            await fixture.dispose();
        }
    });

    it('refuses PostgreSQL publication with the login bit omitted', async () => {
        const fixture = await createConsentFixture();
        try {
            await expect(fixture.consent({ consent: sourceConsent })).rejects.toMatchObject({ code: 'data_view_consent_required' });
            expect(fixture.effectOrder).toEqual([]);
            expect(fixture.readBody()).toEqual(JSON.parse(originalBody));
        } finally {
            await fixture.dispose();
        }
    });

    it('refuses a Machine collector view before linking or publishing it', async () => {
        const fixture = await createConsentFixture({ analyticsSource: { ...nativeSource, collectorMachineId: 'collector' } });
        try {
            await expect(fixture.consent({ consent: sourceConsent })).rejects.toMatchObject({ code: 'data_view_invalid_request' });
            expect(fixture.effectOrder).toEqual([]);
            expect(fixture.readBody().hostedDataViewId).toBeUndefined();
        } finally {
            await fixture.dispose();
        }
    });

    it('prepares the revision’s SQL period mapping in the consented source definition', async () => {
        const series = { periodColumn: 'period', measureColumn: 'orders', granularity: 'day' } as const;
        const fixture = await createConsentFixture({ series });
        try {
            const publication = preparedPublication(await fixture.consent({ deliveryIntent: 'alert' }));
            expect(JSON.parse(publication.sourceJson)).toMatchObject({ definition: { series } });
        } finally {
            await fixture.dispose();
        }
    });

    it('attaches the client id before publication and can prepare the same request again', async () => {
        const fixture = await createConsentFixture();
        try {
            const publication = preparedPublication(await fixture.consent());
            const { hostedDataViewId } = fixture.readBody();
            expect(typeof hostedDataViewId).toBe('string');
            expect(fixture.readBody()).toEqual({ ...JSON.parse(originalBody), hostedDataViewId });
            expect(preparedPublication(await fixture.consent())).toEqual(publication);
            expect(fixture.effectOrder).toEqual(['write']);
            expect(fixture.publishRequests).toEqual([]);
            expect(publication).toMatchObject({
                id: hostedDataViewId, viewArtifactId: artifactId, viewRevision: 2, consent, termsAcceptance,
            });
            expect(JSON.parse(publication.sourceJson)).toEqual({
                kind: 'database_query', savedQuery: sourceRef, contentDigest, engine: 'postgresql',
                credentialResourceId: login.resourceId, credentialRevision: login.revision,
                definition: { connectionRef, parameters: parameterDefinitions, statement: { sql, parameters: [{ type: 'text', value: 'paid' }] } },
            });
            // The Action approval discriminator inspects each result once per attempt.
            expect(fixture.countUnconsumedResultFieldReads()).toEqual({ queryLabel: 2, teamReadSecretRef: 2 });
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

    it.each(['alert', 'digest'] as const)('leaves the View unlinked when %s delivery has no consent binding', async deliveryIntent => {
        const fixture = await createConsentFixture({ series: { periodColumn: 'period', measureColumn: 'orders', granularity: 'day' } });
        const before = fixture.readBody();
        try {
            const publication = preparedPublication(await fixture.consent({ deliveryIntent }));
            expect(publication.deliveryIntent).toBe(deliveryIntent);
            expect(publication.consent.deliveryBinding).toBeUndefined();
            expect(fixture.effectOrder).toEqual([]);
            expect(fixture.readBody()).toEqual(before);
        } finally {
            await fixture.dispose();
        }
    });
});
