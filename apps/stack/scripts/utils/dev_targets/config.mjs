import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { resolveStackEnvPath } from '../paths/paths.mjs';
import { HEAVYWEIGHT_COMMAND_RESOURCES } from './command_resources.mjs';
import {
  normalizeManagedLimaArchitecture,
  resolveManagedLimaProfile,
} from '../managed_lima/profiles.mjs';
import {
  normalizeManagedLimaCapacity,
  resolveManagedLimaCapacityResources,
} from '../managed_lima/capacity.mjs';

const TARGET_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;
const SSH_TARGET_RE = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9._-]+$/;
const LIMA_INSTANCE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function requireNonEmptyString(value, label) {
  const normalized = String(value ?? '').trim();
  if (!normalized) throw new Error(`[dev-targets] ${label} is required`);
  if (/[\0\r\n]/.test(normalized)) throw new Error(`[dev-targets] invalid ${label}`);
  return normalized;
}

function normalizeRemotePath(raw, platform, name) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw new Error(`[dev-targets] target ${name}: remotePath must be an array`);
  }
  const normalized = [];
  for (const entry of raw) {
    const path = requireNonEmptyString(entry, `target ${name} remotePath entry`);
    const valid = platform === 'windows'
      ? (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')) && !path.includes(';')
      : path.startsWith('/') && !path.includes(':');
    if (!valid) {
      throw new Error(`[dev-targets] target ${name}: invalid remotePath entry: ${JSON.stringify(path)}`);
    }
    if (!normalized.includes(path)) normalized.push(path);
  }
  return normalized;
}

function normalizeManagedRuntimeCapacity(raw, name) {
  return normalizeManagedLimaCapacity(raw, {
    subject: `target ${name}: managedRuntime capacity`,
    errorPrefix: '[dev-targets]',
  });
}

export function resolveManagedRuntimeCapacityResources(runtime) {
  return resolveManagedLimaCapacityResources(runtime?.capacity);
}

