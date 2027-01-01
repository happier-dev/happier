import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { listMachineControlWorkflowRuns, settleStoppedWorkflowRunsOnMachineOffline } from '@/app/workflows/workflowRunService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { findNextAutomationReplyHandoffDueAt } from './automationReplyHandoffService';
import { prepareMachineRunsEndPoolSelections } from './automationRunLifecycleAdmission';
import { readAutomationRunsNeedingMachinesInTx } from './automationRunMachineLoss';

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-machine-runs-', initAuth: false, initEncrypt: false, initFiles: false,
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

/** What the database does first for each question about Runs. */
async function runReadPlans(read: () => Promise<unknown>): Promise<string[]> {
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    let queries: string[];
    try {
        await read();
        queries = prepare.mock.calls.map(([sql]) => sql).filter(sql => /^\s*SELECT\b/i.test(sql) && sql.includes('`AutomationRun`'));
    } finally {
        prepare.mockRestore();
    }
    const connection = new DatabaseSync(harness.dbPath, { readOnly: true });
    try {
        return queries.flatMap(sql => connection.prepare(`EXPLAIN QUERY PLAN ${sql}`)
            .all(...Array.from(sql.matchAll(/\?/g), () => null)).map(row => String(row.detail)));
    } finally {
        connection.close();
    }
}

it('starts from the computer, not from every Run, when a computer goes offline', async () => {
    const plans = await runReadPlans(() => settleStoppedWorkflowRunsOnMachineOffline('machine'));
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.filter(step => /^SCAN .*\bAutomationRun\b/.test(step))).toEqual([]);
});

it('finds the Runs that still need removed computers from those computers', async () => {
    const at = new Date('2027-01-01T10:00:00Z');
    const add = (id: string, run: { state: 'queued' | 'succeeded' | 'cancelled'; workflowCustodyState: 'pending' | 'settled' }, machineIds: string[]) =>
        db.automationRun.create({
            data: {
                id, accountId: 'owner', originKind: 'direct', causeKind: null, workflowAcceptedSnapshotEnvelope: '{}',
                dueAt: at, scheduledAt: at, ...run, assignments: { create: machineIds.map(machineId => ({ machineId })) },
            },
            select: { id: true },
        });
    await add('both', { state: 'queued', workflowCustodyState: 'pending' }, ['one', 'two', 'elsewhere']);
    await add('stopping', { state: 'cancelled', workflowCustodyState: 'pending' }, ['two']);
    await add('done', { state: 'succeeded', workflowCustodyState: 'settled' }, ['one']);
    await add('other', { state: 'queued', workflowCustodyState: 'pending' }, ['elsewhere']);

    const plans = await runReadPlans(async () => {
        const runs = await inTx(tx => readAutomationRunsNeedingMachinesInTx(tx, ['one', 'two']));
        expect(runs.map(run => `${run.id} ${run.accountId} ${run.machineId}`).sort())
            .toEqual(['both owner one', 'both owner two', 'stopping owner two']);
    });
    expect(plans.filter(step => /^SCAN .*\bAutomationRun\b/.test(step))).toEqual([]);
});

it("lists other people's open Runs on the owner's computer, newest first and page by page", async () => {
    const owner = await db.account.create({ data: { publicKey: 'list-owner', encryptionMode: 'plain' }, select: { id: true } });
    await db.machine.create({ data: { id: 'owned', accountId: owner.id, metadata: '{}' }, select: { id: true } });
    const add = (id: string, minute: number, run: { accountId?: string; state?: 'queued' | 'succeeded' } = {}, machineId = 'owned') => {
        const at = new Date(Date.UTC(2027, 0, 1, 10, minute));
        return db.automationRun.create({
            data: {
                id, accountId: 'guest', originKind: 'direct', causeKind: null, workflowAcceptedSnapshotEnvelope: '{}',
                state: 'queued', workflowCustodyState: run.state === 'succeeded' ? 'settled' : 'pending',
                createdAt: at, dueAt: at, scheduledAt: at, ...run, assignments: { create: { machineId } },
            },
            select: { id: true },
        });
    };
    await add('older', 1);
    await add('same-minute-a', 2);
    await add('same-minute-b', 2);
    await add('newest', 3);
    await add('finished', 4, { state: 'succeeded' });
    await add('own', 5, { accountId: owner.id });
    await add('on-another-computer', 6, {}, 'not-owned');

    const seen: string[][] = [];
    const plans = await runReadPlans(async () => {
        let cursor: string | undefined;
        do {
            const page: Awaited<ReturnType<typeof listMachineControlWorkflowRuns>> & { nextCursor?: string } =
                await listMachineControlWorkflowRuns({ accountId: owner.id, machineId: 'owned', limit: 2, pageByteLimit: 100_000, ...(cursor ? { cursor } : {}) });
            seen.push(page.machineRuns.map(run => run.id));
            cursor = page.nextCursor;
        } while (cursor);
    });
    expect(seen).toEqual([['newest', 'same-minute-b'], ['same-minute-a', 'older']]);
    expect(plans.filter(step => /^SCAN .*\bAutomationRun\b/.test(step))).toEqual([]);
});

it('looks up the next reply to hand over without reading every succeeded Run', async () => {
    const plans = await runReadPlans(findNextAutomationReplyHandoffDueAt);
    expect(plans).toEqual(expect.arrayContaining([expect.stringContaining('replyHandoffDueAt>?')]));
});

it('starts from the computer when its Runs end for good', async () => {
    const plans = await runReadPlans(() => prepareMachineRunsEndPoolSelections({ machineId: 'machine', readMachinePresence: async () => { throw new Error('unexpected_presence_read'); } }));
    expect(plans.filter(step => /^SCAN .*\bAutomationRun\b/.test(step))).toEqual([]);
});
