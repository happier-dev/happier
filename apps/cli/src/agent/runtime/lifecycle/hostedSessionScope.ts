import type { SessionAccountChangesCheckpoint } from '../../../api/client/accountChangesCheckpoint';
import { hostedSessionScope, readHostedSessionScope, sessionProcessEnvironment, sessionWorkingDirectory } from './hostedSessionScopeStore';
export { readHostedSessionScope, sessionProcessEnvironment, sessionWorkingDirectory };
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { WorkspaceSource } from '@/workspaces/source/workspaceSource';
import type { AgentRuntimeRunnerBootstrapV1 } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import type { TranscriptRecoveryCoordinator } from '@/api/session/recovery/TranscriptRecoveryCoordinator';
import type { ScmCredentialFreeRepositorySelectorV1 } from '@happier-dev/protocol/scm/repositoryClone';
import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import type { HostedSessionHttpTransport } from '@/utils/proxy/agents';
import type { ObserveProtectedSessionLiveSettings, ProtectedSessionLiveSettings, SessionHostRequesterSettings } from './sessionHostRequesterSettings';

/**
 * The Session a piece of runner work belongs to. One process can host several
 * Sessions; today's runner is a host with one Session and passes the live
 * `process.env`, so its behaviour is unchanged.
 *
 * - `environment` is the Session's process environment: daemon-to-runner
 *   handoff keys, the process owner tag and policy overlays that children of
 *   this Session inherit. Session code reads and writes it instead of
 *   `process.env`.
 * - `runtimeConfiguration` captures policy once from that environment, without
 *   changing the host's Home, credentials or installation identity.
 * - `termination` is filled by the termination owner so a fatal error raised
 *   inside this Session's work ends only this Session.
 * - `sessionId` and `workingDirectory` are bound by the runtime once known: log
 *   lines carry the Session, and cwd fallbacks use the Session's directory
 *   instead of the process cwd (never `process.chdir`).
 */