function normalizeManagedRuntime(raw, { name, platform }) {
  if (raw == null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`[dev-targets] target ${name}: managedRuntime must be an object`);
  }
  if (platform !== 'posix') {
    throw new Error(`[dev-targets] target ${name}: managed runtimes must use platform "posix"`);
  }
  const kind = requireNonEmptyString(raw.kind, `target ${name} managedRuntime kind`).toLowerCase();
  if (kind === 'wsl') {
    const instance = requireNonEmptyString(raw.instance, `target ${name} WSL instance`);
    if (!LIMA_INSTANCE_RE.test(instance)) throw new Error(`[dev-targets] target ${name}: invalid WSL instance`);
    const user = requireNonEmptyString(raw.user, `target ${name} WSL user`);
    if (!/^[a-z_][a-z0-9_-]*$/.test(user)) throw new Error(`[dev-targets] target ${name}: invalid WSL user`);
    const host = raw.host;
    if (host?.kind !== 'ssh' || !/^[A-Za-z0-9._-]+$/.test(host.ssh ?? '')
      || !String(host.sshConfigFile ?? '').startsWith('/') || /[\0\r\n]/.test(host.sshConfigFile)) {
      throw new Error(`[dev-targets] target ${name}: WSL requires a configured Windows SSH host`);
    }
    const capacity = normalizeManagedRuntimeCapacity(raw.capacity, name);
    if (!capacity) throw new Error(`[dev-targets] target ${name}: WSL requires explicit capacity`);
    return { kind, instance, user, host: { kind: 'ssh', ssh: host.ssh, sshConfigFile: host.sshConfigFile }, capacity };
  }
  if (kind !== 'lima') {
    throw new Error(`[dev-targets] target ${name}: managedRuntime kind must be "lima" or "wsl"`);
  }
  const instance = requireNonEmptyString(raw.instance, `target ${name} managedRuntime instance`);
  if (!LIMA_INSTANCE_RE.test(instance)) {
    throw new Error(`[dev-targets] target ${name}: invalid managed Lima instance`);
  }
  const limaHome = requireNonEmptyString(raw.limaHome, `target ${name} managedRuntime limaHome`);
  if (!limaHome.startsWith('/')) {
    throw new Error(`[dev-targets] target ${name}: managedRuntime limaHome must be an absolute POSIX path`);
  }
  const profile = resolveManagedLimaProfile(
    requireNonEmptyString(raw.profile, `target ${name} managedRuntime profile`),
  ).name;
  const architecture = normalizeManagedLimaArchitecture(raw.architecture ?? 'aarch64');
  if (!raw.host || typeof raw.host !== 'object' || Array.isArray(raw.host)) {
    throw new Error(`[dev-targets] target ${name}: managedRuntime host must be an object`);
  }
  const hostKind = requireNonEmptyString(raw.host.kind, `target ${name} managedRuntime host kind`).toLowerCase();
  let host;
  if (hostKind === 'local') {
    host = { kind: 'local' };
  } else if (hostKind === 'ssh') {
    const ssh = requireNonEmptyString(raw.host.ssh, `target ${name} outer-host SSH alias`);
    if (!/^[A-Za-z0-9._-]+$/.test(ssh)) {
      throw new Error(`[dev-targets] target ${name}: invalid outer-host SSH alias`);
    }
    const sshConfigFile = requireNonEmptyString(
      raw.host.sshConfigFile,
      `target ${name} outer-host SSH config`,
    );
    if (!sshConfigFile.startsWith('/')) {
      throw new Error(`[dev-targets] target ${name}: outer-host SSH config must be an absolute path`);
    }
    const remotePath = normalizeRemotePath(raw.host.remotePath, 'posix', `${name} managedRuntime host`);
    host = {
      kind: 'ssh',
      ssh,
      sshConfigFile,
      ...(remotePath.length ? { remotePath } : {}),
    };
  } else {
    throw new Error(`[dev-targets] target ${name}: managedRuntime host kind must be "local" or "ssh"`);
  }
  const capacity = normalizeManagedRuntimeCapacity(raw.capacity, name);
  return {
    kind,
    host,
    instance,
    limaHome,
    profile,
    architecture,
    ...(capacity ? { capacity } : {}),
  };
}

export function normalizeTargetAutoResourceClasses(autoResourceClasses, name) {
  if (autoResourceClasses !== undefined && (!Array.isArray(autoResourceClasses)
    || autoResourceClasses.some(resourceClass => typeof resourceClass !== 'string'
      || !Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, resourceClass)))) {
    throw new Error(`[dev-targets] target ${name}: autoResourceClasses must list known admission resource classes`);
  }
  return autoResourceClasses;
}

