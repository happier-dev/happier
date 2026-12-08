import { z } from 'zod/mini';

import { db, isPrismaErrorCode } from '@/storage/db';

/** Affonso's script stores an opaque referral ID in this browser cookie. */
export const accountReferralCodeSchema = z.string().check(z.minLength(1), z.maxLength(191));
const AFFILIATE_ATTRIBUTION_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

export function readAffonsoReferralCookie(headers: Readonly<{ cookie?: unknown }>): string | null {
    if (typeof headers.cookie !== 'string') return null;
    for (const part of headers.cookie.split(';')) {
        const [name, ...valueParts] = part.trim().split('=');
        if (name !== 'affonso_referral') continue;
        try {
            const value = decodeURIComponent(valueParts.join('='));
            return accountReferralCodeSchema.safeParse(value).success ? value : null;
        } catch {
            return null;
        }
    }
    return null;
}

/** The Account owns one immutable first touch; a concurrent later claim cannot replace it. */
export async function claimAccountReferral(accountId: string, referralCode: string): Promise<void> {
    try {
        await db.accountReferralAttribution.create({ data: { accountId, referralCode } });
    } catch (error) {
        if (!isPrismaErrorCode(error, 'P2002')) throw error;
    }
}

export async function readAccountReferral(accountId: string): Promise<string | null> {
    const attribution = await db.accountReferralAttribution.findUnique({
        where: { accountId, createdAt: { gt: new Date(Date.now() - AFFILIATE_ATTRIBUTION_WINDOW_MS) } },
        select: { referralCode: true },
    });
    return attribution?.referralCode ?? null;
}

/** A checkout may be the first authenticated browser request after Affonso sets its cookie. */
export async function claimAndReadAccountReferral(accountId: string, cookieReferral: string | null): Promise<string | null> {
    if (cookieReferral) await claimAccountReferral(accountId, cookieReferral);
    return readAccountReferral(accountId);
}
