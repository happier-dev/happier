import { join as joinPath, resolve as resolvePath } from 'node:path';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { setTimeout as sleep } from 'node:timers/promises';

import { createRunDirs } from '../runDir';
import { resolveExpoDevClientDeepLink } from '../mobile/expoDevClientDeepLink';
import { resolveTerminalConnectDeepLink } from '../mobile/terminalConnectDeepLink';
import { resolveDeviceVisibleBaseUrl } from '../mobile/resolveDeviceHost';
import { resolveMobileAppScheme } from '../mobile/mobileAppScheme';
import {
  resolveInstalledAndroidDevClientIdentity,
  resolveInstalledAndroidDevClientRuntimeVersion,
  type InstalledAndroidDevClientIdentity,
} from '../mobile/androidDevClientRuntimeVersion';
import {
  resolveInstalledIosSimulatorAppBundleIdentity,
  type InstalledIosSimulatorAppBundleIdentity,
} from '../mobile/iosSimulatorAppBundleIdentity';
import { parseMaestroArgs as defaultParseMaestroArgs } from '../../../scripts/runMaestroWithHeartbeat.shared.mjs';
import { defaultDevClientIdentity } from '../../../../../apps/stack/scripts/utils/mobile/identifiers.mjs';
import { defaultPrimePlatformAppLaunch } from './primePlatformAppLaunch';

export type StartedServerLike = Readonly<{
  baseUrl: string;
  port?: number;
  dataDir?: string;
  stop?: () => Promise<void>;
}>;

export type StartedDevClientMetroLike = Readonly<{
  baseUrl: string;
  port?: number;
  stdoutPath?: string;
  stop?: () => Promise<void>;
}>;

export type StartedCliTerminalConnectLike = Readonly<{
  connectUrl: string;
  waitForSuccess: () => Promise<void>;
  stop: () => Promise<void>;
}>;

export type StartedDaemonLike = Readonly<{
  stop: () => Promise<void>;
}>;

export type MobileConnectedMachineScenarioContext = Readonly<{
  defaultFlowPath: string;
  cliHomeDir: string;
  serverUrlHost: string;
  serverUrlDevice: string;
  platform: 'android' | 'ios' | null;
  runFlow: (
    flowPath: string,
    extraEnv?: NodeJS.ProcessEnv,
    extraArgs?: string[],
  ) => Promise<{ exitCode: number }>;
}>;

export type MobileMaestroScenarioContext = Readonly<{
  defaultFlowPath: string;
  serverUrlHost: string;
  serverUrlDevice: string;
  platform: 'android' | 'ios';
  runFlow: (
    flowPath: string,
    extraEnv?: NodeJS.ProcessEnv,
    extraArgs?: string[],
  ) => Promise<{ exitCode: number }>;
}>;

export type MobileMaestroRunResult = Readonly<{
  exitCode: number;
  runDir: string;
  manifestPath: string;
  debugOutputDir: string;
  server: StartedServerLike | null;
  metro: StartedDevClientMetroLike | null;
  ucxLoadedNativeRuntime: MobileUcxLoadedNativeRuntime | null;
  installedNativeAppIdentity: MobileInstalledNativeAppIdentity | null;
}>;

export type MobileInstalledNativeAppIdentity =
  | Readonly<{
      kind: 'android-base-apk';
      baseApkSha256: string;
      runtimeVersion: string | null;
    }>
  | Readonly<{
      kind: 'ios-app-bundle-file-set';
      appBundleFileSetSha256: string;
    }>;

type MobileUcxServedBundleIdentity = Readonly<{
  url: string;
  /** Immutable row revision compiled into the selected no-dev bundle. */
  revision: string;
  /** Exact bytes fetched from the row's Metro launch asset by the host. */
  contentDigest?: string;
}>;

type MobileUcxModuleProbe = Readonly<{
  flow: string;
  status: 'passed';
}>;

const MOBILE_LOADED_BUNDLE_REVISION_PROBE_FLOW =
  'suites/mobile-e2e/flows/_shared/loadedBundleRevisionProbe.yaml' as const;

export type MobileUcxLoadedNativeRuntimeSupport = Readonly<{
  /** Bytes fetched from Metro by the host; this is not device-loaded identity. */
  servedBundle?: MobileUcxServedBundleIdentity;
  /** App-owned evidence that the native module probe reached the selected app. */
  moduleProbe?: MobileUcxModuleProbe;
}>;

/**
 * A row becomes observed only when the selected device executes and reports
 * the immutable revision compiled into the row's served no-dev bundle. The
 * host-captured bundle digest remains a separate supporting byte identity.
 */
export type MobileUcxLoadedNativeRuntime =
  | Readonly<{
      kind: 'observed';
      fullMetroReload: true;
      fastRefresh: 'disabled_via_expo_no_dev';
      bundle: MobileUcxServedBundleIdentity;
      deviceReportedBundle: Readonly<{
        revision: string;
        probeFlow?: typeof MOBILE_LOADED_BUNDLE_REVISION_PROBE_FLOW;
      }>;
      moduleProbe: MobileUcxModuleProbe;
    }>
  | Readonly<{
      kind: 'blocked';
      code:
        | 'native_platform_required'
        | 'managed_metro_required'
        | 'fast_refresh_not_disabled'
        | 'metro_bundle_identity_unavailable'
        | 'module_probe_failed'
        | 'device_loaded_bundle_identity_unavailable';
      detail: string;
      wakeCondition?: string;
      support?: MobileUcxLoadedNativeRuntimeSupport;
    }>;

export type MobileMaestroDeps = Readonly<{
  startServerLight: (params: { testDir: string; extraEnv?: NodeJS.ProcessEnv }) => Promise<StartedServerLike>;
  startDevClientMetro: (params: {
    testDir: string;
    extraEnv?: NodeJS.ProcessEnv;
    port?: number;
    host?: string;
  }) => Promise<StartedDevClientMetroLike>;
  startCliTerminalConnect: (params: {
    testDir: string;
    cliHomeDir: string;
    serverUrl: string;
    webappUrl: string;
    env: NodeJS.ProcessEnv;
    waitForConnectUrlReady: boolean;
  }) => Promise<StartedCliTerminalConnectLike>;
  startTestDaemon: (params: {
    testDir: string;
    happyHomeDir: string;
    env: NodeJS.ProcessEnv;
    startupTimeoutMs?: number;
  }) => Promise<StartedDaemonLike>;
  runConnectedMachineScenario: (
    context: MobileConnectedMachineScenarioContext,
  ) => Promise<number>;
  runScenario: (context: MobileMaestroScenarioContext) => Promise<number>;
  runMaestro: (params: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    maestroBin: string;
    args: string[];
  }) => Promise<{ exitCode: number }>;
  isAppInstalled: (params: {
    env: NodeJS.ProcessEnv;
    platform: 'android' | 'ios';
    appId: string;
  }) => Promise<boolean>;
  adbReversePorts: (params: {
    env: NodeJS.ProcessEnv;
    platform: string;
    urls: string[];
  }) => Readonly<{ enabled: boolean; reversedPorts: number[] }>;
  primeAppLaunch: (params: {
    env: NodeJS.ProcessEnv;
    platform: 'android' | 'ios';
    appId: string;
  }) => Promise<void>;
  resolveAndroidDevClientRuntimeVersion: (params: {
    appId: string;
    env: NodeJS.ProcessEnv;
    outputDir: string;
  }) => string | null;
  resolveInstalledAndroidAppIdentity: (params: {
    appId: string;
    env: NodeJS.ProcessEnv;
    outputDir: string;
  }) => InstalledAndroidDevClientIdentity | null;
  resolveInstalledIosAppBundleIdentity: (params: {
    appId: string;
    deviceId: string;
    env: NodeJS.ProcessEnv;
  }) => InstalledIosSimulatorAppBundleIdentity | null;
  captureMetroBundleIdentity: (params: {
    platform: 'android' | 'ios';
    hostMetroUrl: string;
    deviceMetroUrl: string;
    revision: string;
  }) => Promise<MobileUcxServedBundleIdentity | null>;
  resolveMaestroBin: (env: NodeJS.ProcessEnv) => string;
  parseMaestroArgs: (argv: string[]) => {
    flows: string | null;
    appId: string | null;
    platform: string | null;
    serverUrl: string | null;
    skipAppInstallCheck: boolean;
    passThrough: string[];
  };
}>;

