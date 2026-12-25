import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandExecutionUsesTarget, loadDevTargetsConfig, parseDevTargetsConfig, resolveDevTargetExecutionPolicy, writeDevTargetsConfigFile } from './config.mjs';
import { redactFailureDiagnostic, runCaptureResult } from '../proc/proc.mjs';
import { getRepoDir, getRootDir } from '../paths/paths.mjs';
import { resolveRuntimeBuildAuthority } from '../../runtime/shared/runtime_build_authority.mjs';
import { getServerLightDataDirFromEnvOrDefault } from '../stack/dirs.mjs';
import { resolveSourceReplicaDir } from './mutagen_project.mjs';

const TOOLING_REPO_DIR = fileURLToPath(new URL('../../../../../', import.meta.url));

export const DEFAULT_QA_TARGET_NAMES = Object.freeze(['nl3', 'nl1', 'mac3-linux']);

export function resolveControlledRuntimeSyncConfig(config, sourceDir) {
  return { ...config, targets: config.targets.map(target => ({
    ...target, repoDir: resolveSourceReplicaDir(target.repoDir, sourceDir, target.platform),
  })) };
}

export function resolveDefaultQaTargetNames(targets) {
  return DEFAULT_QA_TARGET_NAMES.filter(name => targets.some(target => target.name === name));
}

/** Commands follow the service's observed placement, including local fallback. */
export function resolveObservedDevTargetService({ config, runtimeState, service }) {
  const name = runtimeState?.placement?.[service]
    ?? (config.runtimePlacement?.[service]?.mode === 'prefer-target' ? config.runtimePlacement[service].target : 'local');
  if (['local', 'disabled', 'borrowed'].includes(name)) return null;
  const target = config.targets.find(candidate => candidate.name === name);
  if (!target) throw new Error(`[dev-targets] ${service} target ${name} is not configured.`);
  const runtimeMode = runtimeState?.remoteTargets?.[name]?.runtimeMode
    ?? runtimeState?.runtimeMode ?? 'source';
  return { target, runtimeMode };
}

function qaTargetNames(env, defaultTargets = [], envKey = 'HAPPIER_STACK_QA_DAEMON_TARGETS') {
  const configured = String(env[envKey] ?? '').split(',').map(name => name.trim()).filter(Boolean);
  return configured.length ? configured : defaultTargets;
}

function assertQaPoolEligibility(targets, names, authorityLabel) {
  if (names.some(name => !targets.some(target => target.name === name))) {
    throw new Error(`[dev-targets] QA ${authorityLabel} hosts must be configured targets`);
  }
  if (names.some(name => targets.find(target => target.name === name)?.managedRuntime?.kind === 'wsl')) {
    const unchanged = authorityLabel === 'daemon' ? 'no Machine pin was written' : 'no browser host was selected';
    throw new Error(`[dev-targets] automatic QA placement on WSL requires verified outer Windows disk health; ${unchanged}`);
  }
}

