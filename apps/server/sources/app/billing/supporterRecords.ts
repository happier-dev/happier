import { randomBytes } from "node:crypto";

import {
    SupporterCodeV1Schema,
    SupporterKindV1Schema,
    type SupporterKindV1,
    type SupporterRecordFactsV1,
} from "@happier-dev/protocol";

import { importContributorPassInTx } from "@/app/supporter/contributorRecords";
import type { Tx } from "@/storage/inTx";

import {
    readEarlierRevenueCatPaidPeriodsInTx, type RevenueCatPaidPeriodHistory, type RevenueCatSubscriptionIdentity, type RevenueCatSubscriptionReceiptRange,
} from "./revenueLedger";

/**
 * Owner of `SupporterRecord`, the one supporter fact (plans-and-support PROGRAM, State).
 *
 * On Happier Cloud the only writer is billing reconciliation; on other servers it is the
 * Account's own `PUT /v1/account/supporter`. `supporter.active` = a record with `number` set and
 * `revokedAt` null. A lapse never revokes; a refund leaving nothing paid does, and a later paid
 * purchase clears it with the same number.
 */

type SupporterRecordRow = Readonly<{
    code: string;
    number: number | null;
    kind: string | null;
    grantedAt: Date | null;
    recurringActive: boolean;
    recurringSince: Date | null;
    revokedAt: Date | null;
}>;

export const SUPPORTER_RECORD_SELECT = {
    code: true,
    number: true,
    kind: true,
    grantedAt: true,
    recurringActive: true,
    recurringSince: true,
    revokedAt: true,
} as const;

export function isActiveSupporterRecord<T extends { number: number | null; revokedAt: Date | null }>(
    record: T | null,
): record is T & { number: number; revokedAt: null } {
    return record !== null && record.number !== null && record.revokedAt === null;
}

export async function hasAccountSupporterPerksInTx(
    tx: Pick<Tx, "supporterRecord" | "contributorRecord">, accountId: string,
): Promise<boolean> {
    const where = { accountId };
    const record = await tx.supporterRecord.findUnique({ where, select: { number: true, revokedAt: true } });
    return isActiveSupporterRecord(record)
        || await tx.contributorRecord.findUnique({ where, select: { number: true } }) !== null;
}

/** A lost Supporter grant clears consent only when a Contributor grant does not keep it effective. */
export async function shouldClearSupporterRingAfterGrantLossInTx(
    tx: Pick<Tx, "contributorRecord">, accountId: string,
): Promise<boolean> {
    return await tx.contributorRecord.findUnique({ where: { accountId }, select: { number: true } }) === null;
}

/** 128 random bits, 32 lowercase hex characters (`SupporterCodeV1Schema`). */
export function generateSupporterCode(): string {
    return randomBytes(16).toString("hex");
}

export function isSupporterCode(value: string): boolean {
    return SupporterCodeV1Schema.safeParse(value).success;
}

type SupporterGrant = Readonly<{ kind: string | null; grantedAt: Date | null }>;

/** A store restore moves the number while the destination owns the resulting record. */
export async function transferSupporterRecordInTx(
    tx: Tx, from: string, to: string, replacement?: Readonly<{
        matches: (grants: Readonly<{
            source: SupporterGrant; target: SupporterGrant | null; retained: SupporterGrant;
        }>) => boolean | Promise<boolean>;
        now: Date;
    }>,
): Promise<boolean> {
    const sourceWhere = isSupporterCode(from) ? { code: from } : { accountId: from };
    const toCode = isSupporterCode(to);
    const targetWhere = toCode ? { code: to } : { accountId: to };
    const grant = { id: true, number: true, kind: true, grantedAt: true } as const;
    const source = await tx.supporterRecord.findUnique({ where: sourceWhere, select: grant });
    const target = await tx.supporterRecord.findUnique({ where: targetWhere, select: {
        ...grant, code: true, publicName: true, publicLink: true, githubLogin: true, discordUserId: true,
    } });
    if (!source || source.number === null || source.kind === "github_sponsor") return false;
    if (!toCode && !target && !await tx.account.findUnique({ where: { id: to }, select: { id: true } })) return false;
    const numberedTarget = target?.number != null ? target : null;
    // Once both grants match the purchase, the smaller number is the original issuance.
    const retained = numberedTarget?.number != null && numberedTarget.number < source.number ? numberedTarget : source;
    const samePurchase = await replacement?.matches({ source, target: numberedTarget, retained });
    if (numberedTarget) {
        if (!replacement || !samePurchase) return false;
        const retired = retained === source ? numberedTarget : source;
        // Keep the provisional number in the allocator. The reserved value is outside the public code grammar.
        await tx.supporterRecord.update({
            where: { id: retired.id },
            data: {
                accountId: null, code: `retired-number:${retired.number}`, revokedAt: replacement.now,
                kind: null, grantedAt: null, recurringActive: false, recurringSince: null,
                publicName: null, publicLink: null, githubLogin: null, discordUserId: null,
            },
            select: { id: true },
        });
        if (retained !== source) return true;
    } else if (target) {
        await tx.supporterRecord.delete({ where: { id: target.id }, select: { id: true } });
    }
    await tx.supporterRecord.update({
        where: { id: source.id },
        data: {
            accountId: toCode ? null : to,
            code: toCode ? to : target?.code ?? generateSupporterCode(),
            publicName: target?.publicName ?? null,
            publicLink: target?.publicLink ?? null,
            githubLogin: target?.githubLogin ?? null,
            discordUserId: target?.discordUserId ?? null,
        },
        select: { id: true },
    });
    return true;
}

