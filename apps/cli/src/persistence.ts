/**
 * Minimal persistence functions for Happier CLI
 * 
 * Handles settings and private key storage in ~/.happier/ or local .happier/
 */

import { FileHandle } from 'node:fs/promises'
import { readFile, writeFile, mkdir, open, unlink, rename, stat, chmod, readdir } from 'node:fs/promises'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { configuration } from '@/configuration'
import { resolveDaemonStateCandidatePaths } from '@/daemon/ownership/daemonOwnershipPaths';
import {
  DaemonPublicReleaseChannelLabelSchema,
  DaemonStartupSourceSchema,
  type DaemonStartupSource,
} from '@/daemon/ownership/daemonOwnershipMetadata';
import {
  isDaemonProcessInstanceReplaced,
  readDaemonProcessInstanceFingerprint,
  type DaemonProcessInstanceRecord,
} from '@/daemon/ownership/daemonProcessInstance';
import { isServerIdFilesystemSafe, sanitizeServerIdForFilesystem } from '@/server/serverId';
import { isLocalishServerUrl } from '@/server/serverUrlClassification';
import * as z from 'zod';
import { decodeBase64, encodeBase64 } from '@/api/encryption';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import { logger } from '@/ui/logger';
import { resolveMachineIdForServerFromSettings } from '@/daemon/resolveMachineIdForServerFromSettings';
import { cleanupAtomicWriteTempFiles, cleanupAtomicWriteTempFilesSync, writeJsonAtomicSync } from '@/utils/fs/writeJsonAtomicSync';
import { reclaimJsonOwnerFileLockSnapshot } from '@/utils/fs/jsonOwnerFileLock';
import { isPidAliveBySignal } from '@/daemon/processRunState';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import { createServerUrlComparableKey } from '@happier-dev/protocol';
import type { MachineReplacementReason } from '@happier-dev/protocol';
import { lazySchema } from '@happier-dev/protocol';

async function bestEffortChmod(path: string, mode: number): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    await chmod(path, mode);
  } catch {
    // best-effort
  }
}

function bestEffortChmodSync(path: string, mode: number): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(path, mode);
  } catch {
    // best-effort
  }
}

async function ensureHappyHomeDirExists(): Promise<void> {
  if (!existsSync(configuration.happyHomeDir)) {
    await mkdir(configuration.happyHomeDir, { recursive: true });
  }
  await bestEffortChmod(configuration.happyHomeDir, 0o700);
}

/**
 * Every state file a daemon of the current lifecycle scope may have published: the canonical file
 * plus the ring-scoped basenames of pre-canonical CLIs, all inside the one lifecycle directory.
 */
export function resolveDaemonStateCandidatePathsForCurrentLifecycle(): readonly string[] {
  return resolveDaemonStateCandidatePaths({
    serverDir: dirname(configuration.daemonStateFile),
    preferredRing: configuration.publicReleaseRing,
  });
}

function resolveLegacyDaemonStatePathsForCurrentLifecycle(): string[] {
  return resolveDaemonStateCandidatePathsForCurrentLifecycle()
    .filter((candidatePath) => candidatePath !== configuration.daemonStateFile);
}

function hasExplicitDaemonLifecycleScope(): boolean {
  return isServerIdFilesystemSafe(String(process.env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID ?? '').trim());
}

function cleanupLegacyDaemonStateFilesBestEffortSync(): void {
  for (const legacyPath of resolveLegacyDaemonStatePathsForCurrentLifecycle()) {
    try {
      if (existsSync(legacyPath)) {
        unlinkSync(legacyPath);
      }
    } catch {
      // best-effort
    }
    try {
      cleanupAtomicWriteTempFilesSync(legacyPath);
    } catch {
      // best-effort
    }
  }
}

async function cleanupLegacyDaemonStateFilesBestEffort(): Promise<void> {
  for (const legacyPath of resolveLegacyDaemonStatePathsForCurrentLifecycle()) {
    try {
      if (existsSync(legacyPath)) {
        await unlink(legacyPath);
      }
    } catch {
      // best-effort
    }
    await cleanupAtomicWriteTempFiles(legacyPath);
  }
}

// Settings schema version: Integer for overall Settings structure compatibility.
// Incremented when Settings structure changes.
export const SUPPORTED_SCHEMA_VERSION = 6;

export type MachineReplacementCandidate = Readonly<{
  machineId: string;
  replacementReason: MachineReplacementReason;
  createdAt: number;
}>;

export interface Settings {
  // Schema version for backwards compatibility
  schemaVersion: number
  onboardingCompleted: boolean
  /**
   * Active server profile id (schema v5+).
   * Defaults to "cloud" when unset.
   */
  activeServerId?: string
  /**
   * Server profiles (schema v5+).
   */
  servers?: Record<string, {
    id: string
    name: string
    serverUrl: string
    /**
     * Optional device-local API URL optimization (schema v6+).
     * When set, the CLI may use this for API calls, but it must never be embedded into deep links/QR codes.
     */
    localServerUrl?: string
    webappUrl: string
    createdAt: number
    updatedAt: number
    lastUsedAt: number
  }>
  /**
   * Per-server machine IDs (schema v5+).
   */
  machineIdByServerId?: Record<string, string | undefined>
  /**
   * Per-server, per-account machine IDs (schema v6+; best-effort backfill).
   *
   * This prevents a single stack home from reusing a machine id that belongs to a different account
   * when credentials are swapped (e.g. due to credential repair/migration or manual re-auth).
   */
  machineIdByServerIdByAccountId?: Record<string, Record<string, string | undefined> | undefined>
  /**
   * Old exact machine ids that the current local installation may explicitly replace on its next
   * successful registration. These are scoped by server and account and are never live RPC targets.
   */
  machineReplacementCandidatesByServerIdByAccountId?: Record<
    string,
    Record<string, MachineReplacementCandidate | undefined> | undefined
  >
  /**
   * Last observed JWT `sub` (account id) per server id (schema v6+; best-effort).
   *
   * Used to bind machineId selection to an account even when call sites only have Settings.
   */
  lastTokenSubByServerId?: Record<string, string | undefined>
  machineIdConfirmedByServerByServerId?: Record<string, boolean | undefined>
  daemonAutoStartWhenRunningHappy?: boolean
  /**
   * Opt-in: after the daemon starts, restart tracked session runners still pinned to an older
   * CLI runtime onto the current one (idle runners only). Off unless explicitly `true`.
   */
  restartSessionRunnersOnUpdate?: boolean
  chromeMode?: boolean
  /**
   * Per-server, per-account reconnect cursor for `/v2/changes`.
   * Keyed by server id, then server account id.
   */
  lastChangesCursorByServerIdByAccountId?: Record<string, Record<string, number>>

