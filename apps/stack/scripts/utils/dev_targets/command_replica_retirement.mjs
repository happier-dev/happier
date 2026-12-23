import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, lstat, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseDevTargetsConfig, resolveDevTargetExecutionPolicy } from './config.mjs';
import { resolveMutagenRepositoryKey, resolveMutagenSessionName } from './mutagen_project.mjs';
import {
  MUTAGEN_SYNC_LIST_JSON_TEMPLATE,
  resolveDevTargetMutagenRuntime,
} from './mutagen_runtime.mjs';
import { posixQuote, prependRemotePath, renderCommandReplicaOwner } from './remote_commands.mjs';
import { mutagenSshHost, runDevTargetControlProcess, withCommandReplicaLifecycleLock, withDevTargetSyncProjectLifecycleLock } from './sync_project.mjs';
import { resolveDevTargetServicePlans } from './service_placement.mjs';
import { HISTORICAL_TEMP_RETENTION_MS, observeHistoricalTempProcessReferences } from './historical_temp_roots.mjs';

const COMMAND_STATE_PREFIX = 'commands-';

async function pathExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// Only a sibling replica created for this checkout name next to the worker's
// executor mirror is a candidate; Stack runtime targets keep their own repository.
function isSiblingReplicaTarget(target, name) {
  return (
    target?.platform === 'posix' &&
    typeof target.ssh === 'string' &&
    typeof target.repoDir === 'string' &&
    typeof target.executorRepoDir === 'string' &&
    posix.isAbsolute(target.repoDir) &&
    posix.basename(target.repoDir) === name &&
    posix.dirname(target.repoDir) === posix.dirname(target.executorRepoDir) &&
    target.repoDir !== target.executorRepoDir
  );
}

function commandReplicaTargets(raw, name) {
  const config = parseDevTargetsConfig(raw);
  const plans = resolveDevTargetServicePlans({
    targets: config.targets, policy: resolveDevTargetExecutionPolicy(config),
    requested: { server: true, expo: true, daemon: true },
  });
  const serviceTargets = new Set(plans.targets.filter(plan => Object.values(plan.services).some(Boolean))
    .map(plan => plan.target.name));
  return config.targets.filter(target => isSiblingReplicaTarget(target, name) && !serviceTargets.has(target.name));
}

function matchesCommandReplicaSession(session, source, target) {
  return session.identifier && session.name === resolveMutagenSessionName(target.name, source)
    && session.mode === 'one-way-replica' && session.labels?.['io.mutagen.project']
    && session.alpha?.protocol === 'local' && resolve(session.alpha.path ?? '') === source
    && session.beta?.protocol === 'ssh' && session.beta.path === target.repoDir;
}

async function terminateCommandReplicaSessions({ runtime, sessionIds, runProcess }) {
  return await runProcess({ label: 'sync', command: 'mutagen',
    args: ['sync', 'terminate', ...sessionIds], env: runtime.env });
}

// The worker-side producer writes .happier/command-replica.json naming the
// replica root. A directory without that exact owner record is never deleted.
function buildRemoteCommandReplicaRemovalCommand(targets, dryRun) {
  const entry = posix.join(targets[0].executorRepoDir, 'apps/stack/scripts/utils/dev_targets/command_replica_retirement.mjs');
  return prependRemotePath(targets[0], `node ${posixQuote(entry)} --retire-worker-replicas ${dryRun ? '--dry-run' : '--apply'} <<'HAPPIER_REPLICAS'\n`
    + JSON.stringify(targets.map(({ repoDir, executorRepoDir, idle }) => ({ repoDir, executorRepoDir, idle })))
    + '\nHAPPIER_REPLICAS\n');
}

async function observeOrRemoveWorkerReplicas(target, replicas, dryRun, env, runProcess) {
  return await runProcess({ label: `remote:${target.name}`, command: 'ssh', args: [
    ...(target.sshConfigFile ? ['-F', target.sshConfigFile] : []), '-o', 'BatchMode=yes', target.ssh, 'sh -s',
  ], input: buildRemoteCommandReplicaRemovalCommand(replicas, dryRun), env });
}