function normalizeTarget(raw, index, version) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`[dev-targets] target ${index + 1} must be an object`);
  }
  const name = requireNonEmptyString(raw.name, `target ${index + 1} name`).toLowerCase();
  if (!TARGET_NAME_RE.test(name)) {
    throw new Error(`[dev-targets] invalid target name: ${JSON.stringify(name)}`);
  }
  const platform = requireNonEmptyString(raw.platform, `target ${name} platform`).toLowerCase();
  if (platform !== 'posix' && platform !== 'windows') {
    throw new Error(`[dev-targets] target ${name}: platform must be "posix" or "windows"`);
  }
  if (version === 3 && (raw.limaInstance != null || raw.limaHome != null)) {
    throw new Error(`[dev-targets] target ${name}: legacy Lima fields are not allowed in version 3`);
  }
  const ssh = requireNonEmptyString(raw.ssh, `target ${name} ssh`);
  if (!SSH_TARGET_RE.test(ssh)) {
    throw new Error(`[dev-targets] target ${name}: invalid SSH target`);
  }
  const sshConfigFile =
    raw.sshConfigFile == null || String(raw.sshConfigFile).trim() === ''
      ? null
      : requireNonEmptyString(raw.sshConfigFile, `target ${name} sshConfigFile`);
  if (
    sshConfigFile != null &&
    !sshConfigFile.startsWith('/') &&
    !/^[A-Za-z]:[\\/]/.test(sshConfigFile)
  ) {
    throw new Error(`[dev-targets] target ${name}: sshConfigFile must be an absolute local path`);
  }
  const limaInstance =
    raw.limaInstance == null || String(raw.limaInstance).trim() === ''
      ? null
      : requireNonEmptyString(raw.limaInstance, `target ${name} limaInstance`);
  const limaHome =
    raw.limaHome == null || String(raw.limaHome).trim() === ''
      ? null
      : requireNonEmptyString(raw.limaHome, `target ${name} limaHome`);
  if (Boolean(limaInstance) !== Boolean(limaHome)) {
    throw new Error(`[dev-targets] target ${name}: limaInstance and limaHome must be configured together`);
  }
  if (limaInstance && !LIMA_INSTANCE_RE.test(limaInstance)) {
    throw new Error(`[dev-targets] target ${name}: invalid limaInstance`);
  }
  if (limaHome && !limaHome.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(limaHome)) {
    throw new Error(`[dev-targets] target ${name}: limaHome must be an absolute local path`);
  }
  if (limaInstance && platform !== 'posix') {
    throw new Error(`[dev-targets] target ${name}: Lima targets must use platform "posix"`);
  }
  const managedRuntime = version === 3
    ? normalizeManagedRuntime(raw.managedRuntime, { name, platform })
    : null;
  const repoDir = requireNonEmptyString(raw.repoDir, `target ${name} repoDir`);
  if (repoDir === '/' || repoDir === '\\' || /^[A-Za-z]:[\\/]?$/.test(repoDir)) {
    throw new Error(`[dev-targets] target ${name}: unsafe repoDir`);
  }
  const cliHomeDir = requireNonEmptyString(raw.cliHomeDir, `target ${name} cliHomeDir`);
  const remotePath = normalizeRemotePath(raw.remotePath, platform, name);
  if (raw.watchPrimarySource !== undefined && typeof raw.watchPrimarySource !== 'boolean') {
    throw new Error(`[dev-targets] target ${name}: watchPrimarySource must be a boolean`);
  }
  if (raw.focusedPrimary !== undefined && typeof raw.focusedPrimary !== 'boolean') {
    throw new Error(`[dev-targets] target ${name}: focusedPrimary must be a boolean`);
  }
  if (raw.focusedSlots !== undefined && (!Number.isSafeInteger(raw.focusedSlots) || raw.focusedSlots < 1)) {
    throw new Error(`[dev-targets] target ${name}: focusedSlots must be a positive integer`);
  }
  // hstack-exec reads these: how many large and small runs may be on this worker at once.
  for (const key of ['places', 'smallPlaces']) {
    if (raw[key] !== undefined && (!Number.isSafeInteger(raw[key]) || raw[key] < 0)) {
      throw new Error(`[dev-targets] target ${name}: ${key} must be a non-negative integer`);
    }
  }
  const autoResourceClasses = normalizeTargetAutoResourceClasses(raw.autoResourceClasses, name);
  const autoHostMemoryFloorKiB = raw.autoHostMemoryFloorKiB;
  if (autoHostMemoryFloorKiB !== undefined && (!Number.isSafeInteger(autoHostMemoryFloorKiB) || autoHostMemoryFloorKiB < 0)) {
    throw new Error(`[dev-targets] target ${name}: autoHostMemoryFloorKiB must be a non-negative integer`);
  }
  const hostDiskFloorBytes = raw.hostDiskFloorBytes;
  if (hostDiskFloorBytes !== undefined && (!Number.isSafeInteger(hostDiskFloorBytes) || hostDiskFloorBytes < 0)) {
    throw new Error(`[dev-targets] target ${name}: hostDiskFloorBytes must be a non-negative integer`);
  }
  const remoteServerPortRaw = raw.remoteServerPort;
  const remoteServerPort =
    remoteServerPortRaw == null || String(remoteServerPortRaw).trim() === ''
      ? null
      : Number(remoteServerPortRaw);
  if (
    remoteServerPort != null &&
    (!Number.isInteger(remoteServerPort) || remoteServerPort < 1024 || remoteServerPort > 65535)
  ) {
    throw new Error(`[dev-targets] target ${name}: remoteServerPort must be an integer from 1024 to 65535`);
  }
  return {
    name,
    platform,
    ssh,
    ...(sshConfigFile ? { sshConfigFile } : {}),
    ...(limaInstance ? { limaInstance, limaHome } : {}),
    ...(managedRuntime ? { managedRuntime } : {}),
    repoDir,
    ...(raw.executorRepoDir ? { executorRepoDir: requireNonEmptyString(raw.executorRepoDir, `target ${name} executorRepoDir`) } : {}),
    cliHomeDir,
    ...(remotePath.length ? { remotePath } : {}),
    ...(raw.watchPrimarySource === true ? { watchPrimarySource: true } : {}),
    ...(raw.focusedPrimary ? { focusedPrimary: true } : {}),
    ...(raw.focusedSlots ? { focusedSlots: raw.focusedSlots } : {}),
    ...(raw.places !== undefined ? { places: raw.places } : {}),
    ...(raw.smallPlaces !== undefined ? { smallPlaces: raw.smallPlaces } : {}),
    ...(autoResourceClasses !== undefined ? { autoResourceClasses } : {}),
    ...(autoHostMemoryFloorKiB !== undefined ? { autoHostMemoryFloorKiB } : {}),
    ...(hostDiskFloorBytes !== undefined ? { hostDiskFloorBytes } : {}),
    remoteServerPort,
  };
}

