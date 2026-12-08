import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const HAPPIER_NATIVE_HOST_NAME = 'dev.happier.browser';
export const HAPPIER_NATIVE_HOST_DESCRIPTION = 'Happier Browser Extension Native Messaging Bridge';

export const SUPPORTED_CHROMIUM_BROWSERS = [
  'chrome',
  'chromeBeta',
  'chromeCanary',
  'chromium',
  'brave',
  'edge',
  'vivaldi',
  'arc',
] as const;

export type SupportedChromiumBrowser = (typeof SUPPORTED_CHROMIUM_BROWSERS)[number];

export type NativeHostPlatform = 'darwin' | 'linux' | 'win32';

export type NativeHostManifestTarget = Readonly<{
  browser: SupportedChromiumBrowser;
  manifestPath: string;
  registryKey?: string;
}>;

const DISALLOWED_INTERPRETER_BASENAMES = new Set([
  'node',
  'node.exe',
  'npm',
  'npm.cmd',
  'npx',
  'npx.cmd',
  'pnpm',
  'pnpm.cmd',
  'yarn',
  'yarn.cmd',
  'bun',
  'bun.exe',
  'bunx',
  'bunx.exe',
]);

function assertBinarySafeHostPath(hostExecutablePath: string): void {
  const trimmed = hostExecutablePath.trim();
  if (!trimmed) {
    throw new Error('Native host executable path must be a non-empty binary-safe executable path.');
  }
  const base = basename(trimmed).toLowerCase();
  if (DISALLOWED_INTERPRETER_BASENAMES.has(base)) {
    throw new Error(
      `Native host executable path "${hostExecutablePath}" is not binary-safe (direct ${base} spawns are forbidden).`,
    );
  }
}

const DARWIN_BROWSER_DIRS: Record<SupportedChromiumBrowser, string> = {
  chrome: 'Google/Chrome',
  chromeBeta: 'Google/Chrome Beta',
  chromeCanary: 'Google/Chrome Canary',
  chromium: 'Chromium',
  brave: 'BraveSoftware/Brave-Browser',
  edge: 'Microsoft Edge',
  vivaldi: 'Vivaldi',
  arc: 'Arc/User Data',
};

const LINUX_BROWSER_DIRS: Record<SupportedChromiumBrowser, string> = {
  chrome: 'google-chrome',
  chromeBeta: 'google-chrome-beta',
  chromeCanary: 'google-chrome-unstable',
  chromium: 'chromium',
  brave: 'BraveSoftware/Brave-Browser',
  edge: 'microsoft-edge',
  vivaldi: 'vivaldi',
  arc: 'arc',
};

const WIN32_REGISTRY_ROOTS: Record<SupportedChromiumBrowser, string> = {
  chrome: 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts',
  chromeBeta: 'HKCU\\Software\\Google\\Chrome Beta\\NativeMessagingHosts',
  chromeCanary: 'HKCU\\Software\\Google\\Chrome SxS\\NativeMessagingHosts',
  chromium: 'HKCU\\Software\\Chromium\\NativeMessagingHosts',
  brave: 'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts',
  edge: 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts',
  vivaldi: 'HKCU\\Software\\Vivaldi\\NativeMessagingHosts',
  arc: 'HKCU\\Software\\TheBrowserCompany\\Arc\\NativeMessagingHosts',
};