  // ---- Derived fields (not persisted in v5+) ----
  /**
   * Machine id for the active server (derived from machineIdByServerId).
   * Kept for backwards compatibility with older call sites.
   */
  machineId?: string
  machineIdConfirmedByServer?: boolean
  /**
   * Cursor map for the active server (derived from lastChangesCursorByServerIdByAccountId).
   * Kept for backwards compatibility with older call sites.
   */
  lastChangesCursorByAccountId?: Record<string, number>

  /**
   * Device-local daemon memory settings (schema v5+; stored as an opaque JSON payload).
   * Parsed/normalized by `settings/memorySettings.ts`.
   */
  memory?: unknown
}

const defaultSettings: Settings = {
  schemaVersion: SUPPORTED_SCHEMA_VERSION,
  onboardingCompleted: false,
  activeServerId: 'cloud',
  servers: {
    cloud: {
      id: 'cloud',
      name: 'Happier Cloud',
      serverUrl: 'https://api.happier.dev',
      webappUrl: 'https://cloud.happier.dev',
      createdAt: 0,
      updatedAt: 0,
      lastUsedAt: 0,
    },
  },
  machineIdByServerId: {},
  machineIdByServerIdByAccountId: {},
  machineReplacementCandidatesByServerIdByAccountId: {},
  lastTokenSubByServerId: {},
  machineIdConfirmedByServerByServerId: {},
  lastChangesCursorByServerIdByAccountId: {},
}

/**
 * Migrate settings from old schema versions to current
 * Always backwards compatible - preserves all data
 */
function migrateSettings(raw: any, fromVersion: number): any {
  let migrated = { ...raw };

  // Migration from v2 to v3 (removed CLI-local env cache)
  if (fromVersion < 3) {
    if ('localEnvironmentVariables' in migrated) {
      delete migrated.localEnvironmentVariables;
    }
    migrated.schemaVersion = 3;
  }

  // Migration from v3 to v4 (removed CLI-local profile persistence)
  if (fromVersion < 4) {
    if ('profiles' in migrated) delete migrated.profiles;
    if ('activeProfileId' in migrated) delete migrated.activeProfileId;
    migrated.schemaVersion = 4;
  }

  // Migration from v4 to v5 (server profiles + per-server state)
  if (fromVersion < 5) {
    const DEFAULT_SERVER_URL = 'https://api.happier.dev';
    const DEFAULT_WEBAPP_URL = 'https://cloud.happier.dev';
    const now = Date.now();

    const cloudId = 'cloud';
    migrated.activeServerId = cloudId;
    migrated.servers = {
      [cloudId]: {
        id: cloudId,
        name: 'Happier Cloud',
        serverUrl: DEFAULT_SERVER_URL,
        webappUrl: DEFAULT_WEBAPP_URL,
        createdAt: now,
        updatedAt: now,
        lastUsedAt: now,
      },
    };

    if (typeof migrated.machineId === 'string' && migrated.machineId.trim()) {
      migrated.machineIdByServerId = { [cloudId]: migrated.machineId.trim() };
    } else {
      migrated.machineIdByServerId = {};
    }
    if (typeof migrated.machineIdConfirmedByServer === 'boolean') {
      migrated.machineIdConfirmedByServerByServerId = { [cloudId]: migrated.machineIdConfirmedByServer };
    } else {
      migrated.machineIdConfirmedByServerByServerId = {};
    }

    const legacyCursor = migrated.lastChangesCursorByAccountId && typeof migrated.lastChangesCursorByAccountId === 'object'
      ? migrated.lastChangesCursorByAccountId
      : {};
    migrated.lastChangesCursorByServerIdByAccountId = { [cloudId]: legacyCursor };

    // Remove legacy single-server fields from disk representation.
    if ('machineId' in migrated) delete migrated.machineId;
    if ('machineIdConfirmedByServer' in migrated) delete migrated.machineIdConfirmedByServer;
    if ('lastChangesCursorByAccountId' in migrated) delete migrated.lastChangesCursorByAccountId;

    migrated.schemaVersion = 5;
  }

  // Migration from v5 to v6 (canonical serverUrl + optional localServerUrl)
  if (fromVersion < 6) {
    const normalizeUrl = (value: unknown): string =>
      String(value ?? '').trim().replace(/\/+$/, '');

    const servers = migrated?.servers && typeof migrated.servers === 'object' ? migrated.servers : null;
    if (servers) {
      for (const [id, value] of Object.entries(servers as Record<string, any>)) {
        if (!value || typeof value !== 'object') continue;
        const serverUrl = normalizeUrl((value as any).serverUrl);
        const publicServerUrl = normalizeUrl((value as any).publicServerUrl);
        if (publicServerUrl && publicServerUrl !== serverUrl) {
          (value as any).serverUrl = publicServerUrl;
          if (serverUrl && isLocalishServerUrl(serverUrl)) {
            (value as any).localServerUrl = serverUrl;
          }
        }
        if ('publicServerUrl' in (value as any)) {
          delete (value as any).publicServerUrl;
        }
        (servers as any)[id] = value;
      }
    }

    migrated.schemaVersion = 6;
  }

  // Future migrations go here:
  // if (fromVersion < 6) { ... }

  return migrated;
}

/**
 * Daemon state persisted locally (different from API DaemonState)
 * This is written to disk by the daemon to track its local process state
 */
export interface DaemonLocallyPersistedState {
  pid: number;
  /** Which process published this state. Set by `writeDaemonStateIfLockOwned`, like the next field. */
  processInstanceFingerprint?: string;
  /** Which lifecycle lock file it was published under: that file's mtime, compared only for equality. */
  lifecycleLockMtimeMs?: number;
  httpPort: number;
  startedAt: number;
  startedWithCliVersion: string;
  startedWithPublicReleaseChannel?: PublicReleaseRingLabel;
  runtimeId?: string;
  selfRestartCorrelationId?: string;
  daemonExecutionGenerationV1?: string;
  startupSource?: DaemonStartupSource;
  serviceLabel?: string;
  machineId?: string;
  lastHeartbeatAt?: number;
  daemonLogPath?: string;
  controlToken?: string;
}

