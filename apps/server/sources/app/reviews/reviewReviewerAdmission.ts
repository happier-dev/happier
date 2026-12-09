import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { Tx } from '@/storage/inTx';
import { randomUUID } from 'node:crypto';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Prisma } from '@prisma/client';

export function reviewReviewerPrincipalKey(principal: PrincipalRefV1): string {
    return principal.kind === 'account' ? `account:${principal.accountId}`
        : principal.kind === 'team' ? `team:${principal.teamId}` : `group:${principal.teamId}:${principal.groupId}`;
}

export type AdmittedReviewRequestedReviewerRow = Readonly<{
    id: string;
    reviewId: string;
    roundOrdinal: number;
    principal: PrincipalRefV1;
    required: boolean;
    eligibleAccounts: readonly Readonly<{ accountId: string }>[];
}>;

/** A request's eligible people are resolved once, when its round is admitted. */
export async function admitReviewRequestedReviewersInTx(tx: Tx, input: Readonly<{
    reviewId: string;
    roundOrdinal: number;
    reviewers: readonly Readonly<{ principal: PrincipalRefV1; required: boolean }>[];
}>): Promise<readonly AdmittedReviewRequestedReviewerRow[]> {
    if (input.reviewers.length === 0) return [];
    const teamIds = [...new Set(input.reviewers.flatMap(({ principal }) => principal.kind === 'team' ? [principal.teamId] : []))];
    const groupIds = [...new Set(input.reviewers.flatMap(({ principal }) => principal.kind === 'group' ? [principal.groupId] : []))];
    const membership = { status: 'active', account: { status: 'active' }, team: { archivedAt: null },
        role: { in: ['owner', 'admin', 'member'] } } satisfies Prisma.TeamMembershipWhereInput;
    const [teamRows, groupRows] = await Promise.all([
        Promise.all(portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 7 }).map(ids =>
            tx.teamMembership.findMany({ where: { teamId: { in: [...ids] }, ...membership }, select: { teamId: true, accountId: true } }))),
        Promise.all(portableQueryChunks({ values: groupIds, bindingsPerValue: 1, fixedBindings: 7 }).map(ids =>
            tx.teamGroupMembership.findMany({ where: { teamGroupId: { in: [...ids] }, teamMembership: membership },
                select: { teamGroupId: true, teamMembership: { select: { accountId: true } } } }))),
    ]);
    const teamAccounts = new Map<string, string[]>();
    for (const row of teamRows.flat()) {
        const accounts = teamAccounts.get(row.teamId) ?? [];
        accounts.push(row.accountId);
        teamAccounts.set(row.teamId, accounts);
    }
    const groupAccounts = new Map<string, string[]>();
    for (const row of groupRows.flat()) {
        const accounts = groupAccounts.get(row.teamGroupId) ?? [];
        accounts.push(row.teamMembership.accountId);
        groupAccounts.set(row.teamGroupId, accounts);
    }
    const requests = input.reviewers.map(reviewer => ({ id: randomUUID(), reviewId: input.reviewId, roundOrdinal: input.roundOrdinal,
        principalKey: reviewReviewerPrincipalKey(reviewer.principal), principal: reviewer.principal, required: reviewer.required }));
    for (const chunk of portableQueryChunks({ values: requests, bindingsPerValue: 7 })) {
        await tx.reviewRequestedReviewer.createMany({ data: [...chunk] });
    }
    const admittedRows: AdmittedReviewRequestedReviewerRow[] = [];
    const eligibleAccounts: Array<{ requestId: string; accountId: string }> = [];
    for (const request of requests) {
        const principal = request.principal;
        const accountIds = principal.kind === 'account' ? [principal.accountId]
            : principal.kind === 'team' ? teamAccounts.get(principal.teamId) ?? [] : groupAccounts.get(principal.groupId) ?? [];
        const accounts = accountIds.map(accountId => {
            eligibleAccounts.push({ requestId: request.id, accountId });
            return { accountId };
        });
        admittedRows.push({
            id: request.id,
            reviewId: request.reviewId,
            roundOrdinal: request.roundOrdinal,
            principal: request.principal,
            required: request.required,
            eligibleAccounts: accounts,
        });
    }
    for (const chunk of portableQueryChunks({ values: eligibleAccounts, bindingsPerValue: 2 })) {
        await tx.reviewRequestedReviewerAccount.createMany({ data: [...chunk] });
    }
    return admittedRows;
}
