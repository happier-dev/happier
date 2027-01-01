import { reviewPolicyContainsAccountSql } from '@/app/reviews/reviewRequiredReviewerStorage';
import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';
import { acquireTeamMutationLockInTx } from './actorContext';
import { eraseAccountFromStoredTeamReviewerPolicy } from './storedPolicyDocument';
import { publishTeamsChangedInTx } from './teamChanges';

export async function readTeamIdsWithRequiredReviewerInTx(tx: Tx, accountId: string): Promise<string[]> {
    const { identifier } = storageSql();
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM ${identifier('Team')}
        WHERE ${reviewPolicyContainsAccountSql(identifier('managedDefaults'), accountId)}
        ORDER BY id`;
    return rows.map(({ id }) => id);
}

export async function eraseTeamRequiredReviewerInTx(tx: Tx, accountId: string, teamIds: readonly string[]): Promise<void> {
    const changed: string[] = [];
    for (const teamId of teamIds) {
        await acquireTeamMutationLockInTx(tx, teamId);
        const row = await tx.team.findUnique({ where: { id: teamId }, select: { managedDefaults: true } });
        const next = eraseAccountFromStoredTeamReviewerPolicy(row?.managedDefaults, accountId);
        if (next === undefined) continue;
        await tx.team.update({ where: { id: teamId }, data: { managedDefaults: next } });
        changed.push(teamId);
    }
    await publishTeamsChangedInTx(tx, { teamIds: changed, excludeAccountIds: [accountId] }, { discussions: 'unchanged' });
}
