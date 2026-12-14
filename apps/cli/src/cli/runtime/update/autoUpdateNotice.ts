import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { parseRuntimeContextPrefixArgs } from '@/utils/env/runtimeContextArgv';

import {
  acquireSingleFlightLock,
  CLI_UPDATE_CHECK_INTERVAL_MS,
  CLI_UPDATE_CHECK_LOCK_TTL_MS,
  compareVersions,
  doesVersionMatchReleaseRing,
  formatUpdateNotice,
  readUpdateCache,
  resolveCliUpdateCachePath,
  resolveCliUpdateCheckLockPath,
  shouldNotifyUpdate,
  spawnDetachedNode,
  writeUpdateCache,
} from '@happier-dev/cli-common/update';
import { resolveManagedCliToolNameForRing } from '@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel';
import {
  resolvePublicReleaseRingLabelForId,
  type PublicReleaseRingId,
} from '@happier-dev/release-runtime/releaseRings';

const DEFAULT_INTERVAL_MS = CLI_UPDATE_CHECK_INTERVAL_MS;
const DEFAULT_CHECK_LOCK_TTL_MS = CLI_UPDATE_CHECK_LOCK_TTL_MS;

function envNumber(env: NodeJS.ProcessEnv, key: string): number | null {
  const raw = String(env[key] ?? '').trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function updateChecksEnabled(env: NodeJS.ProcessEnv): boolean {
  return String(env.HAPPIER_CLI_UPDATE_CHECK ?? '1').trim() !== '0';
}

export function resolveSelfChannelArgs(ring: PublicReleaseRingId): string[] {
  if (ring === 'preview') return ['--preview'];
  if (ring === 'publicdev') return ['--dev'];
  if (ring === 'alpha') return ['--channel=alpha'];
  return [];
}

function resolveUpdateCommand(ring: PublicReleaseRingId): string {
  return `${resolveManagedCliToolNameForRing(ring)} self update`;
}

const LONG_FLAGS_WITH_VALUE = new Set([
  '--config',
  '--server',
  '--server-url',
  '--local-server-url',
  '--webapp-url',
]);

function getCmdFromArgv(argv: string[]): string {
  argv = parseRuntimeContextPrefixArgs(argv).args;
  // Heuristic: treat leading "--flag value" pairs as global options so we can
  // reliably identify the command for update-notice suppression (e.g. `self`).
  let skipNext = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (!token) continue;
    if (token.startsWith('--')) {
      // Handle "--flag=value" as a single token.
      if (!token.includes('=') && LONG_FLAGS_WITH_VALUE.has(token)) skipNext = true;
      continue;
    }
    if (token.startsWith('-')) {
      // Handle "-f value" pairs as global options.
      // We intentionally avoid trying to parse combined flags (e.g. "-abc").
      if (/^-[A-Za-z]$/.test(token)) {
        const next = argv[i + 1];
        if (typeof next === 'string' && next.length > 0 && !next.startsWith('-')) {
          skipNext = true;
        }
      }
      continue;
    }
    return token;
  }
  return 'help';
}

function isVersionInvocation(argv: string[]): boolean {
  return argv.includes('--version') || argv.includes('-v');
}

function resolveUpdateCheckEntrypoint(cliRootDir: string): string {
  const normalizedRoot = String(cliRootDir ?? '').trim();
  const packageDistEntrypoint = join(normalizedRoot, 'package-dist', 'index.mjs');
  if (existsSync(packageDistEntrypoint)) {
    return packageDistEntrypoint;
  }
  return join(normalizedRoot, 'dist', 'index.mjs');
}

