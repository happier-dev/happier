/** Private daemon-to-runner handoff keys; reading a key does not load its protected reader. */
export const HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY =
  'HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE';

export const HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY =
  'HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE';

export const HAPPIER_FOREGROUND_AGENT_RUNTIME_ADMISSION_FILE_ENV_KEY =
  'HAPPIER_FOREGROUND_AGENT_RUNTIME_ADMISSION_FILE';

/**
 * The secret values the daemon materialized into this launch (Profile saved secrets, Provider,
 * connected-account and managed credentials). The runner writes the Session transcript and keeps
 * them out of it. They travel in its private environment, like the credentials themselves; never in a file.
 */
export const HAPPIER_SESSION_LAUNCH_SECRET_VALUES_ENV_KEY = 'HAPPIER_SESSION_LAUNCH_SECRET_VALUES';

export function encodeSessionLaunchSecretValues(values: readonly string[]): string {
  return values.map(value => Buffer.from(value, 'utf8').toString('base64url')).join('.');
}

/** Reads the values once: nothing this process starts afterwards inherits them. */
export function takeSessionLaunchSecretValues(environment: Record<string, string | undefined>): readonly string[] {
  const encoded = environment[HAPPIER_SESSION_LAUNCH_SECRET_VALUES_ENV_KEY];
  delete environment[HAPPIER_SESSION_LAUNCH_SECRET_VALUES_ENV_KEY];
  return encoded ? encoded.split('.').map(value => Buffer.from(value, 'base64url').toString('utf8')) : [];
}

/** Private one-shot birth metadata; never projected into server-visible origin hints. */
export const HAPPIER_SESSION_CREATE_AUTHORING_ORIGIN_ENV_KEY = 'HAPPIER_SESSION_CREATE_AUTHORING_ORIGIN_V1_JSON';
