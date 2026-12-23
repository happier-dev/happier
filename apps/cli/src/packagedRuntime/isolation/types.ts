export type BackendIsolationScope = 'execution_run' | 'ephemeral_task';

export type BackendIsolationRequest = Readonly<{
  backendId: string;
  isolationId: string;
  scope: BackendIsolationScope;
  intent?: string;
  cwd: string;
  /** Provider-owned names whose inherited values stay out of the Run's own launch values. */
  providerEnvironmentKeys?: readonly string[];
}>;

export type BackendIsolationBundle = Readonly<{
  env: Record<string, string>;
  settingsPath?: string;
  cleanup?: () => void | Promise<void>;
}>;
