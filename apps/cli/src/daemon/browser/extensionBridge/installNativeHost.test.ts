import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
      hostExecutablePath: '/usr/local/bin/happier',
      extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
      browsers: ['chrome', 'brave', 'vivaldi'],
    });

    expect(installed.written).toHaveLength(3);
    const expectedWrapperPath = join(tempHome, '.happier', 'native-messaging', 'dev.happier.browser-host.sh');
    expect(existsSync(expectedWrapperPath)).toBe(true);
    expect(statSync(expectedWrapperPath).mode & 0o111).toBeGreaterThan(0);
    const wrapperContent = readFileSync(expectedWrapperPath, 'utf8');
    expect(wrapperContent).toContain("'/usr/local/bin/happier' browser native-host");
    for (const entry of installed.written) {
      const raw = JSON.parse(readFileSync(entry.manifestPath, 'utf8')) as Record<string, unknown>;
      expect(raw).toEqual({
        name: 'dev.happier.browser',
        description: 'Happier Browser Extension Native Messaging Bridge',
        path: expectedWrapperPath,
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

  it('writes Windows .cmd wrapper and registers HKCU keys (and refuses to claim success if registry write is unavailable)', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'happier-nm-win-'));
    tempDirs.push(tempHome);
    const localAppData = join(tempHome, 'AppData', 'Local');

    const registryWrites: Array<{ key: string; manifestPath: string }> = [];
    const installed = await installNativeHostManifests({
      platform: 'win32',
      homeDir: tempHome,
      localAppDataDir: localAppData,
      hostExecutablePath: 'C:\\Program Files\\Happier\\happier.exe',
      extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
      browsers: ['chrome', 'edge'],
      writeWindowsRegistryKey: (key, manifestPath) => {
        registryWrites.push({ key, manifestPath });
      },
    });

    expect(installed.written).toHaveLength(2);
    expect(registryWrites).toHaveLength(2);
    expect(registryWrites[0]!.key).toBe('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\dev.happier.browser');
    expect(registryWrites[1]!.key).toBe('HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\dev.happier.browser');
    const manifest = JSON.parse(readFileSync(installed.written[0]!.manifestPath, 'utf8')) as { path: string };
    expect(manifest.path).toMatch(/dev\.happier\.browser-host\.cmd$/);
    const cmdContent = readFileSync(manifest.path, 'utf8');
    expect(cmdContent).toContain('"C:\\Program Files\\Happier\\happier.exe" browser native-host %*');

    if (process.platform !== 'win32') {
      await expect(
        installNativeHostManifests({
          platform: 'win32',
          homeDir: tempHome,
          localAppDataDir: localAppData,
          hostExecutablePath: 'C:\\Program Files\\Happier\\happier.exe',
          extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
          browsers: ['chrome'],
        }),
      ).rejects.toThrow(/registry/i);
    }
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
