import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, utimes, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { DEFAULT_LOAD_PROBE_TTL_MS, loadDevTargetExecutionConfig, loadDevTargetsConfig, parseDevTargetsConfig, resolveDevTargetExecutionPolicy } from './config.mjs';
import { resolveRepoStackIdentity, resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';
import { resolveDevTargetServicePlans } from './service_placement.mjs';
import { resolveMutagenSessionName } from './mutagen_project.mjs';
import { startRemovedCommandRepositoryRetirement, withCommandReplicaLifecycle } from './command_replica_retirement.mjs';
import { renderNativeCommandPolicy } from './remote_commands.mjs';
import { isYarnWorkspace, readWorkspacePatterns } from '../proc/workspace_package_manifests.mjs';
import { renderNativeSyncReadinessPolicy, resolveDevTargetMutagenRuntime } from './mutagen_runtime.mjs';
import {
  EXECUTION_PROVENANCE_FILENAME,
  EXECUTION_PROVENANCE_SCHEMA_VERSION,
} from './execution_provenance.mjs';

// The native placement owner emits NUL-separated configuration fields. No
// projected availability participates in the endpoint list.
export function parseExecutionWorkerConnections(output, { resourceFloors, endpoints } = {}) {
  const fields = output.split('\0');
  const fieldCount = endpoints ? 8 : resourceFloors ? 7 : 6;
  const connections = new Map();
  for (let i = 0; i + fieldCount <= fields.length - 1; i += fieldCount) {
    const [name, alias, config, cliHomeDir, remotePath, floor, diskFloor, executorRepoDir] = fields.slice(i, i + fieldCount);
    const hostMemoryFloorKiB = endpoints && floor === '' ? undefined : Number(floor);
    const hostDiskFloorBytes = endpoints && diskFloor === '' ? undefined : Number(diskFloor);
    if (!name || !alias || !config || !cliHomeDir) continue;
    if (hostMemoryFloorKiB !== undefined && (!Number.isSafeInteger(hostMemoryFloorKiB) || hostMemoryFloorKiB < 0)) continue;
    if ((resourceFloors || endpoints) && hostDiskFloorBytes !== undefined
      && (!/^\d+$/u.test(diskFloor ?? '') || !Number.isSafeInteger(hostDiskFloorBytes))) continue;
    if (endpoints && !posix.isAbsolute(executorRepoDir)) continue;
    connections.set(name, { alias, config, cliHomeDir,
      ...(hostMemoryFloorKiB !== undefined ? { hostMemoryFloorKiB } : {}),
      ...((resourceFloors || endpoints) && hostDiskFloorBytes !== undefined ? { hostDiskFloorBytes } : {}),
      ...(endpoints ? { executorRepoDir } : {}), remotePath: remotePath.split(':').filter(Boolean) });
  }
  return connections;
}

function shellQuote(value) {
  return `'${String(value ?? '').replaceAll("'", `'"'"'`)}'`;
}

function assignment(name, value) {
  return `${name}=${shellQuote(value)}`;
}

export function resolveCommandRepositoryConfig(config, { repoRoot, executorRepoRoot, commandExecution, runtimeConfig } = {}) {
  const normalized = parseDevTargetsConfig(config);
  if (resolve(repoRoot) === resolve(executorRepoRoot)) return normalized;
  if (!isAbsolute(repoRoot) || dirname(resolve(repoRoot)) !== dirname(resolve(executorRepoRoot))) {
    throw new Error('[dev-targets] --repo must identify an absolute sibling checkout');
  }
  const name = basename(repoRoot);
  const defaults = ['nl3', 'windows2-linux'].filter(name => normalized.targets.some(target => target.name === name && target.platform === 'posix'));
  // Automatic commands use workers; service placement keeps its host while
  // every sibling source gets its own directory in that host's mirror parent.
  const requested = commandExecution ?? (defaults.length ? { mode: 'auto', targets: defaults, fallback: 'local' } : { mode: 'local' });
  const commands = requested.mode === 'auto'
    ? { ...requested, targets: requested.targets.filter(target => target !== 'mac-host') }
    : requested.mode === 'prefer-target' && requested.target === 'mac-host'
      ? { mode: 'local' }
      : requested;
  if (commands.mode === 'auto' && commands.targets.length === 0) {
    throw new Error('[dev-targets] sibling command routing requires a worker target; mac-host command mirrors were withdrawn');
  }
  const runtime = parseDevTargetsConfig(runtimeConfig ?? { version: 3, targets: [] });
  const runtimePolicy = resolveDevTargetExecutionPolicy(runtime);
  const services = resolveDevTargetServicePlans({
    targets: runtime.targets, policy: { ...runtimePolicy, commands: { mode: 'local' } },
    requested: { server: true, expo: true, daemon: true },
  }).targets;
  const targets = new Map(normalized.targets.filter(target => target.platform === 'posix' && target.name !== 'mac-host')
    .map(target => [target.name, { ...target, executorRepoDir: target.repoDir,
      repoDir: posix.join(posix.dirname(target.repoDir), name) }]));
  for (const { target } of services) {
    const commandTarget = targets.get(target.name);
    targets.set(target.name, { ...target,
      autoResourceClasses: commandTarget ? commandTarget.autoResourceClasses : target.autoResourceClasses,
      autoHostMemoryFloorKiB: commandTarget ? commandTarget.autoHostMemoryFloorKiB : target.autoHostMemoryFloorKiB,
      hostDiskFloorBytes: commandTarget?.hostDiskFloorBytes ?? target.hostDiskFloorBytes,
      // Linked worktrees share a Git-based Stack identity and can inherit the
      // parent checkout's service configuration. Never reuse its destination.
      repoDir: posix.join(posix.dirname(target.repoDir), name),
      executorRepoDir: commandTarget?.executorRepoDir ?? target.repoDir });
  }
  return parseDevTargetsConfig({
    version: 3, targets: [...targets.values()],
    runtimePlacement: { server: runtimePolicy.server, expo: runtimePolicy.expo, daemon: runtimePolicy.daemons },
    commandExecution: commands,
  });
}

export function renderNativeExecutionProjection(config, { repoRoot = '', executorRepoRoot = null, configPath = null, stackBaseDir = '.', env = process.env } = {}) {
  const normalized = executorRepoRoot
    ? resolveCommandRepositoryConfig(config, { repoRoot, executorRepoRoot })
    : parseDevTargetsConfig(config);
  const policy = resolveDevTargetExecutionPolicy(normalized).commands;
  const selectedNames = policy.mode === 'auto'
    ? new Set(policy.targets)
    : policy.mode === 'prefer-target'
      ? new Set([policy.target])
      : new Set();
  const targets = normalized.targets.filter((target) => target.platform === 'posix');
  const syncRuntime = resolveDevTargetMutagenRuntime({ stackBaseDir, sourceDir: repoRoot || undefined, env });
  const lines = [
    assignment('HSTACK_EXEC_PROJECTION_VERSION', '3'),
    assignment('projection_repo_root', repoRoot),
    ...(configPath ? [assignment('projection_config_path', resolve(configPath))] : []),
    assignment('projection_mutagen_data_dir', syncRuntime.dataDir),
    assignment('projection_mutagen_ssh_path', syncRuntime.opensshDir),
    assignment('command_mode', policy.mode),
    assignment('include_local', policy.includeLocal === true ? '1' : '0'),
    assignment('fallback_mode', policy.fallback ?? 'local'),
    assignment('load_ttl_seconds', Math.max(1, Math.ceil((policy.loadProbeTtlMs ?? DEFAULT_LOAD_PROBE_TTL_MS) / 1000))),
    assignment('unavailable_ttl_seconds', Math.max(1, Math.ceil((policy.unavailableProbeTtlMs ?? 120000) / 1000))),
    assignment('execution_provenance_schema_version', EXECUTION_PROVENANCE_SCHEMA_VERSION),
    assignment('execution_provenance_filename', EXECUTION_PROVENANCE_FILENAME),
    assignment('configured_target_names', normalized.targets.map(target => target.name).join(' ')),
    assignment('target_count', targets.length),
  ];
  targets.forEach((target, index) => {
    const prefix = `target_${index + 1}`;
    lines.push(
      assignment(`${prefix}_name`, target.name),
      assignment(`${prefix}_sync_name`, resolveMutagenSessionName(target.name, repoRoot || undefined)),
      assignment(`${prefix}_ssh`, target.ssh),
      assignment(`${prefix}_ssh_config`, target.sshConfigFile ?? ''),
      assignment(`${prefix}_repo_dir`, target.repoDir),
      assignment(`${prefix}_executor_repo_dir`, target.executorRepoDir ?? target.repoDir),
      assignment(`${prefix}_cli_home`, target.cliHomeDir),
      assignment(`${prefix}_remote_path`, target.remotePath?.join(':') ?? ''),
      assignment(`${prefix}_automatic`, selectedNames.has(target.name) ? '1' : '0'),
      assignment(`${prefix}_auto_resource_classes`, target.autoResourceClasses?.join(' ') ?? '*'),
      assignment(`${prefix}_auto_host_memory_floor_kib`, target.autoHostMemoryFloorKiB),
      assignment(`${prefix}_host_disk_floor_bytes`, target.hostDiskFloorBytes),
    );
  });
  return `${lines.join('\n')}\n`;
}

// A sibling checkout (typically a fresh scratch worktree) is the replica's
// alpha. Workers write `.project/tmp` under the replica root; without a source
// `.project` the one-way replica cannot delete that directory and every later
// flush reports a conflict. Git-ignored source inputs that test configuration
// imports at load time come from the checkout's own dependency-free generator,
// which rewrites only changed bytes, so they synchronize like the primary's.
async function prepareCommandRepositorySource(repository) {
  await mkdir(join(repository, '.project'), { recursive: true });
  const generator = join(repository, 'packages/protocol/scripts/generate-embedded-feature-policies.mjs');
  if (!existsSync(generator)) return;
  const result = spawnSync(process.execPath, [generator], { cwd: repository, stdio: ['ignore', 2, 2] });
  if (result.error || result.status !== 0) {
    throw new Error(`[dev-targets] ${generator} failed (${result.error?.message ?? `exit ${result.status}`})`);
  }
}

export async function prepareCommandRepository(options) {
  const { configPath, repoRoot, executorRepoRoot, targetName = '', synchronize = true, env = process.env } = options;
  const repository = resolve(repoRoot);
  const { directory, path, outputPath, config, yarnPredecessor } = await withCommandReplicaLifecycle({
    stackDir: dirname(configPath), sourceDirs: [repository], env,
  }, () => prepareCommandRepositoryProjection(options));
  // Removed sibling worktrees are retired off this dispatch's path.
  if (synchronize) startRemovedCommandRepositoryRetirement({ stackDir: dirname(configPath), executorRepoRoot, env });
  const syncTargets = targetName ? config.targets.filter(target => target.name === targetName && target.platform === 'posix')
    : resolveDevTargetServicePlans({ targets: config.targets,
    policy: resolveDevTargetExecutionPolicy(config), requested: { server: true, expo: true, daemon: true },
  }).targets.map(plan => plan.target);
  if (targetName && syncTargets.length === 0) throw new Error(`[dev-targets] unknown POSIX execution target: ${targetName}`);
  let excludedTargets = [];
  if (synchronize && syncTargets.length > 0) {
    const targets = syncTargets;
    const { prepareDevTargetCommandSync } = await import('./sync_service.mjs');
    ({ excludedTargets } = await prepareDevTargetCommandSync({
      stackBaseDir: directory, sourceDir: repository, targets, env,
      executorSourceDir: resolve(executorRepoRoot), executorStackBaseDir: dirname(configPath),
    }));
  }
  return { path, outputPath, config, excludedTargets, yarnPredecessor };
}

async function prepareCommandRepositoryProjection({ configPath, repoRoot, executorRepoRoot, env = process.env }) {
  const repository = resolve(repoRoot);
  // Source identity must be checked before creating a replica or state directory.
  const manifest = JSON.parse(await readFile(join(repository, 'package.json'), 'utf8'));
  await readWorkspacePatterns(repository);
  const yarnPredecessor = isYarnWorkspace(manifest);
  await readFile(join(repository, yarnPredecessor ? 'yarn.lock' : 'pnpm-lock.yaml'), 'utf8');
  const parentConfig = JSON.parse(await readFile(configPath, 'utf8'));
  // Keep Mutagen's Unix socket below the platform path limit just as the
  // producer stack does; an extra directory ladder can exceed it here.
  const directory = join(dirname(configPath), `commands-${basename(repository)}`);
  const path = join(directory, 'dev-targets.json');
  const previous = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const saved = previous ? JSON.parse(previous) : null;
  const commandExecutionExplicit = saved?.commandExecutionExplicit === true;
  const identity = resolveRepoStackIdentity({ repoRoot: repository,
    stacksStorageRoot: resolveStacksStorageRoot(env), createIfMissing: false });
  const runtime = await loadDevTargetsConfig({ path: join(identity.stackBaseDir, 'dev-targets.json'), env, allowMissing: true });
  const config = resolveCommandRepositoryConfig(parentConfig, {
    repoRoot: repository, executorRepoRoot, runtimeConfig: runtime.config,
    commandExecution: commandExecutionExplicit ? saved.commandExecution : undefined,
  });
  const contents = `${JSON.stringify({
    ...config,
    ...(commandExecutionExplicit ? { commandExecutionExplicit: true } : {}),
  }, null, 2)}\n`;
  if (previous !== contents) {
    await mkdir(directory, { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, contents, { mode: 0o600 });
    await rename(temporary, path);
  }
  const outputPath = join(directory, 'dev-target-exec-v1.sh');
  // Admission activity, rather than config-content changes, owns idle age.
  const admittedAt = new Date();
  await utimes(path, admittedAt, admittedAt);
  await writeNativeExecutionProjection({ configPath: path, outputPath, repoRoot: repository, skipUnchanged: true, env });
  await prepareCommandRepositorySource(repository);
  return { directory, path, outputPath, config, yarnPredecessor };
}

export async function writeNativeExecutionProjection({ configPath, outputPath, repoRoot = '', skipUnchanged = false, env = process.env }) {
  const raw = JSON.parse(await readFile(configPath, 'utf8'));
  const rendered = renderNativeExecutionProjection(raw, { repoRoot, configPath, stackBaseDir: dirname(configPath), env });
  // Sibling dispatch can run with read-only stack storage. Regular projection
  // refreshes still advance mtime, which the native launcher uses for freshness.
  if (skipUnchanged) {
    const previous = await readFile(outputPath, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (previous === rendered) return;
  }
  await mkdir(dirname(outputPath), { recursive: true });
  const temporary = `${outputPath}.${process.pid}.tmp`;
  await writeFile(temporary, rendered, { mode: 0o600 });
  await rename(temporary, outputPath);
}

export async function prepareCommandProtocolExports({
  repository, executorRepository = fileURLToPath(new URL('../../../../../', import.meta.url)),
  argv = [], env = process.env, signal,
}) {
  repository = resolve(repository);
  executorRepository = resolve(executorRepository);
  const packageRoot = join(repository, 'packages/protocol');
  const generator = join(packageRoot, 'scripts/generate-exports.mjs');
  if (!existsSync(generator)) return;
  const prepare = async () => {
    // Export formats belong to the target checkout, including historical worktrees.
    signal?.throwIfAborted();
    const { prepareProtocolExports } = await import(pathToFileURL(generator).href);
    const { resolveWorkspaceBundlePublicationMode } = await import('../../../../../scripts/workspaces/workspaceBundlePublication.mjs');
    await prepareProtocolExports({ packageRoot, env, signal, publicationMode: resolveWorkspaceBundlePublicationMode({ argv, env }) });
    signal?.throwIfAborted();
  };
  if (repository === executorRepository || !existsSync(join(repository, 'package.json'))) return await prepare();

  const { inspectBorrowedNodeModulesLink, inspectDependencyInputs, inspectDependencyRefresh,
    withDependencyConsumption, withDependencyRefreshLock, assertDependenciesReady } = await import('../proc/dependency_refresh.mjs');
  if (isYarnWorkspace(JSON.parse(await readFile(join(repository, 'package.json'), 'utf8')))) {
    await assertDependenciesReady({ installDir: repository, env, signal });
    return await prepare();
  }
  const readEnv = { ...env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' };
  const readiness = async installDir => {
    try {
      return await inspectDependencyRefresh({ installDir, env: readEnv });
    } catch (error) {
      if (error.code !== 'HAPPIER_DEPENDENCIES_BORROWED') throw error;
      return null;
    }
  };
  // Wait out any temporary tool mount before inspecting a checkout's own tree.
  const current = await withDependencyConsumption({
    installDir: repository, env: readEnv, signal, stableCheckout: true,
  }, async () => {
    const borrowed = await inspectBorrowedNodeModulesLink(repository);
    if (borrowed) return { lender: dirname(borrowed) };
    const installed = await readiness(repository);
    if (!installed || installed.required) return {};
    await prepare();
    return { prepared: true };
  });
  if (current.prepared) return;

  const lender = current.lender ?? executorRepository;
  const { mountInstalledNodeModules, withBuildInputDependencies } = await import('../../../../../scripts/workspaces/buildInputConvergence.mjs');
  const { withTemporaryDependencyModules } = await import('../proc/temporary_dependency_modules.mjs');
  const withProtocolTools = async (sourceDir, { replace = false } = {}) => {
    return await withTemporaryDependencyModules({
      repoDir: repository, scopeDirs: ['', 'packages/protocol'], replace, signal,
      // Only mounting needs exclusion from the lender's installer. The finite
      // build uses publication validation below, as other captured builds do.
      stage: staging => withDependencyConsumption({
        installDir: sourceDir, env: readEnv, signal, stableCheckout: true,
      }, async () => {
        for (const dir of ['', 'packages/protocol']) {
          await mountInstalledNodeModules({
            sourceModules: join(sourceDir, dir, 'node_modules'),
            targetModules: join(staging, dir, 'node_modules'), excludedNames: ['@happier-dev', '.cache'],
          });
        }
      }),
    }, async () => {
      await prepare();
      return true;
    });
  };
  // Replacement belongs to the target checkout, even while its root modules
  // link to the executor. Never take the lender's writer turn for this build.
  const mutation = { installDir: repository, env: readEnv, signal, waitForTemporaryView: true, replacesBorrowedView: true, checkoutLock: true };
  const compatible = async () => {
    const installed = await readiness(lender);
    if (!installed || installed.required) return false;
    const target = await inspectDependencyInputs({ installDir: repository });
    return installed.installedIdentity === target.installIdentity;
  };
  if (await compatible() && await withDependencyRefreshLock(mutation, () => withBuildInputDependencies({
    sourceDir: lender, env: readEnv, signal,
  }, async () => {
    if (!await compatible()) return false;
    if (current.lender) {
      if (await inspectBorrowedNodeModulesLink(repository) !== join(lender, 'node_modules')) return false;
      await prepare();
      return true;
    }
    const installed = await readiness(repository);
    if (installed && !installed.required) {
      await prepare();
      return true;
    }
    return await withProtocolTools(lender);
  }))) return;

  const { withBasisDependencyInstall } = await import('./basis_dependency_install.mjs');
  const { readWorkspacePackages } = await import('../../../../../packages/cli-common/sourceRuntimeEntries.mjs');
  return await withDependencyRefreshLock(mutation, async () => {
    const installed = await readiness(repository);
    if (installed && !installed.required) return await prepare();
    const workspaceDirs = [...(await readWorkspacePackages(repository)).values()]
      .map(workspace => relative(repository, workspace.root)).filter(Boolean);
    return await withBasisDependencyInstall({ repoDir: repository, workspaceDirs, env, signal },
      dir => withProtocolTools(dir, { replace: true }));
  });
}

async function main() {
  if (process.argv[2] === '--prepare-protocol-exports') {
    const stop = new AbortController();
    const cancel = () => stop.abort();
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, cancel);
    try {
      await prepareCommandProtocolExports({ repository: process.argv[3], argv: process.argv.slice(4), signal: stop.signal });
    } finally {
      for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, cancel);
    }
    return;
  }
  if (process.argv[2] === '--validate-execution-config') {
    const loaded = await loadDevTargetExecutionConfig();
    process.stdout.write(`${loaded.path}\n`);
    return;
  }
  if (process.argv[2] === '--write-sync-policy') {
    await writeFile(new URL('./native_sync_readiness.sh', import.meta.url), renderNativeSyncReadinessPolicy());
    return;
  }
  if (process.argv[2] === '--prepare-command-repository') {
    const [configPath, executorRepoRoot, repoRoot, targetName = ''] = process.argv.slice(3);
    const { excludedTargets } = await prepareCommandRepository({ configPath, executorRepoRoot, repoRoot, targetName });
    process.stdout.write(`${excludedTargets.join(' ')}\n`);
    return;
  }
  if (process.argv[2] === '--write-command-policy') {
    const destination = new URL('./native_command_policy.sh', import.meta.url);
    const temporary = new URL(`./native_command_policy.sh.${process.pid}.tmp`, import.meta.url);
    await writeFile(temporary, renderNativeCommandPolicy());
    await rename(temporary, destination);
    return;
  }
  const [configPath, outputPath, repoRoot = ''] = process.argv.slice(2);
  if (!configPath || !outputPath) {
    throw new Error('usage: native_execution_projection.mjs CONFIG_PATH OUTPUT_PATH');
  }
  await writeNativeExecutionProjection({ configPath, outputPath, repoRoot });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
