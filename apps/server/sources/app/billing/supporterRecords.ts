import { randomBytes } from "node:crypto";

import {
    SupporterCodeV1Schema,
    SupporterKindV1Schema,
    type SupporterKindV1,
    type SupporterRecordFactsV1,
} from "@happier-dev/protocol";

import { grantContributorInTx } from "@/app/supporter/contributorRecords";
import type { Tx } from "@/storage/inTx";

/**
 * Owner of `SupporterRecord`, the one supporter fact (plans-and-support PROGRAM, State).
 *
 * On Happier Cloud the sources are billing reconciliation and verified GitHub sponsorships. Other
 * servers accept relayed facts from the Account's own `PUT /v1/account/supporter`. An active financial
 * grant has a number, a financial kind, and no revocation. A refund can revoke it while preserving
 * its number for a later purchase.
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

/** The same financial eligibility applies to the wall, the plan and perk routes. */
export const ACTIVE_FINANCIAL_SUPPORTER = {
    kind: { in: SupporterKindV1Schema.options },
    number: { not: null },
    revokedAt: null,
};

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
        tx.supporterRecord.findUnique({ where: sourceWhere, select: { id: true, number: true, kind: true } }),
        tx.supporterRecord.findUnique({ where: targetWhere, select: { id: true, number: true } }),
    ]);
    if (!source || source.kind === "contributor" || source.number === null || (target && target.number !== null)) return false;
    const toCode = isSupporterCode(to);
    if (!toCode && !await tx.account.findUnique({ where: { id: to }, select: { id: true } })) return false;
    if (target) await tx.supporterRecord.delete({ where: { id: target.id } });
    await tx.supporterRecord.update({
        where: { id: source.id },
        data: { accountId: toCode ? null : to, contributor: false, ...(toCode ? { code: to } : {}) },
    });
    return true;
}

export function toSupporterFactsV1(
    record: SupporterRecordRow | null,
    contributor?: Exclude<SupporterRecordFactsV1["contributor"], true | null | undefined>,
): SupporterRecordFactsV1 {
    const kind = SupporterKindV1Schema.safeParse(record?.kind);
    const grant = contributor ?? ((record?.contributor || record?.kind === "contributor") ? true : undefined);
    return {
        number: record?.number ?? null,
        kind: kind.data ?? null,
        ...(grant !== undefined && { contributor: grant }),
        grantedAt: record?.grantedAt?.getTime() ?? null,
        recurringActive: record?.recurringActive ?? false,
        recurringSince: record?.recurringSince?.getTime() ?? null,
        revokedAt: record?.revokedAt?.getTime() ?? null,
    };
}

/** Previews the next permanent number. Billing reserves it only when it writes the grant. */
export async function readNextSupporterNumberInTx(tx: Tx): Promise<number> {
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
 * Assigns its financial number once and preserves verified GitHub sponsorships through billing refreshes.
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
    const sponsorClaim = facts.kind === "github_sponsor";
    const kind = sponsorClaim || existing?.kind === "github_sponsor" ? "github_sponsor" : facts.kind;
    // An empty provider read cannot restore a refunded purchase. Sponsorship is separate evidence.
    let revokedAt = existing?.revokedAt ?? null;
    if (kind === "github_sponsor" || facts.earned) revokedAt = null;
    else if (facts.revoked) revokedAt ??= params.now;
    const grantedAt = facts.firstPurchaseAt ?? params.now;
    const recurringActive = revokedAt === null && (sponsorClaim ? existing?.recurringActive === true : facts.recurringActive);
    const recurringSince = recurringActive ? (sponsorClaim ? existing?.recurringSince : facts.latestRecurringPurchaseAt) ?? null : null;

    if (!existing) {
        await tx.supporterRecord.create({
            data: {
                code: params.code ?? generateSupporterCode(),
                accountId: params.accountId,
                number: await readNextSupporterNumberInTx(tx),
                kind,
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
        contributor?: false;
        grantedAt?: Date;
        recurringActive?: boolean;
        recurringSince?: Date | null;
        revokedAt?: Date | null;
    } = {};
    // The old contributor-only number was never a financial grant.
    if (hasEvidence && (existing.number === null || existing.kind === "contributor")) {
        data.number = await readNextSupporterNumberInTx(tx);
    }
    if (hasEvidence && existing.kind !== kind) data.kind = kind;
    if (hasEvidence && existing.kind === "contributor" && existing.contributor) data.contributor = false;
    if (hasEvidence && (existing.grantedAt === null || existing.kind === "contributor")) data.grantedAt = grantedAt;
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
 * read from Happier Cloud's lookup for that code. Translate older contributor facts at this boundary.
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
    const contributor = facts?.contributor;
    let contributorChanged = false;
    if (contributor && contributor !== true) {
        contributorChanged = await grantContributorInTx(tx, { accountId: params.accountId, pass: contributor });
    } else if (contributor === true && facts.number !== null) {
        contributorChanged = await grantContributorInTx(tx, {
            accountId: params.accountId,
            since: facts.grantedAt != null ? new Date(facts.grantedAt) : new Date(),
        });
        if (facts.kind === null) return { changed: contributorChanged };
    }
    const recurringActive = facts?.recurringActive === true && facts.revokedAt === null;
    let recurringSince: Date | null = null;
    if (recurringActive && facts) {
        // An older client can relay the active status without the optional date.
        if (facts.recurringSince === undefined && existing?.code === params.code) recurringSince = existing.recurringSince;
        else if (facts.recurringSince != null) recurringSince = new Date(facts.recurringSince);
    }
    const next = {
        code: params.code,
        number: facts?.number ?? null,
        kind: facts?.kind ?? null,
        contributor: false,
        grantedAt: facts?.grantedAt != null ? new Date(facts.grantedAt) : null,
        recurringActive,
        recurringSince,
        revokedAt: facts?.revokedAt != null ? new Date(facts.revokedAt) : null,
    };
    if (existing && sameSupporterRow(existing, next)) return { changed: contributorChanged };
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
