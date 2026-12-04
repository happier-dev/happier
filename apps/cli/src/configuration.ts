/**
 * Global configuration for Happier CLI
 * 
 * Centralizes all configuration including environment variables and paths
 * Environment files should be loaded using Node's --env-file flag
 */

import { resolveServerProfileApiUrl } from '@/server/serverProfileApiUrl';
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, isAbsolute, resolve as resolvePath } from 'node:path'
import { deriveServerIdFromUrl, isServerIdFilesystemSafe, sanitizeServerIdForFilesystem } from '@/server/serverId'
import { isLocalishServerUrl } from '@/server/serverUrlClassification'
import { readCliProcessArgs } from '@/cli/parseArgs'
import { applyRuntimeContextPrefixEnv, parseRuntimeContextPrefixArgs } from '@/utils/env/runtimeContextArgv'
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath'
import {
  resolveManagedCliReleaseChannelSync,
} from '@happier-dev/cli-common/firstPartyRuntime'
import { CANONICAL_DAEMON_STATE_BASENAME } from '@/daemon/ownership/daemonOwnershipPaths'
import {
  createServerUrlComparableKey,
  HAPPIER_REPLAY_SEED_MAX_CHARS,
  HAPPIER_REPLAY_SEED_MIN_CHARS,
  MAX_EXECUTION_RUN_OBSERVATION_TIMEOUT_SECONDS,
  type ClientEncryptionRequirement,
} from '@happier-dev/protocol'
import { SOCKET_RPC_DEFAULT_RESPONSE_MAX_BYTES } from '@happier-dev/protocol/socketRpc'
import packageJson from '../package.json'
import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings'

export const DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS = 100_000_000;
export const DEFAULT_EXECUTION_RUN_WAIT_MCP_TIMEOUT_GRACE_MS = 60_000;
// Codex's default inbound MCP tool-call deadline is 300 seconds. Happier run waits
// legitimately observe work for up to one hour, so leave two minutes for admission and the result
// to traverse the bridge without making every stalled tool effectively unbounded.
export const DEFAULT_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS =
  MAX_EXECUTION_RUN_OBSERVATION_TIMEOUT_SECONDS * 1_000 + 120_000;
const MAX_SAFE_NODE_TIMEOUT_MS = 2_147_000_000;

export type ShellBridgeContextEnvMode = 'off' | 'home' | 'full';

/**
 * Parse an environment variable as an integer and clamp it within optional bounds.
 *
 * - Reads `process.env[envVar]`, trims, and parses as base-10 integer.
 * - If the parsed value is finite and >= `opts.min` (default 1), it is accepted.
 * - If `opts.max` is specified, the value is clamped to that upper bound.
 * - Otherwise the `opts.default` value is returned.
 */
function resolveIntEnvWithBounds<Default extends number | null>(
  envVar: string,
  opts: { min?: number; max?: number; default: Default },
): number | Default {
  const raw = String(process.env[envVar] ?? '').trim()
  const parsed = Number.parseInt(raw, 10)
  const min = opts.min ?? 1
  if (!Number.isFinite(parsed) || parsed < min) return opts.default
  return opts.max != null ? Math.min(parsed, opts.max) : parsed
}

function resolveShellBridgeContextEnvMode(env: NodeJS.ProcessEnv): ShellBridgeContextEnvMode {
  const raw = String(env.HAPPIER_SHELL_BRIDGE_CONTEXT_ENV ?? '').trim().toLowerCase();
  if (raw === 'home' || raw === 'full') return raw;
  return 'off';
}

function resolveClientEncryptionRequirementEnv(env: NodeJS.ProcessEnv): ClientEncryptionRequirement {
  const raw = String(env.HAPPIER_ENCRYPTION_REQUIREMENT ?? '').trim().toLowerCase();
  if (!raw || raw === 'follow_account') return 'follow_account';
  if (raw === 'require_e2ee') return 'require_e2ee';
  throw new Error(
    'Invalid HAPPIER_ENCRYPTION_REQUIREMENT; expected "follow_account" or "require_e2ee"',
  );
}

/**
 * Workspace replication job status heartbeat interval.
 *
 * During long-running apply operations we periodically "touch" the job record (updatedAtMs)
 * so UI liveness/idle-timeout logic can rely on durable progress, even when the apply layer
 * itself does not emit incremental checkpoints.
 */
export function resolveWorkspaceReplicationJobStatusHeartbeatIntervalMs(): number {
  // Default: 5s. Defensive min: 250ms. Defensive max: 60s.
  return resolveIntEnvWithBounds('HAPPIER_WORKSPACE_REPLICATION_JOB_STATUS_HEARTBEAT_INTERVAL_MS', {
    min: 250,
    max: 60_000,
    default: 5_000,
  });
}

export function isDaemonProcessArgv(args: readonly string[]): boolean {
  if (args.length < 2) return false
  if (args[0] !== 'daemon') return false
  return args[1] === 'start' || args[1] === 'start-sync'
}

export function resolveCliHappyHomeDir(env: NodeJS.ProcessEnv): string {
  const override = typeof env.HAPPIER_HOME_DIR === 'string' ? env.HAPPIER_HOME_DIR.trim() : ''
  if (!override) {
    const sudoInvokerHomeDir = resolveSudoInvokerHomeDir(env)
    const baseHomeDir = sudoInvokerHomeDir ?? expandHomeDirPath('~', env)
    return join(baseHomeDir, '.happier')
  }
  const expandedOverride = expandHomeDirPath(override, env)
  if (process.platform !== 'win32' && isWindowsShapedAbsolutePath(expandedOverride)) {
    throw new Error(`Windows-shaped HAPPIER_HOME_DIR overrides are not supported on ${process.platform}`)
  }
  return isAbsolute(expandedOverride) ? expandedOverride : resolvePath(expandedOverride)
}

function isWindowsShapedAbsolutePath(pathLike: string): boolean {
  const value = String(pathLike ?? '').trim()
  if (!value) return false
  if (/^[a-zA-Z]:[\\/]/.test(value)) return true
  if (value.startsWith('\\\\?\\')) return true
  if (value.startsWith('\\\\')) return true
  return false
}

function resolveSudoInvokerHomeDir(env: NodeJS.ProcessEnv): string | null {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  if (uid !== 0) return null
  const sudoUser = typeof env.SUDO_USER === 'string' ? env.SUDO_USER.trim() : ''
  const sudoUidRaw = typeof env.SUDO_UID === 'string' ? env.SUDO_UID.trim() : ''
  const sudoUid = sudoUidRaw ? Number.parseInt(sudoUidRaw, 10) : NaN
  if (!sudoUser && !Number.isFinite(sudoUid)) return null

  const parsePasswdHomeDir = (passwdDatabase: string, username?: string, uid?: number): string | null => {
    for (const line of String(passwdDatabase ?? '').split(/\r?\n/u)) {
      if (!line) continue
      const parts = line.split(':')
      if (parts.length < 7) continue
      const [name, _pw, uidText, _gid, _gecos, homeDir] = parts
      const parsedUid = Number.parseInt(uidText, 10)
      const matchesUser = username && name === username
      const matchesUid = uid != null && Number.isFinite(parsedUid) && parsedUid === uid
      if (!matchesUser && !matchesUid) continue
      const candidate = String(homeDir ?? '').trim()
      return candidate.startsWith('/') ? candidate : null
    }
    return null
  }

  if (process.platform === 'linux') {
    try {
      const candidateKey = sudoUser || (Number.isFinite(sudoUid) ? String(sudoUid) : '')
      if (candidateKey) {
        const result = spawnSync('getent', ['passwd', candidateKey], {
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          env: process.env,
        });
        if ((result.status ?? 1) === 0) {
          const homeDir = parsePasswdHomeDir(String(result.stdout ?? ''), sudoUser || undefined, Number.isFinite(sudoUid) ? sudoUid : undefined);
          if (homeDir) return homeDir
        }
      }
    } catch {
      // Fall back to /etc/passwd below.
    }
  }

  try {
    const homeDir = parsePasswdHomeDir(
      String(readFileSync('/etc/passwd', 'utf8')),
      sudoUser || undefined,
      Number.isFinite(sudoUid) ? sudoUid : undefined,
    )
    if (homeDir) return homeDir
  } catch {
    // Ignore.
  }

  return null
}

class Configuration {
  public readonly serverUrl: string
  public readonly apiServerUrl: string
  /**
   * Deprecated alias: historically used as “public URL for QR/deep links”.
   * In schema v6+ the canonical/share URL is `serverUrl`, so this is always equal to `serverUrl`.
   */
  public readonly publicServerUrl: string
  public readonly webappUrl: string
  public readonly activeServerId: string
  public readonly isDaemonProcess: boolean
  public readonly publicReleaseRing: PublicReleaseRingId;

