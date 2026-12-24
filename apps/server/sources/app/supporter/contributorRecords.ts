import type { ContributorPassV1 } from "@happier-dev/protocol/plans/supporterV1";

import type { Tx } from "@/storage/inTx";

import type { SupporterProof } from "./supporterLinkBindings";

/**
 * Owner of `ContributorRecord`: one permanent number per GitHub person with a merged pull request.
 * Happier Cloud issues it from a verified GitHub claim; another Home keeps the copy it imported.
 */
export const CONTRIBUTOR_PASS_SELECT = { number: true, createdAt: true } as const;

export function toContributorPass(record: Readonly<{ number: number; createdAt: Date }>): ContributorPassV1 {
    return { number: record.number, since: record.createdAt.toISOString() };
}

const byProof = (proof: SupporterProof) => proof.kind === "account" ? { accountId: proof.accountId } : { code: proof.code };

/** The record this GitHub person already holds. 0.2 could issue several; the oldest number counts. */
export async function findContributorByLoginInTx(tx: Tx, githubLogin: string) {
    return await tx.contributorRecord.findFirst({
        where: { githubLogin }, orderBy: { number: "asc" }, select: { number: true, accountId: true },
    });
}

/**
 * Gives a verified contributor's pass to the proof that claimed it. A person has one record, which can serve one
 * Cloud Account and one supporter code; a newer claim takes the place of the older one, with the same number.
 * A proof that already has a pass keeps it. Needs a serializable transaction: `githubLogin` has no unique index.
 */
export async function claimContributorPassInTx(tx: Tx, proof: SupporterProof, githubLogin: string): Promise<Readonly<{
    granted: boolean;
    /** The Account the pass left. */
    formerAccountId: string | null;
}>> {
    const where = byProof(proof);
    const held = await findContributorByLoginInTx(tx, githubLogin);
    const own = await tx.contributorRecord.findUnique({ where, select: { number: true, githubLogin: true } });
    if (own) {
        // 0.2 stored no login for a claim by code; name its holder so the same person cannot claim another number.
        if (own.githubLogin === null && !held) {
            await tx.contributorRecord.update({ where: { number: own.number }, data: { githubLogin }, select: { number: true } });
        }
        return { granted: false, formerAccountId: null };
    }
    if (held) await tx.contributorRecord.update({ where: { number: held.number }, data: where, select: { number: true } });
    else await tx.contributorRecord.create({ data: { ...where, githubLogin }, select: { number: true } });
    return { granted: true, formerAccountId: proof.kind === "account" ? held?.accountId ?? null : null };
}

/** Copies the number and date Happier Cloud issued to this Home's Account. A pass another Account here holds stays there. */
export async function importContributorPassInTx(tx: Tx, accountId: string, pass: ContributorPassV1): Promise<Readonly<{ changed: boolean }>> {
    const data = { number: pass.number, createdAt: new Date(pass.since) };
    const existing = await tx.contributorRecord.findUnique({ where: { accountId }, select: CONTRIBUTOR_PASS_SELECT });
    if (existing?.number === data.number && existing.createdAt.getTime() === data.createdAt.getTime()) return { changed: false };
    const holder = await tx.contributorRecord.findUnique({ where: { number: pass.number }, select: { accountId: true } });
    if (holder && holder.accountId !== accountId) return { changed: false };
    await tx.contributorRecord.upsert({ where: { accountId }, create: { accountId, ...data }, update: data, select: { number: true } });
    return { changed: true };
}
