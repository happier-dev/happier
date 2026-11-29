import { randomBytes } from "node:crypto";

import {
    SupporterCodeV1Schema,
    SupporterKindV1Schema,
    type SupporterKindV1,
    type SupporterRecordFactsV1,
} from "@happier-dev/protocol";

import type { Tx } from "@/storage/inTx";

/**
 * Owner of `SupporterRecord`, the one supporter fact (plans-and-support PROGRAM, State).
 *
 * On Happier Cloud the sources are billing reconciliation and verified GitHub claims. On other servers the writer is the
 * Account's own `PUT /v1/account/supporter`. `supporter.active` = a record with `number` set and
 * `revokedAt` null. A lapse never revokes; a refund leaving nothing paid does, and a later paid
 * purchase clears it with the same number.
 */

type SupporterRecordRow = Readonly<{
    code: string;
    number: number | null;
    kind: string | null;
    contributor: boolean;
    grantedAt: Date | null;
    recurringActive: boolean;
    recurringSince: Date | null;
    revokedAt: Date | null;
}>;

export const SUPPORTER_RECORD_SELECT = {
    code: true,
    number: true,
    kind: true,
    contributor: true,
    grantedAt: true,
    recurringActive: true,
    recurringSince: true,
    revokedAt: true,
} as const;

/** 128 random bits, 32 lowercase hex characters (`SupporterCodeV1Schema`). */
export function generateSupporterCode(): string {
    return randomBytes(16).toString("hex");
}

export function isSupporterCode(value: string): boolean {
    return SupporterCodeV1Schema.safeParse(value).success;
}

/** A restore moves the existing permanent number to the new purchase identity. */
export async function transferSupporterRecordInTx(tx: Tx, from: string, to: string): Promise<boolean> {
    const sourceWhere = isSupporterCode(from) ? { code: from } : { accountId: from };
    const targetWhere = isSupporterCode(to) ? { code: to } : { accountId: to };
    const [source, target] = await Promise.all([
        tx.supporterRecord.findUnique({ where: sourceWhere, select: { id: true, number: true, contributor: true } }),
        tx.supporterRecord.findUnique({ where: targetWhere, select: { id: true, number: true } }),
    ]);
    if (!source || source.contributor || source.number === null || (target && target.number !== null)) return false;
    const toCode = isSupporterCode(to);
    if (!toCode && !await tx.account.findUnique({ where: { id: to }, select: { id: true } })) return false;
    if (target) await tx.supporterRecord.delete({ where: { id: target.id } });
    await tx.supporterRecord.update({
        where: { id: source.id },
        data: { accountId: toCode ? null : to, ...(toCode ? { code: to } : {}) },
    });
    return true;
}

export function toSupporterFactsV1(record: SupporterRecordRow): SupporterRecordFactsV1 {
    const kind = SupporterKindV1Schema.safeParse(record.kind);
    return {
        number: record.number,
        kind: kind.success && kind.data !== "contributor" ? kind.data : null,
        ...(record.contributor && { contributor: true as const }),
        grantedAt: record.grantedAt?.getTime() ?? null,
        recurringActive: record.recurringActive,
        recurringSince: record.recurringSince?.getTime() ?? null,
        revokedAt: record.revokedAt?.getTime() ?? null,
    };
}

/** Next permanent number. A concurrent first payment conflicts on the unique index; the caller retries once. */
async function allocateSupporterNumberInTx(tx: Tx): Promise<number> {
    const max = await tx.supporterRecord.aggregate({ _max: { number: true } });
    return (max._max.number ?? 0) + 1;
}

export type SupporterPurchaseFacts = Readonly<{
    /** A paid purchase or a live paid subscription exists (a paid plan includes the Supporter pack). */
    earned: boolean;
    /** At least one refunded purchase and no paid purchase left. */
    revoked: boolean;
    recurringActive: boolean;
    kind: SupporterKindV1;
    /** When support started, from the provider's earliest purchase. */
    firstPurchaseAt: Date | null;
    /** Latest purchase from a live recurring subscription, independent of the original grant. */
    latestRecurringPurchaseAt?: Date | null;
}>;

/**
 * Applies reconciled provider facts or a verified GitHub grant to one record (Cloud only).
 * Assigns its number once and retains a permanent contributor grant through purchase refunds.
 * Returns whether anything was written.
 */
