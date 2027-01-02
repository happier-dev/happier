import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { listDirectRunClaimDeadlines } from './automationClaimService';

let harness: LightSqliteHarness;
const originalPrepare = DatabaseSync.prototype.prepare;

function readCharacters(): number {
    const match = /^rchar:\s+(\d+)$/m.exec(readFileSync('/proc/self/io', 'utf8'));
    if (!match) throw new Error('Missing Linux read byte count');
    return Number(match[1]);
}

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-worker-deadlines-',
        initAuth: false, initEncrypt: false, initFiles: false,
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

it('bounds worker deadline lookups to Runs assigned to the requesting machine', async () => {
    const dueAt = new Date('2027-01-01T10:00:00Z');
    const leaseExpiresAt = new Date('2027-01-01T10:01:00Z');
    const direct = { originKind: 'direct', causeKind: null, workflowAcceptedSnapshotEnvelope: '{}' } as const;
    const owner = await db.account.create({ data: { id: 'other', publicKey: 'deadlines-test', encryptionMode: 'plain' } });
    const automation = await db.automation.create({ data: {
        accountId: owner.id, name: 'Deadlines test', targetType: 'new_session', templateCiphertext: '{}',
    } });
    const fromAutomation = { originKind: 'automation', automationId: automation.id, causeKind: 'manual', causeOccurredAt: dueAt } as const;
    const own = { ...direct, accountId: 'owner', state: 'running', workflowCustodyState: 'pending', leaseExpiresAt } as const;
    const foreign = { ...direct, accountId: owner.id, state: 'queued', workflowCustodyState: 'pending' } as const;
    const pressed = { binding: { restrictedWorkflowStart: true } };
    const kept = { keptStart: { v: 1 } };
    const machineId = 'machine';
    const installationId = 'installation';
    const add = (
        id: string, run: Omit<Prisma.AutomationRunUncheckedCreateInput, 'dueAt' | 'scheduledAt'>,
        assignment: Omit<Prisma.AutomationRunAssignmentCreateManyInput, 'runId' | 'machineId'> & { machineId?: string } = {},
    ) => db.automationRun.create({
        data: {
            id, ...run, dueAt, scheduledAt: dueAt,
            assignments: { create: { machineId, admittedMachineInstallationId: installationId, ...assignment } },
        },
        select: { id: true },
    });
    await db.automationRun.createMany({ data: Array.from({ length: 64 }, (_, i) => ({
        id: `unassigned-${i}`, ...own, dueAt, scheduledAt: dueAt,
    })) });
    await add('01-own', own, { admittedMachineInstallationId: 'previous-installation' });
    await add('02-pause', { ...own, state: 'pause_requested' });
    await add('03-pressed', foreign, { restrictedRunGrant: pressed });
    await add('04-kept', { ...foreign, ...fromAutomation }, { restrictedRunGrant: kept });
    await add('05-foreign-lease', { ...foreign, state: 'claimed', leaseExpiresAt }, { restrictedRunGrant: kept });
    await add('06-wrong-installation', foreign, { admittedMachineInstallationId: 'elsewhere', restrictedRunGrant: kept });
    await add('07-not-kept', { ...foreign, ...fromAutomation }, { restrictedRunGrant: pressed });
    await add('08-terminal', { ...foreign, state: 'cancelled' }, { restrictedRunGrant: kept });
    await add('09-wrong-machine', own, { machineId: 'elsewhere' });
    await add('10-no-custody', { ...foreign, ...fromAutomation, workflowCustodyState: null }, { restrictedRunGrant: kept });
    await add('11-no-lease', { ...own, leaseExpiresAt: null });
    await add('12-expired-lease', { ...own, leaseExpiresAt: new Date(dueAt.getTime() - 1_000) });
    await add('13-number-is-not-a-pressed-grant', foreign, {
        restrictedRunGrant: { binding: { restrictedWorkflowStart: 1 } },
    });
    await add('14-boolean-is-not-a-kept-grant', { ...foreign, ...fromAutomation }, {
        restrictedRunGrant: { keptStart: { v: true } },
    });

    const lease = (runId: string) => ({ runId, nextClaimAt: leaseExpiresAt.getTime() });
    const due = (runId: string) => ({ runId, nextClaimAt: dueAt.getTime() });
    const ownDeadlines = [lease('01-own'), lease('02-pause'), due('12-expired-lease')];
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    let queries: string[];
    try {
        expect(JSON.stringify(await listDirectRunClaimDeadlines({ accountId: 'owner', machineId })))
            .toBe(JSON.stringify(ownDeadlines));
        expect(JSON.stringify(await listDirectRunClaimDeadlines({ accountId: 'owner', machineId, installationId })))
            .toBe(JSON.stringify([...ownDeadlines.slice(0, 2), due('03-pressed'), due('04-kept'), lease('05-foreign-lease'), due('12-expired-lease')]));
        expect(await listDirectRunClaimDeadlines({ accountId: 'owner', machineId: 'unassigned', installationId })).toEqual([]);

        queries = prepare.mock.calls.map(([sql]) => sql)
            .filter(sql => /^\s*SELECT\b/i.test(sql) && sql.includes('AutomationRun'));
    } finally {
        prepare.mockRestore();
    }

    const connection = new DatabaseSync(harness.dbPath);
    try {
        expect(queries.length).toBeGreaterThan(0);
        const plan = queries.flatMap(sql => {
            expect(sql).not.toContain('workflowAcceptedSnapshotEnvelope');
            return connection.prepare(`EXPLAIN QUERY PLAN ${sql}`)
                .all(...Array.from(sql.matchAll(/\?/g), () => null))
                .map(row => String(row.detail));
        });
        expect(plan.join('\n')).not.toMatch(/\bSCAN\s+(?:main\.)?AutomationRun\b/i);
        const expectStateFirst = (details: string[]) => {
            const joined = details.join('\n');
            expect(joined).toMatch(/SEARCH .*AutomationRun_accountId_state_dueAt_idx .*accountId=\?.*state=\?/i);
            expect(joined).toMatch(/SEARCH .*AutomationRun_state_dueAt_idx .*state=\?/i);
            expect(joined).toMatch(/SEARCH .*AutomationRunAssignment.*\(runId=\? AND machineId=\?\)/i);
            expect(joined).not.toContain('AutomationRunAssignment_machineId_priority_idx');
        };
        expect(connection.prepare("SELECT name FROM sqlite_master WHERE name = 'sqlite_stat1'").get()).toBeUndefined();
        expectStateFirst(plan);
        connection.exec('ANALYZE');
        expectStateFirst(queries.flatMap(sql => connection.prepare(`EXPLAIN QUERY PLAN ${sql}`)
            .all(...Array.from(sql.matchAll(/\?/g), () => null))
            .map(row => String(row.detail))));
    } finally {
        connection.close();
    }
});

