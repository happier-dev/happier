import './utils/env/env.mjs';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseArgs } from './utils/cli/args.mjs';
import { printResult, wantsHelp, wantsJson } from './utils/cli/cli.mjs';
import {
  loadDevTargetsConfig,
  loadDevTargetExecutionConfig,
  normalizeTargetAutoResourceClasses,
  parseDevTargetsConfig,
  resolveDevTargetsConfigPath,
  upgradeDevTargetsConfigToVersion3,
  writeDevTargetsConfigFile,
} from './utils/dev_targets/config.mjs';
import { getForegroundCommandResult, spawnForegroundCommand } from './utils/proc/proc.mjs';
import { describeDevTargetSyncRecovery } from './utils/dev_targets/mutagen_runtime.mjs';

async function configureWorkerPower(target) {
  const { configureDevTargetPower } = await import('./utils/dev_targets/worker_power.mjs');
  const results = await configureDevTargetPower({ target });
  for (const result of results) {
    if (!result.ok) process.stderr.write(`[dev-targets] ${target.name} ${result.role}: sleep configuration failed: ${result.detail}\n`);
  }
  return { name: target.name, results };
}

function splitCommandArguments(argv) {
  const separator = argv.indexOf('--');
  if (separator !== -1) {
    return {
      wrapperArgs: argv.slice(0, separator),
      remoteCommandArgs: argv.slice(separator + 1),
    };
  }
  if (argv[0] !== 'exec') return { wrapperArgs: argv, remoteCommandArgs: [] };

  const spaceValueFlags = new Set(['--stack', '--cwd', '--env']);
  let positionalCount = 0;
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (raw.startsWith('--')) {
      if (!raw.includes('=') && spaceValueFlags.has(raw)) index += 1;
      continue;
    }
    positionalCount += 1;
    if (positionalCount === 3) {
      return {
        wrapperArgs: argv.slice(0, index),
        remoteCommandArgs: argv.slice(index),
      };
    }
  }
  return { wrapperArgs: argv, remoteCommandArgs: [] };
}

function collectPositionals(argv, kv) {
  const positionals = [];
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw.startsWith('--')) {
      positionals.push(raw);
      continue;
    }
    if (!raw.includes('=') && (kv.has(raw) || raw === '--env')) index += 1;
  }
  return positionals;
}

function parseRemoteEnvironment(argv) {
  const environment = {};
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    let assignment = null;
    if (raw === '--env') {
      assignment = argv[index + 1];
      if (assignment == null) {
        throw new Error('[dev-targets] --env requires KEY=VALUE');
      }
      index += 1;
    } else if (raw.startsWith('--env=')) {
      assignment = raw.slice('--env='.length);
    }
    if (assignment == null) continue;
    const separator = assignment.indexOf('=');
    if (separator <= 0) {
      throw new Error('[dev-targets] --env requires KEY=VALUE');
    }
    environment[assignment.slice(0, separator)] = assignment.slice(separator + 1);
  }
  return environment;
}

function requireTarget(targets, rawName, command) {
  const name = String(rawName ?? '').trim().toLowerCase();
  if (!name) throw new Error(`[dev-targets] ${command} requires a target name`);
  const target = targets.find((entry) => entry.name === name);
  if (!target) throw new Error(`[dev-targets] target not found: ${name}`);
  return target;
}

function formatSyncStatus(target, status) {
  const detail = status.lastError || status.error;
  const recovery = describeDevTargetSyncRecovery(status, target.name);
  return `[dev-targets] ${target.name}\t${status.state}${detail ? `\t${detail}` : ''}`
    + (recovery ? `\t${recovery}` : '');
}

function exitCodeForCommandResult(result) {
  if (Number.isInteger(result?.code)) return result.code;
  if (result?.signal === 'SIGINT') return 130;
  if (result?.signal === 'SIGTERM') return 143;
  return 1;
}

function upgradePlacementConfig(config) {
  return upgradeDevTargetsConfigToVersion3(config);
}

function withTargets(config, targets) {
  const upgraded = upgradeDevTargetsConfigToVersion3(config);
  if (upgraded.commandExecution.mode !== 'auto') {
    return parseDevTargetsConfig({ ...upgraded, targets });
  }
  const oldNames = upgraded.targets.map((target) => target.name);
  const selected = new Set(upgraded.commandExecution.targets);
  const followedAllTargets = oldNames.every((name) => selected.has(name));
  const nextNames = targets.map((target) => target.name);
  const nextSelected = followedAllTargets
    ? nextNames
    : upgraded.commandExecution.targets.filter((name) => nextNames.includes(name));
  return parseDevTargetsConfig({
    ...upgraded,
    targets,
    commandExecution: nextSelected.length
      ? { ...upgraded.commandExecution, targets: nextSelected }
      : { mode: 'local' },
  });
}

function findPlacementReferences(config, targetName) {
  if (config.version !== 2 && config.version !== 3) return [];
  const references = [];
  for (const [surface, placement] of Object.entries(config.runtimePlacement)) {
    if (placement.target === targetName || placement.targets?.includes(targetName)) {
      references.push(surface);
    }
  }
  if (config.commandExecution.mode === 'prefer-target' && config.commandExecution.target === targetName) {
    references.push('commands');
  }
  return references;
}

function setPlacement(config, surface, destination, options = {}) {
  const upgraded = upgradePlacementConfig(config);
  const normalizedSurface = String(surface ?? '').trim().toLowerCase();
  const normalizedDestination = String(destination ?? '').trim().toLowerCase();
  if (!['server', 'expo', 'daemon', 'build', 'qa', 'commands'].includes(normalizedSurface)) {
    throw new Error('[dev-targets] placement surface must be server, expo, daemon, build, qa, or commands');
  }
  if (!normalizedDestination) {
    throw new Error('[dev-targets] placement destination must be local or a configured target name');
  }
  if (normalizedSurface === 'commands') {
    const placement = normalizedDestination === 'local'
      ? { mode: 'local' }
      : normalizedDestination === 'auto'
        ? {
            mode: 'auto',
            ...(options.targets ? { targets: options.targets } : {}),
            includeLocal: options.includeLocal === true,
            fallback: options.fallback ?? 'local',
            ...(options.loadProbeTtlMs != null
              ? { loadProbeTtlMs: options.loadProbeTtlMs }
              : {}),
            ...(options.unavailableProbeTtlMs != null
              ? { unavailableProbeTtlMs: options.unavailableProbeTtlMs }
              : {}),
          }
        : { mode: 'prefer-target', target: normalizedDestination, fallback: 'local' };
    return parseDevTargetsConfig({ ...upgraded, commandExecution: placement });
  }
  if (normalizedSurface === 'daemon' && normalizedDestination === 'local-and-targets') {
    if (!options.targets?.length) {
      throw new Error('[dev-targets] daemon local-and-targets placement requires --targets=NAME,...');
    }
    return parseDevTargetsConfig({
      ...upgraded,
      runtimePlacement: {
        ...upgraded.runtimePlacement,
        daemon: { mode: 'local-and-targets', targets: options.targets },
      },
    });
  }
  if (normalizedSurface === 'build') {
    if (!['local', 'prefer-target'].includes(normalizedDestination) || options.targets) {
      throw new Error('[dev-targets] build placement accepts local or prefer-target; configure the worker pool through commands');
    }
    return parseDevTargetsConfig({ ...upgraded, runtimePlacement: {
      ...upgraded.runtimePlacement, build: { mode: normalizedDestination, fallback: options.fallback },
    } });
  }
  if (normalizedSurface === 'qa' && normalizedDestination === 'ordered') {
    if (!options.targets?.length) throw new Error('[dev-targets] ordered qa placement requires --targets=NAME,...');
    return parseDevTargetsConfig({ ...upgraded, runtimePlacement: {
      ...upgraded.runtimePlacement,
      qa: { mode: 'prefer-target', targets: options.targets, fallback: options.fallback ?? 'local' },
    } });
  }
  if (normalizedSurface === 'qa' && normalizedDestination === 'auto') {
    return parseDevTargetsConfig({ ...upgraded, runtimePlacement: {
      ...upgraded.runtimePlacement,
      qa: { mode: 'auto', ...(options.targets ? { targets: options.targets } : {}), fallback: options.fallback ?? 'local' },
    } });
  }
  if (normalizedDestination === 'auto') {
    throw new Error('[dev-targets] automatic least-load placement is supported only for commands');
  }
  const previous = upgraded.runtimePlacement?.[normalizedSurface];
  const placement = normalizedDestination === 'local'
    ? { mode: 'local' }
    : { mode: 'prefer-target', target: normalizedDestination, fallback: 'local',
      // A creation pin that still awaits data names no data authority; re-pinning
      // it before any data exists keeps the new host awaiting data too.
      ...(normalizedSurface === 'server' && previous?.mode === 'prefer-target' && previous.awaitingData === true
        ? { awaitingData: true } : {}) };
  return parseDevTargetsConfig({
    ...upgraded,
    runtimePlacement: {
      ...upgraded.runtimePlacement,
      [normalizedSurface]: placement,
    },
  });
}

