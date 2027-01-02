import { SessionSpawnLaunchErrorV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import type { HeldWorkflowRunV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import type { WorkflowRunProviderSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { RotatedAccountContentCredentialV1Schema } from '@happier-dev/protocol/account/encryptionMode';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { readXWingDraft11PublicKeyBase64 } from '@happier-dev/protocol/crypto/xWingDraft11';
/**
 * Minimal persistence functions for Happier CLI
 * 
 * Handles settings and private key storage in ~/.happier/ or local .happier/
 */

import { randomUUID, type Hash } from 'node:crypto'
import tweetnacl from 'tweetnacl';
import { isDeepStrictEqual } from 'node:util';
import { FileHandle } from 'node:fs/promises'
import { readFile, writeFile, mkdir, open, unlink, rename, stat, chmod, readdir } from 'node:fs/promises'
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, type Stats } from 'node:fs'
import { constants } from 'node:fs'
import type { AccountE2eeCustody } from '@happier-dev/sync-client'
import { dirname, join } from 'node:path'
import { resolveDefaultWebappUrl } from '@happier-dev/cli-common/happierCloud';
import { configuration } from './configuration';
import { matchesServerProfileAddress, readActiveServerFromSettingsFile, resolveServerProfileApiUrl } from './configuration/serverSelection';
import { bindStoredCredentialRecoveryHistory } from './api/client/storedCredentialRecoveryHistory';
import { readSettingsFileSnapshot, readSettingsFileSnapshotSync, type SettingsFileSnapshot } from './configuration/settingsFileSnapshot';
import { resolveCliApiToken } from './auth/cliApiToken';
import { resolveDaemonStateCandidatePaths } from './daemon/ownership/daemonOwnershipPaths';
import {
  DaemonPublicReleaseChannelLabelSchema,
  DaemonStartupSourceSchema,
  type DaemonStartupSource,
} from './daemon/ownership/daemonOwnershipMetadata';
import { describeServerSelectionRetry, deriveServerIdFromUrl, isServerIdFilesystemSafe, sanitizeServerIdForFilesystem } from './server/serverId';
import { isLocalishServerUrl } from './server/serverUrlClassification';
import { projectServerProfileObservation, readLegacyProfileObservation, readSavedProfileObservations,
  resolveRetainedHttpsProfileUrl, resolveServerProfileObservationsPath, type SavedProfileObservations } from './server/serverProfileObservationsFile';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import { isPidPresent, isPidProvablyAbsent, parseDaemonLockSnapshot, probeProcessLiveness, type DaemonLockRecord, type DaemonLockSnapshot } from '@happier-dev/cli-common/process';
export type { DaemonLockSnapshot } from '@happier-dev/cli-common/process';
import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';
import { processGenerationProvesReuse } from '@happier-dev/cli-common/processInstance';
import { createServerAddressComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import { DaemonHomeRouteObservationSchema, type DaemonHomeRouteObservation } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import * as z from 'zod/mini';
import { ProcessBirthWitnessSchema } from './processes/census/decodeHelperCensus';
import type { ProcessBirthWitness } from './daemon/processIdentity';
import { decodeBase64, encodeBase64 } from './api/encryption';
import { logger } from './ui/logger';
import { ensureReleasedMachineRegistrationsImported, hasReleasedMachineRegistrationKeys, omitReleasedMachineRegistrationKeys, readMachineRegistration } from './daemon/machineIdentity/machineRegistrationStore';
import { cleanupAtomicWriteTempFiles, cleanupAtomicWriteTempFilesSync, writeJsonAtomicSync } from './utils/fs/writeJsonAtomicSync';
import { RequesterWorkAttributionV1Schema, type RequesterWorkAttributionV1 } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';
import {
  jsonOwnerFileLockSnapshotStillMatches,
  readJsonOwnerFileLockSnapshot,
  reclaimJsonOwnerFileLockSnapshot,
  withJsonOwnerFileLock,
} from './utils/fs/jsonOwnerFileLock';
import { readProcessRunState } from './daemon/processRunState';
import { legacyDaemonLockProvesPidReuse, type DaemonLockFileSnapshot } from './daemon/ownership/legacyDaemonLock';
import { decodeJwtPayload, sameAccountSignIn } from './cloud/decodeJwtPayload';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { ensurePrivateDirectoryPreservingTraversal } from './utils/fs/protectedLocalState';
import { sameFileRevision } from './utils/fs/sameFileRevision';
import { writeFileAtomically } from './utils/fs/writeJsonAtomic';
import { forgetReleasedPlainAccountSettings, readReleasedPlainAccountSettings } from './settings/accountSettings/accountSettingsCache';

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
  if (process.platform !== 'win32') {
    try {
      await ensurePrivateDirectoryPreservingTraversal(configuration.happyHomeDir);
    } catch {
      // Existing home permission repair is best-effort.
    }
  }
}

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
    cleanupAtomicWriteTempFilesSync(legacyPath);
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

const PERSISTENCE_LOCK_TIMEOUT_MS = 5000;
const PERSISTENCE_STALE_LOCK_TIMEOUT_MS = 10000;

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
    /** Exact protocol-owned descriptor observed from this authenticated Home. */
    homeConnectionDescriptor?: import('@happier-dev/protocol').HomeConnectionDescriptorV1
    /** Whether the descriptor is exact or advisory; written by the server profile owner. */
    homeConnectionDescriptorAuthority?: import('@/server/serverProfiles').ServerProfile['homeConnectionDescriptorAuthority']
    clientCertificate?: import('@/server/homeClientCertificateFiles').HomeClientCertificateFiles
  }>
  /** Opt-in startup refresh of stale runners; known active turns are skipped. */
  restartSessionRunnersOnUpdate?: boolean
  plugins?: {
    devWatch?: boolean
  }
  /**
   * Device-local daemon memory settings (schema v5+; stored as an opaque JSON payload).
   * Parsed/normalized by `settings/memorySettings.ts`.
   */
  memory?: unknown
}

function getDefaultSettings(): Settings {
  const profile = configuration.buildDefaultProfile;
  const defaultHome = profile.home;
  const defaultHomeId = defaultHome ? deriveServerIdFromUrl(defaultHome.url) : '';
  return {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    onboardingCompleted: false,
    activeServerId: defaultHomeId,
    servers: defaultHome ? {
      [defaultHomeId]: {
        id: defaultHomeId,
        name: new URL(defaultHome.url).hostname,
        serverUrl: defaultHome.url,
        webappUrl: resolveDefaultWebappUrl(defaultHome.url, profile),
        createdAt: 0,
        updatedAt: 0,
      },
    } : {},
    plugins: {
      devWatch: true,
    },
  };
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
    const DEFAULT_WEBAPP_URL = 'https://cloud.happier.dev';
    const now = Date.now();

    const cloudId = 'cloud';
    migrated.activeServerId = cloudId;
    migrated.servers = {
      [cloudId]: {
        id: cloudId,
        name: 'Happier Cloud',
        // Historical v4 credentials belonged to this endpoint, independent of this build's defaults.
        serverUrl: 'https://api.happier.dev',
        webappUrl: DEFAULT_WEBAPP_URL,
        createdAt: now,
        updatedAt: now,
      },
    };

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
  /** Zero while the lifecycle-lock owner is preparing its local control server. */
  httpPort: number;
  startedAt: number;
  startedWithCliVersion: string;
  startedWithPublicReleaseChannel?: PublicReleaseRingLabel;
  /**
   * The CLI bundle this daemon is executing, and when that bundle was built. The version
   * string above cannot distinguish a current build from one a package build left behind,
   * so these are what tell an operator which bytes are actually running.
   */
  startedWithRuntimeEntrypoint?: string;
  startedWithRuntimeBuiltAt?: string;
  runtimeId?: string;
  daemonExecutionGenerationV1?: string;
  startupSource?: DaemonStartupSource;
  serviceLabel?: string;
  machineId?: string;
  accountId?: string;
  lastHeartbeatAt?: number;
  /**
   * Whether this daemon had completed its machine-control RPC registration as of
   * `lastHeartbeatAt`. Written by the heartbeat, which is the only writer of this record
   * after startup, so the two fields always share one observation instant.
   *
   * A PID probe cannot tell a working daemon from one whose registration never completed —
   * the exact state that read as healthy for 56 minutes on pid 26058 — and this is the fact
   * the daemon already had and was not reporting. Absent means the daemon published no such
   * fact (older daemon, or no heartbeat yet): unknown, never unhealthy.
   */
  machineControlReady?: boolean;
  homeRoute?: DaemonHomeRouteObservation;
  sourceRuntimeReloadRequired?: import("@happier-dev/cli-common/sourceRuntimeEntries").SourceRuntimeDependencyStatus;
  daemonLogPath?: string;
  controlToken?: string;
  /** Offline Session control, available before the full daemon control endpoint. */
  localSessionControl?: Readonly<{ httpPort: number; controlToken: string }>;
  /**
   * This daemon process's birth (pid + native start identity), stamped by the lifecycle-lock owner
   * on every publication. A state left behind by an unclean exit names a pid the OS may recycle;
   * its birth tells the recycled process apart from the daemon (local Session channel admission).
   */
  processBirth?: ProcessBirthWitness;
}

const DaemonLocallyPersistedStateSchemaV2 = lazyZodSchema(() => z.object({
  pid: z.number().check(z.int(), z.positive()),
  httpPort: z.number().check(z.int(), z.nonnegative()),
  startedAt: z.number().check(z.int(), z.nonnegative()),
  startedWithCliVersion: z.string(),
  startedWithPublicReleaseChannel: z.optional(DaemonPublicReleaseChannelLabelSchema),
  startedWithRuntimeEntrypoint: z.optional(z.string().check(z.minLength(1))),
  startedWithRuntimeBuiltAt: z.optional(z.string().check(z.minLength(1))),
  runtimeId: z.optional(z.string().check(z.minLength(1))),
  daemonExecutionGenerationV1: z.optional(z.string().check(z.minLength(1))),
  startupSource: z.optional(DaemonStartupSourceSchema),
  serviceLabel: z.optional(z.string().check(z.minLength(1))),
  machineId: z.optional(z.string().check(z.minLength(1))),
  accountId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  lastHeartbeatAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  machineControlReady: z.optional(z.boolean()),
  homeRoute: z.optional(DaemonHomeRouteObservationSchema),
  sourceRuntimeReloadRequired: z.optional(z.object({
    code: z.literal('SOURCE_RUNTIME_RELOAD_REQUIRED'),
    subtype: z.nonoptional(SessionSpawnLaunchErrorV1Schema.shape.subtype),
  })),
  daemonLogPath: z.optional(z.string()),
  controlToken: z.optional(z.string()),
  localSessionControl: z.optional(z.object({
    httpPort: z.number().check(z.int(), z.positive()),
    controlToken: z.string().check(z.minLength(1)),
  })),
  processBirth: z.optional(ProcessBirthWitnessSchema),
}).check(z.refine(state => state.httpPort > 0 || (
  state.controlToken === undefined && state.startupSource !== undefined
  && state.startedWithPublicReleaseChannel !== undefined && state.machineControlReady === false
), { message: 'A startup publication has no control listener or ready Machine' })));

// Legacy format (string timestamps, no control token).
const DaemonLocallyPersistedStateSchemaLegacy = lazyZodSchema(() => z.object({
  pid: z.number().check(z.int(), z.positive()),
  httpPort: z.number().check(z.int(), z.positive()),
  startTime: z.string(),
  startedWithCliVersion: z.string(),
  lastHeartbeat: z.optional(z.string()),
  daemonLogPath: z.optional(z.string()),
}));

