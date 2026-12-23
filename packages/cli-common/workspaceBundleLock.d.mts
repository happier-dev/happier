export interface WorkspaceBundleLockContext {
  waited: boolean;
  lockPath: string;
  heldLockValue: string;
  inherited: boolean;
  assertOwned: () => void;
}

export const WORKSPACE_BUNDLE_LOCK_TIMEOUT_ERROR_CODE: 'EWORKSPACEBUNDLELOCKTIMEOUT';
export const WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE: 'EWORKSPACEBUNDLELOCKBUSY';
export const WORKSPACE_BUNDLE_LOCK_OWNERSHIP_LOST_ERROR_CODE: 'EWORKSPACEBUNDLELOCKOWNERSHIPLOST';
export const DEFAULT_WORKSPACE_BUNDLE_LOCK_TIMEOUT_MS: number;

export type WorkspaceBundleLockPriorityResource =
  | { kind?: 'workspace'; path: string }
  | { kind: 'dependency' | 'dependency-input-writer'; path: string; installDir: string };

/** Soft publication preference, never an actual lease or capacity reservation. */
export interface WorkspaceBundleLockPriorityScope {
  /** Identifies this soft preference when a broker knows which client declared it. */
  readonly id: string;
  activate(): void;
  suspend(): void;
  dispose(): void;
}

export function createWorkspaceBundleLockPriorityScope(options: {
  resources: readonly WorkspaceBundleLockPriorityResource[];
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  /** Stack's dependency owner authenticates conflicts with its own resources. */
  isHeldResourceContinuation?: (
    resource: Extract<WorkspaceBundleLockPriorityResource, { installDir: string }>,
    env: Record<string, string | undefined>,
  ) => boolean;
}): WorkspaceBundleLockPriorityScope;
export function observeWorkspaceBundleLockPriority(lockPath: string, options?: {
  /** Exclude the observer's own lifecycle changes, never another participant. */
  priorityScope?: WorkspaceBundleLockPriorityScope;
}): string;
export function readWorkspaceBundleLockPriorityState(lockPath: string, options?: {
  priorityScope?: WorkspaceBundleLockPriorityScope;
}): { snapshot: string; firstScopeId: string | undefined };
export function isWorkspaceBundleLockPriorityChange(
  lockPath: string, filename: string, priorityScope?: WorkspaceBundleLockPriorityScope,
): boolean;

export interface WorkspaceBundleLockOptions<T = unknown, TimeoutMs extends number | null = number> {
  lockPath: string;
  heldLockValue?: string;
  heldLockPath?: string;
  /** Refuse contention without watching or sleeping; an explicit priorityScope retains only soft preference. */
  wait?: boolean;
  priorityScope?: WorkspaceBundleLockPriorityScope;
  /** Existing waiting scopes whose preference this broker grant may consume. */
  offeredPublicationPreferences?: ReadonlyMap<string, string>;
  /** Bounds waits without a fresh authenticated heartbeat; null leaves async waits caller-cancellable. */
  timeoutMs?: TimeoutMs;
  pollIntervalMs?: number;
  staleAfterMs?: number;
  initializationGraceMs?: number;
  readProcessInstanceFingerprintSyncImpl?: (pid: number) => string | null;
  readProcessHostIdentityImpl?: () => import('./processInstance.mjs').ProcessHostIdentity | null;
  startWorkspaceLockHeartbeatImpl?: (options: {
    lockPath: string;
    ownerToken: string;
    processInstanceFingerprint: string | null;
    staleAfterMs: number;
  }) => { terminate: () => Promise<unknown> } | null;
  beforeWorkspaceLockHeartbeatWriteImpl?: (options: { lockPath: string }) => void;
  protectLockFileImpl?: (lockPath: string, fd: number) => void;
  platform?: string;
  env?: Record<string, string | undefined>;
  spawnSyncImpl?: (...args: unknown[]) => {
    error?: Error;
    signal?: string | null;
    status?: number | null;
    stdout?: unknown;
    stderr?: unknown;
  };
  errorLabel?: string;
  /** After contention, validates reusable outputs under the admitted lock before invoking the publisher. */
  tryResolveWaiter?: () =>
    | Promise<{ resolved: true; value: T } | { resolved: false }>
    | { resolved: true; value: T }
    | { resolved: false };
  onWait?: (event: {
    lockPath: string;
    owner: Record<string, unknown> | null;
    staleAfterMs: number;
    timeoutMs: TimeoutMs;
    waitedMs: number;
  }) => void;
}

export function resolveWorkspaceBundleLockPath(repoRoot: string): string;
export function resolveCliSharedDepsBuildLockPath(repoRoot: string): string;
export function callerHoldsWorkspaceBundleLock(lockPath: string, heldLockValue?: string): boolean;
export function isWorkspaceBundleLockActive(
  lockPath: string,
  options?: { staleAfterMs?: number; nowMs?: number },
): boolean;
export function observeWorkspaceBundleLock(
  lockPath: string,
  options?: { staleAfterMs?: number; nowMs?: number },
): { active: boolean; ownerId: string | null; localOwnerPid: number | null };
export function withWorkspaceBundleLock<T, TimeoutMs extends number | null = number>(
  fn: (context: WorkspaceBundleLockContext) => Promise<T> | T,
  options: WorkspaceBundleLockOptions<T, TimeoutMs> & { signal?: AbortSignal },
): Promise<T>;
export function withWorkspaceBundleLockSync<T>(
  fn: (context: WorkspaceBundleLockContext) => T,
  options: WorkspaceBundleLockOptions,
): T;
