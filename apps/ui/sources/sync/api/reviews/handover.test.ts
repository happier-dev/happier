import { afterEach, expect, it, vi } from 'vitest';
import { openReviewHandoverNoteContentV1, projectReviewHandoverFactV1, ReviewHandoverSetInputV1Schema, type ReviewHandoverNoteContentV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';

import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';

const seam = vi.hoisted(() => ({ account: null as unknown }));
// The signed-in Account's connection and keys are the boundary.
vi.mock('@/sync/ops/actions/actionAccountContext', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/actionAccountContext')>(),
    captureLazyActionAccountContext: async () => seam.account,
}));

import { setReviewHandover } from './handover';

afterEach(() => { seam.account = null; });

it('sends the message of an encrypted Review sealed with the Review’s own key, which its recipient opens', async () => {
    const review = new ArtifactEncryption(new Uint8Array(32).fill(7));
    let sent = '';
    const dispose = vi.fn();
    seam.account = {
        assertCurrent: () => undefined, dispose,
        resolveReviewResourceContext: async () => ({ mode: 'e2ee', seal: async (value: ReviewHandoverNoteContentV1) => ({ t: 'encrypted', c: await review.encryptHeader(value) }) }),
        request: async (path: string, init: RequestInit) => {
            expect(path).toBe('/v1/reviews/review/handover');
            sent = String(init.body);
            const { recipientAccountId, note } = ReviewHandoverSetInputV1Schema.parse(JSON.parse(sent));
            return Response.json({ handover: projectReviewHandoverFactV1({ handoverRecipientAccountId: recipientAccountId, readerAccountId: 'sam',
                handover: { roundOrdinal: 3, giverAccountId: 'mira', note } }) });
        },
    };
    const fact = await setReviewHandover({ serverId: 'home', accountId: 'mira' }, { reviewId: 'review', roundOrdinal: 3,
        recipient: { accountId: 'sam', message: 'Private words' } });
    expect(sent).not.toContain('Private words');
    await expect(openReviewHandoverNoteContentV1({ content: fact!.note!,
        expected: { reviewId: 'review', roundOrdinal: 3, fromAccountId: 'mira', toAccountId: 'sam' },
        open: async content => content.t === 'encrypted' ? review.decryptHeaderRaw(content.c) : null,
    })).resolves.toMatchObject({ message: 'Private words' });
    expect(dispose).toHaveBeenCalledTimes(1);
});