function maestroCommand(env: NodeJS.ProcessEnv): string {
  return (String(env.HAPPIER_E2E_MAESTRO_BIN ?? '').trim() || 'maestro');
}

function adbCommand(env: NodeJS.ProcessEnv): string {
  return (String(env.HAPPIER_E2E_ADB_BIN ?? '').trim() || 'adb');
}

function xcrunCommand(env: NodeJS.ProcessEnv): string {
  return (String(env.HAPPIER_E2E_XCRUN_BIN ?? '').trim() || 'xcrun');
}

function resolveMobileTargetDeviceId(
  env: NodeJS.ProcessEnv,
  platform: 'android' | 'ios' | null,
): string {
  const explicit = String(env.HAPPIER_E2E_MOBILE_DEVICE_ID ?? '').trim();
  if (explicit) return explicit;
  if (platform === 'android') {
    return String(env.HAPPIER_E2E_ANDROID_SERIAL ?? env.ANDROID_SERIAL ?? '').trim();
  }
  if (platform === 'ios') {
    return String(env.HAPPIER_E2E_IOS_SIMULATOR_UDID ?? '').trim();
  }
  return '';
}

function resolvePassThroughMobileTargetDeviceId(args: readonly string[]): string {
  for (let index = args.length - 1; index >= 0; index -= 1) {
    const arg = args[index] ?? '';
    if (arg.startsWith('--udid=') || arg.startsWith('--device=')) {
      return arg.slice(arg.indexOf('=') + 1).trim();
    }
    if (arg === '--udid' || arg === '--device') {
      return String(args[index + 1] ?? '').trim();
    }
  }
  return '';
}

export function resolveSelectedMobileTargetDeviceId(params: Readonly<{
  env: NodeJS.ProcessEnv;
  platform: 'android' | 'ios';
  args: readonly string[];
}>): string {
  const environmentDeviceId = resolveMobileTargetDeviceId(params.env, params.platform);
  const passThroughDeviceId = resolvePassThroughMobileTargetDeviceId(params.args);
  if (environmentDeviceId && passThroughDeviceId && environmentDeviceId !== passThroughDeviceId) {
    throw new Error(
      `Mobile e2e selected conflicting devices (${environmentDeviceId} vs ${passThroughDeviceId}).`,
    );
  }
  return environmentDeviceId || passThroughDeviceId;
}

export function projectSelectedMobileTargetDeviceEnv(params: Readonly<{
  env: NodeJS.ProcessEnv;
  platform: 'android' | 'ios' | null;
  deviceId: string;
}>): NodeJS.ProcessEnv {
  if (!params.deviceId || !params.platform) return params.env;
  return params.platform === 'android'
    ? {
        ...params.env,
        HAPPIER_E2E_MOBILE_DEVICE_ID: params.deviceId,
        HAPPIER_E2E_ANDROID_SERIAL: params.deviceId,
        ANDROID_SERIAL: params.deviceId,
      }
    : {
        ...params.env,
        HAPPIER_E2E_MOBILE_DEVICE_ID: params.deviceId,
        HAPPIER_E2E_IOS_SIMULATOR_UDID: params.deviceId,
      };
}

function resolveDefaultMobileDevClientAppId(
  env: NodeJS.ProcessEnv,
  platform: 'android' | 'ios' | null,
): string {
  const profile = String(
    env.HAPPIER_STACK_DEV_CLIENT_PROFILE ??
    env.HAPPIER_MOBILE_DEV_CLIENT_PROFILE ??
    '',
  ).trim();
  const identity = defaultDevClientIdentity({ profile });
  return platform === 'ios' ? identity.iosBundleId : identity.androidPackage;
}

function isTruthyEnv(value: unknown): boolean {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function extractUrlPort(url: string): number | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const port = Number(parsed.port);
    return Number.isFinite(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/$/, '');
}

function resolveVisibleHostPatternFromUrl(url: string): string {
  if (!url) return '';
  try {
    return escapeRegExp(new URL(url).host);
  } catch {
    return '';
  }
}

type ConnectedMachineMode = 'cli-terminal-daemon' | null;

const SENSITIVE_MAESTRO_ENV_KEYS = [
  'HAPPIER_E2E_RESTORE_KEY',
  'HAPPIER_E2E_TERMINAL_CONNECT_DEEP_LINK',
  'HAPPIER_E2E_PACKED_NOVEL_MANUAL_TOKEN',
  'HAPPIER_E2E_PACKED_NOVEL_ACCOUNT_SECRET',
  'HAPPIER_E2E_TRIAGE_GITHUB_VOICE_QA_GITHUB_TOKEN',
] as const;
const RESTORE_KEY_CHUNK_SIZE = 8;
const RESTORE_KEY_CHUNK_COUNT = 8;
const REDACTABLE_MAESTRO_ARTIFACT_EXTENSIONS = new Set(['.html', '.json', '.log', '.txt', '.yaml', '.yml']);
const MAX_REDACTABLE_MAESTRO_ARTIFACT_BYTES = 10 * 1024 * 1024;
const DEFAULT_MOBILE_APP_INSTALL_CHECK_ATTEMPTS = 3;
const DEFAULT_MOBILE_APP_INSTALL_CHECK_RETRY_DELAY_MS = 500;
const DEFAULT_MOBILE_APP_INSTALL_CHECK_TIMEOUT_MS = 15_000;
const ANDROID_LOGCAT_ARTIFACT = 'android-logcat.log';
const IOS_SIMULATOR_LOG_ARTIFACT = 'ios-simulator.log';
const DEFAULT_ANDROID_LOGCAT_STOP_TIMEOUT_MS = 2_000;
const DEFAULT_IOS_SIMULATOR_LOG_STOP_TIMEOUT_MS = 2_000;

type AndroidLogcatCapture = Readonly<{
  logPath: string;
  stop: () => Promise<void>;
}>;

function resolveConnectedMachineMode(env: NodeJS.ProcessEnv): ConnectedMachineMode {
  const mode = String(env.HAPPIER_E2E_MOBILE_CONNECTED_MACHINE_MODE ?? '').trim().toLowerCase();
  return mode === 'cli-terminal-daemon' ? 'cli-terminal-daemon' : null;
}

function resolveConnectedMachineBootstrapFlow(env: NodeJS.ProcessEnv): string {
  const configured = String(env.HAPPIER_E2E_MOBILE_CONNECTED_MACHINE_BOOTSTRAP_FLOW ?? '').trim();
  return configured || 'suites/mobile-e2e/flows/_bootstrap/connectedMachineTerminalAuth.yaml';
}

function getFileExtension(path: string): string {
  const basename = path.split('/').pop()?.split('\\').pop() ?? path;
  const index = basename.lastIndexOf('.');
  return index >= 0 ? basename.slice(index).toLowerCase() : '';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readPositiveInteger(value: unknown, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function shouldCaptureAndroidLogcat(env: NodeJS.ProcessEnv): boolean {
  const configured = env.HAPPIER_E2E_ANDROID_LOGCAT_CAPTURE;
  if (configured !== undefined) return isTruthyEnv(configured);
  return true;
}

function shouldCaptureIosSimulatorLog(env: NodeJS.ProcessEnv): boolean {
  const configured = env.HAPPIER_E2E_IOS_SIMULATOR_LOG_CAPTURE;
  if (configured !== undefined) return isTruthyEnv(configured);
  return true;
}

function startAndroidLogcatCapture(params: Readonly<{
  cwd: string;
  env: NodeJS.ProcessEnv;
  runDir: string;
}>): AndroidLogcatCapture {
  const logPath = resolvePath(params.runDir, ANDROID_LOGCAT_ARTIFACT);
  const serial = resolveMobileTargetDeviceId(params.env, 'android');
  const baseArgs = serial ? ['-s', serial] : [];
  const child = spawn(
    adbCommand(params.env),
    [...baseArgs, 'logcat', '-v', 'threadtime'],
    {
      cwd: params.cwd,
      env: params.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const logStream = createWriteStream(logPath, { flags: 'a' });
  child.stdout?.pipe(logStream, { end: false });
  child.stderr?.on('data', (chunk: Buffer | string) => {
    logStream.write(`[logcat-stderr] ${String(chunk)}`);
  });
  child.on('error', (error) => {
    logStream.write(`[logcat-error] ${error instanceof Error ? error.message : String(error)}\n`);
  });

  let stopped = false;
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => resolve());
    child.once('error', () => resolve());
  });

  return {
    logPath,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      if (!child.killed) {
        child.kill('SIGTERM');
      }
      const timeoutMs = readPositiveInteger(
        params.env.HAPPIER_E2E_ANDROID_LOGCAT_STOP_TIMEOUT_MS,
        DEFAULT_ANDROID_LOGCAT_STOP_TIMEOUT_MS,
      );
      await Promise.race([
        closed,
        sleep(timeoutMs),
      ]);
      await new Promise<void>((resolve) => {
        logStream.end(resolve);
      });
    },
  };
}

