import { describe, expect, it, vi } from 'vitest';

const {
    resolveProjectSourcesAccessInTx,
    classifySubjectsExternalToTeamsInTx,
    enforceTeamsExternalSharingPolicyInTx,
} = vi.hoisted(() => ({
    resolveProjectSourcesAccessInTx: vi.fn(),
    classifySubjectsExternalToTeamsInTx: vi.fn(),
    enforceTeamsExternalSharingPolicyInTx: vi.fn(),
}));

vi.mock('@/app/projects/sources/projectSourceService', () => ({
    resolveProjectSourceAccessInTx: vi.fn(),
    resolveProjectSourcesAccessInTx,
}));
vi.mock('@/app/session/access/sessionAccessExternalSharingPolicy', () => ({
    classifySubjectsExternalToTeamsInTx,
    enforceTeamsExternalSharingPolicyInTx,
}));

import { mayAdmitReviewExternalGrantsInTx } from './reviewCreationPolicy';

describe('mayAdmitReviewExternalGrantsInTx batching cost contract (B11)', () => {
    it('batches 10 reviews x 4 principals without O(items x principals) query fan-out', async () => {
        resolveProjectSourcesAccessInTx.mockReset();
        classifySubjectsExternalToTeamsInTx.mockReset();
        enforceTeamsExternalSharingPolicyInTx.mockReset();

        const findMany = vi.fn(async ({ where }: { where: { artifactId: { in: string[] } } }) =>
            where.artifactId.in.map((artifactId, index) => ({
                artifactId,
                projectSourceId: index < 5 ? 'src-1' : 'src-2',
            })),
        );
        const tx = { reviewMetadata: { findMany } } as never;

        resolveProjectSourcesAccessInTx.mockImplementation(async (_tx: unknown, _actor: string, sourceIds: readonly string[]) =>
            new Map(sourceIds.map((sourceId) => [sourceId, {
                ok: true,
                owner: { kind: 'team', teamId: sourceId === 'src-1' ? 'team-1' : 'team-2' },
                source: { audience: [] },
            }])),
        );
        classifySubjectsExternalToTeamsInTx.mockImplementation(async (_tx: unknown, input: { primaryTeamIds: readonly string[]; subjects: readonly unknown[] }) =>
            new Map(input.subjects.map((subject) => [subject, new Map(input.primaryTeamIds.map((teamId) => [teamId, true]))])),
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
        // 1 batched ProjectSource access query for both unique project sources
        expect(resolveProjectSourcesAccessInTx).toHaveBeenCalledTimes(1);
        expect(resolveProjectSourcesAccessInTx.mock.calls[0]?.[2]).toEqual(['src-1', 'src-2']);
        // 1 batched externality classification for all 3 unique principals
        expect(classifySubjectsExternalToTeamsInTx).toHaveBeenCalledTimes(1);
        expect(classifySubjectsExternalToTeamsInTx.mock.calls[0]?.[1].subjects).toHaveLength(3);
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