it.runIf(process.platform === 'linux')('does not open the finished Run history for a Machine deadline refresh', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keeper = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: 'large-history', accountId: owner.id, metadata: '{}' } });
    const installationId = 'installed';
    const dueAt = new Date('2027-01-01T10:00:00Z');
    const due = { scheduledAt: dueAt, dueAt, originKind: 'direct', causeKind: null } as const;
    const run = await db.automationRun.create({ data: { ...due, accountId: keeper.id, state: 'queued',
        workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}', assignments: { create: {
            machineId: machine.id, admittedMachineInstallationId: installationId,
            restrictedRunGrant: { binding: { restrictedWorkflowStart: true } },
        } },
    } });
    const connection = new DatabaseSync(harness.dbPath);
    try {
        const measure = async () => {
            const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
            let bytes = 0;
            prepare.mockImplementation(function (this: DatabaseSync, sql: string) {
                if (/^\s*SELECT\b/i.test(sql) && sql.includes('AutomationRun')) {
                    originalPrepare.call(this, 'PRAGMA shrink_memory').all();
                }
                const statement = originalPrepare.call(this, sql);
                if (/^\s*SELECT\b/i.test(sql) && sql.includes('AutomationRun')) {
                    const all = statement.all;
                    statement.all = function (...args: readonly unknown[]): ReturnType<typeof all> {
                        const before = readCharacters();
                        try {
                            return Reflect.apply(all, this, args);
                        } finally {
                            bytes += readCharacters() - before;
                        }
                    };
                }
                return statement;
            });
            try {
                const result = await listDirectRunClaimDeadlines({ accountId: owner.id, machineId: machine.id, installationId });
                expect(result).toEqual([{ runId: run.id, nextClaimAt: dueAt.getTime() }]);
                return bytes;
            } finally {
                prepare.mockRestore();
            }
        };
        const before = await measure();
        const payload = JSON.stringify({ program: 'x'.repeat(1_000_000) });
        for (let n = 0; n < 20; n += 1) {
            await db.automationRun.create({ data: {
                ...due, accountId: n % 2 === 0 ? owner.id : keeper.id, state: 'succeeded',
                workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: payload,
                assignments: { create: { machineId: machine.id, admittedMachineInstallationId: installationId } },
            } });
        }
        const after = await measure();
        const pageSize = Number(connection.prepare('PRAGMA page_size').get()?.page_size);
        expect(before).toBeGreaterThan(0);
        // Allow index and B-tree traversal overhead, independent of the stored programs.
        expect(after - before).toBeLessThan(32 * pageSize);
    } finally {
        connection.close();
    }
});

