import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { AccountStatus, TeamMembershipStatus } from "@/storage/prisma";
import { TEAM_PRINCIPAL_ROLES_V1 } from '@happier-dev/protocol/teams';

export type SessionCollectiveGrantSubject =
    | Readonly<{ kind: "team"; teamId: string }>
    | Readonly<{ kind: "group"; teamId: string; groupId: string }>;

/** Accounts reached by a batch of collective subjects in O(1) chunked queries. */
export async function resolveSubjectsMemberAccountIdsInTx(
    tx: Tx,
    subjects: readonly SessionCollectiveGrantSubject[],
    options?: Readonly<{ includeInactiveAccounts?: boolean }>,
): Promise<string[]> {
    if (subjects.length === 0) return [];
    const currentMembership = {
        status: TeamMembershipStatus.active,
        ...(options?.includeInactiveAccounts ? {} : { account: { status: AccountStatus.active } }),
    };
    const teamIds = [...new Set(subjects.flatMap((subject) => subject.kind === "team" ? [subject.teamId] : []))];
    const groupIds = [...new Set(subjects.flatMap((subject) => subject.kind === "group" ? [subject.groupId] : []))];
    const accounts = new Set<string>();

    if (teamIds.length > 0) {
        const fixedBindings = TEAM_PRINCIPAL_ROLES_V1.length + (options?.includeInactiveAccounts ? 1 : 2);
        for (const chunk of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings })) {
            const memberships = await tx.teamMembership.findMany({
                where: {
                    teamId: { in: [...chunk] },
                    ...currentMembership,
                    role: { in: [...TEAM_PRINCIPAL_ROLES_V1] },
                },
                select: { accountId: true },
            });
            for (const membership of memberships) accounts.add(membership.accountId);
        }
    }

    if (groupIds.length > 0) {
        const fixedBindings = options?.includeInactiveAccounts ? 1 : 2;
        for (const chunk of portableQueryChunks({ values: groupIds, bindingsPerValue: 1, fixedBindings })) {
            const groupMemberships = await tx.teamGroupMembership.findMany({
                where: {
                    teamGroupId: { in: [...chunk] },
                    teamMembership: currentMembership,
                },
                select: { teamMembership: { select: { accountId: true } } },
            });
            for (const membership of groupMemberships) accounts.add(membership.teamMembership.accountId);
        }
    }

    return [...accounts];
}

/** Accounts reached by one subject, optionally including retained memberships for admission. */
export async function resolveSubjectMemberAccountIdsInTx(
    tx: Tx,
    subject: SessionCollectiveGrantSubject,
    options?: Readonly<{ includeInactiveAccounts?: boolean }>,
): Promise<string[]> {
    return await resolveSubjectsMemberAccountIdsInTx(tx, [subject], options);
}
