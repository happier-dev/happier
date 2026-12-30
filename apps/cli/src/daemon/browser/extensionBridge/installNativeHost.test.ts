import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setHappyHomeReleaseRing } from '@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel';

import {
  DEFAULT_CHROMIUM_EXTENSION_ID,
  DEFAULT_FIREFOX_EXTENSION_ID,
  HAPPIER_NATIVE_HOST_NAME,
  installNativeHostManifests,
  resolveDefaultNativeHostExecutablePath,
  resolveDefaultNativeHostExtensionIds,
  resolveNativeHostManifestTargets,
  resolveNativeHostWrapperPath,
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

  it.each([
    { extensionIds: ['browser-bridge@happier.dev'], browsers: undefined, expected: ['firefox'] },
    { extensionIds: ['{firefox-addon}'], browsers: undefined, expected: ['firefox'] },
    { extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], browsers: undefined, expected: [...SUPPORTED_CHROMIUM_BROWSERS] },
    { extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'browser-bridge@happier.dev'], browsers: undefined, expected: [...SUPPORTED_CHROMIUM_BROWSERS] },
    { extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'browser-bridge@happier.dev'], browsers: ['firefox'] as const, expected: ['firefox'] },
    { extensionIds: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'browser-bridge@happier.dev'], browsers: ['chrome'] as const, expected: ['chrome'] },
  ])('BR1 installer selects omitted targets from existing add-on identity: $extensionIds / $browsers', async ({ extensionIds, browsers, expected }) => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-nm-selection-'));
    tempDirs.push(homeDir);
    const installation = installNativeHostManifests({ platform: 'linux', homeDir,
      hostExecutablePath: '/usr/local/bin/happier', extensionIds, ...(browsers ? { browsers } : {}) });
    await expect(installation).resolves.toMatchObject({ written: expected.map(browser => ({ browser })) });
    const installed = await installation;
    for (const target of installed.written) {
      const manifest = JSON.parse(readFileSync(target.manifestPath, 'utf8'));
      expect(manifest.path).toBe(installed.wrapperPath);
      if (target.browser === 'firefox') expect(manifest.allowed_extensions).toEqual(extensionIds.filter(id => id.includes('@') || id.startsWith('{')));
      else expect(manifest.allowed_origins).toEqual(['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/']);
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

  it.each(['linux', 'darwin', 'win32'] as const)('keeps alpha and stable helpers separate on %s', async (platform) => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-nm-release-rings-'));
    tempDirs.push(homeDir);
    const localAppDataDir = join(homeDir, 'AppData', 'Local');
    const registry = new Map<string, string>();
    const options = {
      platform, homeDir, localAppDataDir, browsers: ['chrome', 'firefox'] as const,
      readWindowsRegistryKey: async (key: string) => registry.get(key) ?? null,
    };
    const install = (ring: 'alpha' | 'stable') => {
      setHappyHomeReleaseRing(ring);
      return installNativeHostManifests({
        ...options,
        hostExecutablePath: platform === 'win32' ? `C:\\Happier\\${ring}\\happier.exe` : `/opt/${ring}/happier`,
        extensionIds: [],
        writeWindowsRegistryKey: (key, path) => { registry.set(key, path); },
      });
    };
    const uninstallAlpha = () => {
      setHappyHomeReleaseRing('alpha');
      return uninstallNativeHostManifests({
        ...options,
        deleteWindowsRegistryKey: key => { registry.delete(key); },
      });
    };

    const previousRing = setHappyHomeReleaseRing('stable');
    try {
      const stable = await install('stable');
      expect(stable.wrapperPath).toBe(platform === 'win32'
        ? join(localAppDataDir, 'Happier', 'NativeMessagingHosts', 'dev.happier.browser-host.cmd')
        : join(homeDir, '.happier', 'native-messaging', 'dev.happier.browser-host.sh'));
      for (const ring of ['preview', 'publicdev'] as const) {
        setHappyHomeReleaseRing(ring);
        expect(resolveNativeHostWrapperPath(options)).toBe(stable.wrapperPath);
      }
      const stableScript = readFileSync(stable.wrapperPath, 'utf8');
      const alpha = await install('alpha');
      expect(alpha.wrapperPath).toBe(join(homeDir, '.happier-alpha', 'native-messaging',
        platform === 'win32' ? 'dev.happier.browser-host.cmd' : 'dev.happier.browser-host.sh'));
      expect(readFileSync(stable.wrapperPath, 'utf8')).toBe(stableScript);
      expect(alpha.written).toEqual(stable.written);
      for (const target of alpha.written) {
        expect(JSON.parse(readFileSync(target.manifestPath, 'utf8'))).toMatchObject({ path: alpha.wrapperPath });
      }

      await uninstallAlpha();
      expect(existsSync(alpha.wrapperPath)).toBe(false);
      expect(existsSync(stable.wrapperPath)).toBe(true);
      expect(alpha.written.every(target => !existsSync(target.manifestPath))).toBe(true);
      expect(registry.size).toBe(0);

      await install('alpha');
      await install('stable');
      await uninstallAlpha();
      expect(existsSync(alpha.wrapperPath)).toBe(false);
      expect(readFileSync(stable.wrapperPath, 'utf8')).toBe(stableScript);
      for (const target of stable.written) {
        expect(JSON.parse(readFileSync(target.manifestPath, 'utf8'))).toMatchObject({ path: stable.wrapperPath });
        if (target.registryKey) expect(registry.get(target.registryKey)).toBe(target.manifestPath);
      }
    } finally {
      setHappyHomeReleaseRing(previousRing);
    }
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

  it('installs Firefox capture-only native messaging manifests using allowed_extensions across macOS, Linux, and Windows (BR-C3)', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'happier-nm-firefox-'));
    tempDirs.push(tempHome);

    // Linux
    const linuxInstalled = await installNativeHostManifests({
      platform: 'linux',
      homeDir: tempHome,
      hostExecutablePath: '/usr/local/bin/happier',
      extensionIds: ['browser-bridge@happier.dev'],
      browsers: ['firefox' as never],
    });
    expect(linuxInstalled.written).toHaveLength(1);
    expect(linuxInstalled.written[0]!.manifestPath).toBe(
      join(tempHome, '.mozilla', 'native-messaging-hosts', `${HAPPIER_NATIVE_HOST_NAME}.json`),
    );
    const linuxManifest = JSON.parse(readFileSync(linuxInstalled.written[0]!.manifestPath, 'utf8')) as Record<string, unknown>;
    expect(linuxManifest).toEqual({
      name: HAPPIER_NATIVE_HOST_NAME,
      description: 'Happier Browser Extension Native Messaging Bridge',
      path: linuxInstalled.wrapperPath,
      type: 'stdio',
      allowed_extensions: ['browser-bridge@happier.dev'],
    });
    expect(linuxManifest).not.toHaveProperty('allowed_origins');

    // macOS
    const darwinTargets = resolveNativeHostManifestTargets({
      platform: 'darwin',
      homeDir: '/Users/testuser',
      browsers: ['firefox' as never],
    });
    expect(darwinTargets[0]!.manifestPath).toBe(
      join('/Users/testuser', 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts', `${HAPPIER_NATIVE_HOST_NAME}.json`),
    );

    // Windows
    const localAppData = join(tempHome, 'AppData', 'Local');
    const registryWrites: Array<{ key: string; manifestPath: string }> = [];
    const winInstalled = await installNativeHostManifests({
      platform: 'win32',
      homeDir: tempHome,
      localAppDataDir: localAppData,
      hostExecutablePath: 'C:\\Program Files\\Happier\\happier.exe',
      extensionIds: ['browser-bridge@happier.dev'],
      browsers: ['firefox' as never],
      writeWindowsRegistryKey: (key, manifestPath) => {
        registryWrites.push({ key, manifestPath });
      },
    });
    expect(registryWrites).toHaveLength(1);
    expect(registryWrites[0]!.key).toBe(`HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HAPPIER_NATIVE_HOST_NAME}`);
    const winManifest = JSON.parse(readFileSync(winInstalled.written[0]!.manifestPath, 'utf8')) as Record<string, unknown>;
    expect(winManifest.allowed_extensions).toEqual(['browser-bridge@happier.dev']);
    expect(winManifest).not.toHaveProperty('allowed_origins');
  });

  it('requires an existing binary-safe executable and uses deliberately configured extension IDs', () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'happier-nm-defaults-'));
    tempDirs.push(tempHome);
    const processEnv = { HAPPIER_HOME_DIR: join(tempHome, '.happier') };

    expect(() => resolveDefaultNativeHostExecutablePath({
      execPath: join(tempHome, process.platform === 'win32' ? 'happier.exe' : 'happier'),
      processEnv,
    })).toThrow();

    const executable = join(tempHome, process.platform === 'win32' ? 'happier.exe' : 'happier');
    writeFileSync(executable, '', { mode: 0o755 });
    expect(resolveDefaultNativeHostExecutablePath({ execPath: executable, processEnv })).toBe(executable);

    expect(resolveDefaultNativeHostExtensionIds({ processEnv: {} })).toEqual([]);

    const extensionEnv = { HAPPIER_BROWSER_EXTENSION_IDS: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, custom@happier.dev' };
    expect(resolveDefaultNativeHostExtensionIds({ processEnv: extensionEnv })).toEqual(['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb']);
    expect(resolveDefaultNativeHostExtensionIds({ processEnv: extensionEnv, browsers: ['firefox'] })).toContain('custom@happier.dev');
  });

  it('repairs the existing profile launch without copying its allowlist to other browsers', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-nm-existing-profile-'));
    tempDirs.push(homeDir);
    const explicit = await installNativeHostManifests({
      platform: 'linux', homeDir, hostExecutablePath: '/opt/older/happier',
      browsers: ['chromium'], extensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
    });
    const target = explicit.written[0]!;
    const manifest = readFileSync(target.manifestPath, 'utf8');

    const repaired = await installNativeHostManifests({
      platform: 'linux', homeDir, hostExecutablePath: '/opt/current/happier', extensionIds: [],
    });

    expect(repaired.written).toEqual([]);
    expect(readFileSync(target.manifestPath, 'utf8')).toBe(manifest);
    expect(readFileSync(repaired.wrapperPath, 'utf8')).toContain("'/opt/current/happier' browser native-host");
    const [chrome] = resolveNativeHostManifestTargets({ platform: 'linux', homeDir, browsers: ['chrome'] });
    expect(existsSync(chrome!.manifestPath)).toBe(false);
  });

  it.each(['linux', 'darwin'] as const)('registers only detected %s profiles and preserves each existing allowlist', async (platform) => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-nm-detected-browser-'));
    tempDirs.push(homeDir);
    const base = { platform, homeDir, hostExecutablePath: '/opt/current/happier' };
    const customId = 'abcdefghijklmnopabcdefghijklmnop';
    const [chrome, edge] = resolveNativeHostManifestTargets({ platform, homeDir, browsers: ['chrome', 'edge'] });
    mkdirSync(dirname(dirname(chrome!.manifestPath)), { recursive: true });

    const first = await installNativeHostManifests({ ...base, extensionIds: [customId] });
    expect(first.written.map(target => target.browser)).toEqual(['chrome']);
    const chromeManifest = readFileSync(chrome!.manifestPath, 'utf8');
    expect(JSON.parse(chromeManifest).allowed_origins).toEqual([`chrome-extension://${customId}/`]);

    mkdirSync(dirname(dirname(edge!.manifestPath)), { recursive: true });
    const second = await installNativeHostManifests({ ...base, extensionIds: [] });
    expect(second.written.map(target => target.browser)).toEqual(['edge']);
    expect(readFileSync(chrome!.manifestPath, 'utf8')).toBe(chromeManifest);
    expect(JSON.parse(readFileSync(edge!.manifestPath, 'utf8')).allowed_origins)
      .toEqual([`chrome-extension://${DEFAULT_CHROMIUM_EXTENSION_ID}/`]);
  });

  it('registers a newly detected Windows browser using the existing shared manifest', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-nm-detected-windows-'));
    tempDirs.push(homeDir);
    const registry = new Map<string, string>();
    const detectedProfiles = new Set<string>();
    const base = {
      platform: 'win32' as const, homeDir, localAppDataDir: join(homeDir, 'AppData', 'Local'),
      hostExecutablePath: 'C:\\current\\happier.exe',
      extensionIds: [],
      readWindowsRegistryKey: async (key: string) => registry.get(key) ?? null,
      writeWindowsRegistryKey: (key: string, value: string) => { registry.set(key, value); },
      hasWindowsRegistryKey: async (key: string) => detectedProfiles.has(key),
    };
    const root = (key: string) => win32.dirname(win32.dirname(key));
    const [chrome, edge] = resolveNativeHostManifestTargets({ ...base, browsers: ['chrome', 'edge'] });
    detectedProfiles.add(root(chrome!.registryKey!));
    const first = await installNativeHostManifests(base);
    expect([...registry.keys()]).toEqual([chrome!.registryKey]);
    const manifest = readFileSync(chrome!.manifestPath, 'utf8');
    expect(first.written.map(target => target.browser)).toEqual(['chrome']);

    detectedProfiles.add(root(edge!.registryKey!));
    const second = await installNativeHostManifests(base);
    expect(second.written.map(target => target.browser)).toEqual(['edge']);
    expect(registry.get(edge!.registryKey!)).toBe(chrome!.manifestPath);
    expect(readFileSync(chrome!.manifestPath, 'utf8')).toBe(manifest);
  });

  it('uses the existing Windows registry binding before repairing its shared launcher', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-nm-existing-registry-'));
    tempDirs.push(homeDir);
    const registry = new Map<string, string>();
    const writeWindowsRegistryKey = vi.fn((key: string, value: string) => { registry.set(key, value); });
    const readWindowsRegistryKey = async (key: string) => registry.get(key) ?? null;
    const base = {
      platform: 'win32' as const, homeDir, localAppDataDir: join(homeDir, 'AppData', 'Local'),
      writeWindowsRegistryKey, readWindowsRegistryKey,
    };
    const { wrapperPath } = await installNativeHostManifests({
      ...base, hostExecutablePath: 'C:\\old\\happier.exe',
      browsers: ['chrome'], extensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
    });
    writeWindowsRegistryKey.mockClear();
    await installNativeHostManifests({ ...base, hostExecutablePath: 'C:\\current\\happier.exe', extensionIds: [] });
    expect(readFileSync(wrapperPath, 'utf8')).toContain('C:\\current\\happier.exe');
    expect(writeWindowsRegistryKey).not.toHaveBeenCalled();
  });

  it('sets up the shipped extension when the Windows registry points outside the current-user manifest path', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-nm-foreign-registry-'));
    tempDirs.push(homeDir);
    const writeWindowsRegistryKey = vi.fn();
    const base = {
      platform: 'win32' as const, homeDir, localAppDataDir: join(homeDir, 'AppData', 'Local'),
      browsers: ['chrome'] as const, writeWindowsRegistryKey,
    };
    const { wrapperPath, written: [target] } = await installNativeHostManifests({
      ...base, hostExecutablePath: 'C:\\old\\happier.exe',
      extensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
    });
    const manifest = readFileSync(target!.manifestPath, 'utf8');
    const otherManifestPath = join(homeDir, 'other-registration.json');
    writeFileSync(otherManifestPath, manifest);
    writeWindowsRegistryKey.mockClear();

    await installNativeHostManifests({ ...base,
      hostExecutablePath: 'C:\\current\\happier.exe', extensionIds: [],
      readWindowsRegistryKey: async () => otherManifestPath,
    });

    expect(readFileSync(wrapperPath, 'utf8')).toContain('C:\\current\\happier.exe');
    expect(JSON.parse(readFileSync(target!.manifestPath, 'utf8')).allowed_origins).toEqual([`chrome-extension://${DEFAULT_CHROMIUM_EXTENSION_ID}/`]);
    expect(readFileSync(otherManifestPath, 'utf8')).toBe(manifest);
    expect(writeWindowsRegistryKey).toHaveBeenCalledWith(target!.registryKey, target!.manifestPath);
  });

  it.each([
    { path: '/opt/other/launcher' },
    { allowed_origins: ['https://other.invalid/'] },
  ])('replaces an unusable profile manifest by that of the shipped extension (%j)', async overrides => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-nm-foreign-manifest-'));
    tempDirs.push(homeDir);
    const base = { platform: 'linux' as const, homeDir, browsers: ['chrome'] as const };
    const { wrapperPath, written: [target] } = await installNativeHostManifests({
      ...base, hostExecutablePath: '/opt/old/happier',
      extensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
    });
    const manifestPath = target!.manifestPath;
    writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(readFileSync(manifestPath, 'utf8')), ...overrides }));

    await installNativeHostManifests({ ...base, hostExecutablePath: '/opt/current/happier', extensionIds: [] });

    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({
      path: wrapperPath, allowed_origins: [`chrome-extension://${DEFAULT_CHROMIUM_EXTENSION_ID}/`],
    });
  });

  it('never offers a Firefox add-on ID to a Chromium browser', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'happier-nm-ff-only-'));
    tempDirs.push(tempHome);

    const { written: [target] } = await installNativeHostManifests({
      platform: 'linux',
      homeDir: tempHome,
      hostExecutablePath: '/usr/local/bin/happier',
      extensionIds: [DEFAULT_FIREFOX_EXTENSION_ID],
      browsers: ['chrome'],
    });
    expect(JSON.parse(readFileSync(target!.manifestPath, 'utf8')).allowed_origins).toEqual([`chrome-extension://${DEFAULT_CHROMIUM_EXTENSION_ID}/`]);
  });
});