  // Directories and paths (from persistence)
  public readonly happyHomeDir: string
  public readonly logsDir: string
  public readonly settingsFile: string
  public readonly serversDir: string
  public readonly activeServerDir: string
  public readonly legacyPrivateKeyFile: string
  public readonly privateKeyFile: string
  public readonly installationIdentityFile: string
  public readonly daemonStateFile: string
  public readonly connectedServiceBrokerStateFile: string
  public readonly daemonLockFile: string
  // Session attach file pruning (best-effort; defense-in-depth for crash-before-read scenarios).
  public readonly sessionAttachFileMaxAgeMs: number
  // Session control HTTP timeouts (v2 sessions endpoints; archive/unarchive, list, etc).
  public readonly sessionControlHttpTimeoutMs: number
  // Vendor CLI `--help` invocation timeout (defense-in-depth against hung vendor CLIs).
  public readonly vendorCliHelpTimeoutMs: number
  // Spawn/restart coordination: when resuming an existing session while a stop is in-flight, wait
  // briefly for the runner to exit so we don't strand the session stopped due to idempotency.
  public readonly daemonReattachCatchUpConcurrency: number
  public readonly daemonSpawnExistingSessionWaitForExitMs: number
  public readonly daemonSpawnExistingSessionWaitForExitPollIntervalMs: number
  // Stop coordination: after requesting a tracked session stop, wait briefly for exit observation
  // so server-side active=false can be published before callers continue with archive/delete flows.
  public readonly daemonStopSessionWaitForExitMs: number
  public readonly daemonStopSessionWaitForExitPollIntervalMs: number
  // Managed runtime installable auto-update background check interval.
  public readonly installablesRuntimeAutoUpdateCheckIntervalMs: number
  // File system RPC limits (Files tab + transfers).
  public readonly filesReadMaxBytes: number
  // Largest RPC reply payload; larger replies get RPC_RESPONSE_TOO_LARGE instead of a dropped socket.
  public readonly rpcResponseMaxBytes: number
  // Prompt transfer payload limits (prompt assets + prompt registry items).
  public readonly promptTransferJsonMaxBytes: number
  public readonly filesTransferChunkBytes: number
  public readonly filesTransferSessionTtlMs: number
  public readonly filesUploadMaxFileBytes: number
  public readonly filesDownloadMaxFileBytes: number
  public readonly filesZipMaxTotalBytes: number
  public readonly filesZipMaxEntryCount: number
  public readonly filesZipExcludedTopLevelDirs: readonly string[]
  public readonly workspaceReplicationBlobPackTargetBytes: number
  public readonly workspaceReplicationBlobPackMaxBlobs: number
  public readonly workspaceReplicationBlobPackMaxSingleBlobBytes: number
  public readonly currentCliVersion: string

  public readonly isExperimentalEnabled: boolean
  public readonly disableCaffeinate: boolean
  public readonly socketForceWebsocketOnly: boolean
  public readonly socketIoTransports: string[]

  // Session connection keep-alive (ephemeral thinking state + online presence).
  public readonly sessionKeepAliveIdleMs: number
  public readonly sessionKeepAliveThinkingMs: number

  public readonly pendingQueueStateReconcileThrottleMs: number
  public readonly promptLoopUserMessageSeqWaitTimeoutMs: number

  // Codex app-server terminal notification settle time (allows slightly late item notifications to land before flushing).
  public readonly codexAppServerTurnCompletionSettleMs: number

  // MCP server SSE keepalive (prevents client idle timeouts on long-lived streams).
  public readonly mcpSseKeepAliveIntervalMs: number | null
  public readonly claudeMcpDirectHttpEnabled: boolean
  // MCP client request timeouts for tool calls proxied by Happier-owned bridges.
  public readonly mcpToolCallTimeoutMs: number
  public readonly mcpExecutionRunWaitTimeoutGraceMs: number
  public readonly codexHappierMcpToolCallTimeoutMs: number

  // Transcript lookup / recovery (fallback path when socket ACK/broadcast is missed).
  public readonly transcriptLookupRequestTimeoutMs: number
  public readonly transcriptLookupPollIntervalMs: number
  public readonly transcriptLookupErrorBackoffBaseMs: number
  public readonly transcriptLookupErrorBackoffMaxMs: number
  public readonly transcriptLookupKeepAliveEnabled: boolean

  public readonly transcriptRecoveryDelayMs: number
  public readonly transcriptRecoveryMaxWaitMs: number
  public readonly transcriptRecoveryMaxConcurrent: number
  public readonly transcriptRecoveryErrorLogThrottleMs: number

  // Startup transcript catch-up (avoids missing early prompts; prevents replaying entire history into the agent queue).
  public readonly startupTranscriptCatchUpSeqRewind: number

  // Claude remote TaskOutput sidechain import limits (defense-in-depth against huge transcripts).
  public readonly claudeTaskOutputMaxPendingPerAgent: number
  public readonly claudeTaskOutputMaxSeenUuidsPerSidechain: number
  public readonly claudeTaskOutputMaxToolUseEntries: number
  public readonly claudeTaskOutputMaxAgentMappings: number

  // Claude permission handler metadata watcher (prevents tight loops when metadata updates are unavailable).
  public readonly claudeMetadataWatcherIdleBackoffMs: number

  // Claude local transcript scanner (UI-facing missing-transcript warning delay).
  public readonly claudeTranscriptMissingWarningMs: number
  public readonly claudeLocalTurnCompletionQuiescenceMs: number
  public readonly claudeUnifiedTerminalStartupReadinessPollMs: number
  public readonly claudeUnifiedTerminalStartupReadinessTimeoutMs: number
  public readonly claudeUnifiedTerminalStartupReadinessExtendedTimeoutMs: number
  public readonly claudeUnifiedTerminalStartupReadinessProgressGraceMs: number
  public readonly claudeUnifiedTerminalHostLivenessPollMs: number
  public readonly claudeUnifiedTerminalHostActionTimeoutMs: number
  public readonly claudeUnifiedTerminalAcceptedPromptEchoWindowMs: number
  public readonly claudeUnifiedTerminalInjectionRetryLimit: number
  public readonly claudeUnifiedTerminalInjectionRetryBaseDelayMs: number

  // Claude JSONL transcript repair (missing tool_result injection for interrupted tool calls).
  public readonly claudeTranscriptRepairWaitForToolUseIdsTimeoutMs: number
  public readonly claudeTranscriptRepairWaitForToolUseIdsPollIntervalMs: number

  // Claude remote launcher: grace window between requesting a turn interrupt and force-aborting
  // the underlying Claude Code subprocess during teardown (switch/exit).
  public readonly claudeRemoteInterruptThenTeardownGraceMs: number
  public readonly claudeRemoteIdleExitMs: number | null
  public readonly claudeLocalAbortEscalateAfterMs: number
  public readonly claudeLocalAbortKillAfterMs: number

  // Claude Task tool policy (remote mode).
  public readonly claudeTaskAllowRunInBackground: boolean
  /**
   * When a user aborts a Claude session, the vendor SDK may surface a cancellation as a process-level
   * unhandledRejection (known "Operation aborted" error). Within this short window after a user abort,
   * the CLI treats that specific error as non-fatal so the session runner does not crash and respawn.
   */
  public readonly claudeAbortUnhandledRejectionIgnoreWindowMs: number
  /**
   * When a user approves ExitPlanMode, the UI/metadata update that clears plan mode may arrive slightly
   * after Claude resumes tool execution. This latch window ensures same-turn tool calls are not denied
   * as "still in plan mode" while the metadata update propagates.
   */
  public readonly claudeExitPlanModeLatchMs: number
  /** Max number of per-message localIds remembered for ExitPlanMode latch. */
  public readonly claudeExitPlanModeLatchMaxEntries: number

  // Permission-request push notifications (best-effort; bounded retries).
  public readonly permissionRequestPushRetryDelaysMs: readonly number[]
  public readonly permissionRequestPushRetryMaxMs: number
  public readonly permissionRequestPushDedupeMaxEntries: number
  public readonly readyNotificationAssistantTextMaxChars: number

  // Execution runs and ephemeral tasks (session-process budgets).
  public readonly executionRunsMaxConcurrentPerSession: number | null
  public readonly ephemeralTasksMaxConcurrentPerSession: number | null
  public readonly executionRunsBoundedTimeoutMs: number | null
  public readonly executionRunsReviewBoundedTimeoutMs: number | null
  public readonly voiceAgentResponseTimeoutMs: number
  public readonly executionRunsMaxTurns: number | null
  public readonly executionRunsMaxDepth: number
  public readonly executionBudgetMaxConcurrentTotalPerSession: number | null
  public readonly executionBudgetMaxConcurrentByClass: Readonly<Record<string, number>>

