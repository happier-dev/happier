import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, win32 } from 'node:path';
import { promisify } from 'node:util';
import { resolveHappyHomeDirFromEnvironment } from '@happier-dev/cli-common/agents';
import {
  resolveInstalledFirstPartyComponentPaths,
  resolveManagedCliReleaseChannelSync,
} from '@happier-dev/cli-common/firstPartyRuntime';

const execFileAsync = promisify(execFile);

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

export const SUPPORTED_FIREFOX_BROWSERS = ['firefox'] as const;

export const SUPPORTED_NATIVE_HOST_BROWSERS = [
  ...SUPPORTED_CHROMIUM_BROWSERS,
  ...SUPPORTED_FIREFOX_BROWSERS,
] as const;

export const DEFAULT_FIREFOX_EXTENSION_ID = 'browser-bridge@happier.dev';
/** What Chromium calls the companion extension: it follows from `key` in apps/browser-extension/manifest.json. */
export const DEFAULT_CHROMIUM_EXTENSION_ID = 'pjhadooenpnjbhkjocepecnhkmemhepn';

export type SupportedChromiumBrowser = (typeof SUPPORTED_CHROMIUM_BROWSERS)[number];
export type SupportedFirefoxBrowser = (typeof SUPPORTED_FIREFOX_BROWSERS)[number];
export type SupportedNativeHostBrowser = (typeof SUPPORTED_NATIVE_HOST_BROWSERS)[number];

export type NativeHostPlatform = 'darwin' | 'linux' | 'win32';

