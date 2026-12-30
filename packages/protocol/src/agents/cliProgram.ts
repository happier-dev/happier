/** Program names and override keys, free of schemas so that command help can find an Agent's program cheaply. */

export function resolveAgentCliOverrideEnvKey(agentId: string): string {
  const normalized = agentId.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return `HAPPIER_${normalized || agentId.toUpperCase()}_PATH`;
}

function readBooleanEnvWithDefault(value: string | undefined, defaultValue: boolean): boolean {
  if (typeof value !== 'string') return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return defaultValue;
}

export function getAgentCliBinaryNamesForRuntime(
  runtimeSpec: Readonly<{
    binaryName: string;
    alternativeBinaryNames?: ReadonlyArray<string>;
    alternativeBinaryFallbackEnabledEnvVar?: string | null;
  }>,
  processEnv: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<string> {
  const fallbackEnabled = runtimeSpec.alternativeBinaryFallbackEnabledEnvVar
    ? readBooleanEnvWithDefault(processEnv[runtimeSpec.alternativeBinaryFallbackEnabledEnvVar], true)
    : true;
  return [
    runtimeSpec.binaryName,
    ...(fallbackEnabled ? (runtimeSpec.alternativeBinaryNames ?? []) : []),
  ];
}