function startIosSimulatorLogCapture(params: Readonly<{
  cwd: string;
  env: NodeJS.ProcessEnv;
  runDir: string;
}>): AndroidLogcatCapture {
  const logPath = resolvePath(params.runDir, IOS_SIMULATOR_LOG_ARTIFACT);
  const simulator = resolveMobileTargetDeviceId(params.env, 'ios') || 'booted';
  const child = spawn(
    xcrunCommand(params.env),
    [
      'simctl',
      'spawn',
      simulator,
      'log',
      'stream',
      '--style',
      'compact',
      '--predicate',
      'eventMessage CONTAINS "[sync-perf]" OR eventMessage CONTAINS "ReactNativeJS"',
    ],
    {
      cwd: params.cwd,
      env: params.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const logStream = createWriteStream(logPath, { flags: 'a' });
  child.stdout?.pipe(logStream, { end: false });
  child.stderr?.on('data', (chunk: Buffer | string) => {
    logStream.write(`[ios-log-stderr] ${String(chunk)}`);
  });
  child.on('error', (error) => {
    logStream.write(`[ios-log-error] ${error instanceof Error ? error.message : String(error)}\n`);
  });

  let stopped = false;
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => resolve());
    child.once('error', () => resolve());
  });

  return {
    logPath,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      if (!child.killed) {
        child.kill('SIGTERM');
      }
      const timeoutMs = readPositiveInteger(
        params.env.HAPPIER_E2E_IOS_SIMULATOR_LOG_STOP_TIMEOUT_MS,
        DEFAULT_IOS_SIMULATOR_LOG_STOP_TIMEOUT_MS,
      );
      await Promise.race([
        closed,
        sleep(timeoutMs),
      ]);
      await new Promise<void>((resolve) => {
        logStream.end(resolve);
      });
    },
  };
}

function buildRestoreKeyChunkEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const restoreKey = String(env.HAPPIER_E2E_RESTORE_KEY ?? '').trim();
  if (!restoreKey) return {};
  return Object.fromEntries(
    Array.from({ length: RESTORE_KEY_CHUNK_COUNT }, (_, index) => {
      const chunkNumber = String(index + 1).padStart(2, '0');
      const start = index * RESTORE_KEY_CHUNK_SIZE;
      return [`HAPPIER_E2E_RESTORE_KEY_CHUNK_${chunkNumber}`, restoreKey.slice(start, start + RESTORE_KEY_CHUNK_SIZE)];
    }),
  );
}

function isRestoreKeyChunkEnvKey(key: string): boolean {
  return /^HAPPIER_E2E_RESTORE_KEY_CHUNK_\d+$/.test(key);
}

function deleteRestoreKeyChunkEnvEntries(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) {
    if (isRestoreKeyChunkEnvKey(key)) {
      delete env[key];
    }
  }
}

function collectSensitiveMaestroEnvEntries(env: NodeJS.ProcessEnv): ReadonlyArray<Readonly<{ key: string; value: string }>> {
  const staticEntries = SENSITIVE_MAESTRO_ENV_KEYS
    .map((key) => ({ key, value: String(env[key] ?? '').trim() }))
    .filter((entry) => entry.value.length > 0);
  const existingRestoreKeyChunkEntries = Object.entries(env)
    .filter(([key]) => isRestoreKeyChunkEnvKey(key))
    .map(([key, value]) => ({ key, value: String(value ?? '').trim() }))
    .filter((entry) => entry.value.length > 0);
  const restoreKeyChunkEntries = Object.entries(buildRestoreKeyChunkEnv(env))
    .map(([key, value]) => ({ key, value }))
    .filter((entry) => entry.value.length > 0);

  return [...staticEntries, ...existingRestoreKeyChunkEntries, ...restoreKeyChunkEntries];
}

function buildSensitiveMaestroEnvArgs(entries: ReadonlyArray<Readonly<{ key: string; value: string }>>): string[] {
  return entries
    .filter((entry) => entry.key !== 'HAPPIER_E2E_RESTORE_KEY')
    .flatMap((entry) => ['-e', `${entry.key}=${entry.value}`]);
}

function buildMaestroProcessEnv(baseEnv: NodeJS.ProcessEnv, extraEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = {
    ...baseEnv,
  };
  delete next.HAPPIER_E2E_RESTORE_KEY;
  deleteRestoreKeyChunkEnvEntries(next);
  Object.assign(next, buildRestoreKeyChunkEnv(baseEnv), extraEnv ?? {});
  delete next.HAPPIER_E2E_RESTORE_KEY;
  return next;
}

function buildNonSecretOrchestrationProcessEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv };
  delete next.HAPPIER_E2E_RESTORE_KEY;
  delete next.HAPPIER_E2E_TERMINAL_CONNECT_DEEP_LINK;
  deleteRestoreKeyChunkEnvEntries(next);
  return next;
}

export function redactSensitiveMaestroCommandArgsForLog(args: readonly string[], env: NodeJS.ProcessEnv): string[] {
  const entries = collectSensitiveMaestroEnvEntries(env);
  return args.map((arg) => {
    let redacted = arg;
    for (const entry of entries) {
      redacted = redacted.replace(new RegExp(escapeRegExp(entry.value), 'g'), `[redacted:${entry.key}]`);
    }
    return redacted;
  });
}

function redactSensitiveMaestroDebugArtifacts(
  rootDir: string,
  entries: ReadonlyArray<Readonly<{ key: string; value: string }>>,
): void {
  if (!rootDir || entries.length === 0 || !existsSync(rootDir)) return;
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let stat;
    try {
      stat = statSync(current);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      for (const child of readdirSync(current)) {
        stack.push(joinPath(current, child));
      }
      continue;
    }
    if (!stat.isFile()) continue;
    if (stat.size > MAX_REDACTABLE_MAESTRO_ARTIFACT_BYTES) continue;
    if (!REDACTABLE_MAESTRO_ARTIFACT_EXTENSIONS.has(getFileExtension(current))) continue;

    let text: string;
    try {
      text = readFileSync(current, 'utf8');
    } catch {
      continue;
    }

    let redacted = text;
    for (const entry of entries) {
      redacted = redacted.replace(new RegExp(escapeRegExp(entry.value), 'g'), `[redacted:${entry.key}]`);
    }
    if (redacted !== text) {
      writeFileSync(current, redacted, 'utf8');
    }
  }
}

function shouldWarmExpoDevClientBundle(params: Readonly<{
  env: NodeJS.ProcessEnv;
  platform: 'android' | 'ios' | null;
  hasWarmableMetro: boolean;
}>): boolean {
  if (!params.platform || !params.hasWarmableMetro) return false;
  const configured = params.env.HAPPIER_E2E_MOBILE_WARM_DEV_CLIENT_BUNDLE;
  if (configured !== undefined) return isTruthyEnv(configured);
  return params.platform === 'android';
}

