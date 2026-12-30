import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { detachTeamOwnedWorkflowReceiptsInTx } from './workflowRunErasure';
import { getWorkflowRun } from './workflowRunService';
import { describeErasedRequesterReceipts, finishRunsAndEraseRequester, seedErasureReceipts } from './workflowRunErasure.testkit';

const readRuns = async (accountId: string) => (await db.automationRun.findMany({ where: { accountId }, orderBy: { id: 'asc' } }))
    .map(({ updatedAt: _updatedAt, ...run }) => run);
const detach = async (accountId: string) => {
    await inTx(tx => detachTeamOwnedWorkflowReceiptsInTx(tx, accountId));
    return readRuns(accountId);
};

/** An erasure can stop after its detachment committed. The retry detaches the same receipts again. */
describe('Workflow receipts detached before a retried Account erasure', () => {
    let harness: LightSqliteHarness | undefined;
    let outcome: Awaited<ReturnType<typeof finishRunsAndEraseRequester>>;
    const passes: Awaited<ReturnType<typeof readRuns>>[] = [];
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-receipt-retry-', initEncrypt: true, initAuth: true, initFiles: true });
        outcome = await finishRunsAndEraseRequester(await seedErasureReceipts(), async ({ requester }) => {
            passes.push(await detach(requester.id), await detach(requester.id));
        });
    }, 240_000);
    afterAll(async () => { await harness?.close(); });

    it('changes nothing when the detachment runs again', () => {
        const [first, second] = passes;
        expect(first?.filter(run => run.detachedOwnerCurrentness !== null)).toHaveLength(2);
        expect(second).toEqual(first);
    });

    it('keeps the first decision when the Workflow is gone before the retry', async () => {
        let kept: Awaited<ReturnType<typeof readRuns>> = [];
        const { seed, directTeam, scheduledTeam, erasure } = await finishRunsAndEraseRequester(await seedErasureReceipts(), async ({ requester, teamWorkflowId }) => {
            const first = await detach(requester.id);
            kept = first.filter(run => run.detachedOwnerCurrentness !== null);
            await db.artifact.delete({ where: { id: teamWorkflowId } });
            expect(await detach(requester.id)).toEqual(first);
        });
        expect(erasure).toMatchObject({ status: 'deleted' });
        expect(kept.map(run => run.id).sort()).toEqual([directTeam.runId, scheduledTeam.runId].sort());
        expect((await readRuns(seed.requester.id)).map(({ claimedByMachineId: _erasedMachine, ...run }) => run))
            .toEqual(kept.map(({ claimedByMachineId: _erasedMachine, ...run }) => ({ ...run, repositoryWorkflowLookupKey: null })));
        // Reading any Run of a deleted Workflow is refused, kept or not.
        await expect(getWorkflowRun({ accountId: seed.survivor.id, runId: directTeam.runId })).rejects.toMatchObject({ code: 'run_not_found' });
    });

    it('WAITDATE cascades a deleted Run and keeps the dated row with a detached Team receipt', async () => {
        const fixture = await seedErasureReceipts();
        const waitEndsAt = new Date('2026-11-30T00:00:00.000Z');
        const datedRow = { sequence: 1n, memberOrdinal: 0n, lifecycle: 'skipped' as const,
            contentEnvelope: JSON.stringify({ t: 'plain', v: {} }), waitEndsAt, waitDateOnly: true };
        const teamWait = await db.workflowRunInvocation.create({ data: { ...datedRow, runId: fixture.directTeam.runId } });
        const personalWait = await db.workflowRunInvocation.create({ data: { ...datedRow, runId: fixture.directPersonal.runId } });
        const { erasure } = await finishRunsAndEraseRequester(fixture);
        expect(erasure).toMatchObject({ status: 'deleted' });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: fixture.directTeam.runId } }))
            .toMatchObject({ linkedAccountId: null, workflowCustodyState: 'settled', state: 'succeeded' });
        expect(await db.workflowRunInvocation.findUnique({ where: { id: teamWait.id } })).toEqual(teamWait);
        expect(await db.workflowRunInvocation.findUnique({ where: { id: personalWait.id } })).toBeNull();
    });

    describeErasedRequesterReceipts(() => outcome);
});