  // Memory search (daemon-local indexing) limits.
  public readonly memoryMaxTranscriptWindowMessages: number
  public readonly memoryEmbeddingsRemoteRequestTimeoutMs: number

  // Replay-fork synopsis lookup (memory artifacts may be older than the most recent replay page).
  public readonly replaySynopsisScanMaxPages: number
  public readonly replaySynopsisScanPageSize: number
  // Replay seed prompt budget (prevents oversized provider prompts).
  public readonly replaySeedMaxChars: number
  // Replay transcript fetch size for seed hydration (best-effort; bounded by server /v1/messages limit).
  public readonly replaySeedCandidateLimit: number
  // Requests ONE seed hydration may spend walking the transcript backwards.
  public readonly replaySeedMaxTranscriptRequests: number
  // Wall clock for that whole walk (it runs while the user is waiting).
  public readonly replaySeedTranscriptDeadlineMs: number

  // Startup coordinator / deferred session buffering (fast-start).
  public readonly startupTimingEnabled: boolean
  public readonly startupDeferredSessionBufferMaxEntries: number
  public readonly startupDeferredSessionBufferMaxBytes: number
  public readonly startupPermissionSeedTranscriptTake: number
  public readonly startupOverridesCacheMaxAgeMs: number
  // Shell-bridge command context env policy (default: off).
  public readonly shellBridgeContextEnvMode: ShellBridgeContextEnvMode
  public readonly clientEncryptionRequirement: ClientEncryptionRequirement

