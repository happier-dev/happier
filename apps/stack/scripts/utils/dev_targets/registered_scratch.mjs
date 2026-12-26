import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL as NodeURL } from 'node:url';
import { removeOwnedDirectorySync } from '../fs/fs.mjs';
import {
  createHappierTempDir, getHappierTempDirOwnerPath, getHappierTempRoot, prepareHappierTempDirOwnerCleanup,
  readHappierTempDirOwnerForDirectory, readHappierTempDirOwnerLiveness,
} from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { reapCompletedCommandTempRoot, reapHistoricalTempRoots } from './historical_temp_roots.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from '../../../../../scripts/workspaces/controllerDiskFloorBytes.mjs';

const scratchPurposes = new Set(['commit-scratch', 'export-scratch', 'hstack-qa-browser']);
const nativeCustody = fileURLToPath(new NodeURL('./remote_execution_custody.sh', import.meta.url));

function observeAvailableSpace(root) {
  const { bavail, bsize } = statfsSync(root);
  return { availableBytes: bavail * bsize };
}

function isPrivateDirectory(info, uid, device) {
  return info?.isDirectory() && info.dev === device && info.uid === uid && (info.mode & 0o077) === 0;
}

function listAbandonedTestRoots(parent) {
  const result = spawnSync('/bin/bash', [nativeCustody, 'list-abandoned-test-temp-roots', '-', '-'], {
    env: { ...process.env, TMPDIR: parent }, encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`Test-root custody unavailable in ${parent} (status ${result.status ?? result.signal}): ${result.stderr?.trim() ?? ''}`);
  return result.stdout.split('\0').filter(Boolean);
}

const retiredReviewSuffix = '.happier-retired-review';
const gitRevision = /^[a-f0-9]{40,64}$/;

function worktreeGit(directory, args) {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function hasDisposableWorktreeContents(repo, directory, revision) {
  return worktreeGit(directory, ['rev-parse', '--abbrev-ref', 'HEAD']) === 'HEAD'
    && worktreeGit(directory, ['rev-parse', 'HEAD']) === revision
    && Boolean(worktreeGit(repo, ['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${revision}`]))
    && !worktreeGit(directory, ['status', '--porcelain=v1', '--untracked-files=all', '--ignored']);
}

/** Called by the dedicated review producer after its callback stops publishing
 * work into this checkout. Generically idle worktrees have no such authority. */
export function retireDisposableReviewWorktree(repo, directory, revision) {
  if (process.platform !== 'linux' || !gitRevision.test(revision)) return;
  const info = lstatSync(directory, { throwIfNoEntry: false });
  if (!isPrivateDirectory(info, process.getuid(), lstatSync(dirname(directory)).dev)) return;
  if (!hasDisposableWorktreeContents(repo, directory, revision)) return;
  writeFileSync(directory + retiredReviewSuffix, `${revision} ${info.dev}:${info.ino}\n`, { flag: 'wx', mode: 0o600 });
}

export function clearDisposableReviewRetirement(directory) {
  rmSync(directory + retiredReviewSuffix, { force: true });
}

function readOwnedMarker(path, uid) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || info.uid !== uid || (info.mode & 0o077) !== 0) return null;
  try { return { text: readFileSync(path, 'utf8'), identity: `${info.dev}:${info.ino}:${info.ctimeMs}` }; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function addRetiredReviewWorktrees(candidates, parent, repo, uid, device) {
  for (const name of readdirSync(parent)) {
    if (!name.endsWith(retiredReviewSuffix)) continue;
    const markerPath = join(parent, name);
    const directory = join(parent, name.slice(0, -retiredReviewSuffix.length));
    if (dirname(directory) !== parent) continue;
    const info = lstatSync(directory, { throwIfNoEntry: false });
    if (!isPrivateDirectory(info, uid, device)) continue;
    const marker = readOwnedMarker(markerPath, uid);
    const [revision, retiredIdentity] = marker?.text.trim().split(' ') ?? [];
    if (!gitRevision.test(revision ?? '') || retiredIdentity !== `${info.dev}:${info.ino}`) continue;
    candidates.set(directory, {
      mtimeMs: info.mtimeMs,
      stillEligible: () => readOwnedMarker(markerPath, uid)?.identity === marker.identity
        && hasDisposableWorktreeContents(repo, directory, revision),
      remove: () => {
        worktreeGit(repo, ['worktree', 'remove', '--', directory]);
        clearDisposableReviewRetirement(directory);
      },
    });
  }
}

export async function reclaimRegisteredScratch(root, { observe = observeAvailableSpace, procRoot = '/proc', worktreeRepo } = {}) {
  if (process.platform !== 'linux') return;
  const underPressure = () => observe(root).availableBytes < CONTROLLER_DISK_FLOOR_BYTES;
  const pressure = underPressure();
  const parent = realpathSync(root);
  const namespace = getHappierTempRoot(parent);
  const info = lstatSync(namespace, { throwIfNoEntry: false });
  const device = lstatSync(parent).dev;
  const uid = process.getuid();
  const candidates = new Map();
  if (isPrivateDirectory(info, uid, device)) {
    for (const name of readdirSync(namespace)) {
      const directory = join(namespace, name);
      const stat = lstatSync(directory, { throwIfNoEntry: false });
      if (!isPrivateDirectory(stat, uid, device)) continue;
      const owner = readHappierTempDirOwnerForDirectory(directory, uid);
      if (!scratchPurposes.has(owner?.purpose) || readHappierTempDirOwnerLiveness(owner) !== 'gone') continue;
      const pressureOnly = owner.purpose !== 'commit-scratch';
      if (pressureOnly && !pressure) continue;
      candidates.set(directory, {
        pressureOnly,
        mtimeMs: stat.mtimeMs,
        cleanup: prepareHappierTempDirOwnerCleanup(directory, uid),
      });
    }
  }
  for (const directory of pressure ? listAbandonedTestRoots(parent) : []) {
    if (dirname(directory) !== parent) continue;
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!isPrivateDirectory(stat, uid, device)) continue;
    const markerPath = join(directory, '.happier-test-temp-owner');
    const marker = readOwnedMarker(markerPath, uid);
    if (!marker) continue;
    candidates.set(directory, { mtimeMs: stat.mtimeMs, pressureOnly: true,
      stillEligible: () => readOwnedMarker(markerPath, uid)?.identity === marker.identity,
    });
  }
  if (pressure && worktreeRepo) addRetiredReviewWorktrees(candidates, parent, worktreeRepo, uid, device);
  const registeredDirectories = [...candidates.keys()].sort((left, right) =>
    candidates.get(left).mtimeMs - candidates.get(right).mtimeMs || left.localeCompare(right));
  const sweep = await reapHistoricalTempRoots(parent, procRoot, {
    ownerUid: uid, minimumAgeMs: null, singleDevice: true, registeredDirectories,
    retainCandidate: directory => (candidates.get(directory).pressureOnly !== false && !underPressure())
      || candidates.get(directory).stillEligible?.() === false,
    removeCandidate: directory => {
      const remove = candidates.get(directory).remove;
      if (remove) remove();
      else removeOwnedDirectorySync(directory, { force: false });
    },
  });
  await Promise.all(sweep.reclaimedDirectories.map(directory => candidates.get(directory).cleanup?.()));
}

export function reclaimScratchBeforeAllocation(root, options) {
  return reclaimRegisteredScratch(root, options).catch(error => console.error(`[scratch-reclaim] ${error.message}`));
}

export function allocateRegisteredScratch(purpose, root = tmpdir(), prefix = purpose + '-') {
  if (!scratchPurposes.has(purpose)) throw new Error(`Unknown scratch purpose ${purpose}`);
  if (process.platform !== 'linux') return mkdtempSync(join(root, prefix));
  return createHappierTempDir({ purpose, root });
}

export function removeRegisteredScratch(directory) {
  removeOwnedDirectorySync(directory);
  if (process.platform === 'linux' && readHappierTempDirOwnerForDirectory(directory, process.getuid())) {
    rmSync(getHappierTempDirOwnerPath(directory), { force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , operation, directory] = process.argv;
  if (process.argv.length !== 4) {
    throw new Error('Expected an operation and a temporary directory');
  }
  if (operation === '--retire-command-temp-root') {
    reapCompletedCommandTempRoot(directory).then(
      () => { void reclaimScratchBeforeAllocation(dirname(directory)); },
      (error) => { console.error(error); process.exitCode = 1; },
    );
  } else {
    throw new Error('Unknown temporary storage operation: ' + operation);
  }
}
