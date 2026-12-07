import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { observeWorkerFilesystem } from '../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from './commitGateDiskFloor.mjs';
import { withWorkspaceBundleLock } from './workspaceBundleLock.mjs';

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
const scratchEvidence = /\.(?:md|txt|patch|diff)$/iu;
const protectedName = path => protectedConfig.test(path) || protectedData.test(path) || protectedSessionFile.test(path);

async function observeDirectory(path) {
  return await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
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

async function publishRegistry(path, records) {
  const temp = `${path}.${randomUUID()}`;
  try {
    await writeFile(temp, JSON.stringify(records, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function reportPressure({ existing, root, observe, measure, write, now }) {
  const inventory = [];
  for (const record of existing) {
    let bytes = null;
    try {
      bytes = await measure(record.path);
    } catch (error) {
      write(`Lane worktree allocation unavailable for ${record.path} (${error.code ?? error.name})`);
    }
    inventory.push({ ...record, bytes, ageHours: Math.max(0, Math.floor((now() - Date.parse(record.createdAt)) / 3_600_000)) });
  }
  const bytes = inventory.reduce((sum, record) => sum + (record.bytes ?? 0), 0);
  const missing = inventory.filter(record => record.bytes === null).length;
  write(`${existing.length} registered lane worktree(s), ${bytes} bytes measured${missing ? `, ${missing} unmeasured` : ''}`);
  const { availableBytes } = observe(root);
  if (availableBytes < advisoryBytes) {
    write(`WARNING: ${availableBytes} bytes are free for new lane worktrees, below the ${advisoryBytes} bytes advisory threshold.`);
  }
  return inventory;
}

async function hasOpenHandles(path) {
  if (process.platform !== 'linux') throw new Error('system-wide handle observation requires Linux');
  const args = ['-nP', '-t', '+w', '+D', path];
  const [command, ...argv] = process.geteuid() === 0 ? ['lsof', ...args] : ['sudo', '-n', '--', 'lsof', ...args];
  const foundPid = output => /^\d+$/mu.test(output ?? '');
  try {
    const { stdout, stderr } = await exec(command, argv, { timeout: 20_000 });
    if (foundPid(stdout)) return true;
    if (!stderr.trim() && !stdout.trim()) return false;
  } catch (error) {
    // +D may find a holder for only some directory entries and still exit 1.
    if (foundPid(error.stdout)) return true;
    if (error.code === 1 && !error.signal && !error.stdout?.trim() && !error.stderr?.trim()) return false;
  }
  throw new Error('handle observation unavailable');
}

const within = (ancestor, path) => path === ancestor || path.startsWith(ancestor + sep);
const nullList = stdout => stdout.split('\0').filter(Boolean);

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

async function closeReleasedWorktree({ record, git, gitBytes, main, common, isInUse, measure, assertOwned }) {
  const { path } = record;
  const parent = dirname(path);
  const legacyParent = parent === legacyLaneRoot(main);
  if ((legacyParent && !(await observeDirectory(dirname(parent)))?.isDirectory())
    || !(await observeDirectory(parent))?.isDirectory()
    || !(await observeDirectory(path))?.isDirectory() || !(await observeDirectory(join(path, '.git')))?.isFile()) {
    throw new Error('registered lane worktree location is unavailable');
  }
  const registrations = (await git(['worktree', 'list', '--porcelain', '-z'], main)).split('\0\0');
  const fields = registrations.map(nullList).find(fields => fields[0] === `worktree ${path}`);
  if (!fields?.includes('detached') || fields.some(field => /^(?:locked|prunable)(?: |$)/u.test(field))) {
    throw new Error('registered lane must have an unlocked detached Git worktree');
  }
  await verifyNoMounts(path);
  if (await isInUse(path)) throw new Error('registered lane worktree is in use');

  const head = fields.find(field => field.startsWith('HEAD '))?.slice(5);
  if (!head || !(await git(['for-each-ref', '--count=1', `--contains=${head}`, 'refs/heads', 'refs/tags'], main)).trim()) {
    throw new Error('worktree HEAD must be retained by a branch or tag');
  }
  if ((await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], path)).trim() !== common) {
    throw new Error('registered lane belongs to a different Git repository');
  }
  const readSnapshot = async () => {
    const stage = nullList(await git(['ls-files', '--stage', '-z'], path));
    if (stage.some(item => item.startsWith('160000 '))) throw new Error('unclassified submodule in registered lane worktree');
    const indexedChanges = nullList(await git(['diff', '--cached', '--name-only', '--no-renames', '-z', head, '--'], path));
    if (indexedChanges.some(protectedName)) {
      throw new Error('protected or unclassified content in registered lane worktree');
    }
    const protectedPaths = [];
    for (const item of nullList(await git(['ls-files', '-t', '-z'], path))) {
      const file = item.slice(2);
      if (!protectedName(file)) continue;
      if (!item.startsWith('S ') || await observeDirectory(join(path, file))) {
        throw new Error('protected or unclassified content in registered lane worktree');
      }
      protectedPaths.push(`:(exclude,literal)${file}`);
    }
    const untracked = nullList(await git(['ls-files', '--others', '-z'], path));
    const scratch = [];
    for (const file of untracked) {
      if (!file.startsWith(scratchPrefix) || !scratchEvidence.test(file) || protectedName(file) || protectedScratchName.test(file)) {
        throw new Error('protected or unclassified content in registered lane worktree');
      }
      const info = await lstat(join(path, file));
      if (!info.isFile() || info.nlink !== 1) throw new Error('protected or unclassified content in lane scratch');
      scratch.push({ file, ino: info.ino, ctimeMs: info.ctimeMs, size: info.size });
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
  const latest = await readSnapshot();
  if (!latest.patch.equals(snapshot.patch) || !latest.staged.equals(snapshot.staged)
    || JSON.stringify(latest.scratch) !== JSON.stringify(snapshot.scratch)) {
    throw new Error(`worktree changed during archive; preserved ${archive}`);
  }
  const bytes = await measure(path).catch(() => null);
  await verifyNoMounts(path);
  if (await isInUse(path)) throw new Error(`worktree became active; preserved ${archive}`);
  if ((await git(['rev-parse', '--verify', 'HEAD^{commit}'], path)).trim() !== head) {
    throw new Error(`worktree HEAD changed; preserved ${archive}`);
  }
  assertOwned();
  await git(['worktree', 'remove', '--force', '--', path], main);
  return { ...record, archive, bytes };
}

export async function runLaneWorktreeCommand({ args, repo = process.cwd(), env = process.env,
  now = () => new Date(), observe = observeWorkerFilesystem, measure = measureBytes,
  isInUse = hasOpenHandles, write = console.error, includeInventory = true }) {
  const [operation, lane, ...options] = args;
  if (operation === 'create' && (typeof lane !== 'string' || !lanePattern.test(lane))) {
    throw new Error('invalid lane name');
  }
  if ((['list', 'sweep'].includes(operation) && lane !== undefined)
    || (['release', 'remove'].includes(operation) && (!lane || options.length))
    || !['create', 'list', 'release', 'remove', 'sweep'].includes(operation)) {
    throw new Error('usage: laneWorktree.mjs list | create <lane> [--sparse=<repo-directory>] | release <path> | remove <path> | sweep');
  }
  const sparse = options.map(option => {
    if (!option.startsWith('--sparse=')) throw new Error(`unsupported lane worktree option ${option}`);
    const value = option.slice('--sparse='.length);
    if (!value || isAbsolute(value) || value.split(/[\\/]/u).includes('..')) {
      throw new Error('invalid sparse worktree directory');
    }
    return value;
  });
  const gitEnv = { ...env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete gitEnv[name];
  const gitBytes = async (argv, cwd = repo) => (await exec('git', argv, {
    cwd, env: gitEnv, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer',
  })).stdout;
  const git = async (argv, cwd) => (await gitBytes(argv, cwd)).toString('utf8');
  const listings = await git(['worktree', 'list', '--porcelain', '-z']);
  const first = listings.split('\0')[0];
  const main = first.slice('worktree '.length);
  if (!first.startsWith('worktree ') || !isAbsolute(main)) throw new Error('main worktree not found');
  const common = (await git(['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
  const root = dirname(main);
  const registry = join(common, registryName);
  const existing = await loadRegistry(registry, main);
  if (operation === 'list') return existing;
  const inventory = operation === 'create' || (operation === 'sweep' && includeInventory)
    ? await reportPressure({ existing, root, observe, measure, write, now }) : [];
  if (operation === 'sweep' && !existing.some(record => record.releasedAt)) {
    return { inventory, removed: [], held: [] };
  }

  return await withWorkspaceBundleLock(async ({ assertOwned }) => {
    const current = await loadRegistry(registry, main);
    if (operation !== 'create') {
      const selected = operation === 'sweep' ? current.filter(record => record.releasedAt)
        : current.filter(record => record.path === normalize(lane) || record.lane === lane);
      if (operation !== 'sweep' && selected.length !== 1) throw new Error('not a registered lane worktree');
      if (operation === 'release') {
        const [record] = selected;
        const released = { ...record, releasedAt: record.releasedAt ?? now().toISOString() };
        assertOwned();
        await publishRegistry(registry, current.map(item => item === record ? released : item));
        return released;
      }
      const removed = [];
      const held = [];
      let remaining = current;
      for (const record of selected) {
        assertOwned();
        let result;
        try {
          result = await closeReleasedWorktree({ record, git, gitBytes, main, common, isInUse, measure, assertOwned });
        } catch (error) {
          if (operation === 'remove') throw error;
          held.push({ lane: record.lane, path: record.path, reason: error.message });
          continue;
        }
        assertOwned();
        remaining = remaining.filter(item => item !== record);
        await publishRegistry(registry, remaining);
        removed.push(result);
      }
      return operation === 'remove' ? removed[0] : { inventory, removed, held };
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
      await git(['worktree', 'add', '--detach', ...(sparse.length ? ['--no-checkout'] : []), '--', path, record.base]);
      if (sparse.length) {
        await git(['sparse-checkout', 'set', '--cone', '--', ...sparse], path);
        await git(['checkout', '--detach', record.base], path);
      }
    } catch (error) {
      if (!await observeDirectory(path)) await publishRegistry(registry, current);
      else write(`Lane worktree creation incomplete; preserved reservation for ${path}`);
      throw error;
    }
    return record;
  }, { lockPath: `${registry}.lock`, env, wait: operation !== 'sweep' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await runLaneWorktreeCommand({ args: process.argv.slice(2) })));
  } catch (error) {
    console.error(`[lane-worktree] ${error.message}`);
    process.exitCode = 1;
  }
}
