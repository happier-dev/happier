import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND } from '@happier-dev/protocol/automations/automationApiV3';

import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { claimNextCloudAutomationRun, readNextCloudAutomationRunDeadline, settleCloudAutomationRun, startCloudAutomationRun } from './automationCloudClaimService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { cancelHostedDeploymentVersionCloseInTx, retargetHostedDeploymentVersionCloseInTx, scheduleHostedDeploymentVersionCloseInTx } from './deploymentVersionCloseOccurrence';
import { getAutomation, getAutomationRun, listAutomationDefinitionsPage, listAutomationRuns } from './automationCrudService';

describe('hosted deployment version close occurrence', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-version-close-',
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' },
        });
    }, 120_000);

    afterEach(async () => {
        vi.useRealTimers();
        await harness.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });
    afterAll(async () => { await harness.close(); });

    it('admits only at the result date and recovers the same occurrence after the claiming worker stops', async () => {
        const requester = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const newVisitorsUntilMs = Date.now() + 60_000;
        const resultOnMs = newVisitorsUntilMs + 60_000;
        const address = { environmentId: randomUUID(), key: 'checkout-test', expectedRevision: 7 };
        const target = { ...address, allocationRevision: address.expectedRevision, jobKind: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND,
            intent: { kind: 'close', newVisitorsUntilMs, resultOnMs } };
        await inTx(tx => scheduleHostedDeploymentVersionCloseInTx(tx, {
            requesterAccountId: requester.id, ...address, newVisitorsUntilMs, resultOnMs,
        }));
        const current = await db.automation.findFirstOrThrow({ where: { accountId: requester.id } });
        expect(await listAutomationDefinitionsPage({ accountId: requester.id })).toMatchObject({ automations: [] });
        expect(await getAutomation({ accountId: requester.id, automationId: current.id })).toBeNull();

        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(newVisitorsUntilMs);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({
            failed: false, progressed: false, nextDueAt: new Date(resultOnMs),
        });
        expect(await claimNextCloudAutomationRun({ workerId: 'first' })).toBeNull();

        vi.setSystemTime(resultOnMs);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const parallelClaims = await Promise.all(['first', 'second'].map(async workerId => ({
            workerId, claim: await claimNextCloudAutomationRun({ workerId }),
        })));
        expect(parallelClaims.filter(({ claim }) => claim !== null)).toHaveLength(1);
        const first = parallelClaims.find(({ claim }) => claim !== null);
        expect(first?.claim).toMatchObject({ jobKind: target.jobKind, target, requesterAccountId: requester.id, attempt: 1 });
        if (!first?.claim) throw new Error('Expected the result-date close occurrence');
        const expired = { runId: first.claim.runId, workerId: first.workerId, attempt: first.claim.attempt };
        expect(await startCloudAutomationRun(expired)).toBe(true);
        expect(await claimNextCloudAutomationRun({ workerId: 'early' })).toBeNull();

        vi.setSystemTime(first.claim.leaseExpiresAt.getTime() + 1);
        await runAutomationScheduleWorkerPass({ now: new Date() });
        const recovered = await claimNextCloudAutomationRun({ workerId: 'replacement' });
        expect(recovered).toMatchObject({ runId: first.claim.runId, jobKind: target.jobKind, target, requesterAccountId: requester.id, attempt: 2 });
        if (!recovered) throw new Error('Expected the original occurrence after the lease expired');
        const active = { runId: recovered.runId, workerId: 'replacement', attempt: recovered.attempt };
        const stored = { kind: 'succeeded' as const };
        const close = async (tx: Tx) => {
            await tx.account.update({ where: { id: requester.id }, data: { username: 'finished-once' } });
        };
        const settlementEffect = (apply: (tx: Tx) => Promise<void>) => ({
            writesNotice: false, prepare: async (tx: Tx) => ({ accountIds: [], apply: () => apply(tx) }),
        });
        expect(await settleCloudAutomationRun({ ...expired, outcome: stored, deploymentVersionClose: settlementEffect(close) })).toBe(false);
        expect(await startCloudAutomationRun(active)).toBe(true);
        const retryAt = Date.now() + 60_000;
        expect(await settleCloudAutomationRun({ ...active, outcome: {
            kind: 'retry', dueAt: retryAt, errorCode: 'source_unavailable',
        } })).toBe(true);
        expect(await readNextCloudAutomationRunDeadline()).toEqual(new Date(retryAt));
        expect(await claimNextCloudAutomationRun({ workerId: 'too-soon' })).toBeNull();

        vi.setSystemTime(retryAt);
        const retry = await claimNextCloudAutomationRun({ workerId: 'retry' });
        expect(retry).toMatchObject({ runId: first.claim.runId, target, requesterAccountId: requester.id, attempt: 3 });
        if (!retry) throw new Error('Expected the original occurrence after the source retry');
        const retried = { runId: retry.runId, workerId: 'retry', attempt: retry.attempt };
        expect(await startCloudAutomationRun(retried)).toBe(true);
        await expect(settleCloudAutomationRun({ ...retried, outcome: stored, deploymentVersionClose: settlementEffect(async tx => {
            await close(tx);
            throw new Error('Record settlement interrupted');
        }) })).rejects.toThrow('Record settlement interrupted');
        expect(await db.account.findUniqueOrThrow({ where: { id: requester.id }, select: { username: true } }))
            .toEqual({ username: null });
        expect(await settleCloudAutomationRun({ ...retried, outcome: stored, deploymentVersionClose: settlementEffect(close) })).toBe(true);
        expect(await settleCloudAutomationRun({ ...retried, outcome: stored, deploymentVersionClose: settlementEffect(async () => {
            throw new Error('A settled close must not rerun its record effect');
        }) })).toBe(false);
        expect(await db.account.findUniqueOrThrow({ where: { id: requester.id }, select: { username: true } }))
            .toEqual({ username: 'finished-once' });
        expect(await db.automationRun.findMany({ where: { accountId: requester.id }, select: { state: true, id: true } }))
            .toEqual([{ state: 'succeeded', id: first.claim.runId }]);
        expect(await listAutomationRuns({ accountId: requester.id, limit: 20 })).toMatchObject({ runs: [] });
        expect(await listAutomationRuns({ accountId: requester.id, automationId: current.id, limit: 20 })).toBeNull();
        expect(await getAutomationRun({ accountId: requester.id, automationId: current.id, runId: first.claim.runId })).toBeNull();
        expect(await claimNextCloudAutomationRun({ workerId: 'after-settlement' })).toBeNull();
    });

    it('rolls back the close with Start, moves the same waiting trigger, and cancels by allocation revision', async () => {
        const requester = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const newVisitorsUntilMs = Date.now() + 60_000;
        const resultOnMs = newVisitorsUntilMs + 60_000;
        const address = { environmentId: randomUUID(), key: 'checkout-test', expectedRevision: 12 };
        const input = { requesterAccountId: requester.id, ...address, newVisitorsUntilMs, resultOnMs };
        await expect(inTx(async tx => {
            await scheduleHostedDeploymentVersionCloseInTx(tx, input);
            throw new Error('Start rolled back');
        })).rejects.toThrow('Start rolled back');
        expect(await db.automation.count({ where: { accountId: requester.id } })).toBe(0);
        await inTx(tx => scheduleHostedDeploymentVersionCloseInTx(tx, input));
        const original = await db.automation.findFirstOrThrow({ where: { accountId: requester.id },
            select: { id: true, triggers: { select: { id: true } } } });
        const waitingRound = { environmentId: address.environmentId, key: address.key, allocationRevision: 12 };
        await inTx(async tx => {
            await retargetHostedDeploymentVersionCloseInTx(tx, {
                ...waitingRound, expectedRevision: 14, newVisitorsUntilMs, resultOnMs: resultOnMs + 60_000,
            });
            await scheduleHostedDeploymentVersionCloseInTx(tx, { ...input, expectedRevision: 16 });
            await retargetHostedDeploymentVersionCloseInTx(tx, {
                ...waitingRound, allocationRevision: 16, expectedRevision: 17, newVisitorsUntilMs, resultOnMs,
            });
            await cancelHostedDeploymentVersionCloseInTx(tx, { ...waitingRound, allocationRevision: 16 });
        });
        expect(await db.automation.findUnique({ where: { id: original.id },
            select: { id: true, triggers: { select: { id: true } } } })).toEqual(original);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(resultOnMs);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({
            progressed: false, nextDueAt: new Date(resultOnMs + 60_000),
        });
        expect(await claimNextCloudAutomationRun({ workerId: 'close' })).toBeNull();
        vi.setSystemTime(resultOnMs + 60_000);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        expect(await claimNextCloudAutomationRun({ workerId: 'close' })).toMatchObject({
            requesterAccountId: requester.id, automationId: original.id, target: { allocationRevision: 12, expectedRevision: 14, intent: { newVisitorsUntilMs, resultOnMs: resultOnMs + 60_000 } },
        });
        await expect(inTx(tx => retargetHostedDeploymentVersionCloseInTx(tx, {
            ...waitingRound, expectedRevision: 15, newVisitorsUntilMs, resultOnMs: resultOnMs + 120_000,
        }))).resolves.toBe(false);
    });
});
