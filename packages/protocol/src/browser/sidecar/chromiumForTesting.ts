import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const ChromiumForTestingPlatformSchema = lazyZodSchema(() => z.enum([
  'darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64',
]));
export type ChromiumForTestingPlatform = z.infer<typeof ChromiumForTestingPlatformSchema>;

export const ChromiumForTestingVersionSchema = lazyZodSchema(() => z.string().check(z.regex(/^\d+(?:\.\d+){3}$/)));

/** The archive layout is platform-specific. Release versions and checksums come from Google. */
const platformAssets = {
  'darwin-arm64': { vendorPlatform: 'mac-arm64', executableSubpath: 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' },
  'darwin-x64': { vendorPlatform: 'mac-x64', executableSubpath: 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' },
  'linux-x64': { vendorPlatform: 'linux64', executableSubpath: 'chrome-linux64/chrome' },
  'linux-arm64': { vendorPlatform: 'linux-arm64', executableSubpath: 'chrome-linux-arm64/chrome' },
  'win32-x64': { vendorPlatform: 'win64', executableSubpath: 'chrome-win64/chrome.exe' },
} as const satisfies Record<ChromiumForTestingPlatform, { vendorPlatform: string; executableSubpath: string }>;

export const CHROMIUM_FOR_TESTING_PRODUCT_SOURCE = Object.freeze({
  key: 'browser-chromium',
  channel: 'stable',
  license: 'BSD-3-Clause',
  assetsByPlatform: platformAssets,
} as const);

export type ChromiumForTestingPlatformAsset = Readonly<{
  archiveUrl: string;
  pinnedVersion?: string;
  integrityDigest: string | null;
  executableSubpath: string;
}>;

export function resolveChromiumForTestingPlatform(platform: string, arch: string): ChromiumForTestingPlatform | null {
  const match = ChromiumForTestingPlatformSchema.safeParse(`${platform}-${arch}`);
  return match.success ? match.data : null;
}
