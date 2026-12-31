/** Which Happier home and Server a CLI process uses. */
export declare const HAPPIER_RUNTIME_CONTEXT_ENV_KEYS: readonly [
  'HAPPIER_HOME_DIR',
  'HAPPIER_ACTIVE_SERVER_ID',
  'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
  'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL',
  'HAPPIER_PUBLIC_SERVER_URL',
  'HAPPIER_WEBAPP_URL',
];
export type HappierRuntimeContextEnvKey = typeof HAPPIER_RUNTIME_CONTEXT_ENV_KEYS[number];
export declare const RUNTIME_CONTEXT_FLAG: '--runtime-context';
/** The runtime-context names an environment sets, with their values. */
export declare function pickRuntimeContextEnv(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
): Partial<Record<HappierRuntimeContextEnvKey, string>>;
/** The leading CLI arguments that pin a process to this runtime context. */
export declare function encodeRuntimeContextPrefixArgs(context: Readonly<Record<string, string>>): [string, string];
