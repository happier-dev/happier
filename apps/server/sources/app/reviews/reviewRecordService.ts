import type { ReviewCreateMetadataV1, ReviewMetadataWriteV1, ReviewRoundStartMetadataV1, ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { afterTx, type Tx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { readTaskResourceInTx } from '@/app/todos/taskResourceService';
import { admitReviewRequestedReviewersInTx, parseStoredReviewReviewerPrincipal, reviewRequestedReviewerAdmissionOrder } from './reviewReviewerAdmission';
import { buildSessionAccessWhere } from '@/app/session/access/sessionAccessWhere';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { assertReadableWorkflowRunInTx } from '@/app/workflows/workflowRunAccess';
import { workflowRunAttentionWhere } from '@/app/workflows/workflowRunAttention';
import { cancelWorkflowRun, setWorkflowRunReadState } from '@/app/workflows/workflowRunService';
import { warn } from '@/utils/logging/log';

export class InvalidReviewRoundStateError extends Error {
    readonly code = 'invalid-params' as const;
    constructor() {
        super('invalid-params');
    }
}

function notAdmitted(): never {
    throw new InvalidReviewRoundStateError();
}

/** Admission only. The admitted materializer carries this binding through its later writes. */
export async function assertReviewRoundBindingInTx(tx: Tx, binding: ReviewRoundBindingV1): Promise<void> {
    const current = await tx.reviewMetadata.findUnique({ where: { artifactId: binding.reviewId }, select: { currentRoundOrdinal: true } });
    if (current?.currentRoundOrdinal !== binding.roundOrdinal) notAdmitted();
}
export async function assertReviewRoundBinding(binding: ReviewRoundBindingV1): Promise<void> {
    await assertReviewRoundBindingInTx(db, binding);
}

/**
 * A round covers its source Session up to that Session's seq at round start. The writer must be able to read it.
 * A round that names no Session, such as one started from the Review's own page, leaves the stored one as it is.
 */
async function readSourceSessionPosition(tx: Tx, input: Readonly<{ metadata: ReviewRoundStartMetadataV1;
    actorAccountId: string; authentication?: SessionAccessAuthentication }>) {
    const sessionId = input.metadata.sourceSessionId;
    if (!sessionId) return {};
    const access = await buildSessionAccessWhere({ mode: 'effective_access_v1', tx, accountId: input.actorAccountId, capability: 'readTranscript',
        authentication: input.authentication ?? { env: process.env, authority: 'account_automation', authenticationEvidence: undefined } });
    const session = await tx.session.findFirst({ where: { AND: [{ id: sessionId }, access] }, select: { seq: true } });
    if (!session) notAdmitted();
    return { sourceSessionId: sessionId, sourceSessionSeq: session.seq };
}

type ReviewWorkflowRunLink = Readonly<ReviewRoundBindingV1 & { runId: string; composedWorkflowRunId?: string; actorAccountId: string }>;

/** Later rounds act on a linked Run as its owner, so a person links only their own. */
async function admitReviewWorkflowRunInTx(tx: Tx, input: Pick<ReviewWorkflowRunLink, 'runId' | 'actorAccountId'>): Promise<void> {
    const run = await tx.automationRun.findUnique({ where: { id: input.runId }, select: { accountId: true } });
    if (run && run.accountId !== input.actorAccountId) notAdmitted();
}

/** The Artifact update holds its parent lock before attaching the acknowledged Workflow. */
export async function linkReviewWorkflowRunInTx(tx: Tx, input: ReviewWorkflowRunLink): Promise<boolean> {
    await assertReviewRoundBindingInTx(tx, input);
    return writeReviewWorkflowRunLinkInTx(tx, input);
}

async function writeReviewWorkflowRunLinkInTx(tx: Tx, input: ReviewWorkflowRunLink): Promise<boolean> {
    const { reviewId, roundOrdinal, runId, composedWorkflowRunId } = input;
    if (composedWorkflowRunId !== undefined) {
        const linked = await tx.reviewWorkflowRun.updateMany({
            where: { reviewId, roundOrdinal, runId, composedWorkflowRunId: null },
            data: { composedWorkflowRunId },
        });
        return linked.count > 0;
    }
    const where = { reviewId_roundOrdinal: { reviewId, roundOrdinal } };
    if (await tx.reviewWorkflowRun.findUnique({ where, select: { runId: true } })) return false;
    await admitReviewWorkflowRunInTx(tx, input);
    await tx.reviewWorkflowRun.create({ data: { reviewId, roundOrdinal, runId } });
    return true;
}

/**
 * Once a round has a successor, nobody has to answer for its Run any more: a Run that waits for a
 * person is stopped as its owner would stop it, and a failed one is marked seen. Work in progress
 * goes on, and so does a Workflow somebody made or that only called this Review.
 */
async function endReplacedReviewRoundRuns(reviewId: string, currentRoundOrdinal: number): Promise<void> {
    const links = await db.reviewWorkflowRun.findMany({ where: { reviewId }, select: { runId: true, roundOrdinal: true, composedWorkflowRunId: true } });
    const current = links.find(link => link.roundOrdinal === currentRoundOrdinal)?.runId;
    const replaced = links.filter(link => link.roundOrdinal < currentRoundOrdinal
        && link.composedWorkflowRunId === null && link.runId !== current).map(link => link.runId);
    if (replaced.length === 0) return;
    const runs = await db.automationRun.findMany({ where: { id: { in: replaced }, originKind: 'direct', sourceArtifactId: null },
        select: { id: true, accountId: true } });
    for (const { id: runId, accountId } of runs) {
        try {
            const waiting = await db.automationRun.findFirst({ where: { id: runId, AND: [workflowRunAttentionWhere(accountId, { includeInterruptedFailure: false })] },
                select: { state: true, revision: true, finishedAt: true } });
            if (!waiting) continue;
            if (waiting.state !== 'failed') await cancelWorkflowRun({ accountId, runId, expectedRevision: waiting.revision });
            else if (waiting.finishedAt) await setWorkflowRunReadState({ accountId, runId, revision: waiting.revision,
                failedAt: waiting.finishedAt.toISOString() });
        } catch (error) {
            // The Run stays in its owner's list, where Stop still ends it.
            warn({ module: 'reviews', reviewId, runId, error }, 'Could not end the Run of a replaced Review round');
        }
    }
}

/** The existing Artifact mutation calls this once inside its content/publication transaction.
 * Later rounds advance lifecycle state and the covered Session position while retaining the Review's original source identity.
 */
export async function writeReviewRoundState(tx: Tx, input: Readonly<{ isCreate?: true; reviewId: string; metadata: ReviewMetadataWriteV1 | ReviewCreateMetadataV1;
    actorAccountId: string; authentication?: SessionAccessAuthentication; requiredReviewerAccountIds?: ReadonlySet<string> }>): Promise<boolean> {
    const { reviewId, metadata } = input;
    const owningTask = 'owningTask' in metadata ? metadata.owningTask : undefined;
    if (owningTask) {
        if (!input.isCreate) notAdmitted();
        const task = await readTaskResourceInTx(tx, { ...owningTask, actorAccountId: input.actorAccountId,
            authentication: input.authentication });
        if (!task.ok || task.value.access === 'view') notAdmitted();
    }
    const current = input.isCreate ? null : await tx.reviewMetadata.findUnique({
        where: { artifactId: reviewId },
        select: { currentRoundOrdinal: true, state: true, startedAt: true, finishedAt: true },
    });
    if ('startedAt' in metadata) {
        if (metadata.originRunId !== undefined) {
            if (!input.isCreate) notAdmitted();
            await assertReadableWorkflowRunInTx(tx, { runId: metadata.originRunId, actorAccountId: input.actorAccountId,
                authentication: input.authentication });
        }
        const workflowRun = metadata.workflowRunId
            ? { roundOrdinal: metadata.currentRoundOrdinal, runId: metadata.workflowRunId }
            : null;
        const { composedWorkflowRunId } = metadata;
        if (composedWorkflowRunId !== undefined && (!workflowRun || current?.currentRoundOrdinal !== metadata.currentRoundOrdinal)) {
            notAdmitted();
        }
        if (current?.currentRoundOrdinal === metadata.currentRoundOrdinal) {
            // A directly started Review can link its Workflow after launch commits.
            return workflowRun ? writeReviewWorkflowRunLinkInTx(tx, { reviewId, ...workflowRun, composedWorkflowRunId, actorAccountId: input.actorAccountId }) : false;
        }
        if (metadata.currentRoundOrdinal !== (current?.currentRoundOrdinal ?? 0) + 1) notAdmitted();
        if (workflowRun) await admitReviewWorkflowRunInTx(tx, { runId: workflowRun.runId, actorAccountId: input.actorAccountId });
        const data = { state: metadata.state, currentRoundOrdinal: metadata.currentRoundOrdinal,
            startedAt: new Date(metadata.startedAt), finishedAt: metadata.finishedAt === null ? null : new Date(metadata.finishedAt),
            ...await readSourceSessionPosition(tx, { metadata, actorAccountId: input.actorAccountId,
                authentication: input.authentication }),
            ...(workflowRun ? { workflowRuns: { create: workflowRun } } : {}) };
        if (current) {
            await tx.reviewMetadata.update({ where: { artifactId: reviewId },
                data: { ...data, handoverRecipientAccountId: null, handover: getActivePrismaRuntime().DbNull } });
            // Re-admit the requested roster, preserving required/optional flags and policy requirements.
            // Eligibility stays frozen within each round, not across rounds.
            const requests = await tx.reviewRequestedReviewer.findMany({
                where: { reviewId, roundOrdinal: current.currentRoundOrdinal },
                orderBy: reviewRequestedReviewerAdmissionOrder,
                select: { principal: true, required: true },
            });
            await admitReviewRequestedReviewersInTx(tx, { reviewId, roundOrdinal: metadata.currentRoundOrdinal,
                reviewers: requests.map(request => ({ ...parseStoredReviewReviewerPrincipal(request.principal), required: request.required })) });
            afterTx(tx, () => { void endReplacedReviewRoundRuns(reviewId, metadata.currentRoundOrdinal).catch(error => {
                warn({ module: 'reviews', reviewId, error }, 'Could not read the Runs of replaced Review rounds');
            }); });
        } else {
            await tx.reviewMetadata.create({ data: { artifactId: reviewId, projectSourceId: metadata.projectSourceId,
                workflowId: metadata.workflowId, originRunId: metadata.originRunId,
                subjectKind: metadata.subjectKind, sourceKind: metadata.sourceKind, ...(owningTask ? { owningTask } : {}), ...data } });
            if (input.requiredReviewerAccountIds?.size) {
                await admitReviewRequestedReviewersInTx(tx, { reviewId, roundOrdinal: metadata.currentRoundOrdinal,
                    reviewers: Array.from(input.requiredReviewerAccountIds, accountId => ({
                        principal: { kind: 'account', accountId }, required: true, requiredByPolicy: true,
                    })) });
            }
        }
        return true;
    }
    // The sealed body retains every admitted round; this row projects only the latest.
    if (current && metadata.currentRoundOrdinal < current.currentRoundOrdinal) return false;
    if (current?.currentRoundOrdinal !== metadata.currentRoundOrdinal) notAdmitted();
    if (current.state !== 'running') {
        if (current.state === metadata.state && current.finishedAt?.getTime() === metadata.finishedAt) return false;
        // Person-only admission starts completed; its original Artifact CAS may
        // correct a refused reviewer request before any subsequent content write.
        // A failed round can still get its own Run's late result: who may bring it stands in the sealed
        // round, which its writer has read at the version this same write compares.
        if (current.state !== 'failed' && !(current.state === 'completed' && current.finishedAt?.getTime() === current.startedAt.getTime()
            && (metadata.state === 'failed' || metadata.state === 'cancelled'))) notAdmitted();
    }
    await tx.reviewMetadata.update({ where: { artifactId: reviewId }, data: { state: metadata.state, finishedAt: new Date(metadata.finishedAt) } });
    return true;
}