function parseTargetNames(raw) {
  if (raw == null) return null;
  const names = String(raw).split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (names.length === 0) throw new Error('[dev-targets] --targets requires a comma-separated target list');
  return [...new Set(names)];
}

function requireCapacityInteger(raw, option) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`[dev-targets] ${option} must be a positive integer`);
  }
  return value;
}

function setTargetCapacity(config, targetName, mode, kv) {
  const target = requireTarget(config.targets, targetName, 'capacity set');
  if (!target.managedRuntime) {
    throw new Error(`[dev-targets] target ${target.name} has no managed runtime`);
  }
  const normalizedMode = String(mode ?? '').trim().toLowerCase();
  if (normalizedMode !== 'shared' && normalizedMode !== 'dedicated') {
    throw new Error('[dev-targets] capacity mode must be shared or dedicated');
  }
  const previous = target.managedRuntime.capacity;
  const readPreset = (name) => {
    const cpuOption = `--${name}-cpus`;
    const memoryOption = `--${name}-memory-gib`;
    const previousPreset = previous?.[name];
    if (!previousPreset && (kv.get(cpuOption) == null || kv.get(memoryOption) == null)) {
      throw new Error(
        `[dev-targets] initial capacity configuration requires ${cpuOption} and ${memoryOption}`,
      );
    }
    return {
      cpus: kv.get(cpuOption) == null
        ? previousPreset.cpus
        : requireCapacityInteger(kv.get(cpuOption), cpuOption),
      memoryGiB: kv.get(memoryOption) == null
        ? previousPreset.memoryGiB
        : requireCapacityInteger(kv.get(memoryOption), memoryOption),
    };
  };
  const candidate = {
    ...target,
    managedRuntime: {
      ...target.managedRuntime,
      capacity: {
        mode: normalizedMode,
        shared: readPreset('shared'),
        dedicated: readPreset('dedicated'),
      },
    },
  };
  const nextConfig = withTargets(
    config,
    config.targets.map((entry) => entry.name === target.name ? candidate : entry),
  );
  return {
    config: nextConfig,
    target: nextConfig.targets.find((entry) => entry.name === target.name),
  };
}

// The CLI writer is where an AUTO command pool gains members, so it refuses a floorless one here.
// A hand-written floorless config still parses and reads as floor 0 until the CLI rewrites it.
function assertCommandPoolDiskFloors(config) {
  if (config.commandExecution?.mode !== 'auto') return;
  for (const name of config.commandExecution.targets) {
    if (config.targets.find((target) => target.name === name)?.hostDiskFloorBytes !== undefined) continue;
    throw new Error(`[dev-targets] HSTACK_AUTO_TARGET_DISK_FLOOR_REQUIRED: commandExecution target ${name} has no hostDiskFloorBytes; set one with: hstack dev-targets disk-floor ${name} BYTES [--stack=NAME]`);
  }
}

async function writeConfig(path, config, repoRoot) {
  assertCommandPoolDiskFloors(config);
  await persistConfig(path, config, repoRoot);
}

async function persistConfig(path, config, repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')) {
  const { writeNativeExecutionProjection } = await import('./utils/dev_targets/native_execution_projection.mjs');
  await writeDevTargetsConfigFile(path, config);
  await writeNativeExecutionProjection({
    configPath: path,
    outputPath: join(dirname(path), 'dev-target-exec-v1.sh'),
    repoRoot,
  });
}