export interface ConnectedServiceBrokerLocallyPersistedState {
  httpPort: number;
  connectedServiceBrokerRefreshToken: string;
}

export type DaemonStateCleanupOwner = Readonly<{
  pid: number;
  startedAt: number;
}>;

const DaemonLocallyPersistedStateSchemaV2 = lazySchema(() => z.object({
  pid: z.number().int().positive(),
  // Supplementary evidence: a malformed record must not hide the daemon's endpoint.
  processInstanceFingerprint: z.string().trim().min(1).optional().catch(undefined),
  lifecycleLockMtimeMs: z.number().optional().catch(undefined),
  httpPort: z.number().int().positive(),
  startedAt: z.number().int().nonnegative(),
  startedWithCliVersion: z.string(),
  startedWithPublicReleaseChannel: DaemonPublicReleaseChannelLabelSchema.optional(),
  runtimeId: z.string().min(1).optional(),
  selfRestartCorrelationId: z.string().min(1).optional(),
  daemonExecutionGenerationV1: z.string().min(1).optional(),
  startupSource: DaemonStartupSourceSchema.optional(),
  serviceLabel: z.string().min(1).optional(),
  machineId: z.string().min(1).optional(),
  lastHeartbeatAt: z.number().int().nonnegative().optional(),
  daemonLogPath: z.string().optional(),
  controlToken: z.string().optional(),
}));

// Legacy format (string timestamps, no control token).
const DaemonLocallyPersistedStateSchemaLegacy = lazySchema(() => z.object({
  pid: z.number().int().positive(),
  httpPort: z.number().int().positive(),
  startTime: z.string(),
  startedWithCliVersion: z.string(),
  lastHeartbeat: z.string().optional(),
  daemonLogPath: z.string().optional(),
}));

export const DaemonLocallyPersistedStateSchema = lazySchema(() => z.union([
  DaemonLocallyPersistedStateSchemaV2,
  DaemonLocallyPersistedStateSchemaLegacy,
]));

function parseDateToEpochMs(value: string): number | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeDaemonState(
  value: z.infer<typeof DaemonLocallyPersistedStateSchema>,
): DaemonLocallyPersistedState {
  if ('startedAt' in value) {
    return value as DaemonLocallyPersistedState;
  }

  const startedAt = parseDateToEpochMs(value.startTime) ?? Date.now();
  const lastHeartbeatAt = value.lastHeartbeat ? (parseDateToEpochMs(value.lastHeartbeat) ?? undefined) : undefined;
  return {
    pid: value.pid,
    httpPort: value.httpPort,
    startedAt,
    startedWithCliVersion: value.startedWithCliVersion,
    startedWithPublicReleaseChannel: undefined,
    runtimeId: undefined,
    startupSource: undefined,
    serviceLabel: undefined,
    machineId: undefined,
    lastHeartbeatAt,
    daemonLogPath: value.daemonLogPath,
  };
}

async function readSettingsFromDisk(): Promise<Settings> {
  let content: string;
  try {
    content = await readFile(configuration.settingsFile, 'utf8');
  } catch (error) {
    // Only a confirmed missing file is safe to initialize with defaults.
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { ...defaultSettings };
    throw error;
  }

  const raw = JSON.parse(content)

  // Check schema version (default to 1 if missing)
  const schemaVersion = raw.schemaVersion ?? 1;

  // Warn if schema version is newer than supported
  if (schemaVersion > SUPPORTED_SCHEMA_VERSION) {
    logger.warn(
      `Settings file uses schema v${schemaVersion}, newer than the supported v${SUPPORTED_SCHEMA_VERSION}. ` +
      'Update Happier CLI for full functionality.'
    );
  }

  // Migrate if needed
  const migrated = migrateSettings(raw, schemaVersion);

  // Merge with defaults to ensure all required fields exist
  const merged: Settings = { ...defaultSettings, ...migrated };

  // Derive backwards-compat fields for the *effective* active server (schema v5+).
  // The configuration layer resolves env overrides (HAPPIER_SERVER_URL/HAPPIER_WEBAPP_URL) into
  // a deterministic server id; use that id so per-server machine ids/cursors work in hermetic
  // test homes even if settings.json.activeServerId is left at "cloud".
  const activeServerId = sanitizeServerIdForFilesystem(
    configuration.activeServerId ?? merged.activeServerId ?? 'cloud',
    'cloud',
  );
  const lastTokenSub =
    merged.lastTokenSubByServerId && typeof merged.lastTokenSubByServerId === 'object'
      ? merged.lastTokenSubByServerId[activeServerId]
      : undefined;
  const resolvedMachineId = resolveMachineIdForServerFromSettings(
    merged,
    activeServerId,
    typeof lastTokenSub === 'string' && lastTokenSub.trim() ? lastTokenSub.trim() : null,
  );
  if (resolvedMachineId) merged.machineId = resolvedMachineId;
  if (merged.machineIdConfirmedByServerByServerId && typeof merged.machineIdConfirmedByServerByServerId === 'object') {
    const v = merged.machineIdConfirmedByServerByServerId[activeServerId];
    if (typeof v === 'boolean') merged.machineIdConfirmedByServer = v;
  }
  if (merged.lastChangesCursorByServerIdByAccountId && typeof merged.lastChangesCursorByServerIdByAccountId === 'object') {
    const cursorMap = merged.lastChangesCursorByServerIdByAccountId[activeServerId];
    if (cursorMap && typeof cursorMap === 'object') merged.lastChangesCursorByAccountId = cursorMap;
  }

  return merged;
}

export async function readSettings(): Promise<Settings> {
  try {
    return await readSettingsFromDisk();
  } catch (error) {
    logger.warn(`Failed to read settings: ${error instanceof Error ? error.message : String(error)}`);
    return { ...defaultSettings };
  }
}

function serializeSettingsForDisk(settings: Settings): Settings {
  const schemaVersion = settings.schemaVersion ?? SUPPORTED_SCHEMA_VERSION;
  if (schemaVersion < 5) return settings;

  // Strip derived/legacy fields so we don't regress back to single-server semantics.
  const {
    machineId: _machineId,
    machineIdConfirmedByServer: _machineIdConfirmedByServer,
    lastChangesCursorByAccountId: _lastChangesCursorByAccountId,
    ...rest
  } = settings;
  return rest as Settings;
}