export async function loadControlledRuntimeConfig({ stackName, sourceDir, preserveLocalPlacement = false,
  initializeQaDaemonPlacement = true, serverRequested, env = process.env },
  { logger = console, runCaptureResult: runCaptureResultImpl = runCaptureResult } = {}) {
  const rootDir = getRootDir(import.meta.url);
  const authority = resolveRuntimeBuildAuthority({ rootDir, consumerStackName: stackName,
    env: { ...env, ...(sourceDir ? { HAPPIER_STACK_REPO_DIR: sourceDir } : {}) }, createRepoIdentityIfMissing: false });
  const isProducer = stackName === authority.producerStackName;
  const own = await loadDevTargetsConfig({ stackName, env, logger,
    ...(!isProducer ? { buildPlacementOwnerPath: join(authority.producerStackBaseDir, 'dev-targets.json'),
      registryPath: join(authority.producerStackBaseDir, 'dev-targets.json') } : {}),
  });
  if (serverRequested && (isProducer || env.HAPPIER_STACK_NO_DEV_TARGETS === '1')) {
    resolveDevTargetExecutionPolicy(own.config, {
      targetsEnabled: false, serverRequested,
      targetsDisabledBy: isProducer ? 'repository runtime producer' : 'HAPPIER_STACK_NO_DEV_TARGETS=1',
    });
  }
  if (own.registryReconciled) {
    const persisted = { ...own.config, runtimePlacement: { ...own.config.runtimePlacement } };
    if (!own.daemonExplicitlySet) delete persisted.runtimePlacement.daemon;
    await writeDevTargetsConfigFile(own.path, persisted);
  }
  const qaExplicitlySet = own.config.runtimePlacement?.qa != null;
  if (preserveLocalPlacement && own.config.runtimePlacement?.server?.mode !== 'prefer-target') {
    const { hasRetainedServerData } = await import('./retained_server_data.mjs');
    const explicitLocalQa = qaExplicitlySet && own.config.runtimePlacement.qa.mode === 'local';
    const localData = await hasRetainedServerData(getServerLightDataDirFromEnvOrDefault({ stackBaseDir: authority.consumerStackBaseDir, env }));
    if (localData || explicitLocalQa) {
      return { ...own, config: parseDevTargetsConfig({ version: 3, targets: own.config.targets,
        runtimePlacement: { ...own.config.runtimePlacement, qa: { mode: 'local' } },
        commandExecution: own.config.commandExecution,
      }), authority, producer: stackName === authority.producerStackName, qaExplicitlySet,
      localPlacementReason: localData ? 'retained-local-data' : 'explicit-local' };
    }
  }
  const producer = own.config.targets.length ? own : await loadDevTargetsConfig({ stackName: authority.producerStackName, env });
  const targets = own.config.targets.length ? own.config.targets : producer.config.targets;
  // Commands can move between workers; a Machine's sessions and workspace
  // cannot. Only this consumer's explicit daemon pin can place its Machine.
  const qa = own.config.runtimePlacement?.qa ?? { mode: 'local' };
  let config = parseDevTargetsConfig({ version: 3, targets,
    runtimePlacement: { ...own.config.runtimePlacement, qa },
    commandExecution: own.config.commandExecution ?? producer.config.commandExecution,
  });
  const loaded = { ...own, config, authority, producer: stackName === authority.producerStackName, qaExplicitlySet };
  const initialTargets = qaTargetNames(env);
  if (initializeQaDaemonPlacement && !isProducer && !own.daemonExplicitlySet && initialTargets.length && env.HAPPIER_STACK_NO_DEV_TARGETS !== '1') {
    assertQaPoolEligibility(targets, initialTargets, 'daemon');
    const selected = await selectControlledTarget({ config,
      qa: { mode: 'prefer-target', targets: initialTargets }, retained: null,
      authorityLabel: 'daemon', selectMostAvailableMemory: true,
      env, logger, runCaptureResultImpl });
    if (!selected) throw new Error('[dev-targets] no QA daemon host has a valid available-memory observation; no Machine pin was written');
    config = parseDevTargetsConfig({ ...config, runtimePlacement: { ...config.runtimePlacement,
      daemon: { mode: 'prefer-target', target: selected.target.name, fallback: 'local' } } });
    await writeDevTargetsConfigFile(own.path, config);
    return { ...loaded, config, daemonExplicitlySet: true, initializedQaDaemonPlacement: selected };
  }
  return loaded;
}

/** The hosts hstack-exec uses, for a checkout whose own Stack lists none. */
async function loadLauncherTargets(env, runCaptureResultImpl) {
  const result = await runCaptureResultImpl('git', ['-C', TOOLING_REPO_DIR, 'config', '--path', 'happier.workerConfig'], { env });
  const path = result.ok ? String(result.out).trim() : '';
  return path ? (await loadDevTargetsConfig({ path, env })).config.targets : [];
}

/** Select a QA host for this browser lifetime using current available memory;
 * the Machine pin remains independent and is never initialized or moved. */
