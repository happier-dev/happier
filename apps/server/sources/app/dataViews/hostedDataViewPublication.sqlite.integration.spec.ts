import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { computeSavedDatabaseQueryContentDigestV1 } from '@happier-dev/database-protocol/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import Fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { decryptString } from '@/modules/encrypt';
import { createRouteTestBuilder } from '@/app/api/testkit/routeTestBuilder';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { updateArtifactTx, deleteArtifact } from '@/app/artifacts/artifactWriteService';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { inTx } from '@/storage/inTx';
import { PRESENT_USER_REQUIRED_ERROR } from '@/app/api/utils/requirePresentUser';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { invalidateHostedDataView } from './hostedDataViewInvalidationService';
import { publishHostedDataView, readHostedDataView, readHostedDataViewDeliveryBindingInTx } from './hostedDataViewPublication';

describe('hosted Data View publication', () => {
    let harness: LightSqliteHarness;
    let observeStatement: ((sql: string) => void) | undefined;
    beforeAll(async () => { harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-view-publication-', initEncrypt: true,
        onSqliteStatementAttempt: sql => observeStatement?.(sql),
    }); });
    afterAll(async () => { await harness?.close(); });

    async function viewArtifact(accountId: string, bodyVersion = 1) {
        return db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture',
            bodyVersion,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
    }

    it.each(['alert', 'digest'])('passes through the Cloud delivery consent refusal for a %s without publishing the View', async deliveryIntent => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const artifact = await viewArtifact(owner.id);
        const id = randomUUID();
        const app = Fastify().withTypeProvider<ZodTypeProvider>() as Parameters<typeof registerHostedDataViewRoutes>[0];
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => {
            request.userId = owner.id;
            request.authTokenKind = 'account';
        });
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
            const response = await app.inject({ method: 'POST', url: '/v3/data-views/hosted', payload });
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
        const app = Fastify().withTypeProvider<ZodTypeProvider>() as Parameters<typeof registerHostedDataViewRoutes>[0];
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => { request.userId = owner.id; request.authTokenKind = 'account'; });
        registerHostedDataViewRoutes(app, { ...process.env, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' });
        try {
            const { actorAccountId: _actorAccountId, source, ...body } = input;
            const payload = { ...body, sourceJson: JSON.stringify(source) };
            const malformed = await app.inject({ method: 'POST', url: '/v3/data-views/hosted',
                payload: { ...payload, sourceJson: '{' } });
            expect(malformed.statusCode, malformed.body).toBe(400);
            expect(malformed.json()).toEqual({ ok: false, code: 'data_view_invalid_request' });
            const refused = await app.inject({ method: 'POST', url: '/v3/data-views/hosted', payload });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ ok: false, code: 'terms_acceptance_required' });
            expect(await db.dataView.findUnique({ where: { id: input.id } })).toBeNull();
            const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
            const stale = await app.inject({ method: 'POST', url: '/v3/data-views/hosted',
                payload: { ...payload, viewRevision: 2, termsAcceptance } });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(await db.accountLegalAcceptance.count({ where: { accountId: owner.id } })).toBe(0);
            const accepted = await app.inject({ method: 'POST', url: '/v3/data-views/hosted', payload: { ...payload, termsAcceptance } });
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(await db.accountLegalAcceptance.findFirst({ where: { accountId: owner.id } }))
                .toMatchObject({ context: 'hosted_secret_delegation', termsVersion: HAPPIER_CLOUD_TERMS_VERSION });
            const replay = await app.inject({ method: 'POST', url: '/v3/data-views/hosted', payload });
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

    it('grants Cloud consent only for a person credential, refusing API tokens and attributing agent calls', async () => {
        // The Action executor reaches this route only through the plugin surface, after blocking approval.
        expect(getActionSpec(HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1)).toMatchObject({
            approval: { result: 'required', flow: 'blocking' }, surfaces: { plugin: true, api: false, agent: false } });
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        type Credential = Readonly<{ authTokenKind: string; authAuthority: string; externalActionExecutionAuthorized?: true }>;
        const app = Fastify().withTypeProvider<ZodTypeProvider>() as Parameters<typeof registerHostedDataViewRoutes>[0];
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        // Authentication is the verification boundary: it stamps the verified credential exactly as
        // enableAuthentication does after a signed external Action execution proof, so the route's
        // own guards decide. A direct API token never gets here (isRestrictedAuthTokenDeniedForRoute).
        app.decorate('authenticate', async (request: FastifyRequest) => {
            const credential = JSON.parse(String(request.headers['x-test-credential'])) as Credential;
            Object.assign(request, { userId: owner.id, ...credential });
        });
        registerHostedDataViewRoutes(app);
        const publish = async (credential: Credential) => {
            const artifact = await viewArtifact(owner.id);
            const id = randomUUID();
            const response = await app.inject({ method: 'POST', url: '/v3/data-views/hosted',
                headers: { 'x-test-credential': JSON.stringify(credential) },
                payload: { id, viewArtifactId: artifact.id, viewRevision: 1, consent: { cloudMayReadSource: true },
                    sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } }) } });
            return { response, row: await db.dataView.findUnique({ where: { id } }) };
        };
        try {
            // An API token or Session runner executing the consent Action is not a person.
            for (const authTokenKind of ['api_token', 'ephemeral_session_runner']) {
                const refused = await publish({ authTokenKind, authAuthority: 'account_automation', externalActionExecutionAuthorized: true });
                expect(refused.response.statusCode, authTokenKind).toBe(403);
                expect(refused.response.json()).toEqual({ error: PRESENT_USER_REQUIRED_ERROR });
                expect(refused.row).toBeNull();
            }
            // A person, and an agent's Action executor call (account_automation ceiling, gated by the
            // daemon's per-Action externalSideEffect approval), publish under the requester's Account.
            for (const credential of [{ authTokenKind: 'account', authAuthority: 'present_user' },
                { authTokenKind: 'terminal', authAuthority: 'account_automation', externalActionExecutionAuthorized: true as const }]) {
                const admitted = await publish(credential);
                expect(admitted.response.statusCode, admitted.response.body).toBe(200);
                expect(admitted.row?.accountId).toBe(owner.id);
            }
        } finally { await app.close(); }
    });

    it('records only the exact Telegram destination consent for the present-person View revision', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const artifact = await viewArtifact(owner.id);
        const id = randomUUID();
        const deliveryBinding = {
            connectionId: 'telegram-connection', connectionRevision: 3,
            destinationDigest: 'a'.repeat(64), credentialResourceId: 'telegram-bot', credentialRevision: 2,
        };
        const app = Fastify().withTypeProvider<ZodTypeProvider>() as Parameters<typeof registerHostedDataViewRoutes>[0];
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => {
            request.userId = owner.id;
            request.authTokenKind = 'account';
        });
        registerHostedDataViewRoutes(app);
        const publish = (binding: typeof deliveryBinding) => app.inject({
            method: 'POST', url: '/v3/data-views/hosted',
            payload: { id, viewArtifactId: artifact.id, viewRevision: 1, deliveryIntent: 'alert',
                consent: { cloudMayReadSource: true, deliveryBinding: binding },
                sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'checkout' } } }) },
        });
        try {
            const accepted = await publish(deliveryBinding);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect((await publish(deliveryBinding)).statusCode).toBe(200);
            const changed = await publish({ ...deliveryBinding, destinationDigest: 'b'.repeat(64) });
            expect(changed.statusCode, changed.body).toBe(409);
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
        const publish = createRouteTestBuilder({ method: 'POST', path: '/v3/data-views/hosted',
            registerRoutes(app) { registerHostedDataViewRoutes(app as never); } });
        const created = await publish.invoke({ userId: owner.id, body });
        expect(created.reply.statusCode).toBe(403);
        expect(created.response).toEqual({ ok: false, code: 'data_view_access_denied' });
        await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const missingId = await publish.invoke({ userId: owner.id, body: { ...body, id: undefined } });
        expect(missingId.reply.statusCode).toBe(400);
        expect(missingId.response).toEqual({ ok: false, code: 'data_view_invalid_request' });
        const admitted = await publish.invoke({ userId: owner.id, body });
        expect(admitted.reply.statusCode).toBe(200);
        expect(admitted.response).toMatchObject({ ok: true, revision: 1 });
        const id = (admitted.response as { id: string }).id;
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
        await expect(deleteAccountForErasure({ accountId: owner.accountId })).resolves.toEqual({ status: 'deleted' });
        expect(await db.dataView.findUnique({ where: { id: owner.id } })).toBeNull();
        expect(await readHostedDataView({ actorAccountId: other.accountId, id: other.id })).toMatchObject({ ok: true });
    });
});
