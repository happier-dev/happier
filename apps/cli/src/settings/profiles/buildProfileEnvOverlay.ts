import { buildBackendTargetKey } from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { readBackendTargetKeyV2, type BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { validateLaunchProfileV2ReservedEnvironment } from '@happier-dev/protocol/profiles/v2/schema';
import type { AIBackendProfile, LaunchProfileV2 } from '@happier-dev/protocol';

import { isPermissionMode, type PermissionMode } from '@/api/permissionModes';
import { expandEnvironmentVariables } from '@/utils/expandEnvVars';

type SecretPromptFn = (promptLabel: string) => Promise<string>;

export type BuildProfileEnvOverlayResult = Readonly<{
  envOverlayRaw: Record<string, string>;
  foregroundSatisfiedSecretRequirementNames: readonly string[];
  permissionModeSeed: PermissionMode | null;
}>;

function readNonEmptyEnv(processEnv: NodeJS.ProcessEnv, name: string): string | null {
  const raw = processEnv[name];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNonEmptyOpaqueEnv(processEnv: NodeJS.ProcessEnv, name: string): string | null {
  const raw = processEnv[name];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

function extractTemplateVarNames(value: string): string[] {
  const out: string[] = [];
  const re = /\$\{([^}:]+)(?::[-=][^}]*)?\}/g;
  let match: RegExpExecArray | null = null;
  while ((match = re.exec(value))) {
    const varName = typeof match[1] === 'string' ? match[1].trim() : '';
    if (varName) out.push(varName);
  }
  return out;
}

export function resolveProfilePermissionModeSeed(profile: AIBackendProfile | LaunchProfileV2, target: BackendTargetRefV2Input): PermissionMode | null {
  const targetKey = readBackendTargetKeyV2(target);
  const legacyTarget = typeof target === 'object' && target.kind === 'builtInAgent' ? target : null;
  const raw = (targetKey ? profile.defaultPermissionModeByTargetKey?.[targetKey] : undefined)
    ?? (legacyTarget ? profile.defaultPermissionModeByTargetKey?.[buildBackendTargetKey(legacyTarget)] : undefined);
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return isPermissionMode(trimmed) ? trimmed : null;
}

/** Every name the Preset sets itself or asks its person for. */
export function readProfileEnvironmentNames(profile: AIBackendProfile | LaunchProfileV2): string[] {
  return [...(isLaunchProfileV2(profile) ? profile.extraEnvironmentVariables : profile.environmentVariables),
    ...(profile.envVarRequirements ?? [])].map(({ name }) => name);
}

export async function buildProfileEnvOverlay(params: Readonly<{
  agentId: string;
  backendTarget?: BackendTargetRefV2Input;
  profile: AIBackendProfile | LaunchProfileV2;
  processEnv: NodeJS.ProcessEnv;
  promptSecretFn: SecretPromptFn | null;
  reservedEnvironmentVariableNames: ReadonlySet<string>;
  requiredSecretRequirementNamesMissingBinding: ReadonlySet<string>;
}>): Promise<BuildProfileEnvOverlayResult> {
  const requiredConfigMissing: string[] = [];

  const isSlim = isLaunchProfileV2(params.profile);
  if (isSlim) {
    validateLaunchProfileV2ReservedEnvironment(params.profile, params.reservedEnvironmentVariableNames);
  }
  const overlayRaw: Record<string, string> = Object.fromEntries(
    (isSlim ? params.profile.extraEnvironmentVariables : params.profile.environmentVariables)
      .map((entry) => [entry.name, entry.value]),
  );

  const secretRequirements = (params.profile.envVarRequirements ?? [])
    .filter((r) => (r.kind ?? 'secret') === 'secret');

  const configRequirements = (params.profile.envVarRequirements ?? [])
    .filter((r) => (r.kind ?? 'secret') === 'config');

  for (const req of configRequirements) {
    const value = readNonEmptyEnv(params.processEnv, req.name);
    if (value) {
      overlayRaw[req.name] = value;
      continue;
    }
    if (req.required === true) {
      requiredConfigMissing.push(req.name);
    }
  }

  if (requiredConfigMissing.length > 0) {
    throw new Error(
      `Missing required config environment variables for profile "${params.profile.name}": ${requiredConfigMissing.join(', ')}`,
    );
  }

  const foregroundSatisfiedSecretRequirementNames: string[] = [];

  for (const req of secretRequirements) {
    const fromEnv = readNonEmptyOpaqueEnv(params.processEnv, req.name);
    if (fromEnv) {
      overlayRaw[req.name] = fromEnv;
      foregroundSatisfiedSecretRequirementNames.push(req.name);
      continue;
    }

    if (
      req.required !== true
      || !params.requiredSecretRequirementNamesMissingBinding.has(req.name)
    ) {
      continue;
    }

    const shouldPrompt = typeof params.promptSecretFn === 'function';
    if (shouldPrompt) {
      const entered = await params.promptSecretFn(`${req.name}: `);
      const exactValue = typeof entered === 'string' ? entered : '';
      if (exactValue.length === 0) {
        throw new Error(`Missing required secret value for ${req.name}.`);
      }
      overlayRaw[req.name] = exactValue;
      foregroundSatisfiedSecretRequirementNames.push(req.name);
      continue;
    }

    if (req.required === true) {
      const guidance = [
        `Missing required secret environment variable ${req.name} for profile "${params.profile.name}".`,
        `Provide it via:`,
        `- shell environment (${req.name}=...), or`,
        `- a saved secret binding in the UI, or`,
        `- rerun in an interactive terminal`,
      ].join(' ');
      throw new Error(guidance);
    }
  }

  return {
    envOverlayRaw: overlayRaw,
    foregroundSatisfiedSecretRequirementNames:
      Object.freeze(foregroundSatisfiedSecretRequirementNames),
    permissionModeSeed: resolveProfilePermissionModeSeed(params.profile, params.backendTarget ?? { kind: 'builtInAgent', agentId: params.agentId }),
  };
}

export function expandProfileEnvOverlay(params: Readonly<{
  profile: AIBackendProfile | LaunchProfileV2;
  envOverlayRaw: Readonly<Record<string, string>>;
  processEnv: NodeJS.ProcessEnv;
  resolvedEnvironment: Readonly<Record<string, string>>;
  foregroundSatisfiedSecretRequirementNames?: readonly string[];
  /** Names this start leaves out on purpose, such as a key that the picked Provider replaces. */
  leftOutNames?: readonly string[];
}>): Record<string, string> {
  const sourceEnv: NodeJS.ProcessEnv = {
    ...params.processEnv,
    ...params.resolvedEnvironment,
  };
  const requiredSecretEnvNames = new Set<string>();
  const resolvedSecretNames: string[] = [];
  // As in New Session, a resolved saved value replaces the Preset's own variable of that name.
  // The Preset editor keeps that variable, usually empty, beside the secret requirement.
  const envOverlayRaw: Record<string, string> = { ...params.envOverlayRaw };
  for (const requirement of params.profile.envVarRequirements ?? []) {
    if ((requirement.kind ?? 'secret') !== 'secret') continue;
    if (requirement.required === true) requiredSecretEnvNames.add(requirement.name);
    const resolved = params.resolvedEnvironment[requirement.name];
    if (resolved === undefined) continue;
    envOverlayRaw[requirement.name] = resolved;
    resolvedSecretNames.push(requirement.name);
  }
  const unresolvedOutputKeys = new Set<string>();
  const envOverlayExpanded = expandEnvironmentVariables(
    envOverlayRaw,
    sourceEnv,
    {
      warnOnUndefined: false,
      literalNames: new Set([...params.foregroundSatisfiedSecretRequirementNames ?? [], ...resolvedSecretNames]),
      onUnresolvedReferences: (key) => unresolvedOutputKeys.add(key),
    },
  );
  const requiredEnvNames = new Set<string>(
    (params.profile.envVarRequirements ?? [])
      .filter((requirement) => requirement.required === true)
      .map((requirement) => requirement.name),
  );
  const missingRequired = [...requiredEnvNames].filter((name) => {
    if (params.leftOutNames?.includes(name)) return false;
    const value = envOverlayRaw[name] ?? sourceEnv[name];
    return typeof value !== 'string'
      || (requiredSecretEnvNames.has(name) ? value.length === 0 : value.trim().length === 0);
  });
  if (missingRequired.length > 0) {
    throw new Error(
      `Profile "${params.profile.name}" is missing required environment values after daemon admission: ${missingRequired.join(', ')}`,
    );
  }
  const keysDependingOnRequired = new Set<string>();
  for (const [key, value] of Object.entries(envOverlayRaw)) {
    if (!value.includes('${')) continue;
    for (const refName of extractTemplateVarNames(value)) {
      if (requiredEnvNames.has(refName)) {
        keysDependingOnRequired.add(key);
      }
    }
  }

  const unresolvedKeys = [...keysDependingOnRequired].filter(key => unresolvedOutputKeys.has(key));

  if (unresolvedKeys.length > 0) {
    throw new Error(
      `Profile "${params.profile.name}" still contains unresolved environment templates after expansion: ${unresolvedKeys.join(', ')}`,
    );
  }
  return envOverlayExpanded;
}
