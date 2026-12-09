import { describe, expect, it } from 'vitest';

import type { StructuredImageInputV1 } from '../services/sessions.js';
import { resolveVerifiedAgentInputImages } from './verifiedInputImages.js';

describe('verified Session image attachments', () => {
  it('carries the same typed refusal when the image references or verified bytes are unavailable', async () => {
    const references: readonly StructuredImageInputV1[] = [{
      id: 'image-1',
      kind: 'image',
      path: 'image.png',
      mimeType: 'image/png',
    }];
    const failure = { code: 'browser_media_unavailable', retryable: false };

    await expect(resolveVerifiedAgentInputImages(null, undefined)).rejects.toMatchObject(failure);
    await expect(resolveVerifiedAgentInputImages(references, undefined)).rejects.toMatchObject(failure);
    await expect(resolveVerifiedAgentInputImages([], undefined)).resolves.toEqual([]);
  });
});