export async function writeSettings(settings: Settings): Promise<void> {
  await ensureHappyHomeDirExists();

  // Ensure schema version is set before writing
  const settingsWithVersion = serializeSettingsForDisk({
    ...settings,
    schemaVersion: settings.schemaVersion ?? SUPPORTED_SCHEMA_VERSION
  });

  await writeFile(configuration.settingsFile, JSON.stringify(settingsWithVersion, null, 2), { mode: 0o600 })
  await bestEffortChmod(configuration.settingsFile, 0o600)
}

/**
 * Atomically update settings with multi-process safety via file locking
 * @param updater Function that takes current settings and returns updated settings
 * @returns The updated settings
 */
export async function updateSettings(
  updater: (current: Settings) => Settings | Promise<Settings>
): Promise<Settings> {
  const { findHappyProcessByPid } = await import('@/daemon/doctor');

  const isTransientSettingsRenameError = (error: unknown): boolean => {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '').trim()
      : '';
    return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
  };

  const renameSettingsFileWithRetry = async (sourcePath: string, targetPath: string): Promise<void> => {
    const MAX_RENAME_ATTEMPTS = 30;
    const RENAME_RETRY_INTERVAL_MS = 100;

    let attempt = 0;
    while (true) {
      try {
        await rename(sourcePath, targetPath);
        return;
      } catch (error) {
        if (
          !isTransientSettingsRenameError(error)
          || attempt >= MAX_RENAME_ATTEMPTS - 1
        ) {
          throw error;
        }
      }

      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_INTERVAL_MS));
    }
  };

  // Timing constants
  const LOCK_RETRY_INTERVAL_MS = 100;  // How long to wait between lock attempts
  const MAX_LOCK_ATTEMPTS = 50;        // Maximum number of attempts (5 seconds total)
  const STALE_LOCK_TIMEOUT_MS = 10000; // Consider lock stale after 10 seconds
  const EMPTY_LOCK_GRACE_MS = 1000;    // Break empty locks quickly when a process dies before writing its pid

  await ensureHappyHomeDirExists();

  const lockFile = configuration.settingsFile + '.lock';
  const tmpFile = configuration.settingsFile + '.tmp';
  let fileHandle;
  let attempts = 0;

  const parseSettingsLockOwnerPid = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
    return parsed;
  };

  const isSettingsLockOwnerAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException;
      return nodeError?.code === 'EPERM';
    }
  };

  // Acquire exclusive lock with retries
  while (attempts < MAX_LOCK_ATTEMPTS) {
    try {
      // Prefer the string flag form for Windows Bun-compiled binaries, which mis-handle numeric O_EXCL flags.
      fileHandle = await open(lockFile, 'wx', 0o600);
      await fileHandle.writeFile(`${process.pid}\n`, 'utf8');
      break;
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        attempts++;
        await ensureHappyHomeDirExists();
        continue;
      }
      if (err.code === 'EEXIST') {
        // Lock file exists, wait and retry
        attempts++;
        await new Promise(resolve => setTimeout(resolve, LOCK_RETRY_INTERVAL_MS));

        try {
          const lockContents = await readFile(lockFile, 'utf8');
          const ownerPid = parseSettingsLockOwnerPid(lockContents);
          if (ownerPid !== null) {
            if (!isSettingsLockOwnerAlive(ownerPid)) {
              await unlink(lockFile).catch(() => { });
              continue;
            }

            const ownerProcess = await findHappyProcessByPid(ownerPid).catch(() => null);
            if (!ownerProcess) {
              await unlink(lockFile).catch(() => { });
              continue;
            }
          }

          const stats = await stat(lockFile);
          if (lockContents.trim().length === 0 && Date.now() - stats.mtimeMs > EMPTY_LOCK_GRACE_MS) {
            await unlink(lockFile).catch(() => { });
            continue;
          }

          if (Date.now() - stats.mtimeMs > STALE_LOCK_TIMEOUT_MS) {
            await unlink(lockFile).catch(() => { });
          }
        } catch { }
      } else {
        throw err;
      }
    }
  }

  if (!fileHandle) {
    throw new Error(`Failed to acquire settings lock after ${MAX_LOCK_ATTEMPTS * LOCK_RETRY_INTERVAL_MS / 1000} seconds`);
  }

  try {
    // Never turn a failed read or migration into a destructive defaults write.
    const current = await readSettingsFromDisk();

    // Apply update
    const updated = await updater(current);

    // Ensure directory exists
    await ensureHappyHomeDirExists();

    // Write atomically using rename
    await writeFile(tmpFile, JSON.stringify(serializeSettingsForDisk(updated), null, 2), { mode: 0o600 });
    await renameSettingsFileWithRetry(tmpFile, configuration.settingsFile); // Atomic on POSIX, retried for transient Windows file locks
    await bestEffortChmod(configuration.settingsFile, 0o600)

    return updated;
  } finally {
    // Release lock
    await fileHandle.close();
    await unlink(lockFile).catch(() => { }); // Remove lock file
  }
}

//
// Authentication
//

const credentialsSchema = lazySchema(() => z.object({
  token: z.string(),
  secret: z.string().base64().nullish(), // Legacy
  encryption: z.object({
    publicKey: z.string().base64(),
    machineKey: z.string().base64()
  }).nullish()
}))

export type Credentials = {
  token: string,
  encryption: {
    type: 'legacy', secret: Uint8Array
  } | {
    type: 'dataKey', publicKey: Uint8Array, machineKey: Uint8Array
  } | null
}

export type CredentialReadScope = Readonly<{ serverId?: string }>;

export function requireEncryptionCredentials(credentials: Credentials): asserts credentials is Credentials & {
  encryption: NonNullable<Credentials['encryption']>;
} {
  if (!credentials.encryption) {
    throw Object.assign(new Error('This operation requires account encryption key material. Reauthenticate with the account recovery key.'), {
      code: 'ACCOUNT_ENCRYPTION_KEY_REQUIRED',
    });
  }
}

