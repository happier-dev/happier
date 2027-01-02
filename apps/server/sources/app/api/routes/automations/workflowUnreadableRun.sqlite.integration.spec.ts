import { randomUUID } from 'node:crypto';
import { AutomationRunCauseSchema, AutomationTriggerIdSchema } from '@happier-dev/protocol';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { deriveAccountEncryptionMigrationKeyFingerprints } from '@/app/encryption/accountEncryptionTransition';
import { db } from '@/storage/db';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerAutomationV3Routes } from './registerAutomationV3Routes';

let sqlite: LightSqliteHarness;
beforeAll(async () => {
    sqlite = await createLightSqliteHarness({ tempDirPrefix: 'workflow-unreadable-',
        env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' },
    });
});
afterAll(async () => sqlite?.close());

async function runWithUnreadableProgram(progress: 'checkpoint' | 'root') {
    const { id: accountId } = await createEnrolledE2eeFixtureAccount();
    const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
    const contentKeyFingerprint = deriveAccountEncryptionMigrationKeyFingerprints(account).contentKeyFingerprint;
    if (!contentKeyFingerprint) throw new Error('Encrypted fixture needs an account content key');
    const installationId = randomUUID();
    const { id: machineId } = await db.machine.create({ data: {
        id: randomUUID(), accountId, accessClass: 'full', metadata: '{}',
        installationId, active: true, lastActiveAt: new Date(),
    } });
    const dueAt = new Date();
    const recipe = { ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Check' }),
        workflow: { t: 'encrypted', c: 'sealed-workflow' } };
    const automation = await db.automation.create({ data: {
        accountId, name: 'Unreadable prior occurrence', enabled: true, templateVersion: 1,
        templateCiphertext: JSON.stringify(recipe),
        assignments: { create: { machineId, enabled: true, priority: 0 } },
    } });
    const trigger = await db.automationTrigger.create({ data: {
        automationId: automation.id, kind: 'schedule', enabled: true, revision: 1, scheduleKind: 'interval', everyMs: 60_000,
        nextRunAt: dueAt,
    } });
    const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
    const evidence = { scheduledFor: dueAt.getTime() };
    const run = await db.automationRun.create({ data: {
        accountId, automationId: automation.id, originKind: 'automation', attempt: 1, revision: 4,
        state: progress === 'checkpoint' ? 'running' : 'claimed', scheduledAt: dueAt, dueAt, startedAt: dueAt,
        ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule',
            triggerId, triggerRevision: trigger.revision, occurredAt: dueAt.getTime(), evidence,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', ...evidence } }) })),
        claimedByMachineId: machineId, leaseExpiresAt: new Date(dueAt.getTime() + 120_000),
        executionInputEnvelope: JSON.stringify(recipe),
        workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{', workflowCheckpointEnvelope: progress === 'checkpoint' ? '{}' : null,
        assignments: { create: { machineId, admittedMachineInstallationId: installationId, priority: 0 } },
    } });
    return { run, trigger, accountId, machineId, installationId,
        witness: { mode: 'e2ee' as const, version: account.seq, contentKeyFingerprint } };
}

async function reportUnreadable(
    claim: Awaited<ReturnType<typeof runWithUnreadableProgram>>,
    errorCode: 'content_unavailable' | 'history_not_readable',
    attempt = claim.run.attempt,
) {
    const { accountId, machineId, installationId, run, witness } = claim;
    let status: number | undefined;
    await withAuthenticatedTestApp(app => registerAutomationV3Routes(app, {
        verifyPublisher: async () => ({ machineId, installationId, requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 120_000) }),
    }), async app => {
        const response = await app.inject({
            method: 'POST', url: `/v3/automations/runs/${run.id}/fail`,
            headers: { 'x-test-user-id': accountId, 'x-test-auth-token-kind': 'terminal' },
            payload: { machineId, attempt, errorCode, errorDetailEnvelope: null, accountCurrentness: witness },
        });
        expect(response.statusCode, response.body).toBeLessThan(500);
        status = response.statusCode;
    });
    return status;
}

it('fails a reclaimed Run with root progress and leaves open custody with recovery', async () => {
    const claim = await runWithUnreadableProgram('root');
    const root = await db.workflowRunInvocation.create({ data: {
        id: randomUUID(), runId: claim.run.id, sequence: 0n, attempt: 0n, memberOrdinal: 0n, lifecycle: 'running', contentEnvelope: '{}',
    } });
    const child = await db.workflowRunInvocation.create({ data: {
        id: randomUUID(), runId: claim.run.id, parentRecordId: root.id,
        sequence: 1n, attempt: 0n, memberOrdinal: 0n, lifecycle: 'running', contentEnvelope: '{}',
    } });
    expect(await reportUnreadable(claim, 'history_not_readable', claim.run.attempt + 1)).toBe(404);
    expect(await reportUnreadable(claim, 'history_not_readable')).toBe(204);
    await expect(db.automationRun.findUniqueOrThrow({ where: { id: claim.run.id } })).resolves.toMatchObject({
        state: 'failed', errorCode: 'history_not_readable', errorMessage: null,
        workflowCustodyState: 'pending',
    });
    await expect(db.workflowRunInvocation.findUniqueOrThrow({ where: { id: child.id } })).resolves.toMatchObject({ lifecycle: 'running' });
});

it('allows the next occurrence of the affected schedule to be claimed', async () => {
    const claim = await runWithUnreadableProgram('checkpoint');
    expect(await reportUnreadable(claim, 'content_unavailable')).toBe(204);
    await expect(db.automationRun.findUniqueOrThrow({ where: { id: claim.run.id } })).resolves.toMatchObject({
        state: 'failed', errorCode: 'content_unavailable', errorMessage: null, workflowCustodyState: 'settled',
    });
    const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: claim.trigger.id } });
    expect(trigger.nextRunAt?.getTime()).toBeGreaterThan(claim.run.dueAt.getTime());
    const when = trigger.nextRunAt;
    if (!when) throw new Error('The schedule did not advance');
    expect(await runAutomationScheduleWorkerPass({ now: when })).toMatchObject({ failed: false, progressed: true });
    const next = await db.automationRun.findFirstOrThrow({ where: { triggerId: trigger.id, id: { not: claim.run.id } } });
    expect(next).toMatchObject({ state: 'queued', errorCode: null, dueAt: when });
    vi.useFakeTimers({ toFake: ['Date'], now: when });
    try {
        expect((await claimAutomationRun({
            accountId: claim.accountId, machineId: claim.machineId, leaseDurationMs: 30_000,
            claimRequest: { machineInstallationId: claim.installationId, nonce: randomUUID(),
                expiresAt: new Date(when.getTime() + 120_000) },
        })).run).toMatchObject({ id: next.id, state: 'claimed' });
    } finally {
        vi.useRealTimers();
    }
});
