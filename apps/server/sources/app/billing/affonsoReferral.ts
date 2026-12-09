import { z } from 'zod/mini';

import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';
import { accountOwnsVerifiedMailboxInTx } from '@/app/auth/verifiedMailboxEvidence';
import { inReadSnapshot } from '@/storage/inTx';

const affiliatePage = z.object({
    success: z.literal(true),
    data: z.array(z.object({ tracking_id: z.string(), partnership_status: z.nullable(z.string()), email: z.string() })),
    pagination: z.object({ hasNextPage: z.boolean() }),
});
const clickResult = z.object({
    success: z.literal(true),
    data: z.object({ id: z.string().check(z.minLength(1), z.maxLength(191)) }),
});

export class AffonsoReferralUnavailableError extends Error {}

export function createAffonsoReferralValidator(apiKey: string, fetchImpl: typeof fetch = fetch) {
    const request = async (url: URL, init?: RequestInit): Promise<unknown> => {
        try {
            const response = await fetchImpl(url, {
                ...init,
                headers: { authorization: `Bearer ${apiKey}`, ...init?.headers },
            });
            if (!response.ok) throw new AffonsoReferralUnavailableError();
            return await response.json();
        } catch {
            throw new AffonsoReferralUnavailableError();
        }
    };

    return async (accountId: string, code: string): Promise<string | null> => {
        // Affonso limits its partial tracking-ID search to 100 characters.
        if (code.length > 100) return null;
        const url = new URL('https://api.affonso.io/v1/affiliates');
        url.searchParams.set('search', code);
        url.searchParams.set('partnership_status', 'approved');
        for (let page = 1; ; page += 1) {
            url.searchParams.set('page', String(page));
            const result = affiliatePage.safeParse(await request(url));
            if (!result.success) throw new AffonsoReferralUnavailableError();
            const affiliate = result.data.data.find(entry => entry.tracking_id === code && entry.partnership_status === 'APPROVED');
            if (!affiliate) {
                if (!result.data.pagination.hasNextPage) return null;
                continue;
            }
            const mailbox = normalizeVerifiedEmail(affiliate.email);
            if (!mailbox || await inReadSnapshot(tx => accountOwnsVerifiedMailboxInTx(tx, {
                accountId, normalizedEmail: mailbox.normalizedEmail,
            }))) return null;
            const click = clickResult.safeParse(await request(new URL('https://api.affonso.io/v1/clicks'), {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ trackingId: affiliate.tracking_id }),
            }));
            if (!click.success) throw new AffonsoReferralUnavailableError();
            return click.data.data.id;
        }
    };
}
