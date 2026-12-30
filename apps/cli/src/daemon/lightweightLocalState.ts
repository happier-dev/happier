/**
 * Zero-Zod, zero-AJV, zero-protocol local state & active-server context reader for hot CLI
 * control and status paths (`daemon status`, `daemon status --json`, `daemon stop`, `auth status`).
 *
 * Returns `null` / `{ ok: false }` whenever an organization policy, home connection
 * descriptor, saved profile observation, Windows service check, complex URL override,
 * or unexpected file shape is encountered so callers seamlessly fall back to the full
 * configuration/persistence owners.
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readCliProcessReleaseRing } from '@/cli/runtime/publicReleaseChannel';
import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { resolveCliHomeStoragePaths } from '@/configuration/homeStoragePaths';
import { resolveCliHappyHomeDirForLightweightRead } from '@/configuration/resolveCliHappyHomeDir';
import { CANONICAL_DAEMON_STATE_BASENAME, resolveDaemonStateCandidatePaths } from '@/daemon/ownership/daemonOwnershipPaths';
import type { DaemonLocallyPersistedState } from '@/persistence';

const SERVER_ID_SAFE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const ALPHA_API_URL = 'https://api-alpha.happier.dev';
const ALPHA_WEBAPP_URL = 'https://alpha.happier.dev';

export type LightweightActiveServerContext = Readonly<{
  happyHomeDir: string;
  publicReleaseRing: PublicReleaseRingId;
  serversDir: string;
  settingsFile: string;
  activeServerId: string;
  activeServerDir: string;
  serverUrl: string;
  apiServerUrl: string;
  publicServerUrl: string;
  webappUrl: string;
  daemonStateFile: string;
  daemonLockFile: string;
  privateKeyFile: string;
  legacyPrivateKeyFile: string;
  rawSettings: Record<string, unknown> | null;
}>;

export type LightweightMachineRegistration = Readonly<{
  machineId: string | null;
  machineRegistrationState: 'no-local-id' | 'local-only' | 'server-confirmed';
  machineRegistered: boolean;
}>;

export function isServerIdFilesystemSafeLightweight(raw: string): boolean {
  const value = String(raw ?? '').trim();
  if (!value || value === '.' || value === '..') return false;
  if (value.includes('/') || value.includes('\\')) return false;
  return SERVER_ID_SAFE_RE.test(value);
}

function sanitizeServerIdLightweight(raw: string, fallback = 'cloud'): string {
  const value = String(raw ?? '').trim();
  if (isServerIdFilesystemSafeLightweight(value)) return value;
  return String(fallback ?? '').trim() || 'cloud';
}

function normalizeUrl(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\/+$/u, '');
}

function hasInstalledOrganizationPolicySourceSync(): boolean {
  if (process.platform === 'linux') {
    return existsSync('/etc/happier/policy.json');
  }
  if (process.platform === 'darwin') {
    return existsSync('/Library/Application Support/Happier/policy.json')
      || existsSync('/Library/Managed Preferences/dev.happier.happier.plist');
  }
  return true;
}

function resolveDefaultWebappUrlLightweight(serverUrl: string): string {
  const normalized = normalizeUrl(serverUrl);
  if (!normalized) return '';
  if (normalized === ALPHA_API_URL) return ALPHA_WEBAPP_URL;
  try {
    return new URL(normalized).origin;
  } catch {
    return normalized;
  }
}

export function resolveLightweightActiveServerContext(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): LightweightActiveServerContext | null {
  try {
    if (hasInstalledOrganizationPolicySourceSync()) return null;
    if (env.HAPPIER_BUILD_DEFAULT_PROFILE_JSON?.trim() || env.EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON?.trim()) {
      return null;
    }

    const publicReleaseRing = readCliProcessReleaseRing(env, argv);
    const happyHomeDir = resolveCliHappyHomeDirForLightweightRead(env, publicReleaseRing);
    if (happyHomeDir === null) return null;
    const homeStoragePaths = resolveCliHomeStoragePaths(happyHomeDir);

    if (existsSync(join(dirname(homeStoragePaths.settingsFile), 'server-profile-observations.json'))) {
      return null;
    }

    let rawSettings: Record<string, unknown> | null = null;
    if (existsSync(homeStoragePaths.settingsFile)) {
      const parsed = JSON.parse(readFileSync(homeStoragePaths.settingsFile, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      rawSettings = parsed as Record<string, unknown>;
    }

    const envServerUrl = normalizeUrl(env.HAPPIER_SERVER_URL);
    const envLocalServerUrl = normalizeUrl(env.HAPPIER_LOCAL_SERVER_URL);
    const envPublicServerUrl = normalizeUrl(env.HAPPIER_PUBLIC_SERVER_URL);
    const envWebappUrl = normalizeUrl(env.HAPPIER_WEBAPP_URL);
    const envActiveServerIdRaw = String(env.HAPPIER_ACTIVE_SERVER_ID ?? '').trim();
    const envActiveServerId = isServerIdFilesystemSafeLightweight(envActiveServerIdRaw) ? envActiveServerIdRaw : null;
    const daemonLifecycleScopeIdRaw = String(env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID ?? '').trim();
    const daemonLifecycleScopeId = isServerIdFilesystemSafeLightweight(daemonLifecycleScopeIdRaw)
      ? daemonLifecycleScopeIdRaw
      : null;

    // Explicit env server URLs without an explicit server id defer to full serverSelection
    // (for canonical URL comparable-key hashing and cross-profile matching).
    const envCanonicalServerUrl = envPublicServerUrl || envServerUrl;
    if (envCanonicalServerUrl && (!envActiveServerId || (rawSettings && rawSettings.servers))) {
      return null;
    }

    let activeServerId: string;
    let serverUrl: string;
    let apiServerUrl: string;
    let webappUrl: string;

    if (envCanonicalServerUrl && envActiveServerId) {
      apiServerUrl = envLocalServerUrl || (envPublicServerUrl ? envServerUrl : '') || envCanonicalServerUrl;
      serverUrl = envCanonicalServerUrl;
      webappUrl = envWebappUrl || resolveDefaultWebappUrlLightweight(envCanonicalServerUrl);
      activeServerId = sanitizeServerIdLightweight(envActiveServerId, 'cloud');
    } else {
      let persistedActive: Record<string, unknown> | null = null;
      let persistedActiveId = '';
      if (rawSettings) {
        const schemaVersion = Number(rawSettings.schemaVersion ?? 0);
        const servers = rawSettings.servers;
        if (Number.isFinite(schemaVersion) && schemaVersion >= 5 && servers && typeof servers === 'object' && !Array.isArray(servers)) {
          // An empty id records that no Home is active, also while a Cloud entry is saved.
          persistedActiveId = rawSettings.activeServerId === '' ? '' : sanitizeServerIdLightweight(String(rawSettings.activeServerId ?? ''), '');
          const candidate = persistedActiveId ? (servers as Record<string, unknown>)[persistedActiveId] : null;
          if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
            persistedActive = candidate as Record<string, unknown>;
          }
        }
      }

      if (persistedActive) {
        if (envActiveServerId && envActiveServerId !== persistedActiveId) return null;
        if (persistedActive.homeConnectionDescriptor !== undefined) return null;
        const canonical = normalizeUrl(persistedActive.serverUrl);
        const persistedWebapp = normalizeUrl(persistedActive.webappUrl);
        if (!canonical || !persistedWebapp) return null;
        const local = normalizeUrl(persistedActive.localServerUrl);
        activeServerId = sanitizeServerIdLightweight(envActiveServerId ?? String(persistedActive.id ?? persistedActiveId), 'cloud');
        serverUrl = canonical;
        apiServerUrl = envLocalServerUrl || local || canonical;
        webappUrl = envWebappUrl || persistedWebapp;
      } else {
        activeServerId = sanitizeServerIdLightweight(envActiveServerId ?? '', 'cloud');
        serverUrl = '';
        apiServerUrl = '';
        webappUrl = envWebappUrl;
      }
    }

    const activeServerDir = join(homeStoragePaths.serversDir, activeServerId);
    const daemonLifecycleDir = daemonLifecycleScopeId
      ? join(homeStoragePaths.serversDir, daemonLifecycleScopeId)
      : activeServerDir;
    const daemonStateFile = join(daemonLifecycleDir, CANONICAL_DAEMON_STATE_BASENAME);

    return {
      happyHomeDir,
      publicReleaseRing,
      serversDir: homeStoragePaths.serversDir,
      settingsFile: homeStoragePaths.settingsFile,
      activeServerId,
      activeServerDir,
      serverUrl,
      apiServerUrl,
      publicServerUrl: serverUrl,
      webappUrl,
      daemonStateFile,
      daemonLockFile: `${daemonStateFile}.lock`,
      privateKeyFile: join(activeServerDir, 'access.key'),
      legacyPrivateKeyFile: join(happyHomeDir, 'access.key'),
      rawSettings,
    };
  } catch {
    return null;
  }
}

/**
 * Where the running service of the selected Home keeps its state, without the Home's addresses: what a
 * Home published about its own address never moves that file. Null when more than the saved selection
 * decides which Home this command uses.
 */
