import { randomUUID } from 'node:crypto';

import {
    buildAutomationConversationOccurrenceEvidenceV1,
    deriveAutomationOccurrenceKeyV1,
    sealAutomationConversationReplyContextStoredEnvelopeV1,
    sealAutomationRunResultStoredEnvelopeV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
} from '@happier-dev/protocol';
import { AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE } from '@happier-dev/protocol/automations/automationEventV1';

import type { AutomationDurabilityFixture, ScheduleTriggerIdentity } from './automationDurabilityFixture.d.mts';

function scheduleRunWhere({ automationId, triggerId }: ScheduleTriggerIdentity) {
    return { automationId, triggerId, causeKind: 'trigger', causeTriggerKind: 'schedule' } satisfies import('@prisma/client').Prisma.AutomationRunWhereInput;
}

/** Use the Server's Postgres client, admission services, and private worker socket in the split-role journey. */
export const openAutomationDurabilityFixture:
    typeof import('./automationDurabilityFixture.d.mts').openAutomationDurabilityFixture = async (databaseUrl, masterSecret) => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.HAPPIER_DB_PROVIDER = 'postgres';
    process.env.HANDY_MASTER_SECRET = masterSecret;
    const { initDbPostgres } = await import('@/storage/prisma');
    const { db } = await import('@/storage/db');
    initDbPostgres();

    return {
        startReplyRun: input => startReplyRun(db, input),
        disconnect: () => db.$disconnect(),
        async readMachinePresence(paths, timeoutMs, input) {
            const { connectAutomationWorkerRuntime } = await import('@/app/api/socket/workerSocket');
            return await connectAutomationWorkerRuntime(paths, AbortSignal.timeout(timeoutMs)).readMachinePresence(input);
        },
        countVoiceLeases: accountId => db.voiceSessionLease.count({ where: { accountId } }),
        readVoiceClaim: leaseId => db.voiceSessionLease.findUnique({
            where: { id: leaseId },
            select: { claimedAt: true, providerConversationId: true },
        }),
        withScheduleTriggerWriteBlocked: run => db.$transaction(async tx => {
            // SHARE blocks the trigger write while allowing the worker to read its cursor.
            await tx.$executeRaw`LOCK TABLE "AutomationTrigger" IN SHARE MODE`;
            await run(async () => {
                const [lock] = await tx.$queryRaw<{ blocked: boolean }[]>`
                    SELECT EXISTS (
                        SELECT 1 FROM pg_locks
                        WHERE relation = '"AutomationTrigger"'::regclass
                            AND mode = 'RowExclusiveLock' AND NOT granted
                            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
                    ) AS blocked`;
                return lock?.blocked === true;
            });
        }),
        countScheduleRuns: trigger => db.automationRun.count({ where: scheduleRunWhere(trigger) }),
        readScheduleRuns: trigger => db.automationRun.findMany({
            where: scheduleRunWhere(trigger),
            select: { causeKind: true, causeTriggerKind: true },
        }),
        readReplyHandoff: runId => db.automationRun.findUnique({
            where: { id: runId },
            select: { replyHandoffState: true, replyHandoffAttempt: true },
        }),
        readLatestBlockedReplyEvent: runId => db.automationRunEvent.findFirst({
            where: { runId, type: AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE },
            orderBy: { ts: 'desc' },
            select: { payload: true },
        }),
    };
};

const replyAction = { pluginId: 'u4.reply', localId: 'deliver' };

async function startReplyRun(
    db: typeof import('@/storage/db').db,
    { accountId, machineId, installationId }: Parameters<AutomationDurabilityFixture['startReplyRun']>[0],
): ReturnType<AutomationDurabilityFixture['startReplyRun']> {
    const { inTx } = await import('@/storage/inTx');
    const { admitAutomationRunTx } = await import('@/app/automations/automationRunAdmissionService');
    const { encodePlainAutomationOccurrenceEvidence } = await import('@/app/automations/automationOccurrencePersistence');
    const { claimAutomationRun, toAutomationV3WorkerClaimResponse } = await import('@/app/automations/automationClaimService');
    const { startAutomationRun } = await import('@/app/automations/automationRunService');
    const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}' }, select: { id: true } });
    const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: 'plain', v: { v: 1, prompt: 'U4 durable reply fixture' } },
        triggerEvidence: null,
        target: { kind: 'existingSession', sessionId: session.id },
    });
    if (recipe.kind !== 'available') throw new Error('Expected a valid reply Automation recipe');
    const { id: automationId } = await db.automation.create({
        data: {
            accountId, name: 'U4 durable reply', enabled: true, targetType: 'existing_session',
            templateVersion: 1, templateCiphertext: recipe.serialized,
            assignments: { create: { machineId, enabled: true, priority: 1 } },
        },
        select: { id: true },
    });
    const now = new Date();
    const opaqueContext = { conversationId: 'u4-durable', messageId: randomUUID() };
    const evidence = buildAutomationConversationOccurrenceEvidenceV1({
        accountMode: 'plain',
        bindingId: 'u4-binding',
        occurrenceId: opaqueContext.messageId,
        occurredAt: now.getTime(),
        caller: { pluginId: replyAction.pluginId, contributionLocalId: 'ingest', machineId },
        sender: { id: 'u4-sender' },
        text: 'Write a durable reply',
        resultDelivery: { kind: 'finalResult', actionRef: replyAction, opaqueContext },
    });
    const occurrenceKey = deriveAutomationOccurrenceKeyV1(evidence);
    const admitted = await inTx(tx => admitAutomationRunTx({
        tx, accountId, automationId, now,
        cause: { kind: 'conversation', occurrenceKey, occurredAt: now.getTime() },
        triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
        executionTriggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: { ...evidence, observationReceivedAt: now.getTime() } }),
        replyHandoff: {
            contextEnvelope: JSON.stringify(sealAutomationConversationReplyContextStoredEnvelopeV1({
                mode: 'plain', correspondence: { automationId, occurrenceKey }, opaqueContext,
            })),
            actionPluginId: replyAction.pluginId,
            actionLocalId: replyAction.localId,
            targetMachineId: machineId,
            targetMachineInstallationId: installationId,
            targetMaterializationId: 'u4-durable-materialization',
        },
    }));
    if (admitted.kind !== 'admitted') throw new Error(`Expected reply admission, got ${JSON.stringify(admitted)}`);
    const claim = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000 });
    const { run } = toAutomationV3WorkerClaimResponse(claim, accountId);
    if (!run || run.id !== admitted.run.id || !claim.accountCurrentness || !('resultDelivery' in run) || !run.resultDelivery) {
        throw new Error('The claimed Automation Run must carry its admitted reply identity');
    }
    const { id: runId, attempt, resultDelivery: { handoffId } } = run;
    const started = await startAutomationRun({ accountId, machineId, runId, attempt, accountCurrentness: claim.accountCurrentness });
    if (!started) throw new Error('Expected the claimed reply Automation to start');
    return {
        runId,
        handoffId,
        occurredAt: now.getTime(),
        body: {
            machineId,
            attempt,
            accountCurrentness: started.accountCurrentness,
            resultEnvelope: JSON.stringify(sealAutomationRunResultStoredEnvelopeV1({
                mode: 'plain', correspondence: { accountId, automationId, runId, handoffId },
                result: { v: 1, kind: 'text', text: 'U4 durable reply' },
            })),
        },
    };
}