export async function readCredentials(scope: CredentialReadScope = {}): Promise<Credentials | null> {
  const serverId = scope.serverId === undefined ? configuration.activeServerId : scope.serverId.trim();
  if (!isServerIdFilesystemSafe(serverId)) return null;
  const primaryPath = scope.serverId === undefined
    ? configuration.privateKeyFile
    : join(configuration.happyHomeDir, 'servers', serverId, 'access.key');
  const legacyPath = configuration.legacyPrivateKeyFile;
  const canUseLegacy =
    serverId === 'cloud' &&
    existsSync(legacyPath) &&
    !existsSync(primaryPath);

  const path = existsSync(primaryPath) ? primaryPath : canUseLegacy ? legacyPath : null;
  if (!path) return null;
  try {
    const keyBase64 = (await readFile(path, 'utf8'));
    const credentials = credentialsSchema.parse(JSON.parse(keyBase64));
    if (credentials.secret) {
      return {
        token: credentials.token,
        encryption: {
          type: 'legacy',
          secret: decodeBase64(credentials.secret)
        }
      };
    } else if (credentials.encryption) {
      return {
        token: credentials.token,
        encryption: {
          type: 'dataKey',
          publicKey: decodeBase64(credentials.encryption.publicKey),
          machineKey: decodeBase64(credentials.encryption.machineKey)
        }
      }
    } else if (credentials.encryption === null) {
      return { token: credentials.token, encryption: null };
    }
  } catch {
    return null
  }
  return null
}

async function writeStoredCredentialFile(credentials: z.infer<typeof credentialsSchema>): Promise<void> {
  await ensureHappyHomeDirExists();
  const serverId = configuration.activeServerId;
  const keyPath = configuration.privateKeyFile;
  const legacyPath = configuration.legacyPrivateKeyFile;
  await writeFile(keyPath, JSON.stringify(credentials, null, 2), { mode: 0o600 });
  await bestEffortChmod(keyPath, 0o600);
  if (serverId === 'cloud' && legacyPath !== keyPath && existsSync(legacyPath)) {
    await unlink(legacyPath).catch(() => {});
  }
}

export async function writeCredentialsLegacy(credentials: { secret: Uint8Array, token: string }): Promise<void> {
  await writeStoredCredentialFile({ secret: encodeBase64(credentials.secret), token: credentials.token });
}

export async function writeCredentialsDataKey(credentials: { publicKey: Uint8Array, machineKey: Uint8Array, token: string }): Promise<void> {
  await writeStoredCredentialFile({
    encryption: { publicKey: encodeBase64(credentials.publicKey), machineKey: encodeBase64(credentials.machineKey) },
    token: credentials.token,
  });
}

export async function writeCredentialsTokenOnly(credentials: { token: string }): Promise<Credentials> {
  const existing = await readCredentials();
  // Reauthentication of the same Account must retain keys for historical encrypted records.
  const accountId = (token: string): string | null => {
    const subject = decodeJwtPayload(token)?.sub;
    return typeof subject === 'string' && subject.trim() ? subject.trim() : null;
  };
  const incomingAccountId = accountId(credentials.token);
  if (!incomingAccountId || (existing?.encryption && !accountId(existing.token))) {
    throw Object.assign(new Error('Cannot establish the account identity for terminal credentials. Request authentication again.'), {
      code: 'AUTH_CREDENTIAL_INVALID',
    });
  }
  if (existing?.encryption && incomingAccountId && accountId(existing.token) === incomingAccountId) {
    if (existing.encryption.type === 'legacy') {
      await writeCredentialsLegacy({ token: credentials.token, secret: existing.encryption.secret });
    } else {
      await writeCredentialsDataKey({ token: credentials.token, publicKey: existing.encryption.publicKey, machineKey: existing.encryption.machineKey });
    }
    return { ...existing, token: credentials.token };
  }
  await writeStoredCredentialFile({ token: credentials.token, encryption: null });
  return { token: credentials.token, encryption: null };
}

export async function clearCredentials(): Promise<void> {
  if (existsSync(configuration.privateKeyFile)) {
    await unlink(configuration.privateKeyFile).catch(() => {});
  }
  if (configuration.activeServerId === 'cloud' && existsSync(configuration.legacyPrivateKeyFile)) {
    await unlink(configuration.legacyPrivateKeyFile).catch(() => {});
  }
}

export async function clearMachineId(opts?: Readonly<{
  preserveReplacementCandidate?: boolean;
  replacementReason?: MachineReplacementReason;
  now?: number;
}>): Promise<void> {
  await updateSettings((settings) => {
    const activeServerId = sanitizeServerIdForFilesystem(
      configuration.activeServerId ?? settings.activeServerId ?? 'cloud',
      'cloud',
    );
    const nextMap = { ...(settings.machineIdByServerId ?? {}) };
    const currentMachineId = typeof nextMap[activeServerId] === 'string'
      ? String(nextMap[activeServerId]).trim()
      : '';
    const nextPerAccount = { ...(settings.machineIdByServerIdByAccountId ?? {}) };
    if (activeServerId in nextPerAccount) delete nextPerAccount[activeServerId];
    const nextLastSub = { ...(settings.lastTokenSubByServerId ?? {}) };
    const currentAccountId = typeof nextLastSub[activeServerId] === 'string'
      ? String(nextLastSub[activeServerId]).trim()
      : '';
    const nextReplacementCandidates = { ...(settings.machineReplacementCandidatesByServerIdByAccountId ?? {}) };
    if (opts?.preserveReplacementCandidate === true && currentMachineId && currentAccountId) {
      const byAccount = { ...(nextReplacementCandidates[activeServerId] ?? {}) };
      byAccount[currentAccountId] = {
        machineId: currentMachineId,
        replacementReason: opts.replacementReason ?? 'reauth',
        createdAt: opts.now ?? Date.now(),
      };
      nextReplacementCandidates[activeServerId] = byAccount;
    }
    if (activeServerId in nextLastSub) delete nextLastSub[activeServerId];
    if (activeServerId in nextMap) delete nextMap[activeServerId];
    const nextConfirmed = { ...(settings.machineIdConfirmedByServerByServerId ?? {}) };
    if (activeServerId in nextConfirmed) delete nextConfirmed[activeServerId];
    return {
      ...settings,
      machineIdByServerId: Object.keys(nextMap).length ? nextMap : {},
      machineIdByServerIdByAccountId: Object.keys(nextPerAccount).length ? nextPerAccount : {},
      machineReplacementCandidatesByServerIdByAccountId: Object.keys(nextReplacementCandidates).length ? nextReplacementCandidates : {},
      lastTokenSubByServerId: Object.keys(nextLastSub).length ? nextLastSub : {},
      machineIdConfirmedByServerByServerId: Object.keys(nextConfirmed).length ? nextConfirmed : {},
    };
  });
}

export async function readAccountChangesCursor(accountId: string): Promise<number> {
  if (!accountId) return 0;
  const settings = await readSettings();
  const activeServerId = sanitizeServerIdForFilesystem(
    configuration.activeServerId ?? settings.activeServerId ?? 'cloud',
    'cloud',
  );
  const cursor = settings.lastChangesCursorByServerIdByAccountId?.[activeServerId]?.[accountId];
  return typeof cursor === 'number' && Number.isFinite(cursor) && cursor >= 0 ? cursor : 0;
}

