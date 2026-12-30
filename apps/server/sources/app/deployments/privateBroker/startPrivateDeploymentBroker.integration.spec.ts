import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it, vi } from 'vitest';

import { reserveAvailablePort } from '../../../../../../packages/tests/src/testkit/network/reserveAvailablePort';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { startPrivateDeploymentBroker } from './startPrivateDeploymentBroker';

vi.mock('@/utils/process/shutdown', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/process/shutdown')>();
    let close: Parameters<typeof actual.onShutdown>[1] | undefined;
    return {
        ...actual,
        onShutdown: (_id: string, handler: NonNullable<typeof close>) => {
            close = handler;
            return () => { close = undefined; };
        },
        awaitShutdown: async () => { await close?.(); },
    };
});

it('binds the Broker worker rental signing seed to the installed pin', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-broker-start-'));
    const wrappingSeed = randomBytes(32);
    const receiptSeed = randomBytes(32);
    const otherSeed = randomBytes(32);
    let store: Awaited<ReturnType<typeof createBrokerTestDatabase>> | undefined;
    try {
        store = await createBrokerTestDatabase();
        const keyFile = join(dir, 'wrapping');
        const receiptSeedFile = join(dir, 'receipt');
        await Promise.all([
            writeFile(keyFile, encodeBase64(wrappingSeed, 'base64url'), { mode: 0o600 }),
            writeFile(receiptSeedFile, encodeBase64(receiptSeed, 'base64url'), { mode: 0o600 }),
        ]);
        const wrapping = await createXWingDraft11Recipient(wrappingSeed);
        wrapping.secretKey.fill(0);
        const pin = {
            v: 1, brokerId: 'broker_rental', homeId: 'srv_rental', homeOrigin: 'https://cloud.example.test',
            wrappingKey: { keyId: 'key_wrapping', publicKey: encodeBase64(wrapping.publicKey, 'base64url') },
            rentalReceiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
        };
        const env: NodeJS.ProcessEnv = {
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL: store.url,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID: pin.brokerId,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID: pin.wrappingKey.keyId,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE: keyFile,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS: `${pin.homeId}=${encodeBase64(randomBytes(32), 'base64url')}`,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PROOF_LIFETIME_MS: '55000',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_RECEIPT_SEED_FILE: receiptSeedFile,
            HAPPIER_CLOUD_BROKER_PIN_JSON: JSON.stringify(pin),
        };
        const start = async (overrides: NodeJS.ProcessEnv = {}) => startPrivateDeploymentBroker({
            ...env, HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PORT: String(await reserveAvailablePort()), ...overrides,
        });

        await expect(start()).resolves.toBeUndefined();
        const mismatchedPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(otherSeed), 'base64url');
        await expect(start({ HAPPIER_CLOUD_BROKER_PIN_JSON: JSON.stringify({ ...pin, rentalReceiptPublicKey: mismatchedPublicKey }) }))
            .rejects.toThrow(/rental receipt/iu);
        await expect(start({ HAPPIER_CLOUD_BROKER_PIN_JSON: JSON.stringify({ ...pin, brokerId: 'broker_other' }) }))
            .rejects.toThrow(/rental receipt/iu);
        await expect(start({
            HAPPIER_CLOUD_BROKER_PIN_JSON: undefined,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_RECEIPT_SEED_FILE: undefined,
        })).resolves.toBeUndefined();
        await expect(start({
            HAPPIER_CLOUD_BROKER_PIN_JSON: undefined,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_RECEIPT_SEED_FILE: join(dir, 'unneeded-receipt-seed'),
        })).resolves.toBeUndefined();
        await expect(start({
            HAPPIER_CLOUD_BROKER_PIN_JSON: JSON.stringify({ ...pin, rentalReceiptPublicKey: undefined }),
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_RECEIPT_SEED_FILE: join(dir, 'unneeded-receipt-seed'),
        })).resolves.toBeUndefined();
    } finally {
        wrappingSeed.fill(0);
        receiptSeed.fill(0);
        otherSeed.fill(0);
        try {
            await store?.close();
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }
});