export const DaemonLocallyPersistedStateSchema = lazyZodSchema(() => z.union([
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

async function readSettingsFromDisk(): Promise<{ settings: Settings; needsMigration: boolean }> {
  let content: string;
  try {
    content = await readFile(configuration.settingsFile, 'utf8');
  } catch (error) {
    // Only a confirmed missing file is safe to initialize with defaults.
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { settings: getDefaultSettings(), needsMigration: true };
    throw error;
  }

  const { migrated, needsMigration } = normalizeSettingsData(JSON.parse(content));
  return { settings: { ...getDefaultSettings(), ...migrated }, needsMigration };
}

function normalizeSettingsData(raw: unknown): { migrated: Settings; needsMigration: boolean } {
  if (!raw || typeof raw !== 'object') throw new TypeError('Invalid settings file');
  const schemaVersion = 'schemaVersion' in raw ? Number(raw.schemaVersion ?? 1) : 1;

  // Warn if schema version is newer than supported
  if (schemaVersion > SUPPORTED_SCHEMA_VERSION) {
    logger.warn(
      `Settings file uses schema v${schemaVersion}, newer than the supported v${SUPPORTED_SCHEMA_VERSION}. ` +
      'Update Happier CLI for full functionality.'
    );
  }

  return {
    migrated: serializeSettingsForDisk(migrateSettings(raw, schemaVersion)),
    needsMigration: schemaVersion < SUPPORTED_SCHEMA_VERSION || hasReleasedMachineRegistrationKeys(raw),
  };
}

const normalizedSettings = new WeakMap<SettingsFileSnapshot, Settings>();

function copySettingsFromSnapshot(snapshot: SettingsFileSnapshot): Settings {
  let migrated = normalizedSettings.get(snapshot);
  if (!migrated) {
    // The legacy migration may edit nested rows. Keep bootstrap's raw view intact.
    migrated = normalizeSettingsData(structuredClone(snapshot.raw)).migrated;
    normalizedSettings.set(snapshot, migrated);
  }
  return { ...getDefaultSettings(), ...structuredClone(migrated) };
}

export function readSettingsSync(): Settings {
  return projectSettingsObservations(copySettingsFromSnapshot(readSettingsFileSnapshotSync(configuration.settingsFile)));
}

export async function readSettings(): Promise<Settings> {
  try {
    return copySettingsFromSnapshot(await readSettingsFileSnapshot(configuration.settingsFile));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logger.warn(`Failed to read settings: ${error instanceof Error ? error.message : String(error)}`);
    }
    return getDefaultSettings();
  }
}

export async function readSettingsWithServerProfileObservations(): Promise<Settings> {
  return projectSettingsObservations(await readSettings());
}

function serializeSettingsForDisk(settings: Settings, retireDescriptors = false): Settings {
  const { chromeMode: _retiredChromeMode, lastChangesCursorByAccountId: _legacyCursor,
    lastChangesCursorByServerIdByAccountId: _legacyScopedCursors,
    machineRolesByServerIdByMachineId: _retiredRoles,
    daemonAutoStartWhenRunningHappy: _retiredAutoStart, ...rest } = omitReleasedMachineRegistrationKeys(settings) as Settings & {
      chromeMode?: unknown;
      lastChangesCursorByAccountId?: unknown;
      lastChangesCursorByServerIdByAccountId?: unknown;
      machineRolesByServerIdByMachineId?: unknown;
      daemonAutoStartWhenRunningHappy?: unknown;
    };
  return {
    ...rest,
    ...(rest.servers ? { servers: Object.fromEntries(Object.entries(rest.servers).map(([id, profile]) => {
      // 0.2 timestamps are imported before publication, never written back.
      const { lastUsedAt: _lastUsedAt, deliberateSignOut: _oldSignOut, ...preference } = profile as typeof profile & {
        lastUsedAt?: unknown;
        deliberateSignOut?: unknown;
      };
      if (!retireDescriptors) return [id, preference];
      const { homeConnectionDescriptor: _descriptor, homeConnectionDescriptorAuthority: _authority, ...saved } = preference;
      return [id, saved];
    })) } : {}),
  };
}

export async function writeSettings(settings: Settings): Promise<void> {
  await ensureHappyHomeDirExists();
  // Import predecessor state before a settings publication can retire its source.
  await ensureAccountChangesCursorsImported();
  await ensureServerProfileObservationsImported();
  await ensureReleasedMachineRegistrationsImported();

  await publishProfileDescriptors(await readSettingsWithServerProfileObservations(), settings);

  // Ensure schema version is set before writing
  const settingsWithVersion = serializeSettingsForDisk({
    ...settings,
    schemaVersion: settings.schemaVersion ?? SUPPORTED_SCHEMA_VERSION
  }, true);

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
  const { classifyProcessByPid } = await import('@/daemon/processInspection');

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
  const MAX_LOCK_ATTEMPTS = PERSISTENCE_LOCK_TIMEOUT_MS / LOCK_RETRY_INTERVAL_MS;
  const STALE_LOCK_TIMEOUT_MS = PERSISTENCE_STALE_LOCK_TIMEOUT_MS;
  const EMPTY_LOCK_GRACE_MS = 1000;    // Break empty locks quickly when a process dies before writing its pid

  await ensureHappyHomeDirExists();

  const lockFile = configuration.settingsFile + '.lock';
  const tmpFile = configuration.settingsFile + '.tmp';
  let fileHandle;
  let attempts = 0;
  let lastOwnerPid: number | null = null;

  const parseSettingsLockOwnerPid = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
    return parsed;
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
          lastOwnerPid = parseSettingsLockOwnerPid(lockContents);
          if (lastOwnerPid !== null) {
            // A container restarts its main program with the same PID, so a lock with our own PID from before we started is left over.
            const leftByPredecessor = lastOwnerPid === process.pid
              && (await stat(lockFile)).mtimeMs < Date.now() - process.uptime() * 1000;
            if (leftByPredecessor || !isPidPresent(lastOwnerPid) || (await classifyProcessByPid(lastOwnerPid)).kind === 'not_happy') {
              await unlink(lockFile).catch(() => { });
            }
            continue;
          }

          const stats = await stat(lockFile);
          const staleAfterMs = lockContents.trim().length === 0 ? EMPTY_LOCK_GRACE_MS : STALE_LOCK_TIMEOUT_MS;
          if (Date.now() - stats.mtimeMs > staleAfterMs) {
            await unlink(lockFile).catch(() => { });
          }
        } catch { }
      } else {
        throw err;
      }
    }
  }

  if (!fileHandle) {
    const owner = lastOwnerPid === null ? '' : ` (last observed owner PID ${lastOwnerPid})`;
    throw new Error(`Failed to acquire settings lock after ${PERSISTENCE_LOCK_TIMEOUT_MS / 1000} seconds: ${lockFile}${owner}`);
  }

  try {
    // Never turn a failed read or migration into a destructive defaults write.
    const { settings: current, needsMigration } = await readSettingsFromDisk();
    await ensureAccountChangesCursorsImported();
    await ensureServerProfileObservationsImported();

    if (needsMigration) await ensureReleasedMachineRegistrationsImported();

    // Apply update
    const observations = readSavedProfileObservations(configuration.settingsFile);
    const projected = projectSettingsObservations(current, observations);
    const updated = await updater(projected);
    await publishProfileDescriptors(projected, updated);
    const preferences = withoutInferredProfileUrls(current, projected, updated);
    const saved = serializeSettingsForDisk(preferences, true);
    if (!needsMigration && isDeepStrictEqual(current, saved)) return updated;

    // Ensure directory exists
    await ensureHappyHomeDirExists();

    // Write atomically using rename
    await writeFile(tmpFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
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

const credentialsSchema = lazyZodSchema(() => z.object({
  token: z.optional(z.string()),
  refreshCredential: z.optional(z.string()),
  secret: z.nullish(z.string().check(z.base64())), // Legacy
  recoveryLocator: z.optional(z.string().check(z.refine((value) => readCanonicalPaddedBase64DecodedLength(value) === 32))),
  legacyContentKey: z.optional(z.string().check(z.refine((value) => readCanonicalPaddedBase64DecodedLength(value) === 32))),
  encryption: z.nullish(z.object({
    publicKey: z.string().check(z.base64()),
    machineKey: z.string().check(z.base64()),
    contentRoot: z.optional(z.string().check(z.refine((value) => readCanonicalPaddedBase64DecodedLength(value) === 32))),
    accountXWingPublicKey: z.optional(z.string().check(z.refine(value => readXWingDraft11PublicKeyBase64(value) !== null))),
  })),
  accountXWingPublicKey: z.optional(z.string().check(z.refine((value) => readXWingDraft11PublicKeyBase64(value) !== null))),
  rotatedContent: z.optional(RotatedAccountContentCredentialV1Schema),
  /** This computer's own reclassification of its keys; absent means active. */
  custody: z.optional(z.literal('historical')),
  /** When encryption was turned off, by the newest statement this computer followed. An equal or older one is refused. */
  encryptionOffAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
}).check(z.refine((value) => !value.rotatedContent || (!value.secret && !value.encryption && !value.recoveryLocator))))

export type AccountEncryptionCredentials =
  | {
    type: 'legacy', secret: Uint8Array, recoveryLocator?: Uint8Array, legacyContentKey?: Uint8Array
  }
  | {
    type: 'dataKey', publicKey: Uint8Array, machineKey: Uint8Array, contentRoot?: Uint8Array
  }
  | {
    /** `legacyContentKey` only reads and names what the Account made before the replacement. */
    type: 'rotatedContent', contentRoot: Uint8Array, recoveryLocator: Uint8Array, legacyContentKey?: Uint8Array
  };

/**
 * Invocation-only credential provenance. It is deliberately not persisted:
 * an ordinary stored bearer proves an interactive CLI session. Private Agent
 * Session custody and API Tokens must never inherit present-user authority.
 */
export type CredentialProvenance = 'stored_session' | 'api_token';

type CredentialProvenanceMarker = Readonly<{
  /** Missing provenance is intentionally treated as Account automation. */
  credentialProvenance?: CredentialProvenance;
  /** A requester's own Account X-Wing public key, carried to a Machine that holds none of their keys. */
  accountXWingPublicKey?: Uint8Array;
  /** Private Session custody restricts saved-Home readers; never encoded or transported. */
  requesterSessionCredentialScope?: Readonly<{
    serverId: string;
    serverHttpBaseUrl: string;
    /** Accepted private child custody, not serialized credentials or caller input. */
    requesterSession?: Readonly<{ sessionId: string; attribution: RequesterWorkAttributionV1; homeServerIdentityId?: string;
      /** The daemon's Machine admission for this requester, carried from private custody. */
      machineAdmission?: Readonly<{ custodianAccountId: string; role?: 'use' | 'manage' }> }>;
  }>;
  /** The one Run an encrypted guest's device started here, with the key it chose for it. Never encoded or transported. */
  heldWorkflowRun?: HeldWorkflowRunV1 & Readonly<{ requesterAccountId?: string;
    machineSetupPreset?: import('@happier-dev/protocol/machines/managed/actionsV1').MachineSetupRequesterPresetV1 }>;
  /** In-memory authority of a pressed Workflow using only this installation's credential. */
  pressedWorkflowRun?: Readonly<{ runId: string; requesterAccountId: string; providerSignIns?: WorkflowRunProviderSignInsV1;
    signIns?: import('@happier-dev/protocol/workflows/workflowRunSignInsV1').WorkflowRunSignInsV1;
    launchFacts?: HeldWorkflowRunV1['birth']['launchFacts']; roles?: HeldWorkflowRunV1['birth']['roles'];
    approvalProfiles?: HeldWorkflowRunV1['birth']['approvalProfiles']; launchProfiles?: HeldWorkflowRunV1['birth']['launchProfiles'];
    jobPresetWorkSettings?: HeldWorkflowRunV1['birth']['jobPresetWorkSettings'] }>;
}>;

export type Credentials = CredentialProvenanceMarker & {
  token: string,
  refreshCredential?: string,
  encryption: AccountEncryptionCredentials,
  /** Set only beside `encryption: null` (see TokenOnlyCredentials); typed alike on both members so a
   * spread that replaces `encryption` stays a StoredCredentials. */
  encryptionUnavailable?: import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteFailure,
  /**
   * `historical` comes only from this computer: its explicit custody write bound to the
   * expected credential, or keys 0.2 kept beside a plain Account. A Home's reported mode
   * or a keyless re-auth never sets it. Absent means active.
   */
  accountE2eeCustody?: 'historical',
  encryptionOffAtMs?: number,
}

export type TokenOnlyCredentials = CredentialProvenanceMarker & {
  token: string;
  refreshCredential?: string;
  encryption: null;
  /** Keys withheld from one admitted invocation: every opener answers with this cause. Never encoded. */
  encryptionUnavailable?: import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteFailure;
  /** Kept only beside keys (see Credentials); typed alike on both members so a spread stays a StoredCredentials. */
  accountE2eeCustody?: 'historical';
  encryptionOffAtMs?: number;
}

export type StoredCredentials = Credentials | TokenOnlyCredentials;

/** Called only by admitted/private-custody owners, never by the serialized credential decoder. */
export function bindRequesterSessionCredentialScope(credentials: StoredCredentials,
  scope: NonNullable<StoredCredentials['requesterSessionCredentialScope']>): StoredCredentials {
  const existing = credentials.requesterSessionCredentialScope;
  if (existing) {
    if (existing.serverId !== scope.serverId || existing.serverHttpBaseUrl !== scope.serverHttpBaseUrl) {
      throw new Error('requester_session_credential_scope_mismatch');
    }
    if (scope.requesterSession && !isDeepStrictEqual(existing.requesterSession, scope.requesterSession)) {
      throw new Error('requester_session_credential_scope_mismatch');
    }
    return credentials;
  }
  const requesterSession = scope.requesterSession ? Object.freeze({
    sessionId: scope.requesterSession.sessionId,
    attribution: Object.freeze(RequesterWorkAttributionV1Schema.parse(scope.requesterSession.attribution)),
    ...(scope.requesterSession.homeServerIdentityId ? { homeServerIdentityId: scope.requesterSession.homeServerIdentityId } : {}),
    ...(scope.requesterSession.machineAdmission ? { machineAdmission: Object.freeze({ ...scope.requesterSession.machineAdmission }) } : {}),
  }) : undefined;
  Object.defineProperty(credentials, 'requesterSessionCredentialScope', {
    value: Object.freeze({ ...scope, ...(requesterSession ? { requesterSession } : {}) }),
    enumerable: false, writable: false, configurable: false,
  });
  return credentials;
}

/** Called only by the opener of the guest's sealed start and by the private custody that keeps it. */
export function bindHeldWorkflowRun(credentials: StoredCredentials, run: NonNullable<StoredCredentials['heldWorkflowRun']>): StoredCredentials {
  return Object.defineProperty(credentials, 'heldWorkflowRun', { value: Object.freeze({ runId: run.runId, birth: Object.freeze({ ...run.birth }),
    ...(run.requesterAccountId ? { requesterAccountId: run.requesterAccountId } : {}),
    ...(run.replaySourceKey ? { replaySourceKey: Object.freeze({ ...run.replaySourceKey }) } : {}),
    ...(run.savedSources ? { savedSources: run.savedSources } : {}),
    ...(run.machineSetupPreset ? { machineSetupPreset: run.machineSetupPreset } : {}),
    ...(run.stepApprovalAccountMlDsa65Pk ? { stepApprovalAccountMlDsa65Pk: run.stepApprovalAccountMlDsa65Pk } : {}) }),
    enumerable: false, writable: false, configurable: false });
}

/** Preserve invocation-only context while a host parser validates/clones the
 * credential bytes. Serialized/authored scope properties are not custody and
 * must not downgrade into an interactive stored-session identity. */
export function preserveStoredCredentialsHostContext(source: unknown, normalized: StoredCredentials): StoredCredentials {
  if (!source || typeof source !== 'object' || !('token' in source) || source.token !== normalized.token) return normalized;
  const scope = Object.getOwnPropertyDescriptor(source, 'requesterSessionCredentialScope');
  if (scope) {
    const value: unknown = scope.value;
    if (scope.enumerable !== false || scope.writable !== false || scope.configurable !== false
      || !('value' in scope) || !value || typeof value !== 'object' || !Object.isFrozen(value)) return normalized;
    Object.defineProperty(normalized, 'requesterSessionCredentialScope', scope);
  }
  const provenance = Object.getOwnPropertyDescriptor(source, 'credentialProvenance');
  if (provenance && 'value' in provenance
    && (provenance.value === 'stored_session' || provenance.value === 'api_token')) {
    Object.defineProperty(normalized, 'credentialProvenance', provenance);
  }
  return normalized;
}

/** Decode access.key or a validated subset of its fields from private Session custody. */
export function decodeStoredCredentials(value: unknown): StoredCredentials | null {
  const parsed = credentialsSchema.safeParse(value);
  return parsed.success ? decodeValidatedStoredCredentials(parsed.data) : null;
}

function decodeValidatedStoredCredentials(credentials: z.infer<typeof credentialsSchema>): StoredCredentials | null {
  if (!credentials.token) return null;
  const encryption: AccountEncryptionCredentials | null = credentials.secret
    ? { type: 'legacy', secret: decodeBase64(credentials.secret),
        ...(credentials.recoveryLocator ? { recoveryLocator: decodeBase64(credentials.recoveryLocator),
          ...(credentials.legacyContentKey ? { legacyContentKey: decodeBase64(credentials.legacyContentKey) } : {}) } : {}) }
    : credentials.encryption
      ? { type: 'dataKey', publicKey: decodeBase64(credentials.encryption.publicKey), machineKey: decodeBase64(credentials.encryption.machineKey),
          ...(credentials.encryption.contentRoot ? { contentRoot: decodeBase64(credentials.encryption.contentRoot) } : {}),
        }
      : credentials.rotatedContent
        ? { type: 'rotatedContent', contentRoot: decodeBase64(credentials.rotatedContent.contentRoot),
            recoveryLocator: decodeBase64(credentials.rotatedContent.recoveryLocator),
            ...(credentials.legacyContentKey ? { legacyContentKey: decodeBase64(credentials.legacyContentKey) } : {}) }
        : null;
  const accountXWingPublicKey = credentials.accountXWingPublicKey ?? credentials.encryption?.accountXWingPublicKey;
  return { token: credentials.token, ...(credentials.refreshCredential ? { refreshCredential: credentials.refreshCredential } : {}),
    ...(accountXWingPublicKey ? { accountXWingPublicKey: decodeBase64(accountXWingPublicKey) } : {}),
    encryption, ...(encryption && credentials.custody ? { accountE2eeCustody: credentials.custody } : {}),
    ...(encryption && credentials.encryptionOffAtMs !== undefined ? { encryptionOffAtMs: credentials.encryptionOffAtMs } : {}),
    credentialProvenance: 'stored_session' };
}

/** Any in-hand credential: custody is read from what the caller holds, not from disk. */
export type AccountE2eeCustodyHolder = Readonly<{ token?: string; encryption: unknown; accountE2eeCustody?: 'historical'; heldWorkflowRun?: HeldWorkflowRunV1 }>;

/** The custody input to the shared Account mode admission decision. */
export function readAccountE2eeCustody(credentials: AccountE2eeCustodyHolder): AccountE2eeCustody {
  if (!credentials.encryption) return 'absent';
  return credentials.accountE2eeCustody === 'historical' ? 'historical' : 'active';
}

/**
 * Custody of the Account E2EE material this computer stores beside `token`.
 * A bearer no stored credential holds carries no keys here: API tokens and
 * private Session custody are read through their own exact owners.
 */
export async function readAccountE2eeCustodyForToken(token: string): Promise<AccountE2eeCustody> {
  if (sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined || resolveCliApiToken()) {
    const scoped = await readStoredCredentials().catch(() => null);
    if (scoped?.token === token) return readAccountE2eeCustody(scoped);
    if (sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) return 'absent';
  }
  const stored = await readStoredSignInForToken(token);
  return stored ? readAccountE2eeCustody(stored.credentials) : 'absent';
}

export type StoredSignIn = Readonly<{ serverId: string; credentials: StoredCredentials }>;

/** The saved Home whose stored sign-in is this bearer's. A Session's private custody names none. */
export async function readStoredSignInForToken(token: string): Promise<StoredSignIn | null> {
  if (sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) return null;
  const serverIds = await readdir(configuration.serversDir).catch(() => [] as string[]);
  for (const serverId of new Set([configuration.activeServerId, ...serverIds, 'cloud'])) {
    const credentials = await readStoredCredentialCustodyForServerId(serverId).catch(() => null);
    if (credentials && sameAccountSignIn(credentials.token, token)) return { serverId, credentials };
  }
  return null;
}

/** A Plain Account may keep keys this computer explicitly marked historical. They still read
 * older content elsewhere, but a Plain call runs without them. Unmarked keys stay in place, so
 * the mode check still refuses a Home that reports Plain for an Account with active keys. */
export function withoutHistoricalAccountKeys(credentials: StoredCredentials): StoredCredentials {
  if (readAccountE2eeCustody(credentials) !== 'historical') return credentials;
  const { encryption: _keys, accountE2eeCustody: _custody, ...signIn } = Object.getOwnPropertyDescriptors(
    credentials as StoredCredentials & Pick<Credentials, 'accountE2eeCustody'>);
  // Descriptors keep the private Session scope, which an object spread would drop.
  return Object.defineProperties({ encryption: null }, signIn) as StoredCredentials;
}

/**
 * The person's explicit reclassification of this computer's keys; the bytes never change. `encryptionOffAtMs` names
 * the statement of their choice it follows, and only a newer one than the last counts.
 */
export async function writeAccountE2eeCustodyForServerId(
  serverIdRaw: string,
  expectedToken: string,
  custody: 'active' | 'historical',
  encryptionOffAtMs?: number,
): Promise<boolean> {
  const serverId = serverIdRaw.trim();
  if (!isServerIdFilesystemSafe(serverId) || sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) return false;
  return withProfileCredentialMutation(serverId, async (path) => {
    const stored = await readStoredProfileCredentialFile(serverId, path, 'custody');
    if (!stored?.encryption || stored.token !== expectedToken) return false;
    // A newer statement is saved also when the keys are history already, so it can't count after encryption is on again.
    if (encryptionOffAtMs !== undefined && encryptionOffAtMs <= (stored.encryptionOffAtMs ?? -1)) return readAccountE2eeCustody(stored) === custody;
    await writeProfileCredentialFile(serverId, path, { ...stored, accountE2eeCustody: custody === 'historical' ? 'historical' : undefined,
      ...(encryptionOffAtMs === undefined ? {} : { encryptionOffAtMs }) });
    return true;
  });
}

export function encodeStoredCredentials(credentials: StoredCredentials): z.infer<typeof credentialsSchema> & Pick<StoredCredentials, 'token'> {
  const custody = credentials.encryption ? {
    ...(credentials.accountE2eeCustody === 'historical' ? { custody: 'historical' as const } : {}),
    ...(credentials.encryptionOffAtMs !== undefined ? { encryptionOffAtMs: credentials.encryptionOffAtMs } : {}),
  } : {};
  const refresh = credentials.refreshCredential ? { refreshCredential: credentials.refreshCredential } : {};
  if (credentials.encryption?.type === 'rotatedContent') {
    return { token: credentials.token, rotatedContent: {
      contentRoot: encodeBase64(credentials.encryption.contentRoot),
      recoveryLocator: encodeBase64(credentials.encryption.recoveryLocator),
    }, ...(credentials.encryption.legacyContentKey ? { legacyContentKey: encodeBase64(credentials.encryption.legacyContentKey) } : {}),
      ...refresh, ...custody };
  }
  return credentials.encryption?.type === 'legacy'
    ? { token: credentials.token, secret: encodeBase64(credentials.encryption.secret),
        ...(credentials.encryption.recoveryLocator ? { recoveryLocator: encodeBase64(credentials.encryption.recoveryLocator),
          ...(credentials.encryption.legacyContentKey ? { legacyContentKey: encodeBase64(credentials.encryption.legacyContentKey) } : {}) } : {}),
        ...refresh, ...custody }
    : credentials.encryption?.type === 'dataKey'
      ? { token: credentials.token, encryption: {
          publicKey: encodeBase64(credentials.encryption.publicKey), machineKey: encodeBase64(credentials.encryption.machineKey),
          ...(credentials.encryption.contentRoot ? { contentRoot: encodeBase64(credentials.encryption.contentRoot) } : {}),
        }, ...refresh, ...custody }
      : { token: credentials.token, ...refresh };
}

/** What a requester's sign-in sends to a Machine: the bearer and the Account's public X-Wing key, never a private key. */
export async function encodeRequesterCredentials(credentials: StoredCredentials): Promise<Readonly<{
  token: string;
  accountXWingPublicKey?: string;
}>> {
  if (readAccountE2eeCustody(credentials) === 'historical') return { token: credentials.token };
  // The receiver seals this Account's own new records (an Ask) only to the key the Home's signed proof names.
  const { readOwnAccountXWingPublicKey } = await import('./api/encryption/resourceDataKey');
  const accountXWingPublicKey = await readOwnAccountXWingPublicKey(credentials);
  return { token: credentials.token, ...(accountXWingPublicKey ? { accountXWingPublicKey: encodeBase64(accountXWingPublicKey) } : {}) };
}

/** Local Session, Run and Sync files. Keys are kept only for the Machine's own person; another person's file holds the sign-in. */
export async function encodeRequesterCustodyCredentials(credentials: StoredCredentials, ownMachine: boolean): Promise<
  Awaited<ReturnType<typeof encodeRequesterCredentials>> & Readonly<{
    encryption?: Readonly<{ publicKey: string; machineKey: string; accountXWingPublicKey?: string }>;
    rotatedContent?: ReturnType<typeof encodeStoredCredentials>['rotatedContent'];
  }>> {
  const { token, accountXWingPublicKey } = await encodeRequesterCredentials(credentials);
  const { encryption } = credentials;
  if (!ownMachine || !encryption || readAccountE2eeCustody(credentials) !== 'active') {
    return { token, ...(accountXWingPublicKey ? { accountXWingPublicKey } : {}) };
  }
  if (encryption.type === 'rotatedContent') {
    return { token, rotatedContent: encodeStoredCredentials(credentials).rotatedContent };
  }
  const machineKey = resolveAccountContentSecretKey(encryption);
  return { token, encryption: { machineKey: encodeBase64(machineKey),
    publicKey: encodeBase64(encryption.type === 'dataKey' ? encryption.publicKey : tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey),
    ...(accountXWingPublicKey ? { accountXWingPublicKey } : {}) } };
}

export class CliReloginRequiredError extends Error {
  readonly code = 'cli_relogin_required';

  constructor() {
    super('Happier updated how the CLI signs in. Please run `happier auth login` again.');
    this.name = 'CliReloginRequiredError';
  }
}

function sameCredentialBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength
    && left.every((value, index) => value === right[index]);
}

/** Append stored encryption material to the hash for in-flight reuse. */
export function appendStoredEncryptionMaterial(hash: Hash, encryption: StoredCredentials['encryption']): void {
  if (encryption === null) {
    hash.update('plain\0');
    return;
  }
  const length = Buffer.allocUnsafe(4);
  const append = (bytes: Uint8Array | undefined) => {
    // All stored key slots are bounded. Reserve an out-of-range length for absence.
    length.writeUInt32BE(bytes === undefined ? 0xFFFF_FFFF : bytes.byteLength);
    hash.update(length);
    if (bytes !== undefined) hash.update(bytes);
  };
  switch (encryption.type) {
    case 'legacy':
      hash.update('legacy\0');
      append(encryption.secret);
      append(encryption.recoveryLocator);
      append(encryption.legacyContentKey);
      break;
    case 'dataKey':
      hash.update('dataKey\0');
      append(encryption.publicKey);
      append(encryption.machineKey);
      append(encryption.contentRoot);
      break;
    case 'rotatedContent':
      hash.update('rotatedContent\0');
      append(encryption.contentRoot);
      append(encryption.recoveryLocator);
      append(encryption.legacyContentKey);
      break;
  }
}

/** Exact current credential identity used by credential-refreshing operation owners. */
export function sameStoredCredentials(
  left: StoredCredentials,
  right: StoredCredentials | null | undefined,
): boolean {
  if (!right || left.token !== right.token || left.refreshCredential !== right.refreshCredential
    || left.credentialProvenance !== right.credentialProvenance) return false;
  if (left.requesterSessionCredentialScope?.serverId !== right.requesterSessionCredentialScope?.serverId
    || left.requesterSessionCredentialScope?.serverHttpBaseUrl !== right.requesterSessionCredentialScope?.serverHttpBaseUrl) return false;
  if (left.encryption === null || right.encryption === null) return left.encryption === right.encryption;
  if (readAccountE2eeCustody(left) !== readAccountE2eeCustody(right)) return false;
  if (left.encryption.type === 'legacy' && right.encryption.type === 'legacy') {
    return sameCredentialBytes(left.encryption.secret, right.encryption.secret)
      && (left.encryption.recoveryLocator && right.encryption.recoveryLocator
        ? sameCredentialBytes(left.encryption.recoveryLocator, right.encryption.recoveryLocator)
        : left.encryption.recoveryLocator === right.encryption.recoveryLocator)
      && (left.encryption.legacyContentKey && right.encryption.legacyContentKey
        ? sameCredentialBytes(left.encryption.legacyContentKey, right.encryption.legacyContentKey)
        : left.encryption.legacyContentKey === right.encryption.legacyContentKey);
  }
  if (left.encryption.type === 'dataKey' && right.encryption.type === 'dataKey') {
    return sameCredentialBytes(left.encryption.publicKey, right.encryption.publicKey)
      && sameCredentialBytes(left.encryption.machineKey, right.encryption.machineKey)
      && (left.encryption.contentRoot && right.encryption.contentRoot
        ? sameCredentialBytes(left.encryption.contentRoot, right.encryption.contentRoot)
        : left.encryption.contentRoot === right.encryption.contentRoot);
  }
  if (left.encryption.type === 'rotatedContent' && right.encryption.type === 'rotatedContent') {
    return sameCredentialBytes(left.encryption.contentRoot, right.encryption.contentRoot)
      && sameCredentialBytes(left.encryption.recoveryLocator, right.encryption.recoveryLocator)
      && (left.encryption.legacyContentKey && right.encryption.legacyContentKey
        ? sameCredentialBytes(left.encryption.legacyContentKey, right.encryption.legacyContentKey)
        : left.encryption.legacyContentKey === right.encryption.legacyContentKey);
  }
  return false;
}

/**
 * Whether the sign-in a Session was launched with is still the stored one. The launch projection
 * (`readStoredCredentials` in plugins/runtime/runtimeCore/plugin/sessionLaunch.ts) never carries the
 * refresh credential, so its absence is no evidence that the sign-in was replaced. A renewed token
 * of the same sign-in is still that sign-in. Every other carried field stays exact.
 */
export function sameSessionLaunchCredentials(
  launched: StoredCredentials,
  stored: StoredCredentials | null | undefined,
): boolean {
  if (!stored || !sameAccountSignIn(launched.token, stored.token)) return false;
  const { refreshCredential } = launched;
  const current = preserveStoredCredentialsHostContext(stored, { ...stored, refreshCredential });
  current.token = launched.token;
  return sameStartedSignIn(launched, current);
}

/**
 * Only the credential reader may attest an interactive stored CLI session.
 * Private Agent Session custody is not an interactive terminal sign-in, even
 * when it borrows that sign-in's bearer. Synthetic/legacy callers without this
 * marker likewise fail closed as automation.
 */
export function hasStoredSessionCredentialProvenance(
  credentials: StoredCredentials | null | undefined,
): boolean {
  return credentials?.credentialProvenance === 'stored_session'
    && !credentials.requesterSessionCredentialScope?.requesterSession;
}

/**
 * This computer's own stored CLI sign-in: a paired terminal, or the Account sign-in of a recovery-key or
 * password login. Home ties it to the Machine when the Machine registers and decides with that binding.
 */
export function isMachineCliSignIn(credentials: StoredCredentials | null | undefined): boolean {
  if (!credentials || !hasStoredSessionCredentialProvenance(credentials)) return false;
  const signIn = readAuthTokenProvenance(decodeJwtPayload(credentials.token), { allowLegacyHome: true });
  return signIn?.provenance.kind === 'terminal' || signIn?.provenance.kind === 'account' && !signIn.legacy;
}

/** A paired sign-in from 0.2: it holds the older content key, never the Account key. */
export function startedWithoutAccountKey(started: StoredCredentials | undefined): boolean {
  return started?.encryption?.type === 'dataKey' && !started.encryption.contentRoot;
}

/** This computer saved the Account key after the daemon read its sign-in. Only a fresh daemon uses it everywhere. */
export function receivedAccountKeyAfterStart(started: StoredCredentials | undefined, stored: StoredCredentials): boolean {
  return startedWithoutAccountKey(started)
    && stored.encryption?.type === 'dataKey' && stored.encryption.contentRoot !== undefined;
}

/** The daemon works with keys it read at its start: the Account key arrived since, or encryption was turned off or on again. */
export function accountKeyUseChangedAfterStart(started: StoredCredentials | undefined, stored: StoredCredentials): boolean {
  return receivedAccountKeyAfterStart(started, stored) || Boolean(started?.encryption && stored.encryption
    && readAccountE2eeCustody(started) !== readAccountE2eeCustody(stored));
}

/**
 * Whether the sign-in a process or Session started with is still the stored one. Saving the Account key to it, or
 * turning encryption off or on again, replaces nothing: the person, the token and every key it had must be the same.
 */
export function sameStartedSignIn(started: StoredCredentials, stored: StoredCredentials | null | undefined): boolean {
  if (!stored || !accountKeyUseChangedAfterStart(started, stored)) return sameStoredCredentials(started, stored);
  const encryption = stored.encryption?.type === 'dataKey' && receivedAccountKeyAfterStart(started, stored)
    ? { ...stored.encryption, contentRoot: undefined } : stored.encryption;
  return sameStoredCredentials(started, preserveStoredCredentialsHostContext(stored,
    { ...stored, encryption, accountE2eeCustody: started.accountE2eeCustody }));
}

/** Replace the released Machine bearer only while its exact stored recovery custody is current. */
export async function commitMachineRecoverySignIn(
  serverId: string,
  expected: StoredCredentials,
  token: string,
  signal: AbortSignal,
): Promise<boolean> {
  const provenance = readAuthTokenProvenance(decodeJwtPayload(token), { allowLegacyHome: false });
  if (provenance?.provenance.kind !== 'terminal') return false;
  if (!isServerIdFilesystemSafe(serverId) || !hasStoredSessionCredentialProvenance(expected)
    || readAccountE2eeCustody(expected) !== 'active' || expected.encryption?.type !== 'legacy'
    || expected.encryption.recoveryLocator
    || sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) return false;
  return withProfileCredentialMutation(serverId, async (path) => {
    const stored = await readStoredProfileCredentialFile(serverId, path, 'custody');
    if (signal.aborted || configuration.activeServerId !== serverId || !sameStoredCredentials(expected, stored)) return false;
    await writeProfileCredentialFile(serverId, path, { ...expected, token }, { fsync: true });
    await removeMigratedCloudCredentials(serverId, path);
    return true;
  });
}

/** Persists the root against the credential that received it and preserves the installation's v1 key. */
export async function commitMachineContentRootToCredentials(
  serverIdRaw: string,
  expected: StoredCredentials,
  contentRoot: Uint8Array,
): Promise<boolean> {
  const serverId = serverIdRaw.trim();
  if (!isServerIdFilesystemSafe(serverId) || contentRoot.length !== 32
    || !hasStoredSessionCredentialProvenance(expected) || readAccountE2eeCustody(expected) !== 'active'
    || expected.encryption?.type !== 'dataKey'
    || sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) return false;
  if (expected.encryption.contentRoot && !sameCredentialBytes(expected.encryption.contentRoot, contentRoot)) return false;
  const upgraded: StoredCredentials = { ...expected, encryption: { ...expected.encryption, contentRoot } };
  return withProfileCredentialMutation(serverId, async (path) => {
    const stored = await readStoredProfileCredentialFile(serverId, path, 'custody');
    if (sameStoredCredentials(upgraded, stored)) return true;
    if (!sameStoredCredentials(expected, stored)) return false;
    await writeProfileCredentialFile(serverId, path, upgraded, { fsync: true });
    await removeMigratedCloudCredentials(serverId, path);
    return true;
  });
}

export async function readCredentials(): Promise<Credentials | null> {
  const credentials = await readStoredCredentials();
  return credentials?.encryption ? credentials : null;
}

export async function readStoredCredentials(
  options: Readonly<{ serverId?: string | null; forSignIn?: boolean }> = {},
): Promise<StoredCredentials | null> {
  const serverId = options.serverId === undefined ? configuration.activeServerId : options.serverId;
  if (serverId !== null && options.serverId !== undefined && !isServerIdFilesystemSafe(serverId)) return null;
  // Explicit Session custody is authoritative for this child. A missing,
  // unsafe, or mismatched file must never become a custodian/global sign-in.
  const requesterCredentialFile = sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE;
  if (requesterCredentialFile !== undefined) {
    if (serverId === null) return null;
    const { readRequesterSessionCredentialsForChild } = await import('./daemon/sessionEncryption/requesterSessionCustody');
    const credentials = await readRequesterSessionCredentialsForChild(requesterCredentialFile);
    if (options.serverId !== undefined && credentials?.requesterSessionCredentialScope?.serverId !== serverId) return null;
    if (credentials?.requesterSessionCredentialScope?.requesterSession) {
      const { observeProtectedSessionHostAccountCurrentness } = await import('./agent/runtime/lifecycle/sessionHostAccountCurrentness');
      observeProtectedSessionHostAccountCurrentness(credentials);
    }
    return credentials;
  }
  const apiToken = resolveCliApiToken();
  if (apiToken) {
    return {
      token: apiToken,
      encryption: null,
      credentialProvenance: 'api_token',
    };
  }
  if (serverId === null) return null;

  const primaryPath = options.serverId === undefined
    ? configuration.privateKeyFile
    : join(configuration.serversDir, serverId, 'access.key');
  return await readStoredProfileCredentialFile(serverId, primaryPath, 'invocation', options.forSignIn);
}

/**
 * The selected profile owns its saved addresses. A URL-only selection owns a sign-in
 * when there is no readable binding to another address.
 */
async function allowsStoredCredentialHome(
  serverId: string,
  options: Readonly<{ serverUrl?: string; bind?: true }> = {},
): Promise<boolean> {
  const active = serverId === configuration.activeServerId;
  if (options.serverUrl !== undefined) {
    const saved = readActiveServerFromSettingsFile(configuration.settingsFile)?.servers[serverId];
    if (saved) return matchesServerProfileAddress(saved, options.serverUrl);
  } else {
    // ID-only operations on another profile are local custody operations. The
    // consumer already selected that profile or holds its admitted Home route.
    if (!active) return true;
    if (configuration.unboundHomeAddress) return false;
    if (configuration.activeHomeIsSaved) return true;
  }

  try {
    const address = createServerAddressComparableKey(options.serverUrl ?? configuration.serverUrl);
    const savedAddress = readSavedProfileObservations(configuration.settingsFile)?.[serverId]?.credentialHomeAddress;
    if (savedAddress !== undefined) return savedAddress === address;
    if (!options.bind) return true;
    const observations = await updateServerProfileObservations(current => {
      if (current[serverId]?.credentialHomeAddress !== undefined) return current;
      return { ...current, [serverId]: { ...current[serverId], credentialHomeAddress: address } };
    });
    return observations[serverId]?.credentialHomeAddress === address;
  } catch {
    logger.debug('Could not read or record the Home sign-in address.');
    return true;
  }
}

/** The released URL-to-profile migration must authorize the source before copying it. */
export function bindStoredCredentialToHomeAddress(serverId: string, serverUrl: string): Promise<boolean> {
  return allowsStoredCredentialHome(serverId, { serverUrl, bind: true });
}

export function canBindStoredCredentialToHomeAddress(serverId: string, serverUrl: string): Promise<boolean> {
  return allowsStoredCredentialHome(serverId, { serverUrl });
}

export class StoredSignInAddressConflictError extends Error {
  readonly code = 'stored_sign_in_address_conflict';

  constructor() {
    const instruction = describeServerSelectionRetry(Boolean(process.env.HAPPIER_ACTIVE_SERVER_ID?.trim()));
    super(`This computer keeps a sign-in for another address here. ${instruction} the command again with --server-url <address> --persist.`);
    this.name = 'StoredSignInAddressConflictError';
  }
}

function findStoredProfileCredentialFile(serverId: string, primaryPath: string): string | null {
  const legacyPath = configuration.legacyPrivateKeyFile;
  return existsSync(primaryPath) ? primaryPath : serverId === 'cloud' && existsSync(legacyPath) ? legacyPath : null;
}

type StoredCredentialReadPurpose = 'invocation' | 'custody';

let lastStoredCredentialRevision: Readonly<{
  path: string;
  stats: Stats;
  credentials: z.infer<typeof credentialsSchema>;
}> | undefined;

async function readStoredProfileCredentialFile(
  serverId: string,
  primaryPath: string,
  purpose: StoredCredentialReadPurpose,
  forSignIn = false,
): Promise<StoredCredentials | null> {
  const path = findStoredProfileCredentialFile(serverId, primaryPath);
  if (path) {
    if (!await allowsStoredCredentialHome(serverId, { bind: true })) {
      if (forSignIn) throw new StoredSignInAddressConflictError();
      return null;
    }
    const credentials = await readStoredCredentialsFile(path, purpose);
    if (purpose === 'invocation' && credentials?.encryption
      && credentials.encryption.type !== 'dataKey' && credentials.encryption.recoveryLocator
      && readAccountE2eeCustody(credentials) === 'active' && isMachineCliSignIn(credentials)) {
      const active = serverId === configuration.activeServerId;
      const profile = active ? undefined : (await readSettingsWithServerProfileObservations()).servers?.[serverId];
      const origin = active ? configuration.apiServerUrl : profile && resolveServerProfileApiUrl(profile);
      if (origin) {
        bindStoredCredentialRecoveryHistory(credentials, async () => {
          const { resolveStoredProfileHttpBaseUrl } = await import('./api/client/serverHttpBaseUrl');
          return resolveStoredProfileHttpBaseUrl(serverId, origin);
        }, async serverBaseUrl => {
          if (!await allowsStoredCredentialHome(serverId)
            || !sameStoredCredentials(credentials, await readStoredCredentialsFile(path, purpose))) return null;
          const { readCliAccountPredecessorHistory } = await import('./api/client/accountKvJsonTransport');
          return await readCliAccountPredecessorHistory({ credentials, serverBaseUrl, usage: 'fresh-authority' });
        });
      }
    }
    return credentials;
  }
  if (lastStoredCredentialRevision?.path === primaryPath || (serverId === 'cloud' && lastStoredCredentialRevision?.path === configuration.legacyPrivateKeyFile)) {
    lastStoredCredentialRevision = undefined;
  }
  return null;
}

function credentialServerDir(path: string): string {
  return path === configuration.legacyPrivateKeyFile ? join(configuration.serversDir, 'cloud') : dirname(path);
}

/** Keys 0.2 kept beside a plain Account are history from the first read; a 0.3 key file states its own custody. */
async function withReleasedCustody(
  path: string,
  credentials: z.infer<typeof credentialsSchema>,
): Promise<z.infer<typeof credentialsSchema>> {
  if (credentials.custody || !credentials.token || !(credentials.secret || credentials.encryption)) return credentials;
  return await readReleasedPlainAccountSettings(credentialServerDir(path), credentials.token)
    ? { ...credentials, custody: 'historical' } : credentials;
}

async function readValidatedStoredCredentials(path: string): Promise<z.infer<typeof credentialsSchema>> {
  // Open the file even on a hit so revoked filesystem access still reads as signed out.
  const file = await open(path, 'r');
  try {
    const stats = await file.stat();
    if (!stats.isFile()) throw new TypeError('Expected credential file');
    const cached = lastStoredCredentialRevision;
    if (cached?.path === path && sameFileRevision(cached.stats, stats)) return cached.credentials;
    const content = await file.readFile('utf8');
    // Other readers may have observed the revision while this read was in flight.
    const current = await file.stat();
    const previous = lastStoredCredentialRevision;
    if (sameFileRevision(stats, current) && previous?.path === path && sameFileRevision(previous.stats, current)) {
      return previous.credentials;
    }
    const credentials = await withReleasedCustody(path, credentialsSchema.parse(JSON.parse(content)));
    if (sameFileRevision(stats, current)) lastStoredCredentialRevision = { path, stats, credentials };
    return credentials;
  } finally {
    await file.close();
  }
}

async function readStoredCredentialsFile(path: string, purpose: StoredCredentialReadPurpose): Promise<StoredCredentials | null> {
  try {
    const credentials = await readValidatedStoredCredentials(path);
    if (!credentials.token) return null;
    // The local provenance check can only require a fresh sign-in. Home still
    // verifies every credential, and only a deliberate login replaces the file.
    if (purpose === 'invocation') {
      const payload = decodeJwtPayload(credentials.token);
      if (payload && typeof payload.sub === 'string' && payload.sub.trim()) {
        const provenance = readAuthTokenProvenance(payload, { allowLegacyHome: true });
        if (!provenance || (provenance.legacy && provenance.provenance.kind === 'account')) {
          throw new CliReloginRequiredError();
        }
      }
    }
    return decodeValidatedStoredCredentials(credentials);
  } catch (error) {
    if (error instanceof CliReloginRequiredError) throw error;
    if (lastStoredCredentialRevision?.path === path) lastStoredCredentialRevision = undefined;
    // A file removed between the existence check and the read is ordinary sign-out.
    // Anything else (corrupt JSON, invalid shape, IO) reads as signed out too, but
    // must stay diagnosable. Name only the failure class: a parser message can quote the bearer.
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : null;
    if (code !== 'ENOENT') {
      logger.warnLocalFile('[persistence] Stored credentials are unreadable; treating them as signed out', {
        path, reason: code ?? (error instanceof Error ? error.name : typeof error),
      });
    }
    return null
  }
}

/** Use the exact profile's credential for execution, excluding the invocation's ambient API token. */
export function readStoredCredentialsForServerId(serverId: string): Promise<StoredCredentials | null> {
  return readStoredProfileCredentials(serverId, 'invocation');
}

/** Inspect exact stored material for local custody, migration, or enrollment readback. */
export function readStoredCredentialCustodyForServerId(serverId: string): Promise<StoredCredentials | null> {
  return readStoredProfileCredentials(serverId, 'custody');
}

async function readStoredProfileCredentials(serverIdRaw: string, purpose: StoredCredentialReadPurpose): Promise<StoredCredentials | null> {
  const serverId = String(serverIdRaw ?? '').trim();
  if (!isServerIdFilesystemSafe(serverId)) return null;
  // A saved-Home selector cannot escape the child's authoritative custody or
  // turn its borrowed Account bearer into a present-person terminal sign-in.
  if (sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE !== undefined) {
    return await readStoredCredentials({ serverId });
  }
  const primaryPath = join(configuration.serversDir, serverId, 'access.key');
  return await readStoredProfileCredentialFile(serverId, primaryPath, purpose);
}

/**
 * A new sign-in brings active keys only while the Account is encrypted, so an earlier statement that encryption was
 * turned off can't be meant for it.
 */
async function newSignInKeyTime(serverId: string, path: string): Promise<{ encryptionOffAtMs: number }> {
  const previous = await readStoredProfileCredentialFile(serverId, path, 'custody');
  return { encryptionOffAtMs: Math.max(Date.now(), previous?.encryption && previous.encryptionOffAtMs || 0) };
}

export async function writeCredentialsLegacy(credentials: { secret: Uint8Array, token: string, refreshCredential?: string, recoveryLocator?: Uint8Array, legacyContentKey?: Uint8Array }): Promise<void> {
  await ensureHappyHomeDirExists();
  const serverId = configuration.activeServerId;
  await withProfileCredentialMutation(serverId, async (path) => {
    await writeProfileCredentialFile(serverId, path, { token: credentials.token, ...await newSignInKeyTime(serverId, path),
      ...(credentials.refreshCredential ? { refreshCredential: credentials.refreshCredential } : {}),
      encryption: { type: 'legacy', secret: credentials.secret,
      ...(credentials.recoveryLocator ? { recoveryLocator: credentials.recoveryLocator,
        ...(credentials.legacyContentKey ? { legacyContentKey: credentials.legacyContentKey } : {}) } : {}) } }, { forSignIn: true });
    await removeMigratedCloudCredentials(serverId, path);
  }, configuration.privateKeyFile);
}

export async function writeCredentialsDataKey(credentials: {
  publicKey: Uint8Array;
  machineKey: Uint8Array;
  contentRoot?: Uint8Array;
  token: string;
  refreshCredential?: string;
  accountE2eeCustody?: Credentials['accountE2eeCustody'];
}): Promise<void> {
  const { token, refreshCredential, accountE2eeCustody, ...material } = credentials;
  if (material.contentRoot && material.contentRoot.length !== 32) throw new Error('Invalid Account content root length');
  await ensureHappyHomeDirExists();
  const serverId = configuration.activeServerId;
  await withProfileCredentialMutation(serverId, async (path) => {
    await writeProfileCredentialFile(serverId, path, { token, ...(refreshCredential ? { refreshCredential } : {}),
      ...(accountE2eeCustody ? { accountE2eeCustody } : await newSignInKeyTime(serverId, path)),
      encryption: { ...material, type: 'dataKey' } }, { forSignIn: true });
    await removeMigratedCloudCredentials(serverId, path);
  }, configuration.privateKeyFile);
}

export async function writeRotatedTerminalCredentials(
  token: string,
  encryption: Extract<AccountEncryptionCredentials, { type: 'rotatedContent' }>,
): Promise<void> {
  if (encryption.contentRoot.length !== 32 || encryption.recoveryLocator.length !== 32) {
    throw new Error('Invalid rotated Account credential');
  }
  await ensureHappyHomeDirExists();
  const serverId = configuration.activeServerId;
  await withProfileCredentialMutation(serverId, async (path) => {
    await writeProfileCredentialFile(serverId, path, { token, encryption, ...await newSignInKeyTime(serverId, path) }, { fsync: true, forSignIn: true });
    await removeMigratedCloudCredentials(serverId, path);
  }, configuration.privateKeyFile);
}

export class HistoricalEncryptionIdentityUnavailableError extends Error {
  readonly code = 'HISTORICAL_ENCRYPTION_IDENTITY_UNAVAILABLE' as const;
  constructor() {
    super('The retained encryption key cannot be associated with this Account. Existing credentials were preserved.');
    this.name = 'HistoricalEncryptionIdentityUnavailableError';
  }
}

/** Identity captured before enrollment registration can update the profile's last Account. */
export type TokenOnlyCredentialRefreshOptions = Readonly<{ previousAccountId?: string | null }>;

export async function prepareCredentialsTokenOnlyForServerId(
  serverIdRaw: string,
  credentials: Readonly<{ token: string; refreshCredential?: string }>,
  options: TokenOnlyCredentialRefreshOptions & Readonly<{ forSignIn?: true }> = {},
): Promise<StoredCredentials> {
  const serverId = String(serverIdRaw ?? '').trim();
  const token = String(credentials.token ?? '').trim();
  const refresh = credentials.refreshCredential ? { refreshCredential: credentials.refreshCredential } : {};
  if (!isServerIdFilesystemSafe(serverId) || !token) throw new Error('Invalid server credential target.');
  const accountId = decodeJwtPayload(token)?.sub;
  const primaryPath = join(configuration.serversDir, serverId, 'access.key');
  const path = findStoredProfileCredentialFile(serverId, primaryPath);
  if (!path) return { token, ...refresh, encryption: null };
  if (!await allowsStoredCredentialHome(serverId, { bind: true })) {
    throw options.forSignIn ? new StoredSignInAddressConflictError() : new Error('Not signed in');
  }
  // A failed storage read must not silently erase the retained key.
  const raw = await readFile(path, 'utf8');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { token, ...refresh, encryption: null }; }
  const parsed = credentialsSchema.safeParse(value);
  if (!parsed.success) return { token, ...refresh, encryption: null };
  const previous = await withReleasedCustody(path, parsed.data);
  const retained = decodeStoredCredentials({ ...previous, token });
  if (!retained?.encryption) return { token, ...refresh, encryption: null };
  const encryption = retained.encryption;
  if (encryption.type === 'legacy') {
    if (encryption.secret.length !== 32) return { token, ...refresh, encryption: null };
  } else if (encryption.type === 'dataKey') {
    if (encryption.machineKey.length !== 32 || encryption.publicKey.length !== 32) return { token, ...refresh, encryption: null };
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(encryption.machineKey).publicKey;
    if (!sameCredentialBytes(publicKey, encryption.publicKey)) return { token, ...refresh, encryption: null };
  }
  const previousAccountId = previous.token === undefined
    ? options.previousAccountId !== undefined ? options.previousAccountId
      : (await readMachineRegistration(serverId)).accountId
    : decodeJwtPayload(previous.token)?.sub;
  if (typeof accountId !== 'string' || !accountId.trim()
    || typeof previousAccountId !== 'string' || !previousAccountId.trim()) {
    throw new HistoricalEncryptionIdentityUnavailableError();
  }
  if (previousAccountId.trim() !== accountId.trim()) return { token, ...refresh, encryption: null };
  // A keyless sign-in to the same Account keeps the keys and their custody:
  // an active pin stays active (a Home steering a keyless flow must not
  // reclassify it); only writeAccountE2eeCustodyForServerId does that.
  return { token, ...refresh, encryption, ...(previous.custody === 'historical' ? { accountE2eeCustody: 'historical' as const } : {}),
    ...(previous.encryptionOffAtMs !== undefined ? { encryptionOffAtMs: previous.encryptionOffAtMs } : {}) };
}