export async function writeAccountChangesCursor(accountId: string, cursor: number): Promise<void> {
  if (!accountId) return;
  if (!Number.isFinite(cursor) || cursor < 0) return;
  const next = Math.floor(cursor);

  await updateSettings((settings) => {
    const activeServerId = sanitizeServerIdForFilesystem(
      configuration.activeServerId ?? settings.activeServerId ?? 'cloud',
      'cloud',
    );
    const byServer = settings.lastChangesCursorByServerIdByAccountId ?? {};
    const currentMap = byServer[activeServerId] ?? {};
    if (next === 0) {
      if (!(accountId in currentMap)) return settings;
      const copy = { ...currentMap };
      delete copy[accountId];
      const nextByServer = { ...byServer };
      if (Object.keys(copy).length) nextByServer[activeServerId] = copy;
      else delete nextByServer[activeServerId];
      return { ...settings, lastChangesCursorByServerIdByAccountId: nextByServer };
    }

    if (currentMap[accountId] === next) return settings;
    const nextByServer = { ...byServer, [activeServerId]: { ...currentMap, [accountId]: next } };
    return {
      ...settings,
      lastChangesCursorByServerIdByAccountId: nextByServer,
    };
  });
}

/**
 * Read daemon state from local file
 */
async function readDaemonStateFallbackFromServersDir(): Promise<DaemonLocallyPersistedState | null> {
  try {
    const settings = await readSettings().catch(() => defaultSettings);
    const activeServerId = sanitizeServerIdForFilesystem(
      configuration.activeServerId ?? settings.activeServerId ?? 'cloud',
      'cloud',
    );
    const currentServerComparableKey = (() => {
      const raw = String(configuration.publicServerUrl || configuration.serverUrl || '').trim();
      if (!raw) return null;
      try {
        return createServerUrlComparableKey(raw);
      } catch {
        return null;
      }
    })();
    const allowedServerIds = new Set<string>();
    if (activeServerId) {
      allowedServerIds.add(activeServerId);
    }
    const servers = settings.servers && typeof settings.servers === 'object' ? settings.servers : {};
    if (currentServerComparableKey) {
      for (const [serverId, profile] of Object.entries(servers)) {
        if (!profile || typeof profile !== 'object' || Array.isArray(profile)) continue;
        const profileServerUrl = String((profile as { serverUrl?: unknown }).serverUrl ?? '').trim();
        if (!profileServerUrl) continue;
        try {
          if (createServerUrlComparableKey(profileServerUrl) === currentServerComparableKey) {
            allowedServerIds.add(serverId);
          }
        } catch {
          // Ignore malformed persisted server URLs during fallback discovery.
        }
      }
    }

    const dirents = await readdir(configuration.serversDir, { withFileTypes: true });
    const candidates: DaemonLocallyPersistedState[] = [];
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue;
      if (allowedServerIds.size > 0 && !allowedServerIds.has(dirent.name)) continue;
      for (const candidatePath of resolveDaemonStateCandidatePaths({
        serverDir: join(configuration.serversDir, dirent.name),
        preferredRing: configuration.publicReleaseRing,
      })) {
        try {
          const content = await readFile(candidatePath, 'utf-8');
          const parsed = DaemonLocallyPersistedStateSchema.safeParse(JSON.parse(content));
          if (!parsed.success) continue;
          candidates.push(normalizeDaemonState(parsed.data));
          break;
        } catch {
          continue;
        }
      }
    }

    if (candidates.length === 0) return null;

    const alive = candidates.filter((state) => {
      try {
        process.kill(state.pid, 0);
        return true;
      } catch {
        return false;
      }
    });

    if (candidates.length === 1) return alive[0] ?? null;

    // Prefer "alive" daemons when multiple stale files exist (we still fail closed if ambiguous).
    if (alive.length === 1) return alive[0];
    return null;
  } catch {
    return null;
  }
}

