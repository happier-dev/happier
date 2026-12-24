import { stripNestedSessionDetectionEnv } from '@/utils/processEnv/stripNestedSessionDetectionEnv';
import { stripDaemonServiceInstallRequestEnv } from '@/utils/processEnv/stripDaemonServiceInstallRequestEnv';
import {
  isFinalChildTypedOrForcedControlEnvKey,
  isCanonicalSessionControlEnvKey,
  stripSessionControlEnvOverrides,
} from './sessionControlEnvironment';

// Older runner snapshots still recognize this flag.
export const LEGACY_CGROUP_SELF_MIGRATION_ENV_KEY = 'HAPPIER_DAEMON_SPAWN_SELF_MIGRATE_CGROUP';

// Session behavior, rather than Stack command routing or daemon configuration.
// Tool tracing is documented in docs/tool-normalization.md; rescue sessions
// retain their priority adjustment through applyStackSessionPriority.
const SESSION_STACK_ENV_KEYS = new Set([
  // Named identities share one compile cache per user; without it each identity Home fills its own.
  'HAPPIER_STACK_QA_CLI_COMPILE_CACHE_DIR',
  'HAPPIER_STACK_RESCUE',
  'HAPPIER_STACK_TOOL_TRACE',
  'HAPPIER_STACK_TOOL_TRACE_DIR',
  'HAPPIER_STACK_TOOL_TRACE_FILE',
]);

export function isSessionStackEnvironmentKey(key: string): boolean {
  return SESSION_STACK_ENV_KEYS.has(key);
}

/**
 * Canonical final sanitation for processes launched beneath a Happier session.
 * Callers supply the Stack process kind explicitly for each launch mode.
 */
type FinalizeSessionChildEnvironmentOptions = Readonly<{
  environment: NodeJS.ProcessEnv;
  explicitEnvironment?: Readonly<NodeJS.ProcessEnv>;
  canonicalSessionControlEnvironment?: Readonly<Record<string, string | undefined>>;
  stackProcessKind: 'session' | null;
}>;

export function finalizeSessionChildEnvironment(params: FinalizeSessionChildEnvironmentOptions & Readonly<{
  environment: Record<string, string>;
}>): NodeJS.ProcessEnv & Record<string, string>;
export function finalizeSessionChildEnvironment(params: FinalizeSessionChildEnvironmentOptions): NodeJS.ProcessEnv;
export function finalizeSessionChildEnvironment(params: FinalizeSessionChildEnvironmentOptions): NodeJS.ProcessEnv {
  const env = stripNestedSessionDetectionEnv(
    stripDaemonServiceInstallRequestEnv(stripSessionControlEnvOverrides(params.environment)),
    params.explicitEnvironment,
  );
  for (const [key, value] of Object.entries(params.canonicalSessionControlEnvironment ?? {})) {
    if (!isCanonicalSessionControlEnvKey(key) || isFinalChildTypedOrForcedControlEnvKey(key)) {
      throw new Error(`Invalid canonical session-control environment key: ${JSON.stringify(key)}`);
    }
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  delete env.HAPPIER_SESSION_AUTOSTART_DAEMON;
  delete env[LEGACY_CGROUP_SELF_MIGRATION_ENV_KEY];
  delete env.HAPPIER_DAEMON_RUNTIME_ID;
  delete env.HAPPIER_DAEMON_STARTUP_SOURCE;
  delete env.HAPPIER_DAEMON_TAKEOVER;

  // Agent tools must resolve their own checkout, not inherit the launching
  // daemon's Stack. Apply after overlays so all session launch paths agree.
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('HAPPIER_STACK_') && !SESSION_STACK_ENV_KEYS.has(key)) {
      delete env[key];
    }
  }

  if (params.stackProcessKind) {
    env.HAPPIER_STACK_PROCESS_KIND = params.stackProcessKind;
    if (String(env.HAPPIER_LOG_LEVEL ?? '').trim().length === 0) {
      env.HAPPIER_LOG_LEVEL = 'debug';
    }
  } else {
    delete env.HAPPIER_STACK_PROCESS_KIND;
  }
  return env;
}