export async function writeCredentialsTokenOnly(
  credentials: { token: string; refreshCredential?: string },
  options: TokenOnlyCredentialRefreshOptions = {},
): Promise<void> {
  await ensureHappyHomeDirExists();
  const serverId = configuration.activeServerId;
  await withProfileCredentialMutation(serverId, async (path) => {
    const prepared = await prepareCredentialsTokenOnlyForServerId(serverId, credentials, { ...options, forSignIn: true });
    await writeProfileCredentialFile(serverId, path, prepared, { forSignIn: true });
    await removeMigratedCloudCredentials(serverId, path);
  });
}

/** Save a new sign-in of an exact profile, preserving genuine same-Account key material and its custody. */
export async function writeCredentialsTokenOnlyForServerId(
  serverIdRaw: string,
  credentials: Readonly<{ token: string; refreshCredential?: string }>,
  options: TokenOnlyCredentialRefreshOptions = {},
): Promise<void> {
  const serverId = String(serverIdRaw ?? '').trim();
  await withProfileCredentialMutation(serverId, async (path) => {
    await writeProfileCredentialFile(serverId, path, await prepareCredentialsTokenOnlyForServerId(serverId, credentials, options), { forSignIn: true });
  });
}

/** Saves a new sign-in of an exact profile without changing the active Home. */
export async function writeStoredCredentialsForServerId(
  serverIdRaw: string,
  credentials: StoredCredentials,
  compareBeforeSignIn?: Readonly<{ expected: StoredCredentials | null; signal?: AbortSignal }>,
): Promise<boolean> {
  const serverId = String(serverIdRaw ?? '').trim();
  const token = String(credentials.token ?? '').trim();
  if (!token) throw new Error('Invalid server credential target.');
  return await withProfileCredentialMutation(serverId, async (path) => {
    if (compareBeforeSignIn) {
      const current = await readStoredProfileCredentialFile(serverId, path, 'custody', true);
      const { expected, signal } = compareBeforeSignIn;
      if (signal?.aborted || (expected === null ? current !== null : !sameStoredCredentials(expected, current))) return false;
    }
    await writeProfileCredentialFile(serverId, path, { ...credentials, token }, { forSignIn: true });
    return true;
  });
}

