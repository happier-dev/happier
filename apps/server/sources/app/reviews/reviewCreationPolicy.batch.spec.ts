import { describe, expect, it, vi } from 'vitest';

const {
    resolveProjectSourceAccessInTx,
    classifySubjectExternalToTeamsInTx,
    enforceTeamsExternalSharingPolicyInTx,
} = vi.hoisted(() => ({
    resolveProjectSourceAccessInTx: vi.fn(),
    classifySubjectExternalToTeamsInTx: vi.fn(),
    enforceTeamsExternalSharingPolicyInTx: vi.fn(),
}));

vi.mock('@/app/projects/sources/projectSourceService', () => ({
    resolveProjectSourceAccessInTx,
}));
vi.mock('@/app/session/access/sessionAccessExternalSharingPolicy', () => ({
    classifySubjectExternalToTeamsInTx,
    enforceTeamsExternalSharingPolicyInTx,
}));

import { mayAdmitReviewExternalGrantsInTx } from './reviewCreationPolicy';

describe('mayAdmitReviewExternalGrantsInTx batching cost contract (B11)', () => {
    it('batches 10 reviews x 4 principals without O(items x principals) query fan-out', async () => {
        resolveProjectSourceAccessInTx.mockReset();
        classifySubjectExternalToTeamsInTx.mockReset();
        enforceTeamsExternalSharingPolicyInTx.mockReset();

        const findMany = vi.fn(async ({ where }: { where: { artifactId: { in: string[] } } }) =>
            where.artifactId.in.map((artifactId, index) => ({
                artifactId,
                projectSourceId: index < 5 ? 'src-1' : 'src-2',
            })),
        );
        const tx = { reviewMetadata: { findMany } } as never;

        resolveProjectSourceAccessInTx.mockImplementation(async (_tx: unknown, _actor: string, sourceId: string) => ({
            ok: true,
            owner: { kind: 'team', teamId: sourceId === 'src-1' ? 'team-1' : 'team-2' },
            source: { audience: [] },
        }));
        classifySubjectExternalToTeamsInTx.mockImplementation(async (_tx: unknown, input: { primaryTeamIds: string[] }) =>
            new Map(input.primaryTeamIds.map(teamId => [teamId, true])),
        );
        enforceTeamsExternalSharingPolicyInTx.mockResolvedValue(new Map());

        const items = Array.from({ length: 10 }, (_, index) => ({
            id: `review-${index}`,
            accountId: 'owner-1',
        }));
        const principals = [
            { kind: 'account' as const, accountId: 'guest-1' },
            { kind: 'account' as const, accountId: 'guest-2' },
            { kind: 'team' as const, teamId: 'team-ext' },
            { kind: 'account' as const, accountId: 'guest-1' }, // duplicate principal must be deduplicated
        ];

        const allowed = await mayAdmitReviewExternalGrantsInTx(tx, {
            actorAccountId: 'actor-1',
            items,
            principals,
        });

        expect(allowed).toBe(true);
        // 1 batched metadata query (not 10 x 4 = 40)
        expect(findMany).toHaveBeenCalledTimes(1);
        // 2 unique project sources resolved once each (not 40)
        expect(resolveProjectSourceAccessInTx).toHaveBeenCalledTimes(2);
        // 3 unique principals classified once each (not 40)
        expect(classifySubjectExternalToTeamsInTx).toHaveBeenCalledTimes(3);
        // 1 batched external sharing policy check (not 40)
        expect(enforceTeamsExternalSharingPolicyInTx).toHaveBeenCalledTimes(1);
    });

    it('short-circuits with 0 DB queries when widening principal set is empty', async () => {
        const findMany = vi.fn();
        const tx = { reviewMetadata: { findMany } } as never;
        const allowed = await mayAdmitReviewExternalGrantsInTx(tx, {
            actorAccountId: 'actor-1',
            items: [{ id: 'review-1', accountId: 'owner-1' }],
            principals: [],
        });
        expect(allowed).toBe(true);
        expect(findMany).toHaveBeenCalledTimes(0);
    });
});
