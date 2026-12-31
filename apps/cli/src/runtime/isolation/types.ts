export type BackendIsolationScope = 'execution_run' | 'ephemeral_task';

export type BackendIsolationRequest = Readonly<{
  backendId: string;
  isolationId: string;
  scope: BackendIsolationScope;
  intent?: string;
  cwd: string;
  /** A one-off helper (commit message, summary) whose native session is thrown away when it ends. */
  ephemeral: boolean;
}>;

export type BackendIsolationCleanupContext = Readonly<{
  /** Native sessions the run opened; an ephemeral run's backend contribution discards them. */
  nativeSessionIds: readonly string[];
}>;

export type BackendIsolationBundle = Readonly<{
  env: Record<string, string>;
  unsetEnv?: readonly string[];
  settingsPath?: string;
  /** Runs after the backend is disposed, only for an ephemeral run. */
  cleanup?: (context: BackendIsolationCleanupContext) => void | Promise<void>;
}>;
