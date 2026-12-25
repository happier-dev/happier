import { beforeEach, describe, expect, it, vi } from 'vitest';

const { resolveInstalledMock } = vi.hoisted(() => ({
  resolveInstalledMock: vi.fn(),
}));

// The installed files on disk are the boundary; the installer's own tests own their digest checks.
vi.mock('@/packagedRuntime/installables/sourceAdapters/chromiumForTesting', () => ({
  resolveInstalledChromiumForTesting: resolveInstalledMock,
}));

import { resolveManagedBrowserSidecarCandidate } from './source';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('managed browser sidecar product source resolver', () => {
  it('maps an installed managed Chromium into a candidate with its provenance', async () => {
    const executablePath = '/home/u/.happier/tools/browser-chromium/current/chrome';
    const integrityDigest = `sha256:${'c'.repeat(64)}`;
    resolveInstalledMock.mockResolvedValue({ executablePath, pinnedVersion: '127.0.6533.88', integrityDigest });

    expect(await resolveManagedBrowserSidecarCandidate({ platform: 'linux', arch: 'x64' })).toMatchObject({
      source: 'managedBrowserPackage',
      discoveryKind: 'managedRuntime',
      available: true,
      executablePath,
      provenance: { origin: 'managed_package', channel: 'stable', pinnedVersion: '127.0.6533.88', integrityDigest },
    });
  });

  it('returns an unavailable candidate when no managed Chromium is installed', async () => {
    resolveInstalledMock.mockResolvedValue(null);

    const candidate = await resolveManagedBrowserSidecarCandidate({ platform: 'linux', arch: 'x64' });

    expect(candidate).toMatchObject({ source: 'managedBrowserPackage', discoveryKind: 'managedRuntime', available: false });
    expect(candidate?.provenance).toBeUndefined();
  });

  it('offers no candidate on an unsupported platform', async () => {
    expect(await resolveManagedBrowserSidecarCandidate({ platform: 'freebsd', arch: 'x64' })).toBeNull();
    expect(resolveInstalledMock).not.toHaveBeenCalled();
  });
});
