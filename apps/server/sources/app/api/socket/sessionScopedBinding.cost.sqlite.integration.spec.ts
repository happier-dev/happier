import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAuthenticatedFakeSocket } from '@/app/api/testkit/socketHarness';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import {
    canCallSessionScopedRpcMethod,
    confirmSessionScopedMachineAccess,
    hasCurrentMachineAccessForSessionInTx,
    reconfirmSessionScopedMachineAccess,
    resolveSessionScopedSocketBinding,
} from './sessionScopedBinding';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('sessionScopedBinding SQL cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-session-scoped-binding-cost-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: 'srv_session-scoped-binding-cost',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    async function createPlainMachine(accountId: string, host: string) {
        return db.machine.create({
            data: {
                id: randomUUID(),
                accountId,
                metadata: encodePlainMachineStoredContent({
                    host,
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/home/guest',
                    happyHomeDir: '/home/guest/.happier',
                }),
                daemonState: encodePlainMachineStoredContent({ status: 'running' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId: randomUUID(),
            },
        });
    }

    it('hasCurrentMachineAccessForSessionInTx reuses joined AccessKey facts without N+1 Session/Machine SELECTs', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: guest.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', active: false },
        });

        const machineCount = 16;
        const machines = [];
        for (let i = 0; i < machineCount; i += 1) {
            const machine = await createPlainMachine(custodian.id, `foreign-${i}`);
            machines.push(machine);
            // Retained AccessKeys on foreign machines without current MachineAccessGrant
            // force every candidate to be evaluated before settling.
            await db.accessKey.create({
                data: { accountId: guest.id, machineId: machine.id, sessionId: session.id, data: `key-${i}` },
            });
        }

        const noneAvailable = await captureSqlTelemetry(() =>
            inTx((tx) => hasCurrentMachineAccessForSessionInTx({ tx, accountId: guest.id, sessionId: session.id })),
        );
        expect(noneAvailable.result).toBe(false);
        expect(noneAvailable.summary).toBeDefined();
        const summaryNone = noneAvailable.summary!;
        // One joined AccessKey read carries Session + Machine admission facts; zero per-key Session/Machine rereads.
        expect(countTableVerb(summaryNone, 'SELECT', 'AccessKey')).toBe(1);
        expect(countTableVerb(summaryNone, 'SELECT', 'Session')).toBeLessThanOrEqual(1);
        expect(countTableVerb(summaryNone, 'SELECT', 'Machine')).toBeLessThanOrEqual(1);

        // Granting the last machine must still resolve to true with the same O(1) AccessKey/Session/Machine read count.
        const lastMachine = machines[machines.length - 1]!;
        expect(await inTx((tx) => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id,
            machineId: lastMachine.id,
            principal: { kind: 'account', accountId: guest.id },
            level: 'view',
        }))).toMatchObject({ kind: 'saved' });

        const oneAvailable = await captureSqlTelemetry(() =>
            inTx((tx) => hasCurrentMachineAccessForSessionInTx({ tx, accountId: guest.id, sessionId: session.id })),
        );
        expect(oneAvailable.result).toBe(true);
        expect(countTableVerb(oneAvailable.summary!, 'SELECT', 'AccessKey')).toBe(1);
        expect(countTableVerb(oneAvailable.summary!, 'SELECT', 'Session')).toBeLessThanOrEqual(1);
        expect(countTableVerb(oneAvailable.summary!, 'SELECT', 'Machine')).toBeLessThanOrEqual(1);
    });

    it('reconfirmSessionScopedMachineAccess batches AccessKey lookups per account instead of N per-socket SELECTs', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grantedMachine = await createPlainMachine(custodian.id, 'granted-host');
        const revokedMachine = await createPlainMachine(custodian.id, 'revoked-host');

        for (const machine of [grantedMachine, revokedMachine]) {
            expect(await inTx((tx) => setEligibleMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id,
                machineId: machine.id,
                principal: { kind: 'account', accountId: guest.id },
                level: 'view',
            }))).toMatchObject({ kind: 'saved' });
        }

        const admittedSockets: Array<{ sessionId: string; socket: Socket; expectAllowed: boolean }> = [];
        for (let i = 0; i < 16; i += 1) {
            const machine = i < 12 ? grantedMachine : revokedMachine;
            const session = await db.session.create({
                data: { accountId: guest.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', active: false },
            });
            await db.accessKey.create({
                data: { accountId: guest.id, machineId: machine.id, sessionId: session.id, data: `binding-${i}` },
            });
            const admitted = await resolveSessionScopedSocketBinding({
                userId: guest.id,
                machineId: machine.id,
                sessionId: session.id,
            });
            if (!admitted.ok) throw new Error('Expected session-scoped admission');
            const socket = createAuthenticatedFakeSocket({
                data: { clientType: 'session-scoped', userId: guest.id, sessionScopedBinding: admitted.binding },
            }) as unknown as Socket;
            await confirmSessionScopedMachineAccess({ socket, accountId: guest.id });
            admittedSockets.push({ sessionId: session.id, socket, expectAllowed: i < 12 });
        }

        // Withdraw grant on revokedMachine (last 4 sockets must be withdrawn on reconfirm).
        expect(await inTx((tx) => removeMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id,
            machineId: revokedMachine.id,
            principal: { kind: 'account', accountId: guest.id },
        }))).toMatchObject({ kind: 'removed' });

        const captured = await captureSqlTelemetry(() =>
            reconfirmSessionScopedMachineAccess(admittedSockets.map((entry) => entry.socket)),
        );
        expect(captured.summary).toBeDefined();
        const summary = captured.summary!;
        // 16 sockets for one Account collapse into a single batched AccessKey query.
        expect(countTableVerb(summary, 'SELECT', 'AccessKey')).toBeLessThanOrEqual(2);

        for (const entry of admittedSockets) {
            const allowed = await canCallSessionScopedRpcMethod({
                socket: entry.socket,
                accountId: guest.id,
                method: `${entry.sessionId}:execution.run.start`,
            });
            expect(allowed).toBe(entry.expectAllowed);
        }
    });
});
