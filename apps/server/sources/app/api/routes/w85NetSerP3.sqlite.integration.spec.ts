import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerSessionListingRoutes } from './session/registerSessionListingRoutes';
import { registerSessionFollowRoutes } from './session/registerSessionFollowRoutes';
import { projectSourceRoutes } from './projects/projectSourceRoutes';
import { registerArtifactSharedFolderRoutes } from './artifacts/registerArtifactSharedFolderRoutes';
import { userRoutes } from './user/userRoutes';
import { registerAccountSettingsHistoryRoutes } from './account/registerAccountSettingsHistoryRoutes';
import { registerAccountProfileRoute } from './account/registerAccountProfileRoute';

describe('W85 Server HTTP ETag/304 wire-size contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w85-etag-',
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('emits strong ETag and short-circuits unchanged GETs with 304 (0 body bytes) on session listing & detail routes', async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        });
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W85 Session User' },
        });
        const session = await db.session.create({
            data: {
                tag: `w85-tag-${randomUUID()}`,
                accountId: account.id,
                encryptionMode: 'plain',
                active: true,
                metadata: JSON.stringify({ path: '/repo', host: 'box', summary: 'x'.repeat(2048) }),
                metadataVersion: 1,
                agentState: JSON.stringify({ controlledByUser: false, note: 'y'.repeat(1024) }),
                agentStateVersion: 1,
            },
        });
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp(registerSessionListingRoutes, async (app) => {
            for (const url of ['/v2/sessions', '/v2/sessions/active', '/v2/sessions/archived', `/v2/sessions/${session.id}`]) {
                const first = await app.inject({ method: 'GET', url, headers });
                expect(first.statusCode, `${url}: ${first.body}`).toBe(200);
                const etag = first.headers.etag;
                expect(typeof etag, `${url} missing etag`).toBe('string');
                expect(String(etag)).toMatch(/^"[a-f0-9]{64}"$/);

                const second = await app.inject({
                    method: 'GET',
                    url,
                    headers: { ...headers, 'if-none-match': String(etag) },
                });
                expect(second.statusCode, `${url} expected 304`).toBe(304);
                expect(second.rawPayload.byteLength).toBe(0);
                expect(second.headers.etag).toBe(etag);
            }

            // Prove real mutation invalidates ETag cleanly
            const beforeDetail = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}`, headers });
            const oldEtag = String(beforeDetail.headers.etag);
            await db.session.update({
                where: { id: session.id },
                data: { metadata: JSON.stringify({ path: '/repo', host: 'box-2' }), metadataVersion: 2 },
            });
            const afterDetail = await app.inject({
                method: 'GET',
                url: `/v2/sessions/${session.id}`,
                headers: { ...headers, 'if-none-match': oldEtag },
            });
            expect(afterDetail.statusCode).toBe(200);
            expect(afterDetail.headers.etag).not.toBe(oldEtag);
        }, { authentication: 'real' });
    });

    it('emits strong ETag and 304 on session-follow, project-source, artifact-folder, user/friends, settings-history, and account profile GET routes', async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
            HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '1',
        });
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W85 Multi Route User', username: `w85_${randomUUID().slice(0, 8)}` },
        });
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp((app) => {
            registerSessionFollowRoutes(app);
            projectSourceRoutes(app);
            registerArtifactSharedFolderRoutes(app);
            userRoutes(app);
            registerAccountSettingsHistoryRoutes(app);
            registerAccountProfileRoute(app);
        }, async (app) => {
            const urls = [
                '/v2/account/session-follows',
                '/v2/account/session-delivery-mutes',
                '/v2/account/session-follow-preferences',
                '/v1/projects/sources?serverId=home-1',
                '/v1/artifact-folders',
                '/v1/friends',
                `/v1/user/${account.id}`,
                '/v2/account/settings/history',
                '/v1/account/profile',
                '/v1/account/profile?projection=self',
            ];
            for (const url of urls) {
                const first = await app.inject({ method: 'GET', url, headers });
                expect(first.statusCode, `${url}: ${first.body}`).toBe(200);
                const etag = first.headers.etag;
                expect(typeof etag, `${url} missing etag`).toBe('string');
                expect(String(etag)).toMatch(/^"[a-f0-9]{64}"$/);

                const second = await app.inject({
                    method: 'GET',
                    url,
                    headers: { ...headers, 'if-none-match': String(etag) },
                });
                expect(second.statusCode, `${url} expected 304`).toBe(304);
                expect(second.rawPayload.byteLength).toBe(0);
            }

            // Prove profile mutation invalidates ETag even though timestamp is excluded from ETag hash
            const profBefore = await app.inject({ method: 'GET', url: '/v1/account/profile', headers });
            const oldProfEtag = String(profBefore.headers.etag);
            await db.account.update({ where: { id: account.id }, data: { name: 'W85 Renamed User' } });
            const profAfter = await app.inject({
                method: 'GET',
                url: '/v1/account/profile',
                headers: { ...headers, 'if-none-match': oldProfEtag },
            });
            expect(profAfter.statusCode).toBe(200);
            expect(profAfter.headers.etag).not.toBe(oldProfEtag);
        }, { authentication: 'real' });
    });
});
