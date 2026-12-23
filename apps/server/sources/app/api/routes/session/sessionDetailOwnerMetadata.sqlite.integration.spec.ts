import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerSessionListingRoutes } from './registerSessionListingRoutes';

it('serves authenticated layout-one Session detail with plain selection or encrypted owner metadata', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'session-detail-owner-metadata-', initAuth: true, initEncrypt: true, initFiles: false,
    });
    try {
        harness.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1' });
        const cases = [
            {
                encryptionMode: 'plain', metadata: JSON.stringify({ v: 1 }),
                ownerMetadata: { t: 'plain', v: { v: 1, runtime: { mcpSelectionV1: {
                    v: 1, managedServersEnabled: true, forceIncludeServerIds: ['managed'], forceExcludeServerIds: [],
                } } } },
            },
            {
                encryptionMode: 'e2ee', metadata: 'encrypted-shared-metadata',
                ownerMetadata: { t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' },
            },
        ] as const;
        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            for (const { encryptionMode, metadata, ownerMetadata } of cases) {
                const owner = await db.account.create({ data: {
                    ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : { publicKey: randomUUID() }),
                    encryptionMode,
                } });
                const session = await db.session.create({ data: {
                    tag: randomUUID(), accountId: owner.id, encryptionMode, active: true, metadataLayoutVersion: 1,
                    metadata, ownerMetadata: JSON.stringify(ownerMetadata),
                } });
                const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
                const url = `/v2/sessions/${session.id}`;
                const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
                const response = await app.inject({ method: 'GET', url, headers });
                expect(response.statusCode, `${encryptionMode} Session detail`).toBe(200);
                expect(V2SessionByIdResponseSchema.parse(response.json()).session).toMatchObject({
                    id: session.id, encryptionMode, metadata, metadataLayoutVersion: 1, ownerMetadata,
                });
                const etag = `"${createHash('sha256').update(response.rawPayload).digest('hex')}"`;
                expect(response.headers.etag).toBe(etag);
                const conditional = await app.inject({ method: 'GET', url, headers: { ...headers, 'if-none-match': etag } });
                expect(conditional.statusCode).toBe(304);
                expect(conditional.body).toBe('');
            }
        }, { authentication: 'real' });
    } finally {
        await harness.close();
    }
});

it('projects the committed Home runtime placement on stopped Session detail', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'session-detail-home-placement-', initAuth: true, initEncrypt: true,
    });
    try {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const unrelated = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const data = {
            accountId: owner.id, encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
            active: false,
        };
        const hosted = await db.session.create({ data: { ...data, tag: randomUUID() } });
        const unplaced = await db.session.create({ data: { ...data, tag: randomUUID() } });
        const homeId = await getOrCreateServerIdentityId();
        await db.session.update({ where: { id: hosted.id }, data: {
            runtimeMachineTarget: {
                kind: 'home', homeId, accountId: owner.id, sessionId: hosted.id,
            },
        } });
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const unrelatedToken = await createAccountTokenForTests(unrelated.id, { kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const read = (sessionId: string, token: string) => app.inject({
                method: 'GET', url: `/v2/sessions/${sessionId}`,
                headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' },
            });
            const refused = await read(hosted.id, unrelatedToken);
            expect(refused.statusCode).toBe(404);
            const unplacedRead = await read(unplaced.id, ownerToken);
            expect(unplacedRead.statusCode).toBe(200);
            expect(V2SessionByIdResponseSchema.parse(unplacedRead.json()).session).not.toHaveProperty('runtimePlacement');
            const hostedRead = await read(hosted.id, ownerToken);
            expect(hostedRead.statusCode).toBe(200);
            expect(V2SessionByIdResponseSchema.parse(hostedRead.json()).session).toMatchObject({
                id: hosted.id, active: false, runtimePlacement: { kind: 'home' },
            });
        }, { authentication: 'real' });
    } finally {
        await harness.close();
    }
});