export function resolveLightweightDaemonStateLocation(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): Pick<LightweightActiveServerContext, 'daemonStateFile' | 'publicReleaseRing'> | null {
  try {
    if (hasInstalledOrganizationPolicySourceSync()) return null;
    if ([env.HAPPIER_SERVER_URL, env.HAPPIER_LOCAL_SERVER_URL, env.HAPPIER_PUBLIC_SERVER_URL, env.HAPPIER_WEBAPP_URL,
      env.HAPPIER_ACTIVE_SERVER_ID, env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID,
      env.HAPPIER_BUILD_DEFAULT_PROFILE_JSON, env.EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON].some(value => value?.trim())) return null;
    const publicReleaseRing = readCliProcessReleaseRing(env, argv);
    const happyHomeDir = resolveCliHappyHomeDirForLightweightRead(env, publicReleaseRing);
    if (happyHomeDir === null) return null;
    const { serversDir, settingsFile } = resolveCliHomeStoragePaths(happyHomeDir);
    const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as { activeServerId?: unknown; servers?: Record<string, { id?: unknown } | undefined> } | null;
    const savedId = sanitizeServerIdLightweight(String(settings?.activeServerId ?? ''), '');
    const saved = settings?.servers?.[savedId];
    if (!saved) return null;
    return { publicReleaseRing, daemonStateFile: join(serversDir, sanitizeServerIdLightweight(String(saved.id ?? savedId)), CANONICAL_DAEMON_STATE_BASENAME) };
  } catch {
    return null;
  }
}

