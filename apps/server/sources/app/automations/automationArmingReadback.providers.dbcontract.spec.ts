import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db, initDbMysql, initDbPostgres, prismaRuntime } from '@/storage/db';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { loadAutomationArmingReadbacks } from './automationArmingGrant';

const provider = process.env.HAPPIER_DB_PROVIDER;

describe.skipIf(provider !== 'postgres' && provider !== 'mysql')('Automation arming readback on the stored JSON grant', () => {
    beforeAll(async () => {
        const url = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL
            : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!url || process.env.DATABASE_URL !== url) throw new Error('Use the disposable database contract harness');
        if (provider === 'mysql') await initDbMysql();
        else initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => await db.$disconnect());

    it('distinguishes device, hosted and kept starts using only three id reads', async () => {
        const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const armBytes = 'sealed-arm-never-read';
        try {
            const arms = [
                { name: 'device', grant: { sealedContent: armBytes } },
                { name: 'device with JSON null', grant: { issuerMode: null, sealedContent: armBytes } },
                { name: 'team', grant: { sealedContent: armBytes,
                    armingDelegation: { delegate: { kind: 'teamController', accountId: randomUUID() } } } },
                { name: 'hosted', grant: { issuerMode: 'hosted_escrow', sealedContent: armBytes } },
                { name: 'broker', grant: { issuerMode: 'private_provision_broker', brokerArm: { sealed: armBytes } } },
                { name: 'kept', grant: { issuerMode: 'kept_start' } },
                { name: 'none' },
            ];
            const rows = await Promise.all(arms.map(({ name, grant }) => db.automation.create({
                data: { accountId, name, templateVersion: 1, templateCiphertext: 'opaque',
                    ...(grant ? { armedWorkflowGrant: grant } : {}) },
                select: { id: true, name: true },
            })));
            const withoutIssuer = await db.automation.findMany({
                where: { accountId, armedWorkflowGrant: { not: prismaRuntime.DbNull },
                    AND: { armedWorkflowGrant: jsonPathEquals(['issuerMode'], prismaRuntime.AnyNull) },
                },
                select: { name: true },
            });
            expect(withoutIssuer.map(({ name }) => name).sort())
                .toEqual(['device', 'device with JSON null', 'team']);

            const selections: unknown[] = [];
            const stop = observePrismaRequests(db, { before: request => {
                if (request.model === 'Automation' && request.action === 'findMany') selections.push(request.args);
            } });
            try {
                const readbacks = await loadAutomationArmingReadbacks(accountId, rows);
                expect(Object.fromEntries(rows.map(({ id, name }) => [name, readbacks?.get(id)]))).toStrictEqual({
                    device: { kind: 'device', scope: 'own' },
                    'device with JSON null': { kind: 'device', scope: 'own' },
                    team: { kind: 'device', scope: 'team' },
                    hosted: { kind: 'hosted', scope: 'own' },
                    broker: { kind: 'hosted', scope: 'own' },
                    kept: undefined,
                    none: undefined,
                });
                expect(selections.map(args => (args as { select?: unknown }).select))
                    .toStrictEqual([{ id: true }, { id: true }, { id: true }]);
            } finally {
                stop();
            }
        } finally {
            await db.automation.deleteMany({ where: { accountId } });
            await db.account.delete({ where: { id: accountId } });
        }
    });
});
