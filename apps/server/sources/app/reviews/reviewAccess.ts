import type { Prisma } from '@prisma/client';
import { resolveArtifactAccessInTx, resolveArtifactAccessWithTimestampsInTx, type ArtifactFullReadResult, type ArtifactListReadResult } from '@/app/artifacts/artifactAccessService';
import type { ResourceGrantAccess } from '@/app/teams/resourceGrantAccess';
import type { Tx } from '@/storage/inTx';

/** One request's admitted Artifact authority for a durable Review. */
export type ReviewAccessCapability = Readonly<ResourceGrantAccess & { reviewId: string; currentRoundOrdinal?: number }>;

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

type ReviewAccessInput = Readonly<{ actorAccountId: string; reviewId: string }>;
type ReviewDetailInput = Readonly<{ includeDetail?: true; includeContentArtifact?: boolean; includeHeaderArtifact?: boolean }>;

export function resolveReviewAccessInTx(tx: Tx, input: ReviewAccessInput & ReviewDetailInput & { includeDetail: true }): Promise<ReviewDetailAdmission | null>;
export function resolveReviewAccessInTx(tx: Tx, input: ReviewAccessInput): Promise<ReviewAccessCapability | null>;
export async function resolveReviewAccessInTx(tx: Tx, input: ReviewAccessInput & ReviewDetailInput): Promise<ReviewAccessCapability | ReviewDetailAdmission | null> {
    const artifactInput = { actorAccountId: input.actorAccountId, artifactId: input.reviewId,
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
            detail: { metadata, createdAt: artifact.createdAt, updatedAt: artifact.updatedAt },
            content: artifact.content, header: artifact.header } : null;
    }
    const metadata = await tx.reviewMetadata.findUnique({ where, select: { artifactId: true, currentRoundOrdinal: true } });
    return metadata ? { ...capability, currentRoundOrdinal: metadata.currentRoundOrdinal } : null;
}
