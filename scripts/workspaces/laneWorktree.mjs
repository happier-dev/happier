import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { observeWorkerFilesystem } from '../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs';
import { readCurrentDependencyGeneration, resolveDependencyGenerationContainer } from '../../apps/stack/scripts/utils/proc/dependency_generations.mjs';
import { inspectBorrowedNodeModulesLink } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { parsePnpmWorkspacePackages, workspaceManifestCandidates } from '../../apps/stack/scripts/utils/proc/workspace_package_manifests.mjs';
import { applyPackageManagerCachePaths, resolvePnpmStoreInvocation } from '../../apps/stack/scripts/utils/proc/package_manager_cache.mjs';
import { run } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { resolveRepoStackIdentity, resolveStacksStorageRoot } from '../../apps/stack/scripts/utils/stack/repo_stack_identity.mjs';
import { PROTOCOL_POLICY_INPUTS } from './actionDtoCommitInputs.mjs';
import { assertControllerDiskFloor, CONTROLLER_DISK_FLOOR_BYTES } from './commitGateDiskFloor.mjs';
import { resolvePnpmCommandInvocation } from './execPnpmCommand.mjs';
import { readWorkspaceBundleLockPriorityState, withWorkspaceBundleLock, WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE } from './workspaceBundleLock.mjs';

const exec = promisify(execFile);
const advisoryBytes = 2 * CONTROLLER_DISK_FLOOR_BYTES;
const registryName = 'p03-lane-worktrees.json';
const lanePattern = /^[a-z0-9][a-z0-9_-]*$/iu;
const siblingLanePath = (main, lane) => join(dirname(main), `.${lane.toLowerCase()}`);
const legacyLaneRoot = main => join(main, '.worktrees', 'p03-lanes');
const scratchPrefix = ['.project', 'tmp', ''].join(sep);
const protectedConfig = /(?:^|\/)(?:\.env(?:rc)?(?:$|[./_-])|\.(?:codex|claude|netrc|npmrc|pypirc)(?:$|\/))/iu;
const protectedData = /\.(?:log|jsonl|sqlite[0-9]?|db|pem|key|p12|pfx)(?:$|[-/])/iu;
const protectedSessionFile = /(?:^|[/. _-])(?:agent|session|codex|claude)[-_. ]+(?:transcripts?|logs?|rollouts?)\.[^/]+$/iu;
const protectedScratchName = /(?:^|[/. _-])(?:sessions?|transcripts?|rollouts?|logs?|credentials?|passwords?|secrets?)(?=$|[/. _-])/iu;
const ignoredBuildOutput = /(?:^|\/)(?:node_modules|dist|build|web-build)\/|^(?:packages\/iroh-native\/rust\/target|\.happier-tooling-pin)\//u;
const installedDependency = /(?:^|\/)node_modules\//u;
const pnpmTaskJournal = /(?:^|\/)node_modules\/\.pnpm-task-run-state-v1\/[a-f0-9]{64}\.[a-f0-9]+-[0-9]+-[0-9]+\.jsonl$/u;
// Cargo names these outputs after the registered happier-session-holder binary.
const rustReleaseOutput = /^packages\/iroh-native\/rust\/target\/(?:[\w.-]+\/)?release\/(.+)$/u;
const sessionHolderOutputs = [
  /^happier-session-holder(?:\.d)?$/u,
  /^deps\/happier_session_holder-[a-f0-9]{16}(?:\.d)?$/u,
  /^\.fingerprint\/happier-session-holder-[a-f0-9]{16}\/(?:bin-happier-session-holder(?:\.json)?|dep-bin-happier-session-holder|output-bin-happier-session-holder|invoked\.timestamp)$/u,
];
// Emitted by packages/protocol/scripts/generate-embedded-feature-policies.mjs.
const embeddedPoliciesOutput = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
// Routed checks can install from the sparse tree even without --with-install.
const sparseInstallDirectories = [
  'patches',
  'scripts/pipeline/expo',
  'scripts/plugins',
  'scripts/postinstall',
  'scripts/workspaces',
  'packages/cli-common',
  // pnpm retains this unscoped link for Server and the test harness.
  // The replica must supply its real target at install and mount.
  'packages/privacy-kit',
];
const defaultSparseDirectories = ['scripts/testing', 'apps/stack'];
// The exact runner and its Git transport load tooling across these workspaces.
const exactTestingDirectories = [
  'apps/cli/scripts',
  'apps/server/scripts',
  'apps/ui/scripts',
  'packages/tests/src/testkit/process',
  'scripts/board',
];
const broadCheckoutPatterns = [
  '/*',
  '!/.github/header-release.png',
  '!/.github/header.png',
  '!/.github/illustration.png',
  '!/.happier/design-lab/lane12-final/live/',
];
const scratchEvidence = /\.(?:md|txt|patch|diff)$/iu;
const protectedName = path => protectedConfig.test(path) || protectedData.test(path) || protectedSessionFile.test(path);

async function observeDirectory(path) {
  return await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
}

async function isReproducibleIgnoredDependency(path, main, file) {
  if (!installedDependency.test(file)) return false;
  const entry = await observeDirectory(join(path, file));
  if (!entry?.isFile()) return false;
  if (pnpmTaskJournal.test(file)) return true;
  if (entry.nlink < 2) return false;
  const retained = await observeDirectory(join(main, file));
  return retained?.isFile() && entry.dev === retained.dev && entry.ino === retained.ino;
}

// Git reports a linked root as untracked despite node_modules/. A mounted
// package such as log-symbols can instead look like protected scratch.
async function isBorrowedDependencyLink(path, main, file) {
  const link = join(path, file);
  if (!(await observeDirectory(link))?.isSymbolicLink()) return false;
  const target = resolve(dirname(link), await readlink(link));
  const primary = join(main, file);
  if (file === 'node_modules') {
    return target === primary && (await observeDirectory(primary))?.isDirectory()
      && await inspectBorrowedNodeModulesLink(path) === primary;
  }
  const generation = readCurrentDependencyGeneration(main);
  if (!generation) return false;
  const installed = join(resolveDependencyGenerationContainer(main), generation, file);
  return (target === primary || target === installed)
    && await realpath(primary) === installed && await realpath(link) === installed
    && (await observeDirectory(join(installed, 'package.json')))?.isFile();
}