const LOCAL_PLACEMENT = Object.freeze({ mode: 'local' });
export const DEFAULT_LOAD_PROBE_TTL_MS = 15_000;
const DEFAULT_UNAVAILABLE_PROBE_TTL_MS = 120_000;

function normalizePlacement(
  raw,
  {
    label,
    targetNames,
    canonicalFallback = 'local',
    acceptedFallbacks = new Set(['local']),
  },
) {
  if (raw == null) return { ...LOCAL_PLACEMENT };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`[dev-targets] ${label} must be an object`);
  }
  const mode = requireNonEmptyString(raw.mode, `${label} mode`).toLowerCase();
  if (mode === 'local') return { ...LOCAL_PLACEMENT };
  if (mode !== 'prefer-target') {
    throw new Error(`[dev-targets] ${label} mode must be "local" or "prefer-target"`);
  }
  const target = requireNonEmptyString(raw.target, `${label} target`).toLowerCase();
  if (!targetNames.has(target)) {
    throw new Error(`[dev-targets] ${label} references unknown target: ${target}`);
  }
  const fallback = String(raw.fallback ?? canonicalFallback).trim().toLowerCase();
  if (!acceptedFallbacks.has(fallback)) {
    throw new Error(
      `[dev-targets] ${label} fallback must be ${[...acceptedFallbacks].map((value) => `"${value}"`).join(' or ')}`,
    );
  }
  return { mode, target, fallback: canonicalFallback };
}

function normalizeDaemonPlacement(raw, { targetNames }) {
  if (raw?.mode !== 'local-and-targets') {
    return normalizePlacement(raw, { label: 'runtimePlacement.daemon', targetNames });
  }
  if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
    throw new Error('[dev-targets] runtimePlacement.daemon targets must be a non-empty array');
  }
  const targets = [];
  for (const rawTarget of raw.targets) {
    const target = requireNonEmptyString(rawTarget, 'runtimePlacement.daemon target').toLowerCase();
    if (!targetNames.has(target)) {
      throw new Error(`[dev-targets] runtimePlacement.daemon references unknown target: ${target}`);
    }
    if (!targets.includes(target)) targets.push(target);
  }
  return { mode: 'local-and-targets', targets };
}

