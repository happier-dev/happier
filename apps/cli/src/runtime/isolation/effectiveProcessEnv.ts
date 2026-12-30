/**
 * Normalize an environment variable key for cross-platform lookup and deduplication:
 * case-insensitive on Windows (`win32`), exact-case on POSIX.
 */
export function normalizeEnvVarKeyForPlatform(
  key: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = key.trim();
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

/** Remove inherited variables using the same key identity as explicit overrides. */
export function deleteEnvVarKeys(
  env: NodeJS.ProcessEnv,
  keys: readonly string[] | undefined,
  platform: NodeJS.Platform = process.platform,
): void {
  const normalizedKeys = new Set(
    (keys ?? [])
      .map((key) => normalizeEnvVarKeyForPlatform(key, platform))
      .filter((key) => key.length > 0),
  );
  if (normalizedKeys.size === 0) return;
  for (const key of Object.keys(env)) {
    if (normalizedKeys.has(normalizeEnvVarKeyForPlatform(key, platform))) {
      delete env[key];
    }
  }
}

/**
 * Overlay explicit `overrides` onto `env` (deleting keys mapped to `undefined`).
 * On Windows, removes any differently-cased existing key before assigning so duplicate
 * mixed-case keys never coexist in the resulting env object.
 */
export function applyEnvVarOverrides(
  env: NodeJS.ProcessEnv,
  overrides: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (!overrides) return env;
  for (const [key, value] of Object.entries(overrides)) {
    if (platform === 'win32') {
      const normalized = normalizeEnvVarKeyForPlatform(key, platform);
      for (const existingKey of Object.keys(env)) {
        if (normalizeEnvVarKeyForPlatform(existingKey, platform) === normalized) {
          delete env[existingKey];
        }
      }
    }
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

/**
 * Resolve the effective child-process environment matching `AcpBackend.buildSpawnEnv`:
 * clone `baseEnv`, strip keys listed in `unsetEnv` using platform key identity, and then
 * apply explicit `overrides` (deleting keys mapped to `undefined`).
 */
export function buildEffectiveProcessEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides?: Readonly<Record<string, string | undefined>>,
  unsetEnv?: readonly string[],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const effective: NodeJS.ProcessEnv = { ...baseEnv };
  deleteEnvVarKeys(effective, unsetEnv, platform);
  return applyEnvVarOverrides(effective, overrides, platform);
}