/**
 * What hstack-exec puts into a checkout without packages of its own, marked by node_modules/.borrowed: links into
 * the main checkout, links between workspace packages, and copies of the small files in .bin.
 */
async function isBorrowedByLauncher(path, main, file) {
  if (!await observeDirectory(join(path, 'node_modules/.borrowed'))) return false;
  const entry = await observeDirectory(join(path, file));
  if (entry?.isSymbolicLink()) {
    return installedDependency.test(file) || within(main, resolve(dirname(join(path, file)), await readlink(join(path, file))));
  }
  if (!entry?.isFile() || !/(?:^|\/)node_modules\/\.bin\/[^/]+$/u.test(file)) return false;
  const original = await readFile(join(main, file)).catch(() => null);
  return original?.equals(await readFile(join(path, file))) === true;
}

function isReproducibleIgnoredBuildOutput(file, protectedScratch) {
  if (file === embeddedPoliciesOutput) return true;
  if (!ignoredBuildOutput.test(file) || file.endsWith('/')) return false;
  if (!protectedScratch) return true;
  const cargoOutput = rustReleaseOutput.exec(file)?.[1];
  return cargoOutput !== undefined && sessionHolderOutputs.some(pattern => pattern.test(cargoOutput));
}

async function ensureLocalDirectory(path) {
  await mkdir(path).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  if (!(await lstat(path)).isDirectory()) throw new Error(`refusing non-directory lane worktree parent ${path}`);
}

async function measureBytes(path) {
  if (!await observeDirectory(path)) return null;
  const { stdout } = await exec('ionice', ['-c2', '-n7', 'nice', '-n19', 'du', '-skx', '--', path], {
    timeout: 20_000,
  });
  const value = Number(/^([0-9]+)\s/u.exec(stdout)?.[1]) * 1024;
  if (!Number.isSafeInteger(value)) throw new Error('disk allocation unavailable');
  return value;
}