function resolveWarmExpoDevClientBundleTimeoutMs(params: Readonly<{
  env: NodeJS.ProcessEnv;
  platform: 'android' | 'ios' | null;
}>): number {
  const explicit = Number.parseInt(params.env.HAPPIER_E2E_MOBILE_WARM_DEV_CLIENT_BUNDLE_TIMEOUT_MS ?? '', 10);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  return params.platform === 'android' ? 300_000 : 60_000;
}

function readExpoLaunchAssetUrl(manifest: unknown): string | null {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return null;
  }
  const launchAsset = (manifest as Readonly<Record<string, unknown>>).launchAsset;
  if (!launchAsset || typeof launchAsset !== 'object' || Array.isArray(launchAsset)) {
    return null;
  }
  const url = (launchAsset as Readonly<Record<string, unknown>>).url;
  return typeof url === 'string' && url.trim() ? url.trim() : null;
}

function deviceVisibleMetroAssetUrl(params: Readonly<{
  hostMetroUrl: string;
  deviceMetroUrl: string;
  launchAssetUrl: string;
}>): string {
  const hostBase = new URL(params.hostMetroUrl);
  const launchAsset = new URL(params.launchAssetUrl, hostBase);
  const deviceBase = new URL(params.deviceMetroUrl);
  launchAsset.protocol = deviceBase.protocol;
  launchAsset.host = deviceBase.host;
  return launchAsset.toString();
}

export function mobileBundleContainsCompiledRevision(
  bytes: Uint8Array,
  revision: string,
): boolean {
  return Buffer.from(bytes).includes(Buffer.from(revision, 'utf8'));
}

async function captureMetroBundleIdentity(params: Readonly<{
  platform: 'android' | 'ios';
  hostMetroUrl: string;
  deviceMetroUrl: string;
  revision: string;
}>): Promise<MobileUcxServedBundleIdentity | null> {
  const baseUrl = params.hostMetroUrl.replace(/\/$/, '');
  const manifestRes = await fetch(`${baseUrl}/?platform=${params.platform}`, {
    method: 'GET',
    signal: AbortSignal.timeout(120_000),
  });
  if (!manifestRes.ok) return null;

  const launchAssetUrl = readExpoLaunchAssetUrl(
    await manifestRes.json().catch(() => null),
  );
  if (!launchAssetUrl) return null;

  const hostBase = new URL(baseUrl);
  const hostBundleUrl = new URL(launchAssetUrl, hostBase);
  hostBundleUrl.protocol = hostBase.protocol;
  hostBundleUrl.host = hostBase.host;
  const bundleRes = await fetch(hostBundleUrl.toString(), {
    method: 'GET',
    signal: AbortSignal.timeout(300_000),
  });
  if (!bundleRes.ok) return null;

  const bytes = new Uint8Array(await bundleRes.arrayBuffer());
  // Tie the semantic row revision to the exact captured bytes. If Expo did
  // not compile the revision into this launch asset, the device cannot report
  // an identity for these bytes and this row must stay blocked.
  if (!mobileBundleContainsCompiledRevision(bytes, params.revision)) {
    return null;
  }
  return Object.freeze({
    url: deviceVisibleMetroAssetUrl({
      hostMetroUrl: baseUrl,
      deviceMetroUrl: params.deviceMetroUrl,
      launchAssetUrl,
    }),
    revision: params.revision,
    contentDigest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
  });
}

async function warmExpoDevClientBundle(params: Readonly<{
  platform: 'android' | 'ios';
  hostMetroUrl: string;
  metroStdoutPath?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}>): Promise<void> {
  const baseUrl = params.hostMetroUrl.replace(/\/$/, '');
  const manifestUrl = `${baseUrl}/?platform=${params.platform}`;
  const signal = params.signal ?? AbortSignal.timeout(params.timeoutMs);

  const manifestRes = await fetch(manifestUrl, {
    method: 'GET',
    signal,
  });
  if (!manifestRes.ok) {
    throw new Error(`Failed to warm Expo Dev Client bundle: manifest not ok (${manifestRes.status})`);
  }
  const manifest = await manifestRes.json().catch(() => null) as any;
  const launchAssetUrlRaw = manifest?.launchAsset?.url;
  if (typeof launchAssetUrlRaw !== 'string' || !launchAssetUrlRaw.trim()) return;

  const hostBase = new URL(baseUrl);
  const launchAssetUrl = new URL(launchAssetUrlRaw);
  launchAssetUrl.protocol = hostBase.protocol;
  launchAssetUrl.host = hostBase.host;

  const bundleRes = await fetch(launchAssetUrl.toString(), {
    method: 'GET',
    signal,
  });
  if (!bundleRes.ok) {
    throw new Error(`Failed to warm Expo Dev Client bundle: bundle not ok (${bundleRes.status})`);
  }

  try {
    if (params.metroStdoutPath) {
      await waitForMetroBundleLog({
        platform: params.platform,
        stdoutPath: params.metroStdoutPath,
        timeoutMs: params.timeoutMs,
        signal,
      });
    }
  } finally {
    await bundleRes.body?.cancel().catch(() => {});
  }
}

async function waitForMetroBundleLog(params: Readonly<{
  platform: 'android' | 'ios';
  stdoutPath: string;
  timeoutMs: number;
  signal?: AbortSignal;
}>): Promise<void> {
  const platformLabel = params.platform === 'android' ? 'Android' : 'iOS';
  const deadline = Date.now() + Math.max(1, params.timeoutMs);

  while (Date.now() < deadline) {
    if (params.signal?.aborted) {
      throw new Error('Aborted while waiting for Expo Dev Client bundle log');
    }

    try {
      const log = readFileSync(params.stdoutPath, 'utf8');
      if (log.includes(`${platformLabel} Bundled`)) return;
    } catch {
      // The log file may not exist until Metro writes its first line.
    }

    const remainingMs = Math.max(1, deadline - Date.now());
    await sleep(Math.min(250, remainingMs), undefined, { signal: params.signal });
  }

  throw new Error(`Timed out waiting for ${platformLabel} Expo Dev Client bundle log`);
}

async function withHardTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) return await promise;
  return await new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timeoutId);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

async function defaultIsAppInstalled(params: Readonly<{
  env: NodeJS.ProcessEnv;
  platform: 'android' | 'ios';
  appId: string;
}>): Promise<boolean> {
  const timeoutMs = readPositiveInteger(
    params.env.HAPPIER_E2E_MOBILE_APP_INSTALL_CHECK_TIMEOUT_MS,
    DEFAULT_MOBILE_APP_INSTALL_CHECK_TIMEOUT_MS,
  );
  if (params.platform === 'ios') {
    try {
      const simulator = resolveMobileTargetDeviceId(params.env, 'ios') || 'booted';
      const outcome = spawnSync(
        'xcrun',
        ['simctl', 'get_app_container', simulator, params.appId, 'app'],
        { stdio: 'ignore', timeout: timeoutMs, env: params.env },
      );
      return outcome.status === 0;
    } catch {
      return false;
    }
  }

  if (params.platform === 'android') {
    try {
      const serial = resolveMobileTargetDeviceId(params.env, 'android');
      const baseArgs = serial ? ['-s', serial] : [];
      const outcome = spawnSync(
        adbCommand(params.env),
        [...baseArgs, 'shell', 'pm', 'path', params.appId],
        { encoding: 'utf8', timeout: timeoutMs, env: params.env },
      );
      if (outcome.status !== 0) return false;
      const stdout = String((outcome.stdout ?? '')).trim();
      return stdout.includes('package:');
    } catch {
      return false;
    }
  }

  return true;
}

