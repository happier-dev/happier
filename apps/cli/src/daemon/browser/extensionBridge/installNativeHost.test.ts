import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  HAPPIER_NATIVE_HOST_NAME,
  installNativeHostManifests,
  resolveNativeHostManifestTargets,
  SUPPORTED_CHROMIUM_BROWSERS,
  uninstallNativeHostManifests,
} from './installNativeHost';

describe('extensionBridge installNativeHost', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves native messaging manifest targets for all 8 Chromium browsers across macOS, Linux, and Windows', () => {
    expect(SUPPORTED_CHROMIUM_BROWSERS).toEqual([
      'chrome',
      'chromeBeta',
      'chromeCanary',
      'chromium',
      'brave',
      'edge',
      'vivaldi',
      'arc',
    ]);

    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const targets = resolveNativeHostManifestTargets({
        platform,
        homeDir: '/home/testuser',
        localAppDataDir: 'C:\\Users\\testuser\\AppData\\Local',
      });
      expect(targets.map((t) => t.browser)).toEqual(SUPPORTED_CHROMIUM_BROWSERS);
      for (const target of targets) {
        expect(target.manifestPath).toContain(`${HAPPIER_NATIVE_HOST_NAME}.json`);
        if (platform === 'win32') {
          expect(target.registryKey).toMatch(/^HKCU\\Software\\.*\\NativeMessagingHosts\\dev\.happier\.browser$/);
        } else {
          expect(target.registryKey).toBeUndefined();
        }
      }
    }
  });

  it('writes valid binary-safe dev.happier.browser manifests and cleans them up on uninstall', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'happier-nm-test-'));
    tempDirs.push(tempHome);

    const installed = await installNativeHostManifests({
      platform: 'linux',
      homeDir: tempHome,
      hostExecutablePath: '/usr/local/bin/happier-browser-native-host',
      extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
      browsers: ['chrome', 'brave', 'vivaldi'],
    });

    expect(installed.written).toHaveLength(3);
    for (const entry of installed.written) {
      const raw = JSON.parse(readFileSync(entry.manifestPath, 'utf8')) as Record<string, unknown>;
      expect(raw).toEqual({
        name: 'dev.happier.browser',
        description: 'Happier Browser Extension Native Messaging Bridge',
        path: '/usr/local/bin/happier-browser-native-host',
        type: 'stdio',
        allowed_origins: ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'],
      });
    }

    const removed = await uninstallNativeHostManifests({
      platform: 'linux',
      homeDir: tempHome,
      browsers: ['chrome', 'brave', 'vivaldi'],
    });
    expect(removed.removed).toHaveLength(3);
  });

  it('refuses non-binary-safe host executable paths like node, npx, pnpm, or yarn', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'happier-nm-test-'));
    tempDirs.push(tempHome);

    for (const badPath of ['/usr/bin/node', 'npx', '/opt/homebrew/bin/pnpm', 'yarn']) {
      await expect(
        installNativeHostManifests({
          platform: 'linux',
          homeDir: tempHome,
          hostExecutablePath: badPath,
          extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
          browsers: ['chrome'],
        }),
      ).rejects.toThrow(/binary-safe/i);
    }
  });
});