// The controller owns synchronization lifetime; the worker owns process use.
// Observe once per worker batch, never once per replica. Unknown visibility
// retains the batch. No worker-side sweep is authorized by disk pressure.
export async function retireWorkerCommandReplicas(targets, { dryRun = false, procRoot = '/proc', now = Date.now() } = {}) {
  let references;
  try { references = await observeHistoricalTempProcessReferences(procRoot, process.getuid()); }
  catch (error) { return [`observation-unavailable ${error.message}`, ...targets.map(target => `retained ${target.repoDir}`)]; }
  const lines = [];
  for (const target of targets) {
    const root = target.repoDir;
    const marker = join(root, '.happier/command-replica.json');
    if (!isSiblingReplicaTarget({ ...target, platform: 'posix', ssh: 'worker' }, basename(root))) {
      lines.push(`unowned ${root}`); continue;
    }
    try {
      const info = await lstat(root);
      const markerInfo = await lstat(marker);
      if (!info.isDirectory() || !(await lstat(join(root, '.happier'))).isDirectory() || !markerInfo.isFile()
        || (await readFile(marker, 'utf8')).trim() !== renderCommandReplicaOwner(target)) {
        lines.push(`unowned ${root}`); continue;
      }
      if ((target.idle && markerInfo.mtimeMs >= now - HISTORICAL_TEMP_RETENTION_MS)
        || references.paths.some(path => path === root || path.startsWith(root + '/'))
        || references.identities.has(`${info.dev}:${info.ino}`)) {
        lines.push(`retained ${root}`); continue;
      }
      lines.push(`candidate ${root}`);
      if (dryRun) continue;
      await rm(root, { recursive: true });
      lines.push(`removed ${root}`);
    } catch (error) {
      if (error.code === 'ENOENT' && !await pathExists(root)) lines.push(`absent ${root}`);
      else lines.push(`retained ${root}`);
    }
  }
  return lines;
}

const RETIREMENT_STATE = 'retirement.v1.json';