function normalizeBuildPlacement(raw) {
  if (raw?.mode === 'local') return { ...LOCAL_PLACEMENT };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.mode !== 'prefer-target') {
    throw new Error('[dev-targets] runtimePlacement.build mode must be "local" or "prefer-target"');
  }
  if (raw.fallback != null && raw.fallback !== 'local') throw new Error('[dev-targets] runtimePlacement.build fallback must be "local"');
  return { mode: 'prefer-target', fallback: 'local' };
}

function normalizeOrderedQaPlacement(raw, { targetNames }) {
  const label = 'runtimePlacement.qa';
  if (raw?.mode === 'local') return { ...LOCAL_PLACEMENT };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.mode !== 'prefer-target') {
    throw new Error(`[dev-targets] ${label} mode must be "local" or "prefer-target"`);
  }
  const names = raw.targets ?? (raw.target == null ? [] : [raw.target]);
  if (!Array.isArray(names) || names.length === 0) {
    throw new Error(`[dev-targets] ${label} targets must be a non-empty array`);
  }
  const targets = [];
  for (const name of names) {
    const target = requireNonEmptyString(name, `${label} target`).toLowerCase();
    if (!targetNames.has(target)) throw new Error(`[dev-targets] ${label} references unknown target: ${target}`);
    if (!targets.includes(target)) targets.push(target);
  }
  if (raw.fallback != null && raw.fallback !== 'local') throw new Error(`[dev-targets] ${label} fallback must be "local"`);
  return { mode: 'prefer-target', targets, fallback: 'local' };
}

function normalizeDurationMs(raw, fallback, label) {
  if (raw == null || String(raw).trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`[dev-targets] ${label} must be a positive safe integer`);
  }
  return value;
}

function automaticCommandExecution(targets, overrides = {}) {
  return {
    mode: 'auto',
    targets: overrides.targets ?? targets.map((target) => target.name),
    includeLocal: overrides.includeLocal === true,
    fallback: overrides.fallback ?? 'local',
    loadProbeTtlMs: overrides.loadProbeTtlMs ?? DEFAULT_LOAD_PROBE_TTL_MS,
    unavailableProbeTtlMs:
      overrides.unavailableProbeTtlMs ?? DEFAULT_UNAVAILABLE_PROBE_TTL_MS,
  };
}

function normalizeCommandExecution(raw, { targets, targetNames }) {
  if (raw == null) {
    return targets.length > 0 ? automaticCommandExecution(targets) : { ...LOCAL_PLACEMENT };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('[dev-targets] commandExecution must be an object');
  }
  const mode = requireNonEmptyString(raw.mode, 'commandExecution mode').toLowerCase();
  if (mode === 'local') return { ...LOCAL_PLACEMENT };
  if (mode === 'prefer-target') {
    return normalizePlacement(raw, { label: 'commandExecution', targetNames });
  }
  if (mode !== 'auto') {
    throw new Error('[dev-targets] commandExecution mode must be "local", "prefer-target", or "auto"');
  }
  const selectedTargets = raw.targets == null
    ? targets.map((target) => target.name)
    : (() => {
        if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
          throw new Error('[dev-targets] commandExecution targets must be a non-empty array');
        }
        const result = [];
        for (const rawTarget of raw.targets) {
          const target = requireNonEmptyString(rawTarget, 'commandExecution target').toLowerCase();
          if (!targetNames.has(target)) {
            throw new Error(`[dev-targets] commandExecution references unknown target: ${target}`);
          }
          if (!result.includes(target)) result.push(target);
        }
        return result;
      })();
  const fallback = String(raw.fallback ?? 'local').trim().toLowerCase();
  if (fallback !== 'local' && fallback !== 'error') {
    throw new Error('[dev-targets] commandExecution fallback must be "local" or "error"');
  }
  return automaticCommandExecution(targets, {
    targets: selectedTargets,
    includeLocal: raw.includeLocal === true,
    fallback,
    loadProbeTtlMs: normalizeDurationMs(
      raw.loadProbeTtlMs,
      DEFAULT_LOAD_PROBE_TTL_MS,
      'commandExecution loadProbeTtlMs',
    ),
    unavailableProbeTtlMs: normalizeDurationMs(
      raw.unavailableProbeTtlMs,
      DEFAULT_UNAVAILABLE_PROBE_TTL_MS,
      'commandExecution unavailableProbeTtlMs',
    ),
  });
}

