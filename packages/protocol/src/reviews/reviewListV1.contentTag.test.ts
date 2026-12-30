import { expect, it } from 'vitest';

import { ArtifactHttpReadV1Schema } from '../artifacts/artifactAccessV1.js';
import { computeReviewContentArtifactTagV1 } from './reviewListV1.js';

it('keeps the Review content tag stable when the audience projection is negotiated', () => {
    const row = ArtifactHttpReadV1Schema.parse({
        id: 'review', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        header: 'header', headerVersion: 1, body: 'body', bodyVersion: 2, publicAudience: 'none',
        dataEncryptionKey: 'key', seq: 3, createdAt: 10, updatedAt: 20,
    });
    const exact = ArtifactHttpReadV1Schema.parse({ ...row, sharedWithOthers: true });
    expect(computeReviewContentArtifactTagV1(exact)).toBe(computeReviewContentArtifactTagV1(row));
    expect(computeReviewContentArtifactTagV1({ ...exact, bodyVersion: 3 })).not.toBe(computeReviewContentArtifactTagV1(row));
});