  constructor() {
    // Check if we're running as daemon based on process args
    const { args } = parseRuntimeContextPrefixArgs(readCliProcessArgs())
    this.isDaemonProcess = isDaemonProcessArgv(args)
    normalizeDaemonProcessInheritedEnv({
      env: process.env,
      isDaemonProcess: this.isDaemonProcess,
    })
    this.publicReleaseRing = resolveManagedCliReleaseChannelSync({ processEnv: process.env, argv: process.argv, packageVersion: packageJson.version }).ringId

    // Directory configuration - Priority: HAPPIER_HOME_DIR env > default home dir
    this.happyHomeDir = resolveCliHappyHomeDir(process.env)

    this.logsDir = join(this.happyHomeDir, 'logs')
    this.settingsFile = join(this.happyHomeDir, 'settings.json')
    this.serversDir = join(this.happyHomeDir, 'servers')

    const envServerUrl = (process.env.HAPPIER_SERVER_URL ?? '').toString().trim();
    const envLocalServerUrl = (process.env.HAPPIER_LOCAL_SERVER_URL ?? '').toString().trim();
    const envWebappUrl = (process.env.HAPPIER_WEBAPP_URL ?? '').toString().trim();
    const envPublicServerUrl = (process.env.HAPPIER_PUBLIC_SERVER_URL ?? '').toString().trim();
    const envActiveServerIdRaw = (process.env.HAPPIER_ACTIVE_SERVER_ID ?? '').toString().trim();
    const envActiveServerId = isServerIdFilesystemSafe(envActiveServerIdRaw)
      ? envActiveServerIdRaw
      : null;
    const daemonLifecycleScopeIdRaw = (process.env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID ?? '').toString().trim();
    const daemonLifecycleScopeId = isServerIdFilesystemSafe(daemonLifecycleScopeIdRaw)
      ? daemonLifecycleScopeIdRaw
      : null;
    const persisted = readActiveServerFromSettingsFile(this.settingsFile);
    const resolved = resolveServerSelection({
      envServerUrl: envServerUrl || null,
      envLocalServerUrl: envLocalServerUrl || null,
      envPublicServerUrl: envPublicServerUrl || null,
      envWebappUrl: envWebappUrl || null,
      envActiveServerId,
      persisted,
      serversDir: this.serversDir,
    });

    this.serverUrl = resolved.serverUrl
    this.apiServerUrl = resolved.apiServerUrl
    this.publicServerUrl = resolved.serverUrl
    this.webappUrl = resolved.webappUrl
    this.activeServerId = sanitizeServerIdForFilesystem(resolved.activeServerId, 'cloud')

    this.activeServerDir = join(this.serversDir, this.activeServerId)
    this.shellBridgeContextEnvMode = resolveShellBridgeContextEnvMode(process.env)
    this.clientEncryptionRequirement = resolveClientEncryptionRequirementEnv(process.env)
    this.legacyPrivateKeyFile = join(this.happyHomeDir, 'access.key')
    this.privateKeyFile = join(this.activeServerDir, 'access.key')
    this.installationIdentityFile = join(this.happyHomeDir, 'installation-identity.json')
    const daemonLifecycleDir = daemonLifecycleScopeId
      ? join(this.serversDir, daemonLifecycleScopeId)
      : this.activeServerDir
    this.daemonStateFile = join(daemonLifecycleDir, CANONICAL_DAEMON_STATE_BASENAME)
    this.connectedServiceBrokerStateFile = join(daemonLifecycleDir, 'connected-service-broker.state.json')
    this.daemonLockFile = join(daemonLifecycleDir, `${CANONICAL_DAEMON_STATE_BASENAME}.lock`)

    const attachMaxAgeRaw = String(process.env.HAPPIER_SESSION_ATTACH_FILE_MAX_AGE_MS ?? '').trim();
    const attachMaxAgeMs = Number.parseInt(attachMaxAgeRaw, 10);
    // Default: 10 minutes. Set to 0 to disable pruning.
    this.sessionAttachFileMaxAgeMs =
      attachMaxAgeRaw === '0'
        ? 0
        : Number.isFinite(attachMaxAgeMs) && attachMaxAgeMs >= 1
          ? attachMaxAgeMs
          : 10 * 60_000;

    // Default: 60s. Defensive minimum: 1s.
    this.sessionControlHttpTimeoutMs = resolveIntEnvWithBounds('HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS', {
      min: 1000, default: 60_000,
    });

    const vendorHelpTimeoutRaw = String(process.env.HAPPIER_VENDOR_CLI_HELP_TIMEOUT_MS ?? '').trim();
    const vendorHelpTimeoutMs = Number.parseInt(vendorHelpTimeoutRaw, 10);
    // Default: 5s. Set to 0 to disable timeouts.
    this.vendorCliHelpTimeoutMs =
      vendorHelpTimeoutRaw === '0'
        ? 0
        : Number.isFinite(vendorHelpTimeoutMs) && vendorHelpTimeoutMs >= 250
          ? Math.min(vendorHelpTimeoutMs, 60_000)
          : 5_000;

    this.daemonReattachCatchUpConcurrency = resolveIntEnvWithBounds(
      'HAPPIER_DAEMON_REATTACH_CATCHUP_CONCURRENCY',
      { min: 1, max: 16, default: 4 },
    );

    // Default: 5s. Set to 0 to disable waiting.
    this.daemonSpawnExistingSessionWaitForExitMs = resolveIntEnvWithBounds(
      'HAPPIER_DAEMON_SPAWN_EXISTING_SESSION_WAIT_FOR_EXIT_MS',
      { min: 0, max: 60_000, default: 5_000 },
    );
    // Default: 50ms. Defensive bounds protect against busy-wait.
    this.daemonSpawnExistingSessionWaitForExitPollIntervalMs = resolveIntEnvWithBounds(
      'HAPPIER_DAEMON_SPAWN_EXISTING_SESSION_WAIT_FOR_EXIT_POLL_INTERVAL_MS',
      { min: 10, max: 2_000, default: 50 },
    );
    // Default: 15s. Set to 0 to disable waiting.
    this.daemonStopSessionWaitForExitMs = resolveIntEnvWithBounds(
      'HAPPIER_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_MS',
      { min: 0, max: 60_000, default: 15_000 },
    );
    // Default: 100ms. Defensive bounds protect against busy-wait.
    this.daemonStopSessionWaitForExitPollIntervalMs = resolveIntEnvWithBounds(
      'HAPPIER_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_POLL_INTERVAL_MS',
      { min: 10, max: 2_000, default: 100 },
    );

    // Default: 6 hours. Defensive minimum: 1 minute.
    this.installablesRuntimeAutoUpdateCheckIntervalMs = resolveIntEnvWithBounds(
      'HAPPIER_INSTALLABLES_AUTO_UPDATE_CHECK_INTERVAL_MS',
      { min: 60_000, default: 6 * 60 * 60_000 },
    );

    // Default: 2.5MB. Defensive minimum: 1 byte.
    this.filesReadMaxBytes = resolveIntEnvWithBounds('HAPPIER_FILES_READ_MAX_BYTES', {
      min: 1, default: 2_500_000,
    });

    // Default: the largest reply packet the relay keeps the socket open for (its packet limit, or
    // what the supported uplink uploads before the heartbeat deadline), minus reply framing.
    // Raise it only on a faster uplink and within the relay's HAPPIER_SOCKET_MAX_HTTP_BUFFER_SIZE.
    this.rpcResponseMaxBytes = resolveIntEnvWithBounds('HAPPIER_RPC_RESPONSE_MAX_BYTES', {
      min: 1, default: SOCKET_RPC_DEFAULT_RESPONSE_MAX_BYTES,
    });

    // Default: 2.5MB. Defensive min: 1 byte; max: 10MB.
    this.promptTransferJsonMaxBytes = resolveIntEnvWithBounds('HAPPIER_PROMPT_TRANSFER_JSON_MAX_BYTES', {
      min: 1, max: 10_000_000, default: 2_500_000,
    });

    // Default: 256KB. Defensive min: 1KB; max: 5MB.
    this.filesTransferChunkBytes = resolveIntEnvWithBounds('HAPPIER_FILES_TRANSFER_CHUNK_BYTES', {
      min: 1024, max: 5_000_000, default: 256_000,
    });

    // Default: 10 minutes. Defensive min: 1s; max: 60 minutes.
    this.filesTransferSessionTtlMs = resolveIntEnvWithBounds('HAPPIER_FILES_TRANSFER_SESSION_TTL_MS', {
      min: 1000, max: 60 * 60_000, default: 10 * 60_000,
    });

    // Default: 50MB. Defensive minimum: 1 byte.
    this.filesUploadMaxFileBytes = resolveIntEnvWithBounds('HAPPIER_FILES_UPLOAD_MAX_FILE_BYTES', {
      min: 1, default: 50 * 1024 * 1024,
    });

    // Default: 50MB. Defensive minimum: 1 byte.
    this.filesDownloadMaxFileBytes = resolveIntEnvWithBounds('HAPPIER_FILES_DOWNLOAD_MAX_FILE_BYTES', {
      min: 1, default: 50 * 1024 * 1024,
    });

    // Default: 100MB. Defensive minimum: 1 byte.
    this.filesZipMaxTotalBytes = resolveIntEnvWithBounds('HAPPIER_FILES_ZIP_MAX_TOTAL_BYTES', {
      min: 1, default: 100 * 1024 * 1024,
    });

    // Default: 10k. Defensive minimum: 1 entry; max: 100k.
    this.filesZipMaxEntryCount = resolveIntEnvWithBounds('HAPPIER_FILES_ZIP_MAX_ENTRY_COUNT', {
      min: 1, max: 100_000, default: 10_000,
    });

    const defaultZipExcludedTopLevelDirs = '.git,.sl,node_modules,.happier';
    const filesZipExcludedTopLevelDirsRaw = String(process.env.HAPPIER_FILES_ZIP_EXCLUDED_TOP_LEVEL_DIRS ?? '').trim();
    const zipExcludedTopLevelDirsCsv = filesZipExcludedTopLevelDirsRaw || defaultZipExcludedTopLevelDirs;
    const zipExcludedTopLevelDirs = zipExcludedTopLevelDirsCsv
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const zipExcludedUnique = new Set<string>();
    const zipExcludedOut: string[] = [];
    for (const value of zipExcludedTopLevelDirs) {
      if (zipExcludedUnique.has(value)) continue;
      zipExcludedUnique.add(value);
      zipExcludedOut.push(value);
    }
    this.filesZipExcludedTopLevelDirs = zipExcludedOut;

    // Workspace replication blob-pack sizing (Appendix A).
    this.workspaceReplicationBlobPackTargetBytes = resolveIntEnvWithBounds(
      'HAPPIER_WORKSPACE_REPLICATION_BLOB_PACK_TARGET_BYTES',
      // Defensive max prevents accidentally configuring multi-GB packs that can thrash disk/network.
      { min: 1, max: 1024 * 1024 * 1024, default: 128 * 1024 * 1024 },
    );
    this.workspaceReplicationBlobPackMaxBlobs = resolveIntEnvWithBounds(
      'HAPPIER_WORKSPACE_REPLICATION_BLOB_PACK_MAX_BLOBS',
      // Defensive max prevents digest lists (carried in bounded transport metadata envelopes) from
      // exceeding hard caps and turning into huge work multipliers.
      { min: 1, max: 768, default: 256 },
    );
    this.workspaceReplicationBlobPackMaxSingleBlobBytes = resolveIntEnvWithBounds(
      'HAPPIER_WORKSPACE_REPLICATION_BLOB_PACK_MAX_SINGLE_BLOB_BYTES',
      // Large files exist, but avoid unbounded values that can destabilize the daemon.
      { min: 1, max: 4 * 1024 * 1024 * 1024, default: 1024 * 1024 * 1024 },
    );

    this.isExperimentalEnabled = ['true', '1', 'yes'].includes(process.env.HAPPIER_EXPERIMENTAL?.toLowerCase() || '');
    this.disableCaffeinate = ['true', '1', 'yes'].includes(process.env.HAPPIER_DISABLE_CAFFEINATE?.toLowerCase() || '');
    const forceWebsocketRaw = (process.env.HAPPIER_SOCKET_FORCE_WEBSOCKET ?? '').toString().trim().toLowerCase();
    this.socketForceWebsocketOnly = ['true', '1', 'yes', 'on'].includes(forceWebsocketRaw);

    const socketTransportsRaw = (process.env.HAPPIER_SOCKET_TRANSPORTS ?? '').toString().trim().toLowerCase();
    const parsedSocketTransports = (() => {
      if (!socketTransportsRaw) return null;
      const allowed = new Set(['websocket', 'polling']);
      const seen = new Set<string>();
      const out: string[] = [];
      for (const raw of socketTransportsRaw.split(',')) {
        const value = raw.trim().toLowerCase();
        if (!value) continue;
        if (!allowed.has(value)) continue;
        if (seen.has(value)) continue;
        seen.add(value);
        out.push(value);
      }
      return out.length > 0 ? out : null;
    })();

    // Default to polling-first so Socket.IO can reliably upgrade to websocket when the reverse proxy supports it.
    // This avoids "websocket-first" failure modes where some proxies/CDNs break the upgrade path and do not cleanly
    // fall back, which can leave machines appearing offline even though HTTP polling is functional.
    this.socketIoTransports =
      parsedSocketTransports
      ?? (this.socketForceWebsocketOnly ? ['websocket'] : ['polling', 'websocket']);

    // Defaults chosen to balance UI responsiveness and background traffic:
    // - thinking: ~2s so UI connecting mid-turn sees 'thinking' quickly
    // - idle: ~15s to reduce noise while maintaining presence
    this.sessionKeepAliveIdleMs = resolveIntEnvWithBounds('HAPPIER_SESSION_KEEPALIVE_IDLE_MS', {
      min: 1000, default: 15_000,
    });
    this.sessionKeepAliveThinkingMs = resolveIntEnvWithBounds('HAPPIER_SESSION_KEEPALIVE_THINKING_MS', {
      min: 500, default: 2_000,
    });

    this.pendingQueueStateReconcileThrottleMs = resolveIntEnvWithBounds(
      'HAPPIER_PENDING_QUEUE_STATE_RECONCILE_THROTTLE_MS',
      { min: 1_000, max: 60_000, default: 15_000 },
    );
    this.promptLoopUserMessageSeqWaitTimeoutMs = resolveIntEnvWithBounds(
      'HAPPIER_PROMPT_LOOP_USER_MESSAGE_SEQ_WAIT_TIMEOUT_MS',
      { min: 0, max: 10_000, default: 1_000 },
    );

    this.codexAppServerTurnCompletionSettleMs = resolveIntEnvWithBounds(
      'HAPPIER_CODEX_APP_SERVER_TURN_COMPLETION_SETTLE_MS',
      { min: 0, max: 5_000, default: 25 },
    );

    const claudeMcpDirectHttpRaw = String(process.env.HAPPIER_CLAUDE_MCP_DIRECT_HTTP ?? '').trim().toLowerCase();
    // Off by default: Claude Code reaches MCP servers through Happier's stdio bridges.
    this.claudeMcpDirectHttpEnabled =
      claudeMcpDirectHttpRaw === '1' || claudeMcpDirectHttpRaw === 'true' || claudeMcpDirectHttpRaw === 'yes' || claudeMcpDirectHttpRaw === 'on';

    const mcpKeepAliveRaw = String(process.env.HAPPIER_MCP_SSE_KEEPALIVE_INTERVAL_MS ?? '').trim();
    const mcpKeepAliveMs = Number.parseInt(mcpKeepAliveRaw, 10);
    // Default: 15s. Must be < client idle timeouts (~5 minutes observed in Claude Code logs).
    // Set to 0 to disable (not recommended).
    this.mcpSseKeepAliveIntervalMs =
      mcpKeepAliveRaw === '0' ? null : (Number.isFinite(mcpKeepAliveMs) && mcpKeepAliveMs >= 10 ? mcpKeepAliveMs : 15_000);
    this.mcpToolCallTimeoutMs = resolveIntEnvWithBounds('HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS', {
      min: 1,
      max: MAX_SAFE_NODE_TIMEOUT_MS,
      default: DEFAULT_MCP_TOOL_CALL_TIMEOUT_MS,
    });
    this.mcpExecutionRunWaitTimeoutGraceMs = resolveIntEnvWithBounds(
      'HAPPIER_MCP_EXECUTION_RUN_WAIT_TIMEOUT_GRACE_MS',
      {
        min: 0,
        max: MAX_SAFE_NODE_TIMEOUT_MS,
        default: DEFAULT_EXECUTION_RUN_WAIT_MCP_TIMEOUT_GRACE_MS,
      },
    );
    this.codexHappierMcpToolCallTimeoutMs = resolveIntEnvWithBounds(
      'HAPPIER_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS',
      {
        min: 60_000,
        max: MAX_SAFE_NODE_TIMEOUT_MS,
        default: DEFAULT_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS,
      },
    );

    const parseCsvNumberList = (raw: string, opts: { min: number; max: number }): number[] | null => {
      const value = raw.trim();
      if (!value) return null;
      const out: number[] = [];
      const seen = new Set<number>();
      for (const part of value.split(',')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const parsed = Number.parseInt(trimmed, 10);
        if (!Number.isFinite(parsed)) continue;
        const clamped = Math.max(opts.min, Math.min(opts.max, parsed));
        if (seen.has(clamped)) continue;
        seen.add(clamped);
        out.push(clamped);
      }
      return out.length > 0 ? out : null;
    };

    const pushRetryDelays =
      parseCsvNumberList(String(process.env.HAPPIER_PERMISSION_REQUEST_PUSH_RETRY_DELAYS_MS ?? ''), { min: 0, max: 600_000 })
      ?? [2_500, 10_000, 30_000, 60_000];
    this.permissionRequestPushRetryDelaysMs = pushRetryDelays;

    this.permissionRequestPushRetryMaxMs = resolveIntEnvWithBounds(
      'HAPPIER_PERMISSION_REQUEST_PUSH_RETRY_MAX_MS',
      { min: 0, max: 60 * 60_000, default: 10 * 60_000 },
    );
    this.permissionRequestPushDedupeMaxEntries = resolveIntEnvWithBounds(
      'HAPPIER_PERMISSION_REQUEST_PUSH_DEDUPE_MAX',
      { min: 0, max: 50_000, default: 2_000 },
    );
    this.readyNotificationAssistantTextMaxChars = resolveIntEnvWithBounds(
      'HAPPIER_READY_NOTIFICATION_ASSISTANT_TEXT_MAX_CHARS',
      { min: 1, max: 10_000, default: 4_096 },
    );

    this.transcriptLookupRequestTimeoutMs = resolveIntEnvWithBounds(
      'HAPPIER_TRANSCRIPT_LOOKUP_REQUEST_TIMEOUT_MS',
      { min: 250, default: 10_000 },
    );
    this.transcriptLookupPollIntervalMs = resolveIntEnvWithBounds(
      'HAPPIER_TRANSCRIPT_LOOKUP_POLL_INTERVAL_MS',
      { min: 10, default: 150 },
    );

    const transcriptLookupErrorBackoffBaseRaw = Number.parseInt(
      String(process.env.HAPPIER_TRANSCRIPT_LOOKUP_ERROR_BACKOFF_BASE_MS ?? ''),
      10,
    );
    this.transcriptLookupErrorBackoffBaseMs =
      Number.isFinite(transcriptLookupErrorBackoffBaseRaw) && transcriptLookupErrorBackoffBaseRaw >= 10
        ? transcriptLookupErrorBackoffBaseRaw
        : Math.max(50, this.transcriptLookupPollIntervalMs);

    const transcriptLookupErrorBackoffMaxRaw = Number.parseInt(
      String(process.env.HAPPIER_TRANSCRIPT_LOOKUP_ERROR_BACKOFF_MAX_MS ?? ''),
      10,
    );
    this.transcriptLookupErrorBackoffMaxMs =
      Number.isFinite(transcriptLookupErrorBackoffMaxRaw) && transcriptLookupErrorBackoffMaxRaw >= this.transcriptLookupErrorBackoffBaseMs
        ? transcriptLookupErrorBackoffMaxRaw
        : Math.max(this.transcriptLookupErrorBackoffBaseMs, 2_000);

    const transcriptLookupKeepAliveRaw = String(process.env.HAPPIER_TRANSCRIPT_LOOKUP_KEEPALIVE ?? '').trim().toLowerCase();
    this.transcriptLookupKeepAliveEnabled =
      transcriptLookupKeepAliveRaw.length === 0 ? true : ['1', 'true', 'yes', 'on'].includes(transcriptLookupKeepAliveRaw);

    this.transcriptRecoveryDelayMs = resolveIntEnvWithBounds('HAPPIER_TRANSCRIPT_RECOVERY_DELAY_MS', {
      min: 0, default: 500,
    });
    this.transcriptRecoveryMaxWaitMs = resolveIntEnvWithBounds('HAPPIER_TRANSCRIPT_RECOVERY_MAX_WAIT_MS', {
      min: 250, default: 7_500,
    });

    this.transcriptRecoveryMaxConcurrent = resolveIntEnvWithBounds('HAPPIER_TRANSCRIPT_RECOVERY_MAX_CONCURRENT', {
      min: 1, default: 2,
    });

    this.transcriptRecoveryErrorLogThrottleMs = resolveIntEnvWithBounds(
      'HAPPIER_TRANSCRIPT_RECOVERY_ERROR_LOG_THROTTLE_MS',
      { min: 0, default: 5_000 },
    );

    this.startupTranscriptCatchUpSeqRewind = resolveIntEnvWithBounds(
      'HAPPIER_STARTUP_TRANSCRIPT_CATCH_UP_SEQ_REWIND',
      { min: 0, default: 1, max: 1000 },
    );

    this.claudeTaskOutputMaxPendingPerAgent = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_TASKOUTPUT_MAX_PENDING_PER_AGENT', { min: 0, default: 2000 },
    );
    this.claudeTaskOutputMaxSeenUuidsPerSidechain = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_TASKOUTPUT_MAX_SEEN_UUIDS_PER_SIDECHAIN', { min: 0, default: 5000 },
    );
    this.claudeTaskOutputMaxToolUseEntries = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_TASKOUTPUT_MAX_TOOLUSE_ENTRIES', { min: 0, default: 5000 },
    );
    this.claudeTaskOutputMaxAgentMappings = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_TASKOUTPUT_MAX_AGENT_MAPPINGS', { min: 0, default: 2000 },
    );

    // Default: 250ms. Prevents tight loops when waitForMetadataUpdate returns false (e.g. detached session client).
    this.claudeMetadataWatcherIdleBackoffMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_METADATA_WATCHER_IDLE_BACKOFF_MS',
      { min: 25, max: 60_000, default: 250 },
    );

    // Default: 15s. Set to 0 to disable.
    this.claudeTranscriptMissingWarningMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_TRANSCRIPT_MISSING_WARNING_MS',
      { min: 0, max: 2 * 60_000, default: 15_000 },
    );
    this.claudeLocalTurnCompletionQuiescenceMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_LOCAL_TURN_COMPLETION_QUIESCENCE_MS',
      { min: 0, max: 30_000, default: 500 },
    );
    this.claudeUnifiedTerminalStartupReadinessPollMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_STARTUP_READINESS_POLL_MS',
      { min: 25, max: 5_000, default: 250 },
    );
    this.claudeUnifiedTerminalStartupReadinessTimeoutMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_STARTUP_READINESS_TIMEOUT_MS',
      { min: 250, max: 120_000, default: 15_000 },
    );
    // Hard ceiling for the adaptive startup-readiness window (D17): a live host that is still
    // progressing (heavy/xhigh fresh startups) keeps polling past the base timeout up to this ceiling
    // instead of being killed before the interactive composer renders.
    this.claudeUnifiedTerminalStartupReadinessExtendedTimeoutMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_STARTUP_READINESS_EXTENDED_TIMEOUT_MS',
      { min: 250, max: 300_000, default: 60_000 },
    );
    // Static-screen grace past the base window (D17): a live host whose screen is unchanged for this
    // long is considered stuck and times out (surfacing diagnostics) instead of extending forever.
    this.claudeUnifiedTerminalStartupReadinessProgressGraceMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_STARTUP_READINESS_PROGRESS_GRACE_MS',
      { min: 250, max: 60_000, default: 8_000 },
    );
    this.claudeUnifiedTerminalHostLivenessPollMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_HOST_LIVENESS_POLL_MS',
      { min: 1_000, max: 30_000, default: 30_000 },
    );
    this.claudeUnifiedTerminalHostActionTimeoutMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_HOST_ACTION_TIMEOUT_MS',
      { min: 100, max: 60_000, default: 15_000 },
    );
    this.claudeUnifiedTerminalAcceptedPromptEchoWindowMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_ACCEPTED_PROMPT_ECHO_WINDOW_MS',
      { min: 100, max: 10 * 60_000, default: 30_000 },
    );
    this.claudeUnifiedTerminalInjectionRetryLimit = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_INJECTION_RETRY_LIMIT',
      { min: 0, max: 10, default: 3 },
    );
    this.claudeUnifiedTerminalInjectionRetryBaseDelayMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_UNIFIED_TERMINAL_INJECTION_RETRY_BASE_DELAY_MS',
      { min: 1, max: 60_000, default: 250 },
    );

    // Default: 250ms. Best-effort grace window for the transcript to settle and for tool_use/tool_result
    // blocks to flush to disk before we attempt to patch missing tool_result entries after an interrupt.
    this.claudeTranscriptRepairWaitForToolUseIdsTimeoutMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_TIMEOUT_MS',
      { min: 0, max: 60_000, default: 250 },
    );
    this.claudeTranscriptRepairWaitForToolUseIdsPollIntervalMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_TRANSCRIPT_REPAIR_WAIT_TOOL_USE_IDS_POLL_INTERVAL_MS',
      { min: 10, max: 5_000, default: 25 },
    );

    // Default: 5000ms. On switch/exit we prefer to request a turn interrupt first, then allow a brief
    // window for Claude to cleanly settle before we force-abort the subprocess.
    this.claudeRemoteInterruptThenTeardownGraceMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_REMOTE_INTERRUPT_THEN_TEARDOWN_GRACE_MS',
      { min: 0, max: 30_000, default: 5_000 },
    );

    // Optional timeout override after the user opts in through Claude settings. An absent or invalid
    // value leaves the app timeout authoritative; 0 disables reclamation even when opted in.
    // Capped at the longest delay setTimeout supports; Node fires larger delays after 1 ms.
    this.claudeRemoteIdleExitMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_REMOTE_IDLE_EXIT_MS',
      { min: 0, max: 2 ** 31 - 1, default: null },
    );

    // Default: 3000ms. On local mode switching we send SIGINT first, then give Claude Code some time
    // to close cleanly before escalating signals.
    this.claudeLocalAbortEscalateAfterMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_LOCAL_ABORT_ESCALATE_AFTER_MS',
      { min: 0, max: 60_000, default: 3_000 },
    );
    // Default: 15000ms. Hard kill is a last resort; allow generous time for shutdown.
    this.claudeLocalAbortKillAfterMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_LOCAL_ABORT_KILL_AFTER_MS',
      { min: 0, max: 5 * 60_000, default: 15_000 },
    );

    const allowTaskBackgroundRaw = String(process.env.HAPPIER_CLAUDE_TASK_ALLOW_RUN_IN_BACKGROUND ?? '')
      .trim()
      .toLowerCase();
    this.claudeTaskAllowRunInBackground = ['1', 'true', 'yes', 'on'].includes(allowTaskBackgroundRaw);

    // Default: 10s. Set to 0 to disable suppression.
    this.claudeAbortUnhandledRejectionIgnoreWindowMs = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_ABORT_UNHANDLED_REJECTION_IGNORE_WINDOW_MS',
      { min: 0, max: 60_000, default: 10_000 },
    );

    // Default: 15s. Needs to be long enough to cover same-turn tool calls while metadata update propagates.
    this.claudeExitPlanModeLatchMs = resolveIntEnvWithBounds('HAPPIER_CLAUDE_EXIT_PLAN_MODE_LATCH_MS', {
      min: 0, max: 5 * 60_000, default: 15_000,
    });
    this.claudeExitPlanModeLatchMaxEntries = resolveIntEnvWithBounds(
      'HAPPIER_CLAUDE_EXIT_PLAN_MODE_LATCH_MAX_ENTRIES',
      { min: 1, max: 2_000, default: 100 },
    );

    const maxConcurrentRunsRaw = Number.parseInt(String(process.env.HAPPIER_EXECUTION_RUNS_MAX_CONCURRENT_PER_SESSION ?? ''), 10);
    const boundedTimeoutRaw = Number.parseInt(String(process.env.HAPPIER_EXECUTION_RUNS_BOUNDED_TIMEOUT_MS ?? ''), 10);
    const reviewBoundedTimeoutRaw = Number.parseInt(
      String(process.env.HAPPIER_EXECUTION_RUNS_REVIEW_BOUNDED_TIMEOUT_MS ?? ''),
      10,
    );
    const maxTurnsRaw = Number.parseInt(String(process.env.HAPPIER_EXECUTION_RUNS_MAX_TURNS ?? ''), 10);
    const budgetTotalRaw = Number.parseInt(String(process.env.HAPPIER_EXECUTION_BUDGET_MAX_CONCURRENT_TOTAL_PER_SESSION ?? ''), 10);
    const budgetByClassRaw = String(process.env.HAPPIER_EXECUTION_BUDGET_MAX_CONCURRENT_BY_CLASS_JSON ?? '').trim();

    // Intentionally unlimited by default: execution runs are first-class sub-sessions and should not
    // inherit an arbitrary product cap unless an operator explicitly configures one.
    this.executionRunsMaxConcurrentPerSession =
      Number.isFinite(maxConcurrentRunsRaw) && maxConcurrentRunsRaw >= 1 ? maxConcurrentRunsRaw : null;
    const maxConcurrentEphemeralTasksRaw = Number.parseInt(
      String(process.env.HAPPIER_EPHEMERAL_TASKS_MAX_CONCURRENT_PER_SESSION ?? ''),
      10,
    );
    // Intentionally unlimited by default: ephemeral tasks (including reviews and automation helpers) can be long-lived,
    // and concurrency limits should only be applied when an operator explicitly configures them.
    this.ephemeralTasksMaxConcurrentPerSession =
      Number.isFinite(maxConcurrentEphemeralTasksRaw) && maxConcurrentEphemeralTasksRaw >= 1
        ? maxConcurrentEphemeralTasksRaw
        : null;
    // Intentionally no wall-clock timeout by default: users should stop long-running plan/delegate/review
    // runs explicitly, while operators can still opt into caps via env overrides.
    this.executionRunsBoundedTimeoutMs =
      Number.isFinite(boundedTimeoutRaw) && boundedTimeoutRaw >= 1_000 ? boundedTimeoutRaw : null;
    this.executionRunsReviewBoundedTimeoutMs =
      Number.isFinite(reviewBoundedTimeoutRaw) && reviewBoundedTimeoutRaw >= 1_000 ? reviewBoundedTimeoutRaw : null;
    this.voiceAgentResponseTimeoutMs = resolveIntEnvWithBounds('HAPPIER_VOICE_AGENT_RESPONSE_TIMEOUT_MS', {
      min: 1_000,
      default: 120_000,
    });
    // Intentionally unlimited by default: long-lived execution runs should not stop unexpectedly.
    this.executionRunsMaxTurns = Number.isFinite(maxTurnsRaw) && maxTurnsRaw >= 1 ? Math.trunc(maxTurnsRaw) : null;
    // Depth 0 means "no nested runs allowed". Default 1 allows one nested hop when explicitly linked.
    this.executionRunsMaxDepth = resolveIntEnvWithBounds('HAPPIER_EXECUTION_RUNS_MAX_DEPTH', {
      min: 0, default: 1,
    });

    this.executionBudgetMaxConcurrentTotalPerSession =
      Number.isFinite(budgetTotalRaw) && budgetTotalRaw >= 1 ? budgetTotalRaw : null;

    const parsedBudgetByClass: Record<string, number> = {};
    if (budgetByClassRaw) {
      try {
        const parsed = JSON.parse(budgetByClassRaw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            const cls = String(key ?? '').trim();
            if (!cls) continue;
            const num = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
            if (!Number.isFinite(num)) continue;
            const int = Math.floor(num);
            if (int < 1) continue;
            parsedBudgetByClass[cls] = int;
          }
        }
      } catch {
        // ignore invalid json
      }
    }
    this.executionBudgetMaxConcurrentByClass = Object.freeze(parsedBudgetByClass);

    // Default: 250 messages. Hard bounds protect daemon from excessive replay windows.
    // Min 50 ensures meaningful windows; max 500 matches server enforcement.
    this.memoryMaxTranscriptWindowMessages = resolveIntEnvWithBounds(
      'HAPPIER_MEMORY_MAX_TRANSCRIPT_WINDOW_MESSAGES',
      { min: 50, max: 500, default: 250 },
    );
    this.memoryEmbeddingsRemoteRequestTimeoutMs = resolveIntEnvWithBounds(
      'HAPPIER_MEMORY_EMBEDDINGS_REMOTE_REQUEST_TIMEOUT_MS',
      { min: 1_000, default: 15_000 },
    );

    // Default: 6 pages (enough to find the latest memory synopsis without scanning arbitrarily far back).
    // Min 0 disables the scan; max 25 is a hard safety cap.
    this.replaySynopsisScanMaxPages = resolveIntEnvWithBounds('HAPPIER_REPLAY_SYNOPSIS_SCAN_MAX_PAGES', {
      min: 0, max: 25, default: 6,
    });
    // Default: 500 (server max). Min 1; max 500 to match server enforcement.
    this.replaySynopsisScanPageSize = resolveIntEnvWithBounds('HAPPIER_REPLAY_SYNOPSIS_SCAN_PAGE_SIZE', {
      min: 1, max: 500, default: 500,
    });
    // Default: 120k chars. Hard bounds protect providers from oversized replay seeds.
    // Max 200k is a safety cap. The min is not a round number for its own sake:
    // the builder's frame floor is 814 characters after the container
    // restructure (pinned in `happierReplayPrompt.spec.ts`), and below the floor
    // it correctly returns NO seed rather than a frame with no transcript under
    // it. A clamp beneath that floor therefore promises an operator a prompt it
    // cannot deliver — the old min of 500 did exactly that. 1024 sits above the
    // measured floor with room for the frame to grow; if the frame text grows
    // past it, that spec's floor assertion fails first and names this clamp.
    // Caller-supplied `maxSeedChars` on the wire is NOT clamped here and may be
    // lower; the builder owns its contract at every budget.
    this.replaySeedMaxChars = resolveIntEnvWithBounds('HAPPIER_REPLAY_MAX_SEED_CHARS', {
      min: HAPPIER_REPLAY_SEED_MIN_CHARS, max: HAPPIER_REPLAY_SEED_MAX_CHARS, default: 120_000,
    });
    // Default: 500 (server max). Min 50 ensures meaningful context; max 500 matches server enforcement.
    this.replaySeedCandidateLimit = resolveIntEnvWithBounds('HAPPIER_REPLAY_SEED_CANDIDATE_LIMIT', {
      min: 50, max: 500, default: 500,
    });
    // Default: 8 requests per hydration. `/v1/sessions/:id/messages` is shared and
    // rate-limited per user, and the walk is bounded by CHARACTERS, not requests —
    // 8 full pages is what it takes to fill the default 120k budget even when the
    // server ignores the role filter and the yield collapses to raw-row density.
    // The ceiling is per hydration, never per chain segment.
    this.replaySeedMaxTranscriptRequests = resolveIntEnvWithBounds('HAPPIER_REPLAY_SEED_MAX_TRANSCRIPT_REQUESTS', {
      min: 1, max: 24, default: 8,
    });
    // Default: 15s for the whole walk. The per-request timeout is 10s, so an
    // unbounded walk could sit for 80s in a path that runs AFTER the source
    // runtime was stopped and while the user is waiting for the switch.
    this.replaySeedTranscriptDeadlineMs = resolveIntEnvWithBounds('HAPPIER_REPLAY_SEED_TRANSCRIPT_DEADLINE_MS', {
      min: 1_000, max: 120_000, default: 15_000,
    });

    const startupTimingRaw = String(process.env.HAPPIER_STARTUP_TIMING_ENABLED ?? '').trim().toLowerCase();
    this.startupTimingEnabled = startupTimingRaw === '1' || startupTimingRaw === 'true' || startupTimingRaw === 'yes' || startupTimingRaw === 'on';

    // Defaults: conservative bounds to buffer early startup writes until the server session attaches.
    this.startupDeferredSessionBufferMaxEntries = resolveIntEnvWithBounds(
      'HAPPIER_STARTUP_DEFERRED_SESSION_MAX_ENTRIES', { min: 10, default: 500 },
    );
    this.startupDeferredSessionBufferMaxBytes = resolveIntEnvWithBounds(
      'HAPPIER_STARTUP_DEFERRED_SESSION_MAX_BYTES', { min: 1024, default: 256_000 },
    );

    // Default: 50 messages (enough to recover the latest permission intent without excessive transcript fetches).
    this.startupPermissionSeedTranscriptTake = resolveIntEnvWithBounds(
      'HAPPIER_STARTUP_PERMISSION_SEED_TRANSCRIPT_TAKE',
      { min: 1, max: 500, default: 50 },
    );

    // Default: 7 days. Used only to seed fast-start permission/model defaults when explicit args are missing.
    this.startupOverridesCacheMaxAgeMs = resolveIntEnvWithBounds(
      'HAPPIER_STARTUP_OVERRIDES_CACHE_MAX_AGE_MS',
      { min: 0, default: 7 * 24 * 60 * 60 * 1000 },
    );

    this.currentCliVersion = packageJson.version

    // Variant configuration is handled by caller/UX; configuration must not write to stdout/stderr.

    if (!existsSync(this.happyHomeDir)) {
      mkdirSync(this.happyHomeDir, { recursive: true })
    }
    if (process.platform !== 'win32') {
      try {
        chmodSync(this.happyHomeDir, 0o700)
      } catch {
        // best-effort
      }
    }

    // Ensure directories exist
    if (!existsSync(this.logsDir)) {
      mkdirSync(this.logsDir, { recursive: true })
    }
    if (!existsSync(this.serversDir)) {
      mkdirSync(this.serversDir, { recursive: true })
    }
    if (!existsSync(this.activeServerDir)) {
      mkdirSync(this.activeServerDir, { recursive: true })
    }
    if (process.platform !== 'win32') {
      try {
        chmodSync(this.logsDir, 0o700)
      } catch {
        // best-effort
      }
      try {
        chmodSync(this.serversDir, 0o700)
      } catch {
        // best-effort
      }
      try {
        chmodSync(this.activeServerDir, 0o700)
      } catch {
        // best-effort
      }
    }

    // Best-effort tightening for existing sensitive files (covers upgrades from older versions).
    if (process.platform !== 'win32') {
      const maybeSensitiveFiles = [
        this.settingsFile,
        this.legacyPrivateKeyFile,
        this.privateKeyFile,
        this.installationIdentityFile,
        this.daemonStateFile,
        this.daemonLockFile,
      ]
      for (const file of maybeSensitiveFiles) {
        try {
          if (existsSync(file)) chmodSync(file, 0o600)
        } catch {
          // best-effort
        }
      }
    }
  }
}

