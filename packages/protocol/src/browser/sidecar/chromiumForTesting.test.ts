import { describe, expect, it } from 'vitest';
import {
  CHROMIUM_FOR_TESTING_PRODUCT_SOURCE,
  ChromiumForTestingVersionSchema,
  resolveChromiumForTestingPlatform,
} from './chromiumForTesting.js';

describe('Chrome-for-Testing platform and release selection', () => {
  it.each([
    ['darwin', 'arm64', 'darwin-arm64', 'mac-arm64'],
    ['darwin', 'x64', 'darwin-x64', 'mac-x64'],
    ['linux', 'x64', 'linux-x64', 'linux64'],
    ['linux', 'arm64', 'linux-arm64', 'linux-arm64'],
    ['win32', 'x64', 'win32-x64', 'win64'],
  ] as const)('maps %s/%s to the official archive layout', (platform, arch, key, vendorPlatform) => {
    expect(resolveChromiumForTestingPlatform(platform, arch)).toBe(key);
    const asset = CHROMIUM_FOR_TESTING_PRODUCT_SOURCE.assetsByPlatform[key];
    expect(asset.vendorPlatform).toBe(vendorPlatform);
    expect(asset.executableSubpath).toMatch(new RegExp(`^chrome-${vendorPlatform}/`));
  });

  it('refuses an unsupported platform and non-build identifiers', () => {
    expect(resolveChromiumForTestingPlatform('win32', 'arm64')).toBeNull();
    expect(ChromiumForTestingVersionSchema.safeParse('159.0.8154.59').success).toBe(true);
    expect(ChromiumForTestingVersionSchema.safeParse('latest').success).toBe(false);
  });
});