function runAdbReverseIfEnabled(params: Readonly<{
  env: NodeJS.ProcessEnv;
  platform: string;
  urls: string[];
}>): Readonly<{ enabled: boolean; reversedPorts: number[] }> {
  if (params.platform !== 'android') return { enabled: false, reversedPorts: [] };

  const deviceHostOverride = String(params.env.HAPPIER_E2E_MOBILE_DEVICE_HOST ?? '').trim();
  if (deviceHostOverride) return { enabled: false, reversedPorts: [] };

  // Default to `adb reverse` on Android for local reliability.
  //
  // Expo's dev server typically binds to localhost, which is not reachable from
  // the emulator via `10.0.2.2` unless the host is listening on all
  // interfaces. `adb reverse` avoids relying on host network configuration.
  //
  // Allow explicit opt-out with `HAPPIER_E2E_ANDROID_ADB_REVERSE=0`.
  const adbReverseSetting = params.env.HAPPIER_E2E_ANDROID_ADB_REVERSE;
  if (adbReverseSetting !== undefined && !isTruthyEnv(adbReverseSetting)) return { enabled: false, reversedPorts: [] };

  const serial = resolveMobileTargetDeviceId(params.env, 'android');
  const baseArgs = serial ? ['-s', serial] : [];

  const ports = new Set<number>();
  for (const url of params.urls) {
    const port = extractUrlPort(url);
    if (port) ports.add(port);
  }

  const reversedPorts: number[] = [];
  for (const port of ports) {
    try {
      const outcome = spawnSync(adbCommand(params.env), [...baseArgs, 'reverse', `tcp:${port}`, `tcp:${port}`], {
        stdio: 'ignore',
        timeout: 5000,
        env: params.env,
      });
      if (outcome.status === 0) reversedPorts.push(port);
    } catch {
      // Best-effort: keep going and fall back to non-reverse networking.
    }
  }

  return { enabled: reversedPorts.length > 0, reversedPorts };
}

const defaultDeps: Pick<MobileMaestroDeps, 'resolveMaestroBin' | 'parseMaestroArgs'> = {
  resolveMaestroBin: (env) => (String(env.HAPPIER_E2E_MAESTRO_BIN ?? '').trim() || 'maestro'),
  parseMaestroArgs: (argv) => defaultParseMaestroArgs(argv),
};

/** Appends bounded wrapper evidence to the incumbent runner manifest. */
export function appendMobileMaestroManifestEvidence(params: Readonly<{
  manifestPath: string;
  evidence: Readonly<Record<string, unknown>>;
}>): void {
  const manifest = JSON.parse(readFileSync(params.manifestPath, 'utf8')) as Record<string, unknown>;
  writeFileSync(
    params.manifestPath,
    `${JSON.stringify({ ...manifest, ...params.evidence }, null, 2)}\n`,
    'utf8',
  );
}

