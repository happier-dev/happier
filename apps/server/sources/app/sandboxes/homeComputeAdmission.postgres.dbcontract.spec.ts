import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerTeamRoutes } from '@/app/teams/registerTeamRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createMachinePreset } from '@/app/machines/managed/machinePresetService';
import { readDatabaseTransactionConfigFromEnv } from '@/config/databaseTransactions';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { readHomeProviderUsageInTx } from './sandboxLedger';

const homeId = `srv_${'h'.repeat(32)}`;

beforeAll(async () => {
    if (getDbProviderFromEnv(process.env, 'postgres') !== 'postgres') return;
    if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
        throw new Error('Use the disposable PostgreSQL DB-contract harness');
    }
    initDbPostgres();
    await db.$connect();
});

afterAll(async () => {
    vi.unstubAllEnvs();
    if (getDbProviderFromEnv(process.env, 'postgres') === 'postgres') await db.$disconnect();
});

it.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres').each([
    { name: 'last place', limits: { machinesAtOnce: 1 } },
    { name: 'last monthly spend', limits: { standardHourUsd: 1, monthlySpendUsd: 0.5 } },
])('admits only one of two Accounts competing for the $name', async ({ limits }) => {
    const providerId = randomUUID();
    for (const [key, value] of Object.entries({ ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId,
        HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test', HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
        HAPPIER_COMPUTE_PROVIDERS: JSON.stringify([{ id: providerId, provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, state: 'active', ...limits }]),
        HAPPIER_COMPUTE_PROVIDER_KEYS: JSON.stringify({ [providerId]: 'test-provider-key' }),
    })) vi.stubEnv(key, value);

    const requests = await Promise.all([0, 1].map(async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = randomUUID();
        expect(await createMachinePreset({ accountId: account.id, input: { homeId, id, owner: { kind: 'account', accountId: account.id },
            contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size: 'small' } } },
        } })).toMatchObject({ kind: 'saved' });
        const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id } });
        const input = { selection: { kind: 'preset', homeId, id, revision } };
        const requestId = randomUUID();
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        return { accountId: account.id, payload: { input, requestId, continuationPresent: false,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope } };
    }));

    await withAuthenticatedTestApp(machinesRoutes, async app => {
        const start = ({ accountId, payload }: typeof requests[number]) => app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit',
            headers: { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' }, payload });
        const hold = await db.$transaction(async tx => {
            // Both production requests can read the limit but cannot insert their holds until this releases.
            await tx.$executeRaw`LOCK TABLE "HostedSandboxLease" IN SHARE MODE`;
            const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
            const responses = Promise.all(requests.map(start));
            await Promise.race([vi.waitFor(async () => {
                await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
                const [{ count }] = await tx.$queryRaw<Array<{ count: number }>>`
                    SELECT COUNT(*)::int AS count FROM pg_stat_activity
                    WHERE ${pid} = ANY(pg_blocking_pids(pid)) AND query LIKE '%INSERT INTO%HostedSandboxLease%'
                `;
                expect(count).toBe(2);
            }, { timeout: 5000 }), responses.then(replies => {
                throw new Error(`Admissions settled before both reached their inserts: ${replies.map(reply => reply.statusCode).join(', ')}`);
            })]);
            return { responses };
        }, { timeout: readDatabaseTransactionConfigFromEnv(process.env, 'postgres').timeoutMs });

        const replies = await hold.responses;
        expect(replies.map(response => response.statusCode).sort()).toEqual([200, 409]);
        expect(replies.find(response => response.statusCode === 409)?.json()).toMatchObject({ code: 'spend_limit_reached' });
        expect(await db.hostedSandboxLease.count({ where: { provider: providerId } })).toBe(1);
        expect((await inTx(tx => readHomeProviderUsageInTx(tx, [providerId], new Date()))).get(providerId)).toMatchObject({ on: 1, millicredits: 0 });
    });
});

it.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('serializes Team provider remove against start', async () => {
    const providerId = randomUUID();
    for (const [key, value] of Object.entries({ ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId,
        HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test', HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
        HAPPIER_COMPUTE_PROVIDERS: '[]', HAPPIER_COMPUTE_PROVIDER_KEYS: '{}', HAPPIER_PLANS__CONFIG: 'cloud',
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
    })) vi.stubEnv(key, value);
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: teamId } = await db.team.create({ data: {
        name: 'Team removing its compute provider', paidSeats: 1, memberships: { create: { accountId, role: 'owner' } },
    } });
    await db.teamComputeProvider.create({ data: { id: providerId, teamId, position: 0, revision: 1,
        entry: { id: providerId, state: 'active', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' } },
        encryptedSecrets: Buffer.from([1]),
    } });
    const id = randomUUID();
    expect(await createMachinePreset({ accountId, input: { homeId, id, owner: { kind: 'account', accountId },
        contentEncryptionMode: 'plain', recipients: [],
        content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size: 'small', teamId } } },
    } })).toMatchObject({ kind: 'saved' });
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id } });
    const input = { selection: { kind: 'preset', homeId, id, revision } };
    const requestId = randomUUID();
    const originalActionEnvelope = { v: 1 as const, requestId, input };

    await withAuthenticatedTestApp(app => { machinesRoutes(app); registerTeamRoutes(app); }, async app => {
        const headers = { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' };
        const { removal, start } = await db.$transaction(async tx => {
            // Let removal check for standing leases, then hold its DELETE until start takes a snapshot.
            await tx.$queryRaw`SELECT id FROM "TeamComputeProvider" WHERE id = ${providerId} FOR UPDATE`;
            const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
            const waitForBlocked = async (blocker: number, queryPattern: string) => await vi.waitFor(async () => {
                await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
                const [blocked] = await tx.$queryRaw<Array<{ pid: number }>>`
                    SELECT pid FROM pg_stat_activity WHERE ${blocker} = ANY(pg_blocking_pids(pid)) AND query LIKE ${queryPattern}
                `;
                expect(blocked).toBeDefined();
                return blocked!.pid;
            }, { timeout: 5000 });
            const removal = app.inject({ method: 'POST', url: '/v1/teams/compute/providers/remove', headers,
                payload: { teamId, expectedRevision: 1, providerId } });
            const removingPid = await Promise.race([waitForBlocked(pid, '%DELETE%TeamComputeProvider%'),
                removal.then(reply => { throw new Error(`Removal settled before its DELETE: ${reply.statusCode} ${reply.body}`); })]);
            const start = app.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit', headers,
                payload: { input, requestId, continuationPresent: false,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope } });
            await Promise.race([waitForBlocked(removingPid, '%FOR%UPDATE%'),
                start.then(reply => { throw new Error(`Start settled before waiting for removal: ${reply.statusCode} ${reply.body}`); })]);
            return { removal, start };
        }, { timeout: readDatabaseTransactionConfigFromEnv(process.env, 'postgres').timeoutMs });
        const [removed, started] = await Promise.all([removal, start]);
        expect(removed.statusCode, removed.body).toBe(200);
        expect(started.statusCode, started.body).toBe(409);
        expect(await db.hostedSandboxLease.count({ where: { provider: providerId } })).toBe(0);
    });
}, 20_000);
