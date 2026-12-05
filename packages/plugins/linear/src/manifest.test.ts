import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PLUGIN_MANIFEST } from './manifest.js';

describe('Linear manifest', () => {
  it('declares signed issue and comment Automation Events through one webhook contribution', () => {
    expect(PLUGIN_MANIFEST.contributes.webhooks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'automation/linear-events-v1', verifier: {
        kind: 'linear_hmac_sha256_v1', routing: 'accountEndpoint',
      } }),
    ]));
    expect(PLUGIN_MANIFEST.contributes.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'automation/issue-assigned-v1' }),
      expect.objectContaining({ id: 'automation/comment-mentioned-v1' }),
    ]));
  });
  it('declares the Linear brand mark, so its source rows show the logo rather than a monogram', () => {
    expect(PLUGIN_MANIFEST.brand).toEqual({ iconResourceId: 'brand-icon', monochrome: true });
    expect(PLUGIN_MANIFEST.contributes.resources?.filter(({ id }) => id === 'brand-icon')).toEqual([
      { id: 'brand-icon', kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    ]);
    const asset = readFileSync(new URL('../assets/brand.png', import.meta.url));
    expect([...asset.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });
});
