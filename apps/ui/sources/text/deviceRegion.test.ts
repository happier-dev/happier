import { describe, expect, it } from 'vitest';

import { readDeviceRegionCode } from './deviceRegion';

describe('readDeviceRegionCode', () => {
  it('takes the first locale that names a region, and ZZ when none does', () => {
    expect(
      readDeviceRegionCode([
        { languageCode: 'de', regionCode: null },
        { languageCode: 'de', regionCode: 'ch' },
      ]),
    ).toBe('CH');
    expect(readDeviceRegionCode([{ languageCode: 'en' }])).toBe('ZZ');
    expect(
      readDeviceRegionCode([{ languageCode: 'es', regionCode: '419' }]),
    ).toBe('ZZ');
  });
});