export async function resolveControlledQaBrowserTarget({ stackName, sourceDir, targetName, env = process.env },
  { logger = console, runCaptureResult: runCaptureResultImpl = runCaptureResult } = {}) {
  const loaded = await loadControlledRuntimeConfig({ stackName, sourceDir,
    initializeQaDaemonPlacement: false, env }, { logger, runCaptureResult: runCaptureResultImpl });
  const daemon = loaded.config.runtimePlacement.daemon;
  if (!['prefer-target', 'local'].includes(daemon.mode)) throw new Error('[dev-targets] QA browser requires one fixed daemon host or a local daemon');
  const targets = loaded.config.targets.length ? loaded.config.targets : await loadLauncherTargets(env, runCaptureResultImpl);
  const names = targetName ? [targetName] : qaTargetNames(env,
    qaTargetNames(env, resolveDefaultQaTargetNames(targets)),
    'HAPPIER_STACK_QA_BROWSER_TARGETS');
  if (!names.length) {
    throw new Error(`[dev-targets] ${stackName}: none of the QA browser hosts ${DEFAULT_QA_TARGET_NAMES.join(', ')} is among the hosts listed for it: ${targets.map(target => target.name).join(', ') || 'no hosts at all'}`);
  }
  assertQaPoolEligibility(targets, names, 'browser');
  const selected = await selectControlledTarget({ config: { ...loaded.config, targets },
    qa: { mode: 'prefer-target', targets: names }, retained: null,
    authorityLabel: 'browser', selectMostAvailableMemory: !targetName,
    env, logger, runCaptureResultImpl });
  if (!selected) throw new Error('[dev-targets] no QA browser host has a valid available-memory observation; controller-local browser fallback is disabled');
  return { ...loaded, ...selected };
}

// Awaited at the supervisor's server dispatch boundary, before the child can
// create data. An uncertain dispatch must retain the selected data authority.
export async function persistControlledServerPlacement({ stackName, sourceDir, targetName, dataObserved = false, env = process.env }) {
  const loaded = await loadControlledRuntimeConfig({ stackName, sourceDir, env });
  const retained = loaded.config.runtimePlacement.server;
  if (retained.mode === 'prefer-target' && retained.target !== targetName) {
    throw new Error(`[dev-targets] persisted server placement is authoritative on ${retained.target}; use the explicit retained-data move`);
  }
  if (!loaded.config.targets.some(target => target.name === targetName)) {
    throw new Error(`[dev-targets] unknown QA target: ${targetName}`);
  }
  const persisted = parseDevTargetsConfig({ ...loaded.config,
    runtimePlacement: { ...loaded.config.runtimePlacement,
      // A dispatch may fail before the server creates data: keep a creation pin's
      // `awaitingData` until the host is observed holding data.
      server: { mode: 'prefer-target', target: targetName, fallback: 'local',
        ...(!dataObserved && retained.mode === 'prefer-target' && retained.awaitingData === true ? { awaitingData: true } : {}) },
    },
  });
  if (!loaded.daemonExplicitlySet) delete persisted.runtimePlacement.daemon;
  await writeDevTargetsConfigFile(loaded.path, persisted);
}

function qaProbeFailure(message, result, env) {
  return new Error(`[dev-targets] ${message}; stdout=${JSON.stringify(redactFailureDiagnostic(result?.out, env))}; stderr=${JSON.stringify(redactFailureDiagnostic(result?.err, env))}`);
}

const RUNTIME_TARGETS = {
  'Linux x86_64': { platform: 'linux', arch: 'x64' }, 'Linux aarch64': { platform: 'linux', arch: 'arm64' },
  'Darwin x86_64': { platform: 'darwin', arch: 'x64' }, 'Darwin arm64': { platform: 'darwin', arch: 'arm64' },
};

/** What a host is and how much memory it has free. macOS does not tell the latter. */
async function probeHost(target, env, runCaptureResultImpl) {
  const result = await runCaptureResultImpl('ssh', [...(target.sshConfigFile ? ['-F', target.sshConfigFile] : []),
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', target.ssh,
    "uname -sm; if [ -r /proc/meminfo ]; then awk '/^MemAvailable:/ { print $2 }' /proc/meminfo; fi"], { env });
  if (!result.ok) {
    throw new Error(`QA target ${target.name} unavailable: ${redactFailureDiagnostic(result.err || result.error?.message, env) || result.exitCode}`);
  }
  const lines = String(result.out ?? '').split('\n').map(line => line.trim());
  const at = lines.findIndex(line => Object.hasOwn(RUNTIME_TARGETS, line));
  if (at < 0) throw qaProbeFailure('QA host probe returned an unsupported platform or architecture', result, env);
  return { runtimeTarget: RUNTIME_TARGETS[lines[at]], availableMemoryKiB: Number.parseInt(lines[at + 1], 10) || null };
}