export async function applySupporterPurchaseFactsInTx(tx: Tx, params: Readonly<{
    /** Set when `ref` is a local Account; the record is then keyed by Account. */
    accountId: string | null;
    /** Set when `ref` is a supporter code carried from another server. */
    code: string | null;
    facts: SupporterPurchaseFacts;
    now: Date;
}>): Promise<Readonly<{ changed: boolean; revokedNow: boolean }>> {
    const existing = params.accountId
        ? await tx.supporterRecord.findUnique({ where: { accountId: params.accountId }, select: { id: true, ...SUPPORTER_RECORD_SELECT } })
        : await tx.supporterRecord.findUnique({ where: { code: params.code ?? "" }, select: { id: true, ...SUPPORTER_RECORD_SELECT } });
    const { facts } = params;
    // A refunded purchase still reserves its number, shown again if paid later.
    const hasEvidence = facts.earned || facts.revoked;
    if (!existing && !hasEvidence) return { changed: false, revokedNow: false };
    const contributorGrant = facts.kind === "contributor" && facts.earned;
    const contributor = contributorGrant || existing?.contributor === true;
    // An empty provider read cannot restore a refunded purchase. Keep its revocation until
    // there is positive purchase evidence again.
    let revokedAt = existing?.revokedAt ?? null;
    if (contributor || facts.earned) revokedAt = null;
    else if (facts.revoked) revokedAt ??= params.now;
    let kind: string = facts.kind;
    if (contributorGrant && existing && !existing.revokedAt) kind = existing.kind ?? kind;
    if (facts.revoked && contributor) kind = existing?.kind === "github_sponsor" ? "github_sponsor" : "contributor";
    const grantedAt = facts.firstPurchaseAt ?? params.now;
    const recurringActive = (contributorGrant ? existing?.recurringActive === true : facts.recurringActive) && revokedAt === null;
    const recurringSince = recurringActive ? (contributorGrant ? existing?.recurringSince : facts.latestRecurringPurchaseAt) ?? null : null;

    if (!existing) {
        await tx.supporterRecord.create({
            data: {
                code: params.code ?? generateSupporterCode(),
                accountId: params.accountId,
                number: await allocateSupporterNumberInTx(tx),
                kind,
                contributor,
                grantedAt,
                recurringActive,
                recurringSince,
                revokedAt,
            },
        });
        return { changed: true, revokedNow: revokedAt !== null };
    }

    const data: {
        number?: number;
        kind?: string;
        contributor?: boolean;
        grantedAt?: Date;
        recurringActive?: boolean;
        recurringSince?: Date | null;
        revokedAt?: Date | null;
    } = {};
    if (hasEvidence && existing.number === null) data.number = await allocateSupporterNumberInTx(tx);
    if (hasEvidence && existing.kind !== kind) data.kind = kind;
    if (contributor !== existing.contributor) data.contributor = contributor;
    if (hasEvidence && existing.grantedAt === null) data.grantedAt = grantedAt;
    if (existing.recurringActive !== recurringActive) {
        data.recurringActive = recurringActive;
        data.recurringSince = recurringSince;
    }
    if ((existing.revokedAt?.getTime() ?? null) !== (revokedAt?.getTime() ?? null)) data.revokedAt = revokedAt;
    if (Object.keys(data).length === 0) return { changed: false, revokedNow: false };

    await tx.supporterRecord.update({ where: { id: existing.id }, data });
    return { changed: true, revokedNow: existing.revokedAt === null && revokedAt !== null };
}

/**
 * Self-hosted write from the Account's own app: a freshly minted code (pending) or the facts the app
 * read from Happier Cloud's lookup for that code. Touches the supporter row only, never the plan.
 */
export async function writeAccountSupporterRecordInTx(tx: Tx, params: Readonly<{
    accountId: string;
    code: string;
    facts: SupporterRecordFactsV1 | null;
}>): Promise<Readonly<{ changed: boolean }>> {
    const existing = await tx.supporterRecord.findUnique({ where: { accountId: params.accountId }, select: { id: true, ...SUPPORTER_RECORD_SELECT } });
    // A code without facts is pending; re-sending the stored code keeps what it already settled.
    if (!params.facts && existing?.code === params.code) return { changed: false };
    const facts = params.facts;
    const recurringActive = facts?.recurringActive === true && facts.revokedAt === null;
    let recurringSince: Date | null = null;
    if (recurringActive && facts) {
        // An older client can relay the active status without the optional date.
        if (facts.recurringSince === undefined && existing?.code === params.code) recurringSince = existing.recurringSince;
        else if (facts.recurringSince != null) recurringSince = new Date(facts.recurringSince);
    }
    const sameCode = existing?.code === params.code;
    const contributor = facts?.contributor === true || (sameCode && existing.contributor);
    const next = {
        code: params.code,
        number: facts?.number ?? null,
        kind: facts?.kind ?? (contributor ? "contributor" : null),
        contributor,
        grantedAt: facts?.grantedAt != null ? new Date(facts.grantedAt) : null,
        recurringActive,
        recurringSince,
        revokedAt: facts?.revokedAt != null ? new Date(facts.revokedAt) : null,
    };
    if (existing && sameSupporterRow(existing, next)) return { changed: false };
    if (existing) {
        await tx.supporterRecord.update({ where: { id: existing.id }, data: next });
    } else {
        await tx.supporterRecord.create({ data: { ...next, accountId: params.accountId } });
    }
    return { changed: true };
}

function sameSupporterRow(left: SupporterRecordRow, right: SupporterRecordRow): boolean {
    return left.code === right.code
        && left.number === right.number
        && left.kind === right.kind
        && left.contributor === right.contributor
        && (left.grantedAt?.getTime() ?? null) === (right.grantedAt?.getTime() ?? null)
        && left.recurringActive === right.recurringActive
        && (left.recurringSince?.getTime() ?? null) === (right.recurringSince?.getTime() ?? null)
        && (left.revokedAt?.getTime() ?? null) === (right.revokedAt?.getTime() ?? null);
}
