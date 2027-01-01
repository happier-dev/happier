import { normalizeReviewRequiredReviewerAccountIdsV1 } from '@happier-dev/protocol/reviews/reviewCreationAudienceV1';
import { PrincipalRefV1Schema, type PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { Tx } from '@/storage/inTx';
import { randomUUID } from 'node:crypto';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Prisma } from '@prisma/client';
import { EFFECTIVE_TEAM_GROUP_MEMBERSHIP_WHERE } from '@/app/teams/groups/effectiveGroupMembership';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE, SEATED_TEAM_ROLE_WHERE } from '@/app/teams/memberships/effectiveMembership';

export const reviewRequestedReviewerAdmissionOrder = [
    { createdAt: 'asc' },
    { id: 'asc' },
] satisfies Prisma.ReviewRequestedReviewerOrderByWithRelationInput[];

export function reviewReviewerPrincipalKey(principal: PrincipalRefV1): string {
    return principal.kind === 'account' ? `account:${principal.accountId}`
        : principal.kind === 'team' ? `team:${principal.teamId}` : `group:${principal.teamId}:${principal.groupId}`;
}

async function readActiveReviewAccountIdsInTx(tx: Tx, accountIds: readonly string[]): Promise<Set<string>> {
    const active = new Set<string>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.account.findMany({ where: { id: { in: [...ids] }, status: 'active' }, select: { id: true } });
        for (const row of rows) active.add(row.id);
    }
    return active;
}

/** Names admitted by the policy wire schema must identify exact, active Home Accounts. */
export async function admitRequiredReviewPolicyAccountIdsInTx(
    tx: Tx, configured: readonly string[], previous?: readonly string[],
): Promise<string[] | null> {
    const ids = normalizeReviewRequiredReviewerAccountIdsV1(configured);
    const previousIds = new Set(previous ?? []);
    const newlyAddedIds = ids.filter(accountId => !previousIds.has(accountId));
    const active = await readActiveReviewAccountIdsInTx(tx, newlyAddedIds);
    // Match the exact persisted ID even when a provider uses a case-insensitive collation.
    return newlyAddedIds.every(accountId => active.has(accountId)) ? ids : null;
}

type ReviewReviewerPrincipal =
    | Readonly<{ principal: PrincipalRefV1; requiredByPolicy?: never }>
    | Readonly<{ principal: Extract<PrincipalRefV1, { kind: 'account' }>; requiredByPolicy: true }>;

/** Fail-closed fast path for canonical stored PrincipalRefV1 JSON; non-canonical inputs delegate to Zod. */
export function parseStoredReviewReviewerPrincipal(value: unknown): ReviewReviewerPrincipal {
    const isPlainObject = value !== null && typeof value === 'object'
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
    if (isPlainObject && 'kind' in value) {
        const kind = value.kind;
        if (kind === 'account') {
            const accountId = 'accountId' in value ? value.accountId : undefined;
            if (typeof accountId === 'string' && accountId.length > 0) {
                if (Object.keys(value).length === 2) return { principal: { kind: 'account', accountId } };
                if (Object.keys(value).length === 3 && 'requiredByPolicy' in value && value.requiredByPolicy === true) {
                    return { principal: { kind: 'account', accountId }, requiredByPolicy: true };
                }
            }
        } else if (kind === 'team') {
            const teamId = 'teamId' in value ? value.teamId : undefined;
            if (typeof teamId === 'string' && teamId.length > 0 && Object.keys(value).length === 2) {
                return { principal: { kind: 'team', teamId } };
            }
        } else if (kind === 'group') {
            const teamId = 'teamId' in value ? value.teamId : undefined;
            const groupId = 'groupId' in value ? value.groupId : undefined;
            if (typeof teamId === 'string' && teamId.length > 0 && typeof groupId === 'string' && groupId.length > 0 && Object.keys(value).length === 3) {
                return { principal: { kind: 'group', teamId, groupId } };
            }
        }
    }
    return { principal: PrincipalRefV1Schema.parse(value) };
}