export async function resolveControlledRuntimePlacement({ stackName, stackBaseDir, sourceDir,
  excludeTargetNames = [], serverRequested = true, env = process.env },
  { runCaptureResult: runCaptureResultImpl = runCaptureResult, logger = console } = {}) {
  const loaded = await loadControlledRuntimeConfig({ stackName, sourceDir, preserveLocalPlacement: true, serverRequested, env },
    { logger, runCaptureResult: runCaptureResultImpl });
  const { config } = loaded;
  const local = { ...loaded, target: null, runtimeTarget: { platform: process.platform, arch: process.arch },
    policy: { server: { mode: 'local' }, daemons: { mode: 'local' }, expo: { mode: 'local' }, commands: { mode: 'local' } },
    syncTargets: config.targets, targetPlans: [] };
  if (loaded.producer || env.HAPPIER_STACK_NO_DEV_TARGETS === '1') return local;
  const retained = config.runtimePlacement.server.mode === 'prefer-target' ? config.runtimePlacement.server.target : null;
  if (!retained && loaded.localPlacementReason) {
    if (loaded.localPlacementReason === 'retained-local-data') {
      logger.warn?.(`[dev-targets] retained local server data keeps ${stackName} local; use explicit move-server before remote placement`);
    }
  }
  const configuredQa = config.runtimePlacement.qa;
  const qa = retained ? { mode: 'prefer-target', targets: [retained], fallback: 'error' }
    : configuredQa.mode === 'local' ? configuredQa
      : { ...configuredQa, targets: configuredQa.targets.filter(name => !excludeTargetNames.includes(name)) };
  if (qa.mode !== 'local' && qa.targets.length === 0) {
    logger.warn?.('[dev-targets] QA targets unavailable; using local runtime placement');
  }
  const selected = qa.mode !== 'local' && qa.targets.length
    ? await selectControlledTarget({ config, qa, retained, env, logger, runCaptureResultImpl }) : null;
  const runtimeTarget = selected?.runtimeTarget ?? local.runtimeTarget;
  const daemonOverride = loaded.daemonExplicitlySet ? config.runtimePlacement.daemon : null;
  if (daemonOverride?.mode === 'local-and-targets') {
    throw new Error('[dev-targets] controlled QA Machine placement requires one named daemon host');
  }
  const daemon = daemonOverride?.mode === 'prefer-target'
    ? loaded.initializedQaDaemonPlacement ?? await selectControlledTarget({ config,
      qa: { mode: 'prefer-target', targets: [daemonOverride.target], fallback: 'error' },
      retained: daemonOverride.target, authorityLabel: 'daemon', env, logger, runCaptureResultImpl }) : null;
  // Runtime workers use this checkout's admitted replica on the selected hosts.
  const syncConfig = selected || daemon
    ? resolveControlledRuntimeSyncConfig(config, sourceDir ?? getRepoDir(TOOLING_REPO_DIR, env))
    : config;
  const target = syncConfig.targets.find(candidate => candidate.name === selected?.target.name) ?? null;
  const daemonTarget = syncConfig.targets.find(candidate => candidate.name === daemon?.target.name) ?? null;
  const policy = { server: target ? { mode: 'prefer-target', target: target.name, fallback: 'error' } : { mode: 'local' },
    daemons: daemonTarget ? { mode: 'prefer-target', target: daemonTarget.name, fallback: 'error' } : { mode: 'local' },
    expo: { mode: 'local' }, commands: { mode: 'local' } };
  const serviceTargets = [target, daemonTarget].filter((candidate, index, all) => candidate && all.findIndex(other => other?.name === candidate.name) === index);
  const plans = resolveDevTargetServicePlans({ targets: serviceTargets, policy, requested: { server: true, daemon: true, expo: false } });
  return { ...loaded, target, runtimeTarget, policy, syncTargets: syncConfig.targets, targetPlans: plans.targets, stackBaseDir,
    daemonTarget, daemonRuntimeTarget: daemon?.runtimeTarget ?? null };
}

