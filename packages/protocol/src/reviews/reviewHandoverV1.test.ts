import { describe, expect, it } from 'vitest';
import {
  ReviewHandoverSetInputV1Schema,
  ReviewHandoverStoredV1Schema,
  projectReviewHandoverFactV1,
} from './reviewHumanV1.js';

const sealedNote = { t: 'plain' as const, v: { message: 'Please take the next round.' } };

describe('Review handover projections', () => {
  it('keeps the recipient in one metadata field', () => {
    const stored = ReviewHandoverStoredV1Schema.parse({ roundOrdinal: 2, giverAccountId: 'giver', note: sealedNote });
    expect(stored).not.toHaveProperty('recipientAccountId');
    expect(() => ReviewHandoverStoredV1Schema.parse({ ...stored, recipientAccountId: 'recipient' })).toThrow();

    const request = ReviewHandoverSetInputV1Schema.parse({ recipientAccountId: 'recipient', roundOrdinal: 2, note: sealedNote });
    expect(request.recipientAccountId).toBe('recipient');
    expect(stored).not.toHaveProperty('recipientAccountId');

  });

  it('gives a third admitted reader routing state without the sealed note', () => {
    const handover = projectReviewHandoverFactV1({ handoverRecipientAccountId: 'recipient',
      handover: { roundOrdinal: 2, giverAccountId: 'giver', note: sealedNote }, readerAccountId: 'third' });
    expect(handover).toEqual({ recipientAccountId: 'recipient', giverAccountId: 'giver', roundOrdinal: 2 });
  });

  it('returns the sealed note to its recipient', () => {
    const handover = projectReviewHandoverFactV1({ handoverRecipientAccountId: 'recipient',
      handover: { roundOrdinal: 2, giverAccountId: 'giver', note: sealedNote }, readerAccountId: 'recipient' });
    expect(handover).toEqual({ recipientAccountId: 'recipient', giverAccountId: 'giver', roundOrdinal: 2, note: sealedNote });
  });
});
