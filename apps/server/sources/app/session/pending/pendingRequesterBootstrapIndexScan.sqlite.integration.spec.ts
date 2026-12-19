import { randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { accessPendingRequesterBootstrap } from './pendingRequesterBootstrap';

function countTopLevelFromTable(statements: readonly DriverStatement[], tableName: string): number {
    const pattern = new RegExp(
        `^\\s*SELECT\\b[\\s\\S]*?\\bFROM\\s+(?:[\`"]?main[\`"]?\\.)?[\`"]?${tableName}[\`"]?(?![A-Za-z0-9_])`,
        'i',
    );
    return statements.filter(stmt => {
        let topLevel = '';
        let depth = 0;
        for (const ch of stmt.query) {
            if (ch === '(') depth += 1;
            else if (ch === ')') depth = Math.max(0, depth - 1);
            else if (depth === 0) topLevel += ch;
        }
        return pattern.test(topLevel);
    }).length;
}

describe('Pending requester bootstrap index scan & authorization parity (SQLite)', () => {
    const captured: DriverStatement[] = [];
    let captureActive = false;
    let connectSpy: ReturnType<typeof vi.spyOn> | undefined;
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        const originalConnect = SqliteDriverAdapterFactory.prototype.connect;
        connectSpy = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
            .mockImplementation(async function (this: SqliteDriverAdapterFactory) {
                const adapter = await originalConnect.call(this);
                const record = (q: { sql: string; args: readonly unknown[] }) => {
                    if (captureActive) captured.push({ query: q.sql, params: [...q.args] });
                };
                const origQueryRaw = adapter.queryRaw.bind(adapter);
                adapter.queryRaw = async (q) => {
                    const res = await origQueryRaw(q);
                    record(q);
                    return res;
                };
                const origStartTx = adapter.startTransaction.bind(adapter);
                adapter.startTransaction = async (isolationLevel) => {
                    const tx = await origStartTx(isolationLevel);
                    const origTxQueryRaw = tx.queryRaw.bind(tx);
                    tx.queryRaw = async (q) => {
                        const res = await origTxQueryRaw(q);
                        record(q);
                        return res;
                    };
                    return tx;
                };
                return adapter;
            });

        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'happier-pending-boot-idx-sqlite-',
            initAuth: false,
        });
    }, 600_000);

    afterAll(async () => {
        try {
            await sqlite?.close();
        } finally {
            connectSpy?.mockRestore();
        }
    });

    it('seeks AccessKey and SessionPendingMessage without scanning Session (before & after ANALYZE) and preserves fail-closed custody', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const targetInstallationId = `inst-target-${randomUUID()}`;
        const otherInstallationId = `inst-other-${randomUUID()}`;
        const emptyInstallationId = `inst-empty-${randomUUID()}`;

        const targetMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: custodian.id, installationId: targetInstallationId, metadata: '{}' },
        });
        const otherMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: custodian.id, installationId: otherInstallationId, metadata: '{}' },
        });
        const emptyMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: custodian.id, installationId: emptyInstallationId, metadata: '{}' },
        });

        const homeId = `home-${randomUUID()}`;
        const makeBootstrap = (installationId: string) => ({
            kind: 'installation_sealed_v1' as const,
            installationId,
            ciphertext: encodeBase64(randomBytes(32), 'base64url'),
        });
        const makeReceipt = (accountId: string, sessionId: string, machineId: string, installationId: string) => ({
            v: 1 as const,
            issuer: 'authenticatedAccount' as const,
            actorAccountId: accountId,
            sessionRelationship: 'owner' as const,
            admittedTarget: { homeId, accountId, sessionId, machineId, installationId },
        });

        const targetSession = await db.session.create({
            data: { accountId: requester.id, tag: `target-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const unboundSession = await db.session.create({
            data: { accountId: requester.id, tag: `unbound-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const otherMachineSession = await db.session.create({
            data: { accountId: requester.id, tag: `other-machine-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });

        await db.accessKey.createMany({
            data: [
                { accountId: requester.id, machineId: targetMachine.id, sessionId: targetSession.id, data: 'binding-target' },
                { accountId: requester.id, machineId: otherMachine.id, sessionId: otherMachineSession.id, data: 'binding-other' },
            ],
        });

        const targetLocalId = `boot-target-${randomUUID()}`;
        const unboundLocalId = `boot-unbound-${randomUUID()}`;
        const otherLocalId = `boot-other-${randomUUID()}`;
        const targetBootstrap = makeBootstrap(targetInstallationId);

        await db.sessionPendingMessage.createMany({
            data: [
                {
                    sessionId: targetSession.id,
                    localId: targetLocalId,
                    status: 'queued',
                    position: 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hi' } } },
                    requestedAction: { v: 1, kind: 'send_now' },
                    inputAdmissionReceipt: makeReceipt(requester.id, targetSession.id, targetMachine.id, targetInstallationId),
                    requesterBootstrap: targetBootstrap,
                },
                {
                    sessionId: unboundSession.id,
                    localId: unboundLocalId,
                    status: 'queued',
                    position: 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'unbound' } } },
                    requestedAction: { v: 1, kind: 'send_now' },
                    inputAdmissionReceipt: makeReceipt(requester.id, unboundSession.id, targetMachine.id, targetInstallationId),
                    requesterBootstrap: makeBootstrap(targetInstallationId),
                },
                {
                    sessionId: otherMachineSession.id,
                    localId: otherLocalId,
                    status: 'queued',
                    position: 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'other' } } },
                    requestedAction: { v: 1, kind: 'send_now' },
                    inputAdmissionReceipt: makeReceipt(requester.id, otherMachineSession.id, otherMachine.id, otherInstallationId),
                    requesterBootstrap: makeBootstrap(otherInstallationId),
                },
            ],
        });

        // Seed 350 multi-tenant noise sessions, access keys, and pending rows to expose any full Session/Pending scan.
        const noiseAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const noiseMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: noiseAccount.id, installationId: `inst-noise-${randomUUID()}`, metadata: '{}' },
        });
        const noiseSessions: Prisma.SessionCreateManyInput[] = Array.from({ length: 350 }, (_, index) => ({
            id: randomUUID(),
            accountId: noiseAccount.id,
            tag: `noise-boot-${index}-${randomUUID()}`,
            metadata: '{}',
            encryptionMode: 'plain',
        }));
        for (const chunk of portableQueryChunks({ values: noiseSessions, bindingsPerValue: 5 })) {
            await db.session.createMany({ data: [...chunk] });
        }
        const noiseAccessKeys: Prisma.AccessKeyCreateManyInput[] = noiseSessions.map(session => ({
            accountId: noiseAccount.id,
            machineId: noiseMachine.id,
            sessionId: session.id!,
            data: 'noise-binding',
        }));
        for (const chunk of portableQueryChunks({ values: noiseAccessKeys, bindingsPerValue: 4 })) {
            await db.accessKey.createMany({ data: [...chunk] });
        }
        const noisePending: Prisma.SessionPendingMessageCreateManyInput[] = noiseSessions.map((session, index) => ({
            sessionId: session.id!,
            localId: `noise-local-${index}`,
            status: 'queued',
            position: 1,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'noise' } } },
            requestedAction: { v: 1, kind: 'send_now' },
            requesterBootstrap: makeBootstrap(noiseMachine.installationId!),
        }));
        for (const chunk of portableQueryChunks({ values: noisePending, bindingsPerValue: 7 })) {
            await db.sessionPendingMessage.createMany({ data: [...chunk] });
        }

        const assertListPlan = async (phase: string) => {
            captured.length = 0;
            captureActive = true;
            const res = await (async () => {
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

            expect(res, `${phase}: exact target bootstrap`).toEqual({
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
                && /[`"]?(?:SessionPendingMessage|AccessKey|Session)[`"]?(?![A-Za-z0-9_])/.test(stmt.query),
            );
            expect(relevant.length, `${phase}: expected captured SQL statements`).toBeGreaterThan(0);

            for (const stmt of relevant) {
                const planRows = await db.$queryRawUnsafe<Array<{ detail: string }>>(
                    `EXPLAIN QUERY PLAN ${stmt.query}`,
                    ...stmt.params,
                );
                const details = planRows.map(row => row.detail);
                const forbiddenAliases = new Set<string>(['Session', 'SessionPendingMessage', 'AccessKey']);
                for (const match of stmt.query.matchAll(
                    /[`"]?(?:Session|SessionPendingMessage|AccessKey)[`"]?\s+(?:AS\s+)?[`"]?([A-Za-z_]\w*)[`"]?(?![A-Za-z0-9_])/gi,
                )) {
                    if (match[1]) forbiddenAliases.add(match[1]);
                }
                const badScans = details.filter(detail => {
                    const scanMatch = /\bSCAN\s+(?:(?:[`"]?main[`"]?\.)?[`"]?([A-Za-z_]\w*)[`"]?)/i.exec(detail);
                    return Boolean(scanMatch?.[1] && forbiddenAliases.has(scanMatch[1]));
                });
                expect(
                    badScans,
                    `${phase}: unexpected SCAN on Session/SessionPendingMessage/AccessKey:\nSQL: ${stmt.query}\nPLAN:\n${details.join('\n')}`,
                ).toEqual([]);
            }
        };

        await assertListPlan('sqlite-before-analyze');
        await db.$executeRawUnsafe('ANALYZE');
        await assertListPlan('sqlite-after-analyze');

        // Empty-machine reconnect must short-circuit with zero SessionPendingMessage reads.
        captured.length = 0;
        captureActive = true;
        const emptyResult = await (async () => {
            try {
                return await accessPendingRequesterBootstrap({
                    custodianAccountId: custodian.id,
                    machineId: emptyMachine.id,
                    installationId: emptyInstallationId,
                    request: { v: 1, operation: 'list' },
                });
            } finally {
                captureActive = false;
            }
        })();
        expect(emptyResult).toEqual({ v: 1, ok: true, bootstraps: [] });
        expect(countTopLevelFromTable(captured, 'SessionPendingMessage')).toBe(0);

        // Fail-closed authorization checks: outsider custodian, wrong installation, unbound session, consume lifecycle.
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

        expect(await accessPendingRequesterBootstrap({
            custodianAccountId: custodian.id,
            machineId: targetMachine.id,
            installationId: targetInstallationId,
            request: { v: 1, operation: 'list', sessionId: unboundSession.id },
        })).toEqual({ v: 1, ok: true, bootstraps: [] });

        expect(await accessPendingRequesterBootstrap({
            custodianAccountId: custodian.id,
            machineId: targetMachine.id,
            installationId: targetInstallationId,
            request: { v: 1, operation: 'consume', sessionId: unboundSession.id, requestId: unboundLocalId },
        })).toEqual({ v: 1, ok: false });

        expect(await accessPendingRequesterBootstrap({
            custodianAccountId: custodian.id,
            machineId: targetMachine.id,
            installationId: targetInstallationId,
            request: { v: 1, operation: 'consume', sessionId: targetSession.id, requestId: targetLocalId },
        })).toEqual({ v: 1, ok: true });

        expect(await accessPendingRequesterBootstrap({
            custodianAccountId: custodian.id,
            machineId: targetMachine.id,
            installationId: targetInstallationId,
            request: { v: 1, operation: 'list' },
        })).toEqual({ v: 1, ok: true, bootstraps: [] });
    });
});
