import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND } from '@happier-dev/protocol/automations/automationApiV3';

import { writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { initEncrypt } from '@/modules/encrypt';
import { db, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';

import { claimNextCloudAutomationRun, settleCloudAutomationRun, startCloudAutomationRun } from './automationCloudClaimService';
import { runAutomationScheduleWorkerPass } from './automationScheduleWorker';
import { scheduleHostedDeploymentVersionCloseInTx } from './deploymentVersionCloseOccurrence';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('Hosted deployment version close notice (PostgreSQL)', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HANDY_MASTER_SECRET', 'version-close-disposable-contract');
        await initEncrypt();
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => {
        vi.unstubAllEnvs();
        await db.$disconnect();
    });

    it('commits the held close and its Inbox notice together when an Account has an Artifact budget', async () => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '100000');
        const requester = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const workerId = randomUUID();
        const resultOnMs = Date.now() - 1_000;
        try {
            for (const writesNotice of [false, true]) {
                const environmentId = randomUUID();
                await inTx(tx => scheduleHostedDeploymentVersionCloseInTx(tx, {
                    requesterAccountId: requester.id, environmentId, key: 'checkout-test', expectedRevision: 7,
                    newVisitorsUntilMs: resultOnMs - 60_000, resultOnMs,
                }));
                expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({
                    failed: false, progressed: true,
                });
                const claim = await claimNextCloudAutomationRun({ workerId });
                if (claim?.jobKind !== DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND) throw new Error('Expected the version close claim');
                expect(claim).toMatchObject({ requesterAccountId: requester.id, target: { environmentId } });
                expect(await db.automationTrigger.findUniqueOrThrow({
                    where: { id: claim.triggerId }, select: { nextRunAt: true, remainingOccurrences: true },
                })).toEqual({ nextRunAt: null, remainingOccurrences: 0 });
                const held = { runId: claim.runId, workerId, attempt: claim.attempt };
                expect(await startCloudAutomationRun(held)).toBe(true);
                expect(await settleCloudAutomationRun({
                    ...held, outcome: { kind: 'succeeded' }, deploymentVersionClose: {
                        writesNotice,
                        prepare: async tx => ({ accountIds: [], apply: async () => {
                            if (!writesNotice) return;
                            expect(await writeAccountNoticeInTx(tx, {
                                accountId: claim.requesterAccountId, title: 'Version result', logModule: 'version-close-test',
                                body: { v: 1, source: { kind: 'host', topic: 'home_check' }, type: 'update',
                                    resolved: false, healthPhase: 'open',
                                    homeCheck: { automationId: claim.automationId, triggerId: claim.triggerId } },
                            })).toEqual(expect.any(String));
                        } }),
                    },
                })).toBe(true);
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim.runId }, select: { state: true } }))
                    .toEqual({ state: 'succeeded' });
                expect(await db.artifact.count({ where: { accountId: requester.id } })).toBe(writesNotice ? 1 : 0);
            }
        } finally {
            await db.artifact.deleteMany({ where: { accountId: requester.id } });
            await db.account.delete({ where: { id: requester.id } });
        }
    });
});
