import type {
  InstallableAutoUpdateMode,
  InstallableDefaultPolicy,
  InstallableDependencyDescriptor,
} from './index.js';

export type InstallablePolicyOverride = Readonly<{
  autoInstallWhenNeeded?: boolean;
  autoUpdateMode?: InstallableAutoUpdateMode;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function resolveInstallablePolicy(params: Readonly<{
  settings: unknown;
  machineId: string;
  installableKey: string;
  defaults: InstallableDefaultPolicy;
}>): InstallableDefaultPolicy {
  const byMachine = isRecord(params.settings) ? params.settings.installablesPolicyByMachineId : null;
  if (!isRecord(byMachine) || !Object.hasOwn(byMachine, params.machineId)) return params.defaults;
  const byKey = byMachine[params.machineId];
  if (!isRecord(byKey) || !Object.hasOwn(byKey, params.installableKey)) return params.defaults;
  const overrides = byKey[params.installableKey];
  if (!isRecord(overrides)) return params.defaults;
  const { autoInstallWhenNeeded, autoUpdateMode } = overrides;
  return {
    autoInstallWhenNeeded: typeof autoInstallWhenNeeded === 'boolean' ? autoInstallWhenNeeded : params.defaults.autoInstallWhenNeeded,
    autoUpdateMode: autoUpdateMode === 'off' || autoUpdateMode === 'notify' || autoUpdateMode === 'auto' ? autoUpdateMode : params.defaults.autoUpdateMode,
  };
}

function capAutoUpdateMode(
  policyMode: InstallableAutoUpdateMode,
  sourceMode: InstallableAutoUpdateMode,
): InstallableAutoUpdateMode {
  const order: Record<InstallableAutoUpdateMode, number> = {
    off: 0,
    notify: 1,
    auto: 2,
  };
  return order[sourceMode] < order[policyMode] ? sourceMode : policyMode;
}

function applySourcePolicy(params: Readonly<{
  descriptor: InstallableDependencyDescriptor;
  policy: InstallableDefaultPolicy;
}>): InstallableDefaultPolicy {
  if (params.descriptor.source.kind !== 'managed_pypi_wheel_asset') {
    return params.policy;
  }

  return {
    autoInstallWhenNeeded:
      params.descriptor.source.installConsent === 'host_managed_required'
        ? false
        : params.policy.autoInstallWhenNeeded,
    autoUpdateMode: capAutoUpdateMode(params.policy.autoUpdateMode, params.descriptor.source.autoUpdateMode),
  };
}

export function resolveEffectiveInstallablePolicy(params: Readonly<{
  settings: unknown;
  machineId: string;
  descriptor: InstallableDependencyDescriptor;
}>): InstallableDefaultPolicy {
  return applySourcePolicy({
    descriptor: params.descriptor,
    policy: resolveInstallablePolicy({
      settings: params.settings,
      machineId: params.machineId,
      installableKey: params.descriptor.key,
      defaults: params.descriptor.defaultPolicy,
    }),
  });
}

export function applyInstallablePolicyOverride(params: Readonly<{
  prev: Record<string, Record<string, InstallablePolicyOverride>>;
  machineId: string;
  installableKey: string;
  patch: InstallablePolicyOverride;
}>): Record<string, Record<string, InstallablePolicyOverride>> {
  const prevByMachine = Object.hasOwn(params.prev, params.machineId) ? params.prev[params.machineId] : {};
  const prevOverride = Object.hasOwn(prevByMachine, params.installableKey) ? prevByMachine[params.installableKey] : {};
  return {
    ...params.prev,
    [params.machineId]: {
      ...prevByMachine,
      [params.installableKey]: {
        ...prevOverride,
        ...params.patch,
      },
    },
  };
}
