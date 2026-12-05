import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from 'privacy-kit';

import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readConfiguredGrowthWorkerRecipientSecret } from '@/app/growth/growthWorkerRecipient';
import { registerScheduledArtifactRecipientRoute } from './scheduledArtifactRecipient';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-scheduled-recipient-', initAuth: true }); }, 180_000);
afterAll(async () => { await harness?.close(); });

it('projects only the configured worker public key to an authenticated Account and refuses absent or mismatched custody', async () => {
    const keys = tweetnacl.box.keyPair();
    const publicKey = encodeBase64(keys.publicKey);
    const secretKey = encodeBase64(keys.secretKey);
    const recipientKeyId = createHash('sha256').update(keys.publicKey).digest('hex');
    const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerScheduledArtifactRecipientRoute(app);
    await app.ready();
    try {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
        const url = '/v1/artifacts/scheduled-media/recipient';
        expect((await app.inject({ url })).statusCode).toBe(401);
        const request = () => app.inject({ url, headers: { authorization: `Bearer ${token}` } });
        expect((await request()).statusCode).toBe(503);
        process.env.HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY = publicKey;
        const response = await request();
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ workerIdentity: 'growth_worker', recipientKeyId, publicKey });
        expect(readConfiguredGrowthWorkerRecipientSecret({
            HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY: publicKey,
            HAPPIER_GROWTH_WORKER_RECIPIENT_SECRET_KEY: secretKey,
        })).toMatchObject({ recipientKeyId, publicKey, secretKey: keys.secretKey });
        expect(readConfiguredGrowthWorkerRecipientSecret({
            HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY: publicKey,
            HAPPIER_GROWTH_WORKER_RECIPIENT_SECRET_KEY: encodeBase64(tweetnacl.box.keyPair().secretKey),
        })).toBeNull();
    } finally {
        delete process.env.HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY;
        await app.close();
    }
});
