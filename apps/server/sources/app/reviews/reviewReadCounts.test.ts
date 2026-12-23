import { describe, expect, it, vi } from 'vitest';
import { ReviewListItemV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ReviewHumanStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { Tx } from '@/storage/inTx';
import { resolveReviewAccessInTx } from './reviewAccess';
import { readAdmittedReviewDetailInTx } from './reviewListService';
import { readAdmittedReviewHumanStateInTx } from './reviewHumanService';
import { readAdmittedReviewGetInTx } from './readRoutes';

// The Tx is the database boundary in these query-count probes. Use its
// provider's real SQL values without creating a live client for the fake Tx.
vi.mock('@/storage/prisma', async importOriginal => {
    const actual = await importOriginal<typeof import('@/storage/prisma')>();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});

describe('composed admitted Review read', () => {
    it('reads each shared Review fact once from admission through detail and attention', async () => {
        let groupedQueries = 0;
        let metadataQueries = 0;
        let artifactQueries = 0;
        const artifact = {
            id: 'review', kind: null, accountId: 'owner', ownerTeamId: null, sharedFolderId: null, account: { encryptionMode: 'plain' },
            createdAt: new Date(1), updatedAt: new Date(2),
            grants: [{ id: 'grant', principalKind: 'account', accountId: 'person', teamId: null, teamGroupId: null,
                accessLevel: 'edit', account: { status: 'active' }, team: null, teamGroup: null }],
        };
        const metadata = { artifactId: 'review', subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 2, projectSourceId: null, workflowId: null,
            startedAt: new Date(1), finishedAt: new Date(2), workflowRuns: [] };
        // Prisma is the persistent boundary. A selected metadata relation reads the same stored facts.
        const tx = {
            artifact: {
                findMany: async () => { artifactQueries++; return [artifact]; },
                findUnique: async ({ select }: { select: { reviewMetadata?: boolean } }) => {
                    artifactQueries++;
                    if (select.reviewMetadata) {
                        metadataQueries++;
                        return { ...artifact, reviewMetadata: metadata };
                    }
                    return artifact;
                },
            },
            reviewMetadata: {
                findUnique: async () => { metadataQueries++; return metadata; },
                findMany: async () => { metadataQueries++; return [metadata]; },
            },
            reviewRequestedReviewer: { findMany: async () => [] },
            reviewVerdict: { findMany: async () => [] },
            $queryRaw: async () => { groupedQueries++; return [{ reviewId: 'review', findingSeverity: null, total: 51, needsDecision: 1 }]; },
        } as unknown as Tx;
        const access = await resolveReviewAccessInTx(tx, { actorAccountId: 'person', reviewId: 'review', includeDetail: true });
        if (!access) throw new Error('Expected shared Review access');
        expect(access).toMatchObject({ ownerAccountId: 'owner', level: 'edit' });
        const review = await readAdmittedReviewDetailInTx(tx, access);
        const input = { actorAccountId: 'person', access,
            facts: { currentRoundOrdinal: review.currentRoundOrdinal, pendingDecisionCount: review.counts.needsDecision } };
        const human = await readAdmittedReviewHumanStateInTx(tx, input);
        expect(review).toMatchObject({ reviewId: 'review', currentRoundOrdinal: 2, createdAt: 1, updatedAt: 2 });
        expect(review.counts).toEqual({ total: 51, needsDecision: 1, blockingCount: 0, findingsBySeverity: {} });
        expect(human.needsYou).toMatchObject({ roundOrdinal: 2, pendingDecisions: true, needsYou: true });
        expect({ artifactQueries, metadataQueries, groupedQueries }).toEqual({ artifactQueries: 1, metadataQueries: 1, groupedQueries: 1 });
    });

    it('executes counts, requested reviewers, and verdicts serially in tx on review.get without redundant Zod parses', async () => {
        const artifact = {
            id: 'review', kind: null, accountId: 'owner', ownerTeamId: null, sharedFolderId: null, account: { encryptionMode: 'plain' },
            createdAt: new Date(1), updatedAt: new Date(2),
            grants: [{ id: 'grant', principalKind: 'account', accountId: 'person', teamId: null, teamGroupId: null,
                accessLevel: 'edit', account: { status: 'active' }, team: null, teamGroup: null }],
        };
        const metadata = { artifactId: 'review', subjectKind: 'repository', sourceKind: 'direct',
            state: 'completed', currentRoundOrdinal: 2, projectSourceId: null, workflowId: null,
            sourceSessionId: null, sourceSessionSeq: null,
            startedAt: new Date(1), finishedAt: new Date(2), workflowRuns: [] };
        const postAccessReads: string[] = [];
        let audienceReads = 0;
        let inFlight = 0;
        let maxConcurrent = 0;
        const track = async <T>(label: string | null, fn: () => T): Promise<T> => {
            inFlight += 1;
            if (inFlight > maxConcurrent) maxConcurrent = inFlight;
            if (label) postAccessReads.push(label);
            await Promise.resolve();
            try { return fn(); } finally { inFlight -= 1; }
        };
        const tx = {
            artifact: {
                findMany: () => { audienceReads++; return track(null, () => [artifact]); },
                findUnique: () => track(null, () => artifact),
            },
            reviewMetadata: { findUnique: () => track(null, () => metadata) },
            reviewRequestedReviewer: { findMany: () => track('requests', () => []) },
            reviewVerdict: { findMany: () => track('verdicts', () => []) },
            $queryRaw: () => track('counts', () => [{ reviewId: 'review', findingSeverity: null, total: 5, needsDecision: 2 }]),
        } as unknown as Tx;
        const itemParse = vi.spyOn(ReviewListItemV1Schema, 'parse');
        const humanParse = vi.spyOn(ReviewHumanStateV1Schema, 'parse');
        try {
            const result = await readAdmittedReviewGetInTx(tx, { actorAccountId: 'person', reviewId: 'review', includeContentArtifact: false });
            expect(maxConcurrent).toBe(1);
            expect(postAccessReads).toEqual(['counts', 'requests', 'verdicts']);
            expect(audienceReads).toBe(0);
            expect(itemParse).toHaveBeenCalledTimes(0);
            expect(humanParse).toHaveBeenCalledTimes(0);
            expect(result.review.counts).toEqual({ total: 5, needsDecision: 2, blockingCount: 0, findingsBySeverity: {} });
            expect(result.human.needsYou).toMatchObject({ reviewId: 'review', roundOrdinal: 2, pendingDecisions: true, needsYou: true });
        } finally {
            vi.restoreAllMocks();
        }
    });
});