export async function readDaemonState(): Promise<DaemonLocallyPersistedState | null> {
  const candidatePaths = resolveDaemonStateCandidatePathsForCurrentLifecycle();
  for (let attempt = 1; attempt <= 3; attempt++) {
    let sawEnoent = false;
    for (const candidatePath of candidatePaths) {
      try {
        // Note: daemon state is written atomically via rename; retry helps if the reader races with filesystem.
        const content = await readFile(candidatePath, 'utf-8');
        const parsed = DaemonLocallyPersistedStateSchema.safeParse(JSON.parse(content));
        if (!parsed.success) {
          logger.warn(`[PERSISTENCE] Daemon state file is invalid: ${candidatePath}`, parsed.error);
          // File is corrupt/unexpected structure; retry won't help.
          return null;
        }
        const normalized = normalizeDaemonState(parsed.data);
        if (candidatePath !== configuration.daemonStateFile) {
          try {
            writeDaemonStateIfLockOwned(normalized);
          } catch (promotionError) {
            logger.warn(`[PERSISTENCE] Failed to promote legacy daemon state into canonical path: ${candidatePath}`, promotionError);
          }
        }
        return normalized;
      } catch (error) {
        if (error instanceof SyntaxError) {
          logger.warn(`[PERSISTENCE] Daemon state file is corrupt and could not be parsed: ${candidatePath}`, error);
          return null;
        }
        const err = error as NodeJS.ErrnoException;
        if (err?.code === 'ENOENT') {
          sawEnoent = true;
          continue;
        }
        if (attempt === 3) {
          logger.warn(`[PERSISTENCE] Failed to read daemon state file after 3 attempts: ${candidatePath}`, error);
          return null;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    }
    if (sawEnoent) {
      if (attempt === 3) {
        // Released daemons predate the lifecycle scope. Keep their endpoint-profile discovery only
        // when no explicit lifecycle owner is present; an explicit scope must fail closed.
        return hasExplicitDaemonLifecycleScope()
          ? null
          : await readDaemonStateFallbackFromServersDir();
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
      continue;
    }
  }
  return null;
}

/**
 * Low-level atomic daemon-state writer.
 *
 * Production daemon lifecycle paths must use writeDaemonStateIfLockOwned. This direct export
 * remains available for persistence fixtures and as that owner-gated implementation's primitive.
 */
export function writeDaemonState(state: DaemonLocallyPersistedState): void {
  writeJsonAtomicSync(configuration.daemonStateFile, state);
  cleanupLegacyDaemonStateFilesBestEffortSync();
}

/** Read once per process: every heartbeat publishes it, and macOS and Windows start a child process to read it. */
let ownProcessInstanceFingerprint: string | null | undefined;

/**
 * Publish daemon state only while the matching daemon still owns the lifecycle lock, together with
 * the publishing process instance and the lock it holds.
 *
 * The lock read and synchronous atomic publication run in one JavaScript turn, so a self-restart
 * cannot hand the lock to its successor between the ownership check and the state replacement.
 */
export function writeDaemonStateIfLockOwned(state: DaemonLocallyPersistedState): boolean {
  if (state.pid !== process.pid) return false;
  if (ownProcessInstanceFingerprint === undefined) {
    ownProcessInstanceFingerprint = readDaemonProcessInstanceFingerprint(process.pid);
  }
  let lifecycleLockMtimeMs: number;
  try {
    const lockOwnerPid = readFileSync(configuration.daemonLockFile, 'utf8').trim();
    if (lockOwnerPid !== String(process.pid)) return false;
    lifecycleLockMtimeMs = statSync(configuration.daemonLockFile).mtimeMs;
  } catch {
    return false;
  }
  writeDaemonState({
    ...state,
    processInstanceFingerprint: ownProcessInstanceFingerprint ?? undefined,
    lifecycleLockMtimeMs,
  });
  return true;
}

/**
 * What the creator of the current lifecycle lock recorded about its process. Only state published under
 * this same lock file describes the creator: a successor that took the lock under a reused PID has not
 * published yet, and the state on disk is still an earlier daemon's.
 */
function readDaemonLockCreatorRecord(lockPid: number): DaemonProcessInstanceRecord {
  try {
    const parsed = DaemonLocallyPersistedStateSchema.safeParse(
      JSON.parse(readFileSync(configuration.daemonStateFile, 'utf8')),
    );
    if (!parsed.success) return {};
    const state = normalizeDaemonState(parsed.data);
    return state.pid === lockPid && state.lifecycleLockMtimeMs === statSync(configuration.daemonLockFile).mtimeMs
      ? state
      : {};
  } catch {
    return {};
  }
}

/**
 * Publish only the endpoint and scoped broker capability needed by provider children.
 *
 * This descriptor intentionally excludes the daemon control token. Surviving brokers reread the
 * atomically replaced pair before each request, so daemon replacement changes the endpoint and
 * capability together without exposing daemon-wide authority to the provider process.
 */
export function writeConnectedServiceBrokerState(state: ConnectedServiceBrokerLocallyPersistedState): void {
  writeJsonAtomicSync(configuration.connectedServiceBrokerStateFile, state);
}

/**
 * Remove the current daemon's published state while it still owns the lifecycle lock.
 */
export async function clearDaemonState(options: Readonly<{
  expectedOwner: DaemonStateCleanupOwner;
}>): Promise<boolean> {
  if (options.expectedOwner.pid !== process.pid) return false;
  try {
    const lockOwnerPid = readFileSync(configuration.daemonLockFile, 'utf8').trim();
    if (lockOwnerPid !== String(process.pid)) return false;
    const parsed = DaemonLocallyPersistedStateSchema.safeParse(
      JSON.parse(readFileSync(configuration.daemonStateFile, 'utf8')),
    );
    if (!parsed.success) return false;
    const observedState = normalizeDaemonState(parsed.data);
    if (
      observedState.pid !== process.pid
      || observedState.startedAt !== options.expectedOwner.startedAt
    ) {
      return false;
    }
  } catch {
    return false;
  }

  // Keep the verified daemon-state anchor in place until every required broker publication is
  // removed. Best-effort residue cleanup must never prevent canonical broker removal.
  if (existsSync(configuration.connectedServiceBrokerStateFile)) {
    unlinkSync(configuration.connectedServiceBrokerStateFile);
  }
  try {
    cleanupAtomicWriteTempFilesSync(configuration.connectedServiceBrokerStateFile);
  } catch {
    // best-effort
  }
  try {
    cleanupAtomicWriteTempFilesSync(configuration.daemonStateFile);
  } catch {
    // best-effort
  }
  try {
    cleanupLegacyDaemonStateFilesBestEffortSync();
  } catch {
    // best-effort
  }
  if (existsSync(configuration.daemonStateFile)) {
    unlinkSync(configuration.daemonStateFile);
  }
  return true;
}

/**
 * Broad daemon persistence teardown for isolated tests only.
 *
 * Production callers must never use this helper: it deliberately ignores lifecycle ownership.
 */
export async function clearDaemonStateForTests(options: Readonly<{
  includeLockFile?: boolean;
}> = {}): Promise<void> {
  const includeLockFile = options.includeLockFile ?? true;
  if (existsSync(configuration.daemonStateFile)) {
    await unlink(configuration.daemonStateFile);
  }
  await cleanupAtomicWriteTempFiles(configuration.daemonStateFile);
  if (existsSync(configuration.connectedServiceBrokerStateFile)) {
    await unlink(configuration.connectedServiceBrokerStateFile);
  }
  await cleanupAtomicWriteTempFiles(configuration.connectedServiceBrokerStateFile);
  await cleanupLegacyDaemonStateFilesBestEffort();
  // Also clean up lock file if it exists (for stale cleanup)
  if (includeLockFile && existsSync(configuration.daemonLockFile)) {
    try {
      await unlink(configuration.daemonLockFile);
    } catch {
      // Lock file might be held by running daemon, ignore error
    }
  }
}

/**
 * Reclaim a departed publication through the exact-owner file primitive. Stop observers
 * capture the lock before probing control; a replaced lock or state cancels cleanup.
 * Live, access-denied and uninspectable PIDs stay protected by the shared signal probe.
 */
export async function reclaimDeadDaemonPublication(options: Readonly<{
  stateFile?: string;
  expectedState?: Readonly<{ pid: number; httpPort: number; startedAt?: number; controlToken?: string }> | null;
  expectedPid?: number;
  expectedLockRaw?: string | null;
}> = {}): Promise<boolean> {
  const stateFile = options.stateFile ?? configuration.daemonStateFile;
  const lockFile = `${stateFile}.lock`;
  const readOptional = (path: string): string | null => {
    try { return readFileSync(path, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  try {
    const lockRaw = options.expectedLockRaw === undefined ? readOptional(lockFile) : options.expectedLockRaw;
    const expected = options.expectedState ?? null;
    const lockPid = lockRaw === null ? null : Number(lockRaw.trim());
    const pid = expected?.pid ?? lockPid;
    if (options.expectedPid !== undefined && pid !== options.expectedPid) return false;
    if (!pid || !Number.isSafeInteger(pid) || pid <= 0 || isPidAliveBySignal(pid)) return false;
    if (lockRaw !== null && lockPid !== pid) return false;
    if (readOptional(lockFile) !== lockRaw) return false;
    const stateRaw = readOptional(stateFile);
    if (stateRaw !== null) {
      const parsed = DaemonLocallyPersistedStateSchema.safeParse(JSON.parse(stateRaw));
      if (!parsed.success || !expected) return false;
      const current = normalizeDaemonState(parsed.data);
      if (current.pid !== expected.pid || current.httpPort !== expected.httpPort
        || current.controlToken !== expected.controlToken
        || (expected.startedAt !== undefined && current.startedAt !== expected.startedAt)) return false;
      const reclaimed = await reclaimJsonOwnerFileLockSnapshot(stateFile, stateRaw, async (quarantinePath) => {
        const raw = await readFile(quarantinePath, 'utf8');
        if (isPidAliveBySignal(pid) || readOptional(lockFile) !== lockRaw) throw new Error('Daemon owner changed during cleanup');
        return raw;
      });
      if (reclaimed !== 'reclaimed') return false;
    } else if (expected) {
      // A daemon may have completed its own publication cleanup already.
      if (readOptional(lockFile) !== lockRaw) return false;
    }
    if (lockRaw === null) return true;
    return await reclaimJsonOwnerFileLockSnapshot(lockFile, lockRaw, async (quarantinePath) => {
      const raw = await readFile(quarantinePath, 'utf8');
      if (isPidAliveBySignal(pid) || readOptional(stateFile) !== null) throw new Error('Daemon publication changed during cleanup');
      return raw;
    }) === 'reclaimed';
  } catch {
    return false;
  }
}

/** Acquire the exclusive lifecycle lock, retaining live or unverified owners. */
export async function acquireDaemonLock(
  maxAttempts: number = 5,
  delayIncrementMs: number = 200
): Promise<FileHandle | null> {
  const { classifyDaemonLifecycleProcessByPid } = await import('@/daemon/doctor');
  await mkdir(dirname(configuration.daemonLockFile), { recursive: true });

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      // Prefer the string flag form for Windows Bun-compiled binaries, which mis-handle numeric O_EXCL flags.
      const fileHandle = await open(
        configuration.daemonLockFile,
        'wx',
        0o600
      );
      const intendedOwnerRaw = String(process.pid);
      try {
        // Write PID to lock file for debugging.
        await fileHandle.writeFile(intendedOwnerRaw);
      } catch (error) {
        await fileHandle.close().catch(() => {});
        const cleanup = await reclaimJsonOwnerFileLockSnapshot(
          configuration.daemonLockFile,
          intendedOwnerRaw,
        ).catch(() => 'ownership_unknown' as const);
        if (cleanup !== 'reclaimed') {
          return null;
        }
        throw error;
      }
      return fileHandle;
    } catch (error: any) {
      if (error.code === 'EEXIST') {
        // Lock file exists, check if process is still running
        try {
          const observedRaw = readFileSync(configuration.daemonLockFile, 'utf-8');
          const lockPid = observedRaw.trim();
          if (lockPid && !isNaN(Number(lockPid))) {
            const pid = Number(lockPid);
            const reclaimObservedOwner = async (): Promise<boolean> => (
              await reclaimJsonOwnerFileLockSnapshot(
                configuration.daemonLockFile,
                observedRaw,
              ).catch(() => 'ownership_unknown' as const)
            ) === 'reclaimed';

            const creatorRecord = readDaemonLockCreatorRecord(pid);

            // Raw PID bytes cannot distinguish stale PID reuse from another live acquisition in
            // this process (including concurrent self-restart handoff callers). Preserve fail-closed
            // unless the lock's creator recorded another process instance.
            if (pid === process.pid) {
              if (isDaemonProcessInstanceReplaced(pid, creatorRecord) && await reclaimObservedOwner()) {
                continue;
              }
              return null;
            }

            const processExists = isPidAliveBySignal(pid);
            if (processExists) {
              // PID reuse safety: only treat the lock as valid if the PID looks like a happier daemon.
              // Otherwise a recycled PID can wedge daemon startup forever.
              const ownerProcess = await classifyDaemonLifecycleProcessByPid(pid, creatorRecord)
                .catch(() => ({ kind: 'unknown' as const }));
              if (ownerProcess.kind === 'unknown') {
                // We can see the PID exists, but we can't reliably classify the process.
                // Be conservative and treat the lock as valid to avoid starting a second daemon instance.
                return null;
              }
              if (ownerProcess.kind === 'not_daemon') {
                if (await reclaimObservedOwner()) {
                  continue;
                }
                return null;
              }
            } else {
              // Process doesn't exist, remove stale lock
              if (await reclaimObservedOwner()) {
                continue;
              }
              return null;
            }
          } else if (attempt > 1) {
            const info = await stat(configuration.daemonLockFile).catch(() => null);
            const isOldIncompletePublication = info !== null
              && Date.now() - info.mtimeMs >= 5_000;
            if (isOldIncompletePublication) {
              const cleanup = await reclaimJsonOwnerFileLockSnapshot(
                configuration.daemonLockFile,
                observedRaw,
              ).catch(() => 'ownership_unknown' as const);
              if (cleanup === 'reclaimed') {
                continue;
              }
              return null;
            }
          }
        } catch {
          // Can't read lock file, might be corrupted
        }
      }

      if (attempt === maxAttempts) {
        return null;
      }
      const delayMs = attempt * delayIncrementMs;
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  return null;
}

/**
 * Release daemon lock by closing handle and deleting lock file
 */
export async function releaseDaemonLock(lockHandle: FileHandle): Promise<void> {
  try {
    await lockHandle.close();
  } catch { }

  try {
    if (existsSync(configuration.daemonLockFile)) {
      const observedRaw = readFileSync(configuration.daemonLockFile, 'utf-8');
      if (observedRaw.trim() === String(process.pid)) {
        await reclaimJsonOwnerFileLockSnapshot(
          configuration.daemonLockFile,
          observedRaw,
        );
      }
    }
  } catch { }
}