it.runIf(process.platform === 'linux')('avoids reading live Run programs assigned to another Machine in every deadline arm', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const keeper = await db.account.create({ data: { encryptionMode: 'plain' } });
    const [idle, busy] = await Promise.all([
        db.machine.create({ data: { id: 'deadline-live-idle', accountId: owner.id, metadata: '{}' } }),
        db.machine.create({ data: { id: 'deadline-live-busy', accountId: owner.id, metadata: '{}' } }),
    ]);
    const automation = await db.automation.create({ data: {
        accountId: owner.id, name: 'Live deadline test', targetType: 'new_session', templateCiphertext: '{}',
    } });
    const installationId = 'installed';
    const dueAt = new Date('2027-01-01T10:00:00Z');
    const params = { accountId: owner.id, machineId: idle.id, installationId };
    const measure = async () => {
        const statements: number[] = [];
        const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
        prepare.mockImplementation(function (this: DatabaseSync, sql: string) {
            const track = /^\s*SELECT\b/i.test(sql) && sql.includes('AutomationRun');
            if (track) originalPrepare.call(this, 'PRAGMA shrink_memory').all();
            const statement = originalPrepare.call(this, sql);
            if (track) {
                const all = statement.all;
                statement.all = function (...args: readonly unknown[]): ReturnType<typeof all> {
                    const before = readCharacters();
                    try {
                        return Reflect.apply(all, this, args);
                    } finally {
                        statements.push(readCharacters() - before);
                    }
                };
            }
            return statement;
        });
        try {
            expect(await listDirectRunClaimDeadlines(params)).toEqual([]);
            return statements;
        } finally {
            prepare.mockRestore();
        }
    };
    const connection = new DatabaseSync(harness.dbPath);
    try {
        const pageSize = Number(connection.prepare('PRAGMA page_size').get()?.page_size);
        const before = await measure();
        const payload = JSON.stringify({ program: 'x'.repeat(1_000_000) });
        const ownLease = { accountId: owner.id, state: 'claimed', leaseExpiresAt: dueAt, originKind: 'direct', causeKind: null } as const;
        const pressed = { accountId: keeper.id, state: 'queued', originKind: 'direct', causeKind: null } as const;
        const kept = {
            accountId: owner.id, state: 'queued', originKind: 'automation', automationId: automation.id,
            causeKind: 'manual', causeOccurredAt: dueAt,
        } as const;
        const liveCases = [ownLease, pressed, kept];
        const runsPerCase = 20;
        for (const run of liveCases) {
            for (let n = 0; n < runsPerCase; n += 1) {
                await db.automationRun.create({ data: {
                    ...run, dueAt, scheduledAt: dueAt, workflowCustodyState: 'pending',
                    workflowAcceptedSnapshotEnvelope: payload,
                    assignments: { create: {
                        machineId: busy.id, admittedMachineInstallationId: installationId,
                        restrictedRunGrant: { binding: { restrictedWorkflowStart: true }, keptStart: { v: 1 } },
                    } },
                }, select: { id: true } });
            }
        }
        const after = await measure();
        expect(before).toHaveLength(3);
        expect(after).toHaveLength(3);
        // A candidate can require a Run leaf page for its ID. Allow that per Run
        // and the same tree traversal overhead as the finished-history check.
        const candidatePageBudget = pageSize * (runsPerCase * liveCases.length + 32);
        for (const [arm, i] of [['owned lease', 0], ['pressed direct', 1], ['kept Automation', 2]] as const) {
            expect.soft(after[i] - before[i], arm).toBeLessThan(candidatePageBudget);
        }
    } finally {
        connection.close();
    }
});