export function readLightweightDaemonStateSync(
  ctx: Pick<LightweightActiveServerContext, 'daemonStateFile' | 'publicReleaseRing'>,
): Readonly<{ ok: true; state: DaemonLocallyPersistedState | null }> | Readonly<{ ok: false }> {
  const daemonLifecycleDir = dirname(ctx.daemonStateFile);
  const candidates = resolveDaemonStateCandidatePaths({
    serverDir: daemonLifecycleDir,
    preferredRing: ctx.publicReleaseRing,
  });
  for (const candidatePath of candidates) {
    let raw: string;
    try {
      raw = readFileSync(candidatePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') continue;
      return { ok: false };
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
      const record = parsed as Record<string, unknown>;
      if (
        typeof record.pid !== 'number'
        || !Number.isSafeInteger(record.pid)
        || record.pid <= 0
        || typeof record.httpPort !== 'number'
        || !Number.isSafeInteger(record.httpPort)
        || record.httpPort < 0
        || typeof record.startedAt !== 'number'
        || !Number.isFinite(record.startedAt)
        || typeof record.startedWithCliVersion !== 'string'
      ) {
        return { ok: false };
      }
      return { ok: true, state: record as unknown as DaemonLocallyPersistedState };
    } catch {
      return { ok: false };
    }
  }
  return { ok: true, state: null };
}

export function isLightweightDaemonServiceManaged(
  startupSource: string | null | undefined,
  serviceLabel?: string | null,
): boolean {
  if (!startupSource || startupSource === 'unknown') {
    return String(serviceLabel ?? '').trim().length > 0;
  }
  return startupSource === 'background-service';
}

export function hasStoredCredentialsFileSync(ctx: LightweightActiveServerContext): boolean {
  if (existsSync(ctx.privateKeyFile)) return true;
  if (ctx.activeServerId === 'cloud' && existsSync(ctx.legacyPrivateKeyFile)) return true;
  return false;
}

export function readLightweightMachineRegistrationSync(
  ctx: LightweightActiveServerContext,
): Readonly<{ ok: true; registration: LightweightMachineRegistration }> | Readonly<{ ok: false }> {
  const regPath = join(ctx.serversDir, ctx.activeServerId, 'machine-registration.json');
  let rawReg: Record<string, unknown> | null = null;
  if (existsSync(regPath)) {
    try {
      const parsed = JSON.parse(readFileSync(regPath, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
      rawReg = parsed as Record<string, unknown>;
    } catch {
      return { ok: false };
    }
  } else if (ctx.rawSettings) {
    const byServer = ctx.rawSettings.machineIdByServerId;
    const confirmedByServer = ctx.rawSettings.machineIdConfirmedByServerByServerId;
    const legacyId = byServer && typeof byServer === 'object' && !Array.isArray(byServer)
      ? (byServer as Record<string, unknown>)[ctx.activeServerId]
      : undefined;
    const legacyConfirmed = confirmedByServer && typeof confirmedByServer === 'object' && !Array.isArray(confirmedByServer)
      ? (confirmedByServer as Record<string, unknown>)[ctx.activeServerId]
      : undefined;
    if (legacyId !== undefined || legacyConfirmed !== undefined) {
      return { ok: false };
    }
  }

  const rawMachineId = typeof rawReg?.machineId === 'string' ? rawReg.machineId.trim() : '';
  const machineId = rawMachineId.length > 0 ? rawMachineId : null;
  const confirmedByServer = rawReg?.confirmedByServer === true;
  const machineRegistrationState: LightweightMachineRegistration['machineRegistrationState'] = machineId === null
    ? 'no-local-id'
    : confirmedByServer
      ? 'server-confirmed'
      : 'local-only';
  return {
    ok: true,
    registration: {
      machineId,
      machineRegistrationState,
      machineRegistered: machineRegistrationState === 'server-confirmed',
    },
  };
}

export function hasInstalledDaemonServiceHintSync(
  happyHomeDir?: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (process.platform === 'win32') return true;
  const normalizedTarget = happyHomeDir ? resolve(happyHomeDir) : null;
  let realTarget: string | null = null;
  if (normalizedTarget) {
    try { realTarget = realpathSync(normalizedTarget); } catch { realTarget = null; }
  }
  const userHomeDir = (env.HOME?.trim() || homedir());
  const dirsToCheck = process.platform === 'darwin'
    ? [join(userHomeDir, 'Library', 'LaunchAgents'), '/Library/LaunchDaemons']
    : [join(userHomeDir, '.config', 'systemd', 'user'), '/etc/systemd/system'];
  const pattern = process.platform === 'darwin'
    ? /happier.*\.plist$/i
    : /^happier-daemon.*\.service$/i;
  for (const dir of dirsToCheck) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return true;
      continue;
    }
    for (const name of entries) {
      if (!pattern.test(name)) continue;
      if (!normalizedTarget) return true;
      try {
        const raw = readFileSync(join(dir, name), 'utf8');
        // Canonical isInstalledDaemonServiceForHappierHome requires HAPPIER_HOME_DIR (or
        // HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR) matching the active home dir.
        if (!raw.includes('HAPPIER_HOME_DIR') && !raw.includes('HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR')) {
          continue;
        }
        if (raw.includes(normalizedTarget) || (realTarget !== null && raw.includes(realTarget))) {
          return true;
        }
      } catch {
        return true;
      }
    }
  }
  return false;
}

const SENSITIVE_DIAGNOSTIC_KEY_RE = /(?:token|secret|password|passwd|apikey|privatekey|accesskey|credential|auth|cookie|bearer|jwt|sessionkey)/i;
const OMIT_DIAGNOSTIC_KEY_NORMALIZED = new Set(['localenvironmentvariables']);

export function redactDaemonStateForDisplayLightweight(
  state: DaemonLocallyPersistedState,
): Record<string, unknown> | null {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state as unknown as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/gu, '');
    if (OMIT_DIAGNOSTIC_KEY_NORMALIZED.has(normalizedKey)) continue;
    if (SENSITIVE_DIAGNOSTIC_KEY_RE.test(normalizedKey)) {
      output[key] = value === null || value === undefined || value === '' ? value : '<redacted>';
      continue;
    }
    if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) {
      output[key] = value;
      continue;
    }
    if (typeof value === 'string') {
      if (value.includes('://') || value.includes('=') || /\b(?:sk-|ghp_|gho_|xox[baprs]-|eyJ)/u.test(value)) {
        return null;
      }
      output[key] = value;
      continue;
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
      const nested: Record<string, unknown> = {};
      for (const [nk, nv] of Object.entries(value as Record<string, unknown>)) {
        const normNk = nk.toLowerCase().replace(/[^a-z0-9]/gu, '');
        if (OMIT_DIAGNOSTIC_KEY_NORMALIZED.has(normNk)) continue;
        if (SENSITIVE_DIAGNOSTIC_KEY_RE.test(normNk)) {
          nested[nk] = nv === null || nv === undefined || nv === '' ? nv : '<redacted>';
        } else if (typeof nv === 'number' || typeof nv === 'boolean' || nv === null || nv === undefined) {
          nested[nk] = nv;
        } else if (typeof nv === 'string' && !nv.includes('://') && !nv.includes('=') && !/\b(?:sk-|ghp_|gho_|xox[baprs]-|eyJ)/u.test(nv)) {
          nested[nk] = nv;
        } else {
          return null;
        }
      }
      output[key] = nested;
      continue;
    }
    return null;
  }
  return output;
}
