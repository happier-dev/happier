import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRouteTestBuilder } from '@/app/api/testkit/routeTestBuilder';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerHostedDataViewInvalidationRoute } from './hostedDataViewInvalidationRoute';

describe('hosted Data View invalidation route', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-view-invalidation-', initAuth: true }); });
    afterAll(async () => { await harness?.close(); });

    it('admits an Artifact editor, refuses a Team viewer and another Account, and keeps retries and stale edits safe', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Hosted view editors' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
            { teamId: team.id, accountId: viewer.id, role: 'member' },
        ] });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id, kind: 'fixture',
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: artifact.id,
            accountId: member.id, accessLevel: 'edit', createdByAccountId: owner.id } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: artifact.id,
            accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const view = await db.dataView.create({ data: {
            accountId: owner.id, visibleTeamId: team.id, sourceKind: 'database_query',
            sourceRef: { kind: 'saved_database_query', revision: 3 }, revision: 3, viewArtifactId: artifact.id,
            hostedSourceCiphertext: Buffer.from('sealed'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const route = createRouteTestBuilder({ method: 'POST', path: '/v3/data-views/hosted/invalidate',
            defaultRequest: { authTokenKind: 'account', authAuthority: 'account_automation' },
            registerRoutes(app) { registerHostedDataViewInvalidationRoute(app as never); } });
        const body = { hostedDataViewId: view.id, viewRevision: 4 };
        const denied = await route.invoke({ userId: outsider.id, body });
        expect(denied.reply.statusCode).toBe(403);
        expect(denied.response).toEqual({ ok: false, code: 'data_view_access_denied' });
        expect((await db.dataView.findUniqueOrThrow({ where: { id: view.id } })).invalidatedAt).toBeNull();
        const viewOnly = await route.invoke({ userId: viewer.id, body });
        expect(viewOnly.reply.statusCode).toBe(403);
        expect(viewOnly.response).toEqual({ ok: false, code: 'data_view_access_denied' });
        expect((await db.dataView.findUniqueOrThrow({ where: { id: view.id } })).invalidatedAt).toBeNull();
        const first = await route.invoke({ userId: member.id, body });
        expect(first.reply.statusCode).toBe(200);
        expect(first.response).toEqual({ ok: true, status: 'invalidated' });
        const invalidatedAt = (await db.dataView.findUniqueOrThrow({ where: { id: view.id } })).invalidatedAt;
        expect(invalidatedAt).not.toBeNull();
        const replay = await route.invoke({ userId: owner.id, body });
        expect(replay.response).toEqual({ ok: true, status: 'already_invalidated' });
        expect((await db.dataView.findUniqueOrThrow({ where: { id: view.id } })).invalidatedAt).toEqual(invalidatedAt);
        const differentRevision = await route.invoke({ userId: owner.id, body: { ...body, viewRevision: 5 } });
        expect(differentRevision.reply.statusCode).toBe(409);
        expect(differentRevision.response).toEqual({ ok: false, code: 'data_view_revision_conflict' });
        const stale = await route.invoke({ userId: owner.id, body: { ...body, viewRevision: 3 } });
        expect(stale.reply.statusCode).toBe(409);
        expect(stale.response).toEqual({ ok: false, code: 'data_view_revision_conflict' });
        const missing = await route.invoke({ userId: owner.id, body: { hostedDataViewId: randomUUID(), viewRevision: 4 } });
        expect(missing.reply.statusCode).toBe(404);
        expect(missing.response).toEqual({ ok: false, code: 'data_view_not_found' });

        const actionRequest = bindHomeDomainActionHttpRequestV1(HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, body);
        const agentRequesterToken = await auth.createToken(member.id, undefined, {
            kind: 'terminal', authority: 'account_automation', signIn: { none: 'readiness' },
        });
        const foreignToken = await auth.createToken(outsider.id, undefined, {
            kind: 'terminal', authority: 'account_automation', signIn: { none: 'readiness' },
        });
        await withAuthenticatedTestApp(registerHostedDataViewInvalidationRoute, async app => {
            const admitted = await app.inject({ method: actionRequest.method as 'POST', url: actionRequest.path,
                headers: { authorization: `Bearer ${agentRequesterToken}`, 'content-type': 'application/json' }, payload: JSON.stringify(actionRequest.body) });
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json()).toEqual({ ok: true, status: 'already_invalidated' });
            const foreign = await app.inject({ method: actionRequest.method as 'POST', url: actionRequest.path,
                headers: { authorization: `Bearer ${foreignToken}`, 'content-type': 'application/json' }, payload: JSON.stringify(actionRequest.body) });
            expect(foreign.statusCode, foreign.body).toBe(403);
            expect(foreign.json()).toEqual({ ok: false, code: 'data_view_access_denied' });
        }, { authentication: 'real' });
    });
});