/** Rotate one stored sign-in only while its exact token and refresh credential still match. */
export async function replaceStoredCredentialsForServerIdIfCurrent(
  serverIdRaw: string,
  expected: StoredCredentials,
  replacement: StoredCredentials,
): Promise<StoredCredentials | null> {
  const serverId = String(serverIdRaw ?? '').trim();
  return await withProfileCredentialMutation(serverId, async (path) => {
    const current = await readStoredProfileCredentialFile(serverId, path, 'custody');
    if (!sameStoredCredentials(expected, current)) return current;
    await writeProfileCredentialFile(serverId, path, replacement);
    return replacement;
  });
}

export async function removeStoredCredentialsForServerId(serverIdRaw: string): Promise<void> {
  const serverId = String(serverIdRaw ?? '').trim();
  await withProfileCredentialMutation(serverId, async (path) => {
    if (!await allowsStoredCredentialHome(serverId)) return;
    await unlinkIfPresent(path);
    await forgetSavedHttpHomeIdentity(serverId, path);
  });
}

async function unlinkIfPresent(path: string): Promise<void> {
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

function homeSignOutMarkerPath(credentialPath: string): string {
  return join(dirname(credentialPath), 'signed-out');
}

export async function hasDeliberateHomeSignOut(serverId: string): Promise<boolean> {
  if (!isServerIdFilesystemSafe(serverId)) throw new Error('Invalid server credential target.');
  return await stat(homeSignOutMarkerPath(getProfileCredentialPath(serverId))).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );
}