export type HostedSessionScope = {
  runnerRestartAdmission?: (request: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly environment: NodeJS.ProcessEnv;
  /** Parsed once at admission; independent of the host's Home/install identity. */
  runtimeConfiguration: SessionRuntimeConfiguration;
  /** Recovery schedulers share this Session's admitted policy and lifetime. */
  transcriptRecoveryCoordinators?: Map<string, TranscriptRecoveryCoordinator>;
  termination: unknown;
  /** Stop cancels startup reads until the runtime binds its ordinary Stop. */
  readonly startupStop: AbortController;
  installedHomeConnection?: HomeReadConnection;
  /** Typed, redacted runner failure retained until this Session reports its end. */
  failureCause?: SessionRuntimeIssueV1['failureCause'];
  sessionId?: string;
  /** Monotonic launch timestamps consumed by the first primary target holder. */
  runnerBootstrapStartedAt?: number;
  runnerDaemonReportAcknowledgedAt?: Readonly<{ sessionId: string; monotonicMs: number }>;
  workingDirectory?: string;
  /** Where this Session's workspace lives; bound by the placement owner (absent = this Machine's disk). */
  workspaceSource?: WorkspaceSource;
  /** Host-recorded Project files clone source; never sourced from guest Git config. */
  projectFilesSource?: ScmCredentialFreeRepositorySelectorV1;
  /**
   * Ends this Session's command in a process that hosts several Sessions (set by the session host
   * when it adds the Session). Absent in a one-Session runner: its command ends the process.
   */
  readonly end?: (exitCode: number, observedProviderSessionId?: string) => void;
  /** The installed Account's identity for the first contact with its exact bearer and Home. */
  readAdmittedInstalledAccountId?: (token: string, serverHttpBaseUrl: string) => string | undefined;
  /** Installed Account contact is bound only on the ordinary, daemon-admitted credential path. */
  onInstalledAccountAuthRefusal?: (refusal: import('@/api/connection/createLoopbackReadinessProbe').InstalledAccountAuthRefusal, token: string) => void;
  /** The primary runner binds its lock release before the host can report that it ended. */
  releaseRunnerOwnership?: () => Promise<void>;
  readonly httpTransport?: HostedSessionHttpTransport;
  readonly accountChangesCheckpoint?: SessionAccountChangesCheckpoint;
  /** Launch facts for the exact protected requester admitted by the Session host. */
  protectedRequesterLaunch?: {
    readonly projection: SessionHostRequesterSettings;
    readonly initialLiveSettings?: ProtectedSessionLiveSettings;
    readonly observeLiveSettings?: ObserveProtectedSessionLiveSettings;
    readLiveSettings?: (minimumVersion: number | null, signal: AbortSignal) => Promise<ProtectedSessionLiveSettings | null>;
  };
  /** Work a planned host hand-over saves before it releases this Session's held Agents. */
  handoverSaves?: Set<() => Promise<void>>;
  /** This Session's current live work: the same non-content facts its runner pushes to the daemon. */
  readLiveWork?: (opts?: Readonly<{ forHandover?: boolean }>) => Promise<SessionInputLiveWork>;
  /** Background Runs working in this Session, which its live work does not include. */
  activeRunCount?: number;
  /** Set by the session host: this Session's live work or its Runs changed. */
  readonly onWorkChanged?: () => void;
  /**
   * Secret values this Session's launches materialized, with their registration counts. Owned by
   * `transcriptSecretRedaction.ts`; another hosted Session's content is never masked with them.
   */
  transcriptSecrets?: Map<string, number>;
  /** The daemon-admitted runner bootstrap of the file this Session's environment names (session host). */
  readonly runnerBootstrap?: Readonly<{ path: string; bootstrap: AgentRuntimeRunnerBootstrapV1 }>;
};


/**
 * Run one Session's work inside its scope. A nested call joins the scope that
 * is already active, so the CLI entry and the runtime share one scope.
 */
export function runInHostedSessionScope<T>(
  input: Readonly<{ environment?: NodeJS.ProcessEnv }>,
  run: () => T,
): T {
  if (hostedSessionScope.getStore()) return run();
  const environment = input.environment ?? process.env;
  return hostedSessionScope.run({ environment, runtimeConfiguration: new SessionRuntimeConfiguration(environment), termination: null, startupStop: new AbortController() }, run);
}

/**
 * Run one Session added to a session host: always its own scope (never the caller's), with the
 * host's per-Session end.
 */
export function runAddedHostedSession<T>(
  input: Readonly<{ environment: NodeJS.ProcessEnv; workingDirectory: string; end: NonNullable<HostedSessionScope['end']>;
    httpTransport?: HostedSessionHttpTransport; runnerBootstrap?: HostedSessionScope['runnerBootstrap'];
    accountChangesCheckpoint?: SessionAccountChangesCheckpoint; onWorkChanged?: () => void }>,
  run: () => T,
): T {
  return hostedSessionScope.run({ ...input, runtimeConfiguration: new SessionRuntimeConfiguration(input.environment), termination: null, startupStop: new AbortController() }, run);
}

/** Retain the registering Session when a transport invokes its callback from another async context. */
export function bindToHostedSessionScope<TArgs extends unknown[], TResult>(
  callback: (...args: TArgs) => TResult,
): (...args: TArgs) => TResult {
  const scope = hostedSessionScope.getStore();
  if (!scope) return callback;
  return (...args) => hostedSessionScope.run(scope, callback, ...args);
}

/** Bind the Session identity of the current scope (Session swaps rebind it). */
export function bindHostedSessionId(sessionId: string): void {
  const scope = hostedSessionScope.getStore();
  if (scope) scope.sessionId = sessionId;
}

/**
 * Let the session host read this Session's live work: for its daemon's one read after a restart, and
 * before a planned hand-over, which waits for `changed`. The read always runs in this Session's scope.
 */
export function bindHostedSessionLiveWork(read: NonNullable<HostedSessionScope['readLiveWork']>): Readonly<{ changed(): void; unbind(): void }> {
  const scope = hostedSessionScope.getStore();
  if (!scope) return { changed: () => {}, unbind: () => {} };
  const readInScope = bindToHostedSessionScope(read);
  scope.readLiveWork = readInScope;
  scope.onWorkChanged?.();
  return {
    changed: () => scope.onWorkChanged?.(),
    unbind: () => {
      if (scope.readLiveWork === readInScope) delete scope.readLiveWork;
    },
  };
}

/** Reports how many background Runs work in the current Session; a planned hand-over waits for them. */
export function bindHostedSessionActiveRuns(): (activeCount: number) => void {
  const scope = hostedSessionScope.getStore();
  if (!scope) return () => {};
  return activeCount => {
    scope.activeRunCount = activeCount;
    scope.onWorkChanged?.();
  };
}

/** Bind the Session's working directory once the runtime has resolved it. */
export function bindHostedSessionWorkingDirectory(directory: string): void {
  const scope = hostedSessionScope.getStore();
  if (scope) scope.workingDirectory = directory;
}

/** Bind the Session's workspace source once its placement is known (a target Session's holder source). */
export function bindHostedSessionWorkspaceSource(source: WorkspaceSource): void {
  const scope = hostedSessionScope.getStore();
  if (scope) scope.workspaceSource = source;
}

/** Bind the immutable Project files clone source admitted in the Session recipe. */
export function bindHostedSessionProjectFilesSource(source: ScmCredentialFreeRepositorySelectorV1): void {
  const scope = hostedSessionScope.getStore();
  if (scope) scope.projectFilesSource = source;
}

/**
 * Registers what this Session must save before a planned host hand-over releases its held Agents
 * (its pending transcript checkpoint). Outside a hosted Session there is no hand-over: a no-op.
 */
export function onHostedSessionHandover(save: () => Promise<void>): () => void {
  const scope = hostedSessionScope.getStore();
  if (!scope) return () => {};
  const saves = scope.handoverSaves ??= new Set();
  saves.add(save);
  return () => { saves.delete(save); };
}

/** Runs every hand-over save the Session registered. */
export async function saveHostedSessionForHandover(scope: HostedSessionScope): Promise<void> {
  await Promise.all([...scope.handoverSaves ?? []].map(save => save()));
}
