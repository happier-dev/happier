import { stripUnsetEnvironmentVariables, type ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { isValidProcessEnvKey } from '@/utils/processEnv/environmentKeys';
import { isNeutralHostEnvKey } from '@/utils/processEnv/neutralHostEnvironment';
import { HAPPIER_SUBPROCESS_ENV_KEYS } from '@/agent/tools/happierTools/runtime/buildHappierToolsShellBridgeCommand';
import { isSessionControlEnvKey } from '@/session/runtime/control/sessionControlEnvironment';

/** What the Happier runner needs from the Machine beyond the neutral names. */
const RUNNER_HOST_ENVIRONMENT_KEYS: ReadonlySet<string> = new Set([
  'HOME', 'USERPROFILE', 'USER', 'LOGNAME', 'USERNAME',
  'TMPDIR', 'TEMP', 'TMP',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'TSX_TSCONFIG_PATH', 'NO_PROXY',
  ...HAPPIER_SUBPROCESS_ENV_KEYS,
  'HAPPIER_MANAGED_NODE_BIN', 'HAPPIER_NODE_PATH', 'HAPPIER_BUN_PATH', 'HAPPIER_CLI_PACKAGE_ROOT', 'HAPPIER_PROJECT_ROOT',
  'HAPPIER_PUBLIC_SERVER_URL_INFERRED', 'HAPPIER_SOCKET_TRANSPORTS', 'HAPPIER_SOCKET_FORCE_WEBSOCKET',
  'HAPPIER_BUILD_FEATURES_ALLOW', 'HAPPIER_BUILD_FEATURES_DENY', 'HAPPIER_FEATURE_POLICY_ENV', 'HAPPIER_EMBEDDED_POLICY_ENV',
  'HAPPIER_ENCRYPTION_REQUIREMENT', 'HAPPIER_DAEMON_SPAWN_SELF_MIGRATE_CGROUP', 'HAPPIER_WINDOWS_UTF8_CODEPAGE',
  'HAPPIER_LOG_LEVEL', 'HAPPIER_STARTUP_TIMING_ENABLED', 'HAPPIER_WEB_LATENCY_TRACE',
  'HAPPIER_SESSION_LOG_KEEP_COUNT', 'HAPPIER_CRASHED_SESSION_LOG_KEEP_COUNT',
]);
const PROXY_KEYS: ReadonlySet<string> = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']);
/** This installation's feature switches, one per feature. */
const FEATURE_SWITCH_KEY = /^HAPPIER_FEATURE_[A-Z0-9_]+__ENABLED$/u;

function passesToRunner(key: string, value: string, platform: NodeJS.Platform, agentCliPathKey?: string): boolean {
  const identity = key.toUpperCase();
  if (isNeutralHostEnvKey(key, platform) || RUNNER_HOST_ENVIRONMENT_KEYS.has(identity)
    || identity === agentCliPathKey || FEATURE_SWITCH_KEY.test(identity)) return true;
  // The Session control owner drops every inherited one itself; what is left is this launch's own.
  if (isSessionControlEnvKey(key)) return true;
  // A proxy address can embed the owner's user name and password.
  return PROXY_KEYS.has(identity) && !value.includes('@');
}

/**
 * A launch without the Machine owner's sign-in runs on its own values and host
 * facts only. Returns every other inherited name, whether or not anything
 * declares it, so the launch can unset it.
 */
export function readWithheldHostEnvironmentNames(input: Readonly<{
  processEnv: ProcessEnvInput;
  /** The launch's own values; each replaces an inherited one of the same name. */
  launchEnvironment: Readonly<Record<string, string>>;
  /** Where this Machine installed the launch's Agent, when its owner named the place. */
  agentCliPathKey?: string;
  platform?: NodeJS.Platform;
}>): readonly string[] {
  const platform = input.platform ?? process.platform;
  // Elsewhere `gh_token` and `GH_TOKEN` are two variables: setting one never lets the other through.
  const identity = (key: string) => platform === 'win32' ? key.toUpperCase() : key;
  const own = new Set(Object.keys(input.launchEnvironment).map(identity));
  return Object.entries(input.processEnv).flatMap(([key, value]) => (
    value === undefined || own.has(identity(key)) || !isValidProcessEnvKey(key, platform)
      || passesToRunner(key, value, platform, input.agentCliPathKey) ? [] : [key]
  ));
}

/** The host environment a launch may read when it isn't the Machine owner's own. */
export function withoutWithheldHostEnvironment(
  processEnv: ProcessEnvInput, agentCliPathKey: string,
): Record<string, string> {
  return stripUnsetEnvironmentVariables(processEnv,
    readWithheldHostEnvironmentNames({ processEnv, launchEnvironment: {}, agentCliPathKey }));
}
