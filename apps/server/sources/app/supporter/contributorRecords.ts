import type { Tx } from "@/storage/inTx";

type ContributorPass = { number: number; since: string };
export const CONTRIBUTOR_PASS_SELECT = { number: true, createdAt: true } as const;

export function toContributorPass(record: { number: number; createdAt: Date }): ContributorPass {
    return { number: record.number, since: record.createdAt.toISOString() };
}

type ContributorGrant = Readonly<
    | ({ accountId: string } | { code: string }) & { since: Date; githubLogin?: string }
    | { accountId: string; pass: ContributorPass }
>;

/** Issue a permanent grant or copy the number and date already issued by Cloud. */
export async function grantContributorInTx(tx: Tx, grant: ContributorGrant): Promise<boolean> {
    const where = "accountId" in grant ? { accountId: grant.accountId } : { code: grant.code };
    const pass = "pass" in grant ? grant.pass : undefined;
    const githubLogin = "githubLogin" in grant ? grant.githubLogin : undefined;
    const createdAt = "pass" in grant ? new Date(grant.pass.since) : grant.since;
    const existing = await tx.contributorRecord.findUnique({
        where, select: { ...CONTRIBUTOR_PASS_SELECT, githubLogin: true },
    });
    if (!existing) {
        await tx.contributorRecord.create({ data: { ...where, number: pass?.number, githubLogin, createdAt } });
        return true;
    }
    const data = {
        ...(pass && existing.number !== pass.number ? { number: pass.number } : {}),
        ...(pass && existing.createdAt.getTime() !== createdAt.getTime() ? { createdAt } : {}),
        ...(githubLogin !== undefined && existing.githubLogin !== githubLogin ? { githubLogin } : {}),
    };
    if (Object.keys(data).length === 0) return false;
    await tx.contributorRecord.update({ where, data });
    return pass !== undefined;
}