function normalizePlacedConfig(raw, targets) {
  const targetNames = new Set(targets.map((target) => target.name));
  const runtimePlacementRaw = raw.runtimePlacement;
  if (
    runtimePlacementRaw != null
    && (!runtimePlacementRaw || typeof runtimePlacementRaw !== 'object' || Array.isArray(runtimePlacementRaw))
  ) {
    throw new Error('[dev-targets] runtimePlacement must be an object');
  }
  const runtimePlacement = {
    ...(runtimePlacementRaw?.build ? { build: normalizeBuildPlacement(runtimePlacementRaw.build) } : {}),
    ...(runtimePlacementRaw?.qa ? {
      qa: runtimePlacementRaw.qa.mode === 'auto'
        ? normalizeCommandExecution({ ...runtimePlacementRaw.qa, includeLocal: false }, { targets, targetNames })
        : normalizeOrderedQaPlacement(runtimePlacementRaw.qa, { targetNames }),
    } : {}),
    server: {
      ...normalizePlacement(runtimePlacementRaw?.server, {
        label: 'runtimePlacement.server',
        targetNames,
        canonicalFallback: 'error',
        acceptedFallbacks: new Set(['error', 'local']),
      }),
      // Set only by `stack new --qa`: the pinned host has no data yet. The first
      // server dispatch (persistControlledServerPlacement) rewrites the pin without it.
      ...(runtimePlacementRaw?.server?.mode === 'prefer-target' && runtimePlacementRaw.server.awaitingData === true
        ? { awaitingData: true } : {}),
    },
    expo: normalizePlacement(runtimePlacementRaw?.expo, {
      label: 'runtimePlacement.expo',
      targetNames,
    }),
    daemon: normalizeDaemonPlacement(runtimePlacementRaw?.daemon, { targetNames }),
  };
  const commandExecution = normalizeCommandExecution(raw.commandExecution, { targets, targetNames });
  return { version: raw.version, targets, runtimePlacement, commandExecution };
}

export function parseDevTargetsConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('[dev-targets] configuration must be an object');
  }
  if (raw.version !== 1 && raw.version !== 2 && raw.version !== 3) {
    throw new Error(`[dev-targets] unsupported configuration version: ${String(raw.version)}`);
  }
  if (!Array.isArray(raw.targets)) {
    throw new Error('[dev-targets] targets must be an array');
  }
  const targets = raw.targets.map((target, index) => normalizeTarget(target, index, raw.version));
  if (targets.filter(target => target.focusedPrimary).length > 1) {
    throw new Error('[dev-targets] only one target can be the focused primary');
  }
  const seen = new Set();
  for (const target of targets) {
    if (seen.has(target.name)) {
      throw new Error(`[dev-targets] duplicate target name: ${target.name}`);
    }
    seen.add(target.name);
  }
  if (raw.version === 1) return { version: 1, targets };
  return normalizePlacedConfig(raw, targets);
}

export function upgradeDevTargetsConfigToVersion3(config) {
  const parsed = parseDevTargetsConfig(config);
  const placed = parsed.version === 1
    ? {
        version: 2,
        targets: parsed.targets,
        runtimePlacement: {
          server: { mode: 'local' },
          expo: { mode: 'local' },
          daemon: parsed.targets.length
            ? { mode: 'local-and-targets', targets: parsed.targets.map((target) => target.name) }
            : { mode: 'local' },
        },
        commandExecution: parsed.targets.length ? { mode: 'auto' } : { mode: 'local' },
      }
    : parsed;
  if (placed.version === 3) return placed;
  return parseDevTargetsConfig({
    ...placed,
    version: 3,
    targets: placed.targets.map((target) => {
      const { limaInstance, limaHome, ...rest } = target;
      return limaInstance
        ? {
            ...rest,
            managedRuntime: {
              kind: 'lima',
              host: { kind: 'local' },
              instance: limaInstance,
              limaHome,
              profile: 'worker-balanced',
              architecture: 'aarch64',
            },
          }
        : rest;
    }),
  });
}

