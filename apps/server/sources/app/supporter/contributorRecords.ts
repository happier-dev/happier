import type { Tx } from "@/storage/inTx";

/** A merged-PR grant is permanent and belongs to the account that claimed it. */
export async function grantContributorInTx(tx: Tx, params: Readonly<{
    accountId: string;
    githubLogin?: string;
    since: Date;
}>): Promise<boolean> {
    const { accountId, githubLogin, since } = params;
    const existing = await tx.contributorRecord.findUnique({ where: { accountId }, select: { githubLogin: true } });
    if (!existing) {
        await tx.contributorRecord.create({ data: { accountId, githubLogin, createdAt: since } });
        return true;
    }
    if (githubLogin !== undefined && existing.githubLogin !== githubLogin) {
        await tx.contributorRecord.update({ where: { accountId }, data: { githubLogin } });
    }
    return false;
}