async function main() {
  const requestedArgv = process.argv.slice(2);
  const sshShortcut = requestedArgv[0] === 'ssh';
  const argv = sshShortcut ? ['exec', ...requestedArgv.slice(1), '--tty', '--', 'bash', '-l'] : requestedArgv;
  const { wrapperArgs, remoteCommandArgs } = splitCommandArguments(argv);
  const { flags, kv } = parseArgs(wrapperArgs);
  const json = wantsJson(wrapperArgs, { flags });
  const positionals = collectPositionals(wrapperArgs, kv);
  const command = String(positionals[0] ?? '').trim();
  if (sshShortcut && (positionals.length !== 2 || positionals[1] === 'auto')) throw new Error('[dev-targets] ssh requires one exact target name');
  const stackName =
    String(kv.get('--stack') ?? process.env.HAPPIER_STACK_STACK ?? 'main').trim() || 'main';
  let path = resolveDevTargetsConfigPath({ stackName, env: process.env,
    explicitStack: kv.has('--stack') || flags.has('--stack') });
  const executorRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const commandRepoRoot = kv.get('--repo') ? resolve(kv.get('--repo')) : executorRepoRoot;
  const scopedSyncService = command === 'sync-service' && commandRepoRoot !== executorRepoRoot;

  if (wantsHelp(wrapperArgs, { flags }) || !command) {
    printResult({
      json,
      data: { path, stackName },
      text: [
        '[dev-targets] usage:',
        '  hstack dev-targets path [--stack=NAME]',
        '  hstack dev-targets list [--stack=NAME]',
        '  hstack dev-targets show NAME [--stack=NAME]',
        '  hstack dev-targets doctor [NAME] [--stack=NAME]',
        '  hstack dev-targets status NAME [--stack=NAME]',
        '  hstack dev-targets qa setup NAME --stack=QA_STACK [--json]',
        '  hstack dev-targets browser start SESSION --stack=QA_STACK [--url=QA_UI_URL] [--target=NAME] [--gpu] [--forward-url=LOOPBACK_URL] [--worker-loopback-url=HTTP_LOOPBACK_URL] [--trust-cert=PEM_PATH] [--fake-audio[=WAV_PATH]] [--extension=WORKER_DIR]',
        '    Defaults to the current Stack-info UI endpoint and canonical Home URL; --url selects an explicit diagnostic URL.',
        '    Keeps the lane browser and CDP forward alive; Ctrl+C closes only this session.',
        '  hstack dev-targets browser signin SESSION --stack=QA_STACK --cdp=CDP_HTTP_URL [--target-id=PAGE_ID] [--url=UI_URL] [--home=HOME_URL] [--confirm-home-alias=PREVIOUS_HOME_URL]',
        '    Read the Account secret key from stdin; SESSION labels the operation. Select a recorded target on shared browsers; a sole page is selected automatically.',
        '    --confirm-home-alias explicitly accepts that saved address changing to this Stack Home through the normal confirmation UI.',
        '    Use it only for an intentional Home address change; it cannot override a stale descriptor revision or a profile origin mismatch.',
        '    Sign-in succeeds only when the loaded Account profile comes from this Stack canonical Home origin.',
        '    --gpu requires --target: headed Chromium on a host with an active GPU display, without software rasterization.',
        '    --trust-cert pins the supplied certificate SPKI for this browser lifetime.',
        '    --worker-loopback-url lets one observed browser-host listener bypass reverse SOCKS when the browser uses SSH forwarding.',
        '    --fake-audio uses a synthetic microphone; =WAV_PATH copies controller speech to the worker. Permission is still required.',
        '    --extension loads an unpacked extension from an absolute worker directory in headed Chromium.',
        '  hstack dev-targets capacity show NAME [--stack=NAME]',
        '  hstack dev-targets capacity set NAME shared|dedicated [--shared-cpus=N --shared-memory-gib=N --dedicated-cpus=N --dedicated-memory-gib=N] [--force] [--stack=NAME]',
        '  hstack dev-targets sync NAME [--stack=NAME] [--repo=SOURCE]',
        '  hstack dev-targets sync-service start [--detached] [--stack=NAME] [--repo=ABSOLUTE_SOURCE --targets=NAME,...]',
        '  hstack dev-targets sync-service status [--stack=NAME] [--repo=ABSOLUTE_SOURCE --targets=NAME,...]',
        '  hstack dev-targets sync-service stop [--stack=NAME]',
        '  hstack dev-targets exec NAME|auto [--cwd=PATH] [--env=KEY=VALUE]... [--flush] [--tty] [--stack=NAME] -- COMMAND [ARG...]',
        '  hstack dev-targets ssh NAME [--stack=NAME]',
        '  hstack dev-targets host prepare NAME...|--all-linux [--toolchain] [--create-user=NAME --home=PATH] [--tailscale --tailscale-authkey-stdin] [--lockdown[=tailscale-only|ssh-public]] [--auto-updates] [--grow-root] [--no-sleep] [--passwordless-sudo] [--passwordless-provisioning] [--fleet-ssh] [--disk-tmp] [--inotify] [--stack=NAME]',
        '    --inspect-ssh reads effective sshd policy and journal rejection counts only; --ssh-log-since=TIME selects the observation window.',
        '  hstack dev-targets placement show [--stack=NAME]',
        '  hstack dev-targets placement apply expo TARGET/STACK --rev=SHA [--stack=NAME]',
        '  hstack dev-targets placement retire expo [--stack=NAME]',
        '  hstack dev-targets move-server TARGET [--stack=NAME]',
        '  hstack dev-targets placement set focused-primary TARGET [--stack=NAME]',
        '  hstack dev-targets placement clear focused-primary [--stack=NAME]',
        '  hstack dev-targets placement set server|expo local|TARGET [--stack=NAME]',
        '  hstack dev-targets placement set build local|prefer-target [--stack=NAME]',
        '  hstack dev-targets placement set qa local|TARGET|ordered|auto [--targets=NAME,...] [--fallback=local] [--stack=NAME]',
        '  hstack dev-targets placement set daemon local|TARGET|local-and-targets [--targets=NAME,...] [--stack=NAME]',
        '  hstack dev-targets placement set commands local|TARGET|auto [--repo=ABSOLUTE_SIBLING] [--targets=NAME,...] [--include-local] [--fallback=local|error] [--load-probe-ttl-ms=MS] [--unavailable-probe-ttl-ms=MS] [--stack=NAME]',
        '  hstack dev-targets placement clear --downgrade-v1 [--stack=NAME]',
        '  hstack dev-targets add NAME --host=HOST --user=USER [--managed-lima] [--lima-instance=NAME] [--lima-home=PATH] [--lima-profile=worker-balanced] [--repo-dir=PATH] [--cli-home-dir=PATH] [--stack=NAME]',
        '  hstack dev-targets add NAME --managed-lima --outer-target=NAME [--lima-instance=NAME] [--lima-home=PATH] [--lima-profile=worker-balanced] [--repo-dir=PATH] [--cli-home-dir=PATH] [--stack=NAME]',
        '  hstack dev-targets add NAME --platform=posix|windows --ssh=ALIAS --repo-dir=PATH --cli-home-dir=PATH [--ssh-config-file=PATH] [--lima-instance=NAME --lima-home=PATH --lima-profile=worker-balanced] [--remote-server-port=PORT] [--stack=NAME]',
        '  hstack dev-targets add NAME --managed-wsl --outer-ssh=ALIAS --outer-ssh-config-file=PATH --dedicated-cpus=N --dedicated-memory-gib=N [--wsl-instance=NAME] [--wsl-user=happier] [--shared-cpus=N --shared-memory-gib=N] [--stack=NAME]',
        '  hstack dev-targets remove NAME [--stack=NAME]',
        '  hstack dev-targets disk-floor NAME BYTES [--stack=NAME]',
        '    Sets the free-space floor below which the target admits no command work; every AUTO command pool member needs one.',
        '    add accepts --host-disk-floor-bytes=BYTES; re-adding a target keeps its floor.',
        '    add accepts --auto-resource-classes=CLASS,... to limit AUTO routing. Re-adding keeps the configured classes.',
        '',
        '  hstack dev-targets power no-sleep NAME|auto [--stack=NAME]',
        '',
        'Mutagen is intentionally user-installed and remains available as the normal `mutagen` CLI.',
      ].join('\n'),
    });
    return;
  }

  if (command === 'browser' && positionals[1] === 'signin') {
    const { runQaBrowserSignin, writeQaBrowserSigninResult } = await import('./utils/dev_targets/qa_browser_signin.mjs');
    const result = await runQaBrowserSignin({ sessionName: positionals[2], stackName,
      rootDir: executorRepoRoot, uiUrl: kv.get('--url'), homeUrl: kv.get('--home'), cdpHttpUrl: kv.get('--cdp'), targetId: kv.get('--target-id'), confirmHomeAliasUrl: kv.get('--confirm-home-alias') });
    await writeQaBrowserSigninResult(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (command === 'disk-floor') {
    // Repairs one member at a time, so it skips the writer's whole-pool floor check.
    const name = String(positionals[1] ?? '').trim().toLowerCase();
    const raw = JSON.parse(await readFile(path, 'utf8'));
    const entry = Array.isArray(raw.targets) ? raw.targets.find((target) => String(target?.name ?? '').toLowerCase() === name) : null;
    if (!entry) throw new Error(`[dev-targets] target not found: ${name}`);
    entry.hostDiskFloorBytes = positionals[2] ? Number(positionals[2]) : Number.NaN;
    const config = parseDevTargetsConfig(raw);
    await persistConfig(path, config);
    printResult({ json, data: { path, stackName, target: config.targets.find((target) => target.name === name) },
      text: `[dev-targets] ${name} host disk floor ${entry.hostDiskFloorBytes} bytes for stack ${stackName}` });
    return;
  }

  let loaded = command === 'exec'
    ? await loadDevTargetExecutionConfig({ stackName, env: process.env })
    : await loadDevTargetsConfig({ path, env: process.env, allowMissing: !process.env.HAPPIER_EXEC_CONFIG_PATH });
  if (command === 'exec') path = loaded.path;
  if (commandRepoRoot !== executorRepoRoot && !scopedSyncService) {
    if (!['placement', 'status', 'sync', 'path', 'list', 'show'].includes(command)
      || (command === 'placement' && positionals[1] === 'set' && positionals[2] !== 'commands')) {
      throw new Error('[dev-targets] --repo scopes command placement and mirror inspection/synchronization only');
    }
    const { prepareCommandRepository } = await import('./utils/dev_targets/native_execution_projection.mjs');
    const prepared = await prepareCommandRepository({
      configPath: loaded.path, executorRepoRoot, repoRoot: commandRepoRoot, synchronize: false,
    });
    path = prepared.path;
    loaded = { path, config: prepared.config };
  }
  if (loaded.config.targets.length === 0 && (command === 'move-server'
    || (command === 'placement' && positionals[1] === 'set' && positionals[2] === 'qa'))) {
    const { loadControlledRuntimeConfig } = await import('./utils/dev_targets/service_placement.mjs');
    const inherited = await loadControlledRuntimeConfig({ stackName, env: process.env });
    loaded = { ...loaded, config: inherited.config };
  }
  if (command === 'path') {
    printResult({ json, data: { path, stackName }, text: path });
    return;
  }
  if (command === 'qa' && positionals[1] === 'setup') {
    const { loadControlledRuntimeConfig } = await import('./utils/dev_targets/service_placement.mjs');
    const { provisionQaDevTarget } = await import('./utils/dev_targets/provision.mjs');
    const controlled = await loadControlledRuntimeConfig({ stackName, env: process.env });
    const target = requireTarget(controlled.config.targets, positionals[2], 'qa setup');
    const result = await provisionQaDevTarget({ target, stackName,
      stackBaseDir: controlled.authority.producerStackBaseDir, env: process.env });
    printResult({ json, data: result, text: `[dev-targets] ${target.name} QA dependencies ${result.dependenciesReady ? 'ready' : 'incomplete'}; power ${result.powerReady ? 'ready' : 'requires OS authorization'}` });
    if (!result.dependenciesReady || !result.diskReady || !result.powerReady) process.exitCode = 1;
    return;
  }
  if (command === 'browser' && positionals[1] === 'start') {
    const targetName = String(kv.get('--target') ?? '').trim();
    if (flags.has('--target') && !targetName) throw new Error('[dev-targets] browser --target requires a configured host name');
    const gpu = flags.has('--gpu');
    if (gpu && !targetName) throw new Error('[dev-targets] browser --gpu requires --target with an active GPU display');
    if (flags.has('--trust-cert') && !kv.get('--trust-cert')) {
      throw new Error('[dev-targets] browser --trust-cert requires a certificate path');
    }
    if (flags.has('--worker-loopback-url') && !kv.get('--worker-loopback-url')) {
      throw new Error('[dev-targets] browser --worker-loopback-url requires an HTTP loopback URL');
    }
    if (flags.has('--extension') || kv.get('--extension') === '') {
      throw new Error('[dev-targets] browser --extension requires an absolute worker directory');
    }
    const { readStackEnvObject } = await import('./stack/stack_environment.mjs');
    const { resolveControlledQaBrowserTarget } = await import('./utils/dev_targets/service_placement.mjs');
    const { resolveQaBrowserUrl, runQaBrowserSession } = await import('./utils/dev_targets/qa_browser.mjs');
    const { env: stackEnv } = await readStackEnvObject(stackName);
    const browserEnv = { ...process.env, ...stackEnv };
    const controlled = await resolveControlledQaBrowserTarget({ stackName, targetName, env: browserEnv });
    const target = controlled.target;
    const explicitUrl = String(kv.get('--url') ?? '').trim();
    const extraUrls = kv.get('--forward-url') ? [kv.get('--forward-url')] : [];
    const url = resolveQaBrowserUrl(explicitUrl, extraUrls,
      explicitUrl ? null : await (await import('./stack/stack_info_snapshot.mjs')).readStackInfoSnapshot({ rootDir: executorRepoRoot, stackName }));
    await runQaBrowserSession({ target, stackName, stackBaseDir: controlled.authority.producerStackBaseDir,
      sessionName: positionals[2], url, extraUrls,
      workerLoopbackUrl: kv.get('--worker-loopback-url'),
      extensionPath: kv.get('--extension'),
      trustCertPath: kv.get('--trust-cert'), fakeAudio: kv.has('--fake-audio') ? kv.get('--fake-audio') : flags.has('--fake-audio'), gpu, env: browserEnv });
    return;
  }
  if (command === 'list') {
    printResult({
      json,
      data: { path, stackName, targets: loaded.config.targets },
      text: loaded.config.targets.length
        ? loaded.config.targets
            .map((target) => `${target.name}\t${target.platform}\t${target.ssh}:${target.repoDir}`)
            .join('\n')
        : '[dev-targets] no targets configured',
    });
    return;
  }
  if (command === 'move-server') {
    const target = requireTarget(loaded.config.targets, positionals[1], command);
    const { loadControlledRuntimeConfig } = await import('./utils/dev_targets/service_placement.mjs');
    const { moveRetainedServerData } = await import('./utils/dev_targets/retained_server_data.mjs');
    const { authority } = await loadControlledRuntimeConfig({ stackName, env: process.env });
    const result = await moveRetainedServerData({
      target, stackName, stackBaseDir: dirname(loaded.path), config: loaded.config, env: process.env,
      syncStackBaseDir: authority.producerStackBaseDir,
      persistPlacement: async () => {
        const current = await loadDevTargetsConfig({ stackName, path, env: process.env });
        if (current.config.runtimePlacement?.server?.mode === 'prefer-target') {
          throw new Error('[dev-targets] server placement changed during handoff; copied source retained and placement was not replaced');
        }
        const targetConfig = current.config.targets.length
          ? current.config
          : { ...current.config, targets: loaded.config.targets };
        const currentTarget = targetConfig.targets.find(entry => entry.name === target.name);
        if (['platform', 'ssh', 'sshConfigFile', 'repoDir', 'cliHomeDir'].some(key => currentTarget?.[key] !== target[key])) {
          throw new Error('[dev-targets] target changed during handoff; copied source retained and placement was not replaced');
        }
        let config = setPlacement(targetConfig, 'server', target.name);
        config = setPlacement(config, 'daemon', target.name);
        config = setPlacement(config, 'qa', target.name);
        await writeConfig(path, config);
      },
    });
    printResult({ json, data: { path, stackName, ...result }, text: result.moved
      ? `[dev-targets] ${stackName} retained server data verified on ${target.name}; source kept at ${result.sourceDir}`
      : `[dev-targets] ${stackName} retained server data already belongs to ${target.name}; placement unchanged` });
    return;
  }
  if (command === 'show') {
    const name = String(positionals[1] ?? '').trim().toLowerCase();
    if (!name) throw new Error('[dev-targets] show requires a target name');
    const target = loaded.config.targets.find((entry) => entry.name === name);
    if (!target) throw new Error(`[dev-targets] target not found: ${name}`);
    printResult({
      json,
      data: { path, stackName, target },
      text: [
        `${target.name}\t${target.platform}`,
        `ssh\t${target.ssh}`,
        ...(target.sshConfigFile ? [`ssh config\t${target.sshConfigFile}`] : []),
        ...(target.limaInstance ? [`Lima\t${target.limaHome}:${target.limaInstance}`] : []),
        ...(target.managedRuntime
          ? [`managed ${target.managedRuntime.kind}\t${target.managedRuntime.host.kind}:${target.managedRuntime.instance}`]
          : []),
        `repo\t${target.repoDir}`,
        `CLI home\t${target.cliHomeDir}`,
        ...(target.remotePath?.length
          ? [`remote PATH\t${target.remotePath.join(target.platform === 'windows' ? ';' : ':')}`]
          : []),
        ...(target.remoteServerPort ? [`remote server port\t${target.remoteServerPort}`] : []),
      ].join('\n'),
    });
    return;
  }
  if (command === 'doctor') {
    const requestedName = String(positionals[1] ?? '').trim().toLowerCase();
    const targets = requestedName
      ? loaded.config.targets.filter((target) => target.name === requestedName)
      : loaded.config.targets;
    if (requestedName && targets.length === 0) {
      throw new Error(`[dev-targets] target not found: ${requestedName}`);
    }
    const { runDevTargetsDoctor } = await import('./utils/dev_targets/doctor.mjs');
    const { inspectDevTargetSync } = await import('./utils/dev_targets/executor.mjs');
    const toolDiagnosis = await runDevTargetsDoctor({ targets, stackBaseDir: dirname(path), env: process.env });
    const diagnosedTargets = await Promise.all(toolDiagnosis.targets.map(async (observed, index) => {
      const synchronization = await inspectDevTargetSync({
        target: targets[index], stackBaseDir: dirname(loaded.path), sourceDir: commandRepoRoot, env: process.env,
      });
      return {
        ...observed,
        synchronization,
        ok: observed.ok && ['ready', 'needs-flush'].includes(synchronization.state),
      };
    }));
    const diagnosis = {
      ...toolDiagnosis,
      targets: diagnosedTargets,
      ok: toolDiagnosis.ok && diagnosedTargets.every(target => target.ok),
    };
    printResult({
      json,
      data: { path, stackName, ...diagnosis },
      text: [
        `[dev-targets] Mutagen\t${diagnosis.mutagen.ok ? 'ok' : 'failed'}`,
        ...diagnosis.targets.map(
          (target) => `[dev-targets] ${target.name}\t${target.ok ? 'ok' : 'failed'}\tsync ${target.synchronization.state}`,
        ),
        ...(diagnosis.targets.length === 0 ? ['[dev-targets] no targets configured'] : []),
      ].join('\n'),
    });
    if (!diagnosis.ok) process.exitCode = 1;
    return;
  }
  if (command === 'status') {
    const target = requireTarget(loaded.config.targets, positionals[1], command);
    const { inspectDevTargetSync, inspectDevTargetAdmission } = await import('./utils/dev_targets/executor.mjs');
    const { doctorManagedDevTargetRuntime } = await import('./utils/dev_targets/managed_runtime.mjs');
    const { inspectDevTargetPower } = await import('./utils/dev_targets/worker_power.mjs');
    const [status, managedRuntime, admission, powerPolicy] = await Promise.all([
      inspectDevTargetSync({
        target,
        stackBaseDir: dirname(loaded.path),
        sourceDir: commandRepoRoot,
        env: process.env,
      }),
      target.managedRuntime
        ? doctorManagedDevTargetRuntime({ target, env: process.env })
        : null,
      inspectDevTargetAdmission({ target, env: process.env }),
      inspectDevTargetPower({ target, env: process.env }),
    ]);
    printResult({
      json,
      data: {
        path,
        stackName,
        target,
        status,
        admission,
        powerPolicy,
        ...(managedRuntime ? { managedRuntime } : {}),
      },
      text: [
        formatSyncStatus(target, status),
        `[dev-targets] ${target.name} admission\t${admission.state}${admission.state === 'observed' ? '\t' + `${admission.activeCount} active, ${admission.waitingCount} waiting; ${admission.unreservedMemoryKiB} KiB unreserved` : admission.error ? '\t' + admission.error : ''}`,
        ...(admission.disk ? [`[dev-targets] ${target.name} disk\t${admission.disk.state}\t${admission.disk.state === 'observed' ? `${admission.disk.reason}; ${admission.disk.commandClass}; ${admission.disk.filesystems.map(fs => `free=${fs.availableBytes}/${fs.totalBytes}`).join('; ')}` : admission.disk.error}`] : []),
        ...(admission.maintenance ? [`[dev-targets] ${target.name} maintenance\t${admission.maintenance.state}${admission.maintenance.finishedAt ? `\t${admission.maintenance.finishedAt}` : ''}${admission.maintenance.failures?.length ? `\t${admission.maintenance.failures.join('; ')}` : admission.maintenance.error ? `\t${admission.maintenance.error}` : ''}`] : []),
        ...powerPolicy.results.map(result => `[dev-targets] ${target.name} ${result.role} power\t${result.ok ? 'ok' : 'failed'}${result.detail ? '\t' + result.detail : ''}`),
        ...(managedRuntime
          ? [`[dev-targets] ${target.name} managed ${target.managedRuntime.kind}\t${managedRuntime.status}\t${managedRuntime.ok ? 'ok' : 'failed'}`]
          : []),
      ].join('\n'),
    });
    if (!['ready', 'needs-flush'].includes(status.state) || managedRuntime?.ok === false || !powerPolicy.ok) process.exitCode = 1;
    return;
  }
  if (command === 'capacity') {
    const action = String(positionals[1] ?? 'show').trim().toLowerCase();
    if (action === 'show') {
      const target = requireTarget(loaded.config.targets, positionals[2], 'capacity show');
      if (!target.managedRuntime) {
        throw new Error(`[dev-targets] target ${target.name} has no managed runtime`);
      }
      printResult({
        json,
        data: {
          path,
          stackName,
          target,
          capacity: target.managedRuntime.capacity ?? null,
        },
        text: target.managedRuntime.capacity
          ? JSON.stringify(target.managedRuntime.capacity, null, 2)
          : `[dev-targets] ${target.name} uses profile-owned capacity (${target.managedRuntime.profile})`,
      });
      return;
    }
    if (action === 'set') {
      const desired = setTargetCapacity(
        loaded.config,
        positionals[2],
        positionals[3],
        kv,
      );
      const force = flags.has('--force');
      const { applyManagedDevTargetCapacity } = await import('./utils/dev_targets/managed_runtime.mjs');
      if (force) await writeConfig(path, desired.config);
      const applied = await applyManagedDevTargetCapacity({
        target: desired.target,
        force,
        env: process.env,
      });
      if (!force) await writeConfig(path, desired.config);
      printResult({
        json,
        data: { path, stackName, target: desired.target, applied },
        text: [
          `[dev-targets] ${desired.target.name} capacity mode: ${desired.target.managedRuntime.capacity.mode}`,
          applied.changed
            ? '[dev-targets] managed worker reconciled and capacity applied'
            : '[dev-targets] managed worker already matched the selected capacity',
        ].join('\n'),
      });
      return;
    }
    throw new Error(`[dev-targets] unknown capacity action: ${action}`);
  }
  if (command === 'sync') {
    const target = requireTarget(loaded.config.targets, positionals[1], command);
    const { syncDevTarget } = await import('./utils/dev_targets/executor.mjs');
    const sync = await syncDevTarget({
      target,
      stackName,
      stackBaseDir: dirname(loaded.path),
      sourceDir: kv.has('--repo') ? commandRepoRoot : undefined,
      env: process.env,
    });
    printResult({
      json,
      data: { path, stackName, target, sync },
      text: `[dev-targets] ${target.name}\tsynchronized`,
    });
    return;
  }
  if (command === 'sync-service') {
    const { inspectDevTargetSyncService, startDevTargetSyncService, stopDevTargetSyncService, waitForDevTargetSyncMonitor } = await import('./utils/dev_targets/sync_service.mjs');
    const action = String(positionals[1] ?? 'status').trim().toLowerCase();
    let stackBaseDir = dirname(loaded.path);
    let config = loaded.config;
    let env = process.env;
    if (scopedSyncService) {
      if (!kv.has('--stack') || !isAbsolute(kv.get('--repo')) || !['start', 'status'].includes(action)) {
        throw new Error('[dev-targets] scoped sync-service start or status requires --stack=NAME and --repo=ABSOLUTE_SOURCE');
      }
      const { readStackEnvObject } = await import('./stack/stack_environment.mjs');
      const { loadControlledRuntimeConfig, resolveControlledRuntimeSyncConfig } = await import('./utils/dev_targets/service_placement.mjs');
      env = { ...env, ...(await readStackEnvObject(stackName)).env };
      const controlled = await loadControlledRuntimeConfig({ stackName, sourceDir: commandRepoRoot,
        initializeQaDaemonPlacement: false, env });
      stackBaseDir = controlled.authority.producerStackBaseDir;
      config = resolveControlledRuntimeSyncConfig(controlled.config, commandRepoRoot);
    }
    const targetNames = parseTargetNames(kv.get('--targets'));
    const targets = targetNames?.map(name => requireTarget(config.targets, name, 'sync-service')) ?? config.targets;
    if (action === 'start') {
      if (json && !flags.has('--detached')) {
        throw new Error('[dev-targets] foreground sync monitoring streams logs and does not support --json; use --detached --json');
      }
      const result = await startDevTargetSyncService({
        stackBaseDir,
        sourceDir: commandRepoRoot,
        targets,
        ...(scopedSyncService ? { config } : {}),
        detached: flags.has('--detached'),
        env,
      });
      const summary = result.statuses
        .map(({ target, status }) => `[dev-targets] ${target}\t${status.state}`)
        .join('\n');
      printResult({
        json,
        data: {
          path,
          stackName,
          detached: flags.has('--detached'),
          statuses: result.statuses,
        },
        text: [
          `[dev-targets] independent synchronization active for stack ${stackName}`,
          summary,
          ...(result.monitor ? ['[dev-targets] monitoring live Mutagen activity; Ctrl+C detaches without pausing synchronization'] : []),
        ].filter(Boolean).join('\n'),
      });
      if (result.monitor) {
        const completion = await waitForDevTargetSyncMonitor(result.monitor);
        process.exitCode = completion?.code ?? (completion?.signal === 'SIGINT' ? 130 : 1);
      }
      return;
    }
    if (action === 'status') {
      const result = await inspectDevTargetSyncService({
        stackBaseDir,
        ...(scopedSyncService ? { sourceDir: commandRepoRoot } : {}),
        targets,
        env,
      });
      printResult({
        json,
        data: { path, stackName, ...result },
        text: [
          `[dev-targets] independent synchronization\t${result.independent ? 'active' : 'inactive'}`,
          `[dev-targets] synchronization readiness\t${result.state}`,
          `[dev-targets] startup preparation history\t${result.preparation?.state ?? 'unknown'}`,
          ...Object.entries(result.preparation?.targets ?? {}).map(([target, preparation]) => (
            `[dev-targets] ${target} startup preparation history\t${preparation.state}`
              + (preparation.error ? `\t${preparation.error}` : '')
          )),
          ...result.statuses.map(({ target, status }) => formatSyncStatus({ name: target }, status)),
        ].join('\n'),
      });
      if (result.state !== 'ready') {
        process.exitCode = 1;
      }
      return;
    }
    if (action === 'stop') {
      const result = await stopDevTargetSyncService({ stackBaseDir, env: process.env });
      printResult({
        json,
        data: { path, stackName, ...result },
        text: result.released
          ? `[dev-targets] paused routing-owned synchronization for stack ${stackName}; consumers remain borrowers`
          : `[dev-targets] independent synchronization is not active for stack ${stackName}`,
      });
      return;
    }
    throw new Error(`[dev-targets] unknown sync-service action: ${action}`);
  }
  if (command === 'exec') {
    if (json) {
      throw new Error('[dev-targets] exec streams command output and does not support wrapper --json; place child --json after --');
    }
    const requestedTarget = String(positionals[1] ?? '').trim().toLowerCase();
    if (!requestedTarget) throw new Error('[dev-targets] exec requires a target name or auto');
    if (remoteCommandArgs.length === 0) {
      throw new Error('[dev-targets] exec requires COMMAND [ARG...] (normally after --)');
    }
    let result;
    const target = requestedTarget === 'auto' ? null : requireTarget(loaded.config.targets, requestedTarget, command);
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    if (!target || (process.platform !== 'win32' && target.platform !== 'windows')) {
      if (!target && (flags.has('--flush') || flags.has('--tty') || wrapperArgs.some((arg) => arg === '--env' || arg.startsWith('--env=')))) {
        throw new Error('[dev-targets] auto execution does not accept --flush, --tty, or --env; choose an exact target for those controls');
      }
      const launcher = resolve(repoRoot, 'apps', 'stack', 'bin', 'hstack-exec-exact');
      const launcherArgs = target ? [
        '--allow-target', `--target=${target.name}`,
        ...(flags.has('--tty') ? ['--tty'] : []),
        `--cwd=${kv.get('--cwd') ?? '.'}`,
        ...Object.entries(parseRemoteEnvironment(wrapperArgs)).map(([key, value]) => `--env=${key}=${value}`),
      ] : [];
      // The native owner performs the one mandatory synchronization barrier;
      // the legacy --flush spelling does not add a second flush here.
      const child = spawnForegroundCommand(launcher, [...launcherArgs, '--', ...remoteCommandArgs], {
        cwd: target ? repoRoot : resolve(repoRoot, kv.get('--cwd') ?? '.'),
        env: { ...process.env, HAPPIER_EXEC_CONFIG_PATH: loaded.path },
        stdio: 'inherit',
        ownedProcessGroup: true,
      });
      result = await new Promise((resolveResult) => {
        child.once('error', (error) => resolveResult({ code: 1, error }));
        child.once('close', (status, signal) => {
          const commandResult = getForegroundCommandResult(child, status, signal);
          resolveResult({ code: commandResult.status, signal: commandResult.signal });
        });
      });
    } else {
      // Windows origins and targets require the cross-platform SSH adapter;
      // POSIX-origin command routing uses the native execution owner above.
      const { runDevTargetCommand } = await import('./utils/dev_targets/executor.mjs');
      result = await runDevTargetCommand({
        target,
        stackBaseDir: dirname(loaded.path),
        sourceDir: repoRoot,
        commandArgs: remoteCommandArgs,
        cwd: kv.get('--cwd') ?? '.',
        environment: parseRemoteEnvironment(wrapperArgs),
        ...(flags.has('--flush') ? { flush: true } : {}),
        tty: flags.has('--tty'),
        env: process.env,
      });
    }
    process.exitCode = exitCodeForCommandResult(result);
    return;
  }
  if (command === 'host') {
    if (positionals[1] !== 'prepare') throw new Error('[dev-targets] host requires prepare');
    for (const flag of ['--create-user', '--home']) {
      if (flags.has(flag) || kv.get(flag) === '') throw new Error(`[dev-targets] ${flag} requires a value`);
    }
    const names = positionals.slice(2);
    const allLinux = flags.has('--all-linux');
    if ((allLinux && names.length) || (!allLinux && !names.length)) throw new Error('[dev-targets] host prepare requires NAME... or --all-linux');
    const targets = allLinux ? loaded.config.targets.filter(target => target.platform === 'posix')
      : [...new Set(names.map(name => name.toLowerCase()))].map(name => requireTarget(loaded.config.targets, name, 'host prepare'));
    if (!targets.length) throw new Error('[dev-targets] no Linux worker candidates configured');
    if (targets.some(target => target.platform !== 'posix')) throw new Error('[dev-targets] host prepare supports Linux workers only');
    if (flags.has('--tailscale-authkey-stdin') && targets.length !== 1) throw new Error('[dev-targets] auth-key stdin requires exactly one target');
    // Password entry belongs to the owner terminal; process one worker at a time.
    const { prepareDevTargetHost } = await import('./utils/dev_targets/provision.mjs');
    for (const target of targets) {
      process.stderr.write(`[dev-targets] preparing ${target.name}; enter its sudo password if prompted\n`);
      const prepared = await prepareDevTargetHost({ target, allLinux, growRoot: flags.has('--grow-root'), noSleep: flags.has('--no-sleep'),
        inspectSsh: flags.has('--inspect-ssh'), sshLogSince: kv.get('--ssh-log-since') ?? '1 hour ago',
        passwordlessSudo: flags.has('--passwordless-sudo'), passwordlessProvisioning: flags.has('--passwordless-provisioning'),
        fleetSsh: flags.has('--fleet-ssh'), diskTmp: flags.has('--disk-tmp'), inotify: flags.has('--inotify'),
        toolchain: flags.has('--toolchain'), createUser: kv.get('--create-user') ?? null, home: kv.get('--home') ?? null,
        tailscale: flags.has('--tailscale'), tailscaleAuthkeyStdin: flags.has('--tailscale-authkey-stdin'),
        lockdown: kv.has('--lockdown') ? kv.get('--lockdown') : flags.has('--lockdown') ? 'tailscale-only' : null,
        autoUpdates: flags.has('--auto-updates') });
      if (prepared !== target) {
        const current = await loadDevTargetsConfig({ path, env: process.env });
        await writeConfig(path, withTargets(current.config, current.config.targets.map(entry => entry.name === target.name ? prepared : entry)));
      }
    }
    printResult({ json, data: { targets: targets.map(target => target.name) }, text: '[dev-targets] host preparation finished' });
    return;
  }
  if (command === 'power') {
    if (positionals[1] !== 'no-sleep') throw new Error('[dev-targets] power requires no-sleep NAME|auto');
    const requested = positionals[2];
    const targets = requested === 'auto'
      ? (loaded.config.commandExecution?.targets ?? []).map((name) => requireTarget(loaded.config.targets, name, 'power'))
      : [requireTarget(loaded.config.targets, requested, 'power')];
    const results = await Promise.all(targets.map(configureWorkerPower));
    printResult({ json, data: { results }, text: results.map((entry) => `[dev-targets] ${entry.name} sleep: ${entry.results.every((result) => result.ok) ? 'disabled' : 'incomplete'}`).join('\n') });
    if (results.some((entry) => entry.results.some((result) => !result.ok))) process.exitCode = 1;
    return;
  }
  if (command === 'placement') {
    const action = String(positionals[1] ?? 'show').trim().toLowerCase();
    if (action === 'show') {
      printResult({
        json,
        data: { path, stackName, config: loaded.config },
        text: JSON.stringify(loaded.config, null, 2),
      });
      return;
    }
    if (positionals[2] === 'focused-primary' && (action === 'set' || action === 'clear')) {
      const name = action === 'set' ? String(positionals[3] ?? '').trim().toLowerCase() : undefined;
      if (action === 'set' && (!name || !loaded.config.targets.some(target => target.name === name
        && target.platform === 'posix' && loaded.config.commandExecution?.mode === 'auto'
        && loaded.config.commandExecution.targets.includes(name)))) {
        throw new Error('[dev-targets] focused primary must be a POSIX target in the AUTO command pool');
      }
      const targets = loaded.config.targets.map(({ focusedPrimary, ...target }) =>
        target.name === name ? { ...target, focusedPrimary: true } : target);
      const config = parseDevTargetsConfig({ ...loaded.config, targets });
      await writeConfig(path, config);
      printResult({ json, data: { path, stackName, config },
        text: `[dev-targets] focused primary ${name ?? 'cleared'} for stack ${stackName}` });
      return;
    }
    if (action === 'set') {
      const options = {
        targets: parseTargetNames(kv.get('--targets')),
        includeLocal: flags.has('--include-local'),
        fallback: kv.get('--fallback'),
        loadProbeTtlMs: kv.get('--load-probe-ttl-ms'),
        unavailableProbeTtlMs: kv.get('--unavailable-probe-ttl-ms'),
      };
      let config = setPlacement(loaded.config, positionals[2], positionals[3], options);
      if (positionals[2] === 'commands' && config.commandExecution?.mode === 'auto') {
        await Promise.all(config.commandExecution.targets.map((name) => configureWorkerPower(requireTarget(config.targets, name, 'placement'))));
        // Host preparation/enrollment can finish during the external power
        // checks. Apply only this placement choice to the latest registry.
        const current = await loadDevTargetsConfig({ stackName, path, env: process.env });
        config = setPlacement(current.config, positionals[2], positionals[3], options);
      }
      await writeConfig(path, {
        ...config,
        ...(commandRepoRoot !== executorRepoRoot ? { commandExecutionExplicit: true } : {}),
      }, commandRepoRoot);
      printResult({
        json,
        data: { path, stackName, config },
        text: `[dev-targets] updated placement for stack ${stackName}\n${JSON.stringify(config, null, 2)}`,
      });
      return;
    }
    if (action === 'apply' || action === 'retire') {
      if (positionals[2] !== 'expo') throw new Error('[dev-targets] live placement control supports Expo only');
      const { requestExpoPlacement } = await import('./utils/dev/expo_placement_control.mjs');
      try {
        const data = await requestExpoPlacement({
          stackName, action, from: positionals[3], revision: kv.get('--rev'),
        });
        printResult({ json, data, text: `[dev-targets] ${stackName} Expo placement: ${data.placement}${data.port ? ` on port ${data.port}` : ''}` });
      } catch (error) {
        if (!json) throw error;
        printResult({ json, data: { code: error.code, error: error.message } });
        process.exitCode = 1;
      }
      return;
    }
    if (action === 'clear') {
      if (!flags.has('--downgrade-v1')) {
        throw new Error('[dev-targets] placement clear requires --downgrade-v1');
      }
      const config = parseDevTargetsConfig({ version: 1, targets: loaded.config.targets });
      await writeConfig(path, config);
      printResult({
        json,
        data: { path, stackName, config },
        text: `[dev-targets] cleared placement and restored version 1 behavior for stack ${stackName}`,
      });
      return;
    }
    throw new Error(`[dev-targets] unknown placement action: ${action}`);
  }
  if (command === 'add') {
    const name = String(positionals[1] ?? '').trim();
    if (!name) throw new Error('[dev-targets] add requires a target name');
    if (flags.has('--auto-resource-classes')) {
      throw new Error('[dev-targets] --auto-resource-classes requires a comma-separated class list');
    }
    const requestedClasses = kv.get('--auto-resource-classes')?.split(',').map(resourceClass => resourceClass.trim());
    const explicitClasses = normalizeTargetAutoResourceClasses(requestedClasses, name.toLowerCase());
    const host = kv.get('--host');
    const outerTargetName = String(kv.get('--outer-target') ?? '').trim().toLowerCase();
    let candidate;
    if (flags.has('--managed-wsl')) {
      if (host || flags.has('--managed-lima') || kv.get('--ssh') || kv.get('--ssh-config-file')) {
        throw new Error('[dev-targets] managed WSL requires outer Windows SSH configuration without other provisioning modes');
      }
      if (outerTargetName && (kv.get('--outer-ssh') || kv.get('--outer-ssh-config-file'))) {
        throw new Error('[dev-targets] use either --outer-target or direct outer SSH configuration');
      }
      const outerTarget = outerTargetName
        ? loaded.config.targets.find((entry) => entry.name === outerTargetName)
        : { platform: 'windows', ssh: kv.get('--outer-ssh'), sshConfigFile: kv.get('--outer-ssh-config-file') };
      const cpus = requireCapacityInteger(kv.get('--dedicated-cpus'), '--dedicated-cpus');
      const memoryGiB = requireCapacityInteger(kv.get('--dedicated-memory-gib'), '--dedicated-memory-gib');
      const { provisionManagedWslDevTarget } = await import('./utils/dev_targets/managed_wsl.mjs');
      candidate = await provisionManagedWslDevTarget({
        name: name.toLowerCase(), outerTarget, stackBaseDir: dirname(path),
        instance: kv.get('--wsl-instance') ?? `HappierWorker-${name.toLowerCase()}`,
        user: kv.get('--wsl-user') ?? 'happier',
        capacity: {
          mode: 'dedicated',
          shared: {
            cpus: requireCapacityInteger(kv.get('--shared-cpus') ?? cpus, '--shared-cpus'),
            memoryGiB: requireCapacityInteger(kv.get('--shared-memory-gib') ?? memoryGiB, '--shared-memory-gib'),
          },
          dedicated: { cpus, memoryGiB },
        },
        repoDir: kv.get('--repo-dir') ?? null, cliHomeDir: kv.get('--cli-home-dir') ?? null,
        env: process.env,
      });
    } else if (host || outerTargetName) {
      if (host && outerTargetName) {
        throw new Error('[dev-targets] --host and --outer-target are mutually exclusive');
      }
      if (kv.get('--ssh') || kv.get('--ssh-config-file')) {
        throw new Error('[dev-targets] managed provisioning cannot be combined with manual SSH flags');
      }
      const requestedPlatform = String(kv.get('--platform') ?? 'posix').trim().toLowerCase();
      if (requestedPlatform !== 'posix') {
        throw new Error('[dev-targets] one-command --host provisioning currently supports POSIX targets only');
      }
      if (flags.has('--managed-lima')) {
        const outerTarget = outerTargetName
          ? loaded.config.targets.find((target) => target.name === outerTargetName)
          : null;
        if (outerTargetName && !outerTarget) {
          throw new Error(`[dev-targets] outer target not found: ${outerTargetName}`);
        }
        if (outerTarget?.managedRuntime) {
          throw new Error('[dev-targets] --outer-target must name the outer Mac, not another managed guest');
        }
        const guestProvisionScriptSource = await readFile(
          new URL('./provision/linux-ubuntu-provision.sh', import.meta.url),
          'utf8',
        );
        const guestPressureScriptSource = await readFile(
          new URL('./provision/linux-guest-pressure.sh', import.meta.url),
          'utf8',
        );
        const { provisionManagedLimaDevTarget } = await import('./utils/dev_targets/managed_worker.mjs');
        candidate = await provisionManagedLimaDevTarget({
          name,
          host,
          user: kv.get('--user'),
          outerTarget,
          stackBaseDir: dirname(path),
          instance: kv.get('--lima-instance') ?? `happier-worker-${String(name).toLowerCase()}`,
          profile: kv.get('--lima-profile') ?? 'worker-balanced',
          limaHome: kv.get('--lima-home') ?? null,
          repoDir: kv.get('--repo-dir') ?? null,
          cliHomeDir: kv.get('--cli-home-dir') ?? null,
          allowInstall: !flags.has('--no-install'),
          env: process.env,
        }, { guestProvisionScriptSource, guestPressureScriptSource });
      } else {
        if (outerTargetName) {
          throw new Error('[dev-targets] --outer-target requires --managed-lima');
        }
        if (kv.get('--lima-instance') || kv.get('--lima-home') || kv.get('--lima-profile')) {
          throw new Error('[dev-targets] Lima flags require --managed-lima when provisioning with --host');
        }
        const { provisionPosixDevTarget } = await import('./utils/dev_targets/provision.mjs');
        candidate = await provisionPosixDevTarget({
          name,
          host,
          user: kv.get('--user'),
          stackBaseDir: dirname(path),
          repoDir: kv.get('--repo-dir') ?? null,
          cliHomeDir: kv.get('--cli-home-dir') ?? null,
          requireToolchain: false,
          env: process.env,
        });
      }
      if (kv.get('--remote-server-port') != null) {
        candidate.remoteServerPort = kv.get('--remote-server-port');
      }
    } else {
      const limaInstance = kv.get('--lima-instance') ?? null;
      const limaHome = kv.get('--lima-home') ?? null;
      if (Boolean(limaInstance) !== Boolean(limaHome)) {
        throw new Error('[dev-targets] --lima-instance and --lima-home must be configured together');
      }
      candidate = {
        name,
        platform: kv.get('--platform'),
        ssh: kv.get('--ssh'),
        sshConfigFile: kv.get('--ssh-config-file') ?? null,
        ...(limaInstance
          ? {
              managedRuntime: {
                kind: 'lima',
                host: { kind: 'local' },
                instance: limaInstance,
                limaHome,
                profile: kv.get('--lima-profile') ?? 'worker-balanced',
              },
            }
          : {}),
        repoDir: kv.get('--repo-dir'),
        cliHomeDir: kv.get('--cli-home-dir'),
        remoteServerPort: kv.get('--remote-server-port') ?? null,
      };
    }
    loaded = await loadDevTargetsConfig({ stackName, path, env: process.env, allowMissing: true });
    const remaining = loaded.config.targets.filter(
      (target) => target.name.toLowerCase() !== name.toLowerCase(),
    );
    const previousTarget = loaded.config.targets.find((target) => target.name === name.toLowerCase());
    const floorOption = kv.get('--host-disk-floor-bytes');
    const hostDiskFloorBytes = floorOption != null
      ? (floorOption ? Number(floorOption) : Number.NaN)
      : previousTarget?.hostDiskFloorBytes;
    const autoResourceClasses = explicitClasses ?? previousTarget?.autoResourceClasses;
    if (hostDiskFloorBytes !== undefined) candidate = { ...candidate, hostDiskFloorBytes };
    if (previousTarget?.focusedPrimary) candidate = { ...candidate, focusedPrimary: true };
    if (previousTarget?.focusedSlots) candidate = { ...candidate, focusedSlots: previousTarget.focusedSlots };
    if (autoResourceClasses !== undefined) candidate = { ...candidate, autoResourceClasses };
    const config = withTargets(loaded.config, [...remaining, candidate]);
    await writeConfig(path, config);
    const target = config.targets.find((entry) => entry.name === name.toLowerCase());
    if (candidate.toolchainReady === false) {
      process.stderr.write(`[dev-targets] SSH enrollment is ready; next run: hstack dev-targets host prepare ${target.name} --toolchain --stack=${stackName}\n`);
    }
    if (target.managedRuntime) await configureWorkerPower(target);
    printResult({
      json,
      data: { path, stackName, target },
      text: `[dev-targets] configured ${target.name} for stack ${stackName}\n[dev-targets] ${path}`,
    });
    return;
  }
  if (command === 'remove' || command === 'rm') {
    const name = String(positionals[1] ?? '').trim().toLowerCase();
    if (!name) throw new Error('[dev-targets] remove requires a target name');
    const targets = loaded.config.targets.filter((target) => target.name !== name);
    const removed = targets.length !== loaded.config.targets.length;
    const references = removed ? findPlacementReferences(loaded.config, name) : [];
    if (references.length) {
      throw new Error(
        `[dev-targets] target ${name} is referenced by placement: ${references.join(', ')}; set those surfaces to local first`,
      );
    }
    const config = withTargets(loaded.config, targets);
    await writeConfig(path, config);
    printResult({
      json,
      data: { path, stackName, removed, name, config },
      text: removed
        ? `[dev-targets] removed ${name} from stack ${stackName}`
        : `[dev-targets] target not found: ${name}`,
    });
    return;
  }
  throw new Error(`[dev-targets] unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
