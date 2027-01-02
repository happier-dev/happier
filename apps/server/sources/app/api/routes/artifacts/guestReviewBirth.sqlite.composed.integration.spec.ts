import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { auth } from '@/app/auth/auth';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAcknowledgedAccountArtifactTransport, createAccountArtifactStore } from '../../../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { projectRequesterReviewKey } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext';
import { createGuestReviewBirth } from '../../../../../../ui/sources/sync/api/createGuestReviewBirth';
import { artifactsRoutes } from './artifactsRoutes';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'guest-review-birth-', initAuth: true, initEncrypt: true, initFiles: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed' } });
}, 180_000);
afterAll(async () => { if (harness) await harness.close(); });

it.each(['e2ee', 'plain'] as const)('saves the guest’s first Review with %s Account storage', async mode => {
    const enrolled = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : null;
    const guest = enrolled ?? await db.account.create({ data: { encryptionMode: 'plain' } });
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const signIn = (id: string) => auth.createToken(id, { session: randomUUID() }, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const token = await signIn(guest.id);
    const ownerToken = await signIn(owner.id);
    const reviewId = randomUUID();
    let postedFingerprint: unknown;
    let admission: number | undefined;
    await withAuthenticatedTestApp(app => {
        registerAccountEncryptionRoutes(app);
        artifactsRoutes(app);
        app.addHook('preHandler', async request => {
            if (request.method === 'POST' && request.url === '/v1/artifacts') {
                const body = request.body;
                if (body && typeof body === 'object' && 'expectedOwnerContentPublicKeyFingerprint' in body) {
                    postedFingerprint = body.expectedOwnerContentPublicKeyFingerprint;
                }
            }
        });
        app.addHook('onResponse', async (request, reply) => {
            if (request.method === 'POST' && request.url === '/v1/artifacts') admission = reply.statusCode;
        });
    }, async app => {
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const request = (path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            headers.set('Authorization', `Bearer ${token}`);
            return fetch(new URL(path, origin), { ...init, headers });
        };
        const birth = enrolled ? await createGuestReviewBirth({
            contentRoot: enrolled.cliEncryption.contentRoot, dataKey: randomBytes(32), randomBytes,
            request, homeId: enrolled.homeId, accountId: guest.id,
        }) : undefined;
        const store = createAccountArtifactStore({
            accountContent: { accountId: guest.id, encryption: null, accountE2eeCustody: undefined, accountXWingPublicKey: undefined },
            getAccountEncryptionMode: async () => mode,
            ...(birth ? { reviewKey: projectRequesterReviewKey(birth) } : {}),
        });
        const signedTransport = createAcknowledgedAccountArtifactTransport({
            read: (id, options) => store.read(id, { ...options, authorizationHeaders: async () => ({ Authorization: `Bearer ${token}` }) }),
            create: input => store.create({ ...input, authorizationHeaders: async () => ({ Authorization: `Bearer ${token}` }) }),
            update: input => store.update({ ...input, authorizationHeaders: async () => ({ Authorization: `Bearer ${token}` }) }),
        });
        await runWithServerHttpBaseUrl(origin, async () => {
            const result = await createReviewRecordPortV1(signedTransport).start({
                reviewId, title: 'Review the guest’s change', subjectKind: 'repository', sourceKind: 'direct',
                reviewerIds: ['reviewer'], startedAt: 1,
            }).catch(error => ({ error: error instanceof Error ? error.message : String(error) }));
            expect(admission, JSON.stringify(result)).toBe(200);
            if (mode === 'plain') expect(postedFingerprint).toBeUndefined();
            else expect(postedFingerprint).toEqual(birth?.recipientFingerprint);

            const asGuest = createAccountArtifactStore({ credentials: { token, encryption: enrolled?.cliEncryption ?? null },
                getAccountEncryptionMode: async () => mode });
            const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(asGuest));
            expect(await records.read(reviewId)).toMatchObject({ reviewId, rounds: [{ ordinal: 1, state: 'running' }] });
            const asOwner = await app.inject({ method: 'GET', url: `/v1/artifacts/${reviewId}`,
                headers: { authorization: `Bearer ${ownerToken}` } });
            expect(asOwner.statusCode).toBe(404);
        });
    }, { authentication: 'real' });
});
