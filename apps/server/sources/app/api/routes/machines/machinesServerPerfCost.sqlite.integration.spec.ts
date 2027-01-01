import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    decodeBase64,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { db } from '@/storage/db';
import * as inTxModule from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createRouteTestBuilder } from '@/app/api/testkit/routeTestBuilder';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import {
    createMachinePool,
    getMachinePoolCandidateSnapshot,
    getMachinePoolCandidateSnapshots,
} from '@/app/machines/pools/machinePoolService';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { machinesRoutes } from './machinesRoutes';
import { registerPeerMediationGrantRoutes } from './peer/mediation/registerPeerMediationGrantRoutes';
import { peerMediationGrantSigningEnv } from '@/testkit/env';

function countModels<T>(run: () => Promise<T>): Promise<{
    value: T;
    requests: Array<{ model: string | undefined; action: string }>;
}> {
    const requests: Array<{ model: string | undefined; action: string }> = [];
    const stop = observeSqliteRequests({
        before: request => {
            requests.push({ model: request.model, action: request.action });
        },
    });
    return run().then(
        value => {
            stop();
            return { value, requests };
        },
        error => {
            stop();
            throw error;
        },
    );
}

describe('Server hot-path DB query count contracts (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-mach-server-perf-cost-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.machinePoolMember.deleteMany(),
            () => db.machinePool.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it('Finding 4: POST /v1/machines/peer/mediation/route-grants batches admission and Iroh endpoint checks into 1 Machine query', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const [source, target] = await Promise.all(['a', 'b'].map(endpoint => db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: `host-${endpoint}` }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: {
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: endpoint.repeat(64) },
                },
            },
        })));
        const route = createRouteTestBuilder({
            method: 'POST',
            path: '/v1/machines/peer/mediation/route-grants',
            registerRoutes: app => registerPeerMediationGrantRoutes(app, {
                env: {
                    ...peerMediationGrantSigningEnv(),
                },
            }),
        });
        const body = {
            v: 2,
            kind: 'ephemeral_ml_dsa_65',
            ephemeralPublicKeyBase64Url: Buffer.from(new Uint8Array(1952).fill(7)).toString('base64url'),
            machineId: target.id,
            flowKind: 'tcp_tunnel',
            routeKind: 'iroh_peer',
            endpointFingerprint: 'b'.repeat(64),
            ttlMs: 60_000,
            iroh: {
                operationKind: 'tcp_tunnel',
                initiator: { kind: 'machine', machineId: source.id, endpointId: 'a'.repeat(64) },
                target: { machineId: target.id, endpointId: 'b'.repeat(64) },
            },
            scope: { kind: 'tcp_tunnel', tunnelId: randomUUID(), allowedPorts: [5432] },
        };

        const measured = await countModels(() => route.invoke({ userId: owner.id, body }));
        expect(measured.value.response).toMatchObject({ ok: true, grant: { payload: { machineId: target.id } } });
        const machineQueries = measured.requests.filter(r => r.model === 'Machine');
        expect(machineQueries).toHaveLength(1);
    });

    it('Finding 6: machinePoolService candidate snapshots read MachinePool once on both presence and io paths', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: owner.id, metadata: '{}', active: true },
        });
        const poolId = randomUUID();
        const io: MachineDaemonPresenceSocketServer = {
            in: () => ({
                fetchSockets: async () => [{ data: { clientType: 'machine-scoped', userId: owner.id, machineId: machine.id } }],
            }),
        };
        await createMachinePool({
            accountId: owner.id,
            io,
            input: {
                poolId,
                name: plainPrivateLabel('Perf pool'),
                members: [{ machineId: machine.id, enabled: true, priorityTier: 0 }],
            },
        });

        const withPresence = await countModels(() => getMachinePoolCandidateSnapshot({
            accountId: owner.id,
            poolId,
            presence: { state: 'known', machineIds: new Set([machine.id]) },
        }));
        expect(withPresence.value).toMatchObject({ ok: true });
        expect(withPresence.requests.filter(r => r.model === 'MachinePool')).toHaveLength(1);

        const withIo = await countModels(() => getMachinePoolCandidateSnapshot({
            accountId: owner.id,
            poolId,
            io,
        }));
        expect(withIo.value).toMatchObject({ ok: true });
        expect(withIo.requests.filter(r => r.model === 'MachinePool')).toHaveLength(1);

        const bulkWithIo = await countModels(() => getMachinePoolCandidateSnapshots({
            accountId: owner.id,
            poolIds: [poolId],
            io,
        }));
        expect(bulkWithIo.value.size).toBe(1);
        expect(bulkWithIo.requests.filter(r => r.model === 'MachinePool')).toHaveLength(1);
    });

    it('Finding 5: POST /v1/machines reconnect and POST /v1/machines/:id/revoke eliminate redundant Machine re-reads and extra tx', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const metadata = encodePlainMachineStoredContent({ host: 'perf-reconnect' });
        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                metadata,
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                installationId: randomUUID(),
                active: true,
            },
        });
        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const headers = {
                'x-test-user-id': owner.id,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            };

            const reconnect = await countModels(() => app.inject({
                method: 'POST',
                url: '/v1/machines',
                headers,
                payload: {
                    id: machineId,
                    metadata,
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                },
            }));
            expect(reconnect.value.statusCode).toBe(200);
            const reconnectMachineQueries = reconnect.requests.filter(r => r.model === 'Machine');
            expect(reconnectMachineQueries).toHaveLength(1);

            const inTxSpy = vi.spyOn(inTxModule, 'inTx');
            const revoke = await countModels(() => app.inject({
                method: 'POST',
                url: `/v1/machines/${machineId}/revoke`,
                headers,
            }));
            expect(revoke.value.statusCode).toBe(200);
            expect(inTxSpy).toHaveBeenCalledTimes(1);
            // Only the computer's current state for the answer; nothing is read twice.
            expect(revoke.requests.filter(r => r.model === 'Machine' && r.action === 'findUniqueOrThrow')).toHaveLength(1);
        } finally {
            await app.close();
        }
    });

    it('Finding 8: GET /access uses inReadSnapshot, idempotent setMachineAccessGrantInTx avoids duplicate reads, and replacement batches 2 machines into 1 findMany', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        const [oldMachine, replacementMachine] = await Promise.all(['old', 'new'].map(label => db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                metadata: encodePlainMachineStoredContent({ host: label }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                installationId: randomUUID(),
                active: label === 'new',
            },
        })));
        await db.machineGrant.create({
            data: {
                principalKind: 'account',
                machineId: oldMachine.id,
                accountId: grantee.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const app = createAuthenticatedTestApp();
        (app as unknown as { machineDaemonPresence: MachineDaemonPresenceSocketServer }).machineDaemonPresence = {
            in: () => ({
                fetchSockets: async () => [{
                    data: { clientType: 'machine-scoped', userId: owner.id, machineId: replacementMachine.id },
                }],
            }),
        };
        machinesRoutes(app);
        await app.ready();
        try {
            const headers = {
                'x-test-user-id': owner.id,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            };

            const snapshotSpy = vi.spyOn(inTxModule, 'inReadSnapshot');
            const accessRes = await app.inject({
                method: 'GET',
                url: `/v1/machines/${oldMachine.id}/access`,
                headers,
            });
            expect(accessRes.statusCode).toBe(200);
            expect(snapshotSpy).toHaveBeenCalledTimes(1);

            const noOpGrant = await countModels(() => inTxModule.inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: owner.id,
                machineId: oldMachine.id,
                principal: { kind: 'account', accountId: grantee.id },
                level: 'view',
            })));
            expect(noOpGrant.value).toMatchObject({ kind: 'saved' });
            expect(noOpGrant.requests.filter(r => r.model === 'MachineGrant' && r.action === 'findUnique')).toHaveLength(0);
            expect(noOpGrant.requests.filter(r => r.model === 'Machine' && r.action === 'findUnique')).toHaveLength(1);

            const replaceRes = await countModels(() => app.inject({
                method: 'POST',
                url: `/v1/machines/${oldMachine.id}/replacement`,
                headers,
                payload: { replacementMachineId: replacementMachine.id },
            }));
            expect(replaceRes.value.statusCode).toBe(200);
            const replaceMachineQueries = replaceRes.requests.filter(r => r.model === 'Machine');
            expect(replaceMachineQueries.filter(r => r.action === 'findFirst')).toHaveLength(2);
            expect(replaceMachineQueries.filter(r => r.action === 'findMany')).toHaveLength(1);
        } finally {
            await app.close();
        }
    });

    it('GET /v1/machines skips E2EE predecessor re-pair query on plain Accounts, skips capability schema parsing on revoked rows, and keeps heartbeat-invariant 304 ETag', async () => {
        const { MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } = await import('@happier-dev/protocol/machines/machinePresenceTransitionsV1');
        const { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } = await import('@happier-dev/protocol');
        const { MachineOperationProtocolCapabilitiesV1StoredReadSchema } = await import('@happier-dev/protocol/machines/operationProtocolCapabilitiesV1');

        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const plainDek = new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'));
        const metadata = encodePlainMachineStoredContent({ host: 'cost-host' });
        const now = Date.now();
        const presenceTransitions = JSON.stringify({
            firstConnectedAt: now - 60_000,
            transitions: {
                v: 1,
                revision: 1,
                online: { revision: 1, occurredAt: now - 30_000 },
                offline: null,
            },
        });
        const opsCaps = {
            irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64) },
        };
        const liveMachine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                lastActiveAt: new Date(now - 5_000),
                installationId: randomUUID(),
                metadata,
                dataEncryptionKey: plainDek,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: opsCaps,
                presenceTransitions,
            },
        });
        await db.machine.createMany({
            data: Array.from({ length: 4 }, (_, index) => ({
                id: randomUUID(),
                accountId: owner.id,
                active: false,
                lastActiveAt: new Date(now - (index + 2) * 10_000),
                revokedAt: new Date(now - (index + 2) * 10_000),
                installationId: randomUUID(),
                metadata,
                dataEncryptionKey: plainDek,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: opsCaps,
                presenceTransitions,
            })),
        });

        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        await app.ready();
        try {
            const headers = {
                'x-test-user-id': owner.id,
                accept: MACHINE_PRESENCE_EVENTS_PROJECTION_V1,
                [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1',
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            };
            const url = '/v1/machines?includeRevoked=true&revokedProjection=compact&daemonStateScope=active&pairingStatus=1&includeRentalWakeOwner=1';

            const capsSpy = vi.spyOn(MachineOperationProtocolCapabilitiesV1StoredReadSchema, 'safeParse');
            const measured = await countModels(() => app.inject({ method: 'GET', url, headers }));
            expect(measured.value.statusCode).toBe(200);
            const rows = measured.value.json() as Array<{ id: string; activeAt: number; revokedAt: number | null; operationProtocolCapabilities: unknown }>;
            expect(rows).toHaveLength(5);
            expect(rows.find(r => r.id === liveMachine.id)?.activeAt).toBe(now - 5_000);
            expect(rows.find(r => r.id === liveMachine.id)?.operationProtocolCapabilities).toMatchObject(opsCaps);
            expect(rows.filter(r => r.revokedAt !== null).every(r => r.operationProtocolCapabilities === null)).toBe(true);
            // Plain Account skips the E2EE predecessor re-pair Machine.findMany (2 Machine.findMany instead of 3).
            expect(measured.requests.filter(r => r.model === 'Machine' && r.action === 'findMany')).toHaveLength(2);
            // Capability schema parses only the 1 live row, never the 4 revoked rows.
            expect(capsSpy).toHaveBeenCalledTimes(1);

            const etag = measured.value.headers.etag;
            expect(typeof etag).toBe('string');
            // Real heartbeats advance lastActiveAt without bumping @updatedAt.
            await db.$executeRaw`UPDATE "Machine" SET "lastActiveAt" = ${new Date(now + 10_000)} WHERE "id" = ${liveMachine.id}`;
            const heartbeat304 = await app.inject({
                method: 'GET',
                url,
                headers: { ...headers, 'if-none-match': String(etag) },
            });
            expect(heartbeat304.statusCode).toBe(304);
        } finally {
            await app.close();
        }
    });
});