export function resolveDevTargetExecutionPolicy(
  config,
  { targetsEnabled = true, serverRequested = false, targetsDisabledBy = '--no-dev-targets' } = {},
) {
  let policy;
  if (config?.version === 1) {
    policy = {
      server: { mode: 'local' },
      expo: { mode: 'local' },
      daemons: config.targets.length
        ? { mode: 'local-and-targets', targets: config.targets.map((target) => target.name) }
        : { mode: 'local' },
      commands: config.targets.length > 0
        ? automaticCommandExecution(config.targets)
        : { mode: 'local' },
    };
  } else if (config?.version !== 2 && config?.version !== 3) {
    throw new Error(`[dev-targets] unsupported configuration version: ${String(config?.version)}`);
  } else {
    policy = {
      ...(config.runtimePlacement.build ? { build: { ...config.runtimePlacement.build } } : {}),
      ...(config.runtimePlacement.qa ? { qa: { ...config.runtimePlacement.qa } } : {}),
      server: { ...config.runtimePlacement.server },
      expo: { ...config.runtimePlacement.expo },
      daemons: { ...config.runtimePlacement.daemon },
      commands: { ...config.commandExecution },
    };
  }
  if (targetsEnabled !== false) return policy;
  if (serverRequested && policy.server.mode === 'prefer-target') {
    throw Object.assign(new Error(
      `[dev-targets] ${targetsDisabledBy} cannot bypass persisted remote server placement on ${policy.server.target}. `
      + 'Enable target execution or explicitly set runtimePlacement.server to local.',
    ), { code: 'server_placement_unavailable' });
  }
  return {
    server: { mode: 'local' },
    expo: { mode: 'local' },
    daemons: { mode: 'local' },
    commands: { mode: 'local' },
  };
}

export function commandExecutionUsesTarget(commands, targetName) {
  if (commands.mode === 'prefer-target') return commands.target === targetName;
  return commands.mode === 'auto' && commands.targets.includes(targetName);
}

export function resolveDevTargetsConfigPath({ stackName, env = process.env,
  useExecutionOverride = true, explicitStack = false } = {}) {
  const path = useExecutionOverride ? env.HAPPIER_EXEC_CONFIG_PATH : undefined;
  if (path) {
    if (explicitStack) {
      throw new Error('[dev-targets] --stack cannot be combined with HAPPIER_EXEC_CONFIG_PATH; unset the override to select a stack');
    }
    if (!isAbsolute(path)) {
      throw new Error('[dev-targets] HAPPIER_EXEC_CONFIG_PATH must be an absolute path');
    }
    if (/[\0\r\n]/.test(path)) {
      throw new Error('[dev-targets] invalid HAPPIER_EXEC_CONFIG_PATH');
    }
    return resolve(path);
  }
  const resolvedStack = requireNonEmptyString(stackName, 'stackName');
  return join(resolveStackEnvPath(resolvedStack, env).baseDir, 'dev-targets.json');
}

/** Explicit command policy cannot silently become another Stack's defaults.
 * Require a cwd-independent path before package managers can change cwd.
 * Runtime/service placement continues to load its own Stack configuration.
 */
export async function loadDevTargetExecutionConfig({ stackName, env = process.env } = {}) {
  const path = resolveDevTargetsConfigPath({ stackName, env });
  return await loadDevTargetsConfig({ path, env, allowMissing: !env.HAPPIER_EXEC_CONFIG_PATH });
}