export async function clearDeliberateHomeSignOut(serverId: string): Promise<void> {
  await withProfileCredentialMutation(serverId, (path) => unlinkIfPresent(homeSignOutMarkerPath(path)),
    getProfileCredentialPath(serverId));
}

function getProfileCredentialPath(serverId: string): string {
  return serverId === configuration.activeServerId
    ? configuration.privateKeyFile
    : join(configuration.serversDir, serverId, 'access.key');
}

export async function clearCredentials(options: Readonly<{ serverId?: string; deliberateSignOut?: true }> = {}): Promise<void> {
  const serverId = options.serverId ?? configuration.activeServerId;
  await withProfileCredentialMutation(serverId, async (path) => {
    if (!await allowsStoredCredentialHome(serverId)) return;
    if (!options.deliberateSignOut) {
      if (existsSync(path)) await unlink(path).catch(() => {});
      await removeMigratedCloudCredentials(serverId, path);
    } else {
      // Publish deliberate intent before the credential disappears, so a new
      // invocation cannot mistake this transition for first-time setup.
      const markerPath = homeSignOutMarkerPath(path);
      const createdMarker = await writeFile(markerPath, '', { flag: 'wx', mode: 0o600 }).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'EEXIST') return false;
          throw error;
        },
      );
      try {
        await removeMigratedCloudCredentials(serverId, path, { requireRemoval: true });
        await unlinkIfPresent(path);
      } catch (error) {
        if (createdMarker) await unlinkIfPresent(markerPath);
        throw error;
      }
    }
    await forgetSavedHttpHomeIdentity(serverId, path);
  }, getProfileCredentialPath(serverId));
}