export type AdmittedReviewRequestedReviewerRow = Readonly<{
    id: string;
    reviewId: string;
    roundOrdinal: number;
    principal: PrincipalRefV1 | (Extract<PrincipalRefV1, { kind: 'account' }> & { requiredByPolicy: true });
    required: boolean;
    eligibleAccounts: readonly Readonly<{ accountId: string }>[];
}>;

/** A request's eligible people are resolved once, when its round is admitted. */
export async function admitReviewRequestedReviewersInTx(tx: Tx, input: Readonly<{
    reviewId: string;
    roundOrdinal: number;
    reviewers: readonly (ReviewReviewerPrincipal & Readonly<{ required: boolean }>)[];
}>): Promise<readonly AdmittedReviewRequestedReviewerRow[]> {
    if (input.reviewers.length === 0) return [];
    const teamIds = [...new Set(input.reviewers.flatMap(({ principal }) => principal.kind === 'team' ? [principal.teamId] : []))];
    const groupIds = [...new Set(input.reviewers.flatMap(({ principal }) => principal.kind === 'group' ? [principal.groupId] : []))];
    const teamAccounts = new Map<string, string[]>();
    for (const ids of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 7 })) {
        const rows = await tx.teamMembership.findMany({ where: { teamId: { in: [...ids] }, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, ...SEATED_TEAM_ROLE_WHERE }, select: { teamId: true, accountId: true } });
        for (const row of rows) {
            const accounts = teamAccounts.get(row.teamId) ?? [];
            accounts.push(row.accountId);
            teamAccounts.set(row.teamId, accounts);
        }
    }
    const groupAccounts = new Map<string, string[]>();
    for (const ids of portableQueryChunks({ values: groupIds, bindingsPerValue: 1, fixedBindings: 7 })) {
        const rows = await tx.teamGroupMembership.findMany({
            where: {
                ...EFFECTIVE_TEAM_GROUP_MEMBERSHIP_WHERE,
                teamGroupId: { in: [...ids] },
                teamMembership: { ...EFFECTIVE_TEAM_GROUP_MEMBERSHIP_WHERE.teamMembership, ...SEATED_TEAM_ROLE_WHERE },
            },
            select: { teamGroupId: true, teamMembership: { select: { accountId: true } } },
        });
        for (const row of rows) {
            const accounts = groupAccounts.get(row.teamGroupId) ?? [];
            accounts.push(row.teamMembership.accountId);
            groupAccounts.set(row.teamGroupId, accounts);
        }
    }
    const policyIds = input.reviewers.flatMap(reviewer => reviewer.requiredByPolicy ? [reviewer.principal.accountId] : []);
    const activePolicyAccounts = await readActiveReviewAccountIdsInTx(tx, policyIds);
    const admittedReviewers = input.reviewers.filter(reviewer => !reviewer.requiredByPolicy
        || activePolicyAccounts.has(reviewer.principal.accountId));
    // Assign UUIDs in sort order so createdAt ties preserve the admitted input order.
    const requestIds = admittedReviewers.map(() => randomUUID()).sort();
    const requests = admittedReviewers.map((reviewer, index) => ({ id: requestIds[index]!, reviewId: input.reviewId, roundOrdinal: input.roundOrdinal,
        principalKey: reviewReviewerPrincipalKey(reviewer.principal),
        principal: reviewer.requiredByPolicy ? { ...reviewer.principal, requiredByPolicy: reviewer.requiredByPolicy } : reviewer.principal,
        required: reviewer.required }));
    for (const chunk of portableQueryChunks({ values: requests, bindingsPerValue: 7 })) {
        await tx.reviewRequestedReviewer.createMany({ data: [...chunk] });
    }
    const admittedRows: AdmittedReviewRequestedReviewerRow[] = [];
    const eligibleAccounts: Array<{ requestId: string; accountId: string }> = [];
    for (const request of requests) {
        const principal = request.principal;
        const activeAccount = principal.kind === 'account'
            && (!('requiredByPolicy' in principal) || activePolicyAccounts.has(principal.accountId));
        const accountIds = principal.kind === 'account' ? (activeAccount ? [principal.accountId] : [])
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
