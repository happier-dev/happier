import type { Prisma } from '@prisma/client';
import { automationRunCustodyTerminalWhere } from '@/app/automations/automationCrudService';
import { prismaRuntime } from '@/storage/prisma';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readWorkflowRunOwnerCurrentnessInTx } from './workflowRunAccess';

/**
 * A kept receipt is history of the Workflow, not of the person's Automation. It keeps the accepted program and results
 * and becomes a direct Run. These columns hold the person's own trigger inputs, reply context and private failure
 * detail, which no Team reader receives.
 */
const RELEASED_PERSONAL_START = {
    originKind: 'direct', automationId: null, automationScopeCaptured: false, automationScopeSessionId: null,
    triggerId: null, causeKind: null, causeTriggerKind: null, causeTriggerRevision: null,
    causeEventPluginId: null, causeEventLocalId: null, causeOccurredAt: null, causeScheduledFor: null, causeScheduleTimezone: null,
    causeSessionLifecycleEvent: null, causeSourceSessionId: null, causeSourceTurnId: null, causeSourceProjectId: null,
    causeRunLifecycleEvidenceJson: null, causeActionEvidenceJson: null, causePluginEventEvidenceJson: null, causeOriginRunId: null,
    causeSessionLifecycleRequestId: null, causeSessionLifecycleRequestKind: null, causeSessionLifecycleAttentionKind: null,
    causeSessionLifecyclePolicyKind: null, causeSessionLifecycleConfiguredCount: null, causeSourceSelectorId: null,
    occurrenceKey: null, observationReservationKey: null, legacyManualIdempotencyKey: null, occurrenceEvidenceEqualityTag: null,
    triggerEvidenceEnvelope: null, executionInputEnvelope: null, summaryCiphertext: null, errorMessage: null,
    resultRecipientSessionId: null, resultRecipientEnvelope: null,
    replyContextEnvelope: null, replyHandoffActionPluginId: null, replyHandoffActionLocalId: null,
    replyHandoffTargetMachineId: null, replyHandoffTargetMachineInstallationId: null, replyHandoffTargetMaterializationId: null,
    replyHandoffId: null, replyHandoffState: 'none', replyHandoffAttempt: 0, replyHandoffDueAt: null,
} satisfies Prisma.AutomationRunUncheckedUpdateManyInput;

/**
 * Erasure keeps the finished receipts of Team-owned Workflows for that Team. Ownership is decided here,
 * from the Workflow's stored owner, before the person's Sessions, Automations and Account are deleted.
 * A Run that never accepted a program has nothing the Team can open, so it is deleted like every other Run of the Account.
 */
export async function detachTeamOwnedWorkflowReceiptsInTx(tx: Tx, accountId: string): Promise<void> {
    const receipts = { accountId, ...automationRunCustodyTerminalWhere(), workflowCustodyState: 'settled',
        workflowAcceptedSnapshotEnvelope: { not: null }, sourceArtifactId: { not: null }, visibleTeamId: { not: null } } satisfies Prisma.AutomationRunWhereInput;
    const candidates = await tx.automationRun.groupBy({ by: ['sourceArtifactId', 'visibleTeamId'], where: receipts });
    if (candidates.length === 0) return;
    const detachedOwnerCurrentness = await readWorkflowRunOwnerCurrentnessInTx(tx, accountId);
    // Without a witness the Team cannot read these receipts today either.
    if (!detachedOwnerCurrentness) return;
    const ownerTeamByArtifact = new Map<string, string | null>();
    const artifactIds = [...new Set(candidates.flatMap(row => row.sourceArtifactId ? [row.sourceArtifactId] : []))];
    for (const ids of portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const artifact of await tx.artifact.findMany({
            where: { id: { in: [...ids] }, ownerTeamId: { not: null }, deletedAt: null }, select: { id: true, ownerTeamId: true },
        })) ownerTeamByArtifact.set(artifact.id, artifact.ownerTeamId);
    }
    for (const { sourceArtifactId, visibleTeamId } of candidates) {
        if (!sourceArtifactId || !visibleTeamId || ownerTeamByArtifact.get(sourceArtifactId) !== visibleTeamId) continue;
        const where = { ...receipts, sourceArtifactId, visibleTeamId };
        await tx.workflowRunInvocation.updateMany({
            where: { filmEnvelope: { not: null }, run: where }, data: { filmEnvelope: null },
        });
        await tx.automationRun.updateMany({ where,
            data: { ...RELEASED_PERSONAL_START, linkedAccountId: null, detachedOwnerCurrentness } });
    }
}

/** The saved witness, never a missing Account link, is what keeps a Run past its owner's erasure. */
export async function deleteErasedAccountRunsInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.automationRun.deleteMany({ where: { accountId, detachedOwnerCurrentness: { equals: prismaRuntime.DbNull } } });
    // Receipts kept for a Team retain their result without the erased Account's lookup equality.
    await tx.automationRun.updateMany({ where: { accountId, repositoryWorkflowLookupKey: { not: null } },
        data: { repositoryWorkflowLookupKey: null } });
}
