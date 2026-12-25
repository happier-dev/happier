#!/usr/bin/env node
// Runs work of the exact tree runner and of the type comparison on another computer: picks one, sends the
// Git objects and the tools, prepares a checkout there and returns the result. It has no use by hand.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TEST_FILE_RE } from '../testing/lib/testFileNames.mjs';
import { COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, COMMIT_TYPE_COHERENCE_WORKTREE_SLOTS as EXACT_GATE_WORKTREE_SLOTS, isTypeScriptCompilationClass, coherenceAdmissionProjects, supportsFocusedTestTools } from '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { claimFocusedWorktree } from '../../apps/stack/scripts/utils/dev_targets/focused_worktree_pool.mjs';
import { CLI_SOURCE_ONLY_PREPARATION } from '../../apps/cli/scripts/vitestPreparation.mjs';
import { removeOwnedDirectorySync } from '../../apps/stack/scripts/utils/fs/fs.mjs';
import { getForegroundCommandResult, redactFailureDiagnostic, runCaptureResult, spawnForegroundCommand } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { classifyDevTargetSshDiagnostic } from '../../apps/stack/scripts/utils/dev_targets/ssh_transport.mjs';
import { WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE, callerHoldsWorkspaceBundleLock,
  isWorkspaceBundleLockActive, withWorkspaceBundleLock } from './workspaceBundleLock.mjs';
import { BOARD_PATH, commitLane } from '../board/postBoardEntry.mjs';
import { workspaceSourcePackageClosure } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import {
  affectsBundledPluginCompile, readCommitTreeWorkspacePackages, selectCommitTreeEntryGraphs,
  ROLLING_ENTRY_LOAD_RESULT, reportRollingEntryLoadDiskRefusal,
} from './commitTreeEntryLoads.mjs';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
import { COMMIT_GATE_DISK_LOW } from './commitGateScratch.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from './controllerDiskFloorBytes.mjs';
import { createFileChangeObserver } from '../../packages/cli-common/fileChangeObserver.mjs';

const ROLLING_NOTICE_OWNER = 'P03 ORCH';
const ROLLING_INFO_AGE_MS = 30 * 60 * 1000;
const rollingHeadSuperseded = Symbol('rolling HEAD superseded');
const WORKER_ROUND_SUPERSEDED = 'worker-round-superseded';
const BROAD_REPLAY_PATH = /^(?:(?:apps|packages|scripts)\/.*\.(?:[cm]?[jt]sx?|json)$|pnpm-(?:lock|workspace)\.yaml$|[^/]+\.(?:json|d\.[cm]?ts)$|\.npmrc$|\.github\/feature-policy\/|patches\/)/u;
/** App workspaces the rolling HEAD typecheck follows, one scope each. */
export const ROLLING_APP_SCOPES = Object.freeze(['apps/server', 'apps/cli', 'apps/ui']);
// Highest reading of one process over 12,502 roots, nl2, 2026-12-23. A part needs at most that much.
const COHERENCE_PROCESS_MEMORY_KIB = 48 * 1024 * 1024;
const RUNTIME_ENTRY_LANE = 'entryloads';
const LINUX_GIT_WORKERS = ['nl1', 'windows2-linux', 'mac3-linux', 'nl3', 'nl2', 'nl4', 'linux1'];
const LINUX_EXACT_GIT_WORKERS = [...LINUX_GIT_WORKERS, 'windows1-linux'];
const CHANGED_TESTS_LANE = 'changed-tests';
// These suites exercise flock directly or through a cold Git worker. Their
// local SSH fixtures run on the test host, even when they name a Linux peer.
const FLOCK_TESTS = new Set([
  'apps/stack/scripts/admission_convoy.test.mjs',
  'apps/stack/scripts/dev_target_control.test.mjs',
  'apps/stack/scripts/native_admission_capacity.test.mjs',
  'apps/stack/scripts/preferred_execution_launcher.test.mjs',
  'apps/stack/scripts/utils/dev_targets/controller_coalescing.test.mjs',
  'apps/stack/scripts/utils/dev_targets/dispatch_reservation_custody.test.mjs',
  'apps/stack/scripts/utils/proc/admission_broker.test.mjs',
  'scripts/git/commitFromPrivateIndex.test.mjs',
  'scripts/testing/runExactTree.test.mjs',
  'scripts/workspaces/commitPackageTypecheck.test.mjs',
]);
const COHERENCE_LANE = 'coherence';
const EXACT_TESTS_LANE = 'exact-tests';
const EXACT_TURN_LANES = new Set([
  RUNTIME_ENTRY_LANE, COHERENCE_LANE, EXACT_TESTS_LANE, 'replay',
  ...ROLLING_APP_SCOPES.map(scope => `replay-${scope.slice('apps/'.length)}`),
]);

function exactWorkerTurnRef(ref, lane) {
  const match = /^rolling-([a-z-]+)-turn\/([a-f0-9-]{36})$/u.exec(ref ?? '');
  return Boolean(match && EXACT_TURN_LANES.has(match[1]) && (lane === undefined || match[1] === lane));
}

const acceptsExactWorkerRef = (ref, lane) => ref === `rolling-${lane}` || exactWorkerTurnRef(ref, lane);

const COHERENCE_CHECKER = 'scripts/workspaces/checkCommitTypeCoherence.mjs';
export const COMMIT_COHERENCE_RESULT = 'HAPPIER_COMMIT_COHERENCE ';
const COHERENCE_TOOL_PATHS = ['apps/ui/scripts/uiTypedRoutesDeclaration.mjs'];
const isAppScope = dir => ROLLING_APP_SCOPES.includes(dir);
const nulList = text => text.split('\0').filter(Boolean);

// A committer's private index (GIT_INDEX_FILE) or repository overrides must never reach the
// worktree's own index: `read-tree --reset -u` would rewrite the caller's packet.
const gitEnv = () => {
  const env = { ...process.env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[name];
  return env;
};

function gitAt(repo) {
  return (args, options = {}) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 2 ** 31 - 1, env: gitEnv(), ...options });
}

function typecheckTreeCommit(git, tree, ...parents) {
  const env = { ...gitEnv(), GIT_AUTHOR_NAME: 'rolling-typecheck', GIT_AUTHOR_EMAIL: 'rolling-typecheck@invalid', GIT_AUTHOR_DATE: '1970-01-01T00:00:00Z',
    GIT_COMMITTER_NAME: 'rolling-typecheck', GIT_COMMITTER_EMAIL: 'rolling-typecheck@invalid', GIT_COMMITTER_DATE: '1970-01-01T00:00:00Z' };
  return git(['commit-tree', tree, ...parents.filter(Boolean).flatMap(parent => ['-p', parent]), '-m', `rolling typecheck tree ${tree}`], { env }).trim();
}

/** One batched object read: `undefined` for an absent spec, otherwise the blob text. */
export function readBlobs(repo, specs, { binary = false } = {}) {
  if (!specs.length) return [];
  const batch = execFileSync('git', ['cat-file', '--batch'], { cwd: repo, env: gitEnv(), input: `${specs.join('\n')}\n`, maxBuffer: 2 ** 31 - 1 });
  const blobs = [];
  for (let offset = 0; offset < batch.length;) {
    const headerEnd = batch.indexOf(10, offset);
    const header = batch.subarray(offset, headerEnd).toString('utf8');
    if (header.endsWith(' missing')) { blobs.push(undefined); offset = headerEnd + 1; continue; }
    const size = Number(header.split(' ')[2]);
    const bytes = batch.subarray(headerEnd + 1, headerEnd + 1 + size);
    blobs.push(binary ? bytes : bytes.toString('utf8'));
    offset = headerEnd + 1 + size + 1;
  }
  return blobs;
}

/** One state directory per host and repository for exact-tree results, replays, and rolling verdicts. */
export function commitPackageTypecheckStateDir(repo, env = process.env) {
  if (env.HAPPIER_COMMIT_TYPECHECK_DIR) return resolve(env.HAPPIER_COMMIT_TYPECHECK_DIR);
  const common = realpathSync(resolve(repo, gitAt(repo)(['rev-parse', '--git-common-dir']).trim()));
  const slug = `${basename(resolve(common, '..'))}-${createHash('sha256').update(common).digest('hex').slice(0, 12)}`;
  return join(homedir(), '.happier-stack', 'cache', 'commit-typecheck', slug);
}

function ensureWorktree(repo, worktree, log, rev = 'HEAD') {
  if (existsSync(join(worktree, '.git'))) return;
  mkdirSync(resolve(worktree, '..'), { recursive: true });
  const git = gitAt(repo);
  const reason = 'commit package typecheck (scripts/workspaces/commitPackageTypecheck.mjs)';
  const force = [];
  const path = join(realpathSync(dirname(worktree)), basename(worktree));
  const registration = git(['worktree', 'list', '--porcelain', '-z']).split('\0\0')
    .map(row => row.split('\0')).find(([field]) => field.startsWith('worktree ') && resolve(field.slice('worktree '.length)) === path);
  const owned = registration?.includes(`locked ${reason}`);
  const entry = lstatSync(worktree, { throwIfNoEntry: false });
  // An interrupted checkout can leave files without a Git link. Preserve them
  // under the pool lock, without displacing another owner's registration.
  if (entry?.isDirectory() && (!registration || owned)) {
    const preserved = `${worktree}.interrupted-${randomUUID()}`;
    renameSync(worktree, preserved);
    log(`[commit-package-typecheck] preserved interrupted checkout at ${preserved}`);
  }
  if (owned && (!entry || entry.isDirectory())) force.push('--force', '--force');
  else if (!entry && registration?.some(field => field.startsWith('prunable '))) force.push('--force');
  git(['worktree', 'add', '--detach', '--lock', '--reason', reason, ...force, worktree, rev]);
}


// Preparation verifies generated outputs even when the dependency installation is current.
const DEPENDENCY_PREPARATION_INPUT = /(?:^|\/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^patches\/|^apps\/server\/prisma\/(?:[^/]+\/)?schema\.prisma$/u;
const MANIFEST_INSTALL_FIELDS = [
  'name', 'version', 'private', 'dependencies', 'devDependencies', 'optionalDependencies',
  'peerDependencies', 'peerDependenciesMeta', 'bin', 'workspaces', 'resolutions', 'overrides',
  'pnpm', 'packageManager', 'engines', 'os', 'cpu', 'flat', 'bundleDependencies', 'bundledDependencies',
];
function stableManifestJson(value) {
  if (Array.isArray(value)) return value.map(stableManifestJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableManifestJson(value[key])]));
  }
  return value;
}
function manifestInstallSignature(raw, isRoot) {
  const manifest = JSON.parse(raw);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new SyntaxError('manifest must be a JSON object');
  }
  const inputs = Object.fromEntries(MANIFEST_INSTALL_FIELDS.filter(field => Object.hasOwn(manifest, field))
    .map(field => [field, manifest[field]]));
  if (manifest.directories?.bin != null) inputs.directories = { bin: manifest.directories.bin };
  const scripts = Object.fromEntries(['preinstall', 'install', 'postinstall', ...(isRoot ? ['prepublish', 'prepare'] : [])]
    .filter(stage => Object.hasOwn(manifest.scripts ?? {}, stage)).map(stage => [stage, manifest.scripts[stage]]));
  if (Object.keys(scripts).length) inputs.scripts = scripts;
  return createHash('sha256').update(JSON.stringify(stableManifestJson(inputs))).digest('hex');
}
const compileEnvOf = (env, privateWorktree, { borrowed = false } = {}) => {
  const compileEnv = { ...env };
  // Inherited dependency custody ends at the original checkout. Keep custody
  // only when the dependency owner prepared this compiler's worktree.
  if (privateWorktree) {
    compileEnv.HAPPIER_STACK_REPO_DIR = privateWorktree;
    if (!borrowed) {
      delete compileEnv.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR;
      delete compileEnv.HAPPIER_ROUTED_VALIDATION_BORROWED;
      delete compileEnv.HAPPIER_BUILD_DEPENDENCY_CUSTODY;
    }
    // Admission keeps the worktree locked for the whole run. Passing its
    // lease to declaration builders would make them see a package writer
    // and refuse to wait for a busy shared output.
    const worktreeLock = join(dirname(privateWorktree), 'worktree.lock');
    const held = env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD;
    if (held && callerHoldsWorkspaceBundleLock(worktreeLock, held)) delete compileEnv.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD;
    if (env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES) {
      const leases = JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES)
        .filter(value => !callerHoldsWorkspaceBundleLock(worktreeLock, value));
      if (leases.length) compileEnv.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES = JSON.stringify(leases);
      else delete compileEnv.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES;
    }
  }
  delete compileEnv.HAPPIER_TYPECHECK_REPORT_DIR;
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete compileEnv[name];
  return compileEnv;
};

/** Moves the warm worktree to a tree (the caller holds the worktree lock). */
function moveWorktree({ repo, state, log, worktreeRev }, treeId) {
  const worktree = join(state, 'worktree');
  ensureWorktree(repo, worktree, log, worktreeRev);
  const currentPath = join(state, 'worktree-tree');
  writeFileSync(currentPath, '');
  // The caller holds the worktree lock, and only its holder runs git in this worktree, so an index.lock
  // here was left by a check killed inside git (2026-11-16: every pass exited 2 for hours after one).
  const git = gitAt(worktree);
  const indexLock = join(git(['rev-parse', '--absolute-git-dir']).trim(), 'index.lock');
  if (existsSync(indexLock)) {
    log(`[commit-package-typecheck] removing ${indexLock} left by an interrupted check`);
    rmSync(indexLock, { force: true });
  }
  git(['read-tree', '--reset', '-u', treeId]);
  // Tooling pins its product dependencies to Git HEAD. A packet may supply a
  // raw tree, so give it a commit in this worker's detached HEAD.
  if (git(['rev-parse', 'HEAD^{tree}']).trim() !== treeId) {
    git(['update-ref', '--no-deref', 'HEAD', typecheckTreeCommit(git, treeId)]);
  }
  writeFileSync(currentPath, treeId);
}

/**
 * The warm worktree's dependencies, installed once per dependency generation (the manifests, lockfile, workspace file
 * and patches), plus the selected Prisma schemas, by the canonical bootstrap owner. Returns
 * `(treeId) => prepared`. The worker runs it as its own step before the compile (P03-GATE-TC 2026-11-18: inside the
 * admitted compile, a cold install made the gate's compile identity record a 15.26 GiB peak for a 1-6 GiB compile).
 * The caller holds the worktree lock.
 */