async function withProfileCredentialMutation<T>(
  serverId: string,
  operation: (path: string) => Promise<T>,
  path = join(configuration.serversDir, serverId, 'access.key'),
): Promise<T> {
  if (!isServerIdFilesystemSafe(serverId)) throw new Error('Invalid server credential target.');
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await bestEffortChmod(directory, 0o700);
  return withJsonOwnerFileLock({
    lockPath: `${path}.lock`, timeoutMs: PERSISTENCE_LOCK_TIMEOUT_MS,
    staleAfterMs: PERSISTENCE_STALE_LOCK_TIMEOUT_MS, errorCode: 'profile_credentials_lock_timeout',
  }, () => operation(path));
}

async function writeProfileCredentialFile(
  serverId: string,
  path: string,
  credentials: StoredCredentials,
  options: Readonly<{ fsync?: boolean; forSignIn?: true }> = {},
): Promise<void> {
  if (!await allowsStoredCredentialHome(serverId, { bind: true })) {
    if (options.forSignIn) throw new StoredSignInAddressConflictError();
    throw new Error('Not signed in');
  }
  const contents = JSON.stringify(encodeStoredCredentials(credentials), null, 2);
  await forgetReleasedPlainAccountSettings(credentialServerDir(path), credentials.token);
  await writeFileAtomically({
    path,
    fsync: options.fsync,
    writeTemporaryFile: (temporaryPath) => writeFile(temporaryPath, contents, { mode: 0o600 }),
  });
  if (options.forSignIn) await unlinkIfPresent(homeSignOutMarkerPath(path));
}

async function removeMigratedCloudCredentials(
  serverId: string,
  path: string,
  options: Readonly<{ requireRemoval?: true }> = {},
): Promise<void> {
  if (serverId !== 'cloud' || configuration.legacyPrivateKeyFile === path) return;
  if (options.requireRemoval) {
    await unlinkIfPresent(configuration.legacyPrivateKeyFile);
  } else if (existsSync(configuration.legacyPrivateKeyFile)) {
    await unlink(configuration.legacyPrivateKeyFile).catch(() => {});
  }
}

/** Device-local usage, trusted Home descriptors and inferred routes share one record owner. */
function readLegacyServerProfileObservations(): SavedProfileObservations {
  let raw: unknown;
  try {
    ({ raw } = readSettingsFileSnapshotSync(configuration.settingsFile));
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  if (!raw || typeof raw !== 'object' || !('servers' in raw)
    || !raw.servers || typeof raw.servers !== 'object') return {};
  return Object.fromEntries(Object.entries(raw.servers).flatMap(([id, profile]: [string, unknown]) => {
    if (!profile || typeof profile !== 'object') return [];
    const observation = readLegacyProfileObservation(profile);
    return Object.keys(observation).length > 0 ? [[id, observation]] : [];
  }));
}

function projectSettingsObservations(
  settings: Settings,
  observations = readSavedProfileObservations(configuration.settingsFile),
): Settings {
  if (!settings.servers || !observations) return settings;
  return { ...settings, servers: Object.fromEntries(Object.entries(settings.servers).map(([id, profile]) =>
    [id, projectServerProfileObservation(observations[id], profile) as typeof profile])) };
}

function withoutInferredProfileUrls(persisted: Settings, projected: Settings, updated: Settings): Settings {
  if (!updated.servers || persisted === projected) return updated;
  return { ...updated, servers: Object.fromEntries(Object.entries(updated.servers).map(([id, profile]) => {
    const original = persisted.servers?.[id];
    const before = projected.servers?.[id];
    const descriptor = profile.homeConnectionDescriptor;
    if (original && !('publicServerUrl' in original) && before && 'publicServerUrl' in before
      && 'publicServerUrl' in profile && profile.publicServerUrl === before.publicServerUrl
      && !(descriptor && typeof profile.publicServerUrl === 'string'
        && resolveRetainedHttpsProfileUrl(profile.publicServerUrl, descriptor.canonicalServerUrl))) {
      const { publicServerUrl: _inferred, ...preferences } = profile;
      return [id, preferences];
    }
    return [id, profile];
  })) };
}

async function updateServerProfileObservations(
  updater: (current: SavedProfileObservations) => SavedProfileObservations,
): Promise<SavedProfileObservations> {
  await ensureHappyHomeDirExists();
  const path = resolveServerProfileObservationsPath(configuration.settingsFile);
  return withJsonOwnerFileLock({ lockPath: `${path}.lock`, timeoutMs: PERSISTENCE_LOCK_TIMEOUT_MS,
    staleAfterMs: PERSISTENCE_STALE_LOCK_TIMEOUT_MS, errorCode: 'server_profile_observations_lock_timeout' }, async () => {
    const stored = readSavedProfileObservations(configuration.settingsFile);
    const current = stored ?? readLegacyServerProfileObservations();
    const next = updater(current);
    if (!stored || !isDeepStrictEqual(current, next)) writeJsonAtomicSync(path, next);
    return next;
  });
}

async function publishProfileDescriptors(previous: Settings, next: Settings): Promise<void> {
  const changes = Object.entries(next.servers ?? {}).flatMap(([id, profile]) => {
    const before = previous.servers?.[id];
    const descriptor = profile.homeConnectionDescriptor;
    const authority = profile.homeConnectionDescriptorAuthority;
    return before && isDeepStrictEqual(descriptor, before.homeConnectionDescriptor)
      && authority === before.homeConnectionDescriptorAuthority ? [] : [{ id, descriptor, authority, existed: Boolean(before) }];
  });
  if (changes.length === 0) return;
  await updateServerProfileObservations(current => {
    const observations = { ...current };
    for (const { id, descriptor, authority, existed } of changes) {
      const { homeConnectionDescriptor: _descriptor, homeConnectionDescriptorAuthority: _authority, ...previous } =
        existed ? observations[id] ?? {} : {};
      const observation = descriptor === undefined ? previous : {
        ...previous, homeConnectionDescriptor: descriptor,
        ...(authority === undefined ? {} : { homeConnectionDescriptorAuthority: authority }),
      };
      if (Object.keys(observation).length === 0) delete observations[id];
      else observations[id] = observation;
    }
    return observations;
  });
}

async function readProfileObservations(): Promise<SavedProfileObservations> {
  return readSavedProfileObservations(configuration.settingsFile) ?? updateServerProfileObservations(current => current);
}

export type ServerProfileObservations = Readonly<Record<string, number>>;

export async function readServerProfileObservations(): Promise<ServerProfileObservations> {
  return Object.fromEntries(Object.entries(await readProfileObservations()).flatMap(([id, value]) =>
    value.lastUsedAt === undefined ? [] : [[id, value.lastUsedAt]]));
}

async function ensureServerProfileObservationsImported(): Promise<void> {
  const existing = readSavedProfileObservations(configuration.settingsFile);
  // 0.3 previously kept the descriptor in preferences even when the usage file existed.
  const legacy = readLegacyServerProfileObservations();
  const pending = Object.entries(legacy).filter(([id, value]) => value.homeConnectionDescriptor !== undefined
    && existing?.[id]?.homeConnectionDescriptor === undefined);
  if (existing && pending.length === 0) return;
  await updateServerProfileObservations(current => {
    const result = { ...current };
    for (const [id, { homeConnectionDescriptor, homeConnectionDescriptorAuthority }] of pending) {
      if (result[id]?.homeConnectionDescriptor !== undefined) continue;
      result[id] = { ...result[id], homeConnectionDescriptor, homeConnectionDescriptorAuthority };
    }
    return result;
  });
}

export async function writeServerProfileLastUsedAt(serverId: string, lastUsedAt: number): Promise<void> {
  await updateServerProfileObservations(current => ({ ...current, [serverId]: { ...current[serverId], lastUsedAt } }));
}

export async function recordServerProfileTailscaleServe(serverId: string, localUrl: string, publicUrl: string): Promise<void> {
  const settings = await readSettings();
  const profile = settings.servers?.[serverId];
  if (profile?.serverUrl !== localUrl || profile.homeConnectionDescriptor
    || ('publicServerUrl' in profile && profile.publicServerUrl && profile.publicServerUrl !== localUrl)) return;
  await updateServerProfileObservations(current => ({
    ...current, [serverId]: { ...current[serverId], tailscaleServe: { localUrl, publicUrl } },
  }));
}

function isPlainHttpUrl(serverUrl: string): boolean {
  return /^http:/iu.test(serverUrl.trim());
}

/**
 * A running process keeps the Home it first read. Another process may sign out or sign in elsewhere while this one
 * still holds the old sign-in, so only this process's own sign-in or sign-out drops it.
 */
const heldHttpHomeIdentities = new Map<string, string>();

function heldHttpHomeKey(serverId: string): string {
  return `${configuration.settingsFile}\0${serverId}`;
}

/**
 * The Home saved for a plain http address that published no descriptor, or null. It is public and
 * self-reported: comparing it notices another machine at the address and authenticates nothing.
 */
export function readSavedHttpHomeIdentityId(serverId: string, serverUrl: string): string | null {
  if (!isPlainHttpUrl(serverUrl)) return null;
  const held = heldHttpHomeIdentities.get(heldHttpHomeKey(serverId));
  if (held) return held;
  const observation = readSavedProfileObservations(configuration.settingsFile)?.[serverId];
  const saved = observation?.homeConnectionDescriptor === undefined ? observation?.homeServerIdentityId : undefined;
  if (saved) heldHttpHomeIdentities.set(heldHttpHomeKey(serverId), saved);
  return saved ?? null;
}

/** The Home that last accepted this profile's sign-in at this address and published no descriptor, or null. */
export function readSignedInHomeIdentityId(serverId: string, serverUrl: string): string | null {
  const saved = readSavedProfileObservations(configuration.settingsFile)?.[serverId];
  if (saved?.homeConnectionDescriptor !== undefined) return null;
  return isPlainHttpUrl(serverUrl) ? readSavedHttpHomeIdentityId(serverId, serverUrl) : saved?.homeServerIdentityId ?? null;
}

/**
 * Saves the Home that accepted this profile's sign-in. At a plain http address only a new sign-in may replace a
 * saved one, which is compared before the sign-in is sent; at https the newest accepted answer counts.
 */
export async function saveHttpHomeIdentityId(input: Readonly<{
  serverId: string;
  serverUrl: string;
  homeServerIdentityId: string;
  replace?: true;
}>): Promise<void> {
  if (!await allowsStoredCredentialHome(input.serverId)) throw new Error('Not signed in');
  await updateServerProfileObservations(current => {
    const saved = current[input.serverId];
    if (saved?.homeConnectionDescriptor !== undefined
      || (saved?.homeServerIdentityId && !input.replace && isPlainHttpUrl(input.serverUrl))) return current;
    return { ...current, [input.serverId]: { ...saved, homeServerIdentityId: input.homeServerIdentityId } };
  });
  if (input.replace) heldHttpHomeIdentities.delete(heldHttpHomeKey(input.serverId));
}

/** Forget the Home observations that belonged to the removed sign-in. */
async function forgetSavedHttpHomeIdentity(serverId: string, credentialPath: string): Promise<void> {
  if (findStoredProfileCredentialFile(serverId, credentialPath)) return;
  heldHttpHomeIdentities.delete(heldHttpHomeKey(serverId));
  const observation = readSavedProfileObservations(configuration.settingsFile)?.[serverId];
  if (!observation?.homeServerIdentityId && observation?.credentialHomeAddress === undefined) return;
  await updateServerProfileObservations(current => {
    const { homeServerIdentityId: _forgotten, credentialHomeAddress: _address, ...saved } = current[serverId] ?? {};
    return { ...current, [serverId]: saved };
  });
}

export async function clearServerProfileObservations(serverId: string): Promise<void> {
  await updateServerProfileObservations(current => {
    if (!Object.prototype.hasOwnProperty.call(current, serverId)) return current;
    const next = { ...current };
    delete next[serverId];
    return next;
  });
}

export type AccountChangesCursors = Readonly<Record<string, Readonly<Record<string, number>>>>;

function normalizeAccountChangesCursors(value: unknown): AccountChangesCursors {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([serverId, byAccount]) => {
    if (!byAccount || typeof byAccount !== 'object' || Array.isArray(byAccount)) return [];
    const entries = Object.entries(byAccount).filter((entry): entry is [string, number] =>
      typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] >= 0);
    return entries.length ? [[serverId, Object.fromEntries(entries)]] : [];
  }));
}

