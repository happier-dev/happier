import { randomUUID } from 'node:crypto';

import { db, isPrismaErrorCode } from '@/storage/db';

const AFFILIATE_ATTRIBUTION_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

export async function readAccountReferral(accountId: string): Promise<string | null> {
    const attribution = await db.accountReferralAttribution.findUnique({
        where: { accountId, source: 'affiliate', createdAt: { gt: new Date(Date.now() - AFFILIATE_ATTRIBUTION_WINDOW_MS) } },
        select: { referralCode: true },
    });
    return attribution?.referralCode ?? null;
}

/** Issued to the owner of the share link; repeat requests return the same opaque code. */
export async function issueCustomerReferralCode(accountId: string): Promise<string | null> {
    const code = randomUUID();
    const { count } = await db.account.updateMany({
        where: { id: accountId, customerReferralCode: null },
        data: { customerReferralCode: code },
    });
    if (count === 1) return code;
    const account = await db.account.findUnique({ where: { id: accountId }, select: { customerReferralCode: true } });
    return account?.customerReferralCode ?? null;
}

/** A friend's link, an affiliate click and a provider offer share one first-touch row. */
export async function claimReferralCode(
    accountId: string,
    code: string,
    eligibility: Readonly<{
        isNewPayingCustomer: () => Promise<boolean>;
        verifyAffiliate?: (accountId: string, code: string) => Promise<string | null>;
    }>,
): Promise<'claimed' | 'unavailable' | 'already_attributed'> {
    const existing = await db.accountReferralAttribution.findUnique({
        where: { accountId }, select: { referralCode: true, source: true },
    });
    if (existing && existing.source !== 'legacy') {
        return existing.source === 'customer' && existing.referralCode === code ? 'claimed' : 'already_attributed';
    }
    if (!await eligibility.isNewPayingCustomer()) return 'unavailable';
    const owner = await db.account.findUnique({ where: { customerReferralCode: code }, select: { id: true } });
    if (owner?.id === accountId) return 'unavailable';
    const referralCode = owner ? code : await eligibility.verifyAffiliate?.(accountId, code);
    if (!referralCode) return 'unavailable';
    const source = owner ? 'customer' : 'affiliate';
    if (existing) {
        const { count } = await db.accountReferralAttribution.updateMany({
            where: { accountId, source: 'legacy' },
            data: { referralCode, source, createdAt: new Date() },
        });
        if (count === 1) return 'claimed';
    } else {
        try {
            await db.accountReferralAttribution.create({ data: { accountId, referralCode, source } });
            return 'claimed';
        } catch (error) {
            if (!isPrismaErrorCode(error, 'P2002')) throw error;
        }
    }
    const winner = await db.accountReferralAttribution.findUnique({
        where: { accountId }, select: { referralCode: true, source: true },
    });
    return winner?.source === source && winner.referralCode === referralCode ? 'claimed' : 'already_attributed';
}

export async function readCustomerReferral(accountId: string) {
    const attribution = await db.accountReferralAttribution.findUnique({
        where: { accountId, source: 'customer' }, select: { referralCode: true },
    });
    if (!attribution) return null;
    const owner = await db.account.findUnique({ where: { customerReferralCode: attribution.referralCode }, select: { id: true } });
    return owner ? { referrerId: owner.id } : null;
}