async function writeRetirementRecord(path, record) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record)}\n`);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return 'null';
    throw error;
  }));
}

async function removedRepositorySources(stackDir, executor, runtime) {
  const sources = new Set();
  for (const entry of await readdir(stackDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(COMMAND_STATE_PREFIX)) continue;
    const name = entry.name.slice(COMMAND_STATE_PREFIX.length);
    if (name) sources.add(join(dirname(executor), name));
  }
  const repositoriesDir = join(runtime.mutagenDir, 'repositories');
  const projects = await readdir(repositoriesDir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of projects) {
    if (!entry.isDirectory()) continue;
    const project = await readFile(join(repositoriesDir, entry.name, 'mutagen.yml'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    // Read the canonical generator's JSON alpha strings, not arbitrary YAML.
    // A project can repeat its source once per worker; standby projects do not
    // have this generated header and cannot become command-replica candidates.
    if (!project.includes('# Generated by hstack. User configuration lives in dev-targets.json.')) continue;
    let alphas;
    try { alphas = new Set([...project.matchAll(/^    alpha: (.+)$/gm)].map(match => JSON.parse(match[1]))); }
    catch { continue; }
    if (alphas.size !== 1) continue;
    const [sourceDir] = alphas;
    if (typeof sourceDir !== 'string' || !isAbsolute(sourceDir) || /[\0\r\n]/.test(sourceDir)
      || resolveMutagenRepositoryKey(sourceDir) !== entry.name) continue;
    sources.add(resolve(sourceDir));
  }
  const removed = [];
  for (const sourceDir of sources) {
    if (sourceDir === executor) continue;
    if (!(await pathExists(sourceDir))) removed.push({ sourceDir });
    else {
      // Reuse the run owner's documented one-day recovery margin (builds
      // <=3h, watchers <=2h). Worker completion refreshes the replica marker;
      // a live process always wins over either timestamp.
      const state = await lstat(join(stackDir, `${COMMAND_STATE_PREFIX}${basename(sourceDir)}`, 'dev-targets.json')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (state?.mtimeMs < Date.now() - HISTORICAL_TEMP_RETENTION_MS) removed.push({ sourceDir, idle: true });
    }
  }
  return removed;
}

// `git worktree remove` cannot reach the controller state, the one-way
// Mutagen sessions or the source+dependency replica a sibling dispatch left on
// every worker (about 5 GB each; mac2-linux filled twice, 2026-10-27/29).
// Workers cannot observe the checkout's absence, so the dispatching controller
// retires them. Each pass verifies every worker share, including previously
// completed ones: replicas can reappear while other workers remain pending.
export async function withCommandReplicaLifecycle({ stackDir, sourceDirs, env = process.env }, fn) {
  // A stable order keeps batch retirement and simultaneous admissions from
  // acquiring the same source locks in opposite orders.
  const sources = [...new Set(sourceDirs.map(source => resolve(source)))].sort();
  const acquire = async index => {
    // Uncontended file locks enter their callback synchronously. Yield the
    // call stack between locks so an accumulated controller inventory cannot
    // overflow before retirement starts; keep the same ordered exclusion.
    await Promise.resolve();
    return index === sources.length ? fn()
      : withCommandReplicaLifecycleLock({ stackBaseDir: stackDir, sourceDir: sources[index], env }, () => acquire(index + 1));
  };
  return await acquire(0);
}

export async function publishCommandReplicaReservation({ stackDir, sourceDir, temporary, destination }) {
  await withCommandReplicaLifecycle({ stackDir, sourceDirs: [sourceDir] }, () => rename(temporary, destination));
}

export async function retireReleasedCommandReplicaSessions(
  { stackDir, executorRepoRoot, sourceDir, env = process.env },
  { runProcess = runDevTargetControlProcess } = {},
) {
  const executor = resolve(executorRepoRoot);
  const source = resolve(sourceDir);
  if (source === executor || dirname(source) !== dirname(executor)) return;
  const stateDir = join(stackDir, `${COMMAND_STATE_PREFIX}${basename(source)}`);
  const configPath = join(stateDir, 'dev-targets.json');
  if (!await pathExists(configPath)) return;

  await withCommandReplicaLifecycle({ stackDir, sourceDirs: [source], env }, async () => {
    const raw = await readJson(configPath);
    if (!raw) return;
    const targets = commandReplicaTargets(raw, basename(source));
    if (!targets.length) return;
    const reservations = await readdir(join(stateDir, 'dev-target-command-load-native')).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!reservations || reservations.some(name => name.includes('.active.'))) return;
    await withDevTargetSyncProjectLifecycleLock({ stackBaseDir: stackDir, sourceDir: source, env }, async () => {
      const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: stackDir, sourceDir: source,
        env: { ...env, MUTAGEN_DISABLE_AUTOSTART: '1' } });
      const projectId = (await readFile(runtime.projectFile + '.lock', 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      })).trim();
      if (!projectId) return;
      const listed = await runProcess({ label: '', command: 'mutagen',
        args: ['sync', 'list', '--template', MUTAGEN_SYNC_LIST_JSON_TEMPLATE], env: runtime.env });
      if (listed?.code !== 0) throw new Error('command replica session inventory unavailable');
      const sessions = JSON.parse(listed.out || '[]');
      // An earlier Mutagen project can still be syncing this checkout.
      if (sessions.some(session => session.paused !== true && session.labels?.['io.mutagen.project'] !== projectId
        && session.alpha?.protocol === 'local'
        && resolve(session.alpha.path ?? '') === source)) return;
      const owned = sessions.filter(session => session.labels?.['io.mutagen.project'] === projectId);
      if (!owned.length || owned.some(session => !targets.some(target =>
        matchesCommandReplicaSession(session, source, target) && session.beta.host === mutagenSshHost(target.ssh)))) return;
      const sessionIds = new Set(owned.map(session => session.identifier));
      // Mutagen resolves each argument against both identifiers and names.
      if (sessions.some(session => sessionIds.has(session.name) && !sessionIds.has(session.identifier))) return;

      // Released checkouts can remain registered. Invalidate the ready result
      // first so later dispatch reconstructs this project even with a warm
      // worker directory, including after a partial termination.
      await rm(runtime.syncServiceStateFile, { force: true });
      const result = await terminateCommandReplicaSessions({ runtime,
        sessionIds: [...sessionIds], runProcess });
      if (result?.code !== 0) throw new Error('command replica session termination failed');
    });
  });
}

export async function retireCompletedCommandReplica(
  { stackDir, executorRepoRoot, sourceDir, targetName, env = process.env },
  { runProcess = runDevTargetControlProcess } = {},
) {
  const executor = resolve(executorRepoRoot);
  const source = resolve(sourceDir);
  if (source === executor || dirname(source) !== dirname(executor)) return { state: 'retained' };
  return await withCommandReplicaLifecycle({ stackDir, sourceDirs: [source], env }, async () => {
    const stateDir = join(stackDir, `${COMMAND_STATE_PREFIX}${basename(source)}`);
    const raw = await readJson(join(stateDir, 'dev-targets.json'));
    if (!raw) return { state: 'retained' };
    const target = commandReplicaTargets(raw, basename(source)).find(candidate => candidate.name === targetName);
    if (!target) return { state: 'retained' };

    // The launcher publishes under this same lock before it can synchronize,
    // queue at the broker, or read the replica. Unconfirmed transports retain
    // their reservations until the native cancellation owner settles them.
    const reservations = await readdir(join(stateDir, 'dev-target-command-load-native'));
    if (reservations.some(name => name.startsWith(`${targetName}.active.`))) return { state: 'retained' };
    return await withDevTargetSyncProjectLifecycleLock({ stackBaseDir: stackDir, sourceDir: source, env }, async () => {
      const observed = await observeOrRemoveWorkerReplicas(target, [target], true, env, runProcess);
      if (observed?.code !== 0) return { state: 'pending', reason: 'worker observation unavailable' };
      const observations = (observed.out ?? '').split('\n');
      if (observations.includes(`absent ${target.repoDir}`)) return { state: 'absent' };
      if (!observations.includes(`candidate ${target.repoDir}`)) return { state: 'retained' };

      const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: stackDir, sourceDir: source, env });
      const name = resolveMutagenSessionName(targetName, source);
      const listed = await runProcess({ label: '', command: 'mutagen',
        args: ['sync', 'list', '--template', MUTAGEN_SYNC_LIST_JSON_TEMPLATE], env: runtime.env });
      if (listed?.code !== 0) return { state: 'pending', reason: 'synchronization inventory unavailable' };
      const sessions = JSON.parse(listed.out || '[]');
      const matches = sessions.filter(session => session.name === name
        || (session.beta?.path === target.repoDir && session.beta.host === mutagenSshHost(target.ssh)));
      const [session] = matches;
      // Without a session nothing writes the copy, and no later run retires it.
      if (matches.length > 1 || (session && !(session.name === name
        && matchesCommandReplicaSession(session, source, target)))) return { state: 'retained' };

      // Pause just this writer. Retaining the session lets the next cold
      // preparation resume/reset it without rebuilding a live peer's project.
      if (session && !session.paused) {
        const paused = await runProcess({ label: `sync:${targetName}`, command: 'mutagen',
          args: ['sync', 'pause', session.identifier], env: runtime.env });
        if (paused?.code !== 0) return { state: 'pending', reason: 'synchronization pause failed' };
      }
      const removed = await observeOrRemoveWorkerReplicas(target, [target], false, env, runProcess);
      const outcomes = (removed?.out ?? '').split('\n');
      if (removed?.code === 0 && outcomes.includes(`removed ${target.repoDir}`)) return { state: 'removed' };
      if (removed?.code === 0 && outcomes.includes(`absent ${target.repoDir}`)) return { state: 'absent' };
      return { state: 'pending', reason: 'worker removal unconfirmed' };
    });
  });
}

export async function retireRemovedCommandRepositories(options, dependencies = {}) {
  const { stackDir, executorRepoRoot, env = process.env, repositories } = options;
  const executor = resolve(executorRepoRoot);
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: stackDir, env });
  const selected = repositories ?? await removedRepositorySources(stackDir, executor, runtime);
  return await withCommandReplicaLifecycle({ stackDir, sourceDirs: selected.map(item => item.sourceDir), env }, async () => {
    const eligible = [];
    for (const selection of selected) {
      if (selection.idle) {
        const state = await lstat(join(stackDir, `${COMMAND_STATE_PREFIX}${basename(selection.sourceDir)}`, 'dev-targets.json'))
          .catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (!state || state.mtimeMs >= Date.now() - HISTORICAL_TEMP_RETENTION_MS) continue;
      } else if (!selection.sessionIds && resolve(selection.sourceDir) !== executor && await pathExists(selection.sourceDir)) {
        continue;
      }
      eligible.push(selection);
    }
    return await retireCommandRepositories({ ...options, repositories: eligible }, dependencies);
  });
}

async function retireCommandRepositories(
  { stackDir, executorRepoRoot, env = process.env, repositories, dryRun = false },
  { runProcess = runDevTargetControlProcess } = {},
) {
  const executor = resolve(executorRepoRoot);
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: stackDir, env });
  if (repositories.length === 0) {
    return dryRun ? { candidates: [], sessions: [], pending: {} } : { retired: [], pending: {}, terminated: [] };
  }
  // Old command configs record destinations, while the controller config owns
  // which hosts can still be contacted. A missing config proves no withdrawal.
  const controllerConfig = await readJson(join(stackDir, 'dev-targets.json'));
  const configuredTargets = controllerConfig === null ? null : new Set(parseDevTargetsConfig({
    version: controllerConfig.version, targets: controllerConfig.targets,
  }).targets.map(target => target.name));
  const removed = [];
  for (const selection of repositories) {
    if (typeof selection.sourceDir !== 'string' || !isAbsolute(selection.sourceDir)
      || /[\0\r\n]/.test(selection.sourceDir)) throw new Error('[dev-targets] retirement requires an absolute source');
    const sourceDir = resolve(selection.sourceDir);
    if (sourceDir === executor) throw new Error('[dev-targets] executor repository cannot be retired');
    const name = basename(sourceDir);
    // commands-* belongs only to sibling dispatch. Nested historical scratch
    // sources have project evidence, but do not inherit a sibling's targets.
    const candidateStateDir = dirname(sourceDir) === dirname(executor) ? join(stackDir, `${COMMAND_STATE_PREFIX}${name}`) : null;
    const stateDir = candidateStateDir && await pathExists(candidateStateDir) ? candidateStateDir : null;
    const config = stateDir ? await readJson(join(stateDir, 'dev-targets.json')) : null;
    const doneTargets = new Set();
    removed.push({ name, sourceDir, stateDir, doneTargets, failed: false, idle: selection.idle === true, sessionIds: selection.sessionIds,
      targets: selection.sessionIds ? [] : (selection.targets ?? config?.targets ?? [])
        .filter(target => isSiblingReplicaTarget(target, name) &&
          (configuredTargets === null || configuredTargets.has(target.name)))
        .map(target => ({ ...target, idle: selection.idle === true })) });
  }

  const listed = await runProcess({ label: '', command: 'mutagen',
    args: ['sync', 'list', '--template', MUTAGEN_SYNC_LIST_JSON_TEMPLATE], env: runtime.env });
  if (listed?.code !== 0) throw new Error('[dev-targets] Mutagen session inventory failed for retired command repositories');
  const sessions = JSON.parse(listed.out || '[]');
  if (!Array.isArray(sessions)) throw new Error('[dev-targets] invalid Mutagen session inventory');
  const ownedSessions = repository => sessions.filter(session => session.alpha?.protocol === 'local'
    && resolve(session.alpha.path ?? '') === repository.sourceDir && session.mode === 'one-way-replica'
    && session.labels?.['io.mutagen.project'] && session.identifier
    && (!repository.sessionIds || repository.sessionIds.includes(session.identifier)));
  const pending = {};
  const candidates = [];
  if (!dryRun) {
    // Keep the latest attempt's destinations before either termination or removal.
    // Failed attempts are retried from live ownership evidence, never from this manifest.
    await writeRetirementRecord(join(stackDir, 'command-replica-retirement.manifest.jsonl'), {
      at: new Date().toISOString(),
      repositories: removed.map(({ sourceDir, targets, sessionIds }) => ({
        sourceDir, targets: targets.map(({ name, repoDir }) => ({ name, repoDir })), sessionIds,
      })),
      sessions: removed.flatMap(repository => ownedSessions(repository).map(session => ({
        identifier: session.identifier, sourceDir: repository.sourceDir, beta: { host: session.beta?.host, path: session.beta?.path },
      }))),
    });
  }
  const terminated = [];
  for (const repository of dryRun ? [] : removed) {
    // Same ownership predicate as the project owner's orphan reconciliation.
    const sourceRuntime = resolveDevTargetMutagenRuntime({ stackBaseDir: stackDir, sourceDir: repository.sourceDir, env });
    for (const session of ownedSessions(repository)) {
      const result = await withDevTargetSyncProjectLifecycleLock({ stackBaseDir: stackDir, env }, () =>
        runProcess({ label: 'sync', command: 'mutagen',
          args: ['sync', 'terminate', session.identifier], env: sourceRuntime.env }));
      if (result?.code !== 0) {
        repository.failed = true;
        pending[`sync:${repository.name}`] = (pending[`sync:${repository.name}`] ?? 0) + 1;
      } else terminated.push(session.identifier);
    }
  }

  // One SSH per worker covers every removed sibling it may hold. Stream its
  // removal body: accumulated replicas can exceed the OS argv-string limit.
  const byWorker = new Map();
  for (const repository of removed) {
    if (repository.failed) continue;
    for (const target of repository.targets) {
      const key = `${target.sshConfigFile ?? ''}\0${target.ssh}\0${target.executorRepoDir}`;
      if (!byWorker.has(key)) byWorker.set(key, { target, entries: [] });
      byWorker.get(key).entries.push({ repository, target });
    }
  }
  await Promise.all([...byWorker.values()].map(async ({ target, entries }) => {
    const result = await observeOrRemoveWorkerReplicas(target, entries.map(entry => entry.target), dryRun, env, runProcess);
    const verified = new Set((result?.out ?? '').split('\n'));
    for (const { repository, target: replica } of entries) {
      if (result?.code === 0) {
        if (dryRun) {
          if (verified.has(`candidate ${replica.repoDir}`)) {
            candidates.push({ target: replica.name, repoDir: replica.repoDir });
            continue;
          }
          if (verified.has(`absent ${replica.repoDir}`)) continue;
        } else if (verified.has(`removed ${replica.repoDir}`) || verified.has(`absent ${replica.repoDir}`)) {
          repository.doneTargets.add(replica.name);
          continue;
        }
      }
      pending[replica.name] = (pending[replica.name] ?? 0) + 1;
    }
  }));
  if (dryRun) {
    candidates.sort((left, right) => left.repoDir.localeCompare(right.repoDir) || left.target.localeCompare(right.target));
    return { candidates, sessions: removed.flatMap(repository => ownedSessions(repository).map(session => session.identifier)), pending };
  }

  const retired = [];
  for (const repository of removed) {
    if (repository.sessionIds) continue;
    const complete = !repository.failed && repository.targets.every(target => repository.doneTargets.has(target.name));
    if (!complete) {
      if (repository.stateDir) {
        const file = join(repository.stateDir, RETIREMENT_STATE);
        await writeRetirementRecord(file, { version: 1, doneTargets: [...repository.doneTargets].sort() });
      }
      continue;
    }
    await withDevTargetSyncProjectLifecycleLock({ stackBaseDir: stackDir, env }, async () => {
      await rm(join(runtime.mutagenDir, 'repositories', resolveMutagenRepositoryKey(repository.sourceDir)), { recursive: true, force: true });
      if (repository.stateDir) await rm(repository.stateDir, { recursive: true, force: true });
      retired.push(repository.name);
    });
  }
  return { retired, pending, terminated };
}

// Retirement reaches every worker a removed sibling may hold, including ones
// that are down (some target configs wait 180 s to connect). It therefore runs
// detached from the dispatch it was observed in, one pass per Stack at a time.
export function startRemovedCommandRepositoryRetirement({ stackDir, executorRepoRoot, env = process.env }) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), stackDir, executorRepoRoot],
    { detached: true, stdio: 'ignore', env });
  child.on('error', () => {});
  child.unref();
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

async function main([stackDir, executorRepoRoot, mode, sourceDir, targetName]) {
  if (stackDir === '--publish-reservation') {
    await publishCommandReplicaReservation({ stackDir: executorRepoRoot, sourceDir: mode,
      temporary: sourceDir, destination: targetName });
    return;
  }
  if (mode === '--start-completion') {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), stackDir,
      executorRepoRoot, '--complete', sourceDir, targetName],
    { cwd: stackDir, detached: true, stdio: 'ignore' });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    return;
  }
  if (mode === '--complete') {
    let result;
    try { result = await retireCompletedCommandReplica({ stackDir, executorRepoRoot, sourceDir, targetName }); }
    catch (error) { result = { state: 'pending', reason: error instanceof Error ? error.message : String(error) }; }
    if (result.state === 'pending' || result.state === 'removed') {
      await appendFile(join(stackDir, 'command-replica-retirement.log'),
        `${JSON.stringify({ at: new Date().toISOString(), sourceDir, targetName, ...result })}\n`);
    }
    return;
  }
  if (stackDir === '--retire-worker-replicas') {
    const targets = JSON.parse(await readFile('/dev/stdin', 'utf8'));
    const lines = await retireWorkerCommandReplicas(targets, { dryRun: executorRepoRoot !== '--apply' });
    process.stdout.write(lines.join('\n') + '\n');
    return;
  }
  if (mode === '--dry-run') {
    const report = await retireRemovedCommandRepositories({ stackDir, executorRepoRoot, dryRun: true });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  const lock = join(stackDir, 'command-replica-retirement.lock');
  const holder = Number((await readFile(lock, 'utf8').catch(() => '')).trim());
  if (Number.isSafeInteger(holder) && holder > 0 && processAlive(holder)) return;
  await rm(lock, { force: true });
  try { await writeFile(lock, `${process.pid}\n`, { flag: 'wx' }); }
  catch (error) { if (error.code === 'EEXIST') return; throw error; }
  let record = null;
  try {
    const { retired, pending } = await retireRemovedCommandRepositories({ stackDir, executorRepoRoot });
    if (retired.length > 0) record = { retired, pending };
  } catch (error) {
    record = { error: error instanceof Error ? error.message : String(error) };
  } finally {
    await rm(lock, { force: true });
  }
  if (record) await appendFile(join(stackDir, 'command-replica-retirement.log'),
    `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
