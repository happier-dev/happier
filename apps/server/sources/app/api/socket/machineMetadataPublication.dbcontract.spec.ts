import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64 } from 'privacy-kit';
import { buildAccountStoredContentUpgradeRequired, evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createFakeSocket, getSocketHandler } from '../testkit/socketHarness';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from './machineSocketInstallationProof';
import { machineUpdateHandler } from './machineUpdateHandler';

const metadata = encodePlainMachineStoredContent({
    host: 'publication-host', platform: 'linux', happyCliVersion: '0.3.0',
    homeDir: '/home/publication', happyHomeDir: '/home/publication/.happier',
});
const postgres = Boolean(process.env.PG_CLUSTER_CONF_ROOT);

describe('Machine metadata publication admission', () => {
    let close: () => Promise<void>;

    beforeAll(async () => {
        if (postgres) {
            if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Expected the disposable pg_virtualenv database');
            }
            initDbPostgres();
            close = shutdownDbClient;
            await db.$connect();
        } else {
            const harness = await createLightSqliteHarness({
                tempDirPrefix: 'machine-metadata-publication-', initAuth: false, initEncrypt: false,
            });
            close = () => harness.close();
        }
    }, 120_000);

    afterAll(async () => { await close?.(); });

    async function fixture(scenario: string) {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installationId = randomUUID();
        const replacement = scenario === 'replaced'
            ? await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata } }) : null;
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, metadata, installationId,
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            revokedAt: scenario === 'revoked' ? new Date() : null,
            replacedByMachineId: replacement?.id,
        } });
        const actor = scenario === 'unauthorized'
            ? await db.account.create({ data: { encryptionMode: 'plain' } }) : owner;
        const socket = createFakeSocket({ data: {
            clientType: 'machine-scoped', machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: scenario === 'installation' ? randomUUID() : installationId,
        } });
        if (scenario !== 'upgrade') {
            writeAccountStoredContentCompatibilityForSocket(socket as unknown as Socket,
                evaluateAccountStoredContentSocketCompatibility({
                    accountStoredContentCompatibility: { v: 1, protocolVersion: 4 },
                }));
        }
        machineUpdateHandler(actor.id, socket as unknown as Socket, {
            operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } },
        });
        const next = encodePlainMachineStoredContent({
            host: 'new-host', platform: 'linux', happyCliVersion: '0.3.0',
            homeDir: '/home/publication', happyHomeDir: '/home/publication/.happier',
        });
        const publish = async () => {
            const callback = vi.fn();
            await getSocketHandler(socket, 'machine-update-metadata')({
                machineId: machine.id,
                metadata: scenario === 'invalid' ? encodePlainMachineStoredContent({}) : next,
                expectedVersion: scenario === 'stale' ? 1 : 0,
                expectedDataEncryptionKey: scenario === 'key' ? null : MACHINE_PLAIN_DATA_KEY_MARKER,
            }, callback);
            expect(callback).toHaveBeenCalledTimes(1);
            return callback.mock.calls[0]?.[0];
        };
        return { machine, publish, next };
    }

    async function measure<T>(publish: () => Promise<T>) {
        let audienceReads = 0;
        let writerLocks = 0;
        const stop = observePrismaRequests(db, { before({ action, args }) {
            if (action !== 'queryRaw' || !args || typeof args !== 'object'
                || !('query' in args) || typeof args.query !== 'string') return;
            if (args.query.includes('LEFT JOIN audience r')) audienceReads++;
            if (/FROM "Machine"[^]*FOR NO KEY UPDATE\b/.test(args.query)) writerLocks++;
        } });
        try {
            const outcome = await publish();
            return { outcome, audienceReads, writerLocks };
        } finally {
            stop();
        }
    }

    it.each([
        ['unauthorized', { result: 'error', message: 'Forbidden' }],
        ['revoked', { result: 'error', message: 'Machine revoked' }],
        ['replaced', { result: 'error', message: 'Machine replaced' }],
        ['installation', { result: 'error', message: 'Machine installation changed' }],
        ['key', { result: 'key-mismatch' }],
        ['upgrade', buildAccountStoredContentUpgradeRequired()],
        ['invalid', { result: 'error', message: 'Invalid parameters' }],
        ['stale', { result: 'version-mismatch', version: 0, metadata }],
    ])('settles %s without entering publication', async (scenario, expected) => {
        const { machine, publish } = await fixture(scenario);
        const measured = await measure(publish);
        expect(measured.outcome).toMatchObject(expected);
        expect(await db.accountChange.count({ where: { kind: 'machine', entityId: machine.id } })).toBe(0);
        expect(measured).toMatchObject({ audienceReads: 0, writerLocks: 0 });
    });

    it('publishes once and settles a competing CAS with current metadata', async () => {
        const { machine, publish, next } = await fixture('valid');
        const measured = await measure(publish);
        expect(measured).toEqual({
            outcome: { result: 'success', version: 1, metadata: next },
            audienceReads: postgres ? 2 : 1, writerLocks: postgres ? 1 : 0,
        });
        expect(await db.accountChange.count({ where: { kind: 'machine', entityId: machine.id } })).toBe(1);

        const contender = await fixture('valid');
        const outcomes = await Promise.all([contender.publish(), contender.publish()]);
        expect(outcomes).toEqual(expect.arrayContaining([
            { result: 'success', version: 1, metadata: contender.next },
            { result: 'version-mismatch', version: 1, metadata: contender.next },
        ]));
        expect(await db.machine.findUniqueOrThrow({ where: { id: contender.machine.id } }))
            .toMatchObject({ metadataVersion: 1 });
        expect(await db.accountChange.count({ where: { kind: 'machine', entityId: contender.machine.id } })).toBe(1);
    });
});