export function maybeAutoUpdateNotice(params: Readonly<{
  argv: string[];
  isTTY: boolean;
  homeDir: string;
  cliRootDir: string;
  env: NodeJS.ProcessEnv;
  publicReleaseRing?: PublicReleaseRingId;
  nowMs?: number;
  notifyIntervalMs?: number;
  checkIntervalMs?: number;
  spawnDetached?: (args: { script: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) => unknown;
}>): void {
  const env = params.env;
  if (!updateChecksEnabled(env)) return;
  if (!params.isTTY) return;
  if (String(env.HAPPIER_CLI_UPDATE_CHECK_SPAWNED ?? '').trim() === '1') return;
  if (isVersionInvocation(params.argv)) return;

  const cmd = getCmdFromArgv(params.argv);
  const now = params.nowMs ?? Date.now();
  const publicReleaseRing = params.publicReleaseRing ?? 'stable';

  const cachePath = resolveCliUpdateCachePath({
    happierHomeDir: params.homeDir,
    channelLabel: resolvePublicReleaseRingLabelForId(publicReleaseRing),
  });
  const cached = readUpdateCache(cachePath);
  const checkedAt = typeof cached?.checkedAt === 'number' ? cached.checkedAt : 0;

  const checkInterval =
    params.checkIntervalMs ??
    envNumber(env, 'HAPPIER_CLI_UPDATE_CHECK_INTERVAL_MS') ??
    DEFAULT_INTERVAL_MS;
  const notifyInterval =
    params.notifyIntervalMs ??
    envNumber(env, 'HAPPIER_CLI_UPDATE_NOTIFY_INTERVAL_MS') ??
    DEFAULT_INTERVAL_MS;

  const shouldCheck = !checkedAt || (Number.isFinite(checkInterval) && now - checkedAt > checkInterval);

  const latest = typeof cached?.latest === 'string' ? cached.latest : null;
  const current = typeof cached?.current === 'string' ? cached.current : null;
  const effectiveCurrent = current
    ?? (typeof cached?.runtimeVersion === 'string' ? cached.runtimeVersion : null)
    ?? (typeof cached?.invokerVersion === 'string' ? cached.invokerVersion : null);
  const candidateIsNewer = !latest || !effectiveCurrent || compareVersions(latest, effectiveCurrent) > 0;
  const updateAvailable = Boolean(cached?.updateAvailable) && candidateIsNewer;
  const notifiedAt = typeof cached?.notifiedAt === 'number' ? cached.notifiedAt : null;
  const candidateMatchesChannel = !latest || doesVersionMatchReleaseRing(latest, publicReleaseRing);

  const shouldNotify = shouldNotifyUpdate({
    isTTY: params.isTTY,
    cmd,
    updateAvailable: updateAvailable && candidateMatchesChannel,
    latest,
    notifiedAt,
    notifyIntervalMs: notifyInterval,
    nowMs: now,
  });

  if (shouldNotify && cached) {
    const from = current || cached.runtimeVersion || cached.invokerVersion || 'current';
    const msg = formatUpdateNotice({
      toolName: resolveManagedCliToolNameForRing(publicReleaseRing),
      from,
      to: latest ?? 'latest',
      updateCommand: resolveUpdateCommand(publicReleaseRing),
    });
    console.error(msg);
    writeUpdateCache(cachePath, { ...cached, notifiedAt: now });
  }

  if (!shouldCheck) return;
  maybeRefreshCliUpdateCacheInBackground({
    homeDir: params.homeDir,
    cliRootDir: params.cliRootDir,
    env,
    publicReleaseRing,
    nowMs: now,
    checkIntervalMs: checkInterval,
    ...(params.spawnDetached ? { spawnDetached: params.spawnDetached } : {}),
  });
}

/**
 * Starts the one background `self check --quiet` for the ring when its cached check is stale, under
 * the per-ring single-flight lock (plan R13 S-1). Used by the terminal notice and by doctor repair;
 * never writes the cache itself (`self check` is its only writer) and never throws.
 */
export function maybeRefreshCliUpdateCacheInBackground(params: Readonly<{
  homeDir: string;
  cliRootDir: string;
  env: NodeJS.ProcessEnv;
  publicReleaseRing: PublicReleaseRingId;
  nowMs?: number;
  checkIntervalMs?: number;
  spawnDetached?: (args: { script: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) => unknown;
}>): void {
  const env = params.env;
  if (!updateChecksEnabled(env)) return;
  if (String(env.HAPPIER_CLI_UPDATE_CHECK_SPAWNED ?? '').trim() === '1') return;
  const now = params.nowMs ?? Date.now();
  const channelLabel = resolvePublicReleaseRingLabelForId(params.publicReleaseRing);
  const cached = readUpdateCache(resolveCliUpdateCachePath({ happierHomeDir: params.homeDir, channelLabel }));
  const checkedAt = typeof cached?.checkedAt === 'number' ? cached.checkedAt : 0;
  const checkInterval =
    params.checkIntervalMs ??
    envNumber(env, 'HAPPIER_CLI_UPDATE_CHECK_INTERVAL_MS') ??
    DEFAULT_INTERVAL_MS;
  const shouldCheck = !checkedAt || (Number.isFinite(checkInterval) && now - checkedAt > checkInterval);
  if (!shouldCheck) return;

  const entry = resolveUpdateCheckEntrypoint(params.cliRootDir);
  const spawnImpl = params.spawnDetached ?? spawnDetachedNode;
  const lockTtlMs = envNumber(env, 'HAPPIER_CLI_UPDATE_CHECK_LOCK_TTL_MS') ?? DEFAULT_CHECK_LOCK_TTL_MS;
  const lockPath = resolveCliUpdateCheckLockPath({ happierHomeDir: params.homeDir, channelLabel });
  if (!acquireSingleFlightLock({ lockPath, nowMs: now, ttlMs: lockTtlMs, pid: process.pid })) return;
  try {
    spawnImpl({
      script: entry,
      args: ['self', 'check', '--quiet', ...resolveSelfChannelArgs(params.publicReleaseRing)],
      cwd: params.cliRootDir,
      env: { ...env, HAPPIER_CLI_UPDATE_CHECK_SPAWNED: '1' },
    });
  } catch {
    // Best-effort: update checks must never crash the CLI.
  }
}