async function loadRegistry(path, main) {
  let records;
  try { records = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  if (!Array.isArray(records) || records.some(record => !record || typeof record.lane !== 'string'
    || !lanePattern.test(record.lane)
    || (record.path !== siblingLanePath(main, record.lane)
      && record.path !== join(legacyLaneRoot(main), record.lane))
    || !/^[0-9a-f]{40,64}$/u.test(record.base) || !Number.isFinite(Date.parse(record.createdAt))
    || (record.releasedAt !== undefined && !Number.isFinite(Date.parse(record.releasedAt))))) {
    throw new Error(`invalid lane worktree registry ${path}`);
  }
  return records;
}

async function publishRegistry(path, records, beforePublish) {
  const temp = `${path}.${randomUUID()}`;
  try {
    await writeFile(temp, JSON.stringify(records, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await beforePublish?.();
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(cleanupError => {
      error.message += ` (registry cleanup failed: ${cleanupError.message})`;
    });
    throw error;
  }
}

async function reportInventory({ existing, measure, write, now }) {
  const measured = await Promise.all(existing.map(async (record) => {
    try {
      return { record, bytes: await measure(record.path), error: null };
    } catch (error) {
      return { record, bytes: null, error };
    }
  }));
  const inventory = [];
  for (const { record, bytes, error } of measured) {
    if (error) {
      write(`Lane worktree allocation unavailable for ${record.path} (${error.code ?? error.name})`);
    }
    inventory.push({ ...record, bytes, ageHours: Math.max(0, Math.floor((now() - Date.parse(record.createdAt)) / 3_600_000)) });
  }
  const bytes = inventory.reduce((sum, record) => sum + (record.bytes ?? 0), 0);
  const missing = inventory.filter(record => record.bytes === null).length;
  write(`${existing.length} registered lane worktree(s), ${bytes} bytes measured${missing ? `, ${missing} unmeasured` : ''}`);
  return inventory;
}

// The advisory observes links only. Registered closeout uses its existing stricter handle check.
async function findUnregisteredHolders(paths) {
  if (process.platform !== 'linux') throw new Error('unregistered worktree observation requires Linux');
  const absentLink = error => {
    if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  };
  const pending = new Set(paths);
  for (const pid of await readdir('/proc')) {
    if (!pending.size) break;
    if (!/^\d+$/u.test(pid)) continue;
    const processPath = join('/proc', pid);
    const fdDirectory = join(processPath, 'fd');
    const fds = await readdir(fdDirectory).catch(absentLink) ?? [];
    const links = [join(processPath, 'cwd'), ...fds.map(fd => join(fdDirectory, fd))];
    for (const link of links) {
      const target = await readlink(link).catch(absentLink);
      if (!target?.startsWith('/')) continue;
      let path = target.replace(/ \(deleted\)$/u, '');
      while (path !== '/') {
        pending.delete(path);
        path = dirname(path);
      }
    }
  }
  return new Set(paths.filter(path => !pending.has(path)));
}

async function observeUnregisteredWorktrees({ paths, known, now, measure }) {
  const hourMs = 3_600_000;
  const observedAt = now().getTime();
  const unknownPaths = [...paths].filter(path => !known.has(path));
  const observedDirs = await Promise.all(unknownPaths.map(async path => ({ path, info: await observeDirectory(path) })));
  const candidates = [];
  for (const { path, info } of observedDirs) {
    if (!info?.isDirectory()) continue;
    const ageMs = observedAt - (info.birthtimeMs || info.ctimeMs);
    if (ageMs > 3 * hourMs) candidates.push({ path, ageHours: Math.floor(ageMs / hourMs) });
  }
  if (!candidates.length) return [];
  const held = await findUnregisteredHolders(candidates.map(({ path }) => path));
  const unheld = candidates.filter(candidate => !held.has(candidate.path));
  const idle = await Promise.all(unheld.map(async candidate => ({
    ...candidate,
    bytes: await measure(candidate.path).catch(() => null),
  })));
  return idle;
}

async function postWorktreeSweep({ main, candidates }) {
  const { stdout } = await exec('date', ['-u', '+%Y-%m-%d %H:%M'], { cwd: main });
  const lines = candidates.map(({ path, ageHours, bytes }) => {
    const safePath = JSON.stringify(path).replaceAll('`', '\\u0060');
    const allocation = bytes === null ? 'allocation unavailable' : `${bytes} bytes allocated`;
    return `- \`${safePath}\`, ${ageHours} h old, ${allocation}.`;
  });
  const entry = [
    `### ${stdout.trim()} UTC — P03-LANE-WORKTREES → P03 ORCH, Systemic — CLAIM — Idle unregistered worktree inventory`,
    '',
    `Sweep observed ${candidates.length} unregistered worktree(s) older than three hours with no visible cwd or fd holder. Removal requires an explicit ruling.`,
    ...lines,
    '',
  ].join('\n');
  const directory = await mkdtemp(join(tmpdir(), 'happier-worktree-sweep-'));
  try {
    const file = join(directory, 'entry.md');
    await writeFile(file, entry, { mode: 0o600 });
    await exec(process.execPath, ['scripts/board/postBoardEntry.mjs', file], { cwd: main });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function observeOpenHandles(args) {
  const invocation = ['lsof', '-nP', '+w', '-F0pfDin', ...args];
  const [command, ...argv] = process.geteuid() === 0 ? invocation : ['sudo', '-n', '--', ...invocation];
  let output;
  try { output = await exec(command, argv, { timeout: 20_000 }); }
  catch (error) {
    // lsof may return 1 for a selection that includes unmatched files or PIDs.
    if (error.code !== 1 || error.signal) throw new Error('handle observation unavailable');
    output = error;
  }
  if (output.stderr.trim()) throw new Error('handle observation unavailable');
  const handles = [];
  let pid;
  let handle;
  for (const token of output.stdout.split('\0')) {
    const entry = token.replace(/^\n/u, '');
    const field = entry[0];
    const value = entry.slice(1);
    if (field === 'p') {
      pid = value;
      handle = undefined;
    } else if (field === 'f') {
      handle = { pid, descriptor: value };
      handles.push(handle);
    } else if (field === 'D' && handle) handle.device = value;
    else if (field === 'i' && handle) handle.inode = value;
    else if (field === 'n' && handle) handle.path = value.replace(/ \(deleted\)$/u, '');
  }
  return handles;
}

const handleIdentity = ({ pid, descriptor, device, inode }) => `${pid}:${descriptor}:${device}:${inode}`;

export async function hasOpenHandles(path) {
  if (process.platform !== 'linux') throw new Error('system-wide handle observation requires Linux');
  const selected = await observeOpenHandles(['+D', path]);
  if (!selected.length) return false;
  // +D selects by device and inode. Hard links in node_modules can make its
  // selected path the lane's link even when the process opened another link.
  const prefix = `${path}${sep}`;
  if (selected.some(handle => !/^\d+$/u.test(handle.pid ?? '') || !handle.device || !handle.inode
    || !handle.path?.startsWith(prefix) || !installedDependency.test(handle.path.slice(prefix.length)))) return true;
  const pids = [...new Set(selected.map(handle => handle.pid))];
  const observed = await observeOpenHandles(['-p', pids.join(',')]);
  const pathsByHandle = new Map();
  for (const handle of observed) {
    if (!pathsByHandle.has(handleIdentity(handle))) pathsByHandle.set(handleIdentity(handle), []);
    pathsByHandle.get(handleIdentity(handle)).push(handle.path);
  }
  for (const handle of selected) {
    const paths = pathsByHandle.get(handleIdentity(handle));
    if (!paths && !await observeDirectory(`/proc/${handle.pid}`)) continue;
    if (!paths || paths.some(opened => !opened || !isAbsolute(opened) || within(path, opened))) return true;
  }
  return false;
}

const within = (ancestor, path) => path === ancestor || path.startsWith(ancestor + sep);
const nullList = stdout => stdout.split('\0').filter(Boolean);
const worktreeFields = listings => listings.split('\0\0').map(nullList).filter(fields => fields[0]?.startsWith('worktree '));
const registeredPaths = listings => new Set(worktreeFields(listings).map(([field]) => field.slice('worktree '.length)));
const refreshTargetRef = 'refs/remotes/origin/v0.3';
const refreshScratchPrefix = 'refresh-';

function detachedLaneHead(listings, path) {
  const fields = worktreeFields(listings).find(fields => fields[0] === `worktree ${path}`);
  if (!fields?.includes('detached') || fields.some(field => /^(?:locked|prunable)(?: |$)/u.test(field))) {
    throw new Error('registered lane must have an unlocked detached Git worktree');
  }
  return fields.find(field => field.startsWith('HEAD '))?.slice(5);
}

async function registeredLaneAdmin(path, common, git) {
  const admin = (await git(['rev-parse', '--absolute-git-dir'], path)).trim();
  if (dirname(normalize(admin)) !== join(common, 'worktrees')
    || resolve(admin, (await readFile(join(admin, 'gitdir'), 'utf8')).trimEnd()) !== join(path, '.git')) {
    throw new Error('registered lane location does not match its Git worktree');
  }
  return admin;
}

async function treeChanges(git, before, after) {
  if (before === after) return [];
  const rows = nullList(await git(['diff-tree', '--no-abbrev', '--no-renames', '-r', '-z', before, after]));
  const changes = [];
  for (let i = 0; i < rows.length; i += 2) {
    const [, mode, , oid, status] = rows[i].split(' ');
    changes.push({ path: rows[i + 1], mode, oid, status });
  }
  return changes;
}

async function retainStagedObjects(changes, objects, temporaryObjects) {
  for (const { mode, oid } of changes) {
    if (mode === '160000' || mode === '000000') continue;
    const directory = oid.slice(0, 2);
    const file = oid.slice(2);
    const source = join(temporaryObjects, directory, file);
    if (!await observeDirectory(source)) continue;
    await mkdir(join(objects, directory), { recursive: true });
    await link(source, join(objects, directory, file)).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
}

async function checkCheckoutConversions(changes, { work, path, nextWorking, scratchEnv, included }) {
  const files = changes.filter(change => change.mode.startsWith('100'));
  if (!files.length) return;
  const paths = files.map(file => file.path).join('\0') + '\0';
  const attributes = nullList(await work(['check-attr', `--source=${nextWorking}`, '-z', '--stdin', 'filter', 'working-tree-encoding'], paths));
  const converted = new Set();
  for (let i = 0; i < attributes.length; i += 3) {
    const [file, , value] = attributes.slice(i, i + 3);
    if (value !== 'unspecified' && value !== 'unset') converted.add(file);
  }
  const selected = [];
  for (const file of files) {
    if (converted.has(file.path) && (!included || included.has(file.path) || await observeDirectory(join(path, file.path)))) {
      selected.push(file);
    }
  }
  if (!selected.length) return;
  // The target's attributes can introduce a required conversion that fails
  // after Git unlinks the previous file. Exercise it before live checkout.
  const filter = (args, input) => run('git', ['cat-file', '--filters', ...args], {
    cwd: path, env: { ...scratchEnv, GIT_ATTR_SOURCE: nextWorking }, input, stdio: ['pipe', 'ignore', 'inherit'],
  });
  try {
    const batch = [];
    for (const file of selected) {
      if (/^\s/u.test(file.path)) await filter([`--path=${file.path}`, file.oid]);
      else batch.push(`${file.oid} ${file.path}`);
    }
    if (batch.length) {
      await filter(['--batch=%(objectname) %(objecttype) %(objectsize) %(rest)', '-Z'], batch.join('\0') + '\0');
    }
  } catch (error) {
    throw new Error('Lane refresh could not apply the target checkout conversions', { cause: error });
  }
}

async function updateLaneHead({ path, env, base, target }, apply) {
  const command = exec('git', ['update-ref', '--no-deref', '-m', 'lane refresh', '--stdin'], { cwd: path, env });
  command.catch(() => {}); // The transaction's terminal result is awaited below.
  const { stdin, stdout } = command.child;
  stdin.on('error', () => {});
  const output = createInterface({ input: stdout });
  const prepared = new Promise(resolve => {
    output.on('line', line => { if (line === 'prepare: ok') resolve(true); });
    output.once('close', () => resolve(false));
  });
  stdin.write(`start\nupdate HEAD ${target} ${base}\nprepare\n`);
  try {
    if (!await prepared) {
      await command;
      throw new Error('Git ended the lane HEAD transaction before preparation');
    }
    await apply();
    stdin.end('commit\n');
    await command;
  } finally {
    stdin.end(); // EOF aborts a prepared transaction if worktree materialization failed.
    await command.catch(() => {});
  }
}

async function findUntrackedObstruction(path, addedPath, git) {
  const segments = addedPath.split('/');
  let prefix = '';
  for (const [index, segment] of segments.entries()) {
    prefix += prefix ? `/${segment}` : segment;
    const entry = await observeDirectory(join(path, prefix));
    if (!entry) return;
    if (!entry.isDirectory() || index === segments.length - 1) {
      // Include ignored files. Git's dry run can allow an upstream file to
      // replace an ignored directory or symlink standing in its way.
      return nullList(await git(['--literal-pathspecs', 'ls-files', '--others', '-z', '--', prefix]))[0];
    }
  }
}

async function refreshLaneWorktree({ record, listings, git, gitEnv, common, assertOwned, saveBase, write }) {
  const { path, base } = record;
  const laneGit = (args, options) => git(args, path, options);
  if (record.releasedAt) throw new Error('released lane worktrees cannot be refreshed');
  if (detachedLaneHead(listings, path) !== base) {
    throw new Error('lane HEAD differs from its registered base; preserve and reconcile the lane before refreshing');
  }
  const admin = await registeredLaneAdmin(path, common, git);
  const readTarget = async () => (await laneGit(['rev-parse', '--verify', `${refreshTargetRef}^{commit}`])).trim();
  const target = await readTarget().catch(error => {
    throw new Error(`Local ${refreshTargetRef} is unavailable; fetch origin before refreshing.`, { cause: error });
  });
  if (target === base) return record;
  await laneGit(['merge-base', '--is-ancestor', base, target]).catch(error => {
    if (error.code !== 1) throw error;
    throw new Error(`${refreshTargetRef} does not descend from the lane base ${base}`);
  });

  const index = join(admin, 'index');
  const lockPath = `${index}.lock`;
  const lock = await open(lockPath, 'wx');
  let published = false;
  const cleanup = async (label, action) => {
    await action().catch(error => write(`Lane refresh could not clean up ${label} (${error.message})`));
  };
  try {
    const temporary = await mkdtemp(join(admin, refreshScratchPrefix));
    let recoveryTree;
    try {
      const objects = (await laneGit(['rev-parse', '--path-format=absolute', '--git-path', 'objects'])).trim();
      const temporaryObjects = join(temporary, 'objects');
      await mkdir(temporaryObjects);
      const scratchEnv = { ...gitEnv, GIT_OBJECT_DIRECTORY: temporaryObjects, GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects) };
      const stagedPath = join(temporary, 'staged');
      const workingPath = join(temporary, 'working');
      await copyFile(index, stagedPath);
      await copyFile(index, workingPath);
      const inIndex = indexPath => (args, input) => laneGit(args, { env: { ...scratchEnv, GIT_INDEX_FILE: indexPath }, input });
      const stage = inIndex(stagedPath);
      const work = inIndex(workingPath);
      const [oldTree, targetTree] = (await laneGit(['rev-parse', `${base}^{tree}`, `${target}^{tree}`])).trim().split('\n');
      const staged = (await stage(['write-tree'])).trim();
      // Capture tracked work in the private index and object directory. The
      // real index still distinguishes authored staging from unstaged edits.
      await work(['add', '-u', '--']);
      const working = (await work(['write-tree'])).trim();
      const merge = async (before, upstream, local) => {
        if (before === local) return upstream;
        if (before === upstream || upstream === local) return local;
        try {
          return (await stage(['merge-tree', '--write-tree', '--name-only', '--merge-base', before, upstream, local])).split('\n', 1)[0];
        } catch (error) {
          if (error.code !== 1) throw error;
          const details = error.stdout.toString('utf8').split('\n').slice(1).join('\n').trim();
          throw new Error(`Lane refresh conflict. Reconcile these files before retrying:\n${details}`, { cause: error });
        }
      };
      const nextStaged = await merge(oldTree, targetTree, staged);
      const nextWorking = await merge(staged, nextStaged, working);
      const stagedChanges = await treeChanges(stage, staged, nextStaged);
      const workingChanges = await treeChanges(work, working, nextWorking);
      const materialize = ['-m', '-u', '--no-recurse-submodules', working, nextWorking];
      await stage(['read-tree', '-i', '-m', staged, nextStaged]);
      const addedStaged = stagedChanges.filter(change => change.status === 'A').map(change => change.path);
      const selectedPaths = new Set([...addedStaged, ...workingChanges.map(change => change.path)]);
      let included;
      if (selectedPaths.size && (await laneGit(['config', '--bool', 'core.sparseCheckout']).catch(error => {
        if (error.code !== 1) throw error;
        return '';
      })).trim() === 'true') {
        included = new Set(nullList(await stage(['sparse-checkout', 'check-rules', '-z'], [...selectedPaths].join('\0') + '\0')));
        const omitted = addedStaged.filter(file => !included.has(file));
        if (omitted.length) await stage(['update-index', '--skip-worktree', '-z', '--stdin'], omitted.join('\0') + '\0');
      }
      await checkCheckoutConversions(workingChanges, { work, path, nextWorking, scratchEnv, included });
      await lock.writeFile(await readFile(stagedPath));
      await lock.close();
      const refreshed = { ...record, base: target };
      try {
        // Prepare the registry write before updating the lane, and publish it
        // once Git has installed the checked worktree and index.
        await saveBase(refreshed, async () => {
          // Retain the final staged blobs. Working-only blobs stay in scratch.
          await retainStagedObjects(stagedChanges, objects, temporaryObjects);
          await updateLaneHead({ path, env: gitEnv, base, target }, async () => {
            if (await readTarget() !== target) throw new Error('origin/v0.3 changed during refresh; retry with the current base');
            // The prepared ref hook can write files too. Check the actual
            // sparse update and untracked obstructions after the hook returns.
            try {
              await work(['read-tree', '--dry-run', ...materialize]);
            } catch (error) {
              throw new Error(`Lane refresh checkout conflict or refusal:\n${error.stderr.toString('utf8').trim()}`, { cause: error });
            }
            for (const { path: addedPath } of workingChanges.filter(change => change.status === 'A')) {
              const obstruction = await findUntrackedObstruction(path, addedPath, work);
              if (obstruction) {
                throw new Error(`Lane refresh conflict. Untracked ${JSON.stringify(obstruction)} obstructs ${JSON.stringify(addedPath)}.`);
              }
            }
            assertOwned();
            recoveryTree = working;
            await work(['read-tree', ...materialize]);
          });
          await rename(lockPath, index);
          published = true;
        });
      } catch (error) {
        if (recoveryTree && !published) {
          throw new Error(`Lane refresh stopped after checkout began. The previous tracked files are retained in ${temporary} (Git tree ${recoveryTree}): ${error.message}`, { cause: error });
        }
        if (!published) throw error;
        throw new Error(`Lane files and index were refreshed to ${target}, but the registry could not record the base: ${error.message}`, { cause: error });
      }
      return refreshed;
    } finally {
      if (!recoveryTree || published) await cleanup(temporary, () => rm(temporary, { recursive: true, force: true }));
    }
  } finally {
    await cleanup(lockPath, () => lock.close());
    if (!published) await cleanup(lockPath, () => rm(lockPath, { force: true }));
  }
}

async function verifyNoMounts(path) {
  if (process.platform !== 'linux') throw new Error('mount observation requires Linux');
  const { stdout } = await exec('findmnt', ['--json', '--list', '--output', 'TARGET'], { timeout: 10_000 });
  if (JSON.parse(stdout).filesystems.some(({ target }) => within(path, target))) {
    throw new Error('worktree contains a mount');
  }
}

async function archiveScratch(source, destination) {
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1) throw new Error('protected or unclassified content in lane scratch');
    await mkdir(dirname(destination), { recursive: true });
    await pipeline(handle.createReadStream({ autoClose: false }), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
  } finally {
    await handle.close();
  }
}

async function* untrackedPaths(path, env, ignored) {
  const args = ['ls-files', '--others', '--exclude-standard', '-z', ...(ignored ? ['--ignored'] : [])];
  const child = spawn('git', args, { cwd: path, env, stdio: ['ignore', 'pipe', 'inherit'] });
  const result = new Promise(resolve => {
    child.once('error', resolve);
    child.once('close', (code, signal) => resolve(code === 0 ? null : new Error(`git ls-files exited ${signal ?? code}`)));
  });
  let partial = '';
  try {
    for await (const chunk of child.stdout.setEncoding('utf8')) {
      const fields = (partial + chunk).split('\0');
      partial = fields.pop();
      yield* fields;
    }
    const error = await result;
    if (error) throw error;
  } finally {
    await result;
  }
}

async function checkIdle(path, isInUse) {
  await verifyNoMounts(path);
  if (await isInUse(path)) throw new Error('registered lane worktree is in use');
}

async function closeReleasedWorktree({ record, git, gitBytes, gitEnv, main, common, isInUse, measure, assertOwned, inspected }) {
  const { path } = record;
  const parent = dirname(path);
  const legacyParent = parent === legacyLaneRoot(main);
  if ((legacyParent && !(await observeDirectory(dirname(parent)))?.isDirectory())
    || !(await observeDirectory(parent))?.isDirectory()
    || !(await observeDirectory(path))?.isDirectory() || !(await observeDirectory(join(path, '.git')))?.isFile()) {
    throw new Error('registered lane worktree location is unavailable');
  }
  const listings = await git(['worktree', 'list', '--porcelain', '-z'], main);
  const head = detachedLaneHead(listings, path);
  if (!inspected) await checkIdle(path, isInUse);

  if (!head || !(await git(['for-each-ref', '--count=1', `--contains=${head}`, `--exclude=${refreshTargetRef}/*`,
    'refs/heads', 'refs/tags', refreshTargetRef], main)).trim()) {
    throw new Error('worktree HEAD must be retained by a local branch, tag, or origin/v0.3');
  }
  const admin = await registeredLaneAdmin(path, common, git);
  // The registry lock excludes an active refresh. Scratch still present can
  // contain the only copy of edits interrupted during checkout.
  const recovery = (await readdir(admin)).find(entry => entry.startsWith(refreshScratchPrefix));
  if (recovery) {
    throw new Error(`Recover the previous refresh from ${join(admin, recovery)} before removing the worktree`);
  }
  const readSnapshot = async () => {
    const stage = nullList(await git(['ls-files', '--stage', '-z'], path));
    if (stage.some(item => item.startsWith('160000 '))) throw new Error('unclassified submodule in registered lane worktree');
    const names = ['--name-only', '--no-renames', '--no-ext-diff', '-z'];
    const indexedChanges = nullList(await git(['diff', '--cached', ...names, head, '--'], path));
    const workingChanges = nullList(await git(['diff', ...names, '--'], path));
    if (indexedChanges.some(protectedName) || workingChanges.some(protectedName)) {
      throw new Error('protected or unclassified content in registered lane worktree');
    }
    const protectedPaths = [];
    for (const item of nullList(await git(['ls-files', '-v', '-z'], path))) {
      const file = item.slice(2);
      if (!protectedName(file)) continue;
      // Git omits sparse and assume-unchanged paths from its working-tree diff.
      if (item[0] !== 'H' && await observeDirectory(join(path, file))) {
        throw new Error('protected or unclassified content in registered lane worktree');
      }
      protectedPaths.push(`:(exclude,literal)${file}`);
    }
    const scratch = [];
    for (const ignored of [false, true]) {
      for await (const file of untrackedPaths(path, gitEnv, ignored)) {
        const protectedScratch = protectedScratchName.test(file);
        if (ignored && await isBorrowedByLauncher(path, main, file)) continue;
        if (protectedName(file)) {
          if (ignored && await isReproducibleIgnoredDependency(path, main, file)) continue;
        } else {
          if (ignored && isReproducibleIgnoredBuildOutput(file, protectedScratch)) continue;
          if ((file === 'node_modules' || (ignored && /^node_modules\/[^./][^/]*$/u.test(file)))
            && await isBorrowedDependencyLink(path, main, file)) continue;
          if (file.startsWith(scratchPrefix) && scratchEvidence.test(file) && !protectedScratch) {
            const info = await lstat(join(path, file));
            if (!info.isFile() || info.nlink !== 1) throw new Error('protected or unclassified content in lane scratch');
            scratch.push({ file, ino: info.ino, ctimeMs: info.ctimeMs, size: info.size });
            continue;
          }
        }
        throw new Error('protected or unclassified content in registered lane worktree');
      }
    }
    const diffArgs = ['--binary', '--no-ext-diff', '--no-textconv', head, '--', '.', ...protectedPaths];
    const patch = await gitBytes(['diff', ...diffArgs], path);
    const staged = await gitBytes(['diff', '--cached', ...diffArgs], path);
    return { patch, staged, scratch };
  };

  const snapshot = await readSnapshot();
  const archiveRoot = join(common, 'p03-lane-archives');
  await ensureLocalDirectory(archiveRoot);
  const archive = await mkdtemp(join(archiveRoot, `${record.lane}-`));
  await writeFile(join(archive, 'HEAD'), head + '\n', { mode: 0o600 });
  await writeFile(join(archive, 'tracked.patch'), snapshot.patch, { mode: 0o600 });
  await writeFile(join(archive, 'staged.patch'), snapshot.staged, { mode: 0o600 });
  for (const { file } of snapshot.scratch) {
    await archiveScratch(join(path, file), join(archive, 'scratch', file.slice(scratchPrefix.length)));
  }
  const bytes = await measure(path).catch(() => null);
  const latest = await readSnapshot();
  if (!latest.patch.equals(snapshot.patch) || !latest.staged.equals(snapshot.staged)
    || JSON.stringify(latest.scratch) !== JSON.stringify(snapshot.scratch)) {
    throw new Error(`worktree changed during archive; preserved ${archive}`);
  }
  await verifyNoMounts(path);
  if (await isInUse(path)) throw new Error(`worktree became active; preserved ${archive}`);
  if ((await git(['rev-parse', '--verify', 'HEAD^{commit}'], path)).trim() !== head) {
    throw new Error(`worktree HEAD changed; preserved ${archive}`);
  }
  assertOwned();
  await git(['worktree', 'remove', '--force', '--', path], main);
  return { ...record, archive, bytes };
}

async function installLaneDependencies(path, env) {
  const installEnv = { ...env };
  applyPackageManagerCachePaths(installEnv, installEnv.HAPPIER_STACK_PM_CACHE_BASE_DIR);
  const [worktree, store] = await Promise.all([stat(path), stat(installEnv.pnpm_config_store_dir)]);
  if (!store.isDirectory() || store.dev !== worktree.dev) {
    throw new Error('the existing pnpm store must be on the lane worktree filesystem');
  }
  const args = ['install', '--offline', '--frozen-lockfile', '--prod=false', '--ignore-scripts', '--package-import-method=hardlink'];
  const pnpm = resolvePnpmStoreInvocation(resolvePnpmCommandInvocation(args, { preferPath: true }), { pnpmArgs: args });
  await run(pnpm.command, pnpm.args, { cwd: path, env: installEnv, captureFailureDiagnostic: true });
}

export async function runLaneWorktreeCommand({ args, repo = process.cwd(), env = process.env,
  now = () => new Date(), observe = observeWorkerFilesystem, measure = measureBytes,
  isInUse = hasOpenHandles, write = console.error, includeInventory = true, postUnregistered }) {
  const [operation, lane, ...options] = args;
  if (operation === 'create' && (typeof lane !== 'string' || !lanePattern.test(lane))) {
    throw new Error('invalid lane name');
  }
  if ((['list', 'sweep'].includes(operation) && lane !== undefined)
    || (['refresh', 'release', 'remove'].includes(operation) && (!lane || options.length))
    || !['create', 'list', 'refresh', 'release', 'remove', 'sweep'].includes(operation)) {
    throw new Error('usage: laneWorktree.mjs list | create <lane> [--sparse=<repo-directory> | --allow-full-reason=<reason> [--with-install]] | refresh <lane-or-path> | release <path> | remove <path> | sweep');
  }
  const withInstall = options.includes('--with-install');
  const onWorker = env.HAPPIER_DEV_TARGET_EXECUTION === '1';
  const reasonOption = '--allow-full-reason=';
  const reasons = options.filter(option => option.startsWith(reasonOption)).map(option => option.slice(reasonOption.length).trim());
  if (reasons.length > 1 || reasons.some(reason => !reason || /[\r\n]/u.test(reason))) {
    throw new Error('--allow-full-reason must specify one nonempty, single-line reason');
  }
  const requestedSparse = options.filter(option => option !== '--with-install' && !option.startsWith(reasonOption)).map(option => {
    if (!option.startsWith('--sparse=')) throw new Error(`unsupported lane worktree option ${option}`);
    const value = option.slice('--sparse='.length);
    if (!value || isAbsolute(value) || value.split(/[\\/]/u).includes('..')) {
      throw new Error('invalid sparse worktree directory');
    }
    const directory = normalize(value).replace(/[/\\]+$/u, '');
    if (!onWorker && ['packages', 'apps', join('apps', 'ui'), join('apps', 'cli'), join('apps', 'server')].includes(directory)) {
      throw new Error(`Choose a leaf directory under ${value} on the controller and use the exact-tree runner for tests.`);
    }
    return value;
  });
  if (withInstall && requestedSparse.length) throw new Error('--with-install requires a full checkout');
  if (withInstall && !onWorker && !reasons.length) {
    throw new Error('--with-install on the controller requires --allow-full-reason=<reason>');
  }
  const sparse = requestedSparse.length || withInstall || reasons.length ? requestedSparse : defaultSparseDirectories;
  const gitEnv = { ...env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete gitEnv[name];
  const gitBytes = async (argv, cwd = repo, { env: commandEnv = gitEnv, input } = {}) => {
    const execution = exec('git', argv, { cwd, env: commandEnv, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' });
    if (input !== undefined) {
      execution.child.stdin.on('error', () => {}); // The Git exit reports a rejected input.
      execution.child.stdin.end(input);
    }
    return (await execution).stdout;
  };
  const git = async (argv, cwd, options) => (await gitBytes(argv, cwd, options)).toString('utf8');
  const listings = await git(['worktree', 'list', '--porcelain', '-z']);
  const first = listings.split('\0')[0];
  const main = first.slice('worktree '.length);
  if (!first.startsWith('worktree ') || !isAbsolute(main)) throw new Error('main worktree not found');
  const common = (await git(['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
  const root = dirname(main);
  const registry = join(common, registryName);
  const records = await loadRegistry(registry, main);
  const listed = registeredPaths(listings);
  const existing = records.filter(record => listed.has(record.path));
  if (operation === 'list') return existing;
  const inventoryRequested = operation === 'sweep' && includeInventory;
  const inventory = inventoryRequested ? await reportInventory({ existing, measure, write, now }) : [];
  const observeSpace = count => {
    const space = observe(root);
    const { availableBytes } = space;
    if (operation === 'create') {
      write(`${count} registered lane worktree(s), ${availableBytes} bytes free`);
    }
    if (availableBytes < advisoryBytes) {
      write(`WARNING: ${availableBytes} bytes are free for new lane worktrees, below the ${advisoryBytes} bytes advisory threshold.`);
    }
    return space;
  };
  if (inventoryRequested) observeSpace(existing.length);
  const finish = async result => {
    if (operation !== 'sweep' || !postUnregistered) return result;
    const paths = registeredPaths(await git(['worktree', 'list', '--porcelain', '-z'], main));
    const known = new Set([main, ...(await loadRegistry(registry, main)).map(({ path }) => path)]);
    const unregistered = await observeUnregisteredWorktrees({ paths, known, now, measure });
    await postUnregistered({ main, candidates: unregistered });
    return { ...result, unregistered };
  };
  if (operation === 'sweep' && existing.length === records.length && !existing.some(record => record.releasedAt)) {
    return await finish({ inventory, removed: [], held: [] });
  }

  const lockPath = `${registry}.lock`;
  const held = [];
  const retain = (record, error) => {
    if (operation === 'sweep') held.push({ lane: record.lane, path: record.path, reason: error.message });
    else write(`Released lane ${lane} retained (${error.message}); sweep will retry`);
  };
  const transact = candidate => withWorkspaceBundleLock(async ({ assertOwned }) => {
    const saved = await loadRegistry(registry, main);
    const currentListings = await git(['worktree', 'list', '--porcelain', '-z'], main);
    const linked = registeredPaths(currentListings);
    const current = saved.filter(record => linked.has(record.path));
    if (operation === 'refresh') {
      const selected = current.filter(record => record.path === normalize(lane) || record.lane === lane);
      if (selected.length !== 1) throw new Error('not a registered lane worktree');
      const [record] = selected;
      return await refreshLaneWorktree({ record, listings: currentListings, git, gitEnv, common, assertOwned, write,
        saveBase: (refreshed, apply) => publishRegistry(registry, saved.map(item => item === record ? refreshed : item), apply),
      });
    }
    if (operation === 'create') {
      const space = observeSpace(current.length);
      if (!sparse.length && !onWorker) {
        assertControllerDiskFloor(root, space);
        write(`Lane ${lane} requested a full controller worktree: ${reasons[0]}`);
      }
    }
    if (current.length !== saved.length) {
      assertOwned();
      await publishRegistry(registry, current);
    }
    if (operation !== 'create') {
      // Another lane may have reused the same path during the unlocked scan.
      const closingReleased = operation === 'sweep' || candidate !== undefined;
      const selected = closingReleased
        ? current.filter(item => candidate && item.path === candidate.path && item.createdAt === candidate.createdAt
          && item.releasedAt === candidate.releasedAt && item.base === candidate.base)
        : current.filter(record => record.path === normalize(lane) || record.lane === lane);
      if (closingReleased && !selected.length) return;
      if (selected.length !== 1) throw new Error('not a registered lane worktree');
      const [record] = selected;
      if (operation === 'release' && !closingReleased) {
        const released = { ...record, releasedAt: record.releasedAt ?? now().toISOString() };
        assertOwned();
        await publishRegistry(registry, current.map(item => item === record ? released : item));
        return released;
      }
      assertOwned();
      let removed;
      try {
        removed = await closeReleasedWorktree({ record, git, gitBytes, gitEnv, main, common, isInUse, measure, assertOwned, inspected: closingReleased });
      } catch (error) {
        if (operation === 'remove') throw error;
        retain(record, error);
        return operation === 'release' ? record : undefined;
      }
      assertOwned();
      await publishRegistry(registry, current.filter(item => item.path !== record.path));
      return removed;
    }
    const path = siblingLanePath(main, lane);
    if (current.some(record => siblingLanePath(main, record.lane) === path) || await observeDirectory(path)) {
      throw new Error(`lane worktree already exists for ${lane}`);
    }
    const record = {
      lane,
      path,
      base: (await git(['rev-parse', '--verify', 'HEAD^{commit}'])).trim(),
      createdAt: now().toISOString(),
    };
    assertOwned();
    await publishRegistry(registry, [...current, record]);
    try {
      await git(['worktree', 'add', '--detach', '--no-checkout', '--', path, record.base]);
      const selected = sparse.map(directory => normalize(directory).replace(/[/\\]+$/u, ''));
      const includesExactTesting = selected.includes('scripts') || selected.includes(join('scripts', 'testing'));
      const testingTools = includesExactTesting ? exactTestingDirectories : [];
      const directories = new Set([...sparse, ...sparseInstallDirectories, ...testingTools]);
      // Git cones include files in every parent as well as the selected subtree.
      // Sibling preparation needs the policies wherever the consumer or generator is visible.
      const exposesFile = file => {
        const dir = dirname(normalize(file));
        return selected.some(cone => cone === dir || cone.startsWith(dir + sep) || dir.startsWith(cone + sep));
      };
      if (exposesFile(embeddedPoliciesOutput) || exposesFile(PROTOCOL_POLICY_INPUTS[0])) {
        for (const input of PROTOCOL_POLICY_INPUTS) directories.add(input);
      }
      // The install owner keys on all workspace manifests. Select them as
      // cone leaves from the lane base so disjoint source selections can
      // borrow the same installation, including when primary has dirty inputs.
      if (sparse.length && await git(['ls-tree', '--name-only', record.base, '--', 'pnpm-workspace.yaml'])) {
        const workspace = await git(['show', record.base + ':pnpm-workspace.yaml']);
        const manifests = await workspaceManifestCandidates('', parsePnpmWorkspacePackages(workspace), async dir => {
          const names = await git(['--literal-pathspecs', 'ls-tree', '-d', '--name-only', '-z', record.base, '--',
            ...(dir ? [dir.replaceAll('\\', '/') + '/'] : [])]);
          return names.split('\0').filter(Boolean).map(name => name.split('/').at(-1));
        });
        for (const manifest of manifests) directories.add(manifest);
      }
      // Exposing the Server manifest makes provider generation part of install
      // readiness. Use the schema files as cone leaves before checkout so Git
      // includes their siblings without expanding the migration directories.
      if ([...directories].some(directory => normalize(directory).startsWith(join('apps', 'server') + sep))) {
        const { SERVER_SCHEMA_SYNC } = await import('../../apps/stack/scripts/build/server_generated_clients.mjs');
        directories.add(dirname(SERVER_SCHEMA_SYNC.entry));
        for (const file of [...SERVER_SCHEMA_SYNC.inputs, ...SERVER_SCHEMA_SYNC.outputs]) directories.add(file);
      }
      // Selecting any UI subdirectory exposes its package.json in cone mode.
      // Dependency refresh then loads the UI postinstall and its asset helpers.
      if ([...directories].some(directory => normalize(directory).startsWith(join('apps', 'ui') + sep))) {
        directories.add('apps/ui/scripts');
        directories.add('apps/ui/tools');
        // The artifact viewer loader reads bundled declarations through this CLI source.
        directories.add('apps/cli/src/plugins/projection/registry/builtIn');
      }
      const checkoutSelection = sparse.length
        ? ['--cone', '--', ...directories]
        : ['--no-cone', '--', ...broadCheckoutPatterns];
      await git(['sparse-checkout', 'set', ...checkoutSelection], path);
      await git(['checkout', '--detach', record.base], path);
    } catch (error) {
      if (!await observeDirectory(path)) await publishRegistry(registry, current);
      else write(`Lane worktree creation incomplete; preserved reservation for ${path}`);
      throw error;
    }
    return record;
  }, { lockPath, env, wait: operation !== 'sweep' });
  if (operation === 'sweep') {
    const removed = [];
    if (existing.length !== records.length) await transact();
    for (const record of existing) {
      if (!record.releasedAt) continue;
      if (readWorkspaceBundleLockPriorityState(lockPath).firstScopeId) break;
      try {
        await checkIdle(record.path, isInUse);
      } catch (error) {
        retain(record, error);
        continue;
      }
      try {
        const closed = await transact(record);
        if (closed) removed.push(closed);
      } catch (error) {
        if (error.code === WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) break;
        throw error;
      }
    }
    return await finish({ inventory, removed, held });
  }
  const result = await transact();
  if (operation === 'release') {
    const stackDir = env.HAPPIER_EXEC_CONFIG_PATH
      ? dirname(resolve(env.HAPPIER_EXEC_CONFIG_PATH))
      : resolveRepoStackIdentity({ repoRoot: main, stacksStorageRoot: resolveStacksStorageRoot(env) }).stackBaseDir;
    try {
      const { retireReleasedCommandReplicaSessions } = await import('../../apps/stack/scripts/utils/dev_targets/command_replica_retirement.mjs');
      await retireReleasedCommandReplicaSessions({ stackDir, executorRepoRoot: main, sourceDir: result.path, env });
    } catch (error) {
      write(`Released lane ${lane} command replica session retirement failed (${error.message})`);
    }
    try { await checkIdle(result.path, isInUse); }
    catch (error) {
      retain(result, error);
      return result;
    }
    return await transact(result) ?? result;
  }
  if (withInstall) {
    try { await installLaneDependencies(result.path, gitEnv); }
    catch (error) {
      throw new Error(`Dependency installation failed for registered lane ${result.path}: ${error.message}`, { cause: error });
    }
  }
  return await finish(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await runLaneWorktreeCommand({ args: process.argv.slice(2), postUnregistered: postWorktreeSweep })));
  } catch (error) {
    console.error(`[lane-worktree] ${error.message}`);
    process.exitCode = 1;
  }
}