type PersistedServerProfile = Readonly<{
  id: string;
  serverUrl: string;
  localServerUrl?: string;
  webappUrl: string;
}>;

type PersistedServerSettings = Readonly<{
  activeServerId: string;
  servers: Record<string, PersistedServerProfile>;
}>;

function readActiveServerFromSettingsFile(path: string): PersistedServerSettings | null {
  try {
    if (!existsSync(path)) return null;
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const schemaVersion = Number((raw as any).schemaVersion ?? 0);
    if (!Number.isFinite(schemaVersion) || schemaVersion < 5) return null;
    const activeServerId = sanitizeServerIdForFilesystem((raw as any).activeServerId ?? '', '');
    const serversRaw = (raw as any).servers;
    if (!activeServerId || !serversRaw || typeof serversRaw !== 'object') return null;
        const servers: Record<string, PersistedServerProfile> = {};
        const normalizeUrl = (value: unknown): string => String(value ?? '').trim().replace(/\/+$/, '');
        for (const [id, v] of Object.entries(serversRaw as Record<string, any>)) {
          const sid = sanitizeServerIdForFilesystem((v as any)?.id ?? id, '');
          const serverUrlRaw = normalizeUrl((v as any)?.serverUrl);
          const legacyPublicServerUrl = normalizeUrl((v as any)?.publicServerUrl);
      const localServerUrlRaw = normalizeUrl((v as any)?.localServerUrl);
      const webappUrl = normalizeUrl((v as any)?.webappUrl);
      if (!sid || !serverUrlRaw || !webappUrl) continue;

      const serverUrl =
        legacyPublicServerUrl && legacyPublicServerUrl !== serverUrlRaw
          ? legacyPublicServerUrl
          : serverUrlRaw;

          const localServerUrl =
            localServerUrlRaw
              ? localServerUrlRaw
              : (legacyPublicServerUrl && legacyPublicServerUrl !== serverUrlRaw && isLocalishServerUrl(serverUrlRaw) ? serverUrlRaw : '');

          servers[sid] = {
            id: sid,
            serverUrl,
        ...(localServerUrl ? { localServerUrl } : {}),
        webappUrl,
      };
    }
    if (!servers[activeServerId]) return null;
    return { activeServerId, servers };
  } catch {
    return null;
  }
}

