import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { createBrokerTestAccount, createBrokerTestDatabase } from './privateBroker.testFixture';
import { privateProvisionBrokerE2bPoolCredentialBinding } from './privateProvisionBrokerPoolCredential';
import { pinPrivateProvisionBrokerFromOperator } from './privateProvisionBrokerOperator';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';

// The E2B team template list is the provider boundary; it reports each template's built size.
const e2bTemplates = (size: Readonly<{ cpuCount: number; memoryMB: number }>): typeof fetch => async (url, init) => {
    expect(String(url)).toBe('https://api.e2b.app/templates');
    // Each pin reads with the pool token the operator supplied for it.
    expect(new Headers(init?.headers).get('x-api-key')).toMatch(/^(synthetic|another)-e2b-pool-token$/);
    return Response.json([{ templateID: 'other-template', names: [], ...size, cpuCount: 16, memoryMB: 32_768 },
        { templateID: 'kwaopuy9n7z216lvk5zn', names: ['qa-team/broker-funded-template'], ...size }]);
};

describe('operator-funded provision enrollment', () => {
    it('rejects an operator destination for another Home before it can pin funding', async () => {
        const scope = { brokerId: 'private-broker', homeId: `srv_${'e'.repeat(32)}`, accountId: 'account-a',
            fundingGrantId: 'funding-template-pin' };
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId: `srv_${'f'.repeat(32)}`,
            canonicalServerUrl: 'https://home.example.test',
            revision: 1,
            endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }],
        };
        const instructions = {
            kind: 'managed_provision' as const,
            homeId: scope.homeId,
            accountId: scope.accountId,
            fundingGrantId: scope.fundingGrantId,
            billingAdjustmentKey: 'adjustment-template-pin',
            providerId: 'e2b' as const,
            e2bTemplateId: 'broker-funded-template',
            rateMicrosPerHour: 400_000,
            maxLeaseSeconds: 3_600,
            maxSpendMicros: 400_000,
            purchasedCredits: 1_000,
            homeConnectionDescriptor: descriptor,
            e2bPoolToken: 'synthetic-e2b-pool-token',
            // The bad Home identity must be refused before this deliberately
            // unusable Account proof or any private database access.
            accountRecoveryPublicKey: 'not-read',
            enrollment: null,
        };
        await expect(pinPrivateProvisionBrokerFromOperator(undefined as unknown as Pool, {
                brokerId: scope.brokerId,
                key: { keyId: 'wrap-key', publicKey: new Uint8Array(32), privateKey: new Uint8Array(32) },
                instructions,
            })).rejects.toThrow('Home connection descriptor');
    });

    it('rejects an independently unauthenticated Account before it can pin funding', async () => {
        const scope = { brokerId: 'private-broker', homeId: `srv_${'b'.repeat(32)}`, accountId: 'account-a',
            fundingGrantId: 'funding-1' };
        const accountScope = { homeId: scope.homeId, accountId: scope.accountId };
        const owner = await createBrokerTestAccount(accountScope);
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const keySeed = randomBytes(32);
        const recipient = await createXWingDraft11Recipient(keySeed);
        const key = { keyId: 'wrap-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey };
        const instructions = { kind: 'managed_provision', homeId: scope.homeId, accountId: scope.accountId,
            fundingGrantId: scope.fundingGrantId, billingAdjustmentKey: 'adjustment-1', providerId: 'e2b',
            e2bTemplateId: 'broker-funded-template', rateMicrosPerHour: 400_000, maxLeaseSeconds: 3_600,
            maxSpendMicros: 400_000, purchasedCredits: 1_000,
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: scope.homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
            e2bPoolToken: 'synthetic-e2b-pool-token',
            accountRecoveryPublicKey: owner.enrollment.binding.ed25519Pk, enrollment: owner.enrollment };
        const enroll = (request: unknown) =>
            pinPrivateProvisionBrokerFromOperator(pool, { brokerId: scope.brokerId, key, instructions: request });
        try {
            await expect(enroll({ ...instructions, enrollment: {
                ...owner.enrollment,
                possessionSignature: 'forged',
            } })).rejects.toThrow('Account enrollment');
            const store = await connectPrivateProvisionBrokerStore(pool);
            await expect(store.readEnrollment(scope)).resolves.toBeUndefined();
        } finally {
            recipient.secretKey.fill(0);
            keySeed.fill(0);
            await pool.end();
            await storage.close();
        }
    });

    it('rejects a valid Account enrollment whose funded reservation cannot cover its provider lease', async () => {
        const scope = { brokerId: 'private-broker', homeId: `srv_${'d'.repeat(32)}`, accountId: 'account-a',
            fundingGrantId: 'funding-1' };
        const owner = await createBrokerTestAccount({ homeId: scope.homeId, accountId: scope.accountId });
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const keySeed = randomBytes(32);
        const recipient = await createXWingDraft11Recipient(keySeed);
        try {
            await expect(pinPrivateProvisionBrokerFromOperator(pool, {
                brokerId: scope.brokerId,
                key: { keyId: 'wrap-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey },
                fetchProvider: e2bTemplates({ cpuCount: 2, memoryMB: 4096 }),
                instructions: { kind: 'managed_provision', homeId: scope.homeId, accountId: scope.accountId,
                    fundingGrantId: scope.fundingGrantId, billingAdjustmentKey: 'adjustment-1', providerId: 'e2b',
                    e2bTemplateId: 'broker-funded-template', rateMicrosPerHour: 400_000, maxLeaseSeconds: 3_600,
                    maxSpendMicros: 1, purchasedCredits: 1_000, e2bPoolToken: 'synthetic-e2b-pool-token',
                    homeConnectionDescriptor: { v: 1, homeServerIdentityId: scope.homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                        endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
                    accountRecoveryPublicKey: owner.enrollment.binding.ed25519Pk, enrollment: owner.enrollment },
            })).rejects.toThrow('Funding reservation');
        } finally {
            recipient.secretKey.fill(0);
            keySeed.fill(0);
            await pool.end();
            await storage.close();
        }
    });

    it('bills the tier of the template\'s actual size and refuses a template that matches no tier', async () => {
        const scope = { brokerId: 'private-broker', homeId: `srv_${'9'.repeat(32)}`, accountId: 'account-a' };
        const owner = await createBrokerTestAccount({ homeId: scope.homeId, accountId: scope.accountId });
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const keySeed = randomBytes(32);
        const recipient = await createXWingDraft11Recipient(keySeed);
        const pin = (fundingGrantId: string, size: Readonly<{ cpuCount: number; memoryMB: number }>) => pinPrivateProvisionBrokerFromOperator(pool, {
            brokerId: scope.brokerId,
            key: { keyId: 'wrap-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey },
            fetchProvider: e2bTemplates(size),
            instructions: { kind: 'managed_provision', homeId: scope.homeId, accountId: scope.accountId,
                fundingGrantId, billingAdjustmentKey: `adjustment-${fundingGrantId}`, providerId: 'e2b',
                e2bTemplateId: 'broker-funded-template', rateMicrosPerHour: 400_000, maxLeaseSeconds: 3_600,
                maxSpendMicros: 400_000, purchasedCredits: 10_000, e2bPoolToken: 'synthetic-e2b-pool-token',
                homeConnectionDescriptor: { v: 1, homeServerIdentityId: scope.homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                    endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
                accountRecoveryPublicKey: owner.enrollment.binding.ed25519Pk, enrollment: owner.enrollment },
        });
        try {
            // E2B's default template size (2 vCPU / 1 GiB) is no hosted tier.
            await expect(pin('funding-default-size', { cpuCount: 2, memoryMB: 1024 })).rejects.toThrow('matches no hosted compute tier');
            const store = await connectPrivateProvisionBrokerStore(pool);
            await expect(store.readFundingGrant({ brokerId: scope.brokerId, fundingGrantId: 'funding-default-size' })).resolves.toBeUndefined();
            await expect(store.readEnrollment({ brokerId: scope.brokerId, fundingGrantId: 'funding-default-size' })).resolves.toBeUndefined();
            await pin('funding-standard', { cpuCount: 4, memoryMB: 8192 });
            await expect(store.readFundingGrant({ brokerId: scope.brokerId, fundingGrantId: 'funding-standard' }))
                .resolves.toMatchObject({ resourceTier: 'large_4vcpu_8gb' });
        } finally {
            recipient.secretKey.fill(0);
            keySeed.fill(0);
            await pool.end();
            await storage.close();
        }
    });

    it('enrolls the E2B pool through actual broker startup without publishing its token', async () => {
        const scope = { brokerId: 'private-broker', homeId: `srv_${'c'.repeat(32)}`, accountId: 'account-a',
            fundingGrantId: 'funding-1' };
        const owner = await createBrokerTestAccount({ homeId: scope.homeId, accountId: scope.accountId });
        const storage = await createBrokerTestDatabase();
        const keySeed = randomBytes(32);
        const recipient = await createXWingDraft11Recipient(keySeed);
        const key = { keyId: 'wrap-key', publicKey: recipient.publicKey };
        const instructions = { kind: 'managed_provision', homeId: scope.homeId, accountId: scope.accountId,
            fundingGrantId: scope.fundingGrantId, billingAdjustmentKey: 'adjustment-1', providerId: 'e2b',
            e2bTemplateId: 'broker-funded-template', rateMicrosPerHour: 400_000, maxLeaseSeconds: 3_600,
            maxSpendMicros: 400_000, purchasedCredits: 1_000,
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: scope.homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
            accountRecoveryPublicKey: owner.enrollment.binding.ed25519Pk, enrollment: owner.enrollment };
        const dir = await mkdtemp(join(tmpdir(), 'happier-private-provision-pin-'));
        const keyFile = join(dir, 'broker-key');
        const pinFile = join(dir, 'operator-pin.json');
        const e2bPoolToken = 'synthetic-e2b-pool-token';
        let published = '';
        const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
            published += String(chunk);
            return true;
        });
        const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(e2bTemplates({ cpuCount: 2, memoryMB: 4096 }));
        try {
            await writeFile(keyFile, encodeBase64(keySeed, 'base64url'), 'utf8');
            await writeFile(pinFile, JSON.stringify({ ...instructions, e2bPoolToken }), 'utf8');
            const { startPrivateDeploymentBroker } = await import('./startPrivateDeploymentBroker');
            const started = startPrivateDeploymentBroker({
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL: storage.url,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID: scope.brokerId,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID: key.keyId,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE: keyFile,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PIN_FILE: pinFile,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS: `${scope.homeId}=${randomBytes(32).toString('base64url')}`,
            });
            await expect(started.then(() => undefined)).resolves.toBeUndefined();
            expect(published).not.toContain(e2bPoolToken);
            expect(JSON.parse(published)).toMatchObject({ ...scope, accountSigningPublicKey: owner.enrollment.binding.mlDsa65Pk,
                wrappingKey: { keyId: key.keyId } });
            const inspectPool = new Pool({ connectionString: storage.url });
            const store = await connectPrivateProvisionBrokerStore(inspectPool);
            try {
                await expect(store.readEnrollment(scope)).resolves.toMatchObject({ accountSigningPublicKey: owner.enrollment.binding.mlDsa65Pk });
                // The billed tier is the template's own 2 vCPU / 4 GB size.
                await expect(store.readFundingGrant(scope)).resolves.toMatchObject({ e2bTemplateId: 'broker-funded-template',
                    resourceTier: 'standard_2vcpu_4gb' });
                await expect(store.readHomeConnectionDescriptor(scope)).resolves.toMatchObject({
                    descriptor: { homeServerIdentityId: scope.homeId, canonicalServerUrl: 'https://home.example.test' },
                });
                const { rows } = await inspectPool.query<{ envelope: { keyId: string; ciphertext: string } }>(
                    'SELECT envelope FROM broker_provision_provider_credential WHERE broker_id = $1 AND provider_id = $2',
                    [scope.brokerId, 'e2b'],
                );
                expect(rows).toHaveLength(1);
                expect(JSON.stringify(rows[0])).not.toContain(e2bPoolToken);
                await expect(openPrivateBrokerCredentialV1(
                    { keyId: key.keyId, publicKey: recipient.publicKey, privateKey: recipient.secretKey },
                    privateProvisionBrokerE2bPoolCredentialBinding(scope.brokerId), rows[0]!.envelope,
                )).resolves.toBe(e2bPoolToken);
            } finally {
                await inspectPool.end();
            }
        } finally {
            stdout.mockRestore();
            providerFetch.mockRestore();
            await rm(dir, { recursive: true, force: true });
            recipient.secretKey.fill(0);
            keySeed.fill(0);
            await storage.close();
        }
    });

    it('re-pins the same E2B pool for a later reservation and leaves a refused pool without records', async () => {
        const scope = { brokerId: 'private-broker', homeId: `srv_${'a'.repeat(32)}`, accountId: 'account-a' };
        const owner = await createBrokerTestAccount({ homeId: scope.homeId, accountId: scope.accountId });
        const storage = await createBrokerTestDatabase();
        const keySeed = randomBytes(32);
        const dir = await mkdtemp(join(tmpdir(), 'happier-private-provision-repin-'));
        const keyFile = join(dir, 'broker-key');
        const pinFile = join(dir, 'operator-pin.json');
        const e2bPoolToken = 'synthetic-e2b-pool-token';
        const instructions = { kind: 'managed_provision', homeId: scope.homeId, accountId: scope.accountId,
            providerId: 'e2b', e2bTemplateId: 'broker-funded-template',
            rateMicrosPerHour: 400_000, maxLeaseSeconds: 3_600, maxSpendMicros: 400_000, purchasedCredits: 1_000,
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: scope.homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example.test' }] },
            accountRecoveryPublicKey: owner.enrollment.binding.ed25519Pk, enrollment: owner.enrollment };
        let published = '';
        const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
            published += String(chunk);
            return true;
        });
        const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(e2bTemplates({ cpuCount: 2, memoryMB: 4096 }));
        const { startPrivateDeploymentBroker } = await import('./startPrivateDeploymentBroker');
        const pin = async (fundingGrantId: string, token: string) => {
            published = '';
            await writeFile(pinFile, JSON.stringify({ ...instructions, fundingGrantId, billingAdjustmentKey: `adjustment-${fundingGrantId}`,
                e2bPoolToken: token }), 'utf8');
            await startPrivateDeploymentBroker({
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL: storage.url,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID: scope.brokerId,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID: 'wrap-key',
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE: keyFile,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PIN_FILE: pinFile,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS: `${scope.homeId}=${randomBytes(32).toString('base64url')}`,
            });
        };
        const inspectPool = new Pool({ connectionString: storage.url });
        try {
            await writeFile(keyFile, encodeBase64(keySeed, 'base64url'), 'utf8');
            await expect(pin('funding-1', e2bPoolToken)).resolves.toBeUndefined();
            await expect(pin('funding-2', e2bPoolToken)).resolves.toBeUndefined();
            expect(JSON.parse(published)).toMatchObject({ fundingGrantId: 'funding-2' });
            await expect(pin('funding-3', 'another-e2b-pool-token')).rejects.toThrow('E2B pool credential conflicts');
            const store = await connectPrivateProvisionBrokerStore(inspectPool);
            const second = { brokerId: scope.brokerId, fundingGrantId: 'funding-2' };
            await expect(store.readEnrollment(second)).resolves.toBeDefined();
            await expect(store.readFundingGrant(second)).resolves.toBeDefined();
            const refused = { brokerId: scope.brokerId, fundingGrantId: 'funding-3' };
            await expect(store.readEnrollment(refused)).resolves.toBeUndefined();
            await expect(store.readFundingGrant(refused)).resolves.toBeUndefined();
            await expect(store.readHomeConnectionDescriptor(refused)).resolves.toBeUndefined();
        } finally {
            stdout.mockRestore();
            providerFetch.mockRestore();
            await inspectPool.end();
            await rm(dir, { recursive: true, force: true });
            keySeed.fill(0);
            await storage.close();
        }
    });
});
