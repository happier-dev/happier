import { describe, expect, it } from 'vitest';
import type { Tx } from '@/storage/inTx';
import { readAdmittedReviewHumanStateInTx, readAdmittedReviewNeedsYouInTx, submitAdmittedReviewVerdictInTx } from './reviewHumanService';

describe('admitted Review attention inventory', () => {
    it('executes verdict admission reads serially in tx and reuses the admitted round on replay', async () => {
        const reads: string[] = [];
        let inFlight = 0;
        let maxConcurrent = 0;
        const track = async <T>(label: string, fn: () => T): Promise<T> => {
            inFlight += 1;
            if (inFlight > maxConcurrent) maxConcurrent = inFlight;
            reads.push(label);
            await Promise.resolve();
            try { return fn(); } finally { inFlight -= 1; }
        };
        const request = { reviewId: 'review', id: 'requested', roundOrdinal: 2,
            principal: { kind: 'account', accountId: 'person' }, required: true, eligibleAccounts: [{ accountId: 'person' }] };
        const verdict = { reviewId: 'review', accountId: 'person', roundOrdinal: 2, verdict: 'approve',
            content: null, revision: 1, submittedAt: new Date(1) };
        // Only persistent IO is replaced: the admission, replay and human projection stay real.
        const tx = {
            reviewMetadata: {
                findUnique: () => track('round', () => ({ currentRoundOrdinal: 2 })),
                findMany: () => track('round', () => [{ artifactId: 'review', currentRoundOrdinal: 2 }]),
            },
            reviewRequestedReviewer: {
                findFirst: () => track('eligibility', () => ({ id: request.id })),
                findMany: () => track('eligibility', () => [request]),
            },
            reviewVerdict: {
                findUnique: () => track('previous', () => verdict),
                findMany: () => track('previous', () => [verdict]),
            },
            artifact: { findMany: () => track('audiences', () => [{ id: 'review', kind: 'v1:other:review.v1', accountId: 'person',
                sharedFolderId: null, account: { encryptionMode: 'plain' }, grants: [] }]) },
            $queryRaw: () => track('counts', () => []),
        } as unknown as Tx;
        const result = await submitAdmittedReviewVerdictInTx(tx, { actorAccountId: 'person',
            access: { reviewId: 'review', ownerAccountId: 'person', level: 'owner', encryptionMode: 'plain' },
            request: { reviewId: 'review', roundOrdinal: 2, verdict: 'approve' } });
        expect(result).toMatchObject({ reviewId: 'review', roundOrdinal: 2, verdicts: [{ revision: 1, verdict: 'approve' }] });
        expect(maxConcurrent).toBe(1);
        expect(reads).toEqual(['round', 'eligibility', 'previous', 'counts', 'audiences']);
        expect(reads.filter(read => read === 'round')).toHaveLength(1);
    });
    it('reads human facts as a batch and keeps renewed, submitted and unrequested Reviews separate', async () => {
        const reads: string[] = [];
        const metadata = ['renewed', 'submitted', 'findings'].map(artifactId => ({ artifactId, currentRoundOrdinal: 2 }));
        const requests = ['renewed', 'submitted'].map(reviewId => ({ reviewId, id: reviewId, roundOrdinal: 2,
            principal: { kind: 'account', accountId: 'person' }, required: true,
            eligibleAccounts: [{ accountId: 'person' }] }));
        const verdicts = [{ reviewId: 'submitted', accountId: 'person', roundOrdinal: 2, verdict: 'approve',
            content: null, revision: 1, submittedAt: new Date(2) }];
        type Where = { reviewId?: string | { in: readonly string[] }; artifactId?: string | { in: readonly string[] }; OR?: readonly Where[] };
        const matches = (where: Where, id: string): boolean => {
            if (where.OR) return where.OR.some(arm => matches(arm, id));
            const selected = where.reviewId ?? where.artifactId;
            return typeof selected === 'string' ? selected === id : selected?.in.includes(id) === true;
        };
        // Prisma is the persistent database boundary. Keep all Review projection
        // logic real, and record query shape rather than mocking the human owner.
        const tx = {
            artifact: { findMany: async () => {
                reads.push('audiences');
                return requests.map(row => ({ id: row.reviewId, kind: 'v1:other:review.v1', accountId: 'owner',
                    account: { encryptionMode: 'plain' }, grants: [{ principalKind: 'account', accountId: 'person',
                        teamId: null, teamGroupId: null, accessLevel: 'edit', account: { status: 'active' } }] }));
            } },
            reviewMetadata: {
                findUnique: async ({ where }: { where: { artifactId: string } }) => {
                    reads.push('metadata'); return metadata.find(row => row.artifactId === where.artifactId);
                },
                findMany: async ({ where }: { where: { artifactId: { in: readonly string[] } } }) => {
                    reads.push('metadata'); return metadata.filter(row => matches(where, row.artifactId));
                },
            },
            reviewRequestedReviewer: { findMany: async ({ where }: { where: { reviewId: string | { in: readonly string[] } } }) => {
                reads.push('requests'); return requests.filter(row => matches(where, row.reviewId));
            } },
            reviewVerdict: { findMany: async ({ where }: { where: { reviewId: string | { in: readonly string[] } } }) => {
                reads.push('verdicts'); return verdicts.filter(row => matches(where, row.reviewId));
            } },
            $queryRaw: async () => { reads.push('counts'); return [{ reviewId: 'findings', total: 1, needsDecision: 1 }]; },
        } as unknown as Tx;
        const result = await readAdmittedReviewNeedsYouInTx(tx, { actorAccountId: 'person',
            reviews: metadata.map(row => ({ reviewId: row.artifactId, ownerAccountId: 'owner', level: 'edit', encryptionMode: 'plain' })) });
        expect([...result.values()]).toMatchObject([
            { reviewId: 'renewed', roundOrdinal: 2, requestedVerdict: true, pendingDecisions: false, needsYou: true },
            { reviewId: 'submitted', requestedVerdict: false, pendingDecisions: false, needsYou: false },
            { reviewId: 'findings', requestedVerdict: false, pendingDecisions: true, needsYou: true },
        ]);
        expect(reads.sort()).toEqual(['counts', 'metadata', 'requests', 'verdicts']);
    });

    it('runs counts and human row reads serially in tx and skips audience lookup when no reviewers are requested', async () => {
        const reads: string[] = [];
        let audienceReads = 0;
        let inFlight = 0;
        let maxConcurrent = 0;
        const track = async <T>(label: string, fn: () => T): Promise<T> => {
            inFlight += 1;
            if (inFlight > maxConcurrent) maxConcurrent = inFlight;
            reads.push(label);
            await Promise.resolve();
            try { return fn(); } finally { inFlight -= 1; }
        };
        const tx = {
            artifact: { findMany: () => { audienceReads++; return track('audiences', () => []); } },
            reviewMetadata: { findMany: () => track('metadata', () => [{ artifactId: 'review', currentRoundOrdinal: 2 }]) },
            reviewRequestedReviewer: { findMany: () => track('requests', () => []) },
            reviewVerdict: { findMany: () => track('verdicts', () => []) },
            $queryRaw: () => track('counts', () => [{ reviewId: 'review', total: 3, needsDecision: 1 }]),
        } as unknown as Tx;
        const state = await readAdmittedReviewHumanStateInTx(tx, {
            actorAccountId: 'person',
            access: { reviewId: 'review', ownerAccountId: 'owner', level: 'edit', encryptionMode: 'plain' },
        });
        expect(maxConcurrent).toBe(1);
        expect(reads).toEqual(['counts', 'metadata', 'requests', 'verdicts']);
        expect(audienceReads).toBe(0);
        expect(state.needsYou).toMatchObject({ reviewId: 'review', roundOrdinal: 2, pendingDecisions: true, needsYou: true });
    });
});
