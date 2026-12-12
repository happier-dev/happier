import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/machines/managed/repairBrokerV1';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

describe('isolated worker repair enrollment', () => {
    it('serves the enrolled Home with the existing isolated worker transport identity', async () => {
        const storage = await createBrokerTestDatabase();
        const keyDirectory = await mkdtemp(join(tmpdir(), 'happier-private-repair-key-'));
        const keyFile = join(keyDirectory, 'key');
        const homeId = `srv_${'a'.repeat(32)}`;
        const peerHomeId = `srv_${'b'.repeat(32)}`;
        const token = randomBytes(32).toString('base64url');
        const peerToken = randomBytes(32).toString('base64url');
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        let closeBroker: (() => Promise<void>) | undefined;
        try {
            await writeFile(keyFile, randomBytes(32).toString('base64url'), { mode: 0o600 });
            const settings = { databaseUrl: storage.url, brokerId: 'private-broker',
                key: { keyId: 'wrap-key', publicKey, privateKey },
                submissionTokens: [{ homeId, token }, { homeId: peerHomeId, token: peerToken }],
                repairEnv: {
                    HAPPIER_PRIVATE_REPAIR_BROKER_SIGNING_KEY_FILE: keyFile,
                    HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_HOME_ID: homeId,
                    HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_ORIGIN: 'https://test-home.invalid',
                    HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN: randomBytes(32).toString('base64url'),
                },
            };
            const broker = await createPrivateDeploymentBroker(settings);
            closeBroker = broker.close;
            const lookup = (submissionToken: string) => broker.app.inject({
                method: 'POST',
                url: MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${submissionToken}` },
                payload: { operation: 'read_public_enrollment', homeId, accountId: 'account-a', machineId: 'machine-a' },
            });
            expect((await lookup(peerToken)).statusCode).toBe(403);
            const owned = await lookup(token);
            expect(owned.statusCode).toBe(200);
            expect(owned.json()).toEqual({ kind: 'not_enrolled' });
        } finally {
            privateKey.fill(0);
            await closeBroker?.();
            await rm(keyDirectory, { recursive: true, force: true });
            await storage.close();
        }
    });
});
