// Plain JavaScript: Stack tooling started with plain Node loads this file as it is, without a package build.

/**
 * Which Happier home and Server a CLI process uses. A CLI started with `--runtime-context` takes
 * these from it and drops any inherited value of a name the context leaves out.
 */
export const HAPPIER_RUNTIME_CONTEXT_ENV_KEYS = Object.freeze([
  'HAPPIER_HOME_DIR',
  'HAPPIER_ACTIVE_SERVER_ID',
  'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
  'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL',
  'HAPPIER_PUBLIC_SERVER_URL',
  'HAPPIER_WEBAPP_URL',
]);

export const RUNTIME_CONTEXT_FLAG = '--runtime-context';

/** The runtime-context names an environment sets, with their values. */
export function pickRuntimeContextEnv(env) {
  const context = {};
  for (const key of HAPPIER_RUNTIME_CONTEXT_ENV_KEYS) {
    const value = typeof env?.[key] === 'string' ? env[key].trim() : '';
    if (value) context[key] = value;
  }
  return context;
}

/** The leading CLI arguments that pin a process to this runtime context. */
export function encodeRuntimeContextPrefixArgs(context) {
  return [RUNTIME_CONTEXT_FLAG, Buffer.from(JSON.stringify(context), 'utf8').toString('base64url')];
}