export async function runMobileMaestro(
  params: Readonly<{
    argv: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
  }>,
  deps: Partial<MobileMaestroDeps>,
): Promise<MobileMaestroRunResult> {
  const parseMaestroArgs = deps.parseMaestroArgs ?? defaultDeps.parseMaestroArgs;
  const parsed = parseMaestroArgs(params.argv);

  const flows = parsed.flows ? parsed.flows.trim() : 'suites/mobile-e2e/flows';
  const platform = parsed.platform ? parsed.platform.trim() : '';
  const mobilePlatform = platform === 'android' || platform === 'ios' ? platform : null;
  const appId =
    (parsed.appId ? parsed.appId.trim() : '') ||
    (String(params.env.HAPPIER_E2E_MOBILE_APP_ID ?? '').trim()) ||
    resolveDefaultMobileDevClientAppId(params.env, mobilePlatform);
  const mobileDeviceId = mobilePlatform
    ? resolveSelectedMobileTargetDeviceId({
        env: params.env,
        platform: mobilePlatform,
        args: parsed.passThrough ?? [],
      })
    : '';
  const skipAppInstallCheck =
    parsed.skipAppInstallCheck === true || isTruthyEnv(params.env.HAPPIER_E2E_SKIP_APP_INSTALL_CHECK ?? '0');
  const baseOrchestrationEnv = buildNonSecretOrchestrationProcessEnv(params.env);
  const orchestrationEnv = projectSelectedMobileTargetDeviceEnv({
    env: baseOrchestrationEnv,
    platform: mobilePlatform,
    deviceId: mobileDeviceId,
  });

  const isAppInstalled = deps.isAppInstalled ?? defaultIsAppInstalled;
  if (mobilePlatform && !skipAppInstallCheck) {
    const maxAttempts = readPositiveInteger(
      params.env.HAPPIER_E2E_MOBILE_APP_INSTALL_CHECK_ATTEMPTS,
      DEFAULT_MOBILE_APP_INSTALL_CHECK_ATTEMPTS,
    );
    const retryDelayMs = readPositiveInteger(
      params.env.HAPPIER_E2E_MOBILE_APP_INSTALL_CHECK_RETRY_DELAY_MS,
      DEFAULT_MOBILE_APP_INSTALL_CHECK_RETRY_DELAY_MS,
    );
    let installed = false;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      installed = await isAppInstalled({ env: orchestrationEnv, platform: mobilePlatform, appId });
      if (installed) break;
      if (attempt + 1 < maxAttempts) {
        await sleep(retryDelayMs);
      }
    }
    if (!installed) {
      throw new Error(
        `Mobile e2e cannot run: app "${appId}" is not installed on the target ${mobilePlatform} device/simulator. Install a development build first (see packages/tests/suites/mobile-e2e/README.md).`,
      );
    }
  }

  const run = createRunDirs({
    runLabel: 'mobile-maestro',
    logsDir: resolvePath(params.cwd, '.project', 'logs', 'e2e', 'mobile-maestro'),
  });

  const manifestPath = resolvePath(run.runDir, 'manifest.json');
  const debugOutputDir = resolvePath(run.runDir, 'maestro-debug');
  let androidLogcatCapture: AndroidLogcatCapture | null = null;
  let iosSimulatorLogCapture: AndroidLogcatCapture | null = null;

  let installedNativeAppIdentity: MobileInstalledNativeAppIdentity | null = null;
  if (mobilePlatform && isTruthyEnv(params.env.HAPPIER_E2E_ATTEST_INSTALLED_NATIVE_APP ?? '0')) {
    if (mobilePlatform === 'android') {
      const resolveIdentity = deps.resolveInstalledAndroidAppIdentity
        ?? resolveInstalledAndroidDevClientIdentity;
      const identity = resolveIdentity({
        appId,
        env: orchestrationEnv,
        outputDir: run.testDir('installed-native-app'),
      });
      if (identity) {
        installedNativeAppIdentity = Object.freeze({
          kind: 'android-base-apk',
          baseApkSha256: identity.baseApkSha256,
          runtimeVersion: identity.runtimeVersion,
        });
      }
    } else if (mobileDeviceId) {
      const resolveIdentity = deps.resolveInstalledIosAppBundleIdentity
        ?? resolveInstalledIosSimulatorAppBundleIdentity;
      const identity = resolveIdentity({
        appId,
        deviceId: mobileDeviceId,
        env: orchestrationEnv,
      });
      if (identity) {
        installedNativeAppIdentity = Object.freeze({
          kind: 'ios-app-bundle-file-set',
          appBundleFileSetSha256: identity.appBundleFileSetSha256,
        });
      }
    }
  }

  const manageMetro = isTruthyEnv(params.env.HAPPIER_E2E_MOBILE_MANAGE_METRO ?? '1');
  const ucxLoadedNativeIdentityRequested = isTruthyEnv(
    params.env.HAPPIER_E2E_UCX_NATIVE_LOADED_IDENTITY ?? '0',
  );
  const loadedNativeModuleProbeFlow =
    String(params.env.HAPPIER_E2E_NATIVE_MODULE_PROBE_FLOW ?? '').trim()
    || 'suites/mobile-e2e/flows/F10.nativeCryptoWorkerProbe.yaml';
  const explicitHostMetroUrl = String(params.env.HAPPIER_E2E_DEV_CLIENT_METRO_URL ?? '').trim();
  const ucxRowBundleRevision = ucxLoadedNativeIdentityRequested
    ? `mobile-row:${randomUUID()}`
    : null;
  const hostMetroUrlFromEnv = explicitHostMetroUrl || (manageMetro ? '' : 'http://127.0.0.1:8081');

  const explicitServerUrl =
    (parsed.serverUrl ? parsed.serverUrl.trim() : '') ||
    (String(params.env.HAPPIER_E2E_SERVER_URL ?? '').trim()) ||
    '';

  let server: StartedServerLike | null = null;
  let metro: StartedDevClientMetroLike | null = null;
  let androidDevClientRuntimeVersion: string | null = null;
  let metroNoDev = false;

  if (manageMetro && !explicitHostMetroUrl) {
    if (!deps.startDevClientMetro) {
      throw new Error('Missing startDevClientMetro dependency.');
    }
    const metroEnv: NodeJS.ProcessEnv = {
      ...orchestrationEnv,
    };
    metroEnv.HAPPIER_E2E_EXPO_CLEAR ??= '1';
    if (ucxLoadedNativeIdentityRequested) {
      // The loaded row opts into Expo's no-dev bundle mode. That disables the
      // Fast Refresh/HMR path before the full launch-URL reload and module
      // probe below; ordinary mobile/candidate runs remain unchanged.
      metroEnv.HAPPIER_E2E_EXPO_NO_DEV ??= '1';
      // Expo inlines EXPO_PUBLIC values into the JavaScript it serves. The app
      // probe reads this compiled fact from the bundle it actually executed;
      // it is never sourced from Maestro's runtime environment.
      metroEnv.EXPO_PUBLIC_HAPPIER_MOBILE_BUNDLE_REVISION = ucxRowBundleRevision!;
      // The probe screen is a /dev route; a no-dev bundle hides those unless this is set.
      metroEnv.EXPO_PUBLIC_DEBUG = '1';
    }
    metroNoDev = isTruthyEnv(metroEnv.HAPPIER_E2E_EXPO_NO_DEV);
    const shouldPinAndroidRuntime =
      platform === 'android' &&
      !String(metroEnv.HAPPIER_EXPO_RUNTIME_VERSION ?? '').trim() &&
      isTruthyEnv(params.env.HAPPIER_E2E_ANDROID_PIN_DEV_CLIENT_RUNTIME ?? '1');
    if (shouldPinAndroidRuntime) {
      const resolveAndroidDevClientRuntimeVersion =
        deps.resolveAndroidDevClientRuntimeVersion ?? resolveInstalledAndroidDevClientRuntimeVersion;
      androidDevClientRuntimeVersion = resolveAndroidDevClientRuntimeVersion({
        appId,
        env: orchestrationEnv,
        outputDir: run.testDir('android-dev-client-runtime'),
      });
      if (androidDevClientRuntimeVersion) {
        metroEnv.HAPPIER_EXPO_RUNTIME_VERSION = androidDevClientRuntimeVersion;
      }
    }
    const metroHost = String(params.env.HAPPIER_E2E_DEV_CLIENT_HOST ?? '').trim() || (platform === 'android' ? 'lan' : 'localhost');
    metro = await deps.startDevClientMetro({
      testDir: run.testDir('expo-metro'),
      extraEnv: metroEnv,
      host: metroHost,
      port: explicitHostMetroUrl ? extractUrlPort(hostMetroUrlFromEnv) ?? undefined : undefined,
    });
  }

  const hostMetroUrl = metro?.baseUrl
    ? metro.baseUrl.replace(/\/$/, '')
    : hostMetroUrlFromEnv || 'http://127.0.0.1:8081';
  if (explicitServerUrl) {
    server = { baseUrl: explicitServerUrl };
  } else {
    if (!deps.startServerLight) {
      throw new Error('Missing startServerLight dependency (required when serverUrl is not provided).');
    }
    const extraEnv: NodeJS.ProcessEnv = {
      ...orchestrationEnv,
    };
    // Prefer the Node `--import` start path to avoid relying on workspace-local `node_modules/.bin` layout.
    extraEnv.HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT ??= '1';
    extraEnv.HAPPY_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT ??= '1';
    server = await deps.startServerLight({
      testDir: run.testDir('server-light'),
      extraEnv,
    });
  }

  androidLogcatCapture = mobilePlatform === 'android' && shouldCaptureAndroidLogcat(params.env)
    ? startAndroidLogcatCapture({ cwd: params.cwd, env: orchestrationEnv, runDir: run.runDir })
    : null;
  iosSimulatorLogCapture = mobilePlatform === 'ios' && shouldCaptureIosSimulatorLog(params.env)
    ? startIosSimulatorLogCapture({ cwd: params.cwd, env: orchestrationEnv, runDir: run.runDir })
    : null;

  const adbReversePorts =
    deps.adbReversePorts
      ? deps.adbReversePorts
      : (reverseParams: Parameters<typeof runAdbReverseIfEnabled>[0]) => runAdbReverseIfEnabled(reverseParams);

  const adbReverse = adbReversePorts({
    env: orchestrationEnv,
    platform,
    urls: [server.baseUrl, hostMetroUrl].filter(Boolean),
  });

  const deviceServerUrlRaw = server.baseUrl && mobilePlatform
    ? resolveDeviceVisibleBaseUrl({ platform: mobilePlatform, baseUrl: server.baseUrl, env: params.env })
    : server.baseUrl;

  const deviceMetroUrlRaw = hostMetroUrl && mobilePlatform
    ? resolveDeviceVisibleBaseUrl({ platform: mobilePlatform, baseUrl: hostMetroUrl, env: params.env })
    : hostMetroUrl;

  const deviceServerUrl = (() => {
    if (platform !== 'android' || !adbReverse.enabled) return deviceServerUrlRaw;
    const port = deviceServerUrlRaw ? extractUrlPort(deviceServerUrlRaw) : null;
    if (!port || !adbReverse.reversedPorts.includes(port)) return deviceServerUrlRaw;
    try {
      const parsed = new URL(deviceServerUrlRaw);
      parsed.hostname = '127.0.0.1';
      parsed.port = String(port);
      return stripTrailingSlash(parsed.toString());
    } catch {
      return deviceServerUrlRaw;
    }
  })();

  const deviceMetroUrl = (() => {
    if (platform !== 'android' || !adbReverse.enabled) return deviceMetroUrlRaw;
    const port = deviceMetroUrlRaw ? extractUrlPort(deviceMetroUrlRaw) : null;
    if (!port || !adbReverse.reversedPorts.includes(port)) return deviceMetroUrlRaw;
    try {
      const parsed = new URL(deviceMetroUrlRaw);
      parsed.hostname = '127.0.0.1';
      parsed.port = String(port);
      return stripTrailingSlash(parsed.toString());
    } catch {
      return deviceMetroUrlRaw;
    }
  })();
  const deviceServerVisibleHostPattern = resolveVisibleHostPatternFromUrl(deviceServerUrl);

  const mobileAppScheme = resolveMobileAppScheme(params.env, { appId });
  const devClientScheme = mobilePlatform === 'ios' ? appId : mobileAppScheme;
  const devClientLaunchUrl = deviceMetroUrl
    ? resolveExpoDevClientDeepLink({
        env: params.env,
        metroUrl: deviceMetroUrl,
        scheme: devClientScheme,
      })
    : '';

  let ucxLoadedNativeRuntime: MobileUcxLoadedNativeRuntime | null = null;
  let ucxPendingBundleIdentity: MobileUcxServedBundleIdentity | null = null;
  if (ucxLoadedNativeIdentityRequested) {
    if (!mobilePlatform) {
      ucxLoadedNativeRuntime = Object.freeze({
        kind: 'blocked',
        code: 'native_platform_required',
        detail: 'UCX loaded native identity requires an explicit iOS or Android Maestro platform.',
      });
    } else if (!manageMetro || !metro) {
      ucxLoadedNativeRuntime = Object.freeze({
        kind: 'blocked',
        code: 'managed_metro_required',
        detail: 'UCX loaded native identity requires this runner to start the Metro server that the app reloads.',
      });
    } else if (!metroNoDev) {
      ucxLoadedNativeRuntime = Object.freeze({
        kind: 'blocked',
        code: 'fast_refresh_not_disabled',
        detail: 'UCX loaded native identity requires Expo --no-dev so Fast Refresh/HMR is disabled before the full reload.',
      });
    } else if (!deviceMetroUrl) {
      ucxLoadedNativeRuntime = Object.freeze({
        kind: 'blocked',
        code: 'metro_bundle_identity_unavailable',
        detail: 'The selected device-visible Metro URL was unavailable.',
      });
    } else {
      const capture = deps.captureMetroBundleIdentity ?? captureMetroBundleIdentity;
      try {
        ucxPendingBundleIdentity = await capture({
          platform: mobilePlatform,
          hostMetroUrl,
          deviceMetroUrl,
          revision: ucxRowBundleRevision!,
        });
      } catch {
        ucxPendingBundleIdentity = null;
      }
      if (!ucxPendingBundleIdentity) {
        ucxLoadedNativeRuntime = Object.freeze({
          kind: 'blocked',
          code: 'metro_bundle_identity_unavailable',
          detail: 'Metro did not yield an exact served bundle URL and revision for the selected native row.',
        });
      }
    }
  }

  const maestroBin = deps.resolveMaestroBin
    ? deps.resolveMaestroBin(params.env)
    : defaultDeps.resolveMaestroBin(params.env);

  const hasWarmableMetro = Boolean(hostMetroUrl && (metro || explicitHostMetroUrl));
  const warmBundleEnabled = shouldWarmExpoDevClientBundle({
    env: params.env,
    platform: mobilePlatform,
    hasWarmableMetro,
  });
  if (warmBundleEnabled && mobilePlatform) {
    // eslint-disable-next-line no-console
    console.log(`[tests] warming Expo Dev Client bundle (${mobilePlatform})`);
    const warmTimeoutMs = resolveWarmExpoDevClientBundleTimeoutMs({
      env: params.env,
      platform: mobilePlatform,
    });
    const abortController = new AbortController();
    const hardTimeoutMs = Math.max(50, warmTimeoutMs + 50);
    const hardTimeoutId = setTimeout(() => abortController.abort(), warmTimeoutMs);
    try {
      await withHardTimeout(
        warmExpoDevClientBundle({
          platform: mobilePlatform,
          hostMetroUrl,
          metroStdoutPath: metro?.stdoutPath,
          timeoutMs: warmTimeoutMs,
          signal: abortController.signal,
        }),
        hardTimeoutMs,
      );
    } catch (err) {
      // Best-effort optimization only: warming reduces Dev Client flake from first-load
      // bundling delays, but failures should not prevent the actual Maestro run.
      // eslint-disable-next-line no-console
      console.warn(
        `[tests] warm Expo Dev Client bundle failed (${mobilePlatform}): ${String((err as any)?.message ?? err)}`,
      );
    } finally {
      clearTimeout(hardTimeoutId);
    }
  }

  const primeAppLaunch = deps.primeAppLaunch ?? defaultPrimePlatformAppLaunch;
  if (
    !skipAppInstallCheck
    && mobilePlatform === 'android'
    && isTruthyEnv(params.env.HAPPIER_E2E_ANDROID_PRIME_APP_LAUNCH ?? '1')
  ) {
    await primeAppLaunch({
      env: orchestrationEnv,
      platform: mobilePlatform,
      appId,
    });
  }

  const connectedMachineMode = resolveConnectedMachineMode(params.env);

  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        tool: 'maestro',
        runId: run.runId,
        startedAt: new Date().toISOString(),
        flows,
        appId,
        platform: platform || null,
        deviceId: mobileDeviceId || null,
        serverUrlHost: server?.baseUrl ?? null,
        serverUrlDevice: deviceServerUrl ?? null,
        metroUrlHost: hostMetroUrl ?? null,
        metroUrlDevice: deviceMetroUrl ?? null,
        devClientLaunchUrl: devClientLaunchUrl || null,
        connectedMachineMode,
        installedNativeAppIdentity,
        passThrough: parsed.passThrough ?? [],
        artifacts: {
          ...(androidLogcatCapture ? { androidLogcat: ANDROID_LOGCAT_ARTIFACT } : {}),
          ...(iosSimulatorLogCapture ? { iosSimulatorLog: IOS_SIMULATOR_LOG_ARTIFACT } : {}),
          syncPerformanceLogs: [
            ...(androidLogcatCapture ? [ANDROID_LOGCAT_ARTIFACT] : []),
            ...(iosSimulatorLogCapture ? [IOS_SIMULATOR_LOG_ARTIFACT] : []),
            ...(metro ? [
              'expo-metro/ui.dev-client.metro.stdout.log',
              'expo-metro/ui.dev-client.metro.stderr.log',
            ] : []),
          ],
        },
        env: {
          APP_ENV: params.env.APP_ENV ?? null,
          mobileAppScheme,
          devClientScheme,
          androidAdbReverse: adbReverse.enabled,
          androidAdbReversePorts: adbReverse.reversedPorts,
          androidDevClientRuntimeVersion: androidDevClientRuntimeVersion ?? null,
          manageMetro: manageMetro,
        },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  if (!deps.runMaestro) {
    throw new Error('Missing runMaestro dependency.');
  }

  const buildMaestroEnv = (extraEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
    ...buildMaestroProcessEnv(params.env, extraEnv),
    // Disable analytics prompts for deterministic local runs.
    MAESTRO_CLI_NO_ANALYTICS: String(params.env.MAESTRO_CLI_NO_ANALYTICS ?? '1'),
    ...(deviceServerUrl ? { HAPPIER_E2E_SERVER_URL: deviceServerUrl } : {}),
    ...(deviceServerVisibleHostPattern ? { HAPPIER_E2E_SERVER_VISIBLE_HOST_PATTERN: deviceServerVisibleHostPattern } : {}),
    ...(server?.baseUrl ? { HAPPIER_E2E_SERVER_URL_HOST: server.baseUrl } : {}),
    ...(platform ? { HAPPIER_E2E_MOBILE_PLATFORM: platform } : {}),
    ...(devClientLaunchUrl ? { HAPPIER_E2E_DEV_CLIENT_LAUNCH_URL: devClientLaunchUrl } : {}),
    HAPPIER_E2E_MOBILE_APP_SCHEME: mobileAppScheme,
    HAPPIER_E2E_MOBILE_APP_ID: appId,
  });

  const baseSensitiveMaestroEnvEntries = collectSensitiveMaestroEnvEntries(params.env);
  let runtimeLogSensitiveMaestroEnvEntries = baseSensitiveMaestroEnvEntries;
  const passThroughTargetsDevice = (parsed.passThrough ?? []).some((arg) => (
    arg === '--udid'
    || arg === '--device'
    || arg.startsWith('--udid=')
    || arg.startsWith('--device=')
  ));

  const buildMaestroArgs = (
    flowPath: string,
    sensitiveMaestroEnvEntries: ReadonlyArray<Readonly<{ key: string; value: string }>>,
    extraArgs?: string[],
  ): string[] => [
    ...(platform ? ['-p', platform] : []),
    'test',
    flowPath,
    ...(mobileDeviceId && !passThroughTargetsDevice ? [`--udid=${mobileDeviceId}`] : []),
    '--debug-output',
    debugOutputDir,
    '-e',
    `HAPPIER_E2E_MOBILE_APP_ID=${appId}`,
    ...(deviceServerUrl ? ['-e', `HAPPIER_E2E_SERVER_URL=${deviceServerUrl}`] : []),
    ...(deviceServerVisibleHostPattern ? ['-e', `HAPPIER_E2E_SERVER_VISIBLE_HOST_PATTERN=${deviceServerVisibleHostPattern}`] : []),
    ...(server?.baseUrl ? ['-e', `HAPPIER_E2E_SERVER_URL_HOST=${server.baseUrl}`] : []),
    ...(platform ? ['-e', `HAPPIER_E2E_MOBILE_PLATFORM=${platform}`] : []),
    '-e',
    `HAPPIER_E2E_MOBILE_APP_SCHEME=${mobileAppScheme}`,
    ...(deviceMetroUrl ? ['-e', `HAPPIER_E2E_DEV_CLIENT_METRO_URL=${deviceMetroUrl}`] : []),
    ...(devClientLaunchUrl ? ['-e', `HAPPIER_E2E_DEV_CLIENT_LAUNCH_URL=${devClientLaunchUrl}`] : []),
    ...buildSensitiveMaestroEnvArgs(sensitiveMaestroEnvEntries),
    ...(extraArgs ?? []),
    ...(parsed.passThrough ?? []),
  ];

  const runMaestroFlow = async (flowPath: string, extraEnv?: NodeJS.ProcessEnv, extraArgs?: string[]) => {
    const maestroEnv = buildMaestroEnv(extraEnv);
    const sensitiveMaestroEnvEntries = collectSensitiveMaestroEnvEntries({ ...params.env, ...(extraEnv ?? {}) });
    runtimeLogSensitiveMaestroEnvEntries = [
      ...runtimeLogSensitiveMaestroEnvEntries,
      ...sensitiveMaestroEnvEntries,
    ];
    try {
      return await deps.runMaestro!({
        cwd: params.cwd,
        env: maestroEnv,
        maestroBin: maestroBin || maestroCommand(params.env),
        args: buildMaestroArgs(flowPath, sensitiveMaestroEnvEntries, extraArgs),
      });
    } finally {
      redactSensitiveMaestroDebugArtifacts(debugOutputDir, sensitiveMaestroEnvEntries);
    }
  };

  let exitCode = 1;
  let startedCliTerminalConnect: StartedCliTerminalConnectLike | null = null;
  let startedDaemon: StartedDaemonLike | null = null;
  try {
    if (ucxPendingBundleIdentity) {
      let moduleProbeExitCode = 1;
      try {
        const moduleProbe = await runMaestroFlow(
          loadedNativeModuleProbeFlow,
        );
        moduleProbeExitCode = moduleProbe.exitCode;
      } catch {
        moduleProbeExitCode = 1;
      }
      const moduleProbe = Object.freeze({
        flow: loadedNativeModuleProbeFlow,
        status: 'passed' as const,
      });
      let loadedRevisionProbeExitCode = 1;
      if (moduleProbeExitCode === 0) {
        try {
          const loadedRevisionProbe = await runMaestroFlow(
            MOBILE_LOADED_BUNDLE_REVISION_PROBE_FLOW,
            {
              HAPPIER_E2E_EXPECTED_LOADED_BUNDLE_REVISION: ucxPendingBundleIdentity.revision,
            },
          );
          loadedRevisionProbeExitCode = loadedRevisionProbe.exitCode;
        } catch {
          loadedRevisionProbeExitCode = 1;
        }
      }
      ucxLoadedNativeRuntime = moduleProbeExitCode !== 0
        ? Object.freeze({
            kind: 'blocked' as const,
            code: 'module_probe_failed' as const,
            detail: 'The full Metro reload did not reach the app-owned native module probe.',
          })
        : loadedRevisionProbeExitCode === 0
          ? Object.freeze({
            kind: 'observed' as const,
            fullMetroReload: true as const,
            fastRefresh: 'disabled_via_expo_no_dev' as const,
            bundle: ucxPendingBundleIdentity,
            deviceReportedBundle: Object.freeze({
              revision: ucxPendingBundleIdentity.revision,
              probeFlow: MOBILE_LOADED_BUNDLE_REVISION_PROBE_FLOW,
            }),
            moduleProbe,
          })
          : Object.freeze({
              kind: 'blocked' as const,
              code: 'device_loaded_bundle_identity_unavailable' as const,
              detail: 'The fixed app-owned probe did not report the immutable revision compiled into the selected no-dev bundle.',
              support: Object.freeze({
                servedBundle: ucxPendingBundleIdentity,
                moduleProbe,
              }),
            });
    }
    if (connectedMachineMode === 'cli-terminal-daemon') {
      if (!deps.startCliTerminalConnect) {
        throw new Error('Missing startCliTerminalConnect dependency.');
      }
      if (!deps.startTestDaemon) {
        throw new Error('Missing startTestDaemon dependency.');
      }

      const cliHomeDir = run.testDir('cli-home');
      mkdirSync(cliHomeDir, { recursive: true });

      startedCliTerminalConnect = await deps.startCliTerminalConnect({
        testDir: run.testDir('cli-terminal-connect'),
        cliHomeDir,
        serverUrl: server.baseUrl,
        webappUrl: server.baseUrl,
        env: orchestrationEnv,
        // Mobile authentication consumes the emitted deep link directly. The
        // API-only server-light harness intentionally does not host this web page.
        waitForConnectUrlReady: false,
      });

      const terminalConnectDeepLink = resolveTerminalConnectDeepLink(startedCliTerminalConnect.connectUrl, {
        env: params.env,
        serverUrl: deviceServerUrl,
      });
      if (!terminalConnectDeepLink) {
        throw new Error('Failed to build terminal connect deep link from terminal connect URL');
      }

      const bootstrapFlow = resolveConnectedMachineBootstrapFlow(params.env);
      const bootstrapResult = await runMaestroFlow(
        bootstrapFlow,
        { HAPPIER_E2E_TERMINAL_CONNECT_DEEP_LINK: terminalConnectDeepLink },
      );
      if (bootstrapResult.exitCode !== 0) {
        exitCode = bootstrapResult.exitCode;
      } else {
        await startedCliTerminalConnect.waitForSuccess();
        startedDaemon = await deps.startTestDaemon({
          testDir: run.testDir('daemon'),
          happyHomeDir: cliHomeDir,
          env: {
            ...orchestrationEnv,
            HAPPIER_SERVER_URL: server.baseUrl,
            HAPPIER_WEBAPP_URL: server.baseUrl,
          },
        });
        if (deps.runConnectedMachineScenario) {
          exitCode = await deps.runConnectedMachineScenario({
            defaultFlowPath: flows,
            cliHomeDir,
            serverUrlHost: server.baseUrl,
            serverUrlDevice: deviceServerUrl,
            platform: mobilePlatform,
            runFlow: async (flowPath, extraEnv, extraArgs) => await runMaestroFlow(
              flowPath,
              {
                HAPPIER_E2E_TERMINAL_CONNECT_DEEP_LINK: terminalConnectDeepLink,
                ...(extraEnv ?? {}),
              },
              extraArgs,
            ),
          });
        } else {
          const result = await runMaestroFlow(
            flows,
            { HAPPIER_E2E_TERMINAL_CONNECT_DEEP_LINK: terminalConnectDeepLink },
          );
          exitCode = result.exitCode;
        }
      }
    } else if (deps.runScenario && mobilePlatform) {
      exitCode = await deps.runScenario({
        defaultFlowPath: flows,
        serverUrlHost: server.baseUrl,
        serverUrlDevice: deviceServerUrl,
        platform: mobilePlatform,
        runFlow: runMaestroFlow,
      });
    } else {
      const result = await runMaestroFlow(flows);
      exitCode = result.exitCode;
    }
  } finally {
    if (startedDaemon?.stop) {
      await startedDaemon.stop();
    }
    if (startedCliTerminalConnect?.stop) {
      await startedCliTerminalConnect.stop();
    }
    if (androidLogcatCapture) {
      await androidLogcatCapture.stop();
      redactSensitiveMaestroDebugArtifacts(androidLogcatCapture.logPath, runtimeLogSensitiveMaestroEnvEntries);
    }
    if (iosSimulatorLogCapture) {
      await iosSimulatorLogCapture.stop();
      redactSensitiveMaestroDebugArtifacts(iosSimulatorLogCapture.logPath, runtimeLogSensitiveMaestroEnvEntries);
    }
    if (server?.stop) {
      await server.stop();
    }
    if (metro?.stop) {
      await metro.stop();
    }
  }

  // The incumbent run manifest is the evidence record for this runner. Append
  // the final canonical identity result only after the device probe settles;
  // wrappers and candidate attestations consume this fact rather than creating
  // another loaded-runtime owner.
  const completedManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  writeFileSync(
    manifestPath,
    `${JSON.stringify({
      ...completedManifest,
      loadedNativeRuntime: ucxLoadedNativeRuntime,
    }, null, 2)}\n`,
    'utf8',
  );

  return {
    exitCode,
    runDir: run.runDir,
    manifestPath,
    debugOutputDir,
    server,
    metro,
    ucxLoadedNativeRuntime,
    installedNativeAppIdentity,
  };
}