export type NativeHostManifestTarget = Readonly<{
  browser: SupportedNativeHostBrowser;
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

function isBinarySafeHostPath(hostExecutablePath: string): boolean {
  const trimmed = hostExecutablePath.trim();
  if (!trimmed) return false;
  const base = basename(trimmed).toLowerCase();
  return !DISALLOWED_INTERPRETER_BASENAMES.has(base);
}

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

function isLaunchableHostPath(path: string): boolean {
  if (!isBinarySafeHostPath(path)) return false;
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveDefaultNativeHostExecutablePath(options?: Readonly<{
  processEnv?: NodeJS.ProcessEnv;
  execPath?: string;
}>): string {
  const processEnv = options?.processEnv ?? process.env;
  const execPath = (options?.execPath ?? process.execPath).trim();
  const channel = resolveManagedCliReleaseChannelSync({ processEnv }).ringId;
  const installed = resolveInstalledFirstPartyComponentPaths({
    componentId: 'happier-cli',
    channel,
    processEnv,
  });
  if (isLaunchableHostPath(installed.resolvedBinaryPath ?? installed.binaryPath)) {
    return installed.shimPaths.find(isLaunchableHostPath) ?? installed.binaryPath;
  }
  if (isLaunchableHostPath(execPath)) return execPath;
  throw new Error('Install Happier CLI');
}

export function resolveDefaultNativeHostExtensionIds(options?: Readonly<{
  processEnv?: NodeJS.ProcessEnv;
  browsers?: readonly SupportedNativeHostBrowser[];
}>): readonly string[] {
  const processEnv = options?.processEnv ?? process.env;
  const configured = processEnv.HAPPIER_BROWSER_EXTENSION_IDS ?? '';
  const includeFirefox = options?.browsers?.includes('firefox') === true;
  return [...new Set(configured.split(',').map(id => id.trim()).filter(id => id && (includeFirefox || !isFirefoxAddonId(id))))];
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
  browsers?: readonly SupportedNativeHostBrowser[];
}>): readonly NativeHostManifestTarget[] {
  const platform: NativeHostPlatform =
    options?.platform ??
    (process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux');
  const home = options?.homeDir ?? homedir();
  const localAppData = options?.localAppDataDir ?? process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const browsers = options?.browsers ?? SUPPORTED_CHROMIUM_BROWSERS;
  const manifestFilename = `${HAPPIER_NATIVE_HOST_NAME}.json`;
  const firefoxWin32ManifestFilename = `${HAPPIER_NATIVE_HOST_NAME}.firefox.json`;

  return browsers.map((browser) => {
    if (browser === 'firefox') {
      if (platform === 'darwin') {
        return {
          browser,
          manifestPath: join(home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts', manifestFilename),
        };
      }
      if (platform === 'win32') {
        return {
          browser,
          manifestPath: join(localAppData, 'Happier', 'NativeMessagingHosts', firefoxWin32ManifestFilename),
          registryKey: `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HAPPIER_NATIVE_HOST_NAME}`,
        };
      }
      return {
        browser,
        manifestPath: join(home, '.mozilla', 'native-messaging-hosts', manifestFilename),
      };
    }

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

/** Whether a browser on this Machine can start the native host. On Windows it finds the manifest through its registry key. */
export async function hasNativeHostRegistration(options?: Readonly<{
  platform?: NativeHostPlatform; homeDir?: string; readWindowsRegistryKey?: ReadWindowsRegistryKey;
}>): Promise<boolean> {
  const readRegistry = options?.readWindowsRegistryKey
    ?? (process.platform === 'win32' ? readWindowsRegistryKeyDefault : undefined);
  const targets = resolveNativeHostManifestTargets({ ...options, browsers: SUPPORTED_NATIVE_HOST_BROWSERS })
    .filter(target => existsSync(target.manifestPath));
  return (await Promise.all(targets.map(target => pointsRegistryAtManifest(target, readRegistry)))).includes(true);
}

function isFirefoxAddonId(id: string): boolean {
  return id.includes('@') || (id.startsWith('{') && id.endsWith('}'));
}

export function buildFirefoxNativeHostManifestPayload(input: Readonly<{
  hostExecutablePath: string;
  extensionIds: readonly string[];
}>): Readonly<{
  name: string;
  description: string;
  path: string;
  type: 'stdio';
  allowed_extensions: readonly string[];
}> {
  assertBinarySafeHostPath(input.hostExecutablePath);
  const trimmedIds = input.extensionIds.map((id) => id.trim()).filter((id) => id.length > 0);
  const geckoIds = trimmedIds.filter(isFirefoxAddonId);
  const allowedExtensions = geckoIds.length > 0 ? geckoIds : [DEFAULT_FIREFOX_EXTENSION_ID];

  return {
    name: HAPPIER_NATIVE_HOST_NAME,
    description: HAPPIER_NATIVE_HOST_DESCRIPTION,
    path: input.hostExecutablePath.trim(),
    type: 'stdio',
    allowed_extensions: allowedExtensions,
  };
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

export function resolveNativeHostWrapperPath(options?: Readonly<{
  platform?: NativeHostPlatform;
  homeDir?: string;
  localAppDataDir?: string;
}>): string {
  const platform: NativeHostPlatform =
    options?.platform ??
    (process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux');
  const home = options?.homeDir ?? homedir();
  // The helper belongs to the program's default release home, independent of custom state homes.
  const homeEnv = { HOME: home, USERPROFILE: home };
  const releaseHome = resolveHappyHomeDirFromEnvironment(homeEnv);

  if (platform === 'win32' && releaseHome === resolveHappyHomeDirFromEnvironment(homeEnv, 'stable')) {
    const localAppData = options?.localAppDataDir ?? process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    return join(localAppData, 'Happier', 'NativeMessagingHosts', `${HAPPIER_NATIVE_HOST_NAME}-host.cmd`);
  }
  const extension = platform === 'win32' ? 'cmd' : 'sh';
  return join(releaseHome, 'native-messaging', `${HAPPIER_NATIVE_HOST_NAME}-host.${extension}`);
}

export function buildNativeHostWrapperContent(input: Readonly<{
  hostExecutablePath: string;
  platform: NativeHostPlatform;
}>): string {
  assertBinarySafeHostPath(input.hostExecutablePath);
  const trimmed = input.hostExecutablePath.trim();
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('Native host executable path must not contain newline characters.');
  }
  if (input.platform === 'win32') {
    if (trimmed.includes('"')) {
      throw new Error('Windows native host executable path must not contain double-quote characters.');
    }
    return `@echo off\r\n"${trimmed}" browser native-host %*\r\n`;
  }
  const singleQuoteEscaped = trimmed.replaceAll("'", "'\\''");
  return `#!/bin/sh\nexec '${singleQuoteEscaped}' browser native-host "$@"\n`;
}

async function writeWindowsRegistryKeyDefault(registryKey: string, manifestPath: string): Promise<void> {
  await execFileAsync('reg.exe', ['add', registryKey, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
}

async function readWindowsRegistryKeyDefault(registryKey: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', registryKey, '/ve']);
    return /^\s*[^\r\n]+?\s+REG_SZ\s+([^\r\n]+)$/m.exec(stdout)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

async function hasWindowsRegistryKeyDefault(registryKey: string): Promise<boolean> {
  try {
    await execFileAsync('reg.exe', ['query', registryKey]);
    return true;
  } catch {
    return false;
  }
}

type ReadWindowsRegistryKey = (registryKey: string) => Promise<string | null>;

/** Only Windows keeps a registry key beside the manifest; elsewhere the manifest's place is the registration. */
async function pointsRegistryAtManifest(target: NativeHostManifestTarget, readRegistry: ReadWindowsRegistryKey | undefined): Promise<boolean> {
  if (!target.registryKey) return true;
  const registeredPath = await readRegistry?.(target.registryKey);
  return Boolean(registeredPath) && win32.normalize(registeredPath!).toLowerCase() === win32.normalize(target.manifestPath).toLowerCase();
}

async function readNativeHostManifest(manifestPath: string): Promise<Record<string, unknown> | null> {
  try {
    const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
    return typeof manifest === 'object' && manifest !== null ? manifest as Record<string, unknown> : null;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function hasExistingChromiumRegistration(
  target: NativeHostManifestTarget,
  wrapperPath: string,
  readRegistry: ReadWindowsRegistryKey | undefined,
): Promise<boolean> {
  if (!await pointsRegistryAtManifest(target, readRegistry)) return false;

  try {
    const manifest = await readNativeHostManifest(target.manifestPath);
    return manifest !== null
      && manifest.name === HAPPIER_NATIVE_HOST_NAME
      && manifest.type === 'stdio'
      && manifest.path === wrapperPath
      && Array.isArray(manifest.allowed_origins)
      && manifest.allowed_origins.length > 0
      && manifest.allowed_origins.every(origin => typeof origin === 'string' && /^chrome-extension:\/\/[a-p]{32}\/$/.test(origin));
  } catch {
    return false;
  }
}

async function deleteWindowsRegistryKeyDefault(registryKey: string): Promise<void> {
  try {
    await execFileAsync('reg.exe', ['delete', registryKey, '/f']);
  } catch {
    // Ignore missing key on uninstall.
  }
}

export async function installNativeHostManifests(input: Readonly<{
  hostExecutablePath: string;
  extensionIds: readonly string[];
  platform?: NativeHostPlatform;
  homeDir?: string;
  localAppDataDir?: string;
  browsers?: readonly SupportedNativeHostBrowser[];
  onlyExistingBrowserDirs?: boolean;
  hasWindowsRegistryKey?: (registryKey: string) => Promise<boolean>;
  readWindowsRegistryKey?: ReadWindowsRegistryKey;
  writeWindowsRegistryKey?: (registryKey: string, manifestPath: string) => Promise<void> | void;
}>): Promise<Readonly<{ written: readonly NativeHostManifestTarget[]; wrapperPath: string }>> {
  const platform: NativeHostPlatform =
    input.platform ??
    (process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux');

  const wrapperContent = buildNativeHostWrapperContent({
    hostExecutablePath: input.hostExecutablePath,
    platform,
  });

  if (platform === 'win32' && !input.writeWindowsRegistryKey && process.platform !== 'win32') {
    throw new Error(
      'Windows native messaging host installation requires writing HKCU registry keys (reg.exe is unavailable on non-Windows hosts).',
    );
  }

  const wrapperPath = resolveNativeHostWrapperPath({
    platform,
    homeDir: input.homeDir,
    localAppDataDir: input.localAppDataDir,
  });

  const targets = resolveNativeHostManifestTargets({
    platform,
    homeDir: input.homeDir,
    localAppDataDir: input.localAppDataDir,
    browsers: input.browsers ?? (input.extensionIds.length > 0 && input.extensionIds.every(id => isFirefoxAddonId(id.trim()))
      ? SUPPORTED_FIREFOX_BROWSERS : undefined),
  });

  const hasRegistryKey = input.hasWindowsRegistryKey
    ?? (process.platform === 'win32' ? hasWindowsRegistryKeyDefault : undefined);
  const detected = !input.browsers || input.onlyExistingBrowserDirs
    ? (await Promise.all(targets.map(async target => {
        if (target.browser === 'firefox' && !input.onlyExistingBrowserDirs) return target;
        if (target.registryKey) {
          const browserKey = win32.dirname(win32.dirname(target.registryKey));
          return await hasRegistryKey?.(browserKey) ? target : null;
        }
        try {
          return (await stat(dirname(dirname(target.manifestPath)))).isDirectory() ? target : null;
        } catch {
          return null;
        }
      }))).filter(target => target !== null)
    : [];
  const selected = input.onlyExistingBrowserDirs || detected.length > 0 ? detected : targets;

  const chromiumExtensionIds = input.extensionIds.map(id => id.trim()).filter(id => id && !isFirefoxAddonId(id));
  const readRegistry = input.readWindowsRegistryKey
    ?? (process.platform === 'win32' ? readWindowsRegistryKeyDefault : undefined);
  // Windows uses a shared Chromium manifest. An existing binding in another browser can own its allowlist.
  const chromiumRegistrationTargets = platform === 'win32' && input.browsers
    ? resolveNativeHostManifestTargets({ platform, homeDir: input.homeDir, localAppDataDir: input.localAppDataDir })
    : targets.filter(target => target.browser !== 'firefox');
  const existing = chromiumExtensionIds.length === 0 && selected.some(target => target.browser !== 'firefox')
    ? (await Promise.all(chromiumRegistrationTargets.map(async target =>
        await hasExistingChromiumRegistration(target, wrapperPath, readRegistry) ? target.browser : null,
      ))).filter(browser => browser !== null)
    : [];
  const reuseSharedManifest = platform === 'win32' && existing.length > 0;
  const eligibleTargets = selected.filter(target => target.browser === 'firefox' || (
    !existing.includes(target.browser)
    && (!reuseSharedManifest || Boolean(input.browsers) || detected.length > 0)
  ));
  const chromiumPayload = !reuseSharedManifest && eligibleTargets.some(target => target.browser !== 'firefox')
    ? buildNativeHostManifestPayload({
        hostExecutablePath: wrapperPath,
        extensionIds: chromiumExtensionIds.length > 0 ? chromiumExtensionIds : [DEFAULT_CHROMIUM_EXTENSION_ID],
      })
    : null;
  const firefoxPayload = eligibleTargets.some(target => target.browser === 'firefox')
    ? buildFirefoxNativeHostManifestPayload({
        hostExecutablePath: wrapperPath,
        extensionIds: input.extensionIds,
      })
    : null;

  await mkdir(dirname(wrapperPath), { recursive: true });
  await writeFile(wrapperPath, wrapperContent, 'utf8');
  if (platform !== 'win32') {
    await chmod(wrapperPath, 0o755);
  }

  const chromiumSerialized = chromiumPayload ? `${JSON.stringify(chromiumPayload, null, 2)}\n` : '';
  const firefoxSerialized = firefoxPayload ? `${JSON.stringify(firefoxPayload, null, 2)}\n` : '';
  const writeRegistry =
    input.writeWindowsRegistryKey ?? (platform === 'win32' ? writeWindowsRegistryKeyDefault : undefined);

  for (const target of eligibleTargets) {
    if (target.registryKey && !writeRegistry) {
      throw new Error(`Unable to register Windows native messaging host registry key: ${target.registryKey}`);
    }
  }

  // Deduplicate shared manifest files (e.g. win32 Chromium targets share one manifestPath) and write in parallel.
  const uniqueManifestWrites = new Map<string, string>();
  for (const target of eligibleTargets) {
    if (target.browser !== 'firefox' && reuseSharedManifest) continue;
    if (!uniqueManifestWrites.has(target.manifestPath)) {
      uniqueManifestWrites.set(
        target.manifestPath,
        target.browser === 'firefox' ? firefoxSerialized : chromiumSerialized,
      );
    }
  }
  await Promise.all(
    [...uniqueManifestWrites.entries()].map(async ([manifestPath, serialized]) => {
      await mkdir(dirname(manifestPath), { recursive: true });
      await writeFile(manifestPath, serialized, 'utf8');
    }),
  );

  // Start registry updates in deterministic target order while overlapping async reg.exe invocations.
  const registryPromises: Array<Promise<void> | void> = [];
  for (const target of eligibleTargets) {
    if (target.registryKey && writeRegistry) {
      registryPromises.push(writeRegistry(target.registryKey, target.manifestPath));
    }
  }
  if (registryPromises.length > 0) {
    await Promise.all(registryPromises);
  }

  return { written: eligibleTargets, wrapperPath };
}

export async function uninstallNativeHostManifests(input?: Readonly<{
  platform?: NativeHostPlatform;
  homeDir?: string;
  localAppDataDir?: string;
  browsers?: readonly SupportedNativeHostBrowser[];
  readWindowsRegistryKey?: ReadWindowsRegistryKey;
  deleteWindowsRegistryKey?: (registryKey: string) => Promise<void> | void;
}>): Promise<Readonly<{ removed: readonly NativeHostManifestTarget[] }>> {
  const platform: NativeHostPlatform =
    input?.platform ??
    (process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux');
  const targets = resolveNativeHostManifestTargets({
    platform,
    homeDir: input?.homeDir,
    localAppDataDir: input?.localAppDataDir,
    // Every browser starts the one helper script removed below.
    browsers: input?.browsers ?? SUPPORTED_NATIVE_HOST_BROWSERS,
  });

  const deleteRegistry =
    input?.deleteWindowsRegistryKey ??
    (platform === 'win32' && process.platform === 'win32' ? deleteWindowsRegistryKeyDefault : undefined);
  const readRegistry = input?.readWindowsRegistryKey
    ?? (deleteRegistry && process.platform === 'win32' ? readWindowsRegistryKeyDefault : undefined);
  const wrapperPath = resolveNativeHostWrapperPath({
    platform,
    homeDir: input?.homeDir,
    localAppDataDir: input?.localAppDataDir,
  });

  // An installer from another release can have replaced the shared registration.
  const firstTargetByPath = new Map<string, NativeHostManifestTarget>();
  for (const target of targets) {
    if (!firstTargetByPath.has(target.manifestPath)) firstTargetByPath.set(target.manifestPath, target);
  }
  const removed = (await Promise.all([...firstTargetByPath.values()].map(async target =>
    (await readNativeHostManifest(target.manifestPath))?.path === wrapperPath ? target : null,
  ))).filter(target => target !== null);
  const ownedPaths = new Set(removed.map(target => target.manifestPath));
  const registryKeys = deleteRegistry
    ? (await Promise.all(targets.map(async target =>
        target.registryKey && ownedPaths.has(target.manifestPath) && await pointsRegistryAtManifest(target, readRegistry)
          ? target.registryKey : null,
      ))).filter(key => key !== null)
    : [];

  await Promise.all([
    ...removed.map(target => rm(target.manifestPath, { force: true })),
    rm(wrapperPath, { force: true }),
    ...registryKeys.map(key => deleteRegistry?.(key)),
  ]);
  return { removed };
}