/** The one writer of a Stack's dev-targets.json. Atomic, and a change keeps
 * the replaced bytes beside it as dev-targets.json.<UTC timestamp>.bak, so a
 * bad write (2026-11-18 08:50Z cross-stack overwrite) is recoverable. */
export async function writeDevTargetsConfigFile(path, config, { now = new Date() } = {}) {
  const contents = `${JSON.stringify(config, null, 2)}\n`;
  const previous = await readFile(path, 'utf8').catch(error => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (previous === contents) return;
  await mkdir(dirname(path), { recursive: true });
  if (previous !== null) {
    const stamp = now.toISOString().replace(/[-:.]/g, '');
    await writeFile(`${path}.${stamp}.bak`, previous, { mode: 0o600 });
  }
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, contents, { mode: 0o600 });
  await rename(temporary, path);
}

export async function loadDevTargetsConfig({ stackName, path: configPath, env = process.env, allowMissing = true,
  buildPlacementOwnerPath, registryPath, logger = console }) {
  // Runtime/service callers select a Stack resource, not command policy.
  const path = configPath ?? resolveDevTargetsConfigPath({ stackName, env, useExecutionOverride: false });
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    if (buildPlacementOwnerPath && raw?.runtimePlacement?.build != null) {
      // Consumer runtime projections have no build authority.
      delete raw.runtimePlacement.build;
      logger.warn?.(`[dev-targets] runtimePlacement.build in ${path} ignored; configure the producer's runtimePlacement.build in ${buildPlacementOwnerPath}`);
    }
    let registryReconciled = false;
    const producer = registryPath ? await readFile(registryPath, 'utf8').then(JSON.parse).catch(error => {
      // Standalone Stacks can own a registry without a configured producer.
      if (error?.code === 'ENOENT') return null;
      throw error;
    }) : null;
    if (producer) {
      // The producer owns fleet membership; saved consumer lists are snapshots.
      // Read only its registry/command policy, never its service placement.
      const registry = upgradeDevTargetsConfigToVersion3(parseDevTargetsConfig({
        version: producer.version, targets: producer.targets, commandExecution: producer.commandExecution,
      }));
      const previousTargets = parseDevTargetsConfig({ version: raw.version, targets: raw.targets }).targets;
      registryReconciled = JSON.stringify(previousTargets) !== JSON.stringify(registry.targets);
      raw.version = 3;
      raw.targets = registry.targets;
      const names = new Set(registry.targets.map(target => target.name));
      const reconcilePool = (policy, fallback) => {
        if (!policy || !['auto', 'prefer-target'].includes(policy.mode)) return policy;
        const requested = policy.targets ?? (policy.target == null ? [] : [policy.target]);
        if (!Array.isArray(requested)) return policy; // The parser reports malformed policies.
        const retained = requested.filter(name => names.has(String(name).trim().toLowerCase()));
        if (retained.length === requested.length) return policy;
        registryReconciled = true;
        return retained.length ? { ...policy, targets: retained } : fallback;
      };
      raw.commandExecution = reconcilePool(raw.commandExecution, registry.commandExecution)
        ?? registry.commandExecution;
      if (raw.runtimePlacement?.qa) {
        raw.runtimePlacement.qa = reconcilePool(raw.runtimePlacement.qa, { mode: 'local' });
      }
      // Server and Machine pins retain authority: never move their data or
      // sessions by dropping a pin when its host leaves the registry.
      if (registryReconciled) logger.warn?.(`[dev-targets] reconciling saved targets with producer registry ${registryPath}`);
    }
    return { path, config: parseDevTargetsConfig(raw), daemonExplicitlySet: raw?.runtimePlacement?.daemon != null,
      ...(registryPath ? { registryReconciled } : {}) };
  } catch (error) {
    if (allowMissing && error?.code === 'ENOENT') {
      return { path, config: { version: 1, targets: [] } };
    }
    if (error instanceof SyntaxError) {
      throw new Error(`[dev-targets] invalid JSON at ${path}: ${error.message}`);
    }
    throw error;
  }
}