function readAccountChangesCursorsFile(): AccountChangesCursors | null {
  try {
    return normalizeAccountChangesCursors(JSON.parse(readFileSync(join(configuration.happyHomeDir, 'changes-cursors.json'), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function readLegacyAccountChangesCursors(): AccountChangesCursors {
  let raw: unknown;
  try {
    ({ raw } = readSettingsFileSnapshotSync(configuration.settingsFile));
  } catch (error) {
    // Match readSettings' existing malformed-JSON recovery. Unreadable settings
    // have no usable checkpoint to import and must remain repairable.
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const settings = raw as Record<string, unknown>;
  // 0.2 schema v5/v6 and the pre-v5 single-cloud cursor are import-only inputs.
  return normalizeAccountChangesCursors(settings.lastChangesCursorByServerIdByAccountId
    ?? { cloud: settings.lastChangesCursorByAccountId });
}

async function updateAccountChangesCursors(updater: (current: AccountChangesCursors) => AccountChangesCursors): Promise<AccountChangesCursors> {
  const observed = readAccountChangesCursorsFile();
  if (observed && updater(observed) === observed) return observed;
  await ensureHappyHomeDirExists();
  const path = join(configuration.happyHomeDir, 'changes-cursors.json');
  // Reuse the settings persistence owner's existing 5s lock admission / 10s stale
  // contract. CLI commands and session/daemon processes can update different scopes.
  return await withJsonOwnerFileLock({ lockPath: `${path}.lock`, timeoutMs: PERSISTENCE_LOCK_TIMEOUT_MS,
    staleAfterMs: PERSISTENCE_STALE_LOCK_TIMEOUT_MS, queueInProcess: true,
    errorCode: 'changes_cursor_lock_timeout' }, async () => {
    const stored = readAccountChangesCursorsFile();
    const current = stored ?? readLegacyAccountChangesCursors();
    const next = updater(current);
    // Persist even an empty initial import: reset/logout must never re-import a
    // stale predecessor field. Subsequent equal acknowledgements do no writes.
    if (!stored || next !== current) writeJsonAtomicSync(path, next);
    return next;
  });
}

export async function readAccountChangesCursors(): Promise<AccountChangesCursors> {
  return readAccountChangesCursorsFile() ?? await updateAccountChangesCursors(current => current);
}

async function ensureAccountChangesCursorsImported(): Promise<void> {
  // The file's presence completes the one-way import. Settings publications must
  // not depend on reading established runtime progress (including a damaged file).
  if (!existsSync(join(configuration.happyHomeDir, 'changes-cursors.json'))) {
    await readAccountChangesCursors();
  }
}

export async function clearServerAccountChangesCursors(serverId: string): Promise<void> {
  const target = sanitizeServerIdForFilesystem(serverId, 'cloud');
  await updateAccountChangesCursors(current => {
    if (!Object.prototype.hasOwnProperty.call(current, target)) return current;
    const next = { ...current };
    delete next[target];
    return next;
  });
}

export async function copyServerAccountChangesCursors(sourceId: string, targetId: string): Promise<void> {
  await updateAccountChangesCursors(current => {
    if (Object.prototype.hasOwnProperty.call(current, targetId)
      || !Object.prototype.hasOwnProperty.call(current, sourceId)) return current;
    return { ...current, [targetId]: current[sourceId] };
  });
}

export async function readAccountChangesCursor(accountId: string): Promise<number> {
  if (!accountId) return 0;
  const byServer = await readAccountChangesCursors();
  const activeServerId = sanitizeServerIdForFilesystem(configuration.activeServerId, 'cloud');
  const cursor = byServer[activeServerId]?.[accountId];
  return typeof cursor === 'number' && Number.isFinite(cursor) && cursor >= 0 ? cursor : 0;
}

export async function writeAccountChangesCursor(accountId: string, cursor: number): Promise<void> {
  if (!accountId) return;
  if (!Number.isFinite(cursor) || cursor < 0) return;
  const next = Math.floor(cursor);

  await updateAccountChangesCursors((byServer) => {
    const activeServerId = sanitizeServerIdForFilesystem(configuration.activeServerId, 'cloud');
    const currentMap = Object.prototype.hasOwnProperty.call(byServer, activeServerId) ? byServer[activeServerId] : {};
    if (next === 0) {
      if (!Object.prototype.hasOwnProperty.call(currentMap, accountId)) return byServer;
      const copy = { ...currentMap };
      delete copy[accountId];
      const nextByServer = { ...byServer };
      if (Object.keys(copy).length) nextByServer[activeServerId] = copy;
      else delete nextByServer[activeServerId];
      return nextByServer;
    }

    if (currentMap[accountId] === next) return byServer;
    return { ...byServer, [activeServerId]: { ...currentMap, [accountId]: next } };
  });
}

/**
 * Read daemon state from local file
 */
async function readDaemonStateFallbackFromServersDir(): Promise<DaemonLocallyPersistedState | null> {
  try {
    const settings = await readSettings().catch(getDefaultSettings);
    const activeServerId = sanitizeServerIdForFilesystem(
      configuration.activeServerId ?? settings.activeServerId ?? 'cloud',
      'cloud',
    );
    const currentServerComparableKey = (() => {
      const raw = String(configuration.publicServerUrl || configuration.serverUrl || '').trim();
      if (!raw) return null;
      try {
        return createServerAddressComparableKey(raw);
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
          if (createServerAddressComparableKey(profileServerUrl) === currentServerComparableKey) {
            allowedServerIds.add(serverId);
          }
        } catch {
          // Ignore malformed persisted server URLs during fallback discovery.
        }
      }
    }

    const dirents = await readdir(configuration.serversDir, { withFileTypes: true });
    const candidates: Array<{ state: DaemonLocallyPersistedState; lockFile: string }> = [];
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
          candidates.push({ state: normalizeDaemonState(parsed.data), lockFile: `${candidatePath}.lock` });
          break;
        } catch {
          continue;
        }
      }
    }

    if (candidates.length === 0) return null;

    const alive: DaemonLocallyPersistedState[] = [];
    for (const { state, lockFile } of candidates) {
      if (!isPidPresent(state.pid)) continue;
      if (await legacyDaemonLockProvesPidReuse(state.pid, lockFile)) {
        if (!state.controlToken) continue;
        const { inspectPublishedDaemonPresence } = await import('./daemon/controlLiveness');
        const presence = await inspectPublishedDaemonPresence(state);
        if (presence.status !== 'running' || !presence.controlVerified) continue;
      }
      alive.push(state);
    }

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
        // Legacy discovery stays read-only. An arbitrary CLI reader does not own the daemon
        // lifecycle lock and must not overwrite a successor's canonical publication.
        return normalized;
      } catch (error) {
        // A SyntaxError from JSON.parse indicates the file is corrupt; retrying won't fix it.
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
        // Released daemons predate explicit lifecycle scope and may still be discoverable through
        // their endpoint profile. Explicitly scoped callers fail closed to their exact owner.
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
 * Test/fixture-only unowned daemon-state publication.
 *
 * Production callers use writeDaemonStateForLockOwner so only the exact lifecycle-lock holder
 * can publish. Keeping this raw helper avoids duplicating fixture serialization across tests.
 */
export function writeDaemonState(state: DaemonLocallyPersistedState): void {
  writeJsonAtomicSync(configuration.daemonStateFile, state);
  cleanupLegacyDaemonStateFilesBestEffortSync();
}

/**
 * Test/fixture-only broad teardown for isolated temporary homes.
 */
export async function clearDaemonStateForTestTeardown(
  options: Readonly<{ includeLockFile?: boolean }> = {},
): Promise<void> {
  const includeLockFile = options.includeLockFile ?? true;
  if (existsSync(configuration.daemonStateFile)) {
    await unlink(configuration.daemonStateFile);
  }
  await cleanupAtomicWriteTempFiles(configuration.daemonStateFile);
  await cleanupLegacyDaemonStateFilesBestEffort();
  if (includeLockFile) await clearReplaceableDaemonLock();
}

/**
 * Acquire an exclusive lock file for the daemon.
 * The lock file proves the daemon is running and prevents multiple instances.
 * Returns the file handle to hold for the daemon's lifetime, or null if locked.
 */
const daemonLockRawByHandle = new WeakMap<FileHandle, string>();
/** The lock owner's own birth, captured with the lock and stamped on each state it publishes. */
const daemonProcessBirthByHandle = new WeakMap<FileHandle, ProcessBirthWitness>();

export type DaemonStateOwner = Readonly<
  Pick<DaemonLocallyPersistedState, 'pid' | 'httpPort' | 'startedAt' | 'controlToken'>
>;

function isCurrentDaemonLockHandleOwner(lockHandle: FileHandle): boolean {
  const ownRaw = daemonLockRawByHandle.get(lockHandle);
  if (!ownRaw) return false;
  const current = readDaemonLockSnapshot();
  return current?.raw === ownRaw
    && current.record?.pid === process.pid;
}

export function daemonStateMatchesOwner(
  state: DaemonLocallyPersistedState,
  expectedOwner: DaemonStateOwner,
): boolean {
  return state.pid === expectedOwner.pid
    && state.httpPort === expectedOwner.httpPort
    && state.startedAt === expectedOwner.startedAt
    && state.controlToken === expectedOwner.controlToken;
}

/**
 * Publish daemon state only while the caller still owns the exact structured lifecycle lock.
 *
 * The ownership check and atomic state rename are synchronous on one JS thread. A successor
 * therefore cannot acquire the released lock between the check and the publication.
 */
export function writeDaemonStateForLockOwner(
  lockHandle: FileHandle,
  state: DaemonLocallyPersistedState,
): boolean {
  if (state.pid !== process.pid || !isCurrentDaemonLockHandleOwner(lockHandle)) {
    return false;
  }
  const processBirth = daemonProcessBirthByHandle.get(lockHandle);
  writeDaemonState(processBirth ? { ...state, processBirth } : state);
  return true;
}

/**
 * The published daemon's process generation: the only peer a local Session host admits. Null when
 * no daemon is published or its publication carries no birth for its pid (unprovable: refused).
 */
export async function readPublishedDaemonProcessBirth(): Promise<ProcessBirthWitness | null> {
  const state = await readDaemonState();
  return state?.processBirth && state.processBirth.pid === state.pid ? state.processBirth : null;
}

/**
 * Remove only this process's state while it still owns the exact lifecycle lock.
 *
 * Self-restart predecessors have already released their lock, so they preserve the successor's
 * canonical state and all adjacent atomic/legacy publications.
 */
export function clearDaemonStateForLockOwner(
  lockHandle: FileHandle,
  expectedOwner: DaemonStateOwner,
): boolean {
  if (
    expectedOwner.pid !== process.pid
    || !isCurrentDaemonLockHandleOwner(lockHandle)
  ) {
    return false;
  }

  let current: DaemonLocallyPersistedState;
  try {
    const parsed = DaemonLocallyPersistedStateSchema.safeParse(
      JSON.parse(readFileSync(configuration.daemonStateFile, 'utf8')),
    );
    if (!parsed.success) return false;
    current = normalizeDaemonState(parsed.data);
  } catch {
    return false;
  }
  if (!daemonStateMatchesOwner(current, expectedOwner)) return false;

  try {
    unlinkSync(configuration.daemonStateFile);
  } catch {
    return false;
  }
  try {
    cleanupAtomicWriteTempFilesSync(configuration.daemonStateFile);
  } catch {
    // best-effort after exact lifecycle ownership was proven
  }
  try {
    cleanupLegacyDaemonStateFilesBestEffortSync();
  } catch {
    // best-effort after exact lifecycle ownership was proven
  }
  return true;
}

export type DaemonLockOwnerInspection =
  | Readonly<{ status: 'missing' }>
  | Readonly<{ status: 'starting'; pid: number; evidence: 'classified' | 'live-unclassified' }>
  | Readonly<{ status: 'replaceable'; pid: number | null; reason: 'dead' | 'unrelated' | 'invalid' }>;

export function readDaemonLockSnapshot(lockPath = configuration.daemonLockFile, strictRead = false): DaemonLockSnapshot | null {
  let raw: string;
  try {
    raw = readFileSync(lockPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    if (strictRead) throw error;
    return { raw: '', pid: null, record: null };
  }
  return parseDaemonLockSnapshot(raw);
}

export function readDaemonLockPid(): number | null {
  return readDaemonLockSnapshot()?.pid ?? null;
}

/**
 * Returns the structured lifecycle identity recorded by the active daemon lock.
 * Legacy PID-only locks deliberately do not satisfy identity-sensitive callers.
 */
export function readDaemonLockOwnerIdentity(): Readonly<{
  pid: number;
  processStartedAtMs: number;
  processInstanceFingerprint?: string;
}> | null {
  const record = readDaemonLockSnapshot()?.record;
  return record
    ? {
        pid: record.pid,
        processStartedAtMs: record.processStartedAtMs,
        ...(record.processInstanceFingerprint
          ? { processInstanceFingerprint: record.processInstanceFingerprint }
          : {}),
      }
    : null;
}

async function inspectDaemonLockSnapshotOwner(
  snapshot: DaemonLockSnapshot,
  options: Readonly<{ unobservablePidIsUnverified?: boolean }> = {},
  file: DaemonLockFileSnapshot | null = null,
): Promise<DaemonLockOwnerInspection> {
  const pid = snapshot.pid;
  if (!pid) return { status: 'replaceable', pid: null, reason: 'invalid' };

  const liveness = probeProcessLiveness(pid);
  if (liveness === 'absent') {
    if (options.unobservablePidIsUnverified) return { status: 'starting', pid, evidence: 'live-unclassified' };
    return { status: 'replaceable', pid, reason: 'dead' };
  }
  if (liveness === 'access_denied') return { status: 'starting', pid, evidence: 'live-unclassified' };

  if (!snapshot.record) {
    if (await legacyDaemonLockProvesPidReuse(pid, file)) {
      return { status: 'replaceable', pid, reason: 'unrelated' };
    }
    return { status: 'starting', pid, evidence: 'live-unclassified' };
  }

  const currentIdentity = await (await import('@/daemon/processIdentity')).readProcessIdentityByPid(pid);
  if (currentIdentity
    && processGenerationProvesReuse(
      snapshot.record.processStartedAtMs,
      currentIdentity.processStartTimeMs,
    )) {
    return { status: 'replaceable', pid, reason: 'unrelated' };
  }

  const { classifyDaemonLifecycleProcessByPid } = await import('@/daemon/processInspection');
  const ownerProcess = await classifyDaemonLifecycleProcessByPid(pid)
    .catch(() => ({ kind: 'unknown' as const }));
  if (ownerProcess.kind === 'daemon') {
    return { status: 'starting', pid, evidence: 'classified' };
  }
  if (ownerProcess.kind === 'not_daemon') {
    return { status: 'replaceable', pid, reason: 'unrelated' };
  }
  const runState = await readProcessRunState(pid);
  if (runState === 'dead' || runState === 'zombie') {
    return { status: 'replaceable', pid, reason: 'dead' };
  }
  return { status: 'starting', pid, evidence: 'live-unclassified' };
}

export async function inspectDaemonLockOwner(lockPath = configuration.daemonLockFile, options: Readonly<{ unobservablePidIsUnverified?: boolean }> = {}): Promise<DaemonLockOwnerInspection> {
  const file = await readJsonOwnerFileLockSnapshot(lockPath);
  const snapshot = file ? parseDaemonLockSnapshot(file.raw) : readDaemonLockSnapshot(lockPath);
  return snapshot ? await inspectDaemonLockSnapshotOwner(snapshot, options, file) : { status: 'missing' };
}

export async function clearReplaceableDaemonLock(): Promise<void> {
  const lock = await readJsonOwnerFileLockSnapshot(configuration.daemonLockFile);
  if (!lock) return;
  const owner = await inspectDaemonLockSnapshotOwner(parseDaemonLockSnapshot(lock.raw), {}, lock);
  if (owner.status === 'replaceable') {
    await reclaimJsonOwnerFileLockSnapshot(configuration.daemonLockFile, lock);
  }
}

/** Reclaim a departed daemon’s publication only while its observed state and lock still match. */
export async function reclaimDeadDaemonPublication(options: Readonly<{
  stateFile?: string;
  expectedState?: Readonly<{ pid: number; httpPort: number; startedAt?: number; controlToken?: string }> | null;
  expectedPid?: number;
  expectedLock?: Awaited<ReturnType<typeof readJsonOwnerFileLockSnapshot>>;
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
    const lock = options.expectedLock === undefined ? await readJsonOwnerFileLockSnapshot(lockFile) : options.expectedLock;
    const lockStillMatches = async () => lock
      ? await jsonOwnerFileLockSnapshotStillMatches(lockFile, lock)
      : readOptional(lockFile) === null;
    const expected = options.expectedState ?? null;
    const lockPid = lock ? parseDaemonLockSnapshot(lock.raw).pid : null;
    const pid = expected?.pid ?? lockPid;
    if (options.expectedPid !== undefined && pid !== options.expectedPid) return false;
    if (!pid || !Number.isSafeInteger(pid) || pid <= 0 || (lock && lockPid !== pid)) return false;
    const ownerGone = async () => isPidProvablyAbsent(pid) || await legacyDaemonLockProvesPidReuse(pid, lock);
    if (!await ownerGone() || !await lockStillMatches()) return false;
    const stateRaw = readOptional(stateFile);
    if (stateRaw !== null) {
      const parsed = DaemonLocallyPersistedStateSchema.safeParse(JSON.parse(stateRaw));
      if (!parsed.success || !expected) return false;
      const current = normalizeDaemonState(parsed.data);
      if (!daemonStateMatchesOwner(current, { ...expected, startedAt: expected.startedAt ?? current.startedAt })) return false;
      const reclaimed = await reclaimJsonOwnerFileLockSnapshot(stateFile, stateRaw, async (quarantinePath) => {
        const raw = await readFile(quarantinePath, 'utf8');
        if (!await ownerGone() || !await lockStillMatches()) throw new Error('Daemon owner changed during cleanup');
        return raw;
      });
      if (reclaimed !== 'reclaimed') return false;
    }
    if (!lock) return true;
    return await reclaimJsonOwnerFileLockSnapshot(lockFile, lock, async (quarantinePath) => {
      const raw = await readFile(quarantinePath, 'utf8');
      if (!await ownerGone() || readOptional(stateFile) !== null) throw new Error('Daemon publication changed during cleanup');
      return raw;
    }) === 'reclaimed';
  } catch {
    return false;
  }
}

export async function acquireDaemonLock(
  maxAttempts: number = 5,
  delayIncrementMs: number = 200
): Promise<FileHandle | null> {
  await import('@/daemon/doctor');
  await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
  const { readProcessIdentityByPid } = await import('@/daemon/processIdentity');
  const currentProcessIdentity = await readProcessIdentityByPid(process.pid);
  const currentProcessStartedAtMs = currentProcessIdentity?.processStartTimeMs;
  // The same census row's native start is this process's birth witness (see ProcessBirthWitness).
  const processBirth: ProcessBirthWitness | null = currentProcessIdentity?.censusRow?.pid === process.pid
    ? { pid: process.pid, start: currentProcessIdentity.censusRow.start } : null;
  if (!Number.isSafeInteger(currentProcessStartedAtMs) || currentProcessStartedAtMs === undefined || currentProcessStartedAtMs < 0) {
    throw new Error('Current daemon process generation is unavailable');
  }
  const processInstanceFingerprint = readProcessInstanceFingerprintSync(process.pid);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const raw = JSON.stringify({
      t: 'happier_daemon_lock_v2',
      pid: process.pid,
      ownerToken: randomUUID(),
      processStartedAtMs: currentProcessStartedAtMs,
      ...(processInstanceFingerprint ? { processInstanceFingerprint } : {}),
      createdAtMs: Date.now(),
    } satisfies DaemonLockRecord);
    try {
      // Prefer the string flag form for Windows Bun-compiled binaries, which mis-handle numeric O_EXCL flags.
      const fileHandle = await open(
        configuration.daemonLockFile,
        process.platform === 'win32' ? 'wx+' : 'wx',
        0o600
      );
      let writeCompleted = false;
      try {
        await fileHandle.writeFile(raw);
        writeCompleted = true;
        await fileHandle.sync();
      } catch (error) {
        await fileHandle.close().catch(() => undefined);
        if (writeCompleted) {
          await reclaimJsonOwnerFileLockSnapshot(configuration.daemonLockFile, raw).catch(() => undefined);
        }
        throw error;
      }
      daemonLockRawByHandle.set(fileHandle, raw);
      if (processBirth) daemonProcessBirthByHandle.set(fileHandle, processBirth);
      return fileHandle;
    } catch (error: any) {
      if (error.code === 'EEXIST') {
        try {
          const lock = await readJsonOwnerFileLockSnapshot(configuration.daemonLockFile);
          if (lock) {
            const owner = await inspectDaemonLockSnapshotOwner(parseDaemonLockSnapshot(lock.raw), {}, lock);
            if (owner.status === 'replaceable') {
              const reclaim = await reclaimJsonOwnerFileLockSnapshot(configuration.daemonLockFile, lock);
              if (reclaim === 'ownership_unknown') return null;
              continue;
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
  const ownRaw = daemonLockRawByHandle.get(lockHandle);
  try {
    await lockHandle.close();
  } catch { }

  if (!ownRaw) return;
  daemonLockRawByHandle.delete(lockHandle);
  await reclaimJsonOwnerFileLockSnapshot(configuration.daemonLockFile, ownRaw).catch(() => undefined);
}