export function treeDependencyPreparer({ repo, state, env = process.env, log = () => {}, bootstrap, worktreeRev = 'HEAD' }) {
  const git = gitAt(repo);
  const worktree = join(state, 'worktree');
  const install = bootstrap ?? (() => execFileSync(process.execPath, [join(worktree, 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs'),
    '--validation-kind=typecheck', '--component-relative-dir=', `--repo-dir=${worktree}`, '--execution-placement=local'],
  { cwd: worktree, env: compileEnvOf(env, worktree), stdio: ['ignore', 'ignore', 'inherit'] }));
  const generationPath = join(state, 'dependencies-generation');
  const manifestDigestCache = new Map();
  const generation = treeId => {
    const entries = nulList(git(['ls-tree', '-r', '-z', '--full-tree', treeId]))
      .filter(entry => DEPENDENCY_PREPARATION_INPUT.test(entry.slice(entry.indexOf('\t') + 1)));
    const parsed = entries.map(entry => {
      const tab = entry.indexOf('\t');
      const path = entry.slice(tab + 1);
      const oid = entry.slice(0, tab).split(' ')[2];
      return { entry, path, oid, isManifest: path === 'package.json' || path.endsWith('/package.json') };
    });
    const uncached = [];
    for (const item of parsed) {
      if (!item.isManifest) continue;
      const cacheKey = `${item.path === 'package.json' ? '1' : '0'}:${item.oid}`;
      if (!manifestDigestCache.has(cacheKey)) {
        manifestDigestCache.set(cacheKey, null);
        uncached.push({ cacheKey, item });
      }
    }
    if (uncached.length) {
      const blobs = readBlobs(repo, uncached.map(({ item }) => item.oid));
      for (const [index, { cacheKey, item }] of uncached.entries()) {
        const raw = blobs[index];
        try {
          if (raw === undefined) throw new Error('missing manifest blob');
          manifestDigestCache.set(cacheKey, manifestInstallSignature(raw, item.path === 'package.json'));
        } catch {
          // Malformed or unreadable manifests fail closed to raw blob identity.
          manifestDigestCache.set(cacheKey, `raw:${item.oid}`);
        }
      }
    }
    return createHash('sha256').update(parsed.map(item => {
      if (!item.isManifest) return item.entry;
      const cacheKey = `${item.path === 'package.json' ? '1' : '0'}:${item.oid}`;
      return `pkg:${item.path}:${manifestDigestCache.get(cacheKey)}`;
    }).join('\0')).digest('hex');
  };
  const matchesGeneration = treeId => {
    let expected;
    return candidate => {
      if (!existsSync(join(candidate, 'worktree', 'node_modules')) || !existsSync(join(candidate, 'worktree', '.git'))) return false;
      let installed;
      try { installed = readFileSync(join(candidate, 'dependencies-generation'), 'utf8').trim(); }
      catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
      return installed === (expected ??= generation(treeId));
    };
  };
  const prepared = treeId => matchesGeneration(treeId)(state);
  const prepare = treeId => {
    if (prepared(treeId)) return false;
    moveWorktree({ repo, state, log, worktreeRev }, treeId);
    rmSync(generationPath, { force: true });
    install();
    writeFileSync(generationPath, generation(treeId));
    return true;
  };
  prepare.prepared = prepared;
  prepare.publishedInstall = async tree => {
    // The dependency view only borrows into a worktree without its own install.
    if (existsSync(join(worktree, 'node_modules'))) return;
    const { isRoutedCommandScratch } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
    if (!isRoutedCommandScratch(env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP)) return;
    const { exactRevisionInstalls } = await import('../testing/lib/exactTreeInput.mjs');
    const { basisInstallDiskDemand, hasPublishedBasisInstall } = await import('../../apps/stack/scripts/build/source_revision_install_disk.mjs');
    const identities = await exactRevisionInstalls({ repo, green: tree }, readBlobs);
    const install = basisInstallDiskDemand(identities[tree], env);
    if (await hasPublishedBasisInstall(install)) return install.identity;
  };
  prepare.matchesGeneration = matchesGeneration;
  return prepare;
}

// Admission owns the worktree lock for this entire step. A stale generation
// gets one local bootstrap before compilation, using that same grant.
function prepareAdmittedCompilerWorktree(options, tree) {
  const prepare = treeDependencyPreparer(options);
  if (!prepare.prepared(tree)) {
    console.error(`reinstalling dependencies for ${tree.slice(0, 11)} because the worktree dependency generation changed before compilation`);
    prepare(tree);
  } else if (readFileSync(join(options.state, 'worktree-tree'), 'utf8').trim() !== tree) {
    moveWorktree(options, tree);
  }
}


const EMBEDDED_FEATURE_POLICIES_OUTPUT = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';

function featurePolicyInputsDigest(worktree, generator, env) {
  const hash = createHash('sha256');
  for (const [label, value] of [
    ['generator', existsSync(generator) ? readFileSync(generator) : null],
    ['preview', existsSync(join(worktree, '.github/feature-policy/preview.json'))
      ? readFileSync(join(worktree, '.github/feature-policy/preview.json')) : null],
    ['production', existsSync(join(worktree, '.github/feature-policy/production.json'))
      ? readFileSync(join(worktree, '.github/feature-policy/production.json')) : null],
    ['policyEnv', String(env?.HAPPIER_EMBEDDED_POLICY_ENV ?? '')],
    ['requirePolicy', String(env?.HAPPIER_REQUIRE_FEATURE_POLICY ?? '')],
  ]) {
    hash.update(label).update('\0');
    if (value === null) hash.update('missing');
    else hash.update(value);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function prepareExactTreeFeaturePolicies(worktree, env, stateDir = existsSync(join(dirname(worktree), 'worktree-tree')) ? dirname(worktree) : null) {
  const generator = join(worktree, 'packages/protocol/scripts/generate-embedded-feature-policies.mjs');
  if (!existsSync(generator)) return false;
  const outPath = join(worktree, EMBEDDED_FEATURE_POLICIES_OUTPUT);
  const markerPath = stateDir ? join(stateDir, 'feature-policies-generation') : null;
  const inputDigest = markerPath ? featurePolicyInputsDigest(worktree, generator, env) : null;
  if (markerPath && existsSync(outPath) && existsSync(markerPath)) {
    const outputDigest = createHash('sha256').update(readFileSync(outPath)).digest('hex');
    if (readFileSync(markerPath, 'utf8').trim() === `${inputDigest}:${outputDigest}`) return false;
  }
  execFileSync(process.execPath, [generator], { cwd: worktree, env, stdio: ['ignore', 'ignore', 'pipe'] });
  if (markerPath && existsSync(outPath)) {
    const outputDigest = createHash('sha256').update(readFileSync(outPath)).digest('hex');
    const temporary = `${markerPath}.${process.pid}.tmp`;
    writeFileSync(temporary, `${inputDigest}:${outputDigest}`);
    renameSync(temporary, markerPath);
  }
  return true;
}






function rollingVerdictIsOld(git, head) {
  return Date.now() - Number(git(['show', '-s', '--format=%ct', head]).trim()) * 1000 > ROLLING_INFO_AGE_MS;
}

function postRollingVerdict({ repo, git, head, kind, status, rows, subject, body, lane,
  noticeRevision = head, sender = 'P03-COMMIT-CHECKS', now = Date.now,
  priority = rollingVerdictIsOld(git, head) ? 'INFO'
    : status === 'RED' ? 'URGENT' : status === 'INCOMPLETE' ? 'HOLD' : 'CLAIM',
  post = entry => postBoardEntry(repo, entry) }) {
  const rowKeys = [...new Set(rows.map(row => JSON.stringify(row)))].sort();
  const key = createHash('sha256').update(JSON.stringify([kind, noticeRevision, status, rowKeys])).digest('hex');
  const stamp = new Date(now()).toISOString().replace('T', ' ').slice(0, 16);
  return post(`### ${stamp} UTC — ${sender} → ${lane || ROLLING_NOTICE_OWNER} — ${priority} — ${subject}\n\n`
    + `${body.trimEnd()}\n\n<!-- rolling-verdict:${key} -->\n\n`);
}

function postBoardEntry(repo, entry) {
  const temp = mkdtempSync(join(tmpdir(), 'happier-rolling-typecheck-post-'));
  try {
    writeFileSync(join(temp, 'entry.md'), entry);
    execFileSync(process.execPath, [join(repo, 'scripts/board/postBoardEntry.mjs'), join(repo, BOARD_PATH), join(temp, 'entry.md')], { cwd: repo, stdio: ['ignore', 'ignore', 'inherit'] });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}


/** The last checked HEAD; without a usable one (first run, rewritten history) the newest commit's parent. */
function rollingBase(repo, recorded, head) {
  const ancestor = recorded && spawnSync('git', ['merge-base', '--is-ancestor', recorded, head], { cwd: repo, env: gitEnv() }).status === 0;
  return ancestor ? recorded : gitAt(repo)(['rev-parse', `${head}^`]).trim();
}

const runtimeEntryVerdictPath = state => join(state, 'rolling-runtime-entry-loads.json');

class RollingEntryLoadAdmissionBlocked extends Error {}

// Both notices share the runtime verdict owner's lock. The file survives commit-triggered kicks.
async function publishRuntimeEntryLoadEpisode({ repo, state, head, baseline, error, env, post, log }) {
  const path = join(state, 'runtime-entry-loads-stall.json');
  let episode;
  try { episode = JSON.parse(readFileSync(path, 'utf8')); }
  catch (readError) { if (readError.code !== 'ENOENT') throw readError; }
  const write = () => {
    writeFileSync(`${path}.tmp`, JSON.stringify(episode));
    renameSync(`${path}.tmp`, path);
  };
  if (!episode) {
    if (!error) return;
    const base = rollingBase(repo, baseline, head);
    episode = {
      firstHead: head,
      backlog: Number(gitAt(repo)(['rev-list', '--count', '--first-parent', `${base}..${head}`]).trim()),
      blocked: error instanceof RollingEntryLoadAdmissionBlocked,
      detail: redactFailureDiagnostic(error.message, env).replace(/\s+/gu, ' ').slice(0, 600),
      posted: false,
    };
    write();
  }
  const git = gitAt(repo);
  const { firstHead, backlog } = episode;
  try {
    if (!episode.posted) {
      const subject = episode.blocked ? 'blocked on worker admission/HOLD' : 'stalled';
      await postRollingVerdict({ repo, git, head: firstHead, kind: 'runtime entry-load stall', status: 'INCOMPLETE',
        rows: [episode.detail], post, subject: `Runtime entry-load verdict ${subject} at ${firstHead.slice(0, 11)}`,
        body: `INCOMPLETE. First stalled revision: ${firstHead}. Backlog at onset: ${backlog} commit${backlog === 1 ? '' : 's'}. `
          + `${episode.detail} See the rolling log.` });
      episode.posted = true;
      write();
    }
    if (!error) {
      await postRollingVerdict({ repo, git, head, kind: 'runtime entry-load recovery', status: 'CLEAN',
        rows: [firstHead], post, subject: `Runtime entry-load verdict recovered at ${head.slice(0, 11)}`,
        body: `The verifier recorded a verdict for ${head}. The stall began at ${firstHead}.` });
      rmSync(path);
    }
  } catch (postError) {
    log(`[rolling-entry-loads] could not synchronize the stall notice for ${firstHead}: ${postError.message}`);
  }
}

export function readRollingRuntimeEntryVerdict({ repo, env = process.env }) {
  try { return JSON.parse(readFileSync(runtimeEntryVerdictPath(commitPackageTypecheckStateDir(repo, env)), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

/** Verify the newest exact tree. On red, probe the introducing commit against its own parent. */
export async function rollingRuntimeEntryLoads({ repo, head, env = process.env, log = console.error,
  post = entry => postBoardEntry(repo, entry), onAttribution, isCurrent = () => true, probe, transport }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  const git = gitAt(repo);
  const prior = readRollingRuntimeEntryVerdict({ repo, env });
  const base = rollingBase(repo, prior?.status === 'RED' ? prior.base : prior?.revision, head);
  const headTree = git(['rev-parse', `${head}^{tree}`]).trim();
  const rollingOwnsOutputs = git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim() === 'refs/heads/v0.3';
  const run = probe ?? runtimeEntryLoadWorker({ repo, state, env, log, toolingTree: headTree, transport, rollingOwnsOutputs });
  mkdirSync(state, { recursive: true });
  const episode = error => publishRuntimeEntryLoadEpisode({ repo, state, head, env, error, log, post,
    baseline: prior?.status === 'RED' && !prior.culprit ? prior.base : prior?.revision });
  const reason = value => redactFailureDiagnostic(value, env).replace(/\s+/gu, ' ').slice(0, 600);
  const record = (verdict, finding) => {
    const path = runtimeEntryVerdictPath(state);
    writeFileSync(`${path}.tmp`, JSON.stringify(verdict));
    renameSync(`${path}.tmp`, path);
    const introduced = verdict.culprit ? ` introduced by ${verdict.culprit}` : '';
    log(`[rolling-entry-loads] ${verdict.status} ${head}${introduced}${finding ? `: ${reason(finding)}` : ''}`);
  };
  let exactRed = false;
  try {
    // A first run has no verified base. While red, recheck the full graph set
    // so an unrelated commit cannot skip an inherited failure.
    const current = await run(base, head, prior?.status === 'GREEN' ? undefined : 'all');
    const failure = current.findings[0] ?? current.preexisting?.[0];
    let culprit;
    if (current.results.some(row => row.status === 'failed')) {
      if (!failure) throw new Error('an incomplete diagnostic cannot be attributed');
      const graph = current.results.find(row => row.status === 'failed' && failure.startsWith(`${row.graph}:`))?.graph;
      if (!graph) throw new Error(`could not match a failed graph to ${failure}`);
      record({ revision: head, base, status: 'RED' }, failure);
      exactRed = true;
      const judged = new Map([[headTree, current]]);
      let announced = false;
      const verdictAt = async revision => {
        if (!isCurrent()) return;
        const tree = git(['rev-parse', `${revision}^{tree}`]).trim();
        if (!judged.has(tree)) {
          if (!announced) {
            onAttribution?.(graph);
            announced = true;
          }
          judged.set(tree, await run(revision, revision, [graph]));
        }
        return judged.get(tree);
      };
      const hasFailure = verdict => [...verdict.findings, ...(verdict.preexisting ?? [])].includes(failure);
      let parent;
      let exact = current;
      if (prior && (prior.status === 'GREEN' || prior.culprit) && base !== head) {
        const revisions = git(['rev-list', '--first-parent', '--reverse', `${base}..${head}`]).trim().split('\n');
        let low = 0;
        let high = revisions.length - 1;
        while (low < high) {
          const mid = Math.floor((low + high) / 2);
          const verdict = await verdictAt(revisions[mid]);
          if (!verdict) return 10;
          if (hasFailure(verdict)) high = mid;
          else low = mid + 1;
        }
        culprit = revisions[low];
        parent = git(['rev-parse', `${culprit}^`]).trim();
        exact = await verdictAt(culprit);
        const previous = await verdictAt(parent);
        if (!exact || !previous) return 10;
        if (!hasFailure(exact) || hasFailure(previous)) {
          throw new Error(`unconfirmed first-parent transition for ${failure}`);
        }
      } else {
        // With no verified green, find a clear parent to seed the next range.
        for (culprit = head; ; culprit = parent) {
          [, parent] = git(['rev-list', '--first-parent', '--max-count=2', culprit]).trim().split('\n');
          if (!parent) break;
          const previous = await verdictAt(parent);
          if (!previous) return 10;
          if (!hasFailure(previous)) break;
          exact = previous;
        }
      }
      if (!isCurrent()) return 10;
      if (prior?.culprit !== culprit) {
        const rows = [...exact.findings, ...(exact.preexisting ?? [])];
        await postRollingVerdict({ repo, git, head: culprit, kind: 'runtime entry loads', status: 'RED', rows, post,
          lane: commitLane(git, culprit), subject: `Runtime entry loads failed for ${culprit.slice(0, 11)}`,
          body: `Fix forward from exact commit ${culprit}${parent ? `, checked against ${parent}` : ''}. The QA green pointer stays on the prior revision.\n`
            + rows.map(finding => `- ${finding.replace(/\s+/gu, ' ').slice(0, 350)}\n`).join('') });
      }
    }
    record({ revision: head, base, ...(culprit ? { status: 'RED', culprit } : { status: 'GREEN' }) }, culprit && failure);
    await episode();
    return culprit ? 10 : 0;
  } catch (error) {
    log(`[rolling-entry-loads] ${exactRed ? 'attribution incomplete' : 'not run'} ${head}: ${reason(error.message)}`);
    await episode(error);
    return exactRed ? 10 : 75;
  }
}

const WORKER_STATE = '.happier-stack/cache/commit-typecheck-worker';

const APP_TYPECHECK_COMMAND = ['pnpm', 'run', 'typecheck'];

// The executor owns the command pool, exclusions and connection addresses.
async function typecheckWorkerConnections(primary, env, resourceClass, includeDiskFloor, rankingScope, includeExecutorRepo = false, launcherRoot = primary) {
  const launcher = join(launcherRoot, 'apps/stack/bin/hstack-exec');
  const connections = new Map();
  if (process.platform === 'win32' || !existsSync(launcher)) return { connections, resourceClass };
  // The primary launcher ranks by the app's compiler class. A host may accept
  // that class but exclude generic compilation. Resolve its policy there too.
  if (isAppScope(rankingScope)) {
    const { resolvePackageCommandPolicy } = await import(pathToFileURL(join(primary, 'apps/stack/scripts/utils/dev_targets/remote_commands.mjs')).href);
    const policy = await resolvePackageCommandPolicy(APP_TYPECHECK_COMMAND, { repoRoot: primary, cwd: join(primary, rankingScope), env });
    resourceClass = policy.placementHeavyClass || policy.heavyClass;
  }
  const resourceFloors = includeDiskFloor || resourceClass === 'gate-entry-loads';
  const query = includeExecutorRepo ? '--execution-worker-endpoints'
    : resourceFloors ? '--execution-workers-with-resource-floors' : '--execution-workers-with-memory-floor';
  const queryArgument = `${query}=${resourceClass}`;
  let output;
  try {
    output = execFileSync(launcher, [queryArgument], { cwd: launcherRoot, env, encoding: 'utf8' });
  } catch (error) {
    // Older primary launchers reject this option before dispatch. Other usage
    // errors also use status 64, so require the refusal for this exact operand.
    const unknownOption = `[preferred-execution] unknown executor option: ${queryArgument}; command arguments belong after --`;
    if (includeExecutorRepo && error.status === 64 && error.stderr?.split('\n').includes(unknownOption)) {
      return { connections, resourceClass };
    }
    throw error;
  }
  const { parseExecutionWorkerConnections } = await import('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
  return { connections: parseExecutionWorkerConnections(output, { resourceFloors, endpoints: includeExecutorRepo }), resourceClass };
}

function describeEmptyGitWorkerPool(resourceClass, requested, eligible) {
  // Report names from the worker catalog and launcher projection only.
  const names = requested?.filter(name => LINUX_EXACT_GIT_WORKERS.includes(name) || eligible.includes(name));
  const pin = names?.join(',') || (requested ? 'none recognized' : 'auto');
  return `[commit-package-typecheck] no eligible Git worker before placement (class=${resourceClass} requested=${pin} eligible=${eligible.join(',') || 'none'})`;
}

function selectGitTypecheckWorker(primary, env, scope, candidates, excluded, log, resourceClass, lockScope, exact, entry, projects, queueFirst) {
  const launcher = join(primary, 'apps/stack/bin/hstack-exec');
  // Rank the remote admission envelope. The direct coherence command owns a
  // private index on the primary checkout and has a different placement policy.
  const argv = scope === EXACT_TESTS_LANE
    ? ['--', './apps/stack/bin/hstack-exec', '--heavyweight-admission', `--class=${resourceClass}`,
      ...(exact.requiredTools ? [`--required-tools=${exact.requiredTools}`] : []),
      `--identity-cwd=${exact.component}`, '--projects=.', ...exact.entry.map(arg => `--identity-arg=${arg}`), '--', 'true']
    : isAppScope(scope) && !projects
    ? [`--cwd=${scope}`, '--', ...APP_TYPECHECK_COMMAND]
    : ['--', 'apps/stack/bin/hstack-exec', '--heavyweight-admission', `--class=${resourceClass}`,
      ...(projects
        ? ['--identity-cwd=.', `--projects=${projects}`, '--identity-arg=node', `--identity-arg=${entry}`] : []),
      '--', ...(entry === COHERENCE_CHECKER ? ['true'] : ['node', entry, '--compiler-admitted'])];
  const blocked = [env.HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS, ...excluded].filter(Boolean).join(' ');
  const selected = spawnSync(launcher, ['--select-git-worker', ...(queueFirst ? ['--queue-first'] : []), ...argv], {
    cwd: primary, env: { ...env, HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS: blocked,
      HSTACK_EXEC_GIT_WORKER_LOCK_SCOPE: lockScope ?? '',
      HAPPIER_ADMISSION_SAMPLE_EXACT_PREPARATION_SCOPE: exact?.preparationScope ?? '' }, encoding: 'utf8',
  });
  const worker = selected.stdout?.trim();
  if (selected.status === 0 && candidates.includes(worker)) return worker;
  const detail = selected.error?.message ?? selected.stderr?.trim();
  if (detail) log(`[rolling-head-typecheck] ${scope} worker selection unavailable: ${detail}`);
}

// Injected worker candidates still obey the executor's exclusion predicate.
function filterExecutionWorkers(workers, env) {
  if (!env.HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS) return workers;
  const placement = fileURLToPath(new URL('../../apps/stack/scripts/utils/dev_targets/native_placement.sh', import.meta.url));
  const output = execFileSync('sh', ['-c', '. "$1"; shift; for worker do if ! execution_target_is_excluded "$worker"; then printf "%s\\n" "$worker"; fi; done',
    'sh', placement, ...workers], { env, encoding: 'utf8' });
  return output.split('\n').filter(Boolean);
}

// The committed controller tools are separate from the two judged trees.
// Copy only the gate and executor tools. The compiler and npm inputs are taken
// from each judged tree in the existing warm worktree.
export const GIT_WORKER_TOOL_PATHS = [
  // The thin runner's cold installer and manifest loader use the source layout.
  'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml',
  'apps/stack/bin', 'apps/stack/scripts', 'scripts/workspaces',
  'scripts/testing', 'scripts/board', 'packages/cli-common',
  'packages/iroh-native/scripts/ensure-rust-toolchain.mjs',
  'apps/cli/scripts/buildPublication.mjs', 'apps/cli/scripts/vitestPreparation.mjs', 'apps/ui/scripts/sourceUiAssetPaths.mjs',
  'apps/ui/scripts/localeAssetPaths.cjs',
  'apps/cli/scripts/importCycleEvaluation.mjs', 'apps/cli/scripts/importCycleGuard.mjs',
  'packages/tests/src/testkit/process/providerSourcePreparation.mjs',
  // Build source inputs are imported when the checker derives revision-owned artifacts.
  'apps/server/scripts/prismaInstallLayout.mjs',
  'apps/cli/scripts/build-owned/bundledPluginMembership.ts',
  'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs',
  'apps/cli/scripts/build-owned/bundledPlugins/projectionPaths.mjs',
  'apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs',
  'apps/ui/scripts/sourcePluginUiGraph.mjs',
  'apps/ui/scripts/generateBundledPluginUiArtifacts.mjs',
  'apps/ui/scripts/bundledPluginUiDeclarationSource.mjs',
  'apps/ui/scripts/brandMarkOpticalScale.mjs',
  'apps/ui/sources/sync/domains/plugins/availability/bundledDeclarationJsonCodec.mjs',
  'packages/protocol/scripts/generate-embedded-feature-policies.mjs',
  'packages/protocol/src/plugins/ui/hostRuntimeExternals.ts',
  'scripts/plugins/publishable.mjs',
];

function retireWorkerRef(remoteRepo, ref, expected, quote) {
  const git = `git --git-dir "$HOME/${remoteRepo}"`;
  const name = quote(ref);
  // The worker's EXIT trap may already have removed the ref. Never delete a replacement tip.
  return `${git} update-ref -d ${name} ${expected} || { ${git} show-ref --verify --quiet ${name}; test $? = 1; }`;
}

function archiveGitWorkerTooling(controllerTree, toolPaths, quote) {
  return `git --git-dir "$repository" archive ${quote(controllerTree)} -- ${toolPaths.map(quote).join(' ')} | tar -xf - -C "$runner"`;
}

function retryableSshConnection(reason) {
  return reason === 'ssh-connect-unreachable' || reason === 'ssh-connect-timeout' || reason === 'ssh-multiplex-session-refused';
}

function retryableGitConnection({ status, stderr }) {
  // SSH (255) and Git (128) can both report a connection failure before dispatch.
  return (status === 255 || status === 128)
    && retryableSshConnection((stderr ?? '').split(/\r?\n/u).map(classifyDevTargetSshDiagnostic).find(Boolean));
}

// What one exact test run adds to a worker's disk (measured on nl2, 2026-12-24).
const QUICK_RUN_DISK_BYTES = 2_350_000_000;

export async function runGitTypecheckWorker({ ssh, remoteRepo, controllerTree, entry, args, cwd, env, worker = ssh.alias,
  log = console.error, spawnWorker = spawn, signal, toolPaths = GIT_WORKER_TOOL_PATHS, request, streamOutput = false, exactWait, directFocused }) {
  const { buildSshWorkerArgs, posixQuote, wrapRemoteScript } = await import('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
  const { resolveRemoteStackStorageDir } = await import('../../apps/stack/scripts/utils/dev_targets/stack_paths.mjs');
  const target = { ...ssh, ssh: ssh.alias, platform: 'posix' };
  const execution = `commit-typecheck-${randomUUID()}`;
  const pidFile = `${ssh.cliHomeDir}/remote-exec/${execution}.pid`;
  // A packet's arrival, else this dispatch's: every admission of the run keeps it.
  const gateArrival = env.HAPPIER_COMMIT_GATE_ARRIVED_AT || String(Date.now());
  const compiler = env.HAPPIER_TYPESCRIPT_COMPILER;
  const declaredTools = request?.requiredTools?.replaceAll(',', ' ');
  const ref = args.find(arg => arg.startsWith('--ref='))?.slice('--ref='.length);
  const cleanupRef = exactWorkerTurnRef(ref) ? `git --git-dir "$repository" update-ref -d ${posixQuote(`refs/heads/${ref}`)}; ` : '';
  const waiting = `"$repository/${execution}.waiting"`;
  // The client can reconnect before the worker sees EOF. Keep the existing
  // proof file locked until custody exits. Only an unadmitted phase survives.
  const cleanup = exactWait ? [
    `if [[ $? == 130 && ! -e ${posixQuote(pidFile)} && -f "$runner/worker-request.json.waiting" ]] &&`,
    '   mv "$runner/worker-request.json.waiting" "$runner/recovery-phase" && cat "$runner/recovery-phase" >&9; then :',
    `else rm -f -- ${waiting}; ${cleanupRef}fi`,
  ].join('\n') : cleanupRef;
  const focusedScope = directFocused ? ' HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE=1' : '';
  const slot = directFocused ? `node apps/stack/scripts/utils/dev_targets/focused_slot.mjs ${posixQuote(`/var/tmp/${execution}`)} ${(ssh.hostDiskFloorBytes ?? CONTROLLER_DISK_FLOOR_BYTES) + QUICK_RUN_DISK_BYTES} ${ssh.focusedSlots} -- ` : '';
  const command = wrapRemoteScript(target, [
    'set -euo pipefail',
    `repository="$HOME/"${posixQuote(remoteRepo)}`,
    'runner=',
    `trap ${posixQuote(`${cleanup}\nrm -rf -- "$runner"`)} EXIT`,
    ...(streamOutput ? ["trap 'exit 130' HUP INT TERM"] : []),
    'runner=$(mktemp -d "${repository%/*}/git-worker.XXXXXXXX")',
    archiveGitWorkerTooling(controllerTree, toolPaths, posixQuote),
    'cd "$runner"',
    ...(declaredTools ? [
      '. apps/stack/scripts/utils/dev_targets/native_rust_environment.sh',
      `if rust_toolchain_requested ${posixQuote(declaredTools)}; then configure_worker_rust_environment "$runner"; fi`,
    ] : []),
    // Consume the request frame before custody starts reading the lifetime pipe.
    ...(request === undefined ? [] : ['IFS= read -r worker_request',
      ...(exactWait ? [
        `exec 9> ${waiting}; flock -x 9; echo "$runner" >&9`,
        'export HAPPIER_EXACT_WAIT=1',
        'case "$worker_request" in',
        '  "GREEN "*|"RED "*|GREEN:[0-9]*" "*|BASELINE:[0-9]*" "*)',
        // Split the trusted frame once. Bash suffix glob removal rescans long evidence.
        '    IFS=" " read -r recovered_phase worker_request <<< "$worker_request"',
        '    printf "%s\\n" "$recovered_phase" > "$runner/recovery-phase"',
        '    unset recovered_phase ;;',
        'esac',
      ] : []),
      'printf "%s\\n" "$worker_request" > "$runner/worker-request.json"', 'unset worker_request',
      'export HAPPIER_GIT_WORKER_REQUEST="$runner/worker-request.json"']),
    'export HAPPIER_DEV_TARGET_EXECUTION=1',
    ...(streamOutput ? ['export HAPPIER_GIT_WORKER_REPOSITORY="$repository"'] : []),
    ...(streamOutput ? [`export HAPPIER_STACK_STORAGE_DIR=${posixQuote(resolveRemoteStackStorageDir(ssh.cliHomeDir))}`] : []),
    ...(args.includes('--worker-runtime-entry-loads') ? ['export HAPPIER_GIT_WORKER_REQUIRE_DISK_FLOOR=1'] : []),
    ...(Number.isSafeInteger(ssh.hostDiskFloorBytes)
      ? [`export HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES=${ssh.hostDiskFloorBytes}`] : []),
    ...(gateArrival ? [`export HAPPIER_COMMIT_GATE_ARRIVED_AT=${posixQuote(gateArrival)}`] : []),
    ...(compiler ? [`export HAPPIER_TYPESCRIPT_COMPILER=${posixQuote(compiler)}`] : []),
    `export HAPPIER_STACK_PM_CACHE_BASE_DIR=${posixQuote(`${ssh.cliHomeDir}/cache`)}`,
    `HAPPIER_REMOTE_EXEC_LIFELINE=1${focusedScope} ${slot}bash apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh run ${[pidFile, execution].map(posixQuote).join(' ')} node "$runner/"${posixQuote(entry)} ${args.map(posixQuote).join(' ')}${exactWait ? ' 9>&-' : ''}`,
  ].join('\n'));
  const sshCommand = remoteCommand => buildSshWorkerArgs(target, {
    remoteCommand, sshArgs: ['-F', ssh.config, '-o', 'ConnectTimeout=20'], tty: false,
  });
  const sshArgs = sshCommand(command);
  const workerRuntimeEntries = args.includes('--worker-runtime-entry-loads');
  const capturesRefusal = workerRuntimeEntries || args.includes('--worker-coherence');
  const serviceOutput = streamOutput && env.HAPPIER_EXACT_TREE_SERVICE === '1';
  signal?.throwIfAborted();
  // The standalone exact runner has one terminal SSH dispatch and no result
  // consumer left in JS. Drop the compiler/tooling heap for the whole queue wait.
  if (exactWait) {
    const name = `refs/heads/${ref}`;
    const retire = wrapRemoteScript(target, [
      `repository="$HOME/"${posixQuote(remoteRepo)}`,
      'IFS= read -r action || action=',
      // An SSH server may still have the original lifeline open. Stop that
      // waiting job through its own custody before joining the wrapper.
      `if exec 9< ${waiting} && IFS= read -r runner <&9; then`,
      '  if [[ -f "$runner/worker-request.json.waiting" ]]; then',
      `    bash "$runner/apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh" cancel ${[pidFile, execution].map(posixQuote).join(' ')} --existing-only >&2`,
      '  fi',
      'fi',
      'if [[ $action == recover ]] && flock -x 9 &&',
      `   [[ $(git --git-dir "$repository" rev-parse ${posixQuote(name)}) == ${posixQuote(exactWait.expected)} ]] &&`,
      `   IFS= read -r phase <&9 && [[ $phase == RED || $phase == GREEN || $phase =~ ^GREEN:[0-9]+(:[A-Za-z0-9_-]+)?$ || $phase =~ ^BASELINE:[0-9]+:[0-9]+:[A-Za-z0-9_-]+$ ]] && rm -- ${waiting}; then`,
      '  echo "$phase"',
      'else',
      `  rm -f -- ${waiting}`,
      `  ${retireWorkerRef(remoteRepo, name, exactWait.expected, posixQuote)}`,
      'fi',
    ].join('\n'));
    const script = readFileSync(new URL('../testing/lib/exactTreeWait.sh', import.meta.url), 'utf8');
    const frame = join(tmpdir(), execution + '.json');
    const fd = openSync(frame, 'wx', 0o600);
    try {
      try { writeFileSync(fd, JSON.stringify(request) + '\n'); } finally { closeSync(fd); }
      process.execve('/bin/bash', ['/bin/bash', '-c', script, 'exact-tree-wait', frame, worker, String(sshArgs.length),
        ...sshArgs, ...sshCommand(retire)], serviceOutput ? { ...env, HAPPIER_EXACT_NODE: process.execPath,
          HAPPIER_EXACT_OUTPUT_SCRIPT: fileURLToPath(new URL('../testing/lib/exactTreeOutput.mjs', import.meta.url)) } : env);
    } finally {
      rmSync(frame, { force: true });
    }
  }
  const record = serviceOutput && (await import('../testing/lib/exactTreeOutput.mjs')).recordExactOutput;
  const completion = new Promise(resolveResult => {
    const child = spawnWorker('ssh', sshArgs, { cwd, env, stdio: ['pipe', streamOutput && !record && !directFocused ? 'inherit' : 'pipe', capturesRefusal || record ? 'pipe' : 'inherit'] });
    // EOF gives remote custody time to tear down the execution before the next dispatch.
    const release = () => child.stdin.end();
    signal?.addEventListener('abort', release, { once: true });
    let diagnostic;
    let refusal;
    const observeRefusal = line => {
      const detail = line.trim().replace(/^Error: /u, '');
      const code = detail.startsWith(`${COMMIT_GATE_DISK_LOW}:`) ? COMMIT_GATE_DISK_LOW
        : /^\[preferred-execution\] heavyweight admission refused \((HSTACK_[A-Z0-9_]+)(?=[:)])/u.exec(detail)?.[1]
          ?? (/^ssh: (?:connect to host |Could not resolve hostname )/u.test(detail) ? 'worker-unreachable' : undefined);
      if (detail.startsWith('[preferred-execution] HSTACK_SCOPE_OOM: ')) refusal = { code: 'HSTACK_SCOPE_OOM' };
      if (code) refusal ??= { code, detail: redactFailureDiagnostic(detail, env) };
      if (workerRuntimeEntries && (code || detail.startsWith('commit tree entry loads unavailable:'))) {
        diagnostic ??= redactFailureDiagnostic(detail, env);
      }
    };
    if (record) {
      for (const stream of ['stdout', 'stderr']) child[stream].on('data', data => record({ stream, data }));
    }
    if (capturesRefusal) {
      if (!record) child.stderr.on('data', chunk => process.stderr.write(chunk));
      createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', observeRefusal);
    }
    if (directFocused && child.stdout) {
      child.stdout.pipe(process.stdout, { end: false });
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
        if (line === '[focused-slot] granted') directFocused.onGranted();
      });
    }
    const output = [];
    if (!record && !directFocused) child.stdout?.setEncoding('utf8').on('data', chunk => output.push(chunk));
    child.stdin.on('error', () => {});
    if (request !== undefined) child.stdin.write(JSON.stringify(request) + '\n');
    let failure;
    child.on('error', error => { failure = error; });
    child.on('close', (status, exitSignal) => {
      signal?.removeEventListener('abort', release);
      resolveResult({ status, signal: exitSignal, stdout: output.join(''), failure, diagnostic,
        ...(refusal ? { refusal } : {}) });
    });
    if (signal?.aborted) release();
  });
  const result = await completion;
  signal?.throwIfAborted();
  return result;
}

/** Ship exact trees through the executor's Git-object transport to the worker's warm worktree. */
async function dispatchAppWorker({ state, worker, app, pinned, signal, log, dispatch }) {
  const lockPath = join(state, `pinned-${encodeURIComponent(worker)}-${app}.lock`);
  if (pinned) {
    return await withWorkspaceBundleLock(() => dispatch(signal), { lockPath, signal, timeoutMs: null });
  }
  const controller = new AbortController();
  const turn = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const checkPinned = () => {
    if (isWorkspaceBundleLockActive(lockPath)) controller.abort(WORKER_ROUND_SUPERSEDED);
  };
  const observer = createFileChangeObserver([state], {
    isRelevant: (_directory, filename) => filename == null || String(filename) === basename(lockPath),
    onError: error => controller.abort(error),
  });
  try {
    observer.subscribe(checkPinned);
    checkPinned();
    turn.throwIfAborted();
    const result = await dispatch(turn);
    turn.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (error !== WORKER_ROUND_SUPERSEDED) throw error;
    log(`[rolling-head-typecheck] worker ${worker} apps/${app}: yielded to a pinned round`);
    return { failure: { code: WORKER_ROUND_SUPERSEDED } };
  } finally {
    observer.close();
  }
}

function gitWorkerRepository(slug) {
  if (!/^[A-Za-z0-9._-]+$/u.test(slug) || slug === '.' || slug === '..') throw new Error('Invalid commit typecheck state name');
  return `${WORKER_STATE}/${slug}/repo.git`;
}

function gitTreeWorker({ repo, state, env, log, workers, lane = '', entry, transport, resourceClass, publicationScope = '',
  rankingScope, activeWorkers, toolPaths, pinned = false, replaceExactClient = false }) {
  const slug = basename(state);
  const remoteRepo = gitWorkerRepository(slug);
  // SSH/process boundary for both Git transport and process custody.
  let workerSsh;
  const sshArgs = (ssh, command) => workerSsh.buildSshWorkerArgs({ ...ssh, ssh: ssh.alias, platform: 'posix' }, {
    remoteCommand: command, sshArgs: ['-F', ssh.config, '-o', 'ConnectTimeout=20'], tty: false,
  });
  const control = (ssh, command, signal) =>
    runCaptureResult('ssh', sshArgs(ssh, command), { cwd: repo, env, signal, ownedProcessGroup: true });
  const gitWire = (ssh, args, signal) => runCaptureResult('git', args, {
    cwd: repo, signal, ownedProcessGroup: true,
    env: { ...gitEnv(), GIT_SSH_COMMAND: ['ssh', ...sshArgs(ssh, '').slice(0, -2)].map(workerSsh.posixQuote).join(' ') },
  });
  const io = transport ?? {
    listRefs: async (ssh, refs, signal) => {
      const listed = await gitWire(ssh, ['ls-remote', `${ssh.alias}:${remoteRepo}`, ...refs], signal);
      signal?.throwIfAborted();
      return listed.ok ? listed.out : '';
    },
    retire: async (ssh, ref, expected) => {
      const cleanup = await control(ssh, retireWorkerRef(remoteRepo, ref, expected, workerSsh.posixQuote));
      if (!cleanup.ok) log(`[exact-tree] could not retire ${ref} on ${ssh.alias}: ${redactFailureDiagnostic(cleanup.err, env)}`);
    },
    // A worker whose system git sets core.sharedRepository makes init write receive.denyNonFastForwards=true, which
    // rejected every push after the first (nl3, 2026-11-17 14:18Z onward: ~60 s lost per tree before falling back to nl1).
    push: async (ssh, commit, target, signal, ...durableRefspecs) => {
      // Git appends the quoted repository as $1. Keep stdout for the Git protocol
      // and release the init lock in the subshell before receiving the pack.
      const receive = [
        'set -eu',
        'repository=$1',
        'ready() { [ -f "$repository/HEAD" ] && [ "$(git --git-dir "$repository" config --get receive.denyNonFastForwards)" = false ]; }',
        'if ! ready; then (',
        '  mkdir -p "${repository%/*}"',
        '  exec 9>"$repository.init.lock"',
        '  flock -x 9',
        '  if ready; then exit 0; fi',
        '  if [ ! -f "$repository/HEAD" ]; then git init --quiet --bare -b rolling "$repository"; fi',
        '  git --git-dir "$repository" config receive.denyNonFastForwards false',
        '); fi',
        'exec git receive-pack "$repository"',
      ].join('\n');
      const pushed = await gitWire(ssh, ['push', '--quiet', '--force', `--receive-pack=sh -c ${workerSsh.posixQuote(receive)} sh`,
        `${ssh.alias}:${remoteRepo}`, `${commit}:${target}`,
        ...durableRefspecs], signal);
      return { status: pushed.exitCode, stderr: pushed.err };
    },
    dispatch: (worker, args, ssh, controllerTree, signal, options) => runGitTypecheckWorker({
      ssh, remoteRepo, controllerTree, entry, args, cwd: repo, env, worker, log, signal, toolPaths, ...options,
    }),
  };
  // Named app replays may compile on the same host concurrently. Keep
  // their published revisions independent as well as their worktree locks.
  const refSuffix = lane === 'replay' && publicationScope ? `replay-${publicationScope}` : lane || publicationScope;
  const ref = refSuffix ? `rolling-${refSuffix}` : 'rolling';
  const git = gitAt(repo);
  const hasLocalCommitTree = rev => {
    // A cached tip outlives the caller's temporary object stores.
    const env = gitEnv();
    delete env.GIT_OBJECT_DIRECTORY;
    delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    return spawnSync('git', ['cat-file', '-e', '--', `${rev}^{commit}^{tree}`], { cwd: repo, env }).status === 0;
  };
  return async (treeIds, { label, args, unavailable, toolingTree, retry, signal, request, projects, granted, directFocused }) => {
    const exactTests = lane === EXACT_TESTS_LANE;
    if (!transport) workerSsh ??= await import('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
    const primary = transport || granted || directFocused ? undefined : git(['worktree', 'list', '--porcelain', '-z']).split('\0', 1)[0].slice('worktree '.length);
    const placement = primary ? await typecheckWorkerConnections(primary, env, resourceClass, exactTests, rankingScope) : undefined;
    const assigned = granted ?? directFocused;
    const connections = assigned ? new Map([[assigned.worker, assigned.connection]]) : placement?.connections;
    // An explicit typecheck worker list restricts the executor pool.
    const configured = env.HAPPIER_COMMIT_TYPECHECK_WORKERS?.split(/\s+/u);
    const rollingCli = activeWorkers && rankingScope === 'apps/cli';
    const pool = assigned ? [assigned.worker] : transport ? filterExecutionWorkers(workers ?? [], env)
      : (workers ?? configured ?? [...(connections?.keys() ?? [])]).filter(worker => connections?.has(worker));
    // The projected pool already applies each target's configured admission classes.
    const needsFlock = lane === CHANGED_TESTS_LANE && request.some(file => FLOCK_TESTS.has(file));
    const supportedWorkers = exactTests || needsFlock ? LINUX_EXACT_GIT_WORKERS
      : rollingCli || lane === COHERENCE_LANE ? LINUX_GIT_WORKERS : null;
    const supported = worker => !supportedWorkers || supportedWorkers.includes(worker);
    const remaining = new Set(pool.filter(supported));
    if (placement && !remaining.size) {
      log(describeEmptyGitWorkerPool(placement.resourceClass, workers ?? configured, [...connections.keys()].filter(supported)));
    }
    const lockScope = lane === RUNTIME_ENTRY_LANE
      ? `${WORKER_STATE}/${slug}/lane-${lane}/worktree.lock` : undefined;
    let exact;
    if (exactTests && !transport && !assigned) {
      // Only the chosen worker receives the command. Candidates get the same
      // compact identity as admission, with opaque interpreter bodies omitted.
      const { admissionCommandIdentity } = await import('../../apps/stack/scripts/utils/proc/admission_client.mjs');
      const { diagnosticRequester } = await import('../../apps/stack/scripts/utils/dev_targets/execution_provenance.mjs');
      const [command, ...args] = request.command;
      const { entry } = admissionCommandIdentity({ repoDir: repo, cwd: resolve(repo, request.component), command, args, forPlacement: true });
      const requester = diagnosticRequester(request.component, entry);
      exact = { component: request.component, requiredTools: request.requiredTools, entry: requester.entry?.split(' ') ?? [],
        preparationScope: request.cliTestPreparations?.[request.red ?? request.green]?.scope };
    }
    const select = transport?.selectWorker ?? ((eligible, excluded) =>
      selectGitTypecheckWorker(primary, env, rankingScope, eligible, excluded, log, placement.resourceClass, lockScope, exact,
        lane === COHERENCE_LANE ? COHERENCE_CHECKER : entry, projects,
        exactTests ? request.queueFirst : args.includes('--queue-first')));
    let lastFailure = unavailable('worker-unavailable');
    while (remaining.size) {
      signal?.throwIfAborted();
      // A different scope on this host uses a different lock and competes through the broker.
      const eligible = [...remaining].filter(worker => !activeWorkers?.get(worker)?.has(rankingScope));
      if (!eligible.length) break;
      const excluded = [...(connections?.keys() ?? pool)].filter(worker => !eligible.includes(worker));
      const ranking = !assigned && rankingScope && (!transport || transport.selectWorker);
      const worker = ranking ? select(eligible, excluded) : eligible[0];
      if (!remaining.delete(worker)) break;
      const ssh = !granted && transport ? io.ssh(worker) : connections.get(worker);
      if (!ssh) continue;
      // Claim the scope before Git I/O yields to another worker selection.
      const scopes = activeWorkers && (activeWorkers.get(worker) ?? new Set());
      if (scopes) {
        scopes.add(rankingScope);
        activeWorkers.set(worker, scopes);
      }
      try {
        const controllerTree = toolingTree ?? (transport ? undefined : git(['rev-parse', 'HEAD^{tree}']).trim());
        // In-flight packets may still archive a runner from before turn refs.
        const isolated = Boolean(assigned) || (controllerTree && EXACT_TURN_LANES.has(refSuffix) && spawnSync('git', [
          'grep', '-q', '-F', 'function exactWorkerTurnRef(', controllerTree, '--', 'scripts/workspaces/commitPackageTypecheck.mjs',
        ], { cwd: repo, env: gitEnv() }).status === 0);
        // Use a sibling namespace because deployed workers already have refs/heads/rolling-<lane>.
        const turnRef = isolated ? `${ref}-turn/${randomUUID()}` : ref;
        // Quick runs share four sending lanes of their own: behind one lock they waited 273 s for a 7 s transfer
        // (2026-12-23). Each lane has its own runner ref, because Git refuses simultaneous updates to one ref.
        const transferLane = directFocused ? `-quick-${Number.parseInt(directFocused.requestId.slice(0, 2), 16) % 4}` : '';
        const sharedToolingRef = 'refs/heads/rolling-exact-tooling';
        const toolingRef = exactTests && isolated && controllerTree ? `${sharedToolingRef}${transferLane}` : undefined;
        const sourceRef = toolingRef && directFocused ? 'refs/heads/rolling-exact-source' : undefined;
        let lastSources = [];
        // Each tree is pushed as a child of the last commit this worker accepted on the ref. A parentless commit made
        // the push enumerate and send the whole tree (71,501 objects, 155-300 s per tree on 2026-11-18); a child of a
        // commit the worker has sends only the changed objects (14 objects, 3.5 KB, under a second, for 5f6edbb072d).
        const tipPath = join(state, `worker-${worker}-${ref}.tip`);
        let parent = '';
        if (!toolingRef) {
          try { parent = readFileSync(tipPath, 'utf8').trim(); } catch {}
        }
        if (parent && !hasLocalCommitTree(parent)) {
          log(`[rolling-head-typecheck] worker ${worker}: cached tip for ${ref} has no local commit tree`);
          parent = '';
        }
        if (!parent) {
          // The worker may advertise a tip whose tree the local repository does not hold.
          // A private turn must never become an ancestor of the durable tooling ref.
          const refs = toolingRef
            ? [...new Set([toolingRef, sharedToolingRef]), 'refs/heads/rolling', ...ROLLING_APP_SCOPES.map(scope => `refs/heads/rolling-${scope.slice('apps/'.length)}`)]
            : [`refs/heads/${ref}`, exactTests ? 'refs/heads/rolling*' : 'refs/heads/rolling'];
          const advertised = new Map((await io.listRefs(ssh, sourceRef ? [...refs, `${sourceRef}*`] : refs, signal)).trim().split('\n').map(line => {
            const [rev, name] = line.split('\t');
            return [name, rev];
          }));
          if (sourceRef) lastSources = [...advertised].flatMap(([name, rev]) => name?.startsWith(sourceRef) && hasLocalCommitTree(rev) ? [rev] : []);
          const candidates = toolingRef ? refs.map(name => advertised.get(name)) : [...advertised.values()];
          parent = candidates.find(rev => rev && hasLocalCommitTree(rev)) ?? '';
        }
        // Publish the runner with the private turn in one push. Retirement drops only
        // the turn, so the next independent push can negotiate from the runner.
        const appendTree = (base, id, others = []) => base && git(['rev-parse', `${base}^{tree}`]).trim() === id
          ? base : typecheckTreeCommit(git, id, base, ...others);
        let commit = parent;
        if (controllerTree && (toolingRef || !treeIds.includes(controllerTree))) commit = appendTree(commit, controllerTree);
        const durableRefspecs = toolingRef ? [`${commit}:${toolingRef}`] : [];
        // A finished run retires its turn, and with it the worker's proof that it has this source. The shared folder's
        // uncommitted state (1,633 files, 142 MB on 2026-12-24) then went out again with every run, about 12 s each.
        // Each quick lane keeps its last source under one ref. Git leaves out only what a parent holds, so the kept
        // sources are parents of this turn. They have no parents themselves, so replacing one lets the old one go.
        for (const id of treeIds) commit = appendTree(commit, id, lastSources);
        if (sourceRef) durableRefspecs.push(`${typecheckTreeCommit(git, treeIds.at(-1))}:${sourceRef}${transferLane}`);
        // A push may replace the ref with an unrelated chain (another controller state).
        const pushTurn = async revision => {
          const push = await io.push(ssh, revision, `refs/heads/${turnRef}`, signal, ...durableRefspecs);
          const connection = exactTests && retryableGitConnection(push);
          if (connection || (push.status !== 0 && /(?:could not lock config file|cannot lock ref)[^\n]*(?:File exists|reference already exists)/iu.test(push.stderr ?? ''))) {
            signal?.throwIfAborted();
            log(`[rolling-head-typecheck] worker ${worker}: retrying a Git ${connection ? 'connection failure' : 'lock collision'} for ${label}`);
            return io.push(ssh, revision, `refs/heads/${turnRef}`, signal, ...durableRefspecs);
          }
          return push;
        };
        const retire = () => isolated && (exactTests || lane === 'replay') ? io.retire?.(ssh, `refs/heads/${turnRef}`, commit) : undefined;
        // Serialize controller-side Git packing by worker across lanes and repositories.
        // Release the transfer lock before the remote command can wait for admission.
        const transferLock = join(homedir(), '.happier-stack', 'cache', 'commit-typecheck', 'source-transfers', `${worker}${transferLane}.lock`);
        const transferRequested = performance.now();
        let transferStarted;
        let push;
        try {
          push = await withWorkspaceBundleLock(() => {
            transferStarted = performance.now();
            return pushTurn(commit);
          }, { lockPath: transferLock, signal, timeoutMs: null });
          signal?.throwIfAborted();
        } catch (error) {
          if (transferStarted !== undefined) await retire();
          throw error;
        }
        if (push.status !== 0) {
          await retire();
          const stderr = (push.stderr ?? '').trim();
          log(`[rolling-head-typecheck] worker ${worker} Git push failed for ${label}: ${stderr}`);
          lastFailure = unavailable('worker-git-push-failed', worker);
          if (retry && lane !== CHANGED_TESTS_LANE) continue;
          if ((lane === 'replay' || lane === CHANGED_TESTS_LANE) && retryableGitConnection(push)) continue;
          return lastFailure;
        }
        if (exactTests) {
          const identity = assigned ? ` request=${assigned.requestId} phase=${assigned.phase}` : '';
          const lockWait = ((transferStarted - transferRequested) / 1000).toFixed(3);
          log(`[exact-tree] worker=${worker} transfer=${((performance.now() - transferStarted) / 1000).toFixed(3)}s${identity} transferLockWait=${lockWait}s`);
        }
        if (!isolated) {
          if (hasLocalCommitTree(commit)) {
            writeFileSync(`${tipPath}.${process.pid}`, commit);
            renameSync(`${tipPath}.${process.pid}`, tipPath);
          } else {
            log(`[rolling-head-typecheck] worker ${worker}: skipped caching ${ref} without a local commit tree`);
          }
        }
        if (granted) {
          const launch = exactGrantedWorkerLaunch({ remoteRepo, turnRef, commit, controllerTree, request,
            phase: granted.phase, compiler: env.HAPPIER_TYPESCRIPT_COMPILER, posixQuote: workerSsh.posixQuote });
          return { launch, cleanup: outcome => outcome?.status === 0 ? undefined : retire() };
        }
        const dispatchTurn = turn => io.dispatch(worker, [...args, `--slug=${slug}`, `--ref=${turnRef}`,
          ...(controllerTree ? [`--tooling-tree=${controllerTree}`] : [])], ssh, controllerTree, turn,
        { env, request, streamOutput: exactTests, directFocused,
          exactWait: !directFocused && replaceExactClient && isolated && exactTests && !transport
            ? { expected: commit } : undefined });
        try {
          const result = !lane && publicationScope
            ? await dispatchAppWorker({ state, worker, app: publicationScope, pinned, signal, log, dispatch: dispatchTurn })
            : await dispatchTurn(signal);
          if (result.status === 255 || result.status === null) await retire();
          signal?.throwIfAborted();
          lastFailure = { ...result, worker };
          if (!retry?.(lastFailure)) return lastFailure;
        } catch (error) {
          await retire();
          throw error;
        }
      } finally {
        if (scopes) {
          scopes.delete(rankingScope);
          if (!scopes.size) activeWorkers.delete(worker);
        }
      }
    }
    return lastFailure;
  };
}

function exactGrantedWorkerLaunch({ remoteRepo, turnRef, commit, controllerTree, request, phase, compiler, posixQuote }) {
  const retire = retireWorkerRef(remoteRepo, `refs/heads/${turnRef}`, commit, posixQuote);
  return [
    'set -euo pipefail',
    `repository="$HOME/"${posixQuote(remoteRepo)}`,
    'runner=',
    `trap ${posixQuote(`${retire} || printf '%s\\n' 'Could not retire the exact Git turn' >&2\nrm -rf -- "$runner"`)} EXIT`,
    'runner=$(mktemp -d "${HAPPIER_REMOTE_EXEC_COMMAND_TEMP:?}/git-worker.XXXXXXXX")',
    archiveGitWorkerTooling(controllerTree, GIT_WORKER_TOOL_PATHS, posixQuote),
    'export HAPPIER_GIT_WORKER_REPOSITORY="$repository" HAPPIER_GIT_WORKER_REQUEST="$runner/worker-request.json"',
    `(umask 077; printf '%s\\n' ${posixQuote(JSON.stringify(request))} > "$HAPPIER_GIT_WORKER_REQUEST")`,
    ...(compiler ? [`export HAPPIER_TYPESCRIPT_COMPILER=${posixQuote(compiler)}`] : []),
    'cd "$runner"',
    `node scripts/testing/runExactTree.mjs --worker ${posixQuote(`--ref=${turnRef}`)} ${posixQuote(`--phase=${phase}`)}`,
  ].join('\n');
}

/** Prepare only the worker and phase selected by the real admission grant. */
export async function stageExactTreePhase({ repo, selection, toolingRoot = resolve(import.meta.dirname, '../..'), toolingTree, request, id, submittedAt, arrivedAt }, { phase, worker, connection, signal, env = process.env }) {
  const { exactTreePhases, readExactTreeCommand, staleLauncherError } = await import('../testing/lib/exactTreeInput.mjs');
  const phases = exactTreePhases(request);
  const selected = phase === 'PAIR' && request.red ? phases : phases.filter(candidate => candidate.name === phase);
  if (!selected.length) throw new Error(`Unknown exact phase ${phase}`);
  // Only legacy submitters can still carry the pre-9b2dee80f872 launcher.
  // Its direct policy call waits on the worker's own checkout writer. Throw
  // before Git transfer so the existing failed-preparation path releases it.
  if ((!selection?.placement || !toolingTree) && (request.red || request.baselineProbe)
    && request.validationKind !== 'typecheck'
    && (request.preparationComponent === 'apps/ui' && request.component === 'apps/ui'
      || request.preparationComponent === 'apps/cli' && !request.tests.length)) {
    const [launcher] = toolingTree ? readBlobs(toolingRoot, [`${toolingTree}:scripts/testing/runExactTree.mjs`]) : [];
    const { isDirectVitestCommand } = await import('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
    if ((!launcher || launcher.includes('const policy = await resolvePackageCommandPolicy(argv,'))
      && (request.tests.length || isDirectVitestCommand(readExactTreeCommand(request.command).argv, resolve(repo, request.component)))) {
      // A standalone baseline probe no longer contains both original trees.
      const error = staleLauncherError({ id, repo, request, submittedAt, arrivedAt }, { canRetainArrival: Boolean(request.red) });
      console.error(`[exact-tree] ${error.message}`);
      throw error;
    }
  }
  const state = commitPackageTypecheckStateDir(repo, env);
  mkdirSync(state, { recursive: true });
  const stage = gitTreeWorker({ repo, state, env, log: console.error, lane: EXACT_TESTS_LANE, resourceClass: request.resourceClass });
  // Ordinary single checks take the latest runner at grant. Comparisons and
  // explicit checkout seeds keep the tooling selected at submission.
  const runner = request.red || request.baselineProbe || request.seedFocusedCheckout
    ? toolingTree : gitAt(toolingRoot)(['rev-parse', 'HEAD^{tree}']).trim();
  const result = await stage(selected.map(({ tree }) => tree), { label: `exact tests ${phase}`, toolingTree: runner, request, signal,
    granted: { phase, worker, connection, requestId: id }, unavailable: (code, worker) => ({ code, worker }) });
  if (!result.launch) {
    throw Object.assign(new Error(`Exact tree ${phase} Git transfer failed on ${worker}`), { code: result.code });
  }
  return result;
}

function isSourceOnlyCliRequest(request) {
  return request.focusedWorktree && !request.red && !request.baselineProbe && !request.requiredTools
    && request.cliTestPreparations?.[request.green]?.scope === CLI_SOURCE_ONLY_PREPARATION;
}

export async function exactConnections(primary, env, resourceClass, configured, request) {
  // Only the ordinary worktree route and its explicitly pinned checkout seed
  // can use the dedicated target. Exact pairs can share the same resource class.
  const focused = request?.focusedWorktree === true && !request.red && request.literalTests?.length
    && (request.seedFocusedCheckout ? configured?.length === 1 : !request.queueFirst)
    && (resourceClass === 'focused-validation-cli' ? isSourceOnlyCliRequest(request)
      : supportsFocusedTestTools(request.component, request.requiredTools));
  const placement = await typecheckWorkerConnections(primary,
    { ...env, HSTACK_EXEC_FOCUSED_WORKTREE: focused ? '1' : '0' },
    resourceClass, true, EXACT_TESTS_LANE, true);
  const eligible = [...placement.connections.keys()].filter(name => LINUX_EXACT_GIT_WORKERS.includes(name));
  const workers = eligible.filter(name => !configured || configured.includes(name))
    .map(name => {
      const connection = placement.connections.get(name);
      // Seeding is the explicitly pinned operation that prepares this worker.
      return { name, connection: connection.focusedPrimary && !request?.seedFocusedCheckout
        ? { ...connection, focusedPrimaryRepo: gitWorkerRepository(basename(commitPackageTypecheckStateDir(primary, env))) }
        : connection };
    });
  return { ...placement, eligible, workers };
}

/** Hosts with quick-test slots, beside whatever else each host runs. */
export async function focusedSlotWorkers(launcherRoot, env, resourceClass) {
  const { connections } = await typecheckWorkerConnections(launcherRoot,
    { ...env, HSTACK_EXEC_FOCUSED_WORKTREE: 'direct' }, resourceClass, true, EXACT_TESTS_LANE, true, launcherRoot);
  return [...connections].filter(([, connection]) => connection.focusedSlots).map(([name, connection]) => ({ name, connection }));
}

export async function prepareExactTreeSubmission({ repo, toolingRoot = resolve(import.meta.dirname, '../..'), toolingTree, request, id, submittedAt, arrivedAt,
  signal, env = process.env, directFocused = false }) {
  const sourceOnly = isSourceOnlyCliRequest(request);
  if (request.seedFocusedCheckout) {
    if (!sourceOnly) return { code: 'exact-tree-test-not-run' };
    // A seed must never be downgraded to ordinary reuse by an older runner.
    toolingTree = gitAt(toolingRoot)(['rev-parse', 'HEAD^{tree}']).trim();
    const seedSupport = request.seedFocusedCheckoutCount === undefined ? 'request.seedFocusedCheckout' : 'request.seedFocusedCheckoutCount';
    if (!readBlobs(toolingRoot, [`${toolingTree}:scripts/testing/runExactTree.mjs`])[0]?.includes(seedSupport)) {
      return { code: 'stale-launcher' };
    }
  }
  // Keep the paired worker for explicit Server-source preparation.
  if (request.red && request.preparationComponent === 'apps/ui' && request.validationKind !== 'typecheck'
    && request.serverSource) return null;
  const { exactTreePhases } = await import('../testing/lib/exactTreeInput.mjs');
  const { projectExactAdmission } = await import('../../apps/stack/scripts/utils/proc/admission_client.mjs');
  const { red, green, focusedTestTrees, revisionInstalls, uiPairLayoutChanged, cliTestPreparations } = request;
  // The command, required tools and resource class already cover both trees.
  // Only fold focused unit selections with the same worker install and preparation.
  const paired = red && !request.baseline && focusedTestTrees?.includes(red) && focusedTestTrees.includes(green)
    && revisionInstalls?.[red] && isDeepStrictEqual(revisionInstalls[red], revisionInstalls[green])
    && cliTestPreparations?.[red]?.scope !== 'host-native' && cliTestPreparations?.[green]?.scope !== 'host-native'
    && (request.preparationComponent !== 'apps/ui' || uiPairLayoutChanged === false)
    // A linked submitter can be newer than the committed worker it pins.
    && (!toolingTree || readBlobs(resolve(import.meta.dirname, '../..'),
      [`${toolingTree}:scripts/testing/runExactTree.mjs`])[0]?.includes("phase === 'PAIR'"));
  const phaseRequests = Object.fromEntries(await Promise.all(exactTreePhases(request).map(async ({ name }) =>
    [name, await projectExactAdmission({ repoDir: repo, request, phase: name })])));
  if (Object.values(phaseRequests).includes(null)) return null;
  if (paired) phaseRequests.RED.pairedTreeId = green;
  // Single checks launch the committed runner. A newer linked submitter must
  // leave the normal writer in place until that runner consumes READY claims.
  if (sourceOnly && !request.seedFocusedCheckout
    && readBlobs(toolingRoot, ['HEAD:scripts/testing/runExactTree.mjs'])[0]?.includes('HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED')) {
    phaseRequests.GREEN.focusedSourceRepo = gitWorkerRepository(basename(commitPackageTypecheckStateDir(repo, env)));
  }
  signal?.throwIfAborted();

  const git = gitAt(repo);
  const primary = git(['worktree', 'list', '--porcelain', '-z']).split('\0', 1)[0].slice('worktree '.length);
  const { resolveRepoStackIdentity } = await import('../../apps/stack/scripts/utils/stack/repo_stack_identity.mjs');
  const path = env.HAPPIER_EXEC_CONFIG_PATH || resolveRepoStackIdentity({ repoRoot: primary }).devTargetsConfigPath;
  const { exactPlacementVersion } = await import('../../apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs');
  const configured = env.HAPPIER_COMMIT_TYPECHECK_WORKERS?.split(/\s+/u);
  const placement = { path, version: exactPlacementVersion(path), automatic: !configured };
  const { workers, eligible, resourceClass } = await exactConnections(primary, env, request.resourceClass, configured, request);
  const focusedWorkers = directFocused && !configured ? await focusedSlotWorkers(toolingRoot, env, request.resourceClass) : [];
  if (!workers.length && !focusedWorkers.length) {
    console.error(describeEmptyGitWorkerPool(resourceClass, configured, eligible));
    return { code: 'worker-unavailable' };
  }
  return { repo, toolingTree, request, id, submittedAt, arrivedAt, selection: { repo: primary, workers, placement }, phaseRequests, focusedWorkers };
}

// Free slots and waiting runs, read from the slot locks. Prints nothing when the host has never run one.
const focusedSlotLoadScript = slots => `cd /var/tmp/focused-direct-slots-$(id -u) 2>/dev/null || { echo "${slots} 0"; exit; }
free=0; i=0
while [ $i -lt ${slots} ]; do [ -e slot-$i.lock ] && ! flock -n slot-$i.lock true || free=$((free+1)); i=$((i+1)); done
echo "$free $(ls | grep -c '^wait-')"`;

/** Hosts in the order a run should try them: a free slot first, then the shortest line for its size. */
export async function rankFocusedSlotWorkers(workers, readLoad) {
  const ranked = await Promise.all(workers.map(async worker => {
    const [free, waiting] = (await readLoad(worker)).trim().split(' ').map(Number);
    return Number.isInteger(free) && Number.isInteger(waiting)
      ? { worker, spare: (free - waiting) / worker.connection.focusedSlots } : undefined;
  }));
  return ranked.filter(Boolean).sort((a, b) => b.spare - a.spare).map(({ worker }) => worker);
}

/** Send an ordinary literal selection straight to a host with quick-test slots, asking before the source transfer.
 * Returns nothing when no slot was granted: no test ran, so the scheduled route can take it. */
export async function runDirectFocusedValidation({ repo, toolingTree, request, signal, workers, env = process.env, id, transport }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  mkdirSync(state, { recursive: true });
  const { buildSshWorkerArgs } = await import('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
  const hosts = workers.length === 1 ? workers : await rankFocusedSlotWorkers(workers, async ({ connection }) => {
    const { out } = await runCaptureResult('ssh', buildSshWorkerArgs({ ...connection, ssh: connection.alias, platform: 'posix' }, {
      // A host that is down must not delay every run: nl3 cost each one 20 s while it hung (2026-12-23). A live host answers in under 1 s.
      remoteCommand: focusedSlotLoadScript(connection.focusedSlots), sshArgs: ['-F', connection.config, '-o', 'ConnectTimeout=4'], tty: false,
    }), { env, signal, ownedProcessGroup: true });
    return out;
  });
  signal?.throwIfAborted();
  const dispatch = gitTreeWorker({ repo, state, env, transport, log: console.error, lane: EXACT_TESTS_LANE,
    resourceClass: request.resourceClass, entry: 'scripts/testing/runExactTree.mjs' });
  for (const { name, connection } of hosts) {
    let granted = false;
    const result = await dispatch([request.green], { label: 'focused slot tests', toolingTree, request, signal,
      args: ['--worker', '--phase=GREEN', '--direct-focused'], retry: () => false,
      directFocused: { worker: name, connection, phase: 'GREEN', requestId: id, onGranted() { granted = true; } },
      unavailable: (code, worker) => ({ code, worker }),
    });
    if (granted) return result;
    signal?.throwIfAborted();
  }
}

/** Send judgment trees through the same worker object store as the commit gates. */
export async function runExactTreeValidation({ repo, toolingTree, request, signal, env = process.env, transport, workers, replaceExactClient }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  mkdirSync(state, { recursive: true });
  const dispatch = gitTreeWorker({ repo, state, env, transport, log: console.error, lane: EXACT_TESTS_LANE, workers: workers ?? (transport ? LINUX_EXACT_GIT_WORKERS : undefined),
    resourceClass: request.resourceClass, rankingScope: EXACT_TESTS_LANE, replaceExactClient,
    entry: 'scripts/testing/runExactTree.mjs' });
  return await dispatch([...new Set([request.red, request.green, request.baseline?.tree].filter(Boolean))], {
    label: 'exact tests', toolingTree, request, signal, args: ['--worker'],
    // A failed push has not run any tests. Once the remote command starts,
    // a dropped connection can hide a result, so keep that single dispatch.
    retry: () => false,
    unavailable: (code, worker) => ({ code, worker }),
  });
}

const COHERENCE_ROOT_COMPILER_INPUT = /^(?:package\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc|\.pnpmfile\.cjs|tsconfig[^/]*\.json|[^/]+\.d\.[cm]?ts)$|^(?:patches|\.github\/feature-policy)\//u;

function coherenceProjectClosureRoots({ repo, tree, projects }) {
  if (!projects?.length || projects.includes('.')) return null;
  const packages = readCommitTreeWorkspacePackages(repo, tree);
  const packageEntries = [...packages.entries()].sort(([, a], [, b]) => b.root.length - a.root.length);
  const seedNames = [];
  const roots = new Set();
  for (const project of projects) {
    const normalized = project.replace(/\/+$/u, '');
    if (!normalized || normalized === '.') return null;
    roots.add(normalized);
    const owner = packageEntries.find(([, { root }]) => normalized === root || normalized.startsWith(`${root}/`));
    if (owner) seedNames.push(owner[0]);
  }
  for (const name of workspaceSourcePackageClosure(packages, seedNames)) {
    roots.add(packages.get(name).root);
  }
  return [...roots];
}

export function affectsCoherenceProjects({ closureRoots, packetPaths, paths }) {
  if (!closureRoots) return paths.some(path => BROAD_REPLAY_PATH.test(path));
  for (const path of paths) {
    if (COHERENCE_ROOT_COMPILER_INPUT.test(path)) return true;
    if (!BROAD_REPLAY_PATH.test(path)) continue;
    if (TEST_FILE_RE.test(path) && !/\.d\.[cm]?ts$/u.test(path) && !packetPaths?.has(path)) continue;
    if (closureRoots.some(root => path === root || path.startsWith(`${root}/`))) return true;
  }
  return false;
}

/** Run coherence on a worker against both unpublished Git trees. */
export function workerCommitTypeCoherence({ repo, state, env = process.env,
  workers, transport, log = console.error, measureFullCoherenceMemory = false }) {
  const git = gitAt(repo);
  return async ({ base, tree, rootPaths, bundledPluginSources, projects = [], scope = bundledPluginSources ? 'full' : 'scoped',
    toolingTree, signal, queueFirst, followHead = false, parts = 1 }) => {
    const { resolveCoherenceCompilerClass } = await import('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
    const compilerClass = resolveCoherenceCompilerClass(projects, { repoRoot: repo, scope: measureFullCoherenceMemory ? 'full' : scope });
    const dispatch = gitTreeWorker({ repo, state, env, log, workers: measureFullCoherenceMemory ? ['nl3'] : workers, transport,
      lane: COHERENCE_LANE, entry: 'scripts/workspaces/commitPackageTypecheck.mjs', resourceClass: compilerClass,
      rankingScope: 'packages', toolPaths: [...GIT_WORKER_TOOL_PATHS, ...COHERENCE_TOOL_PATHS] });
    const baseTree = git(['rev-parse', '--verify', base + '^{tree}']).trim();
    mkdirSync(state, { recursive: true });
    const readVerdict = run => {
      if (run.status !== 0 || run.failure) return;
      const line = run.stdout?.split('\n').find(row => row.startsWith(COMMIT_COHERENCE_RESULT));
      if (!line) return;
      try {
        const result = JSON.parse(line.slice(COMMIT_COHERENCE_RESULT.length));
        if (result?.base === baseTree && result.tree === tree && Number.isSafeInteger(result.changed)
          && Number.isSafeInteger(result.roots) && Number.isFinite(result.ms) && Array.isArray(result.fresh)
          && Array.isArray(result.resolved) && Array.isArray(result.unowned)) return result;
      } catch {
        // A missing or malformed worker verdict is incomplete.
      }
    };
    const scopeOom = run => compilerClass === COMMIT_TYPE_COHERENCE_ADMISSION_CLASS
      && run.refusal?.code === 'HSTACK_SCOPE_OOM';
    const attemptComparison = (turn, measure) => {
      const admissionProjects = coherenceAdmissionProjects(projects, { scope: measure ? 'full' : scope, compilerClass }).join('\n');
      return dispatch([baseTree, tree], { label: 'commit coherence ' + tree, toolingTree, signal: turn, projects: admissionProjects,
        unavailable: (code, worker) => ({ failure: { code }, worker }),
        args: ['--worker-coherence', `--base=${baseTree}`, `--tree=${tree}`, `--projects=${admissionProjects}`, `--compiler-admission-class=${compilerClass}`,
          ...(queueFirst ? ['--queue-first'] : []),
          ...(parts > 1 ? [`--parts=${parts}`] : []),
          ...(measure ? ['--measure-full-coherence-memory'] : []),
          ...(rootPaths === undefined ? [] : [`--diagnostic-roots=${JSON.stringify(rootPaths)}`]),
          ...(bundledPluginSources ? ['--bundled-plugin-sources'] : [])],
        retry: attempt => {
          if (readVerdict(attempt)) return false;
          if (measure || scopeOom(attempt)) return false;
          log(`[commit-coherence] ${attempt.worker} returned no exact verdict; trying another eligible worker`);
          return true;
        },
      });
    };
    const compare = async turn => {
      const first = await attemptComparison(turn, measureFullCoherenceMemory);
      if (measureFullCoherenceMemory || !scopeOom(first) || readVerdict(first)) return first;
      log(`[commit-coherence] ${first.worker} scope exhausted memory, retrying once with full measurement admission`);
      return attemptComparison(turn, true);
    };
    const head = git(['rev-parse', 'HEAD']).trim();
    // Only the publication gate follows HEAD: its packet moves to the new parent.
    // A named pair keeps its verdict for the trees the caller asked about.
    const followsHead = followHead && !measureFullCoherenceMemory && git(['rev-parse', `${head}^{tree}`]).trim() === baseTree;
    let projectClosure;
    let packetPaths;
    const compilerHead = () => {
      const current = git(['rev-parse', 'HEAD']).trim();
      if (current === head) return head;
      const paths = nulList(git(['diff', '--name-only', '--no-renames', '-z', head, current]));
      let moved;
      if (bundledPluginSources) {
        moved = affectsBundledPluginCompile({ repo, tree, paths: paths.map(path => ({ path })) });
      } else {
        if (projectClosure === undefined) {
          projectClosure = coherenceProjectClosureRoots({ repo, tree, projects });
          packetPaths = projectClosure
            ? new Set(nulList(git(['diff-tree', '-r', '-z', '--name-only', '--no-renames', baseTree, tree])))
            : null;
        }
        moved = affectsCoherenceProjects({ closureRoots: projectClosure, packetPaths, paths });
      }
      return moved ? current : head;
    };
    const run = followsHead
      ? await followRollingRef(repo, compilerHead, head,
        ({ signal: moved }) => compare(signal ? AbortSignal.any([signal, moved]) : moved))
      : await compare(signal);
    if (run === rollingHeadSuperseded) {
      throw Object.assign(new Error('Full coherence superseded by compiler inputs at HEAD'), { exitCode: COMMIT_GATE_EXIT.unavailable });
    }
    const result = readVerdict(run);
    if (!result) {
      const reason = run.failure?.code ?? run.status ?? run.signal ?? 'missing exact verdict';
      throw Object.assign(new Error(`Full coherence unavailable on ${run.worker ?? 'eligible workers'} (${reason})`),
        { exitCode: COMMIT_GATE_EXIT.unavailable });
    }
    return { ...result, base };
  };
}

/** Worker side of workerTreeRows: compile the shipped tree in this host's warm worktree under its own broker. A lane
 * (`--lane=gate`) has its own worktree, lock and incremental state under the slug, beside the shared bare repository. */
/** Exact entry-load reports use the same selected-graph worker as the rolling verdict. */
export async function workerCommitEntryLoads({ repo, base, tree, selected, phase, env, signal }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  return await runtimeEntryLoadWorker({ repo, state, env, log: console.error, phase, workers: ['nl3'], signal })(base, tree, selected);
}

// Keep the first slot's existing warm checkout and lock. Older workers can
// finish on it while the remaining slots start under the same worker broker.
function exactGateWorktreeSlots(state) {
  return Array.from({ length: EXACT_GATE_WORKTREE_SLOTS }, (_, index) => {
    const dir = index === 0 ? state : join(state, `slot-${index + 1}`);
    const lockPath = join(state, index === 0 ? 'worktree.lock' : `worktree-${index + 1}.lock`);
    return { dir, lockPath };
  });
}

// The CLI's native helpers and their publication records. Preparation compares each record's input identity
// and the file's own hash before use (`isPublishedNativeArtifactCurrent`), so an outdated one is rebuilt.
const VERIFIED_NATIVE_OUTPUTS = ['/apps/cli/tools/unpacked/**/happier-process-custody*', '/apps/cli/.project/tmp/*-publication.json',
  '/packages/iroh-native/native/**/happier-session-holder.*'];

export async function prepareExactGateWorktree({ repo, state, ref, tree, signal, focusedScratch, dedicated = false, focusedSourceClaimed = false,
  seedFocusedCheckout = false }) {
  // The existing worker store supplies the objects. The command scratch
  // owner can remove the entire checkout without a linked registration.
  const gitCommand = async (cwd, args) => {
    const result = await runCaptureResult('git', args, { cwd, env: gitEnv(), signal, ownedProcessGroup: true });
    signal?.throwIfAborted();
    if (!result.ok) throw new Error(`Could not materialize exact tree ${tree}: ${result.err.trim()}`);
    return result.out;
  };
  const gitStep = async (cwd, args) => {
    const started = performance.now();
    await gitCommand(cwd, args);
    return performance.now() - started;
  };
  const cloneMetadata = destination => gitStep(repo, ['clone', '--quiet', '--shared', '--no-checkout', '--no-tags', repo, destination]);
  const checkout = (gitOptions = [], checkoutOptions = []) => gitStep(state,
    [...gitOptions, '-c', 'core.autocrlf=false', 'checkout', '--quiet', '--detach', ...checkoutOptions, ref, '--']);
  let reused = false;
  let clone = 0;
  let materialize = 0;
  if (focusedScratch) {
    const started = performance.now();
    try {
      if (focusedSourceClaimed || (!seedFocusedCheckout && claimFocusedWorktree(focusedScratch, repo, { dedicated }))) {
        // The terminal custody owner restores the index saved before the
        // payload ran. Recreate other metadata from the worker store so prior
        // checkout configuration or local attributes cannot change the bytes.
        const gitDir = join(state, '.git');
        const indexPath = join(gitDir, 'index');
        if (!lstatSync(indexPath).isFile()) throw new Error('Invalid warm checkout index');
        const metadata = mkdtempSync(join(focusedScratch, 'focused-git-'));
        try {
          clone = await cloneMetadata(metadata);
          const trusted = join(metadata, '.git');
          copyFileSync(indexPath, join(trusted, 'index'));
          writeFileSync(join(trusted, 'HEAD'), `${ref}\n`);
          renameSync(gitDir, join(metadata, 'previous-git'));
          renameSync(trusted, gitDir);
        } finally {
          removeOwnedDirectorySync(metadata);
        }
        const sourceGit = ['--git-dir=.git', '--work-tree=.', '-c', 'core.hooksPath=/dev/null',
          '-c', 'core.fsmonitor=false', '-c', 'core.sparseCheckout=false', '-c', 'core.trustctime=true'];
        // A changed conversion rule can alter the materialized bytes of an
        // unchanged blob. A fresh checkout re-evaluates all conversion rules.
        // LF rules write the stored bytes here, so compare what CRLF rules select.
        const attributes = await gitCommand(state, [...sourceGit, 'diff', '--cached', '-U0', ref,
          '--', ':(glob)**/.gitattributes']);
        const crlfPaths = async tree => await gitCommand(state, [`--attr-source=${tree}`, ...sourceGit, 'ls-files', '-z',
          '--', ':(attr:eol=crlf)', ':(exclude,attr:-text)']);
        if (attributes && (/^[-+].*\b(?:filter|ident|working-tree-encoding)\b/mu.test(attributes)
          || await crlfPaths((await gitCommand(state, [...sourceGit, 'write-tree'])).trim()) !== await crlfPaths(ref))) {
          throw new Error('Tracked checkout attributes changed');
        }
        // Git consults untracked worktree attributes when the index has none.
        await gitStep(state, [...sourceGit, 'clean', '-qffdx', ...VERIFIED_NATIVE_OUTPUTS.map(path => `--exclude=${path}`)]);
        await checkout(sourceGit, ['--force']);
        const actual = await gitCommand(state, [...sourceGit, 'rev-parse', 'HEAD^{tree}']);
        if (actual.trim() !== tree) throw new Error('Warm checkout did not materialize the judged tree');
        reused = true;
        materialize = performance.now() - started - clone;
      }
    } catch (error) {
      signal?.throwIfAborted();
      // A READY claim holds checkout bytes but no cold materialization turn.
      if (focusedSourceClaimed) throw Object.assign(new Error('Warm checkout unavailable. Retry with a writer.', { cause: error }),
        { code: 'HSTACK_DISK_UNAVAILABLE' });
      console.error(`[exact-tree] warm checkout preparation failed (${error.code ?? error.message})`);
      removeOwnedDirectorySync(state);
    }
  }
  if (!reused) {
    // All exposed checkouts stay under command custody. Only the outer
    // completed-scope finalizer may return an ordinary focused checkout.
    clone = await cloneMetadata(state);
    materialize = await checkout();
  }
  const started = performance.now();
  prepareExactTreeFeaturePolicies(state, process.env, null);
  return { clone, materialize, reused, policies: performance.now() - started };
}

function runtimeEntryLoadWorker({ repo, state, env, log, toolingTree, transport, phase = 'commit',
  workers: selectedWorkers, signal, rollingOwnsOutputs = false }) {
  const git = gitAt(repo);
  // These execution targets can run the entry-load payload under Linux's job scope.
  const preferred = selectedWorkers ?? env.HAPPIER_COMMIT_TYPECHECK_WORKERS?.split(/\s+/u) ?? LINUX_GIT_WORKERS;
  const workers = [...new Set(preferred)].filter(worker => LINUX_GIT_WORKERS.includes(worker));
  return async (base, head, forcedGraphs) => {
    mkdirSync(state, { recursive: true });
    const plan = await selectCommitTreeEntryGraphs({ repo, base, tree: head, phase,
      fullCommitScope: forcedGraphs === 'all', rollingOwnsOutputs });
    const selected = Array.isArray(forcedGraphs) ? plan.graphs.filter(graph => forcedGraphs.includes(graph)) : plan.selected;
    if (!selected.length) return { findings: [], results: [] };
    const trees = git(['rev-parse', `${base}^{tree}`, `${head}^{tree}`]).trim().split('\n');
    const blocked = [];
    const incomplete = [];
    for (const worker of workers) {
      const dispatch = gitTreeWorker({ repo, state, env, log, workers: [worker], transport,
        entry: 'scripts/workspaces/commitPackageTypecheck.mjs', resourceClass: 'gate-entry-loads', lane: RUNTIME_ENTRY_LANE });
      const run = await dispatch([...new Set(trees)], { label: `entry loads ${head}`, unavailable: code => code, toolingTree, signal,
        args: ['--worker-runtime-entry-loads', `--phase=${phase}`, `--base=${trees[0]}`, `--tree=${trees[1]}`, `--graphs=${JSON.stringify(selected)}`] });
      if (run === 'worker-unavailable') continue;
      if (typeof run === 'string') {
        incomplete.push(`${worker}: ${run}`);
        continue;
      }
      const line = run.stdout?.split('\n').find(row => row.startsWith(ROLLING_ENTRY_LOAD_RESULT));
      try {
        const result = line ? JSON.parse(line.slice(ROLLING_ENTRY_LOAD_RESULT.length)) : null;
        if (run.status === 75 && typeof result?.admissionBlocked === 'string') {
          blocked.push(`${worker}: ${result.admissionBlocked}`);
          log(`[rolling-entry-loads] ${head} worker admission refused: ${blocked.at(-1)}`);
          continue;
        }
        if (run.status === 0 && Array.isArray(result?.results)) {
          const judged = new Map(result.results.map(row => [row.graph, row.status]));
          if (selected.every(graph => ['passed', 'failed'].includes(judged.get(graph)))) return result;
        }
        const detail = run.diagnostic ? `: ${run.diagnostic}` : '';
        incomplete.push(`${worker}: no complete verdict (exit ${run.status ?? run.signal})${detail}`);
      } catch (error) {
        incomplete.push(`${worker}: invalid verdict (${error.message})`);
      }
    }
    if (!incomplete.length) {
      throw new RollingEntryLoadAdmissionBlocked(blocked.join(' | ') || 'No eligible Linux worker in the executor pool.');
    }
    throw new Error([...blocked, ...incomplete].join(' | '));
  };
}

const EXACT_GATE_INSTALL_REQUIRED = 76;

function admittedExactGateWorktree(slots, env = process.env) {
  const leases = JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES ?? '[]');
  const slot = slots.find(({ lockPath }) => leases.some(lease => callerHoldsWorkspaceBundleLock(lockPath, lease)));
  if (!slot) throw new Error('Exact gate worker requires an admitted worktree lease');
  return slot.dir;
}

function exactGateWorktreeAdmissionLocks(slots) {
  // Prefer a free slot as the first choice for a retained broker that only
  // observes the first path. Current brokers observe the whole pool.
  const paths = slots.map(({ lockPath }) => ({ lockPath, active: isWorkspaceBundleLockActive(lockPath) }))
    .sort((left, right) => Number(left.active) - Number(right.active))
    .map(({ lockPath }) => lockPath);
  const [path, ...alternativePaths] = paths;
  return `--workspace-locks=${JSON.stringify([{ path, alternativePaths, timeoutMs: null }])}`;
}

async function workerRuntimeEntryLoads(argv, entry) {
  if (process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1') return 75;
  const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const slug = option('slug');
  const ref = option('ref');
  const base = option('base');
  const tree = option('tree');
  const controllerTree = option('tooling-tree');
  const graphs = option('graphs');
  const phase = option('phase') ?? 'commit';
  if (!['commit', 'deferred', 'report'].includes(phase) || !slug || !/^[A-Za-z0-9._-]+$/u.test(slug) || slug === '.' || slug === '..' || !acceptsExactWorkerRef(ref, RUNTIME_ENTRY_LANE)
    || !graphs || ![base, tree, controllerTree].every(value => /^[a-f0-9]{40,64}$/u.test(value ?? ''))) return 75;
  const slugState = join(homedir(), WORKER_STATE, slug);
  const repo = join(slugState, 'repo.git');
  const pool = join(slugState, `lane-${RUNTIME_ENTRY_LANE}`);
  mkdirSync(pool, { recursive: true });
  const { assertCommitGateDisk } = await import('./commitGateScratch.mjs');
  try { assertCommitGateDisk(process.env, pool); }
  catch (error) {
    if (!reportRollingEntryLoadDiskRefusal(error)) throw error;
    console.error(error.message);
    return 75;
  }
  const slots = exactGateWorktreeSlots(pool);
  const stage = option('worker-entry-load-slot');
  if (stage !== undefined) {
    const state = admittedExactGateWorktree(slots);
    const worktree = join(state, 'worktree');
    const prepare = treeDependencyPreparer({ repo, state, worktreeRev: ref, log: console.error });
    if (stage === 'prepare') {
      prepare(controllerTree);
      return 0;
    }
    if (stage !== 'execute') return 75;
    if (!prepare.prepared(controllerTree)) return EXACT_GATE_INSTALL_REQUIRED;
    // Keep this rolling runtime check within its admitted worktree lease.
    if (readFileSync(join(state, 'worktree-tree'), 'utf8') !== controllerTree) {
      moveWorktree({ repo, state, worktreeRev: ref, log: console.error }, controllerTree);
    }
    const payload = [join(worktree, 'scripts/workspaces/commitTreeEntryLoads.mjs'),
      '--repo', repo, '--base', base, '--tree', tree, '--install-dir', worktree, '--rolling-runtime', '--phase', phase, '--graphs', graphs];
    const child = spawn(process.execPath, payload, { cwd: worktree, stdio: ['ignore', 'inherit', 'inherit'] });
    const [status] = await once(child, 'close');
    return status ?? 75;
  }

  const admissionEnv = {
    ...process.env,
    HAPPIER_COMMIT_GATE_ARRIVED_AT: process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT || String(Date.now()),
  };
  const runStage = async (stage, className) => {
    const command = admittedCommand(pool, [process.execPath, entry, ...argv, `--worker-entry-load-slot=${stage}`],
      false, undefined, className, undefined, undefined, [
        exactGateWorktreeAdmissionLocks(slots),
        `--identity-arg=${process.execPath}`,
        `--identity-arg=${stage === 'prepare' ? 'scripts/workspaces/commitPackageTypecheck.mjs' : 'scripts/workspaces/commitTreeEntryLoads.mjs'}`,
      ]);
    const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env: admissionEnv });
    const [status] = await once(child, 'close');
    return status ?? 75;
  };

  // Installation and execution have different resource classes. Settle each
  // admitted attempt completely before entering the next class's queue.
  for (;;) {
    const status = await runStage('execute', 'gate-entry-loads');
    if (status !== EXACT_GATE_INSTALL_REQUIRED) return status;
    const prepared = await runStage('prepare', 'dependency-install');
    if (prepared !== 0) return prepared;
  }
}

async function workerCoherence(argv, entry) {
  if (process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1') return 75;
  const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const slug = option('slug');
  const ref = option('ref');
  const base = option('base');
  const tree = option('tree');
  const roots = option('diagnostic-roots');
  const bundledPluginSources = argv.includes('--bundled-plugin-sources');
  const queueFirst = argv.includes('--queue-first');
  const measureFullCoherenceMemory = argv.includes('--measure-full-coherence-memory');
  const projects = option('projects') ?? '';
  const compilerClass = option('compiler-admission-class') ?? COMMIT_TYPE_COHERENCE_ADMISSION_CLASS;
  if (!isTypeScriptCompilationClass(compilerClass)
    || (measureFullCoherenceMemory && compilerClass !== COMMIT_TYPE_COHERENCE_ADMISSION_CLASS)) return 75;
  if (!slug || !/^[A-Za-z0-9._-]+$/u.test(slug) || slug === '.' || slug === '..' || !acceptsExactWorkerRef(ref, COHERENCE_LANE)
    || ![base, tree].every(value => /^[a-f0-9]{40,64}$/u.test(value ?? ''))) return 75;
  if (roots !== undefined) {
    const paths = JSON.parse(roots);
    if (!Array.isArray(paths) || !paths.every(path => typeof path === 'string')) return 75;
  }

  const slugState = join(homedir(), WORKER_STATE, slug);
  const repo = join(slugState, 'repo.git');
  const pool = join(slugState, `lane-${COHERENCE_LANE}`);
  const git = gitAt(repo);
  for (const id of [base, tree]) {
    if (git(['cat-file', '-t', id]).trim() !== 'tree') throw new Error(`Missing requested coherence tree ${id}`);
  }
  mkdirSync(pool, { recursive: true });
  const slots = exactGateWorktreeSlots(pool);
  const stage = option('worker-coherence-slot');
  const runner = resolve(dirname(entry), '../..');
  if (stage !== undefined) {
    const state = admittedExactGateWorktree(slots);
    const { assertCommitGateDisk } = await import('./commitGateScratch.mjs');
    assertCommitGateDisk(process.env, state);
    const options = { repo, state, worktreeRev: ref, log: console.error };
    if (stage === 'prepare') {
      treeDependencyPreparer(options)(tree);
      return 0;
    }
    if (stage !== 'execute') return 75;
    prepareAdmittedCompilerWorktree(options, tree);
    const worktree = join(state, 'worktree');
    // The disposable runner supplies trusted tools and the leased checkout
    // supplies the exact source and its dependency generation.
    symlinkSync(join(worktree, 'node_modules'), join(runner, 'node_modules'), 'dir');
    const compare = (part, stdio) => spawn(process.execPath, [join(runner, COHERENCE_CHECKER), '--compiler-admitted', '--worker-coherence-result',
      `--compiler-admission-class=${compilerClass}`,
      `--base=${base}`, `--tree=${tree}`, ...(roots === undefined ? [] : [`--diagnostic-roots=${roots}`]),
      ...(part ? [`--part=${part}`] : []),
      ...(bundledPluginSources ? ['--bundled-plugin-sources'] : [])], { cwd: worktree, stdio });
    // The grant reserves one process. Add others only from memory that is free now.
    const { readLinuxHostAvailableMemoryKiB } = await import('../../apps/stack/scripts/utils/proc/admission_memory.mjs');
    const parts = Math.max(1, Math.min(Number(option('parts')) || 1, Math.floor(readLinuxHostAvailableMemoryKiB() / COHERENCE_PROCESS_MEMORY_KIB)));
    if (option('parts')) console.error(`[commit-coherence] comparing with ${parts} compiler process(es)`);
    if (parts > 1) {
      // Every part must finish. A missing one leaves the whole comparison incomplete.
      const results = await Promise.all(Array.from({ length: parts }, async (_, index) => {
        const child = compare(`${index + 1}/${parts}`, ['ignore', 'pipe', 'inherit']);
        let output = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        const [status] = await once(child, 'close');
        const line = output.split('\n').find(row => row.startsWith(COMMIT_COHERENCE_RESULT));
        return status === 0 && line ? JSON.parse(line.slice(COMMIT_COHERENCE_RESULT.length)) : undefined;
      }));
      if (results.includes(undefined)) return 75;
      console.log(COMMIT_COHERENCE_RESULT + JSON.stringify({ ...results[0], fresh: results.flatMap(({ fresh }) => fresh),
        resolved: results.flatMap(({ resolved }) => resolved), roots: results.reduce((sum, { roots }) => sum + roots, 0),
        ms: Math.max(...results.map(({ ms }) => ms)) }));
      return 0;
    }
    const child = compare(undefined, 'inherit');
    const [status] = await once(child, 'close');
    return status ?? 75;
  }

  const env = { ...process.env,
    HAPPIER_COMMIT_GATE_ARRIVED_AT: process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT || String(Date.now()),
    HAPPIER_COMMIT_COHERENCE_SLOT: 'any' };
  const launcher = join(runner, 'apps/stack/bin/hstack-exec');
  const runStage = async (step, candidates) => {
    const compiling = step === 'execute';
    const command = admittedCommand(pool, [process.execPath, entry, ...argv, `--worker-coherence-slot=${step}`],
      false, compiling ? projects : undefined, compiling ? compilerClass : 'dependency-install',
      undefined, launcher, [exactGateWorktreeAdmissionLocks(candidates),
        ...(queueFirst ? ['--queue-first'] : []),
        ...(compiling && measureFullCoherenceMemory ? ['--measure-full-coherence-memory', `--judged-trees=${base},${tree}`] : []),
        `--identity-arg=${process.execPath}`,
        `--identity-arg=${compiling ? COHERENCE_CHECKER : 'scripts/workspaces/commitPackageTypecheck.mjs'}`,
      ]);
    const child = spawn(command[0], command.slice(1), { cwd: runner, env, stdio: 'inherit' });
    const [status] = await once(child, 'close');
    return status ?? 75;
  };
  const prepare = treeDependencyPreparer({ repo, state: pool, worktreeRev: ref });
  const hasPreparedGeneration = prepare.matchesGeneration(tree);
  // Readiness only guides placement. The admitted compiler can repair a
  // generation that changes before it acquires its actual lease.
  let ready = slots.filter(({ dir }) => hasPreparedGeneration(dir));
  if (!ready.length) {
    const status = await runStage('prepare', slots);
    if (status !== 0) return status;
    ready = slots.filter(({ dir }) => hasPreparedGeneration(dir));
  }
  return runStage('execute', ready.length ? ready : slots);
}

function admittedCommand(repo, payload, cached, projects, className = 'compilation', judgment,
  launcher = fileURLToPath(new URL('../../apps/stack/bin/hstack-exec', import.meta.url)), admissionOptions = []) {
  // Native Windows has no shell admission; it runs the payload directly (as the checker does).
  // The admitted argv is the admission identity: only stable arguments, so the broker sizes it from
  // this identity's recorded kernel peak; the request travels in env.
  return cached || process.platform === 'win32' ? payload : [launcher,
    '--heavyweight-admission', `--class=${className}`, `--machine=${process.env.HAPPIER_DEV_TARGET_EXECUTION === '1' ? 'worker' : 'local'}`,
    ...admissionOptions,
    ...(projects ? [`--projects=${projects}`] : []),
    ...(judgment ? [`--judged-trees=${judgment.trees.join(',')}`, ...(judgment.selectionFile
      ? [`--judged-files-file=${judgment.selectionFile}`] : judgment.files.map(file => `--judged-file=${file}`))] : []),
    '--exec-admitted', '--', ...payload];
}

async function rollingEntryLoads(repo) {
  const env = process.env;
  const state = commitPackageTypecheckStateDir(repo, env);
  const head = () => gitAt(repo)(['rev-parse', 'HEAD']).trim();
  const log = console.error;
  const post = entry => postBoardEntry(repo, entry);
  for (;;) {
    let attempted;
    try {
      await withWorkspaceBundleLock(async () => {
        attempted = head();
        const verdict = readRollingRuntimeEntryVerdict({ repo, env });
        if (verdict?.revision === attempted && (verdict.status === 'GREEN' || verdict.culprit)) {
          await publishRuntimeEntryLoadEpisode({ repo, state, head: attempted, env, log, post });
          return;
        }
        try {
          await rollingRuntimeEntryLoads({
            repo, head: attempted, env, post, log, isCurrent: () => head() === attempted,
            onAttribution: graph => log(`[rolling-entry-loads] ${attempted} attribution pending for ${graph}`),
          });
        } catch (error) {
          await publishRuntimeEntryLoadEpisode({ repo, state, head: attempted, env, log, post, error,
            baseline: verdict?.status === 'RED' && !verdict.culprit ? verdict.base : verdict?.revision });
          throw error;
        }
      }, { lockPath: join(state, 'runtime-entry-loads.lock'), timeoutMs: null, wait: false });
    } catch (error) {
      if (error?.code === WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) return 0;
      throw error;
    }
    // A commit can arrive while the previous lock holder is releasing the lock.
    if (attempted === head()) return 0;
  }
}



/** Run the comparison in its own process. Importing the checker here would deadlock: it imports this entry. */
export async function commitTypeCoherenceDiagnostics({ repo, base, tree, env, bundledPluginSources = false, queueFirst = false, parts = 1 }) {
  const checker = fileURLToPath(new URL('./checkCommitTypeCoherence.mjs', import.meta.url));
  return await new Promise((resolve, reject) => {
    const child = spawnForegroundCommand(process.execPath, [checker, `--base=${base}`, `--tree=${tree}`,
      '--diagnostics', '--follow-head', ...(queueFirst ? ['--queue-first'] : []), ...(parts > 1 ? [`--parts=${parts}`] : []), ...(bundledPluginSources ? ['--bundled-plugin-sources'] : [])], { cwd: repo, env,
      stdio: ['ignore', 'pipe', 'inherit'], ownedProcessGroup: true });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('close', (nativeCode, nativeSignal) => {
      try {
        const { status, signal } = getForegroundCommandResult(child, nativeCode, nativeSignal);
        if (status !== 0) throw Object.assign(new Error(`compiler comparison exited (${signal ?? status})`),
          { exitCode: status });
        resolve(JSON.parse(output));
      } catch (error) { reject(error); }
    });
  });
}

async function followRollingRef(repo, head, revision, run, watchedRef = 'HEAD') {
  const git = gitAt(repo);
  const ref = git(['rev-parse', '--symbolic-full-name', watchedRef]).trim();
  const files = ['HEAD', 'packed-refs', ...(ref === 'HEAD' ? [] : [ref])];
  const dirs = new Map();
  for (const name of files) {
    let path = git(['rev-parse', '--path-format=absolute', '--git-path', name]).trim();
    // A branch stored in packed-refs may not have a loose-ref directory yet.
    while (!existsSync(dirname(path))) path = dirname(path);
    const dir = dirname(path);
    if (!dirs.has(dir)) dirs.set(dir, new Set());
    dirs.get(dir).add(basename(path));
  }
  const controller = new AbortController();
  const { signal } = controller;
  const refresh = () => {
    try {
      if (head() !== revision) controller.abort(rollingHeadSuperseded);
    } catch (error) {
      controller.abort(error);
    }
  };
  const observer = createFileChangeObserver(dirs.keys(), {
    isRelevant: (dir, filename) => filename == null || dirs.get(dir).has(String(filename)),
    onError: error => controller.abort(error),
  });
  const assertCurrent = () => {
    refresh();
    signal.throwIfAborted();
  };
  try {
    observer.subscribe(refresh);
    assertCurrent();
    return await run({ signal, assertCurrent });
  } catch (error) {
    if (error === rollingHeadSuperseded) return rollingHeadSuperseded;
    throw error;
  } finally {
    observer.close();
  }
}



export async function commitPackageTypecheckMain(argv, entry = fileURLToPath(import.meta.url)) {
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete process.env[name];
  if (argv.includes('--worker-runtime-entry-loads')) return await workerRuntimeEntryLoads(argv, entry);
  if (argv.includes('--worker-coherence')) return await workerCoherence(argv, entry);
  if (argv.includes('--rolling-entry-loads')) {
    return await rollingEntryLoads(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
  }
  console.error('runExactTree.mjs and checkCommitTypeCoherence.mjs start this file; it has no use by hand');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.connected && process.argv[2]?.startsWith('--rolling')) process.disconnect();
  try {
    process.exitCode = await commitPackageTypecheckMain(process.argv.slice(2));
  } catch (error) {
    console.error(error?.stderr?.toString?.() || error?.message || error);
    process.exitCode = 2;
  }
}
