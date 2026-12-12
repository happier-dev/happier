import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { PLUGIN_MANIFEST } from './manifest.js';
import { SLACK_BRAND_RESOURCE_ID } from './slackPluginConstants.js';

describe('Slack brand mark', () => {
  // Without a packaged mark the host draws a lettered tile, and marks never sit on tiles.
  it('declares the Slack mark through the generic Resource owner', () => {
    expect(PLUGIN_MANIFEST.brand).toEqual({ iconResourceId: SLACK_BRAND_RESOURCE_ID });
    expect(PLUGIN_MANIFEST.contributes.resources?.filter(({ id }) => id === SLACK_BRAND_RESOURCE_ID)).toEqual([{
      id: SLACK_BRAND_RESOURCE_ID,
      kind: 'asset',
      path: 'assets/brand.png',
      contentType: 'image/png',
    }]);

    const asset = readFileSync(new URL('../assets/brand.png', import.meta.url));
    expect([...asset.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(asset.readUInt32BE(16)).toBe(288);
    expect(asset.readUInt32BE(20)).toBe(288);
    // RGBA: the mark stands on its own, with transparent corners and no backing square.
    expect(asset[25]).toBe(6);
  });
});
