/**
 * Resolve the effective child-process environment matching `AcpBackend.buildSpawnEnv`:
 * clone `baseEnv`, strip any key listed in `unsetEnv` (trimmed, case-insensitive), and then
 * apply explicit `overrides` (deleting keys mapped to `undefined`).
 */
export function buildEffectiveProcessEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides?: Readonly<Record<string, string | undefined>>,
  unsetEnv?: readonly string[],
): NodeJS.ProcessEnv {
  const effective: NodeJS.ProcessEnv = { ...baseEnv };
  const unsetKeys = new Set(
    (unsetEnv ?? [])
      .map((key) => key.trim().toLowerCase())
      .filter((key) => key.length > 0),
  );
  if (unsetKeys.size > 0) {
    for (const key of Object.keys(effective)) {
      if (unsetKeys.has(key.toLowerCase())) {
        delete effective[key];
      }
    }
  }
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) {
        delete effective[key];
      } else {
        effective[key] = value;
      }
    }
  }
  return effective;
}