async function selectControlledTarget({ config, qa, retained, authorityLabel = 'server',
  selectMostAvailableMemory = qa.mode === 'auto', env, logger, runCaptureResultImpl }) {
  let best = null;
  for (const targetName of qa.targets) {
    try {
      const target = config.targets.find(candidate => candidate.name === targetName);
      if (!target) throw new Error(`QA target ${targetName} is not configured`);
      const { runtimeTarget, availableMemoryKiB } = await probeHost(target, env, runCaptureResultImpl);
      if (!selectMostAvailableMemory) return { target, runtimeTarget };
      if (availableMemoryKiB === null) {
        logger.warn?.(`[dev-targets] QA ${authorityLabel} host ${targetName} does not tell its free memory; trying the next host`);
      } else if (!best || availableMemoryKiB > best.availableMemoryKiB) {
        best = { target, runtimeTarget, availableMemoryKiB };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (retained) throw new Error(`[dev-targets] persisted ${authorityLabel} placement is authoritative and ${retained} is unavailable: ${message}`);
      logger.warn?.(`[dev-targets] QA ${authorityLabel} host skipped: ${message}`);
    }
  }
  if (best) return best;
  logger.warn?.(authorityLabel === 'browser'
    ? '[dev-targets] QA browser hosts unavailable; no controller-local fallback'
    : '[dev-targets] QA targets unavailable; using local runtime placement');
  return null;
}

function requestedPlacement(placement, requested) {
  return requested ? placement : { mode: 'disabled' };
}

export function resolveDevTargetServicePlans({ targets, policy, requested }) {
  const placements = {
    server: requestedPlacement(policy.server, requested.server),
    expo: requestedPlacement(policy.expo, requested.expo),
    daemon: requestedPlacement(policy.daemons, requested.daemon),
  };
  const local = {
    server: placements.server.mode === 'local',
    expo: placements.expo.mode === 'local',
    daemon: placements.daemon.mode === 'local' || placements.daemon.mode === 'local-and-targets',
  };
  const targetPlans = targets.map((target) => ({
    target,
    commands: commandExecutionUsesTarget(policy.commands, target.name),
    services: {
      server: placements.server.mode === 'prefer-target' && placements.server.target === target.name,
      expo: placements.expo.mode === 'prefer-target' && placements.expo.target === target.name,
      daemon:
        (placements.daemon.mode === 'prefer-target' && placements.daemon.target === target.name)
        || (placements.daemon.mode === 'local-and-targets' && placements.daemon.targets.includes(target.name)),
    },
  })).filter((plan) => plan.commands || Object.values(plan.services).some(Boolean));
  return { local, targets: targetPlans };
}

export function resolveServicePlansAfterTargetPreflight({
  configured,
  mutagenAvailable,
  reachableTargets,
}) {
  const unavailableServerPlan = configured.targets.find((plan) => (
    plan.services.server
    && (!mutagenAvailable || !reachableTargets.has(plan.target.name))
  ));
  if (unavailableServerPlan) {
    throw new Error(
      `[dev-targets] persisted server placement is authoritative and ${unavailableServerPlan.target.name} `
      + 'is unavailable during target preflight',
    );
  }
  const local = { ...configured.local };
  const fallbacks = [];
  const targets = configured.targets.map((plan) => {
    const reachable = mutagenAvailable && reachableTargets.has(plan.target.name);
    const services = { ...plan.services };
    const fallbackServices = [];
    if (!reachable) {
      for (const [service, enabled] of Object.entries(services)) {
        if (!enabled || local[service]) continue;
        services[service] = false;
        local[service] = true;
        fallbackServices.push(service);
      }
    }
    if (fallbackServices.length > 0) {
      fallbacks.push({
        target: plan.target.name,
        services: fallbackServices,
        reason: mutagenAvailable ? 'target-unreachable' : 'mutagen-unavailable',
      });
    }
    return { ...plan, services };
  }).filter((plan) => plan.commands || Object.values(plan.services).some(Boolean));
  return { local, targets, fallbacks };
}
