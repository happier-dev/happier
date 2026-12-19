import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { applyPostgresMigrations } from '../../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';

import { accessPendingRequesterBootstrap } from './pendingRequesterBootstrap';

type PlanNode = {
    'Node Type': string;
    'Index Name'?: string;
    'Relation Name'?: string;
    Plans?: PlanNode[];
};

function collectPlanNodes(root: PlanNode): PlanNode[] {
    const out: PlanNode[] = [];
    const visit = (node: PlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

describe('Pending requester bootstrap PostgreSQL EXPLAIN (FORMAT JSON) & parity (PGlite)', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-pending-boot-idx-pg-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'pending-requester-bootstrap-index-scan' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
        });
        initDbPostgres({
            onDriverStatement: (stmt) => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 600_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it('uses zero Seq Scan on Session, AccessKey, or SessionPendingMessage in PostgreSQL EXPLAIN and enforces fail-closed custody', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const targetInstallationId = `pg-inst-target-${randomUUID()}`;
        const targetMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: custodian.id, installationId: targetInstallationId, metadata: '{}' },
        });

        const homeId = `pg-home-${randomUUID()}`;
        const targetSession = await db.session.create({
            data: { accountId: requester.id, tag: `pg-target-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const unboundSession = await db.session.create({
            data: { accountId: requester.id, tag: `pg-unbound-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });

        await db.accessKey.create({
            data: { accountId: requester.id, machineId: targetMachine.id, sessionId: targetSession.id, data: 'binding' },
        });

        const targetLocalId = `pg-boot-local-${randomUUID()}`;
        const targetBootstrap = {
            kind: 'installation_sealed_v1' as const,
            installationId: targetInstallationId,
            ciphertext: encodeBase64(randomBytes(32), 'base64url'),
        };
        await db.sessionPendingMessage.createMany({
            data: [
                {
                    sessionId: targetSession.id,
                    localId: targetLocalId,
                    status: 'queued',
                    position: 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hi' } } },
                    requestedAction: { v: 1, kind: 'send_now' },
                    inputAdmissionReceipt: {
                        v: 1,
                        issuer: 'authenticatedAccount',
                        actorAccountId: requester.id,
                        sessionRelationship: 'owner',
                        admittedTarget: {
                            homeId,
                            accountId: requester.id,
                            sessionId: targetSession.id,
                            machineId: targetMachine.id,
                            installationId: targetInstallationId,
                        },
                    },
                    requesterBootstrap: targetBootstrap,
                },
                {
                    sessionId: unboundSession.id,
                    localId: `pg-unbound-local-${randomUUID()}`,
                    status: 'queued',
                    position: 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'unbound' } } },
                    requestedAction: { v: 1, kind: 'send_now' },
                    requesterBootstrap: targetBootstrap,
                },
            ],
        });

        // Seed 600 multi-tenant noise sessions, access keys, and pending rows so PG planner prefers index scans.
        const noiseAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const noiseMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: noiseAccount.id, installationId: `pg-inst-noise-${randomUUID()}`, metadata: '{}' },
        });
        const noiseSessions: Prisma.SessionCreateManyInput[] = Array.from({ length: 600 }, (_, index) => ({
            id: randomUUID(),
            accountId: noiseAccount.id,
            tag: `pg-noise-boot-${index}-${randomUUID()}`,
            metadata: '{}',
            encryptionMode: 'plain',
        }));
        await db.session.createMany({ data: noiseSessions });
        await db.accessKey.createMany({
            data: noiseSessions.map((row): Prisma.AccessKeyCreateManyInput => ({
                accountId: noiseAccount.id,
                machineId: noiseMachine.id,
                sessionId: row.id!,
                data: 'noise-binding',
            })),
        });
        await db.sessionPendingMessage.createMany({
            data: noiseSessions.map((row, index): Prisma.SessionPendingMessageCreateManyInput => ({
                sessionId: row.id!,
                localId: `pg-noise-local-${index}`,
                status: 'queued',
                position: 1,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'noise' } } },
                requestedAction: { v: 1, kind: 'send_now' },
                requesterBootstrap: {
                    kind: 'installation_sealed_v1',
                    installationId: noiseMachine.installationId!,
                    ciphertext: encodeBase64(randomBytes(16), 'base64url'),
                },
            })),
        });

        await db.$executeRawUnsafe('ANALYZE');

        captured.length = 0;
        captureActive = true;
        const result = await (async () => {
            try {
                return await accessPendingRequesterBootstrap({
                    custodianAccountId: custodian.id,
                    machineId: targetMachine.id,
                    installationId: targetInstallationId,
                    request: { v: 1, operation: 'list' },
                });
            } finally {
                captureActive = false;
            }
        })();

        expect(result).toEqual({
            v: 1,
            ok: true,
            bootstraps: [{
                target: {
                    homeId,
                    accountId: requester.id,
                    sessionId: targetSession.id,
                    machineId: targetMachine.id,
                    installationId: targetInstallationId,
                },
                requestId: targetLocalId,
                requesterBootstrap: targetBootstrap,
            }],
        });

        const relevant = captured.filter(stmt =>
            /^\s*SELECT\b/i.test(stmt.query)
            && (stmt.query.includes('"SessionPendingMessage"') || stmt.query.includes('"AccessKey"')),
        );
        expect(relevant.length).toBeGreaterThan(0);

        for (const stmt of relevant) {
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            const seqScans = nodes.filter(
                node =>
                    node['Node Type'] === 'Seq Scan'
                    && (
                        node['Relation Name'] === 'Session'
                        || node['Relation Name'] === 'SessionPendingMessage'
                        || node['Relation Name'] === 'AccessKey'
                    ),
            );
            expect(seqScans, `Unexpected Seq Scan on Session/SessionPendingMessage/AccessKey:\nSQL: ${stmt.query}`).toEqual([]);
        }

        // Fail-closed cross-Account / wrong-installation checks.
        expect(await accessPendingRequesterBootstrap({
            custodianAccountId: outsider.id,
            machineId: targetMachine.id,
            installationId: targetInstallationId,
            request: { v: 1, operation: 'list' },
        })).toEqual({ v: 1, ok: false });
        expect(await accessPendingRequesterBootstrap({
            custodianAccountId: custodian.id,
            machineId: targetMachine.id,
            installationId: 'wrong-installation',
            request: { v: 1, operation: 'list' },
        })).toEqual({ v: 1, ok: false });
    });
});