function normalizeServerUrl(url: string): string {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

function safeCreateComparableServerUrlKey(url: string | null | undefined): string {
  const value = String(url ?? '').trim();
  if (!value) return '';
  try {
    return createServerUrlComparableKey(value);
  } catch {
    return '';
  }
}

function normalizeDaemonProcessInheritedEnv(params: Readonly<{
  env: NodeJS.ProcessEnv;
  isDaemonProcess: boolean;
}>): void {
  if (!params.isDaemonProcess) return;

  const hasStackContext =
    Boolean(String(params.env.HAPPIER_STACK_STACK ?? '').trim()) ||
    Boolean(String(params.env.HAPPIER_STACK_ENV_FILE ?? '').trim()) ||
    Boolean(String(params.env.HAPPIER_STACK_REPO_DIR ?? '').trim());
  if (hasStackContext) {
    params.env.HAPPIER_STACK_PROCESS_KIND = 'daemon';
    return;
  }

  if (String(params.env.HAPPIER_STACK_PROCESS_KIND ?? '').trim() === 'session') {
    delete params.env.HAPPIER_STACK_PROCESS_KIND;
  }
}

function resolveServerSelection(params: Readonly<{
  envServerUrl: string | null;
  envLocalServerUrl: string | null;
  envPublicServerUrl: string | null;
  envWebappUrl: string | null;
  envActiveServerId: string | null;
  persisted: PersistedServerSettings | null;
  serversDir: string;
}>): Readonly<{ activeServerId: string; serverUrl: string; apiServerUrl: string; webappUrl: string }> {
  const DEFAULT_SERVER_URL = 'https://api.happier.dev';
  const DEFAULT_WEBAPP_URL = 'https://cloud.happier.dev';
  const resolveActiveServerId = (fallbackId: string): string =>
    sanitizeServerIdForFilesystem(params.envActiveServerId ?? fallbackId, 'cloud');

  const normalizeUrl = (value: string | null): string | null => {
    const out = normalizeServerUrl(value ?? '');
    return out ? out : null;
  };
  const matchesUrl = (server: Readonly<{ serverUrl: string; localServerUrl?: string | null }>, url: string): boolean => {
    const targetComparableKey = safeCreateComparableServerUrlKey(url);
    const serverComparableKey = safeCreateComparableServerUrlKey(server.serverUrl);
    if (targetComparableKey && serverComparableKey && targetComparableKey === serverComparableKey) return true;
    if (normalizeServerUrl(server.serverUrl) === url) return true;
    const local = normalizeServerUrl(server.localServerUrl ?? '');
    if (local && local === url) return true;
    const localComparableKey = safeCreateComparableServerUrlKey(server.localServerUrl ?? '');
    return Boolean(targetComparableKey && localComparableKey && targetComparableKey === localComparableKey);
  };

  // Env override semantics (compat):
  // - If HAPPIER_PUBLIC_SERVER_URL is set: treat it as canonical serverUrl and use HAPPIER_LOCAL_SERVER_URL/HAPPIER_SERVER_URL for apiServerUrl.
  // - Else: treat HAPPIER_SERVER_URL as canonical serverUrl (legacy), and use HAPPIER_LOCAL_SERVER_URL as apiServerUrl override if provided.
  const envCanonicalServerUrl = normalizeUrl(params.envPublicServerUrl) ?? normalizeUrl(params.envServerUrl);
  if (envCanonicalServerUrl) {
    const envActivePersisted = params.envActiveServerId && params.persisted
      ? params.persisted.servers[params.envActiveServerId] ?? null
      : null;
    if (envActivePersisted && !matchesUrl(envActivePersisted, envCanonicalServerUrl)) {
      const canonical = normalizeServerUrl(envActivePersisted.serverUrl);
      const apiServerUrl = normalizeServerUrl(resolveServerProfileApiUrl(envActivePersisted));
      return {
        activeServerId: resolveActiveServerId(envActivePersisted.id),
        serverUrl: canonical,
        apiServerUrl,
        webappUrl: envActivePersisted.webappUrl,
      };
    }

    const envPublicServerUrl = normalizeUrl(params.envPublicServerUrl);
    const envLocalServerUrl = normalizeUrl(params.envLocalServerUrl);
    const ignoreStaleLocalOverride =
      !envPublicServerUrl &&
      isLocalishServerUrl(envCanonicalServerUrl) &&
      !!envLocalServerUrl &&
      normalizeServerUrl(envLocalServerUrl) !== normalizeServerUrl(envCanonicalServerUrl);
    const envApiServerUrl =
      (ignoreStaleLocalOverride ? null : envLocalServerUrl)
      ?? (envPublicServerUrl ? normalizeUrl(params.envServerUrl) : null)
      ?? envCanonicalServerUrl;

    const persistedMatch = params.persisted
      ? (() => {
          const envActive = params.envActiveServerId
            ? params.persisted.servers[params.envActiveServerId] ?? null
            : null;
          const persistedActive = params.persisted.servers[params.persisted.activeServerId] ?? null;
          const findMatch = (url: string): Readonly<{ id: string; serverUrl: string; localServerUrl?: string | null; webappUrl: string }> | null =>
            Object.values(params.persisted!.servers).find((s) => matchesUrl(s, url)) ?? null;
          const findPreferredMatch = (
            url: string,
          ): Readonly<{ id: string; serverUrl: string; localServerUrl?: string | null; webappUrl: string }> | null =>
            (envActive && matchesUrl(envActive, url) ? envActive : null)
            ?? (persistedActive && matchesUrl(persistedActive, url) ? persistedActive : null)
            ?? findMatch(url);

          const canonicalMatch = findPreferredMatch(envCanonicalServerUrl);

          if (envApiServerUrl && envApiServerUrl !== envCanonicalServerUrl) {
            const apiMatch = findPreferredMatch(envApiServerUrl);

            if (canonicalMatch && apiMatch && canonicalMatch.id !== apiMatch.id) {
              const canonicalHasAccessKey = existsSync(join(params.serversDir, canonicalMatch.id, 'access.key'));
              const apiHasAccessKey = existsSync(join(params.serversDir, apiMatch.id, 'access.key'));
              if (apiHasAccessKey && !canonicalHasAccessKey) return apiMatch;
              if (canonicalHasAccessKey && !apiHasAccessKey) return canonicalMatch;
              return canonicalMatch;
            }

            return canonicalMatch ?? apiMatch;
          }

          return canonicalMatch;
        })()
      : null;

    let webappUrl = params.envWebappUrl;
    if (!webappUrl) {
      if (persistedMatch?.webappUrl) {
        webappUrl = persistedMatch.webappUrl;
      } else if (envCanonicalServerUrl === DEFAULT_SERVER_URL) {
        webappUrl = DEFAULT_WEBAPP_URL;
      } else {
        try {
          webappUrl = new URL(envCanonicalServerUrl).origin;
        } catch {
          webappUrl = DEFAULT_WEBAPP_URL;
        }
      }
    }
    // An explicit runtime scope owns machine identity. A URL-matching persisted profile may supply
    // endpoint metadata, but must not silently replace that identity with a sibling profile id.
    const activeServerId = sanitizeServerIdForFilesystem(
      params.envActiveServerId ?? persistedMatch?.id ?? deriveServerIdFromUrl(envCanonicalServerUrl),
      'cloud',
    );
    return { activeServerId, serverUrl: envCanonicalServerUrl, apiServerUrl: envApiServerUrl, webappUrl };
  }

  if (params.persisted) {
    const active = params.persisted.servers[params.persisted.activeServerId];
    if (active) {
      const canonical = normalizeServerUrl(active.serverUrl);
      const apiServerUrl = normalizeServerUrl(resolveServerProfileApiUrl(active));
      return {
        activeServerId: resolveActiveServerId(active.id),
        serverUrl: canonical,
        apiServerUrl,
        webappUrl: active.webappUrl,
      };
    }
  }

  return {
    activeServerId: resolveActiveServerId('cloud'),
    serverUrl: DEFAULT_SERVER_URL,
    apiServerUrl: DEFAULT_SERVER_URL,
    webappUrl: DEFAULT_WEBAPP_URL,
  };
}

// Apply once, before home/server selection and any configuration filesystem access.
// Reloads honor later explicit selections rather than replaying the startup context.
applyRuntimeContextPrefixEnv(readCliProcessArgs(), process.env)
export let configuration: Configuration = new Configuration()

export function reloadConfiguration(): void {
  configuration = new Configuration()
}
