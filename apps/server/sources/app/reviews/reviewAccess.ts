import type { Prisma } from '@prisma/client';
import { resolveArtifactAccessBatchInTx, resolveArtifactAccessInTx, resolveArtifactAccessWithTimestampsInTx, type ArtifactAccess, type ArtifactFullReadResult, type ArtifactListReadResult } from '@/app/artifacts/artifactAccessService';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';

/** One request's admitted Artifact authority for a durable Review. */
export type ReviewAccessCapability = Readonly<Pick<ArtifactAccess, 'ownerAccountId' | 'level' | 'encryptionMode'> & { reviewId: string; currentRoundOrdinal?: number; handoverRecipientAccountId?: string | null; owningTask?: unknown }>;

export const FIRST_REVIEW_WORKFLOW_RUN = { roundOrdinal: 1 } as const;

const reviewDetailInclude = {
    workflowRuns: { where: FIRST_REVIEW_WORKFLOW_RUN, select: { runId: true } },
} as const satisfies Prisma.ReviewMetadataInclude;

/** Admitted Review display facts for the current read snapshot. */
export type ReviewDetailAdmission = ReviewAccessCapability & Readonly<{
    detail: Readonly<{ metadata: Prisma.ReviewMetadataGetPayload<{ include: typeof reviewDetailInclude }>; createdAt: Date; updatedAt: Date }>;
    content?: ArtifactFullReadResult;
    header?: ArtifactListReadResult;
}>;

type ReviewAccessInput = Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication; reviewId: string }>;
type ReviewDetailInput = Readonly<{ includeDetail?: true; includeContentArtifact?: boolean; includeHeaderArtifact?: boolean }>;

export function resolveReviewAccessInTx(tx: Tx, input: ReviewAccessInput & ReviewDetailInput & { includeDetail: true }): Promise<ReviewDetailAdmission | null>;
export function resolveReviewAccessInTx(tx: Tx, input: ReviewAccessInput): Promise<ReviewAccessCapability | null>;
export async function resolveReviewAccessInTx(tx: Tx, input: ReviewAccessInput & ReviewDetailInput): Promise<ReviewAccessCapability | ReviewDetailAdmission | null> {
    const artifactInput = { actorAccountId: input.actorAccountId, authentication: input.authentication, artifactId: input.reviewId,
        includeContent: input.includeContentArtifact, includeHeader: input.includeHeaderArtifact };
    const artifact = input.includeDetail ? await resolveArtifactAccessWithTimestampsInTx(tx, artifactInput) : null;
    const access = input.includeDetail ? artifact?.access : await resolveArtifactAccessInTx(tx, artifactInput);
    if (!access) return null;
    const capability = { reviewId: input.reviewId, ownerAccountId: access.ownerAccountId,
        level: access.level, encryptionMode: access.encryptionMode };
    const where = { artifactId: input.reviewId };
    if (artifact) {
        const metadata = await tx.reviewMetadata.findUnique({ where, include: reviewDetailInclude });
        return metadata ? { ...capability, currentRoundOrdinal: metadata.currentRoundOrdinal,
            handoverRecipientAccountId: metadata.handoverRecipientAccountId,
            detail: { metadata, createdAt: artifact.createdAt, updatedAt: artifact.updatedAt },
            content: artifact.content, header: artifact.header } : null;
    }
    const metadata = await tx.reviewMetadata.findUnique({ where, select: { artifactId: true, currentRoundOrdinal: true, handoverRecipientAccountId: true, owningTask: true } });
    return metadata ? { ...capability, currentRoundOrdinal: metadata.currentRoundOrdinal,
        handoverRecipientAccountId: metadata.handoverRecipientAccountId, owningTask: metadata.owningTask } : null;
}

/** The refusal for a Review that did not open; it names the caller's own Team when its sign-in would open it. */
export async function reviewNotFoundInTx(tx: Tx, input: ReviewAccessInput) {
    const signInTeamIds = new Map<string, string>();
    await resolveArtifactAccessBatchInTx(tx, { actorAccountId: input.actorAccountId, authentication: input.authentication,
        artifactIds: [input.reviewId], signInTeamIds });
    return Object.assign(new Error('review_not_found'), { code: 'review_not_found' as const, signInTeamId: signInTeamIds.get(input.reviewId) });
}
