import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { listDirectRunClaimDeadlines } from './automationClaimService';

let harness: LightSqliteHarness;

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

    const lease = (runId: string) => ({ runId, nextClaimAt: leaseExpiresAt.getTime() });
    const due = (runId: string) => ({ runId, nextClaimAt: dueAt.getTime() });
    const ownDeadlines = [lease('01-own'), lease('02-pause')];
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    let queries: string[];
    try {
        expect(JSON.stringify(await listDirectRunClaimDeadlines({ accountId: 'owner', machineId })))
            .toBe(JSON.stringify(ownDeadlines));
        expect(JSON.stringify(await listDirectRunClaimDeadlines({ accountId: 'owner', machineId, installationId })))
            .toBe(JSON.stringify([...ownDeadlines, due('03-pressed'), due('04-kept'), lease('05-foreign-lease')]));
        expect(await listDirectRunClaimDeadlines({ accountId: 'owner', machineId: 'unassigned', installationId })).toEqual([]);

        queries = prepare.mock.calls.map(([sql]) => sql)
            .filter(sql => /^\s*SELECT\b/i.test(sql) && sql.includes('AutomationRun'));
    } finally {
        prepare.mockRestore();
    }

    const connection = new DatabaseSync(harness.dbPath, { readOnly: true });
    try {
        expect(queries.length).toBeGreaterThan(0);
        const plan = queries.flatMap(sql => {
            expect(sql).not.toContain('workflowAcceptedSnapshotEnvelope');
            return connection.prepare(`EXPLAIN QUERY PLAN ${sql}`)
                .all(...Array.from(sql.matchAll(/\?/g), () => null))
                .map(row => String(row.detail));
        });
        expect(plan.join('\n')).not.toMatch(/\bSCAN\s+(?:main\.)?AutomationRun\b/i);
        expect(plan.join('\n')).toMatch(/SEARCH .*AutomationRunAssignment_machineId_priority_idx .*machineId=\?/i);
    } finally {
        connection.close();
    }
});
