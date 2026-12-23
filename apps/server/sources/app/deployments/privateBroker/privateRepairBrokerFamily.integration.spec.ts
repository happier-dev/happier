import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { createManagedBootstrapSshKeyPair } from '@happier-dev/cli-common/machines/managed';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import {
    createMachineRepairBrokerPublicEnrollmentSigningInputV1,
    MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { finishHostedAccountErasure, makeInitialOutsideAccountErasure, readOutsideAccountErasure } from '@/app/account/erasure/hostedAccountErasureRegistry';
import { pendingSelfErasurePrefix } from '@/app/account/erasure/accountErasureIntent';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { installPrivateRepairBrokerFamily } from './privateRepairBrokerFamily';
import { connectPrivateRepairBrokerStore } from './privateRepairBrokerStore';
import { startPrivateDeploymentBroker } from './startPrivateDeploymentBroker';

describe('private repair broker family', () => {
    it('stays inactive without its optional signing key and publishes only the public guest pin from operator mode', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const app = fastify();
        const keyDirectory = await mkdtemp(join(tmpdir(), 'happier-private-repair-family-'));
        const keyFile = join(keyDirectory, 'signing-key');
        const wrappingKeyFile = join(keyDirectory, 'wrapping-key');
        const pinFile = join(keyDirectory, 'operator-pin');
        const seed = new Uint8Array(randomBytes(32));
        const accountSecret = new Uint8Array(randomBytes(32));
        const accountSeed = deriveAccountSigningSeedV2(accountSecret);
        const repair = createManagedBootstrapSshKeyPair({ randomBytes: size => new Uint8Array(randomBytes(size)) });
        try {
            await expect(installPrivateRepairBrokerFamily(app, {
                pool, brokerId: 'private-broker', env: {}, authenticatedHome: () => undefined,
            })).resolves.toBe(false);

            await writeFile(keyFile, encodeBase64(seed, 'base64url'), { mode: 0o600 });
            const broker = deriveEd25519KeyPair(seed);
            const installation = deriveEd25519KeyPair(new Uint8Array(32).fill(4));
            const accountSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(accountSeed), 'base64url');
            const scope = {
                v: 1 as const, brokerId: 'private-broker', bindingId: randomUUID(), homeId: `srv_${'a'.repeat(32)}`, accountId: 'account-a',
                machineId: 'machine-a', installationId: 'installation-a', credentialRevision: 1,
            };
            const enrollmentPayload = {
                ...scope, proofLifetimeMs: 60_000, repairPublicKey: repair.publicKey,
                repairTarget: { address: 'repair.example.test', port: 2202,
                    hostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h' },
                dispatchKeyId: 'repair-dispatch-1', brokerDispatchPublicKey: encodeBase64(broker.publicKey, 'base64url'),
            };
            const enrollment = {
                ...enrollmentPayload,
                signature: encodeBase64(signEd25519Message(
                    createMachineRepairBrokerPublicEnrollmentSigningInputV1(enrollmentPayload), broker.secretKey,
                ), 'base64url'),
            };
            const env = {
                HAPPIER_PRIVATE_REPAIR_BROKER_SIGNING_KEY_FILE: keyFile,
                HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_HOME_ID: scope.homeId,
                HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_ORIGIN: 'https://test-home.invalid',
                HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN: encodeBase64(randomBytes(32), 'base64url'),
            };
            const operatorBrokerPublicKey = encodeBase64(broker.publicKey, 'base64url');
            await writeFile(pinFile, JSON.stringify({
                kind: 'machine_repair', v: 1, operatorBrokerPublicKey, enrollment, accountSigningPublicKey,
                installationPublicKey: encodeBase64(installation.publicKey, 'base64url'),
                repairPrivateKey: repair.privateKey, repairTarget: enrollmentPayload.repairTarget,
            }), { mode: 0o600 });
            await writeFile(wrappingKeyFile, randomBytes(32).toString('base64url'), { mode: 0o600 });
            let published = '';
            const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
                published += String(chunk);
                return true;
            });
            try {
                await startPrivateDeploymentBroker({
                    ...env,
                    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL: storage.url,
                    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID: scope.brokerId,
                    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID: 'wrapping-key',
                    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE: wrappingKeyFile,
                    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PIN_FILE: pinFile,
                    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS: `${scope.homeId}=${randomBytes(32).toString('base64url')}`,
                });
            } finally {
                stdout.mockRestore();
            }
            expect(JSON.parse(published)).toEqual({ v: 1, operatorBrokerPublicKey, enrollment });

            const store = await connectPrivateRepairBrokerStore(pool);
            await expect(store.read(scope.bindingId)).resolves.toMatchObject({
                enrollment, activated: false, withdrawn: false,
            });
            const occurrence = await storage.database.query(`INSERT INTO broker_repair_operation
                (binding_id, occurrence_start_date, operation_id, digest) VALUES ($1, $2, $3, $4) RETURNING operation_id`,
            [scope.bindingId, '2026-12-13', randomUUID(), 'retained-occurrence']);
            const bootstrapQueries = vi.spyOn(pool, 'query');
            try {
                await expect(installPrivateRepairBrokerFamily(app, {
                    pool, brokerId: scope.brokerId, env,
                    authenticatedHome: request => request.headers['x-private-home'] === scope.homeId ? scope.homeId : undefined,
                })).resolves.toBe(true);
                const schemaAlters = bootstrapQueries.mock.calls.filter(([statement]) =>
                    typeof statement === 'string' && /(?:^|;)\s*ALTER TABLE\b/iu.test(statement));
                expect.soft(schemaAlters.length, 'opening the installed Repair store issues no ALTER TABLE').toBe(0);
            } finally {
                bootstrapQueries.mockRestore();
            }
            await expect(store.read(scope.bindingId)).resolves.toMatchObject({ enrollment, activated: false, withdrawn: false });
            const privateColumn = await storage.database.query(`SELECT column_name FROM information_schema.columns
                WHERE table_name = 'broker_repair_binding' AND column_name = 'repair_private_key'`);
            expect(privateColumn.rows).toEqual([]);
            await expect(storage.database.query('SELECT operation_id FROM broker_repair_operation WHERE binding_id = $1',
                [scope.bindingId])).resolves.toMatchObject({ rows: occurrence.rows });

            const erase = (homeId: string, accountId: string, authenticatedHome?: string) => app.inject({
                method: 'POST', url: MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                headers: authenticatedHome ? { 'x-private-home': authenticatedHome } : {},
                payload: { operation: 'withdraw_account', homeId, accountId },
            });
            expect((await erase(scope.homeId, scope.accountId)).statusCode).toBe(403);
            expect((await erase('another-home', scope.accountId, scope.homeId)).statusCode).toBe(403);
            expect((await erase(scope.homeId, 'another-account', scope.homeId)).json()).toEqual({ kind: 'withdrawn', pending: 0 });
            await expect(store.read(scope.bindingId)).resolves.toMatchObject({ withdrawn: false });
            const home = await createLightSqliteHarness({ tempDirPrefix: 'repair-account-erasure-',
                env: { HAPPIER_SERVER_IDENTITY_ID: scope.homeId } });
            try {
                const homeEnv = { ...process.env, HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://test-broker.invalid',
                    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'synthetic-home-submission',
                    HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN: env.HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN };
                const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
                    expect(String(url)).toBe(`https://test-broker.invalid${MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1}`);
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-home-submission');
                    const response = await app.inject({ method: 'POST', url: MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                        headers: { 'x-private-home': scope.homeId, 'content-type': 'application/json' }, payload: String(init?.body) });
                    return new Response(response.body, { status: response.statusCode });
                });
                try {
                    const inactiveRepairEnv = { ...homeEnv, HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN: 'malformed-relay-token' };
                    const initial = makeInitialOutsideAccountErasure([], inactiveRepairEnv);
                    const key = pendingSelfErasurePrefix + scope.accountId;
                    const marker = await db.simpleCache.create({ data: { key, value: JSON.stringify(initial) } });
                    await expect(finishHostedAccountErasure({ accountId: scope.accountId, env: inactiveRepairEnv },
                        marker, initial)).resolves.toEqual(['private_repair']);
                    expect(upstream).not.toHaveBeenCalled();
                    await expect(store.read(scope.bindingId)).resolves.toMatchObject({ withdrawn: false });

                    const retry = await db.simpleCache.findUniqueOrThrow({ where: { key } });
                    const outside = readOutsideAccountErasure(retry.value);
                    if (!outside) throw new Error('Expected the committed outside erasure marker');
                    await expect(finishHostedAccountErasure({ accountId: scope.accountId, env: homeEnv },
                        retry, outside)).resolves.toEqual([]);
                    await expect(db.simpleCache.findUnique({ where: { key } })).resolves.toBeNull();
                    expect(upstream).toHaveBeenCalledTimes(1);
                } finally { upstream.mockRestore(); }
            } finally {
                await home.close();
            }
            expect((await erase(scope.homeId, scope.accountId, scope.homeId)).json()).toEqual({ kind: 'withdrawn', pending: 1 });
            await expect(store.read(scope.bindingId)).resolves.toMatchObject({
                withdrawn: true, cleanupResult: { kind: 'pending' }, cleanupCheckId: null, enrollment,
            });
            await expect(storage.database.query('SELECT operation_id FROM broker_repair_operation WHERE binding_id = $1',
                [scope.bindingId])).resolves.toMatchObject({ rows: occurrence.rows });
        } finally {
            seed.fill(0);
            accountSecret.fill(0);
            accountSeed.fill(0);
            await app.close();
            await pool.end();
            await rm(keyDirectory, { recursive: true, force: true });
            await storage.close();
        }
    });
});