/** A code can carry a Contributor pass without a supporter record. */
export function toSupporterFactsV1(record: SupporterRecordRow | null): SupporterRecordFactsV1 {
    const kind = SupporterKindV1Schema.safeParse(record?.kind);
    return {
        number: record?.number ?? null,
        kind: kind.success ? kind.data : null,
        grantedAt: record?.grantedAt?.getTime() ?? null,
        recurringActive: record?.recurringActive ?? false,
        recurringSince: record?.recurringSince?.getTime() ?? null,
        revokedAt: record?.revokedAt?.getTime() ?? null,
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
    /** A cancellation notice may refer to a purchase whose number has already moved. */
    revokesExistingOnly?: true;
    /** A provider reported a refund without an exact earning payment date. */
    refundWithoutPurchaseDate?: true;
    /** Exact order dates of fully refunded Polar purchases that earn Supporter status. */
    refundedPolarSupporterPurchaseDates?: readonly number[];
    /** Starts of the refunded subscription periods, also while another purchase earns the status. */
    refundedPeriodStarts?: readonly number[];
    /** Store periods whose earlier receipts can be matched to the current purchase. */
    storeReceiptRanges?: readonly RevenueCatSubscriptionReceiptRange[];
    recurringActive: boolean;
    kind: SupporterKindV1;
    /** When support started, from the provider's earliest purchase. */
    firstPurchaseAt: Date | null;
    /** Start of the latest live recurring purchase, when the provider supplies it. */
    latestRecurringPurchaseAt?: Date | null;
}>;

/**
 * Applies reconciled provider facts to the record for one `ref` (Cloud only). Creates the record
 * on first sight of a purchase, assigns its number then, and derives `revokedAt` from the facts.
 * Returns whether anything was written.
 */
export async function applySupporterPurchaseFactsInTx(tx: Tx, params: Readonly<{
    /** Set when `ref` is a local Account; the record is then keyed by Account. */
    accountId: string | null;
    /** Set when `ref` is a supporter code carried from another server. */
    code: string | null;
    facts: SupporterPurchaseFacts;
    /** Verified Store purchase refunds for this grant, including evidence from a transfer counterpart. */
    refundedStandalonePurchaseDates?: readonly number[];
    storeReceiptCorrected?: boolean;
    correctionSubscription?: RevenueCatSubscriptionIdentity;
    /** Earlier receipts already read to verify a transferred grant whose earning payment was refunded. */
    transferredStoreHistory?: RevenueCatPaidPeriodHistory;
    now: Date;
}>): Promise<Readonly<{ changed: boolean; revokedNow: boolean }>> {
    const existing = params.accountId
        ? await tx.supporterRecord.findUnique({ where: { accountId: params.accountId }, select: { id: true, ...SUPPORTER_RECORD_SELECT } })
        : await tx.supporterRecord.findUnique({ where: { code: params.code ?? "" }, select: { id: true, ...SUPPORTER_RECORD_SELECT } });
    const { facts } = params;
    if (facts.revokesExistingOnly && existing?.number == null) return { changed: false, revokedNow: false };
    if (!existing && !facts.earned && !facts.revoked) return { changed: false, revokedNow: false };
    // Billing can withdraw its own purchase, but a verified sponsorship earned the Pack independently.
    const independentlyEarned = existing?.kind === "github_sponsor" && existing.revokedAt === null;
    // An empty provider read cannot restore a refunded purchase. Keep its revocation until
    // there is positive purchase evidence again.
    const grantStandaloneRefunded = existing?.kind === "supporter_once" && existing.grantedAt !== null
        && params.refundedStandalonePurchaseDates?.includes(existing.grantedAt.getTime()) === true;
    // The Store reports only a subscription's latest period. A standing grant with another date than
    // the refunded periods was paid by a period that still counts; it moves with the record at a transfer.
    const grantPeriodRefunded = existing?.grantedAt != null
        && facts.refundedPeriodStarts?.includes(existing.grantedAt.getTime()) === true;
    const grantPolarPurchaseRefunded = existing?.grantedAt != null
        && facts.refundedPolarSupporterPurchaseDates?.includes(existing.grantedAt.getTime()) === true;
    const snapshotRefundedGrant = grantStandaloneRefunded || grantPeriodRefunded || grantPolarPurchaseRefunded;
    const grantAt = existing?.grantedAt ?? null;
    const ranges = facts.storeReceiptRanges ?? [];
    const grantCouldBeEarlierStorePeriod = grantAt !== null && ranges.some(({ firstPurchaseAt, latestPurchaseAt }) =>
        firstPurchaseAt <= grantAt && grantAt < latestPurchaseAt);
    const hasStoreCorrection = snapshotRefundedGrant || (grantCouldBeEarlierStorePeriod
        && (params.storeReceiptCorrected || Boolean(facts.refundedPeriodStarts?.length)));
    // A refund sent to a former holder appears only in the settled receipts on this holder's Restore.
    const checkStandingStoreGrant = !hasStoreCorrection && existing?.kind === "plan"
        && existing.revokedAt === null && grantCouldBeEarlierStorePeriod;
    const storeHistory = params.transferredStoreHistory ?? (params.accountId && !independentlyEarned && ranges.length > 0
        && (hasStoreCorrection || checkStandingStoreGrant)
        ? await readEarlierRevenueCatPaidPeriodsInTx(tx, params.accountId, ranges, grantAt, {
            correctionSubscription: params.correctionSubscription,
            requireBookedGrantRefund: checkStandingStoreGrant,
        }) : null);
    const grantRefunded = snapshotRefundedGrant || storeHistory?.grantRefunded === true;
    const earlierStorePurchaseAt = grantRefunded || existing?.revokedAt != null ? storeHistory?.earliestPaidAt ?? null : null;
    const earned = facts.earned || earlierStorePurchaseAt !== null;
    // A refunded purchase was still a purchase: it reserves the number, shown again if paid later.
    const purchased = earned || facts.revoked;
    const revoke = !earned && (grantRefunded
        || (facts.revoked && (existing?.grantedAt == null || facts.refundWithoutPurchaseDate === true)));
    let revokedAt = existing?.revokedAt ?? null;
    if (revoke && !independentlyEarned) revokedAt ??= params.now;
    else if (earned) revokedAt = null;
    const snapshotPurchaseAt = facts.earned ? facts.firstPurchaseAt : null;
    const grantedAt = earlierStorePurchaseAt && (!snapshotPurchaseAt || earlierStorePurchaseAt < snapshotPurchaseAt)
        ? earlierStorePurchaseAt : facts.firstPurchaseAt ?? params.now;
    const kind = !facts.earned && earlierStorePurchaseAt ? "plan" : facts.kind;
    const recurringSince = facts.recurringActive ? facts.latestRecurringPurchaseAt ?? null : null;

    if (!existing) {
        await tx.supporterRecord.create({
            data: {
                code: params.code ?? generateSupporterCode(),
                accountId: params.accountId,
                number: await allocateSupporterNumberInTx(tx),
                kind: facts.kind,
                grantedAt,
                recurringActive: facts.recurringActive,
                recurringSince,
                revokedAt,
            },
            select: { id: true },
        });
        return { changed: true, revokedNow: revokedAt !== null };
    }

    const data: {
        number?: number;
        kind?: string;
        grantedAt?: Date;
        recurringActive?: boolean;
        recurringSince?: Date | null;
        revokedAt?: Date | null;
    } = {};
    if (purchased && existing.number === null) data.number = await allocateSupporterNumberInTx(tx);
    if ((earned || (revoke && existing.kind === null)) && !independentlyEarned
        && existing.kind !== kind) data.kind = kind;
    // When the purchase that earned the grant was refunded, the one that earns it now dates it, under the same number.
    if (purchased && (existing.grantedAt === null || (earned && !independentlyEarned
        && (existing.revokedAt !== null || grantRefunded) && existing.grantedAt.getTime() !== grantedAt.getTime()))) data.grantedAt = grantedAt;
    if (existing.recurringActive !== facts.recurringActive) {
        data.recurringActive = facts.recurringActive;
        data.recurringSince = recurringSince;
    }
    if ((existing.revokedAt?.getTime() ?? null) !== (revokedAt?.getTime() ?? null)) data.revokedAt = revokedAt;
    if (Object.keys(data).length === 0) return { changed: false, revokedNow: false };

    await tx.supporterRecord.update({ where: { id: existing.id }, data, select: { id: true } });
    return { changed: true, revokedNow: existing.revokedAt === null && revokedAt !== null };
}

/**
 * Self-hosted write from the Account's own app: a freshly minted code (pending) or the facts the app
 * read from Happier Cloud's lookup for that code, with the Contributor pass claimed with it. Never the plan.
 * Erasing an Account leaves its row detached with the code, so the code's next holder takes that row over.
 */
export async function writeAccountSupporterRecordInTx(tx: Tx, params: Readonly<{
    accountId: string;
    code: string;
    facts: SupporterRecordFactsV1 | null;
}>): Promise<Readonly<{ changed: boolean; lostSupporterGrant?: true; record: SupporterRecordRow }> | "conflict"> {
    let existing = await tx.supporterRecord.findUnique({ where: { accountId: params.accountId }, select: { id: true, ...SUPPORTER_RECORD_SELECT } });
    if (existing && existing.code !== params.code) {
        // Opening a checkout already stores a code. When nobody paid it, it must not keep a paid one out.
        if (existing.number !== null || params.facts?.kind == null || params.facts.number === null) return "conflict";
        await tx.supporterRecord.delete({ where: { id: existing.id }, select: { id: true } });
        existing = null;
    }
    // A code without facts is pending; re-sending the stored code keeps what it already settled.
    if (!params.facts && existing) return { changed: false, record: existing };
    // Paid support always has a kind. 0.2's first Contributor grants took a Supporter number without one.
    const facts = params.facts?.kind === null ? null : params.facts;
    // Permanent: an answer without the pass withdraws nothing.
    const contributorChanged = params.facts?.contributor
        ? (await importContributorPassInTx(tx, params.accountId, params.facts.contributor)).changed : false;
    const next = {
        code: params.code,
        number: facts?.number ?? null,
        kind: facts?.kind ?? null,
        grantedAt: facts?.grantedAt != null ? new Date(facts.grantedAt) : null,
        recurringActive: facts?.recurringActive ?? false,
        recurringSince: facts?.recurringActive && facts.recurringSince != null ? new Date(facts.recurringSince) : null,
        revokedAt: facts?.revokedAt != null ? new Date(facts.revokedAt) : null,
    };
    if (existing && sameSupporterRow(existing, next)) return { changed: contributorChanged, record: existing };
    if (existing) {
        await tx.supporterRecord.update({ where: { id: existing.id }, data: next, select: { id: true } });
    } else {
        // One conditional write: a row a live Account holds never matches, and only one claimant can win.
        const taken = await tx.supporterRecord.updateMany({
            where: { code: params.code, accountId: null },
            data: { ...next, accountId: params.accountId },
        });
        if (taken.count === 0) await tx.supporterRecord.create({ data: { ...next, accountId: params.accountId }, select: { id: true } });
    }
    return {
        changed: true,
        ...(isActiveSupporterRecord(existing) && !isActiveSupporterRecord(next) ? { lostSupporterGrant: true } : {}),
        record: next,
    };
}

function sameSupporterRow(left: SupporterRecordRow, right: SupporterRecordRow): boolean {
    return left.code === right.code
        && left.number === right.number
        && left.kind === right.kind
        && (left.grantedAt?.getTime() ?? null) === (right.grantedAt?.getTime() ?? null)
        && left.recurringActive === right.recurringActive
        && (left.recurringSince?.getTime() ?? null) === (right.recurringSince?.getTime() ?? null)
        && (left.revokedAt?.getTime() ?? null) === (right.revokedAt?.getTime() ?? null);
}
