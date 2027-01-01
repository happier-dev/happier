import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { computeSavedDatabaseQueryContentDigestV1 } from '@happier-dev/database-protocol/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/storage/db';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { decryptString } from '@/modules/encrypt';
import { createRouteTestBuilder } from '@/app/api/testkit/routeTestBuilder';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { updateArtifactTx, deleteArtifact } from '@/app/artifacts/artifactWriteService';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { inTx } from '@/storage/inTx';
import { deleteAutomationTx } from '@/app/automations/automationCrudService';
import { PRESENT_USER_REQUIRED_ERROR } from '@/app/api/utils/requirePresentUser';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import {
    HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1,
} from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import {
    HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HostedDataViewPrepareDeliveryResultV1Schema,
    HostedDataViewPublishInputV1Schema, HostedDataViewPublishResultV1Schema,
} from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { auth } from '@/app/auth/auth';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { injectJson } from '@/testkit/injectJson';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { invalidateHostedDataView } from './hostedDataViewInvalidationService';
import { publishHostedDataView, readHostedDataView, readHostedDataViewDeliveryBindingInTx } from './hostedDataViewPublication';

describe('hosted Data View publication', () => {
    let harness: LightSqliteHarness;
    let observeStatement: ((sql: string) => void) | undefined;
    beforeAll(async () => { harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-view-publication-', initEncrypt: true, initAuth: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        onSqliteStatementAttempt: sql => observeStatement?.(sql),
    }); });
    afterAll(async () => { await harness?.close(); });

    async function viewArtifact(accountId: string, bodyVersion = 1) {
        return db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture',
            bodyVersion,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
    }

    async function appSignInHeaders(accountId: string) {
        const token = await auth.createToken(accountId, undefined, {
            signIn: 'new', kind: 'account', authority: 'present_user',
        });
        return { authorization: `Bearer ${token}` };
    }

    it('keeps a schedule whose target moved after it was selected for View retirement', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const oldTarget = randomUUID();
        const newTarget = randomUUID();
        const templateCiphertext = JSON.stringify({ kind: 'observationOnly', templateVersion: 1 });
        const schedule = await db.automation.create({ data: {
            accountId: owner.id, name: 'Moved schedule', templateCiphertext, templateVersion: 1,
            cloudJobKind: 'data_view_run', cloudDataViewId: oldTarget, cloudDataViewRevision: 1,
        } });
        const selected = await db.automation.findFirstOrThrow({
            where: { accountId: owner.id, cloudJobKind: 'data_view_run', cloudDataViewId: oldTarget },
            select: { id: true },
        });
        await db.automation.update({ where: { id: schedule.id }, data: { cloudDataViewId: newTarget } });

        const retired = await inTx(tx => deleteAutomationTx(tx, {
            accountId: owner.id, automationId: selected.id, hostedDataViewIds: [oldTarget],
        }));
        expect(retired).toBe(false);
        expect(await db.automation.findUniqueOrThrow({ where: { id: schedule.id } })).toMatchObject({
            cloudDataViewId: newTarget, deletedAt: null, enabled: true, templateCiphertext,
        });
    });

    it.each(['alert', 'digest'])('passes through the Cloud delivery consent refusal for a %s without publishing the View', async deliveryIntent => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const artifact = await viewArtifact(owner.id);
        const id = randomUUID();
        const headers = await appSignInHeaders(owner.id);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHostedDataViewRoutes(app);
        const payload = {
            id, viewArtifactId: artifact.id, viewRevision: 1,
            consent: { cloudMayReadSource: true },
            deliveryIntent,
            sourceJson: JSON.stringify({
                kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } },
            }),
        };
        try {
            const response = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload });
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ ok: false, code: 'needs_machine_or_cloud_delivery_consent' });
            expect(await db.dataView.findUnique({ where: { id } })).toBeNull();
        } finally { await app.close(); }
    });

    it('requires explicit consent, pins saved-query revision/digest, seals source, and refuses another Account', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id, 3);
        const foreignArtifact = await viewArtifact(other.id);
        const definition = { statement: { sql: 'select count(*) from orders where category = ?',
            parameters: [{ type: 'text' as const, value: 'coffee' }] },
            connectionRef: { ownerAccountId: owner.id, connectionId: 'connection-1' },
            parameters: [{ name: 'category', defaultValue: { type: 'text' as const, value: 'tea' } }] };
        const contentDigest = computeSavedDatabaseQueryContentDigestV1({
            connectionRef: definition.connectionRef, sql: definition.statement.sql, parameters: definition.parameters,
        });
        const input = { actorAccountId: owner.id, id: randomUUID(), viewArtifactId: artifact.id, viewRevision: 3, source: {
            kind: 'database_query' as const, savedQuery: { ownerAccountId: owner.id, rowId: 'query-1', revision: 7 },
            contentDigest, engine: 'postgresql' as const, credentialResourceId: 'secret-1', credentialRevision: 2,
            definition,
        }, consent: { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true } };
        expect(await publishHostedDataView({ ...input, consent: { ...input.consent, cloudMayReadDatabaseLogin: false } }))
            .toMatchObject({ ok: false, code: 'data_view_consent_required' });
        expect(await db.dataView.count()).toBe(0);
        expect(await publishHostedDataView({ ...input, viewArtifactId: foreignArtifact.id }))
            .toMatchObject({ ok: false, code: 'data_view_access_denied' });
        expect(await publishHostedDataView({ ...input, source: { ...input.source, contentDigest: 'forged-digest' } }))
            .toMatchObject({ ok: false, code: 'data_view_revision_conflict' });
        expect(await publishHostedDataView({ ...input, viewRevision: 2 }))
            .toMatchObject({ ok: false, code: 'data_view_revision_conflict' });
        expect(await db.dataView.count()).toBe(0);
        const headers = await appSignInHeaders(owner.id);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHostedDataViewRoutes(app, { ...process.env, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' });
        try {
            const { actorAccountId: _actorAccountId, source, ...body } = input;
            const payload = { ...body, sourceJson: JSON.stringify(source) };
            const malformed = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers,
                payload: { ...payload, sourceJson: '{' } });
            expect(malformed.statusCode, malformed.body).toBe(400);
            expect(malformed.json()).toEqual({ ok: false, code: 'data_view_invalid_request' });
            const refused = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ ok: false, code: 'terms_acceptance_required' });
            expect(await db.dataView.findUnique({ where: { id: input.id } })).toBeNull();
            const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
            const stale = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers,
                payload: { ...payload, viewRevision: 2, termsAcceptance } });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(await db.accountLegalAcceptance.count({ where: { accountId: owner.id } })).toBe(0);
            const accepted = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload: { ...payload, termsAcceptance } });
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(await db.accountLegalAcceptance.findFirst({ where: { accountId: owner.id } }))
                .toMatchObject({ context: 'hosted_secret_delegation', termsVersion: HAPPIER_CLOUD_TERMS_VERSION });
            const replay = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toMatchObject({ ok: true, id: input.id });
        } finally { await app.close(); }
        let artifactReads = 0;
        const stopObserving = observeSqliteRequests({ before(request) {
            if (request.model === 'Artifact' && request.action.startsWith('find')) artifactReads++;
        } });
        const published = await publishHostedDataView(input).finally(stopObserving);
        expect(artifactReads).toBe(1);
        expect(published).toMatchObject({ ok: true, revision: 3 });
        if (!published.ok) throw new Error(published.code);
        const row = await db.dataView.findUniqueOrThrow({ where: { id: published.id } });
        expect(row.sourceContentDigest).toBe(contentDigest);
        expect(row.viewArtifactId).toBe(artifact.id);
        expect(row.sourceRef).toEqual({ kind: 'saved_database_query', ownerAccountId: owner.id, rowId: 'query-1', revision: 7 });
        expect(JSON.parse(decryptString(['storage', 'dataViews', owner.id, row.id], row.hostedSourceCiphertext))).toEqual(definition);
        expect(await readHostedDataView({ actorAccountId: other.id, id: row.id }))
            .toMatchObject({ ok: false, code: 'data_view_access_denied' });
        expect(await readHostedDataView({ actorAccountId: owner.id, id: row.id }))
            .toMatchObject({ ok: true, view: { sourceContentDigest: contentDigest, revision: 3, status: 'active' } });
    });

    it('reads hosted View metadata without an interactive transaction or a ciphertext column', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id);
        const id = randomUUID();
        await expect(publishHostedDataView({
            actorAccountId: owner.id, id, viewArtifactId: artifact.id, viewRevision: 1,
            source: { kind: 'analytics_view', definition: { operation: 'trend' } },
            consent: { cloudMayReadSource: true },
        })).resolves.toEqual({ ok: true, id, revision: 1 });

        const statements: string[] = [];
        observeStatement = sql => statements.push(sql);
        try {
            await expect(readHostedDataView({ actorAccountId: owner.id, id })).resolves.toMatchObject({
                ok: true, view: { id, viewArtifactId: artifact.id, status: 'active' },
            });
            expect.soft(statements.filter(sql => /^BEGIN\b/i.test(sql))).toHaveLength(0);
            const viewReads = statements.filter(sql => /^\s*SELECT\b/i.test(sql) && /\bDataView\b/i.test(sql));
            expect(viewReads).toHaveLength(1);
            expect(viewReads[0]).not.toContain('hostedSourceCiphertext');
        } finally {
            observeStatement = undefined;
        }
    });

    it('validates the database query digest before entering the publication transaction', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id);
        const id = randomUUID();
        const connectionRef = { ownerAccountId: owner.id, connectionId: 'connection-1' };
        const sql = 'select count(*) from orders';
        const digest = computeSavedDatabaseQueryContentDigestV1({ connectionRef, sql, parameters: [] });
        let transactions = 0;
        observeStatement = sql => { if (/^BEGIN\b/i.test(sql)) transactions++; };
        let transactionsAtFirstSqlRead: number | undefined;
        const statement = {
            get sql() {
                transactionsAtFirstSqlRead ??= transactions;
                return sql;
            },
            parameters: [],
        };
        const input = {
            actorAccountId: owner.id, id, viewArtifactId: artifact.id, viewRevision: 1,
            source: { kind: 'database_query' as const, savedQuery: { ownerAccountId: owner.id, rowId: 'query-1', revision: 1 },
                contentDigest: digest, engine: 'postgresql' as const, credentialResourceId: 'secret-1', credentialRevision: 1,
                definition: { statement, connectionRef, parameters: [] } },
            consent: { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true },
        };
        try {
            await expect(publishHostedDataView({ ...input, source: { ...input.source, contentDigest: 'forged-digest' } }))
                .resolves.toEqual({ ok: false, code: 'data_view_revision_conflict' });
            expect.soft(transactions).toBe(0);
            transactions = 0;
            transactionsAtFirstSqlRead = undefined;

            await expect(publishHostedDataView(input)).resolves.toEqual({ ok: true, id, revision: 1 });
            expect(transactions).toBe(1);
            expect(transactionsAtFirstSqlRead).toBe(0);
        } finally {
            observeStatement = undefined;
        }
    });

    it('publishes the consented View for the app sign-in and refuses an automation invocation before writing', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id);
        const headers = await appSignInHeaders(owner.id);
        const input = {
            viewRevision: 1,
            consent: { cloudMayReadSource: true },
            sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } }),
        };
        await withAuthenticatedTestApp(registerHostedDataViewRoutes, async app => {
            const publish = (id: string, viewArtifactId: string, requestHeaders: Record<string, string>) => {
                const payload = HostedDataViewPublishInputV1Schema.parse({ ...input, id, viewArtifactId });
                return injectJson(app, { method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers: requestHeaders, payload });
            };

            const id = randomUUID();
            const admitted = await publish(id, artifact.id, headers);
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(HostedDataViewPublishResultV1Schema.parse(admitted.json())).toEqual({ ok: true, id, revision: 1 });

            const automationHeaders = { ...headers, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' };
            const metadata = await app.inject({ method: 'GET', url: `${HOSTED_DATA_VIEW_PUBLISH_PATH_V1}/${id}`, headers: automationHeaders });
            expect(metadata.statusCode, metadata.body).toBe(200);
            expect(metadata.json()).toMatchObject({ ok: true, view: { id, status: 'active' } });

            const refusedId = randomUUID();
            const refusedArtifact = await viewArtifact(owner.id);
            const refused = await publish(refusedId, refusedArtifact.id, automationHeaders);
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: PRESENT_USER_REQUIRED_ERROR });
            expect(await db.dataView.findUnique({ where: { id: refusedId } })).toBeNull();
        }, { authentication: 'real' });
    });

    it('preserves the delivery preparation result for the app sign-in and requires its consent authority', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const headers = await appSignInHeaders(owner.id);
        const { method, path, body } = bindHomeDomainActionHttpRequestV1(HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1, {
            destination: { connectionId: randomUUID(), endpoint: { kind: 'direct', audience: 'direct', id: '12345' } },
            credentialResourceId: randomUUID(),
        });

        await withAuthenticatedTestApp(registerHostedDataViewRoutes, async app => {
            if (method !== 'POST') throw new Error('The delivery preparation Action must use POST');
            const prepare = (requestHeaders: Record<string, string>) => injectJson(app, {
                method, url: path, headers: requestHeaders, payload: body,
            });
            const person = await prepare(headers);
            expect(person.statusCode, person.body).toBe(409);
            expect(HostedDataViewPrepareDeliveryResultV1Schema.parse(person.json())).toEqual({
                ok: false, code: 'offline_delivery_destination_mismatch',
            });

            const refused = await prepare({ ...headers, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: PRESENT_USER_REQUIRED_ERROR });
        }, { authentication: 'real' });
    });

    it('refuses legacy delivery publication with Broker custody while allowing a pure View publication', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id);
        const headers = await appSignInHeaders(owner.id);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHostedDataViewRoutes(app);
        const id = randomUUID();
        const body = { id, viewArtifactId: artifact.id, viewRevision: 1,
            consent: { cloudMayReadSource: true },
            sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } }) };
        vi.stubEnv('HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY', 'broker');
        try {
            const refused = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload: {
                ...body, deliveryIntent: 'digest',
                consent: { ...body.consent, deliveryBinding: {
                    connectionId: 'telegram-connection', connectionRevision: 3,
                    destinationDigest: 'a'.repeat(64), credentialResourceId: 'telegram-bot', credentialRevision: 2,
                } },
            } });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ ok: false, code: 'needs_machine_or_cloud_delivery_consent' });
            expect(await db.dataView.findUnique({ where: { id } })).toBeNull();

            const pure = await app.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload: body });
            expect(pure.statusCode, pure.body).toBe(200);
            expect(pure.json()).toEqual({ ok: true, id, revision: 1 });
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });

    it('records only the exact Telegram destination consent for the present-person View revision', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id);
        const id = randomUUID();
        const deliveryBinding = {
            connectionId: 'telegram-connection', connectionRevision: 3,
            destinationDigest: 'a'.repeat(64), credentialResourceId: 'telegram-bot', credentialRevision: 2,
        };
        const headers = await appSignInHeaders(owner.id);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHostedDataViewRoutes(app);
        const publish = (binding: typeof deliveryBinding) => app.inject({
            method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers,
            payload: { id, viewArtifactId: artifact.id, viewRevision: 1, deliveryIntent: 'alert',
                consent: { cloudMayReadSource: true, deliveryBinding: binding },
                sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } }) },
        });
        try {
            const accepted = await publish(deliveryBinding);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect((await publish(deliveryBinding)).statusCode).toBe(200);
            // The person replaced the bot's key: a second schedule still joins this version.
            const replacedKey = await publish({ ...deliveryBinding, credentialRevision: 3 });
            expect(replacedKey.statusCode, replacedKey.body).toBe(200);
            for (const other of [{ destinationDigest: 'b'.repeat(64) }, { credentialResourceId: 'another-bot' }]) {
                const changed = await publish({ ...deliveryBinding, ...other });
                expect(changed.statusCode, changed.body).toBe(409);
            }
            const readDeliveryBinding = () => inTx(tx => readHostedDataViewDeliveryBindingInTx(tx, {
                accountId: owner.id, dataViewId: id, dataViewRevision: 1,
            }));
            expect(await readDeliveryBinding()).toEqual({ ...deliveryBinding, intent: 'alert' });
            const metadata = await readHostedDataView({ actorAccountId: owner.id, id });
            expect(metadata.ok && metadata.view.sourceRef).toEqual({ kind: 'analytics_view' });

            expect(await invalidateHostedDataView({ hostedDataViewId: id, viewRevision: 2, requesterAccountId: owner.id }))
                .toEqual({ ok: true, status: 'invalidated' });
            expect(await readDeliveryBinding()).toBeNull();
        } finally { await app.close(); }
    });

    it('renews only an invalidated row with a newer view revision and renewed consent', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id);
        const first = await publishHostedDataView({ actorAccountId: owner.id, id: randomUUID(), viewArtifactId: artifact.id, viewRevision: 1,
            source: { kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } },
            consent: { cloudMayReadSource: true } });
        if (!first.ok) throw new Error(first.code);
        await db.dataView.update({ where: { id: first.id }, data: { invalidatedAt: new Date(), invalidatedForViewRevision: 2 } });
        await db.artifact.update({ where: { id: artifact.id }, data: { bodyVersion: 2 } });
        const renewal = { actorAccountId: owner.id, viewArtifactId: artifact.id, id: first.id, expectedRevision: 1, viewRevision: 2,
            source: { kind: 'analytics_view' as const, definition: { operation: 'trend', input: { metric: 'conversion' } } },
            consent: { cloudMayReadSource: true } };
        expect(await publishHostedDataView({ ...renewal, actorAccountId: randomUUID() }))
            .toMatchObject({ ok: false, code: 'data_view_access_denied' });
        expect(await publishHostedDataView({ ...renewal, consent: { cloudMayReadSource: false } }))
            .toMatchObject({ ok: false, code: 'data_view_consent_required' });
        expect(await publishHostedDataView(renewal)).toMatchObject({ ok: true, id: first.id, revision: 2 });
        expect((await db.dataView.findUniqueOrThrow({ where: { id: first.id } })).invalidatedForViewRevision).toBeNull();
        expect(await publishHostedDataView(renewal)).toMatchObject({ ok: false, code: 'data_view_revision_conflict' });
        expect(await readHostedDataView({ actorAccountId: owner.id, id: first.id }))
            .toMatchObject({ ok: true, view: { revision: 2, status: 'active' } });
    });

    it.each([
        { marker: 1, expected: { ok: true, revision: 1 } },
        { marker: null, expected: { ok: false, code: 'data_view_revision_conflict' } },
    ])('renews an invalidated hosted copy at the unchanged artifact revision only for a matching marker ($marker)', async ({ marker, expected }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id);
        const input = {
            actorAccountId: owner.id, id: randomUUID(), viewArtifactId: artifact.id, viewRevision: 1,
            source: { kind: 'analytics_view' as const, definition: { operation: 'trend', input: { metric: 'checkout' } } },
            consent: { cloudMayReadSource: true },
        };
        expect(await publishHostedDataView(input)).toMatchObject({ ok: true, revision: 1 });
        // Conversion records the unchanged revision. Saved Query invalidation leaves the marker unset.
        await db.dataView.update({ where: { id: input.id }, data: { invalidatedAt: new Date(), invalidatedForViewRevision: marker } });

        expect(await publishHostedDataView({ ...input, expectedRevision: 1 })).toMatchObject(expected);
        expect(await readHostedDataView({ actorAccountId: owner.id, id: input.id }))
            .toMatchObject({ ok: true, view: { revision: 1, status: expected.ok ? 'active' : 'invalidated' } });
    });

    it('advances a same-revision invalidation before the next artifact edit', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            kind: 'fixture', headerVersion: 1, bodyVersion: 1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'data-view.v1' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'original' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const input = {
            actorAccountId: owner.id, id: randomUUID(), viewArtifactId: artifact.id, viewRevision: 1,
            source: { kind: 'analytics_view' as const, definition: { operation: 'trend', input: { metric: 'checkout' } } },
            consent: { cloudMayReadSource: true },
        };
        expect(await publishHostedDataView(input)).toMatchObject({ ok: true, revision: 1 });
        await db.dataView.update({ where: { id: input.id }, data: { invalidatedAt: new Date(), invalidatedForViewRevision: 1 } });

        const invalidateForEdit = () => invalidateHostedDataView({ hostedDataViewId: input.id, viewRevision: 2, requesterAccountId: owner.id });
        expect(await invalidateForEdit()).toEqual({ ok: true, status: 'invalidated' });
        expect(await invalidateForEdit()).toEqual({ ok: true, status: 'already_invalidated' });
        expect(await publishHostedDataView({ ...input, expectedRevision: 1 }))
            .toEqual({ ok: false, code: 'data_view_revision_conflict' });

        expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: owner.id, artifactId: artifact.id,
            body: { bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'Edited query' })),
                expectedVersion: 1 } }))).toMatchObject({ ok: true });
        expect(await publishHostedDataView({ ...input, expectedRevision: 1, viewRevision: 2 }))
            .toEqual({ ok: true, id: input.id, revision: 2 });
    });

    it('serves Team metadata through the authenticated route without disclosing sealed source', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Hosted view readers' } });
        const artifact = await viewArtifact(owner.id);
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const body = { id: randomUUID(), viewArtifactId: artifact.id, viewRevision: 1, visibleTeamId: team.id,
            sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } }),
            consent: { cloudMayReadSource: true } };
        const headers = await appSignInHeaders(owner.id);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHostedDataViewRoutes(app);
        const publish = (payload: unknown) => injectJson(app, {
            method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload,
        });
        let id: string;
        try {
            const created = await publish(body);
            expect(created.statusCode).toBe(403);
            expect(created.json()).toEqual({ ok: false, code: 'data_view_access_denied' });
            await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
            const missingId = await publish({ ...body, id: undefined });
            expect(missingId.statusCode).toBe(400);
            expect(missingId.json()).toEqual({ error: 'invalid-params' });
            const malformedSource = await publish({ ...body, sourceJson: '{' });
            expect(malformedSource.statusCode).toBe(400);
            expect(malformedSource.json()).toEqual({ ok: false, code: 'data_view_invalid_request' });
            const admitted = await publish(body);
            expect(admitted.statusCode).toBe(200);
            expect(admitted.json()).toMatchObject({ ok: true, revision: 1 });
            id = (admitted.json() as { id: string }).id;
        } finally { await app.close(); }
        const read = createRouteTestBuilder({ method: 'GET', path: '/v3/data-views/hosted/:id',
            registerRoutes(app) { registerHostedDataViewRoutes(app as never); } });
        const shared = await read.invoke({ userId: member.id, params: { id } });
        expect(shared.reply.statusCode).toBe(200);
        const granted = await read.invoke({ userId: member.id, params: { id } });
        expect(granted.reply.statusCode).toBe(200);
        expect(granted.response).toMatchObject({ ok: true, view: { viewArtifactId: artifact.id, visibleTeamId: team.id, status: 'active' } });
        expect(JSON.stringify(granted.response)).not.toContain('checkout');
        const denied = await read.invoke({ userId: outsider.id, params: { id } });
        expect(denied.reply.statusCode).toBe(403);
        expect(denied.response).toEqual({ ok: false, code: 'data_view_access_denied' });
    });

    it('uses the VIEW client id as a create-or-return key and rejects a different definition at that id', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id, 4);
        const id = randomUUID();
        const viewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: artifact.id, accountId: viewer.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const input = { actorAccountId: owner.id, id, viewArtifactId: artifact.id, viewRevision: 4,
            source: { kind: 'analytics_view' as const, definition: { operation: 'trend', input: { metric: 'checkout' } } },
            consent: { cloudMayReadSource: true } };
        expect(await publishHostedDataView({ ...input, actorAccountId: viewer.id }))
            .toMatchObject({ ok: false, code: 'data_view_access_denied' });
        expect(await db.dataView.count({ where: { id } })).toBe(0);
        expect(await publishHostedDataView(input)).toMatchObject({ ok: true, id, revision: 4 });
        expect(await publishHostedDataView(input)).toMatchObject({ ok: true, id, revision: 4 });
        expect(await db.dataView.count({ where: { id } })).toBe(1);
        expect(await publishHostedDataView({ ...input, source: { kind: 'analytics_view' as const,
            definition: { operation: 'trend', input: { metric: 'other' } } } }))
            .toMatchObject({ ok: false, code: 'data_view_revision_conflict' });
    });

    it('invalidates on a body edit, erases on deletion, and retains consent on a header edit', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const mutableArtifact = () => db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            kind: 'fixture', headerVersion: 1, bodyVersion: 1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'data-view.v1' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'original' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const artifact = await mutableArtifact();
        const publish = (viewArtifactId: string, id: string) => publishHostedDataView({
            actorAccountId: owner.id, id, viewArtifactId, viewRevision: 1,
            source: { kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } },
            consent: { cloudMayReadSource: true },
        });
        const firstId = randomUUID();
        expect(await publish(artifact.id, firstId)).toMatchObject({ ok: true });
        expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: owner.id, artifactId: artifact.id,
            header: { bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'data-view.v1', title: 'Renamed' })),
                expectedVersion: 1 } }))).toMatchObject({ ok: true });
        expect(await readHostedDataView({ actorAccountId: owner.id, id: firstId }))
            .toMatchObject({ ok: true, view: { status: 'active' } });
        expect(await inTx(tx => updateArtifactTx(tx, { actorUserId: owner.id, artifactId: artifact.id,
            body: { bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'Edited query' })),
                expectedVersion: 1 } }))).toMatchObject({ ok: true });
        expect(await readHostedDataView({ actorAccountId: owner.id, id: firstId }))
            .toMatchObject({ ok: true, view: { status: 'invalidated' } });

        const retired = await mutableArtifact();
        const secondId = randomUUID();
        expect(await publish(retired.id, secondId)).toMatchObject({ ok: true });
        expect(await deleteArtifact({ actorUserId: owner.id, artifactId: retired.id })).toMatchObject({ ok: true });
        expect(await db.dataView.findUnique({ where: { id: secondId } })).toBeNull();
    });

    it('erases a published Cloud view with its Account and retains another Account’s view', async () => {
        async function createPublishedView() {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const artifact = await viewArtifact(account.id);
            const id = randomUUID();
            await expect(publishHostedDataView({ actorAccountId: account.id, id, viewArtifactId: artifact.id,
                viewRevision: 1, source: { kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } },
                consent: { cloudMayReadSource: true } })).resolves.toMatchObject({ ok: true, id });
            return { accountId: account.id, id };
        }

        const owner = await createPublishedView();
        const other = await createPublishedView();
        await expect(deleteAccountForErasure({ accountId: owner.accountId })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.dataView.findUnique({ where: { id: owner.id } })).toBeNull();
        expect(await readHostedDataView({ actorAccountId: other.accountId, id: other.id })).toMatchObject({ ok: true });
    });
});