export function resolveNativeHostManifestTargets(options?: Readonly<{
  platform?: NativeHostPlatform;
  homeDir?: string;
  localAppDataDir?: string;
  browsers?: readonly SupportedChromiumBrowser[];
}>): readonly NativeHostManifestTarget[] {
  const platform: NativeHostPlatform =
    options?.platform ??
    (process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux');
  const home = options?.homeDir ?? homedir();
  const localAppData = options?.localAppDataDir ?? process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const browsers = options?.browsers ?? SUPPORTED_CHROMIUM_BROWSERS;
  const manifestFilename = `${HAPPIER_NATIVE_HOST_NAME}.json`;

  return browsers.map((browser) => {
    if (platform === 'darwin') {
      return {
        browser,
        manifestPath: join(
          home,
          'Library',
          'Application Support',
          DARWIN_BROWSER_DIRS[browser],
          'NativeMessagingHosts',
          manifestFilename,
        ),
      };
    }

    if (platform === 'win32') {
      return {
        browser,
        manifestPath: join(localAppData, 'Happier', 'NativeMessagingHosts', manifestFilename),
        registryKey: `${WIN32_REGISTRY_ROOTS[browser]}\\${HAPPIER_NATIVE_HOST_NAME}`,
      };
    }

    return {
      browser,
      manifestPath: join(home, '.config', LINUX_BROWSER_DIRS[browser], 'NativeMessagingHosts', manifestFilename),
    };
  });
}

export function buildNativeHostManifestPayload(input: Readonly<{
  hostExecutablePath: string;
  extensionIds: readonly string[];
}>): Readonly<{
  name: string;
  description: string;
  path: string;
  type: 'stdio';
  allowed_origins: readonly string[];
}> {
  assertBinarySafeHostPath(input.hostExecutablePath);
  const allowedOrigins = input.extensionIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
    .map((id) => (id.startsWith('chrome-extension://') ? id : `chrome-extension://${id}/`));

  if (allowedOrigins.length === 0) {
    throw new Error('At least one extensionId is required to build a native messaging host manifest.');
  }

  return {
    name: HAPPIER_NATIVE_HOST_NAME,
    description: HAPPIER_NATIVE_HOST_DESCRIPTION,
    path: input.hostExecutablePath.trim(),
    type: 'stdio',
    allowed_origins: allowedOrigins,
  };
}

export async function installNativeHostManifests(input: Readonly<{
  hostExecutablePath: string;
  extensionIds: readonly string[];
  platform?: NativeHostPlatform;
  homeDir?: string;
  localAppDataDir?: string;
  browsers?: readonly SupportedChromiumBrowser[];
  onlyExistingBrowserDirs?: boolean;
  writeWindowsRegistryKey?: (registryKey: string, manifestPath: string) => Promise<void> | void;
}>): Promise<Readonly<{ written: readonly NativeHostManifestTarget[] }>> {
  const payload = buildNativeHostManifestPayload({
    hostExecutablePath: input.hostExecutablePath,
    extensionIds: input.extensionIds,
  });
  const targets = resolveNativeHostManifestTargets({
    platform: input.platform,
    homeDir: input.homeDir,
    localAppDataDir: input.localAppDataDir,
    browsers: input.browsers,
  });

  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const written: NativeHostManifestTarget[] = [];

  for (const target of targets) {
    const hostDir = dirname(target.manifestPath);
    const browserRootDir = dirname(hostDir);
    if (input.onlyExistingBrowserDirs && !existsSync(browserRootDir)) {
      continue;
    }
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(target.manifestPath, serialized, 'utf8');
    if (target.registryKey && input.writeWindowsRegistryKey) {
      await input.writeWindowsRegistryKey(target.registryKey, target.manifestPath);
    }
    written.push(target);
  }

  return { written };
}

export async function uninstallNativeHostManifests(input?: Readonly<{
  platform?: NativeHostPlatform;
  homeDir?: string;
  localAppDataDir?: string;
  browsers?: readonly SupportedChromiumBrowser[];
  deleteWindowsRegistryKey?: (registryKey: string) => Promise<void> | void;
}>): Promise<Readonly<{ removed: readonly NativeHostManifestTarget[] }>> {
  const targets = resolveNativeHostManifestTargets({
    platform: input?.platform,
    homeDir: input?.homeDir,
    localAppDataDir: input?.localAppDataDir,
    browsers: input?.browsers,
  });

  const removed: NativeHostManifestTarget[] = [];
  for (const target of targets) {
    if (existsSync(target.manifestPath)) {
      rmSync(target.manifestPath, { force: true });
      removed.push(target);
    }
    if (target.registryKey && input?.deleteWindowsRegistryKey) {
      await input.deleteWindowsRegistryKey(target.registryKey);
    }
  }
  return { removed };
}
