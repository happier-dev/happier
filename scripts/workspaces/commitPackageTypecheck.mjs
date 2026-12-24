#!/usr/bin/env node
// Commit-time typecheck of the top-level `packages/*` workspaces a packet touches, plus their
// `packages/*` dependents (owner ruling 2026-11-15). It closes the class the textual producer
// closure cannot see: a consumer reading a field, id or type its uncommitted producer adds.
//
//   node scripts/workspaces/commitPackageTypecheck.mjs --base=<rev> --tree=<tree-ish>
//   node scripts/workspaces/commitPackageTypecheck.mjs --scope=apps/ui --tree=<revision>
//   node scripts/workspaces/commitPackageTypecheck.mjs <commit>...     (each against its first parent)
//
// Each package's authored source project (`tsconfig.json`) is compiled by the canonical compiler
// owner (runTypeScriptCli.mjs, with its declaration preparation), followed by the package's own
// declaration emit (TS2883/TS7056 are declaration-emit diagnostics a `--noEmit` check hides), inside
// ONE persistent worktree per host and repository. The worktree keeps the compiler's incremental and declaration state between
// checks and moves its files, index and detached HEAD to each selected tree; its dependencies are installed by
// the canonical dependency refresh that hstack-exec runs for the admitted payload. Results are cached
// per (tree, package): a tree's diagnostics are a function of its bytes, so a moved HEAD is just
// another tree, and the next candidate's parent is usually the tree checked last. Only diagnostics new
// relative to the comparison tree count (commitTypeCoherenceDiagnostics owns that comparison).
// Rolling packages include direct changes to independently typecheckable plugins.
//
// Rolling compiler scopes follow landed HEAD independently. The verified ref advances only
// after a complete green verdict for one exact tree. Attribution and broad reports have
// separate custody.
//
// The commit gate (commitGateTypecheck, entry commitGateTypecheck.mjs; P03-GATE-TC 2026-11-18) reuses this owner per
// packet: the packages/* and packages/plugins/* workspaces the packet itself touches (no dependents), its tree against
// its parent, rows from a worker lane of its own (`--lane=gate`) so it never waits behind a rolling app compile.
//
// Exit status: 0 no new diagnostics, nothing to check, or warn-only mode (COMMIT_PACKAGE_TYPECHECK_BLOCKING
// false: would-be refusals print `WARN`); when blocking, 1 for new diagnostics or a candidate compile that
// did not complete while its parent did, 2 for usage or runtime failure (fail closed).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { constants as osConstants, homedir, setPriority, tmpdir } from 'node:os';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CompilerDiagnosticOutsideRepositoryError, compilerDiagnosticFromLine } from '../testing/lib/compilerBaseline.mjs';
import { TEST_FILE_RE } from '../testing/lib/testFileNames.mjs';
import { COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, COMMIT_TYPE_COHERENCE_WORKTREE_SLOTS as EXACT_GATE_WORKTREE_SLOTS, isTypeScriptCompilationClass, coherenceAdmissionProjects, supportsFocusedTestTools } from '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { claimFocusedWorktree } from '../../apps/stack/scripts/utils/dev_targets/focused_worktree_pool.mjs';
import { CLI_SOURCE_ONLY_PREPARATION } from '../../apps/cli/scripts/vitestPreparation.mjs';
import { removeOwnedDirectorySync } from '../../apps/stack/scripts/utils/fs/fs.mjs';
import { getForegroundCommandResult, redactFailureDiagnostic, runCaptureResult, spawnForegroundCommand } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { resolveReleasedSpawn } from '../../apps/stack/scripts/utils/proc/released_spawn.mjs';
import { classifyDevTargetSshDiagnostic } from '../../apps/stack/scripts/utils/dev_targets/ssh_transport.mjs';
import { diagnosticHunks, newDiagnostics } from './commitTypeCoherenceDiagnostics.mjs';
import { groupDiagnosticCauses } from './rollingDiagnosticCauses.mjs';
import { WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE, callerHoldsWorkspaceBundleLock,
  isWorkspaceBundleLockActive, withWorkspaceBundleLock } from './workspaceBundleLock.mjs';
import { BOARD_PATH, commitLane, commitLanesSince } from '../board/postBoardEntry.mjs';
import packageExportMatch from '../../packages/cli-common/packageExportMatch.cjs';
import { packageNameOfSpecifier, resolveWorkspaceSource, workspaceSourcePackageClosure } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { generatedOutputDriftRepair, affectsBundledPluginCompile, readCommitTreeWorkspacePackages,
  selectCommitTreeEntryGraphs, ROLLING_ENTRY_LOAD_RESULT,
  reportRollingEntryLoadDiskRefusal, renderRollingGeneratedOutputs, renderRollingRuntimeGeneratedOutputs,
  isRollingGeneratedOutput, isRollingDeferredProductOutput, isRegisteredGeneratedOutput,
  PROTOCOL_EXPORTS_MANIFEST, rollingApiInputsChanged } from './commitTreeEntryLoads.mjs';
import { SDK_API_CENSUS } from './actionDtoCommitInputs.mjs';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
import { COMMIT_GATE_DISK_LOW, waitForCommitGateDisk } from './commitGateScratch.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from './controllerDiskFloorBytes.mjs';
import { createFileChangeObserver } from '../../packages/cli-common/fileChangeObserver.mjs';
import { collectPackageBuildOutputTargets } from '../../packages/cli-common/packageBuildOutputTargets.mjs';
import { reportWorkerRowsProgress, startWorkerRowsCpuProgress, watchGitWorkerTransport, WORKER_ROWS_STALLED } from './workerRowsProgress.mjs';

const EXACT_DECLARATION_DIRS = new Set(['packages/protocol', 'packages/plugin-sdk']);
const TYPECHECK_INCOMPLETE_EXIT = 2;
const TYPECHECK_ATTRIBUTION_DEFERRED_EXIT = 3;
const ATTRIBUTION_LANE = 'attribution';
const PROTOCOL_WORKER_PACKAGE = '--packages=packages/protocol';
const ROLLING_VERDICT_SCOPES = ['apps/ui', 'apps/cli', 'apps/server', 'packages'];
const ROLLING_NOTICE_OWNER = 'P03 ORCH';
const ROLLING_INFO_AGE_MS = 30 * 60 * 1000;
const ROLLING_STALE_MS = 2 * 60 * 60 * 1000;
const rollingHeadSuperseded = Symbol('rolling HEAD superseded');
const WORKER_ROUND_SUPERSEDED = 'worker-round-superseded';
const rollingToolingChanged = Symbol('rolling tooling changed');
const attributionDeferred = Symbol('rolling attribution needs another compiler turn');
const BROAD_REPLAY_PATH = /^(?:(?:apps|packages|scripts)\/.*\.(?:[cm]?[jt]sx?|json)$|pnpm-(?:lock|workspace)\.yaml$|[^/]+\.(?:json|d\.[cm]?ts)$|\.npmrc$|\.github\/feature-policy\/|patches\/)/u;
const COMPILER_INPUT = /\.(?:[cm]?[jt]sx?|json)$/u;
/** App workspaces the rolling HEAD typecheck follows, one scope each. */
export const ROLLING_APP_SCOPES = Object.freeze(['apps/server', 'apps/cli', 'apps/ui']);
const BROAD_SCOPE = 'broad';
const TYPES_SCOPE = 'types';
// One grant holds these compiler processes. The largest projects are the App, the CLI, the Server and the shared tests.
const ROLLING_TYPES_PARTS = 4;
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
const CHANGED_TESTS_RESULT = 'HAPPIER_ROLLING_CHANGED_TESTS ';
const ROLLING_TURN_SCOPES = [...ROLLING_APP_SCOPES, BROAD_SCOPE];
const isAppScope = dir => ROLLING_APP_SCOPES.includes(dir);
const GLOBAL_DIAGNOSTIC = /^error TS(\d+): (.+)$/u;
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

function commitWorkspaceCompilerInputs({ repo, base, tree }) {
  const changed = nulList(gitAt(repo)(['diff-tree', '-r', '-z', '--name-only', '--no-renames', base, tree]))
    .filter(path => COMPILER_INPUT.test(path) || path === 'pnpm-workspace.yaml');
  if (!changed.length) return { workspaces: new Map(), typed: new Set(), touched: new Set() };
  const workspaces = readCommitTreeWorkspacePackages(repo, tree);
  const names = [...workspaces.keys()];
  const dirs = names.map(name => workspaces.get(name).root);
  const configs = readBlobs(repo, dirs.map(dir => `${tree}:${dir}/tsconfig.json`));
  const typed = new Set(names.filter((_, index) => configs[index] !== undefined));
  const roots = dirs.map((dir, index) => [dir, names[index]]).sort(([a], [b]) => b.length - a.length);
  const touched = new Set(changed.includes('pnpm-workspace.yaml') ? names : changed
    .map(path => roots.find(([dir]) => path.startsWith(`${dir}/`))?.[1]).filter(Boolean));
  return { workspaces, typed, touched };
}

const workspaceDependencies = manifest => Object.keys({ ...manifest.dependencies, ...manifest.devDependencies,
  ...manifest.peerDependencies, ...manifest.optionalDependencies });

// Follow dependencies through every workspace before separating the app lanes
// and filtering out producers that have no compilation of their own.
function compilerSelection(request) {
  const { workspaces, typed, touched } = commitWorkspaceCompilerInputs(request);
  const selected = new Set(touched);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, { manifest }] of workspaces) {
      if (!selected.has(name) && workspaceDependencies(manifest).some(dependency => selected.has(dependency))) {
        selected.add(name);
        grew = true;
      }
    }
  }
  const eligible = name => typed.has(name) && !isAppScope(workspaces.get(name).root);
  const visited = new Set();
  const ordered = [];
  const visit = name => {
    if (visited.has(name)) return;
    visited.add(name);
    for (const dependency of workspaceDependencies(workspaces.get(name).manifest)) if (selected.has(dependency)) visit(dependency);
    if (eligible(name)) ordered.push(workspaces.get(name).root);
  };
  for (const name of [...selected].sort()) visit(name);
  const roots = new Set([...selected].map(name => workspaces.get(name).root));
  return {
    touched: [...touched].filter(eligible).map(name => workspaces.get(name).root).sort(),
    packages: ordered,
    apps: ROLLING_APP_SCOPES.filter(dir => roots.has(dir)),
  };
}

/** Typed workspaces affected by this range, in producer order. The three dedicated app lanes are separate. */
export function commitTypecheckPackages(request) {
  const { touched, packages } = compilerSelection(request);
  return { touched, packages };
}

/** Compiler inputs directly changed by the packet, without transitive consumers. */
export function commitTouchedScopes(request) {
  const { workspaces, typed, touched } = commitWorkspaceCompilerInputs(request);
  return [...touched].filter(name => typed.has(name)).flatMap(name => {
    const { root, manifest } = workspaces.get(name);
    return isAppScope(root) || (root.startsWith('packages/') && manifest.scripts?.typecheck) ? [root] : [];
  }).sort();
}

/**
 * The commit gate's typecheck plan (P03-GATE-TC 2026-11-18, measured on the commits' own trees): every touched
 * packages/* and packages/plugins/* workspace is checked before the commit lands (blocking); a touched app
 * (apps/server, apps/cli, apps/ui: tens of minutes per compile) is checked by the rolling owner right after it lands.
 */
export function commitGateTypecheckPlan({ repo, base, tree }) {
  const scopes = commitTouchedScopes({ repo, base, tree });
  return { blocking: scopes.filter(dir => !isAppScope(dir)), detached: scopes.filter(isAppScope) };
}

export function commitTypecheckApps(request) {
  return compilerSelection(request).apps;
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

/** Parses compiler output; `null` when the compiler did not finish with a verdict. */
export function packageTypecheckRows(result, cwd, rootDir) {
  if (result.error || result.signal || ![0, 1, 2].includes(result.status)) return null;
  // The compiler continues after declaration preparation fails. Its diagnostics can be
  // downstream effects of missing inputs and cannot be attributed to this tree.
  if (/^\[typecheck-declaration-failure\] /mu.test(result.stderr)) return null;
  if (/^\[typecheck-failure\] compiler: .* reason=partition-not-checked(?:\s|$)/mu.test(result.stderr)) return null;
  const rows = [];
  for (const line of `${result.stdout}\n${result.stderr}`.split(/\r?\n/u)) {
    const located = compilerDiagnosticFromLine(line, cwd, rootDir);
    if (located) rows.push({ file: located.file, line: located.line, column: located.column, code: located.code, text: located.message });
    const global = GLOBAL_DIAGNOSTIC.exec(line);
    if (global) rows.push({ file: '<global>', line: 0, column: 0, code: Number(global[1]), text: global[2] });
  }
  if (result.status !== 0 && rows.length === 0) return null;
  return rows;
}

function withCompilerOutput(env, run) {
  const output = mkdtempSync(join(env.TMPDIR || tmpdir(), 'happier-commit-typecheck-'));
  const descriptors = [];
  try {
    descriptors.push(openSync(join(output, 'stdout'), 'w'));
    descriptors.push(openSync(join(output, 'stderr'), 'w'));
    return run(output, descriptors);
  } finally {
    for (const descriptor of descriptors) closeSync(descriptor);
    rmSync(output, { recursive: true, force: true });
  }
}

function compilerFailureLines(lines) {
  return lines.filter(line => /^\[typecheck-(?:declaration-failure|failure(?:-detail)?)\] /u.test(line)).slice(0, 3);
}

/** One compiler run through the worktree's canonical compiler owner, its output parsed into rows. */
function runPackageCompiler(worktree, cwd, args, env) {
  return withCompilerOutput(env, (output, descriptors) => {
    // Regular files, not pipes: a compiler descendant can keep a pipe open after the compiler exits.
    const result = spawnSync(process.execPath, [join(worktree, 'scripts/workspaces/runTypeScriptCli.mjs'), ...args, '--pretty', 'false'],
      { cwd, env, stdio: ['ignore', ...descriptors] });
    const stdout = readFileSync(join(output, 'stdout'), 'utf8');
    const stderr = readFileSync(join(output, 'stderr'), 'utf8');
    const rows = packageTypecheckRows({ ...result, stdout, stderr }, cwd, worktree);
    const lines = stderr.split(/\r?\n/u).filter(Boolean);
    const diagnostics = lines.filter(line => line.startsWith('[typecheck-'));
    return { rows, failure: `exit=${result.status ?? 'none'} signal=${result.signal ?? 'none'}${result.error ? ` error=${result.error.code}` : ''}`,
      detail: rows ? undefined : redactFailureDiagnostic(compilerFailureLines(diagnostics).join('\n'), env),
      tail: diagnostics.length ? diagnostics.slice(-3) : lines.slice(0, 3) };
  });
}

/** The declaration-emit project for a package whose authored project publishes declarations (its build
 * emits them), or null. Type roots stay the package's own: an extending config elsewhere would otherwise
 * look for `types` beside itself (TS2688), as the declaration preparation owner also pins them.
 * Pin the authored source root because an external config changes TypeScript's default (TS5011). */
function declarationProject(cwd, state) {
  const ts = createRequire(join(cwd, 'package.json'))('typescript');
  const configPath = join(cwd, 'tsconfig.json');
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} });
  if (parsed?.options.declaration !== true || parsed.options.noEmit === true) return null;
  return { extends: configPath, compilerOptions: {
    noEmit: false, declaration: true, emitDeclarationOnly: true, noCheck: true, declarationMap: false, sourceMap: false,
    incremental: true, outDir: join(state, 'out'), declarationDir: join(state, 'out'), tsBuildInfoFile: join(state, 'tsbuildinfo'),
    rootDir: parsed.options.rootDir ?? cwd,
    typeRoots: ts.getEffectiveTypeRoots(parsed.options, { getCurrentDirectory: () => cwd }),
  } };
}

/**
 * A package's source typecheck plus its declaration emit. `--noEmit` reports declaration diagnostics
 * (TS2883 non-portable inferred type, TS7056 type too large to serialize) only when the program has
 * no other error, so a package carrying any known error never shows them (2026-11-17: TS2883 escaped
 * twice). The second run emits the authored project's declarations with `noCheck`, so it adds only
 * declaration diagnostics, into this host's commit-typecheck state (incremental there), resolving
 * workspace dependencies through the declarations the first run prepared, as the package build does.
 */
function compilePackage(worktree, dir, env) {
  const cwd = join(worktree, dir);
  const started = Date.now();
  const checked = runPackageCompiler(worktree, cwd, ['--noEmit', '-p', 'tsconfig.json'], env);
  const state = join(worktree, '..', 'declarations', dir.replaceAll('/', '__'));
  const config = checked.rows && declarationProject(cwd, state);
  if (!config) return { ...checked, ms: Date.now() - started };
  mkdirSync(state, { recursive: true });
  const project = join(state, 'tsconfig.json');
  writeFileSync(project, JSON.stringify(config));
  const declarationStarted = Date.now();
  const declared = runPackageCompiler(worktree, cwd, ['-p', project], env);
  return { ...(declared.rows ? { rows: [...checked.rows, ...declared.rows] } : declared), ms: Date.now() - started,
    declarationMs: Date.now() - declarationStarted };
}

/** Use the compiler owner's per-partition files before the capture directory retires. */
function readAppCompilerReports(reportsDir) {
  return readdirSync(reportsDir).filter(name => name.endsWith('.json')).sort().map(name =>
    JSON.parse(readFileSync(join(reportsDir, name), 'utf8')));
}

function appCompilerFailure(reports, { stdout, stderr }, env) {
  const preparation = compilerFailureLines(stderr.split(/\r?\n/u));
  const partitions = reports.filter(report => report.status !== 0 || report.signal || report.error);
  const outputs = partitions.map(report => ({
    project: report.project ?? '<compiler>',
    stdout: report.stdout ?? '',
    stderr: report.stderr ?? '',
  }));
  if (!outputs.length) outputs.push({ project: '<compiler>', stdout, stderr });

  const full = outputs.map(output => [
    output.project,
    ...['stderr', 'stdout'].filter(stream => output[stream].trim()).map(stream => `${stream}:\n${output[stream].trimEnd()}`),
  ].join('\n')).join('\n');
  const sample = outputs.flatMap(output => {
    const lines = `${output.stdout}\n${output.stderr}`.split(/\r?\n/u).map(line => line.trim())
      .filter(line => line && !/error TS6305:/u.test(line));
    return lines.length ? [`${output.project}: ${lines.slice(0, 2).join(' | ')}`] : [];
  }).slice(0, 3);
  return {
    detail: redactFailureDiagnostic([...preparation, ...sample].join('\n'), env),
    output: redactFailureDiagnostic(full, env),
  };
}

/** The app's own finite source typecheck (its `typecheck:source:finite` compiler step, without the
 * generated-input checks chained before it), through the canonical compiler owner. */
function compileApp(worktree, dir, env) {
  const cwd = join(worktree, dir);
  // Rolling comparisons read captured source directly and skip lifecycle scripts.
  const generatedInputStarted = Date.now();
  const preparation = dir === 'apps/ui' ? 'prepareUiBrowserBundles.mjs'
    : dir === 'apps/server' ? 'preparePublicRendererAssets.mjs' : null;
  if (preparation && existsSync(join(cwd, 'scripts', preparation))) {
    const result = spawnSync(process.execPath, [join(cwd, 'scripts', preparation)], { cwd, env, encoding: 'utf8' });
    if (result.status !== 0) return {
      rows: null, ms: 0, failureCode: 'generated-input-preparation',
      failure: `${preparation} exited ${result.status ?? result.signal ?? result.error?.code}: ${result.stderr?.trim().slice(-1200) ?? ''}`,
    };
  }
  const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  const script = String(manifest.scripts?.['typecheck:source:finite'] ?? manifest.scripts?.['typecheck:local'] ?? '');
  const step = script.split('&&').map(part => part.trim()).find(part => /runTypeScriptCli\.mjs/u.test(part));
  if (!step) return { rows: null, ms: 0, failure: 'no runTypeScriptCli step in typecheck:source:finite' };
  const [program, ...args] = step.split(/\s+/u);
  if (program !== 'node') return { rows: null, ms: 0, failure: `unsupported typecheck step ${program}` };
  const started = Date.now();
  return withCompilerOutput(env, (output, descriptors) => {
    // HAPPIER_TYPECHECK_REPORT_DIR makes the compiler owner print plain (--pretty false) diagnostics.
    const reports = join(output, 'reports');
    mkdirSync(reports);
    const result = spawnSync(process.execPath, args, { cwd, env: { ...env, HAPPIER_TYPECHECK_REPORT_DIR: reports }, stdio: ['ignore', ...descriptors] });
    const stdout = readFileSync(join(output, 'stdout'), 'utf8');
    const stderr = readFileSync(join(output, 'stderr'), 'utf8');
    const failureCode = /^\[typecheck-failure\] ([a-z][a-z0-9-]*(?::[A-Za-z0-9_]+)?)(?:\s|$)/mu.exec(stderr)?.[1];
    const rows = packageTypecheckRows({ ...result, stdout, stderr }, cwd, worktree);
    const partitions = result.status !== 0 || !rows ? readAppCompilerReports(reports) : [];
    if (rows?.length) annotateDeclarationDiagnostics(rows, partitions, cwd, worktree);
    const phaseTimings = stderr.split("\n").filter(line => line.startsWith('[typecheck-timing] '));
    return { rows, ms: Date.now() - started, generatedInputMs: started - generatedInputStarted, phaseTimings,
      failureCode, failure: `exit=${result.status ?? 'none'} signal=${result.signal ?? 'none'}${result.error ? ` error=${result.error.code}` : ''}`,
      ...(rows ? {} : appCompilerFailure(partitions, { stdout, stderr }, env)) };
  });
}
/**
 * An app with its own build project is also compiled as its build does: that project's files only, by
 * the Microsoft compiler, emitting declarations. The source partitions load test and browser types
 * and may use another compiler, so they missed nine errors that stopped the CLI build (2026-12-23).
 * Only what the source partitions did not report is added.
 */
function compileAppBuild(worktree, dir, env) {
  const checked = compileApp(worktree, dir, env);
  const cwd = join(worktree, dir);
  if (!checked.rows || !existsSync(join(cwd, 'tsconfig.build.json'))) return checked;
  const started = Date.now();
  const outDir = mkdtempSync(join(env.TMPDIR || tmpdir(), 'happier-app-build-'));
  try {
    const built = runPackageCompiler(worktree, cwd, ['-p', 'tsconfig.build.json', '--noEmit', 'false', '--emitDeclarationOnly',
      '--singleThreaded', '--outDir', outDir], { ...env, HAPPIER_TYPESCRIPT_COMPILER: 'microsoft' });
    const buildMs = Date.now() - started;
    if (!built.rows) return { ...built, ms: checked.ms + buildMs };
    // The two compilers can word one error differently, so its place and code identify it.
    const place = ({ file, line, column, code }) => `${file}:${line}:${column}:${code}`;
    const known = new Set(checked.rows.map(place));
    return { ...checked, rows: [...checked.rows, ...built.rows.filter(row => !known.has(place(row)))], ms: checked.ms + buildMs };
  } finally { rmSync(outDir, { recursive: true, force: true }); }
}
const compileScope = (worktree, dir, env) => (isAppScope(dir) ? compileAppBuild : compilePackage)(worktree, dir, env);

// Package rows include declaration emit and exclude failed declaration preparation. Older
// cached package rows may contain resulting diagnostics, so they cannot be used for attribution.
// The Server and UI programs can both resolve the installed Prisma types.
// Discard rows recorded before schema-only moves refreshed those inputs.
// CLI rows include its build program; rows recorded without it cannot show who brought a build error.
const resultCachePath = (state, treeId, dir, env = process.env) => {
  const suffix = dir === 'apps/server' || dir === 'apps/ui' ? '.prepared-prisma'
    : dir === 'apps/cli' ? '.with-build' : isAppScope(dir) ? '' : '.prepared-declarations';
  const compiler = env?.HAPPIER_TYPESCRIPT_COMPILER === 'microsoft' ? '.microsoft' : '';
  return join(state, 'results', treeId, `${dir.replaceAll('/', '__')}${suffix}${compiler}.json`);
};

// Global diagnostics can reflect missing generated inputs. Keep them in the
// current verdict, but never let them satisfy a retry, including from old caches.
const hasGlobalDiagnostic = rows => rows?.some(row => row.file === '<global>');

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
    reportWorkerRowsProgress(`reinstalling dependencies for ${tree.slice(0, 11)} because the worktree dependency generation changed before compilation`);
    prepare(tree);
  } else if (readFileSync(join(options.state, 'worktree-tree'), 'utf8').trim() !== tree) {
    moveWorktree(options, tree);
  }
}

// TS2688 also covers an authored reference typo. Require a declared npm
// dependency in the selected tree before treating it as an installation failure.
function missingAmbientDeclaration(repo, treeId, dir, rows) {
  const names = rows.flatMap(row => {
    if (row.file !== '<global>' || row.code !== 2688) return [];
    const name = /^Cannot find type definition file for '([^']+)'\./u.exec(row.text)?.[1];
    return name ? [name] : [];
  });
  if (!names.length) return null;
  const git = gitAt(repo);
  const manifests = nulList(git(['ls-tree', '-z', '--name-only', treeId, '--', `${dir}/package.json`, 'package.json']));
  for (const path of manifests) {
    const { dependencies, devDependencies, peerDependencies, optionalDependencies } = JSON.parse(git(['show', `${treeId}:${path}`]));
    const declared = { ...dependencies, ...devDependencies, ...peerDependencies, ...optionalDependencies };
    for (const name of names) {
      const typesName = `@types/${name.replace(/^@/u, '').replace('/', '__')}`;
      if (Object.hasOwn(declared, name) || Object.hasOwn(declared, typesName)) return name;
    }
  }
  return null;
}

const WORKSPACE_OUTPUT_FAILURE = 'missing-workspace-build-output:';
const workspaceOutputFailure = code => typeof code === 'string' && code.startsWith(WORKSPACE_OUTPUT_FAILURE);
const workspaceOutputReason = code => `environment: missing workspace build output (${code.slice(WORKSPACE_OUTPUT_FAILURE.length)})`;

// TS7016 from a published JS export can be judged from its resolved path.
// TS2307 needs the actual compiler worktree to verify the missing output.
function missingPublishedDeclaration(repo, treeId, rows, worktree) {
  let workspaces;
  for (const row of rows) {
    const match = worktree
      ? row.code === 2307 && /^Cannot find module '([^']+)'/u.exec(row.text)
      : row.code === 7016 && /for module '([^']+)'. '([^']+)'/u.exec(row.text);
    if (!match) continue;
    const [, specifier, resolvedJs] = match;
    const name = packageNameOfSpecifier(specifier);
    workspaces ??= readCommitTreeWorkspacePackages(repo, treeId);
    const owner = workspaces.get(name);
    if (!owner) continue;
    const subpath = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
    const exported = packageExportMatch.matchPackageExport(owner.manifest.exports, subpath);
    if (!exported) continue;
    const declarationTargets = collectPackageBuildOutputTargets({ exports: exported.declaration })
      .filter(target => target.startsWith('./dist/') && /\.d\.[cm]?ts$/u.test(target))
      .map(target => packageExportMatch.substitutePackageExportTarget(target, exported.replacement).slice(2));
    if (!declarationTargets.length) continue;
    if (worktree) {
      // A composed check can pull source owned by another workspace. That
      // source's manifest determines whether it may use the publication.
      const importer = [...workspaces.values()].reduce((nearest, entry) =>
        row.file.startsWith(`${entry.root}/`) && (!nearest || entry.root.length > nearest.root.length) ? entry : nearest, null);
      if (!importer || !['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
        .some(field => Object.hasOwn(importer.manifest[field] ?? {}, name))) continue;
      if (declarationTargets.some(target => existsSync(join(worktree, owner.root, target)))) continue;
    } else {
      const resolvedPath = resolvedJs.replaceAll('\\', '/');
      const emittedDeclaration = resolvedPath.replace(/\.([cm]?)js$/u, '.d.$1ts');
      if (!resolvedPath.includes(`/${owner.root}/dist/`)
        || !declarationTargets.some(target => emittedDeclaration.endsWith(`/${owner.root}/${target}`))) continue;
    }
    let source;
    try { source = resolveWorkspaceSource(workspaces, specifier); } catch { continue; }
    const sourcePath = relative(resolve('.'), source).replaceAll('\\', '/');
    if (!/\.[cm]?tsx?$/u.test(sourcePath) || /\.d\.[cm]?ts$/u.test(sourcePath)) continue;
    if (gitAt(repo)(['ls-tree', '--name-only', treeId, '--', sourcePath]).trim() === sourcePath) return specifier;
  }
  return null;
}

/** Rows per (tree, package) from the result cache, compiling the missing ones in the warm worktree, or, with
 * `remote`, taking them from a worker (`remote(treeId, dirs, side)` -> Map of rows or null per package).
 * The caller holds the worktree lock and, when anything compiles here, compiler admission. */
function setTypecheckFailure(rows, dir, code, detail) {
  rows.failures ??= new Map();
  rows.failures.set(dir, code);
  if (detail) {
    rows.failureDetails ??= new Map();
    rows.failureDetails.set(dir, detail);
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

export function treeTypechecker({ repo, state, env, log, compile = compileScope, bootstrap, remote = null, worktreeRev = 'HEAD', capturedWorktree, worktreeState = state, onCompilePackage, borrowed = false }) {
  const worktree = capturedWorktree ?? join(worktreeState, 'worktree');
  const compileEnv = compileEnvOf(env, capturedWorktree ? undefined : worktree, { borrowed });
  const prepareDependencies = treeDependencyPreparer({ repo, state: worktreeState, env, log, bootstrap, worktreeRev });
  const timings = [];
  const judgeRows = (treeId, rows, side, dir) => {
    if (!rows) return rows;
    const ambient = missingAmbientDeclaration(repo, treeId, dir, rows);
    const workspace = ambient ? null : missingPublishedDeclaration(repo, treeId, rows);
    if (!ambient && !workspace) return rows;
    const reason = ambient ? `missing-ambient-declaration: ${ambient}` : `missing-workspace-declaration: ${workspace}`;
    log(`[commit-package-typecheck] ${side} ${dir} incomplete ${reason}`);
    return null;
  };
  const readCachedRows = (treeId, dir, side) => {
    try {
      const { rows } = JSON.parse(readFileSync(resultCachePath(state, treeId, dir, env), 'utf8'));
      if (hasGlobalDiagnostic(rows)) return null;
      return judgeRows(treeId, rows, side, dir);
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      return null;
    }
  };
  const rowsAndMissing = (treeId, packages, side) => {
    const rows = new Map();
    const missing = [];
    const manifests = readBlobs(repo, packages.map(dir => `${treeId}:${dir}/package.json`));
    for (const [index, dir] of packages.entries()) {
      // A package introduced by the candidate has an empty parent baseline.
      const cached = manifests[index] === undefined ? [] : readCachedRows(treeId, dir, side);
      if (cached) rows.set(dir, cached);
      else missing.push(dir);
    }
    return { treeId, side, rows, missing };
  };
  const store = (treeId, dir, { rows, ms }) => {
    if (hasGlobalDiagnostic(rows)) return;
    const path = resultCachePath(state, treeId, dir, env);
    mkdirSync(resolve(path, '..'), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ tree: treeId, package: dir, rows, ms }));
    renameSync(temporary, path);
  };
  const rowsAt = (treeId, packages, side = treeId.slice(0, 10), { worktreePrepared = false } = {}) => {
    const { rows, missing } = rowsAndMissing(treeId, packages, side);
    if (!missing.length) return rows;
    if (remote) return (async () => {
      const started = Date.now();
      const fetched = await remote(treeId, missing, side);
      const ms = Date.now() - started;
      timings.push({ side, step: 'worker', ms });
      for (const dir of missing) {
        // undefined: no worker judged the tree (unreachable, no rows); null: its compile did not complete.
        const workerRows = judgeRows(treeId, fetched?.get(dir), side, dir);
        log(`[commit-package-typecheck] ${side} ${dir} worker ${(ms / 1000).toFixed(1)}s ${workerRows ? `${workerRows.length} diagnostics` : 'incomplete'}`);
        rows.set(dir, workerRows);
        if (workerRows) store(treeId, dir, { rows: workerRows, ms });
        else setTypecheckFailure(rows, dir, fetched?.failures?.get(dir)
          ?? (fetched?.get(dir) === undefined ? 'worker-unavailable' : 'worker-compile-incomplete'), fetched?.failureDetails?.get(dir));
      }
      return rows;
    })();
    if (!capturedWorktree && !worktreePrepared) {
      const bootstrapStarted = Date.now();
      if (prepareDependencies(treeId)) timings.push({ side, step: 'dependencies', ms: Date.now() - bootstrapStarted });
      const moveStarted = Date.now();
      moveWorktree({ repo, state: worktreeState, log, worktreeRev }, treeId);
      timings.push({ side, step: 'move', ms: Date.now() - moveStarted });
    }
    // Exact-tree worktrees bypass command-replica preparation. Refresh this
    // ignored source input from the selected tree before declaration analysis
    // imports Protocol, including policy-only moves with unchanged dependencies.
    try {
      prepareExactTreeFeaturePolicies(worktree, compileEnv, capturedWorktree ? null : worktreeState);
    } catch (error) {
      log(`[commit-package-typecheck] ${side} incomplete generated-input-preparation: ${error.message}`);
      for (const dir of missing) {
        rows.set(dir, null);
        setTypecheckFailure(rows, dir, 'generated-input-preparation');
      }
      return rows;
    }
    for (const dir of missing) {
      onCompilePackage?.(side, dir);
      const started = Date.now();
      let compiled;
      try {
        compiled = compile(worktree, dir, compileEnv);
      } catch (error) {
        if (!(error instanceof CompilerDiagnosticOutsideRepositoryError)) throw error;
        // A diagnostic in a generated config or dependency cannot be attributed
        // to source in this tree. Keep the verdicts for the other workspaces.
        const detail = redactFailureDiagnostic(`${error.message} at ${error.location}`, env);
        compiled = { rows: null, ms: Date.now() - started, failureCode: 'compiler-diagnostic-outside-repository',
          failure: detail, detail };
      }
      const missingOutput = compiled.rows && missingPublishedDeclaration(repo, treeId, compiled.rows, worktree);
      if (missingOutput) {
        compiled.rows = null;
        compiled.failureCode = WORKSPACE_OUTPUT_FAILURE + missingOutput;
        compiled.failure = workspaceOutputReason(compiled.failureCode);
      }
      timings.push({ side, step: dir, ms: compiled.ms, complete: Boolean(compiled.rows) });
      if (compiled.generatedInputMs !== undefined) {
        log(`[commit-package-typecheck] ${side} ${dir} generated-inputs ${compiled.generatedInputMs}ms`);
        for (const timing of compiled.phaseTimings) log(`[commit-package-typecheck] ${side} ${dir} ${timing}`);
      }
      log(`[commit-package-typecheck] ${side} ${dir} ${(compiled.ms / 1000).toFixed(1)}s${compiled.declarationMs === undefined ? '' : ` (declaration emit ${(compiled.declarationMs / 1000).toFixed(1)}s)`} ${compiled.rows ? `${compiled.rows.length} diagnostics` : `incomplete ${compiled.failure} ${compiled.tail?.join(' | ') ?? ''}`}`);
      const judged = judgeRows(treeId, compiled.rows, side, dir);
      rows.set(dir, judged);
      if (judged) store(treeId, dir, compiled);
      else {
        setTypecheckFailure(rows, dir, compiled.failureCode ?? (compiled.rows ? 'compiler-input-incomplete' : 'compiler-incomplete'), compiled.detail);
        if (compiled.output) log(`[commit-package-typecheck] ${side} ${dir} tree=${treeId} compiler output:\n${compiled.output}`);
      }
    }
    return rows;
  };
  /** Rows for several trees. They share the worker dispatch while each tree has its own compile admission. */
  const rowsAtMany = async (requests, { cachedOnly = false } = {}) => {
    if (!remote && !cachedOnly) return requests.map(({ treeId, packages, side }) => rowsAt(treeId, packages, side));
    const cached = requests.map(({ treeId, packages, side }) => rowsAndMissing(treeId, packages, side));
    const pending = cached.filter(entry => entry.missing.length);
    if (pending.length && !cachedOnly) {
      const started = Date.now();
      const dirs = [...new Set(pending.flatMap(entry => entry.missing))];
      const fetched = await remote(pending.map(entry => entry.treeId), dirs, pending.map(entry => entry.side));
      const ms = Date.now() - started;
      timings.push({ side: pending.map(entry => entry.side).join('+'), step: 'worker', ms });
      for (const entry of pending) {
        for (const dir of entry.missing) {
          const workerRows = judgeRows(entry.treeId, fetched?.get(entry.treeId)?.get(dir), entry.side, dir);
          log(`[commit-package-typecheck] ${entry.side} ${dir} worker ${(ms / 1000).toFixed(1)}s ${workerRows ? `${workerRows.length} diagnostics` : 'incomplete'}`);
          entry.rows.set(dir, workerRows);
          if (workerRows) store(entry.treeId, dir, { rows: workerRows, ms });
          else setTypecheckFailure(entry.rows, dir, fetched?.get(entry.treeId)?.failures?.get(dir)
            ?? (workerRows === undefined ? 'worker-unavailable' : 'worker-compile-incomplete'), fetched?.get(entry.treeId)?.failureDetails?.get(dir));
        }
      }
    }
    return cached.map(entry => entry.rows);
  };
  return { rowsAt, rowsAtMany, timings };
}

/** The head rows (same objects) new against the base, per package (commitTypeCoherenceDiagnostics owns the comparison). */
function freshBetween(git, baseTree, headTree, packages, baseRows, headRows) {
  // Hunks only for files the range changes; unchanged files keep every position.
  const changedFiles = new Set(nulList(git(['diff', '--name-only', '-z', '--no-renames', baseTree, headTree])));
  const fresh = [];
  const incomplete = [];
  const unavailable = [];
  for (const dir of packages) {
    const base = baseRows.get(dir);
    const head = headRows.get(dir);
    // A head compile that does not finish while its base's does is the change's doing. Without a
    // complete base nothing can be judged: every head diagnostic would look new.
    if (!head) { (base ? incomplete : unavailable).push(dir); continue; }
    if (!base) { unavailable.push(dir); continue; }
    const files = new Set(base.map(row => row.file).filter(file => changedFiles.has(file)));
    const hunks = new Map([...files].map(file => [file, diagnosticHunks(git(['diff', '--no-ext-diff', '--no-textconv',
      '--no-color', '--no-renames', '--unified=0', baseTree, headTree, '--', file]))]));
    for (const row of newDiagnostics(base, head, hunks)) fresh.push({ dir, row });
  }
  return { fresh, incomplete, unavailable };
}

/**
 * Reconcile historical evidence against the newest complete rolling rows for
 * each workspace. The same hunk mapping used for attribution keeps moved
 * diagnostics recognizable. Missing coverage cannot prove a fix.
 */
async function survivingRollingDiagnostics({ repo, state, scope, rangeHead, rangeTree, items, rangeRows, rowsAtMany, log }) {
  if (!items.length) return items;
  const git = gitAt(repo);
  if (rangeHead === git(['rev-parse', 'HEAD']).trim()) return items;
  const history = firstParentRevisions(git, 'HEAD');
  const rangeIndex = history.get(rangeHead);
  if (rangeIndex === undefined) return items;
  const ledger = join(state, 'verdicts.log');
  const lines = existsSync(ledger) ? readFileSync(ledger, 'utf8').trimEnd().split('\n') : [];
  const newestFirst = lines.reverse()
    .map(line => / ROLLING-(?:ok|RED|BASELINE|INCOMPLETE) scope=(\S+) base=\S+ head=(\S+) packages=(\S+) .* headTree=(\S+) /u.exec(line))
    .filter(verdict => verdict?.[1] === scope && history.get(verdict[2]) < rangeIndex)
    .sort((left, right) => history.get(left[2]) - history.get(right[2]));
  const unchecked = new Set(items.map(({ dir }) => dir));
  const absent = new Set();
  for (const verdict of newestFirst) {
    const [, , head, packages, tree] = verdict;
    const dirs = packages.split(',').filter(dir => unchecked.has(dir));
    if (!dirs.length) continue;
    const [cached] = await rowsAtMany([{ treeId: tree, packages: dirs, side: 'latest judged' }], { cachedOnly: true });
    const judged = dirs.filter(dir => cached.get(dir));
    const fixed = new Set(freshBetween(git, tree, rangeTree, judged, cached, rangeRows).fresh.map(({ row }) => row));
    for (const dir of judged) unchecked.delete(dir);
    for (const { dir, row } of items) {
      if (!fixed.has(row)) continue;
      absent.add(row);
      const message = `ROLLING-DIAGNOSTIC-FIXED scope=${scope} rangeHead=${rangeHead} fixedAt=${head} package=${dir} ${formatRollingDiagnostic(row)}`;
      appendFileSync(ledger, `${new Date().toISOString()} ${message}\n`);
      log(`[rolling-head-typecheck] ${message}`);
    }
    if (!unchecked.size) break;
  }
  return items.filter(({ row }) => !absent.has(row));
}

const declarationCascade = ({ code }) => code === 6305;
const diagnosticLocation = ({ file, line, column, code, text }) => JSON.stringify([file, line, column, code, text]);

function annotateDeclarationDiagnostics(rows, partitions, cwd, worktree) {
  const outputPath = path => relative(worktree, resolve(cwd, path)).replaceAll('\\', '/');
  const outputsByDiagnostic = new Map();
  for (const partition of partitions) {
    if (!partition.declarationOutput) continue;
    const first = packageTypecheckRows(partition, cwd, worktree)?.find(row => !declarationCascade(row));
    if (!first) continue;
    const key = diagnosticLocation(first);
    const outputs = outputsByDiagnostic.get(key) ?? [];
    outputs.push(outputPath(partition.declarationOutput));
    outputsByDiagnostic.set(key, outputs);
  }
  for (const row of rows) {
    if (declarationCascade(row)) {
      const missing = /^Output file '([^']+)' has not been built from source file /u.exec(row.text)?.[1];
      if (missing) row.missingDeclaration = outputPath(missing);
      continue;
    }
    if (!outputsByDiagnostic.size) continue;
    const outputs = outputsByDiagnostic.get(diagnosticLocation(row));
    if (outputs) row.declarationOutputs = outputs;
  }
}

/** Downstream missing declarations are symptoms. Keep raw rows for the verdict and attribution. */
function rollingBoardDiagnostics(diagnostics) {
  const roots = new Map();
  const unique = new Map();
  for (const row of diagnostics) {
    if (declarationCascade(row)) continue;
    const key = diagnosticLocation(row);
    unique.set(key, row);
    for (const output of row.declarationOutputs ?? []) roots.set(output, key);
  }
  const first = new Set();
  let cascades = 0;
  let unmatched = 0;
  for (const row of diagnostics) {
    if (!declarationCascade(row)) continue;
    cascades++;
    const owner = [...roots.keys()].filter(output => row.missingDeclaration?.startsWith(`${output}/`))
      .reduce((nearest, output) => output.length > nearest.length ? output : nearest, '');
    if (owner) first.add(roots.get(owner));
    else unmatched++;
  }
  const rows = [...first].map(key => unique.get(key));
  for (const [key, row] of unique) if (!first.has(key)) rows.push(row);
  return { rows, cascades, unmatched };
}

function declarationFailureDiagnostics(failures) {
  return failures.flatMap(({ detail }) => [...(detail ?? '').matchAll(/^\[typecheck-declaration-failure\] (.+)$/gmu)]
    .flatMap(([, value]) => {
      try {
        const diagnostics = JSON.parse(value)?.diagnostics;
        return Array.isArray(diagnostics) ? diagnostics.filter(row => row && typeof row.file === 'string'
          && typeof row.text === 'string' && [row.line, row.column, row.code].every(Number.isSafeInteger)) : [];
      } catch {
        return [];
      }
    }));
}

const installedDependencyPath = path => /(?:^|\/)node_modules\//u.test(path);

function formatRollingDiagnostic(row) {
  return `${row.file}:${row.line}:${row.column} TS${row.code} ${row.text.replace(/\s+/gu, ' ')}`;
}

/**
 * Typechecks the packages a packet touches in the warm worktree and returns the diagnostics the
 * candidate adds, or all diagnostics for a named app scope. The caller must already
 * hold compiler admission for local rows (the CLI acquires it).
 */
export async function commitPackageTypecheck({ repo, base, tree, env = process.env, log = message => process.stderr.write(`${message}\n`),
  packages, remote = null, cachedOnly = false, scope }) {
  const started = Date.now();
  const git = gitAt(repo);
  if (scope && !isAppScope(scope)) throw new Error(`Unknown app typecheck scope: ${scope}`);
  const selection = scope ? { touched: [scope], packages: [scope] }
    : packages ? { touched: packages, packages } : commitTypecheckPackages({ repo, base, tree });
  if (!selection.packages.length) return { ...selection, skipped: true, fresh: [], incomplete: [], unavailable: [], timings: [], ms: Date.now() - started };
  const trees = { base: scope ? null : git(['rev-parse', `${base}^{tree}`]).trim(), head: git(['rev-parse', `${tree}^{tree}`]).trim() };
  const state = commitPackageTypecheckStateDir(repo, env);
  // An admitted child of the previous CLI can still be queued on the old directory during a carry.
  const inheritedLock = env.HAPPIER_COMMIT_TYPECHECK_LOCKED;
  const worktreeState = inheritedLock === '1' ? state : join(state, 'local-replay');
  const lockPath = join(worktreeState, 'worktree.lock');
  // Worker rows and cached-only comparisons do not touch the replay worktree.
  const locked = async action => remote || cachedOnly || inheritedLock === '1' || inheritedLock === lockPath ? await action()
    : await withWorkspaceBundleLock(action, { lockPath, timeoutMs: null });
  return await locked(async () => {
    const lockWaitMs = Date.now() - started;
    const { rowsAtMany, timings } = treeTypechecker({ repo, state, env, log, remote, worktreeState });
    // A named app replay judges its selected tree even with no package diff.
    // The existing locked worktree owns preparation through compiler exit.
    if (scope) {
      const [rows] = await rowsAtMany([{ treeId: trees.head, packages: [scope], side: 'replay' }], { cachedOnly });
      const diagnostics = rows.get(scope);
      return { ...selection, skipped: false, trees, fresh: diagnostics ?? [],
        incomplete: diagnostics === null ? [scope] : [], unavailable: diagnostics === undefined ? [scope] : [],
        environment: [...(rows.failures ?? [])].map(([dir, code]) => `${dir}: ${code}`),
        timings, lockWaitMs, ms: Date.now() - started };
    }
    const [baseRows, headRows] = await rowsAtMany([{ treeId: trees.base, packages: selection.packages, side: 'base' },
      { treeId: trees.head, packages: selection.packages, side: 'head' }], { cachedOnly });
    const compared = freshBetween(git, trees.base, trees.head, selection.packages, baseRows, headRows);
    const fresh = compared.fresh.map(({ dir, row }) => ({ ...row, package: dir }));
    // A candidate no worker judged (unreachable, no rows) is not the candidate's doing: unavailable, never refused.
    const environment = [baseRows, headRows].flatMap(rows =>
      [...(rows.failures ?? [])].filter(([, code]) => workspaceOutputFailure(code)).map(([, code]) => workspaceOutputReason(code)));
    const unjudged = compared.incomplete.filter(dir => headRows.get(dir) === undefined
      || workspaceOutputFailure(headRows.failures?.get(dir)));
    return { ...selection, skipped: false, trees, fresh, incomplete: compared.incomplete.filter(dir => !unjudged.includes(dir)),
      unavailable: [...compared.unavailable, ...unjudged], environment: [...new Set(environment)],
      timings, lockWaitMs, ms: Date.now() - started };
  });
}


/** Human-readable verdict lines; also what committers see when a packet is refused. */
export function formatCommitPackageTypecheck(result) {
  if (result.skipped) return ['package typecheck: skipped (no packages/* source touched)'];
  const lines = [`package typecheck: ${result.packages.join(', ')} new=${result.fresh.length} incomplete=${result.incomplete.length} unavailable=${result.unavailable.length} ${(result.ms / 1000).toFixed(1)}s`];
  for (const row of result.fresh) lines.push(`  ${row.file}(${row.line},${row.column}): TS${row.code} ${row.text}`);
  for (const dir of result.incomplete) {
    lines.push(`  ${dir}: ${result.trees?.base === null ? 'typecheck did not complete' : "the candidate's typecheck did not complete (its parent's did)"}`);
  }
  for (const dir of result.unavailable) lines.push(`  ${dir}: typecheck comparison unavailable`);
  for (const reason of result.environment ?? []) lines.push(`  ${reason}`);
  return lines;
}

export const commitPackageTypecheckRefuses = result => !result.skipped && (result.fresh.length > 0 || result.incomplete.length > 0);

function reportManualPackageReplay(label, result) {
  const refused = commitPackageTypecheckRefuses(result);
  const unavailable = !result.skipped && (result.unavailable.length > 0 || (result.trees?.base === null && result.incomplete.length > 0));
  const verdict = unavailable ? 'UNAVAILABLE' : refused ? 'INCOHERENT' : 'coherent';
  console.log(`${verdict} ${label}: ${formatCommitPackageTypecheck(result).join('\n')}`);
  if (!result.skipped) {
    console.log(`[commit-package-typecheck-timings] ${JSON.stringify({ label, lockWaitMs: result.lockWaitMs, ms: result.ms, timings: result.timings })}`);
  }
  return unavailable ? 2 : refused ? 1 : 0;
}

/** The commit gate's worker lane: its own warm worktree beside the rolling one (sharing its bare repository), so a gate
 * never waits behind a rolling app compile (up to hours) for the worktree, and its own admission identity. */
const GATE_LANE = 'gate';
export const COMMIT_GATE_TYPECHECK_ENTRY = 'scripts/workspaces/commitGateTypecheck.mjs';
const GATE_PACKAGE_CHECK_CLASS = 'gate-package-typecheck';
export const GATE_DECLARATION_COMPARISON_CLASS = 'gate-declaration-comparison';

/**
 * The commit gate's blocking typecheck (gate.sh and commitFromPrivateIndex.mjs call this one function): the delta of
 * every packages/* and packages/plugins/* workspace the packet touches, its own tree against its parent's, rows from
 * the gate's worker lane. Only diagnostics new against the parent count (freshBetween). A worker that cannot judge
 * leaves the scope `unavailable`, which never refuses: the rolling HEAD typecheck still covers it. Touched apps are
 * returned as `detached`; the rolling owner checks them once the commit lands (kickRollingHeadTypecheck).
 * A cached-only comparison uses existing rows and returns unavailable for any missing side.
 */
export async function commitGateTypecheck({ repo, base, tree, env = process.env, log = message => process.stderr.write(`${message}\n`), remote, record = true, packages, workers, cachedOnly = false, requireInherited = false }) {
  const plan = packages ? { blocking: packages, detached: [] } : commitGateTypecheckPlan({ repo, base, tree });
  const state = commitPackageTypecheckStateDir(repo, env);
  const worker = workerTreeRows({ repo, state, env, log, lane: GATE_LANE, entry: COMMIT_GATE_TYPECHECK_ENTRY, workers });
  const controller = packages && !workers && existsSync(join(repo, 'node_modules', 'typescript'))
    ? controllerDeclarationRows({ repo, env, log, requireInherited }) : null;
  const compare = remote ?? (controller ? async (trees, dirs, sides) => {
    const rows = await controller(trees, dirs, sides);
    if (requireInherited || rows.cancelled || trees.every(tree => dirs.every(dir => Array.isArray(rows.get(tree)?.get(dir))))) return rows;
    log('[commit-package-typecheck] controller comparison incomplete; trying exact-tree workers');
    return await worker(trees, dirs, sides);
  } : requireInherited ? async () => new Map() : worker);
  const result = await commitPackageTypecheck({ repo, base, tree, env, log, packages: plan.blocking, cachedOnly, remote: compare });
  const refuses = commitPackageTypecheckRefuses(result);
  const pending = !refuses && result.unavailable?.length > 0;
  const note = pending ? 'comparison unavailable, publication allowed, rolling pending' : '';
  if (note) log(`[commit-package-typecheck] ${note}: ${result.unavailable.join(', ')}`);
  if (!result.skipped && record && !cachedOnly) {
    mkdirSync(state, { recursive: true });
    const verdict = refuses ? 'REFUSED' : pending ? 'unavailable' : result.environment.length ? 'environment' : 'ok';
    const reason = (note ? ` note=${note}` : '') + (result.environment.length ? ` reason=${result.environment.join(', ')}` : '');
    appendFileSync(join(state, 'verdicts.log'), `${new Date().toISOString()} GATE-${verdict} base=${result.trees.base} tree=${result.trees.head} packages=${result.packages.join(',')} new=${result.fresh.length} incomplete=${result.incomplete.join(',') || '-'} unavailable=${result.unavailable.join(',') || '-'} ${(result.ms / 1000).toFixed(1)}s${reason}\n`);
  }
  return { ...result, detached: plan.detached };
}

function cutAfterCommit(repo, sha) {
  let board;
  try { board = readFileSync(join(repo, BOARD_PATH), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const cutRef = /^### [^\n]+ — Systemic → [^\n]+ — RULING — cut \d+ is NAMED: ([a-f0-9]{7,40})\b/mu.exec(board)?.[1];
  if (!cutRef) return;
  const resolved = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${cutRef}^{commit}`], {
    cwd: repo, env: gitEnv(), encoding: 'utf8',
  });
  if (resolved.error) throw resolved.error;
  const cut = resolved.stdout.trim();
  const isAncestor = (base, head) =>
    spawnSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: repo, env: gitEnv() }).status === 0;
  if (cut && sha !== cut && isAncestor(sha, cut) && isAncestor(cut, 'HEAD')) return cut;
}

function hasBroadCommitReplay(repo, base, head) {
  return gitAt(repo)(['diff', '--no-renames', '--name-only', '-z', base, head])
    .split('\0').some(path => BROAD_REPLAY_PATH.test(path));
}

function storeBroadChecks(state, checks) {
  const serialized = JSON.stringify([...checks]);
  const digest = createHash('sha256').update(serialized).digest('hex');
  const directory = join(state, 'broad-checks');
  const path = join(directory, digest);
  if (!existsSync(path)) {
    mkdirSync(directory, { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, serialized);
    renameSync(temporary, path);
  }
  return digest;
}

function broadFailureAtHead({ git, state, verdictPath, cut, failure }) {
  const reports = new Map();
  const lines = readFileSync(verdictPath, 'utf8').split('\n');
  lines.pop(); // Another drainer may be appending the last record.
  for (const line of lines) {
    const row = /^\S+ BROAD-REPORT-(?:ok|RED|incomplete) commit=([0-9a-f]+) exit=\S+(?: checks=(.*)| checksHash=([0-9a-f]{64}))?$/u.exec(line);
    if (row) reports.set(row[1], { inline: row[2], hash: row[3] });
  }
  // The queue can finish old commits after newer ones. Choose by branch order.
  const head = git(['log', '--first-parent', '--format=%H', `${cut}^..HEAD`]).trim().split('\n')
    .find(sha => reports.has(sha));
  const report = reports.get(head);
  const checks = report?.hash ? readFileSync(join(state, 'broad-checks', report.hash), 'utf8') : report?.inline;
  // A replay may skip this graph, stop at an earlier phase, or predate per-check evidence.
  const keys = checks && failure && JSON.parse(checks).find(([check]) => check === failure.check)?.[1];
  return { head, present: keys ? keys.includes(failure.key ?? 'failed') : undefined };
}

function generatedOutputFixForward({ repo, base, head, failure }) {
  const repair = generatedOutputDriftRepair({ repo, base, head, failure });
  if (!repair) return [];
  return [
    `- Regenerate from the repository root with ${inlineCode(repair.command)}.`,
    repair.first ? `- First ${repair.label} input change in this window was ${inlineCode(repair.first)}.`
      : `- No ${repair.label} inputs changed in this window.`,
  ];
}

async function reportBroadCommitReplay({ repo, commit, env, post = entry => postBoardEntry(repo, entry),
  log = message => process.stderr.write(`${message}\n`), base = `${commit}^`, notify = true, historical = false, rollingWindow }) {
  const script = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  if (!hasBroadCommitReplay(repo, base, commit) || process.platform === 'win32') return { status: 0 };
  if (!existsSync(script)) return { status: 75 };
  const git = gitAt(repo);
  base = git(['rev-parse', base]).trim();
  // The existing report consumer runs each exact replay outside the commit lock.
  // Its entry and bundle phases acquire and release their own grants in sequence.
  const child = spawn('bash', [script, base, commit], { cwd: repo, env, stdio: ['ignore', 'pipe', 'inherit'] });
  let failure;
  const checks = new Map();
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  output.on('line', line => {
    const failed = /^HAPPIER_POST_COMMIT_FAILURE\t([^\t]+)\t([^\t]*)(?:\t(.*))?$/u.exec(line);
    if (failed) {
      const [, check, path, key] = failed;
      failure ??= { check, path, key };
      if (!checks.has(check)) checks.set(check, []);
      checks.get(check).push(key ?? 'failed');
      return;
    }
    const checked = /^HAPPIER_POST_COMMIT_CHECK\t([^\t]+)(?:\t(.*))?$/u.exec(line);
    if (checked) {
      const [, check, key] = checked;
      if (!checks.has(check)) checks.set(check, []);
      if (key !== undefined) checks.get(check).push(key);
      return;
    }
    process.stdout.write(line + '\n');
  });
  const [status] = await once(child, 'close').catch(error => {
    log(`[commit-checks] broad replay could not start for ${commit}: ${error.message}`);
    return [75];
  });
  const verdict = status === 0 ? 'ok' : status === 10 ? 'RED' : 'incomplete';
  const state = commitPackageTypecheckStateDir(repo, env);
  const verdictPath = join(state, 'verdicts.log');
  const kind = historical ? 'BROAD-PROBE' : 'BROAD-REPORT';
  appendFileSync(verdictPath, `${new Date().toISOString()} ${kind}-${verdict} commit=${commit} exit=${status} checksHash=${storeBroadChecks(state, checks)}\n`);
  const result = { status, failure, checks };
  if (status !== 10 || !notify || (typeof notify === 'function' && !notify(failure))) return result;
  const cut = cutAfterCommit(repo, commit);
  let checkedHead;
  if (cut) {
    const { head, present } = broadFailureAtHead({ git, state, verdictPath, cut, failure });
    if (!present) {
      const status = present === false ? `fixed by HEAD ${head}` : `HEAD unverified at or after cut ${cut}`;
      appendFileSync(verdictPath, `${new Date().toISOString()} BROAD-REPORT-HEAD introduced at ${commit}, ${status} ${failure?.check ?? 'Broad post-commit replay'} ${failure?.path ?? ''}\n`);
      return result;
    }
    checkedHead = head;
  }
  const lane = commitLane(git, commit);
  const author = git(['log', '-1', '--format=%an', commit]).trim();
  const subject = `Broad post-commit checks failed for ${commit.slice(0, 11)}`;
  const body = [
    `- ${lane ? `${lane}: fix forward` : `${ROLLING_NOTICE_OWNER}: route to author ${author} for a fix forward`}. The exact commit ${commit} adds an entry, bundle or export failure over its parent ${base}.`,
    `- ${failure?.check ?? 'Broad post-commit replay'} failed at ${failure?.path ? inlineCode(failure.path) : 'an unreported path'}. Details in \`verdicts.log\` and \`runs/rolling.log\`.`,
    ...(rollingWindow ? generatedOutputFixForward({ repo, ...rollingWindow, failure }) : []),
    ...(checkedHead ? [`- This failure is also present in the broad report for checked HEAD ${checkedHead}.`] : []),
    '',
  ].join('\n');
  try {
    await postRollingVerdict({ repo, git, head: commit, kind: 'broad checks', status: 'RED',
      rows: failure ? [[failure.check, failure.path, failure.key]] : [], lane, post, subject, body });
  }
  catch (error) { log(`[commit-checks] broad report board post failed for ${commit}: ${error.message}`); }
  return result;
}

const gateReportQueuePath = state => join(state, 'gate-report-queue');
const EXACT_REPORT = 'exact ';

function readGateReportQueue(state) {
  const path = gateReportQueuePath(state);
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];
}

async function changeGateReportQueue(state, change) {
  const path = gateReportQueuePath(state);
  return await withWorkspaceBundleLock(() => {
    const entries = readGateReportQueue(state);
    const remaining = change(entries);
    if (isDeepStrictEqual(entries, remaining)) return;
    const temp = `${path}.${process.pid}`;
    writeFileSync(temp, remaining.length ? `${remaining.join('\n')}\n` : '');
    renameSync(temp, path);
  }, { lockPath: `${path}.lock`, timeoutMs: null });
}

/** Exact requests share the existing report queue. Untagged entries are the old automatic backlog. */
export async function queueCommitGateReport({ repo, env = process.env, commit }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  mkdirSync(state, { recursive: true });
  const request = `${EXACT_REPORT}${commit}`;
  await changeGateReportQueue(state, entries => [...new Set([...entries, request])]);
}

/** Latest green compiler evidence for each workspace on the selected first-parent history. */
function rollingGreenWorkspaces(lines, history) {
  const greens = new Map();
  for (const line of lines) {
    const row = / ROLLING-(\S+) scope=\S+ base=\S+ head=(\S+) packages=(\S+)/u.exec(line)
      ?? / ROLLING-HEAD status=(GREEN) base=\S+ head=(\S+) greenPackages=(\S+)/u.exec(line);
    if (!row || !history.has(row[2])) continue;
    const explicit = / greenPackages=(\S+)/u.exec(line)?.[1];
    const dirs = explicit ?? (row[1] === 'ok' && !/ (?:unavailable|incomplete)=[^-\s]/u.test(line) ? row[3] : '-');
    for (const dir of dirs.split(',')) {
      if (dir !== '-' && (!greens.has(dir) || history.get(row[2]) < history.get(greens.get(dir)))) {
        greens.set(dir, row[2]);
      }
    }
  }
  return greens;
}

// A package failure keeps the aggregate checkpoint in place. Preserve exact
// judgments for its siblings when the next pass targets a newer revision.
function partialPackagesCoverage(lines, base, history) {
  for (const line of lines.slice().reverse()) {
    const row = / ROLLING-(?:RED|INCOMPLETE) scope=packages base=(\S+) head=(\S+) /u.exec(line);
    if (!row || row[1] !== base || !history.has(row[2]) || !line.includes(' headTree=')) continue;
    const gaps = / stalePackages=(\S+)/u.exec(line)?.[1];
    if (gaps) return { head: row[2], gaps: gaps.split(',') };
  }
  return null;
}

function firstParentRevisions(git, head) {
  return new Map(git(['rev-list', '--first-parent', head]).trim().split('\n').map((sha, index) => [sha, index]));
}

function rollingReportCoverage(repo, lines, history) {
  const broadGreen = lines.flatMap(line => {
    const row = / BROAD-ROLLING-ok scope=broad base=(\S+) head=(\S+) /u.exec(line);
    return row ? [{ base: row[1], head: row[2] }] : [];
  });
  const git = gitAt(repo);
  const greens = rollingGreenWorkspaces(lines, history);
  const diff = (from, to) => nulList(git(['diff', '--no-renames', '--name-only', '-z', from, to]));
  const broadPaths = new Map();
  return commit => {
    if (!greens.size && !broadGreen.length) return {};
    const index = history.get(commit);
    if (index === undefined) return {};
    const parent = commit + '^';
    const { blocking, detached } = commitGateTypecheckPlan({ repo, base: parent, tree: commit });
    const covers = dirs => dirs.every(dir => history.get(greens.get(dir)) <= index);
    const typed = [...blocking, ...detached];
    // Broad checks have their own rolling HEAD owner, so a covered compiler
    // request does not need a historical shell replay to leave the queue.
    if (typed.length && covers(typed)) return { typecheck: true, broad: true };
    const paths = diff(parent, commit).filter(path => BROAD_REPLAY_PATH.test(path));
    const broad = !paths.length || (covers(detached) && broadGreen.some(row => {
      if (!(history.get(row.head) <= index && index < history.get(row.base))) return false;
      if (!broadPaths.has(row)) broadPaths.set(row, new Set(diff(row.base, row.head)));
      return paths.every(path => broadPaths.get(row).has(path));
    }));
    return { typecheck: covers(blocking), broad };
  };
}

/** Retire queue entries using existing integrated verdicts. Never dispatch a replay. */
export async function retireCommitGateReports({ repo, env = process.env, log = console.error }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  const requests = readGateReportQueue(state).filter(entry => entry.startsWith(EXACT_REPORT));
  if (!requests.length) return;
  const verdictPath = join(state, 'verdicts.log');
  const lines = existsSync(verdictPath) ? readFileSync(verdictPath, 'utf8').trimEnd().split('\n') : [];
  const git = gitAt(repo);
  const localHead = git(['rev-parse', 'HEAD']).trim();
  const history = firstParentRevisions(git, localHead);
  const originHead = git(['for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/v0.3']).trim();
  // Publication can have advanced origin before the checked-out branch follows it.
  const originHistory = originHead && originHead !== localHead ? firstParentRevisions(git, originHead) : history;
  let compilerCoverage = Infinity;
  for (const line of lines) {
    const verdict = / ROLLING-HEAD status=(?:GREEN|RED) base=\S+ head=(\S+)/u.exec(line);
    if (verdict && history.has(verdict[1])) {
      compilerCoverage = Math.min(compilerCoverage, history.get(verdict[1]));
    }
  }
  const broadHead = rollingRevisions(repo, state).recorded(BROAD_SCOPE);
  const integratedCoverage = Math.max(compilerCoverage, history.get(broadHead) ?? Infinity);
  let scopedCoverage;
  const retired = new Map();
  for (const request of requests) {
    const commit = request.slice(EXACT_REPORT.length);
    const index = history.get(commit);
    if (index === undefined) {
      if (!originHistory.has(commit)) retired.set(request, { verdict: 'adjudicated', commit });
    } else if (index >= integratedCoverage) {
      retired.set(request, { verdict: 'subsumed', commit });
    } else {
      scopedCoverage ??= rollingReportCoverage(repo, lines, history);
      const covered = scopedCoverage(commit);
      if (covered.typecheck && covered.broad) {
        retired.set(request, { verdict: 'subsumed', commit });
      }
    }
  }
  if (!retired.size) return;
  let subsumed = 0;
  let adjudicated = 0;
  await changeGateReportQueue(state, entries => {
    const records = [];
    let priorAdjudications;
    const remaining = entries.filter(request => {
      const retirement = retired.get(request);
      if (!retirement) return true;
      const { verdict, commit } = retirement;
      if (verdict === 'subsumed') {
        subsumed++;
        records.push(`GATE-REPORT-subsumed commit=${commit} by=rolling`);
      } else {
        // Read under the queue lock. The entry may have been adjudicated and
        // re-enqueued while this caller calculated coverage.
        const recorded = () => existsSync(verdictPath)
          ? [...readFileSync(verdictPath, 'utf8').matchAll(/ GATE-REPORT-adjudicated commit=(\S+) reason=off-first-parent$/gmu)]
            .map(match => match[1])
          : [];
        priorAdjudications ??= new Set(recorded());
        if (!priorAdjudications.has(commit)) {
          priorAdjudications.add(commit);
          adjudicated++;
          records.push(`GATE-REPORT-adjudicated commit=${commit} reason=off-first-parent`);
        }
      }
      return false;
    });
    if (records.length) {
      const now = new Date().toISOString();
      appendFileSync(verdictPath, records.map(record => `${now} ${record}\n`).join(''));
    }
    return remaining;
  });
  if (subsumed || adjudicated) {
    log(`[commit-checks] retired ${subsumed} covered and ${adjudicated} off-chain exact request(s)`);
  }
}

const ROLLING_HEAD = 'rolling-head';
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const inlineCode = value => `\`${value.replaceAll('`', '\\`')}\``;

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

function typeErrorLines({ commit, subject, author, lane, check = 'Rolling typecheck', rows, base, head, how }) {
  return [
    `- ${lane ? `${lane}: fix forward` : `${ROLLING_NOTICE_OWNER}: route to ${author ?? 'the author'} for a fix forward`}: ${how ? `${how} ${rows.length} new error(s) in \`${commit.slice(0, 11)}\` ("${subject}") against its parent ${base.slice(0, 11)}.`
      : `the rolling HEAD typecheck attributes ${rows.length} new error(s) to \`${commit.slice(0, 11)}\` ("${subject}") by bisecting ${base.slice(0, 11)}..${head.slice(0, 11)}.`}`,
    `- ${check} failed at ${rows[0].file === '<global>' ? 'an unreported path' : inlineCode(rows[0].file)}.`,
    ...rows.slice(0, 8).map(row => `  - ${row.file}(${row.line},${row.column}): TS${row.code} ${row.text.replace(/\s+/gu, ' ').slice(0, 200)}`),
    ...(rows.length > 8 ? [`  - … ${rows.length - 8} more: \`node scripts/workspaces/commitPackageTypecheck.mjs ${commit.slice(0, 11)}\``] : []),
  ];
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

function postRollingStall(repo, head, subject, detail, post) {
  try {
    postRollingVerdict({ repo, git: gitAt(repo), head, post, kind: subject, status: 'INCOMPLETE', rows: [detail],
      subject: `${subject} at ${head.slice(0, 11)}`,
      body: `INCOMPLETE. ${detail} See the rolling log for ${head}.` });
  } catch (error) {
    console.error(`[rolling-head-typecheck] could not post stall for ${head}: ${error.message}`);
  }
}

/** Each scope records its own last checked HEAD; the packages scope keeps its original file. */
const rollingHeadPath = (state, scope) => join(state, scope === 'packages' ? ROLLING_HEAD : `${ROLLING_HEAD}-${scope.replaceAll('/', '__')}`);
// Without a recorded baseline the whole scope compiles: a range-filtered first pass could record
// an unchecked skip as the baseline (2026-11-17 08:33Z, apps/server).
const rollingScopeDirs = ({ repo, base, head, scope, baseline = false }) => {
  const from = baseline ? EMPTY_TREE : base;
  return scope === 'packages'
    ? commitTypecheckPackages({ repo, base: from, tree: head }).packages
    : commitTypecheckApps({ repo, base: from, tree: head }).filter(dir => dir === scope);
};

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

const rollingBroadIncompletePath = state => join(state, 'rolling-broad-incomplete.json');

function rollingBroadInputKey({ repo, git, base, head }) {
  const [resolvedBase, baseTree, resolvedHead, headTree] = git(['rev-parse', base, `${base}^{tree}`, head, `${head}^{tree}`])
    .trim().split('\n');
  const scriptPath = join(repo, 'scripts/workspaces/runCommitPostChecks.sh');
  const scriptDigest = existsSync(scriptPath)
    ? createHash('sha256').update(readFileSync(scriptPath)).digest('hex')
    : 'missing';
  return createHash('sha256')
    .update(JSON.stringify({ base: resolvedBase, baseTree, head: resolvedHead, headTree, scriptDigest }))
    .digest('hex');
}

/** Check the newest broad range, with the original replay used for red probes and exact parent proof. */
export async function rollingBroadReport({ repo, env = process.env, recorded, head,
  post = entry => postBoardEntry(repo, entry), log = console.error }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  const git = gitAt(repo);
  const legacy = readGateReportQueue(state).filter(entry => !entry.startsWith(EXACT_REPORT));
  const base = rollingBase(repo, recorded || (legacy.length ? `${legacy[0]}^` : ''), head);
  const incompletePath = rollingBroadIncompletePath(state);
  const inputKey = rollingBroadInputKey({ repo, git, base, head });
  let priorIncomplete;
  try { priorIncomplete = JSON.parse(readFileSync(incompletePath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  if (priorIncomplete?.status === COMMIT_GATE_EXIT.unavailable && priorIncomplete.inputKey === inputKey) {
    log(`[commit-checks] skipping byte-identical incomplete broad replay for ${head} against ${base} (exit=${priorIncomplete.status})`);
    return priorIncomplete.status;
  }
  const replay = (commit, parent, notify, historical = true) =>
    reportBroadCommitReplay({ repo, env, commit, base: parent, post, log, notify, historical, rollingWindow: { base, head } });
  const commits = git(['rev-list', '--first-parent', '--reverse', `${base}..${head}`]).trim().split('\n').filter(Boolean);
  const current = await replay(head, base, commits.length === 1, false);
  if (current.status !== 0 && current.status !== 10) {
    if (current.status === COMMIT_GATE_EXIT.unavailable) {
      mkdirSync(state, { recursive: true });
      const temporary = `${incompletePath}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ inputKey, base, head, status: current.status }));
      renameSync(temporary, incompletePath);
    } else {
      rmSync(incompletePath, { force: true });
    }
    return current.status;
  }
  rmSync(incompletePath, { force: true });
  if (current.status === 0) {
    appendFileSync(join(state, 'verdicts.log'), `${new Date().toISOString()} BROAD-ROLLING-ok scope=broad base=${base} head=${head} packages=-\n`);
  }
  const checkpoint = rollingHeadPath(state, BROAD_SCOPE);
  writeFileSync(`${checkpoint}.tmp`, head);
  renameSync(`${checkpoint}.tmp`, checkpoint);
  if (current.status === 10 && commits.length > 1) {
    const failure = current.failure;
    const sameFailure = other => other && failure && other.check === failure.check
      && (other.key ?? other.path) === (failure.key ?? failure.path);
    let low = 0;
    let high = commits.length - 1;
    let unverified;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const result = await replay(commits[mid], base, false);
      if (result.status === 10 && sameFailure(result.failure)) high = mid;
      else if (result.status === 0 || (result.status === 10 && failure && result.failure?.check !== failure.check
        && result.checks.has(failure.check)
        && !result.checks.get(failure.check).includes(failure.key ?? 'failed'))) low = mid + 1;
      else {
        unverified = commits[mid];
        break;
      }
    }
    if (!unverified) {
      const exact = await replay(commits[low], `${commits[low]}^`, sameFailure);
      if (exact.status !== 10 || !sameFailure(exact.failure)) unverified = commits[low];
    }
    if (unverified) {
      // The exact HEAD replay already judged the change. A refused historical
      // probe limits attribution and must not discard that verdict.
      const check = failure?.check ?? 'Broad post-commit replay';
      const path = failure?.path ? ` at ${inlineCode(failure.path)}` : '';
      log(`[commit-checks] broad RED at ${head} has no confirmed introducing commit (probe ${unverified})`);
      try {
        await postRollingVerdict({ repo, git, head, kind: 'broad checks', status: 'RED',
          rows: failure ? [[failure.check, failure.path, failure.key]] : [], post,
          subject: `Broad verdict RED at checked HEAD ${head.slice(0, 11)}`,
          body: `${check} failed${path} at exact HEAD ${head}, compared with ${base}. Probe ${unverified} could not establish the introducing commit. `
            + ['See `verdicts.log` and `runs/rolling.log` for the current and historical results.',
              ...generatedOutputFixForward({ repo, base, head, failure })].join('\n') });
      } catch (error) {
        log(`[commit-checks] broad report board post failed for ${head}: ${error.message}`);
      }
    }
  }
  if (legacy.length) {
    const covered = new Set(legacy);
    await changeGateReportQueue(state, entries => entries.filter(entry => !covered.has(entry)));
  }
  try { await retireCommitGateReports({ repo, env, log }); }
  catch (error) { log(`[rolling-commit-reports] gate report retirement unavailable: ${error.message}`); }
  return current.status;
}

/** A no-input pass advances the cursor, while its diagnostic rows remain on the previous tree. */
function rollingEvidenceBase(state, scope, revision) {
  let verdicts;
  try { verdicts = readFileSync(join(state, 'verdicts.log'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return revision; throw error; }
  for (const line of verdicts.split('\n').reverse()) {
    const match = / ROLLING-skipped scope=(\S+) base=([a-f0-9]+) head=([a-f0-9]+) /u.exec(line);
    if (match?.[1] === scope && match[3] === revision) revision = match[2];
  }
  return revision;
}

/** Older app passes could store a checkpoint even when neither tree was judged. */
function isUnjudgedAppCheckpoint(state, scope, commit) {
  if (!commit || !isAppScope(scope)) return false;
  let verdicts;
  try { verdicts = readFileSync(join(state, 'verdicts.log'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  const match = verdicts.split('\n').findLast(line =>
    line.includes(` scope=${scope} `) && line.includes(` head=${commit} `) && !line.includes(' ROLLING-ATTRIBUTED '));
  return !match?.includes(' headTree=') && / (?:incomplete|unavailable)=apps\/(?:server|cli|ui)(?:[, ]|$)/u.test(match ?? '');
}

function rollingDiagnosticDelta(result) {
  const known = result.fresh ?? result.attributions.reduce((sum, entry) => sum + entry.rows.length, 0);
  return !known && (result.incomplete.length || result.unavailable.length || result.failures.length) ? 'unavailable' : known;
}

/**
 * One pass of the rolling HEAD typecheck (owner ruling 2026-11-15; replaces the per-commit warn-only
 * checks). It typechecks the newest HEAD against the last HEAD it checked, so every commit in between
 * is covered by one compile. Green evidence is tracked per workspace. A RED workspace is handed
 * to attribution from its latest green revision while the judged HEAD advances independently.
 * The coordinator serializes verdict writes. The exact-tree worker owns compiler admission.
 */
export async function rollingHeadTypecheckPass({ repo, env = process.env, log = message => process.stderr.write(`${message}\n`),
  compile, bootstrap, remote, post = entry => postBoardEntry(repo, entry), scope = 'packages',
  attribute = true, pending = null, oneProbe = false, revision, signal, assertCurrent = () => {}, exactApp = false, pinned = false }) {
  const started = Date.now();
  const git = gitAt(repo);
  const state = commitPackageTypecheckStateDir(repo, env);
  mkdirSync(state, { recursive: true });
  const head = pending?.head ?? revision ?? git(['rev-parse', 'HEAD']).trim();
  const recordedPath = rollingHeadPath(state, scope);
  const recorded = pending ? pending.base : existsSync(recordedPath) ? readFileSync(recordedPath, 'utf8').trim() : '';
  const result = { scope, base: recorded, head, attributions: [], incomplete: [], unavailable: [], packages: [], failures: [] };
  const invalidatedBaseline = !pending && isUnjudgedAppCheckpoint(state, scope, recorded) ? recorded : '';
  const needsBaseline = !recorded || !!invalidatedBaseline;
  if (recorded === head && !needsBaseline && !exactApp) return result;
  const base = pending ? pending.base : rollingBase(repo, recorded, head);
  result.base = base;
  const greenPackages = [];
  const record = verdict => {
    assertCurrent();
    if (!pending && !result.failures.some(failure => failure.side === 'head' || failure.dir.startsWith('packages/plugins/'))) {
      writeFileSync(`${recordedPath}.tmp`, head);
      renameSync(`${recordedPath}.tmp`, recordedPath);
    }
    const gaps = verdict === 'ok' ? '' : ` incomplete=${result.incomplete.join(',') || '-'} unavailable=${result.unavailable.join(',') || '-'}`;
    const stale = [...new Set([...result.incomplete, ...result.unavailable, ...result.failures.map(({ dir }) => dir)])];
    const staleSignal = stale.length ? ` stalePackages=${stale.join(',')}` : '';
    const failures = result.failures.length ? ` failure=${result.failures.map(({ side, dir, code }) => `${side}:${dir}:${code}`).join(',')}` : '';
    const invalidated = invalidatedBaseline ? ` invalidatedBaseline=${invalidatedBaseline}` : '';
    const evidence = result.headTree
      ? ` headTree=${result.headTree} diagnostics=${result.diagnostics}${pending ? '' : ` greenPackages=${greenPackages.join(',') || '-'}`}` : '';
    const details = result.failures.filter(failure => failure.detail);
    const retry = result.failures.length && result.failures.every(deterministicRollingFailure) ? ' retryable=false' : '';
    const failureDetail = details.length ? ` failureDetail=${JSON.stringify(details)}` : '';
    appendFileSync(join(state, 'verdicts.log'), `${new Date().toISOString()} ROLLING-${verdict} scope=${scope} base=${base} head=${head} packages=${result.packages.join(',') || '-'} new=${rollingDiagnosticDelta(result)}${gaps}${failures}${staleSignal}${invalidated}${evidence}${retry} ${((Date.now() - started) / 1000).toFixed(1)}s${result.attributions.map(entry => ` | ${entry.commit.slice(0, 11)}: ${entry.rows.length}`).join('')}${failureDetail}\n`);
  };
  const ledger = join(state, 'verdicts.log');
  const readLedger = () => existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n') : [];
  const packagePass = !pending && scope === 'packages' && !needsBaseline;
  const packageLedger = packagePass ? readLedger() : null;
  const packageHistory = packagePass ? firstParentRevisions(git, head) : null;
  const partial = packagePass ? partialPackagesCoverage(packageLedger, base, packageHistory) : null;
  let packages = exactApp ? [scope] : pending?.packages ?? rollingScopeDirs({ repo, base, head, scope, baseline: needsBaseline });
  if (partial) {
    const required = new Set(packages);
    packages = [...new Set([
      ...partial.gaps.filter(dir => required.has(dir)),
      ...rollingScopeDirs({ repo, base: partial.head, head, scope }),
    ])];
  }
  result.packages = packages;
  if (!packages.length) { record('skipped'); return result; }
  const treeOf = commit => git(['rev-parse', `${commit}^{tree}`]).trim();
  // Rows come from a worker (P03-INFRA-SWEEP 2026-11-17: ~16 GiB rolling compiles on the agent host); `remote: null`
  // compiles in this process.
  // Rust can identify a range for confirmation. Attribute rows using the
  // Microsoft compiler at both endpoints and all probes in that range.
  const comparisonEnv = pending ? { ...env, HAPPIER_TYPESCRIPT_COMPILER: 'microsoft' } : env;
  const { rowsAt, rowsAtMany } = treeTypechecker({ repo, state, env: comparisonEnv, log, compile, bootstrap,
    remote: remote === undefined
      ? workerTreeRows({ repo, state, env: comparisonEnv, log, scope, signal, pinned, lane: pending ? ATTRIBUTION_LANE : '' })
      : remote && (pending ? (...args) => remote(...args, { compiler: 'microsoft' }) : remote) });
  let usedProbe = false;
  const rowsForAttribution = async (tree, dirs, side) => {
    if (oneProbe) {
      const [cached] = await rowsAtMany([{ treeId: tree, packages: dirs, side }], { cachedOnly: true });
      if (dirs.every(dir => cached.get(dir))) return cached;
      if (usedProbe) throw attributionDeferred;
      usedProbe = true;
    }
    return await rowsAt(tree, dirs, side);
  };
  const readSide = async (tree, side, dirs = packages) => {
    let rows;
    try {
      rows = await rowsForAttribution(tree, dirs, side);
    } catch (error) {
      signal?.throwIfAborted();
      if (error === attributionDeferred) throw error;
      log(`[rolling-head-typecheck] ${scope} ${side} comparison-execution-failed: ${error.stack ?? error}`);
      rows = new Map();
      for (const dir of dirs) setTypecheckFailure(rows, dir, 'comparison-execution-failed');
    }
    assertCurrent();
    for (const dir of dirs) {
      if (hasGlobalDiagnostic(rows.get(dir))) {
        rows.set(dir, null);
        setTypecheckFailure(rows, dir, 'compiler-global-diagnostic');
      }
      if (!rows.get(dir)) {
        const detail = rows.failureDetails?.get(dir);
        result.failures.push({ side, dir, code: rows.failures?.get(dir) ?? 'compiler-incomplete', ...(detail ? { detail } : {}) });
      }
    }
    return rows;
  };
  const headTree = treeOf(head);
  if (exactApp && !readBlobs(repo, [`${headTree}:${scope}/package.json`])[0]) {
    result.failures.push({ side: 'head', dir: scope, code: 'missing-app-manifest' });
    record('INCOMPLETE');
    return result;
  }
  const headRows = await readSide(headTree, 'head');
  const judged = [...headRows.values()].filter(Array.isArray);
  if (judged.length) {
    result.headTree = headTree;
    result.diagnostics = judged.reduce((total, rows) => total + rows.length, 0);
    if (exactApp) result.reportRows = headRows.get(scope);
  }
  if (recorded && (isAppScope(scope) || oneProbe) && result.failures.length) {
    // Missing HEAD rows cannot be recovered by a historical compile. Deferring
    // a failed probe would keep the same uncached work at the front of the queue.
    result.unavailable = packages.filter(dir => !headRows.get(dir));
    record('INCOMPLETE');
    return result;
  }
  if (exactApp && recorded === head && !needsBaseline) return result;
  // A new baseline needs one exact compile. Log any legacy gap rather than
  // treating a false green as a checked base.
  if (needsBaseline) {
    greenPackages.push(...packages.filter(dir => headRows.get(dir)?.length === 0));
    result.incomplete = packages.filter(dir => !headRows.get(dir));
    record(result.incomplete.length ? 'INCOMPLETE' : 'BASELINE');
    return result;
  }
  if (!pending) {
    const lines = packageLedger ?? readLedger();
    const history = packageHistory ?? firstParentRevisions(git, head);
    const greens = rollingGreenWorkspaces(lines, history);
    const fallbackBases = new Map();
    // Keep an unproven baseline anchored when bootstrapping a red workspace.
    // Advancing its freshness checkpoint must not turn its existing RED into green.
    for (const line of lines) {
      const row = / ROLLING-RED scope=(\S+) base=(\S+) head=(\S+) packages=(\S+).* greenPackages=(\S+)/u.exec(line);
      if (!row || row[1] !== scope || !history.has(row[2]) || !history.has(row[3])) continue;
      const judgedGreen = new Set(row[5].split(','));
      for (const dir of row[4].split(',')) {
        if (!judgedGreen.has(dir) && !fallbackBases.has(dir)) fallbackBases.set(dir, row[2]);
      }
    }
    const groups = new Map();
    for (const dir of packages) {
      if (!headRows.get(dir)) result.unavailable.push(dir);
      else if (!headRows.get(dir).length) greenPackages.push(dir);
      else {
        const green = greens.get(dir) ?? fallbackBases.get(dir) ?? base;
        if (!groups.has(green)) groups.set(green, []);
        groups.get(green).push(dir);
      }
    }
    const fresh = [];
    const ranges = [];
    for (const [green, dirs] of groups) {
      const tree = treeOf(rollingEvidenceBase(state, scope, green));
      const [baseline] = await rowsAtMany([{ treeId: tree, packages: dirs, side: 'base' }], { cachedOnly: true });
      const delta = freshBetween(git, tree, headTree, dirs, baseline, headRows);
      const red = new Set([...delta.fresh.map(({ dir }) => dir), ...delta.unavailable]);
      greenPackages.push(...dirs.filter(dir => !red.has(dir)));
      fresh.push(...delta.fresh, ...delta.unavailable.flatMap(dir => headRows.get(dir).map(row => ({ dir, row }))));
      if (red.size) ranges.push({ base: green, head, packages: [...red] });
    }
    if (!fresh.length) {
      record(result.unavailable.length ? 'INCOMPLETE' : 'ok');
      return result;
    }
    result.fresh = fresh.length;
    // A repeated diagnostic stays RED relative to green, but only newly observed
    // errors need another attribution request or board alert.
    const previousTree = treeOf(rollingEvidenceBase(state, scope, base));
    const [previous] = await rowsAtMany([{ treeId: previousTree, packages, side: 'previous' }], { cachedOnly: true });
    const sinceLast = freshBetween(git, previousTree, headTree, packages, previous, headRows);
    const added = new Set(sinceLast.fresh.map(({ row }) => row));
    const novel = fresh.filter(({ dir, row }) => added.has(row) || sinceLast.unavailable.includes(dir));
    const novelDirs = new Set(novel.map(({ dir }) => dir));
    const selected = ranges.flatMap(range => {
      const dirs = range.packages.filter(dir => novelDirs.has(dir));
      return dirs.length ? [{ ...range, packages: dirs }] : [];
    });
    if (!attribute && selected.length) {
      await changeRollingPending(state, scope, existing => {
        assertCurrent();
        const rest = existing.flatMap(range => {
          if (!range.packages) return [range];
          const dirs = range.packages.filter(dir => !novelDirs.has(dir));
          return dirs.length ? [{ ...range, packages: dirs }] : [];
        });
        return [...rest, ...selected];
      });
    }
    record('RED');
    if (attribute) {
      for (const range of selected) {
        const judged = await rollingHeadTypecheckPass({ repo, env, log, compile, bootstrap, remote, post, scope, pending: range });
        result.attributions.push(...judged.attributions);
        result.failures.push(...judged.failures);
      }
    } else if (selected.length && post) {
      const current = await survivingRollingDiagnostics({
        repo, state, scope, rangeHead: head, rangeTree: headTree, items: novel, rangeRows: headRows, rowsAtMany, log,
      });
      assertCurrent();
      const currentDirs = new Set(current.map(({ dir }) => dir));
      if (current.length) try {
        const diagnostics = current.map(({ dir, row }) => ({ ...row, package: dir }));
        const { rows, cascades } = rollingBoardDiagnostics(diagnostics);
        postRollingVerdict({ repo, git, head, kind: `${scope} typecheck`, status: rows.length ? 'RED' : 'INCOMPLETE',
          rows: diagnostics.map(diagnosticLocation), post,
          subject: rows.length ? `${scope} type errors at ${head.slice(0, 11)}, attribution pending`
            : `${scope} typecheck INCOMPLETE at ${head.slice(0, 11)}`,
          body: [
            ...selected.flatMap(range => {
              const dirs = range.packages.filter(dir => currentDirs.has(dir));
              return dirs.length ? [`- ${inlineCode(pendingKey(range))} — ${dirs.join(', ')}`] : [];
            }),
            ...rows.slice(0, 8).map(row => `- ${inlineCode(row.package)} — ${formatRollingDiagnostic(row)}`),
            ...(cascades ? [`- ${cascades} declaration cascade row(s) omitted.`] : []),
          ].join('\n') });
      } catch (error) {
        log(`[rolling-head-typecheck] board post failed for ${head}: ${error?.message ?? error}`);
      }
    }
    for (const { dir, row } of novel) {
      const range = selected.find(candidate => candidate.packages.includes(dir));
      log(`[rolling-head-typecheck] ${scope} range ${pendingKey(range)} ${dir} ${formatRollingDiagnostic(row)}`);
    }
    return result;
  }
  const baseTree = treeOf(pending.batch ? base : rollingEvidenceBase(state, scope, base));
  const baseRows = await readSide(baseTree, 'base');
  const compared = freshBetween(git, baseTree, headTree, packages, baseRows, headRows);
  result.incomplete = compared.incomplete;
  result.unavailable = compared.unavailable;
  if (!compared.fresh.length || (oneProbe && result.failures.length)) {
    record(compared.incomplete.length || compared.unavailable.length ? 'INCOMPLETE' : 'ok');
    return result;
  }
  result.fresh = compared.fresh.length;
  const commits = git(['rev-list', '--first-parent', '--reverse', `${base}..${head}`]).split('\n').filter(Boolean);
  // Bisect, only when red. A diagnostic exists at a commit when it is not new at HEAD relative to that commit.
  // A probe compiles only the packages that still carry an unattributed error; the green ones
  // cannot change an attribution (2026-11-16: 23 packages per probe kept apps/* unreached for hours).
  const presentAt = async (commit, items) => {
    const tree = treeOf(commit);
    if (tree === headTree) return new Set(items);
    const dirs = packages.filter(dir => items.some(item => item.dir === dir));
    const atCommit = await readSide(tree, commit, dirs);
    if (dirs.some(dir => !atCommit.get(dir))) return null;
    const newAtHead = new Set(freshBetween(git, tree, headTree, dirs, atCommit, headRows).fresh.map(({ row }) => row));
    return new Set(items.filter(item => !newAtHead.has(item.row)));
  };
  let remaining = compared.fresh;
  for (let low = 0; remaining.length;) {
    let [a, b] = [low, commits.length - 1];
    while (a < b) {
      const middle = (a + b) >> 1;
      const found = await presentAt(commits[middle], remaining);
      if (!found) { record('INCOMPLETE'); return result; }
      if (found.size) b = middle; else a = middle + 1;
    }
    const here = await presentAt(commits[a], remaining);
    if (!here) { record('INCOMPLETE'); return result; }
    if (a > 0) {
      const inherited = await presentAt(commits[a - 1], [...here]);
      if (!inherited) { record('INCOMPLETE'); return result; }
      if (inherited.size) {
        for (const { dir } of inherited) result.failures.push({ side: commits[a - 1], dir, code: 'attribution-parent-already-red' });
        record('INCOMPLETE');
        return result;
      }
    }
    result.attributions.push({ commit: commits[a], rows: [...here].map(({ dir, row }) => ({ ...row, package: dir })) });
    remaining = remaining.filter(item => !here.has(item));
    low = a + 1;
  }
  if (pending.batch) {
    for (const entry of result.attributions) {
      const lane = commitLane(git, entry.commit);
      const [subject, author] = git(['log', '-1', '--format=%s%n%an', entry.commit]).trim().split('\n');
      if (post) await postRollingVerdict({ repo, git, head, noticeRevision: entry.commit,
        kind: `${scope} typecheck attribution`, status: 'RED', rows: entry.rows.map(({ package: dir, file, code, text }) => [dir, file, code, text]),
        sender: 'ROLLING-VERIFIER-1208', priority: 'ASK', lane, post,
        subject: `Please fix forward ${entry.commit.slice(0, 11)}`,
        body: typeErrorLines({ ...entry, rows: entry.rows, subject, author, lane, base, head }).join('\n') });
    }
    record('ATTRIBUTED');
    return result;
  }
  // Current HEAD observations retain their rolling compiler and can suppress
  // fixed rows without waiting for another confirmation run.
  const currentEvidence = treeTypechecker({ repo, state, env, log });
  const current = new Set((await survivingRollingDiagnostics({
    repo, state, scope, rangeHead: head, rangeTree: headTree, items: compared.fresh,
    rangeRows: headRows, rowsAtMany: currentEvidence.rowsAtMany, log,
  })).map(({ dir, row }) => JSON.stringify([dir, row.file, row.line, row.column, row.code, row.text])));
  for (const entry of result.attributions) {
    for (const row of entry.rows) log(`[rolling-head-typecheck] ${scope} attributed commit=${entry.commit} ${row.package} ${formatRollingDiagnostic(row)}`);
    const rows = rollingBoardDiagnostics(entry.rows.filter(row =>
      current.has(JSON.stringify([row.package, row.file, row.line, row.column, row.code, row.text])))).rows;
    if (!rows.length) continue;
    const [subject, author] = git(['log', '-1', '--format=%s%n%an', entry.commit]).trim().split('\n');
    const lane = commitLane(git, entry.commit);
    try { postRollingVerdict({ repo, git, head, noticeRevision: entry.commit, kind: `${scope} typecheck attribution`, status: 'RED',
      rows: rows.map(({ package: dir, file, code, text }) => [dir, file, code, text]), lane, post, subject: `new type errors from ${entry.commit.slice(0, 11)}`,
      body: typeErrorLines({ ...entry, rows, subject, author, lane, base, head }).join('\n') }); }
    catch (error) { log(`[rolling-head-typecheck] board post failed for ${entry.commit.slice(0, 11)}: ${error?.message ?? error}`); }
  }
  record('ATTRIBUTED');
  return result;
}

const WORKER_STATE = '.happier-stack/cache/commit-typecheck-worker';
const WORKER_ROWS = 'HAPPIER_ROLLING_ROWS ';
const WORKER_COMPILER_CLASS = 'HAPPIER_WORKER_COMPILER_CLASS ';

const completeTypecheckRows = (byTree, trees, packages) => trees.every(
  tree => packages.every(dir => Array.isArray(byTree[tree]?.[dir])),
);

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
  const workerRows = args.includes('--worker-rows');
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
    ...(streamOutput || (workerRows && args.includes(PROTOCOL_WORKER_PACKAGE)) ? [`export HAPPIER_STACK_STORAGE_DIR=${posixQuote(resolveRemoteStackStorageDir(ssh.cliHomeDir))}`] : []),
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
  const changedTests = args.includes('--worker-changed-tests');
  const capturesRefusal = workerRuntimeEntries || changedTests || args.includes('--worker-coherence');
  const serviceOutput = streamOutput && env.HAPPIER_EXACT_TREE_SERVICE === '1';
  const scope = args.find(arg => arg.startsWith('--scope='))?.slice('--scope='.length) ?? 'packages';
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
    const child = spawnWorker('ssh', sshArgs, { cwd, env, stdio: ['pipe', streamOutput && !record && !directFocused ? 'inherit' : 'pipe', workerRows || capturesRefusal || record ? 'pipe' : 'inherit'] });
    // EOF gives remote custody time to tear down the execution before the next dispatch.
    const release = () => child.stdin.end();
    signal?.addEventListener('abort', release, { once: true });
    let diagnostic;
    let refusal;
    let connectionFailure;
    const observeRefusal = line => {
      const detail = line.trim().replace(/^Error: /u, '');
      const code = detail.startsWith(`${COMMIT_GATE_DISK_LOW}:`) ? COMMIT_GATE_DISK_LOW
        : /^\[preferred-execution\] heavyweight admission refused \((HSTACK_[A-Z0-9_]+)(?=[:)])/u.exec(detail)?.[1]
          ?? (!changedTests && /^ssh: (?:connect to host |Could not resolve hostname )/u.test(detail) ? 'worker-unreachable' : undefined);
      if (changedTests && retryableSshConnection(classifyDevTargetSshDiagnostic(detail))) {
        connectionFailure ??= { code: 'worker-unreachable', detail: redactFailureDiagnostic(detail, env) };
      }
      if (detail.startsWith('[preferred-execution] HSTACK_SCOPE_OOM: ')) refusal = { code: 'HSTACK_SCOPE_OOM' };
      if (code) refusal ??= { code, detail: redactFailureDiagnostic(detail, env) };
      if (workerRuntimeEntries && (code || detail.startsWith('commit tree entry loads unavailable:'))) {
        diagnostic ??= redactFailureDiagnostic(detail, env);
      }
    };
    const finishProgress = workerRows
      ? watchGitWorkerTransport(child, { label: `worker ${worker} ${scope}`, log,
        onDiagnostic: line => {
          observeRefusal(line);
          if (/^(?:\w*Error(?: \[[^\]]+\])?|fatal): /u.test(line)) {
            diagnostic ??= redactFailureDiagnostic(line, env);
          }
        } })
      : undefined;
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
      const stalled = finishProgress?.();
      if (status === 255) refusal ??= connectionFailure;
      resolveResult({ status, signal: exitSignal, stdout: output.join(''), failure: stalled ?? failure, diagnostic,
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

// Scoped compiles share the same project identity for AUTO placement and worker admission.
function workerRowProjects(lane, scope, dirs) {
  return lane ? dirs.join('\n') : scope === 'packages' ? undefined : scope;
}

/**
 * Ships the Git trees incrementally to the worker selected from the executor's pool. The worker runs the committed
 * controller tools with the executor's SSH and custody, and materializes each judged tree in its warm worktree under
 * its own compiler admission. No Mutagen mirror is involved.
 * Unreachable or failed: every package is null (INCOMPLETE in verdicts.log); never a controller compile.
 */
export function workerTreeRows({ repo, state, env = process.env, log = message => process.stderr.write(`${message}\n`), scope = 'packages',
  workers, lane = '', entry = 'scripts/workspaces/commitPackageTypecheck.mjs', transport, signal, pinned = false, activeWorkers, queueFirst = false, verifyInstalledLockfile = !lane }) {
  const dispatch = gitTreeWorker({ repo, state, env, log, workers, lane, entry, transport, pinned,
    resourceClass: lane === GATE_LANE ? GATE_PACKAGE_CHECK_CLASS : 'compilation',
    rankingScope: scope, activeWorkers,
    publicationScope: isAppScope(scope) ? scope.slice('apps/'.length) : '' });
  // `(treeId, dirs, side)` -> Map dir -> rows; `([treeIds], dirs, [sides])` -> Map treeId -> (Map dir -> rows), all trees in
  // one push and one worker request.
  return async (treeId, dirs, side) => {
    const many = Array.isArray(treeId);
    const treeIds = many ? treeId : [treeId];
    const sides = many ? side : [side];
    const label = sides.join('+');
    const unjudged = () => new Map(dirs.map(dir => [dir, undefined]));
    const none = many ? new Map(treeIds.map(id => [id, unjudged()])) : unjudged();
    const unavailable = (code, detail) => {
      const sides = many ? none.values() : [none];
      for (const rows of sides) for (const dir of dirs) setTypecheckFailure(rows, dir, code, detail);
      return none;
    };
    const rowLine = run => run.status === 0 && run.stdout?.split('\n').find(entry => entry.startsWith(WORKER_ROWS));
    const retry = run => {
      if (run.failure?.code === WORKER_ROUND_SUPERSEDED) return false;
      if (!run.failure && rowLine(run)) return false;
      // SSH 255 is a transport failure. A worker that ran a base turn
      // without producing rows leaves attribution incomplete for that turn.
      if (sides.includes('base') && run.status !== 255) return false;
      log(`[rolling-head-typecheck] worker ${run.worker} returned no rows for ${label} (${run.failure?.code ?? run.status ?? run.signal}); trying another worker`);
      return true;
    };
    const run = await dispatch(treeIds, { label, unavailable: code => code, signal,
      projects: !lane && isAppScope(scope) ? undefined : workerRowProjects(lane, scope, dirs) ?? '.',
      retry: !lane || lane === ATTRIBUTION_LANE ? retry : undefined,
      args: ['--worker-rows', ...(lane ? [`--lane=${lane}`] : []), ...(queueFirst ? ['--queue-first'] : []),
        ...(lane && verifyInstalledLockfile ? ['--verify-installed-lockfile'] : []), `--scope=${scope}`,
        `--tree=${treeIds.join(',')}`, `--packages=${dirs.join(',')}`, `--side=${sides.join(',')}`] });
    if (typeof run === 'string') return unavailable(run);
    if (run.failure?.code === WORKER_ROUND_SUPERSEDED) return unavailable(WORKER_ROUND_SUPERSEDED);
    if (run.failure?.code === WORKER_ROWS_STALLED) return unavailable(WORKER_ROWS_STALLED, run.failure.message);
    const line = rowLine(run);
    if (!line) {
      if (run.refusal) return unavailable(run.refusal.code, run.refusal.detail);
      const reason = run.failure?.code ?? run.signal ?? run.status ?? 'unknown';
      const cause = run.diagnostic ? `: ${run.diagnostic}` : '';
      log(`[rolling-head-typecheck] worker ${run.worker} returned no rows for ${label} (${reason})${cause}`);
      return unavailable('worker-no-rows', `Worker ${run.worker} returned no row envelope (${reason})${cause}`);
    }
    let fetched;
    try { fetched = JSON.parse(line.slice(WORKER_ROWS.length)); }
    catch (error) {
      log(`[rolling-head-typecheck] worker ${run.worker} returned invalid rows for ${label}: ${error.message}`);
      return unavailable('worker-invalid-rows');
    }
    const byTree = new Map();
    for (const id of treeIds) {
      const rows = new Map();
      for (const dir of dirs) {
        const value = fetched[id]?.[dir];
        rows.set(dir, Array.isArray(value) ? value : null);
        if (typeof value?.failure === 'string') setTypecheckFailure(rows, dir, value.failure,
          typeof value.detail === 'string' ? value.detail : undefined);
      }
      byTree.set(id, rows);
    }
    return many ? byTree : byTree.get(treeId);
  };
}

async function withControllerDeclarationScratch(env, run) {
  const { assertCommitGateDisk, commitGateScratchRoot } = await import('./commitGateScratch.mjs');
  const root = commitGateScratchRoot(env);
  const { allocateRegisteredScratch, reclaimScratchBeforeAllocation } = await import('../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs');
  const { removeHappierTempDirAsync } = await import('../../packages/cli-common/tempDirOwnership.mjs');
  await reclaimScratchBeforeAllocation(root);
  assertCommitGateDisk(env);
  const scratch = allocateRegisteredScratch('commit-scratch', root, 'happier-controller-declarations-');
  const stop = new AbortController();
  const interrupt = signal => stop.abort(signal);
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
  for (const signal of signals) process.on(signal, interrupt);
  try {
    const result = await run(scratch, stop.signal);
    return { result, cancelled: stop.signal.aborted };
  } finally {
    try {
      await removeHappierTempDirAsync(scratch);
    } finally {
      for (const signal of signals) process.off(signal, interrupt);
    }
  }
}

/** The scoped gate can judge locally with the controller's published install. */
function controllerDeclarationRows({ repo, env, log, requireInherited }) {
  return async (trees, packages, sides) => {
    const { result: run, cancelled } = await withControllerDeclarationScratch(env, async (scratch, stop) => {
      const request = { repo, trees, packages, sides, scratch };
      log(`[commit-package-typecheck] controller declaration comparison for ${sides.join('+')} (${trees.join(', ')}) scratch=${scratch}`);
      const [executable, ...args] = admittedCommand(repo, [process.execPath, COMMIT_GATE_TYPECHECK_ENTRY, '--compiler-admitted'],
        false, packages.join('\n'), GATE_DECLARATION_COMPARISON_CLASS, { trees, files: packages }, join(repo, 'apps/stack/bin/hstack-exec'));
      if (requireInherited && process.platform !== 'win32') args.splice(args.indexOf('--'), 0, '--require-inherited');
      // Wait for the owned process group to stop before removing its scratch.
      return await new Promise(resolve => {
        const child = spawnForegroundCommand(executable, args, { cwd: repo, stdio: ['ignore', 'pipe', 'inherit'],
          signal: stop, ownedProcessGroup: true,
          env: { ...compileEnvOf(env), HAPPIER_COMMIT_TYPECHECK_CONTROLLER_REQUEST: JSON.stringify(request) } });
        let stdout = '';
        let failure;
        child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
        child.on('error', error => { failure = error; });
        child.on('close', (nativeCode, nativeSignal) => {
          const { status, signal } = getForegroundCommandResult(child, nativeCode, nativeSignal);
          if (status !== 0 || failure) log(`[commit-package-typecheck] controller comparison incomplete (${stop.reason ?? failure?.code ?? signal ?? status})`);
          resolve({ ok: status === 0 && !failure, stdout });
        });
      });
    });
    if (cancelled) return Object.assign(new Map(), { cancelled: true });
    if (!run.ok) return new Map();
    const line = run.stdout.split('\n').find(entry => entry.startsWith(WORKER_ROWS));
    if (!line) return new Map();
    let rows;
    try { rows = JSON.parse(line.slice(WORKER_ROWS.length)); }
    catch (error) { log(`[commit-package-typecheck] controller returned invalid rows: ${error.message}`); return new Map(); }
    return new Map(trees.map(tree => [tree, new Map(Object.entries(rows[tree] ?? {}))]));
  };
}

// Use pnpm's installed graph, which stays pinned to the publication even when
// the moving checkout has already edited its own manifests and lockfile.
function readPnpmDependencyGraph(path) {
  if (!existsSync(path)) return null;
  const { parseAllDocuments } = createRequire(import.meta.url)('yaml');
  return parsePnpmDependencyGraph(readFileSync(path, 'utf8'), parseAllDocuments);
}

function parsePnpmDependencyGraph(source, parseAllDocuments) {
  const documents = parseAllDocuments(source);
  if (documents.some(doc => doc.errors.length)) return null;
  // pnpm writes its package-manager configuration in an earlier YAML document.
  const graph = documents.at(-1)?.toJS();
  return String(graph?.lockfileVersion) === '9.0' && graph.importers ? graph : null;
}

function verifiedWorkerLockfile(repo, tree, worktree) {
  const spec = `${tree}:pnpm-lock.yaml`;
  const [locked] = readBlobs(repo, [spec]);
  const installedPath = join(worktree, 'node_modules', '.pnpm', 'lock.yaml');
  if (locked === undefined || !existsSync(installedPath)) return null;
  const { parseAllDocuments } = createRequire(join(worktree, 'package.json'))('yaml');
  const expected = parsePnpmDependencyGraph(locked, parseAllDocuments);
  const installed = parsePnpmDependencyGraph(readFileSync(installedPath, 'utf8'), parseAllDocuments);
  return expected && isDeepStrictEqual(expected, installed) ? gitAt(repo)(['rev-parse', spec]).trim() : null;
}

function externalImporterDependencies(importers, dir) {
  const importer = importers[dir === '' ? '.' : dir];
  return Object.fromEntries(['dependencies', 'optionalDependencies', 'devDependencies'].flatMap(section => {
    const resolutions = Object.entries(importer?.[section] ?? {}).flatMap(([name, dependency]) => {
      const version = dependency?.version;
      // Workspace links are supplied by the judged tree. A file link outside
      // the package's workspace graph still needs the canonical exact install.
      return typeof version === 'string' && version.startsWith('link:')
        && Object.hasOwn(importers, posix.normalize(posix.join(dir, version.slice(5))))
        ? [] : [[name, version]];
    });
    return resolutions.length ? [[section, Object.fromEntries(resolutions)]] : [];
  }));
}

function canMountPublishedDependencies(selected, installed, dirs) {
  if (!selected || !installed) return false;
  const { importers, packages = {}, snapshots = {} } = selected;
  const { importers: installedImporters, packages: installedPackages = {}, snapshots: installedSnapshots = {} } = installed;
  const pending = [];
  for (const dir of ['', ...dirs]) {
    const required = externalImporterDependencies(importers, dir);
    if (!isDeepStrictEqual(required, externalImporterDependencies(installedImporters, dir))) return false;
    for (const section of Object.values(required)) pending.push(...Object.entries(section));
  }
  const checked = new Set();
  for (const [name, version] of pending) {
    if (typeof version !== 'string') return false;
    const key = Object.hasOwn(snapshots, version) ? version : `${name}@${version}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const snapshot = snapshots[key];
    const packageKey = key.split('(')[0];
    if (!snapshot || !packages[packageKey] || !isDeepStrictEqual(snapshot, installedSnapshots[key])
      || !isDeepStrictEqual(packages[packageKey], installedPackages[packageKey])) return false;
    pending.push(...Object.entries(snapshot.dependencies ?? {}), ...Object.entries(snapshot.optionalDependencies ?? {}));
  }
  return true;
}

async function compileControllerDeclarations({ repo, trees, packages, sides, scratch }) {
  const { assertCommitGateDisk } = await import('./commitGateScratch.mjs');
  const { mountCapturedWorkspaceDependencies } = await import('./buildInputConvergence.mjs');
  const { inspectDependencyRefresh, readDependencyPublicationState, withDependencyConsumption } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  const log = message => console.error(message);
  const byTree = {};
  try {
    // Both sides use one private Git index and checkout. Moving its index
    // retains unchanged files, including compiler inputs outside the package
    // closure. Nothing reads or writes the committer's index or worktree.
    await withDependencyConsumption({ installDir: repo, wait: false }, async admittedEnv => {
      const installed = await readDependencyPublicationState({ installDir: repo });
      const state = join(scratch, 'comparison');
      const worktree = join(state, 'worktree');
      const outputs = join(state, 'outputs');
      const gitDir = gitAt(repo)(['rev-parse', '--absolute-git-dir']).trim();
      const git = args => gitAt(worktree)(['--git-dir', gitDir, '--work-tree', worktree, '-c', 'core.autocrlf=false', ...args],
        { env: { ...gitEnv(), GIT_INDEX_FILE: join(state, 'index') } });
      mkdirSync(worktree, { recursive: true });
      let publishedLock;
      for (const [index, tree] of trees.entries()) {
        const side = sides[index];
        assertCommitGateDisk(admittedEnv, scratch);
        git(['read-tree', '--reset', '-u', tree]);
        try {
          const selected = await inspectDependencyRefresh({ installDir: worktree });
          const workspaces = readCommitTreeWorkspacePackages(repo, tree);
          if (selected.installIdentity !== installed.identity) {
            const roots = [...workspaces].filter(([, workspace]) => packages.includes(workspace.root)).map(([name]) => name);
            const closure = workspaceSourcePackageClosure(workspaces, roots);
            const closureDirs = [...closure].map(name => workspaces.get(name).root);
            if (publishedLock === undefined) {
              publishedLock = installed.identity ? readPnpmDependencyGraph(join(repo, 'node_modules', '.pnpm', 'lock.yaml')) : null;
            }
            if (!canMountPublishedDependencies(readPnpmDependencyGraph(join(worktree, 'pnpm-lock.yaml')), publishedLock, closureDirs)) {
              log(`[commit-package-typecheck] ${side} controller installation does not match the judged external dependency closure`);
              continue;
            }
          }
          const dirs = [...workspaces.values()].map(workspace => workspace.root);
          await mountCapturedWorkspaceDependencies({ sourceDir: repo, captureDir: worktree, workspaceDirs: dirs, capturedOnly: true });
          // Keep compiler emit directories inside the dispatcher's lifetime as well.
          mkdirSync(outputs);
          const env = { ...admittedEnv, HAPPIER_HSTACK_EXECUTION: '1', TMPDIR: outputs, TMP: outputs, TEMP: outputs };
          const { rowsAt } = treeTypechecker({ repo, state: outputs, env, log, capturedWorktree: worktree });
          byTree[tree] = Object.fromEntries(rowsAt(tree, packages, side));
        } finally {
          rmSync(outputs, { recursive: true, force: true });
          if (index + 1 < trees.length) {
            // Policy generation, dependency mounts and the compiler may add
            // files. The next side must observe only its own inputs.
            for (const path of nulList(git(['ls-files', '--others', '--directory', '-z']))) {
              rmSync(join(worktree, path), { recursive: true, force: true });
            }
          }
        }
      }
    });
  } catch (error) {
    log(`[commit-package-typecheck] controller comparison incomplete: ${error.message}`);
  }
  process.stdout.write(`${WORKER_ROWS}${JSON.stringify(byTree)}\n`);
  return completeTypecheckRows(byTree, trees, packages) ? 0 : 2;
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

async function workerChangedTests(argv, entry) {
  if (process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1') return 75;
  const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const slug = option('slug');
  const ref = option('ref');
  const tree = option('tree');
  const selectionFile = process.env.HAPPIER_GIT_WORKER_REQUEST;
  const files = selectionFile ? JSON.parse(readFileSync(selectionFile, 'utf8')) : null;
  if (!slug || !/^[A-Za-z0-9._-]+$/u.test(slug) || slug === '.' || slug === '..' || ref !== `rolling-${CHANGED_TESTS_LANE}`
    || !/^[a-f0-9]{40,64}$/u.test(tree ?? '') || !Array.isArray(files) || !files.length
    || !files.every(file => typeof file === 'string' && TEST_FILE_RE.test(file) && !file.startsWith('/')
      && !file.includes('\\') && !file.split('/').some(part => part === '' || part === '.' || part === '..'))) return 75;

  const slugState = join(homedir(), WORKER_STATE, slug);
  const repo = join(slugState, 'repo.git');
  const state = join(slugState, `lane-${CHANGED_TESTS_LANE}`);
  const installDir = join(state, 'worktree');
  mkdirSync(state, { recursive: true });
  const workerEntry = relative(process.cwd(), entry);
  return await withWorkspaceBundleLock(async () => {
    const { assertCommitGateDisk } = await import('./commitGateScratch.mjs');
    assertCommitGateDisk(process.env, state);
    const git = gitAt(repo);
    const revision = git(['rev-parse', ref]).trim();
    if (git(['rev-parse', `${revision}^{tree}`]).trim() !== tree) throw new Error(`Worker ref does not contain requested tree ${tree}`);
    const prepare = treeDependencyPreparer({ repo, state, worktreeRev: revision });
    if (!prepare.prepared(tree)) {
      const request = { repo, trees: [tree], ref: revision };
      const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state,
        HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST: JSON.stringify(request) };
      const command = admittedCommand(state, [process.execPath, workerEntry, '--prepare-dependencies'], false, undefined, 'dependency-install');
      const prepared = spawnSync(command[0], command.slice(1), { env, stdio: 'inherit' });
      if (prepared.error) throw prepared.error;
      if (prepared.status !== 0) return prepared.status ?? 75;
    }
    const { allocateRegisteredScratch } = await import('../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs');
    const { removeHappierTempDirAsync } = await import('../../packages/cli-common/tempDirOwnership.mjs');
    const scratch = allocateRegisteredScratch('commit-scratch', state, 'changed-tests-');
    const worktree = join(scratch, 'worktree');
    try {
      git(['worktree', 'add', '--detach', '--quiet', worktree, revision]);
      const requestFile = join(scratch, 'request.json');
      writeFileSync(requestFile, JSON.stringify({ worktree, installDir, tree, selectionFile }), { mode: 0o600 });
      const env = { ...process.env, HAPPIER_ROLLING_TEST_REQUEST_FILE: requestFile };
      const command = admittedCommand(state, [process.execPath, workerEntry, '--changed-tests-admitted'], false,
        undefined, 'focused-validation', { trees: [tree], selectionFile });
      const child = spawn(command[0], command.slice(1), { env, stdio: 'inherit' });
      const [status] = await once(child, 'close');
      return status ?? 75;
    } finally {
      if (existsSync(join(worktree, '.git'))) git(['worktree', 'remove', '--force', worktree]);
      await removeHappierTempDirAsync(scratch);
    }
  }, { lockPath: join(state, 'worktree.lock'), timeoutMs: null });
}

export function workerRowsWorktreeState(slugState, lane, scope) {
  // Keep the existing package worktree warm. App slots are sibling lanes
  // so the existing worker retention scan can retire their payloads.
  if ((!lane || lane === 'replay') && isAppScope(scope)) {
    return join(slugState, `lane-${lane || 'rolling'}-${scope.slice('apps/'.length)}`);
  }
  return lane ? join(slugState, `lane-${lane}`) : slugState;
}

function selectWorkerAppCompiler({ repo, state, ref, tree, scope, env }) {
  if (readFileSync(join(state, 'worktree-tree'), 'utf8').trim() !== tree) {
    const started = Date.now();
    moveWorktree({ repo, state, worktreeRev: ref, log: () => {} }, tree);
    reportWorkerRowsProgress(`warm worktree moved in ${Date.now() - started}ms`);
  }
  const worktree = join(state, 'worktree');
  const selector = pathToFileURL(join(worktree, 'scripts/workspaces/resolveTypeScriptCliInvocation.mjs')).href;
  return execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { resolveTypeScriptCliInvocation } from ${JSON.stringify(selector)};
    process.stdout.write(resolveTypeScriptCliInvocation({ args: ['-p', 'tsconfig.json'],
      workspaceDir: ${JSON.stringify(join(worktree, scope))}, repoRoot: ${JSON.stringify(worktree)},
      env: process.env }).admissionClass);
  `], { cwd: worktree, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

async function workerRows(argv, entry) {
  if (process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1') {
    console.error('[rolling-head-typecheck] --worker-rows runs only on an execution host (hstack-exec --allow-target --target=<worker>)');
    return 2;
  }
  const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';
  const slug = option('slug');
  if (!/^[A-Za-z0-9._-]+$/u.test(slug) || slug === '.' || slug === '..') {
    console.error('[rolling-head-typecheck] invalid worker state name');
    return 2;
  }
  const slugState = join(homedir(), WORKER_STATE, slug);
  const lane = option('lane');
  if (lane && !/^[a-z]+$/u.test(lane)) { console.error('[rolling-head-typecheck] --lane must be lowercase letters'); return 2; }
  if (lane === ATTRIBUTION_LANE) {
    try { setPriority(0, osConstants.priority.PRIORITY_LOW); }
    catch (error) { console.error(`[rolling-head-typecheck] could not lower attribution priority: ${error.message}`); }
  }
  const scope = option('scope') || 'packages';
  const state = workerRowsWorktreeState(slugState, lane, scope);
  const retireOnFinish = lane && lane !== GATE_LANE && lane !== ATTRIBUTION_LANE;
  const request = { trees: option('tree').split(',').filter(Boolean), packages: option('packages').split(',').filter(Boolean),
    sides: option('side').split(','), repo: join(slugState, 'repo.git'), ref: option('ref') || 'rolling',
    gate: lane === GATE_LANE, verifyInstalledLockfile: !lane || argv.includes('--verify-installed-lockfile') };
  if (!request.trees.length || !request.packages.length) { console.error('[rolling-head-typecheck] --worker-rows needs --slug, --tree and --packages'); return 2; }
  // A scoped Git runner has a temporary root. Keep the broker's entry identity stable.
  const workerEntry = relative(process.cwd(), entry);
  const payload = [process.execPath, ...process.execArgv, workerEntry, '--compiler-admitted'];
  mkdirSync(state, { recursive: true });
  // A lane's compile identity names its packages, so the broker sizes each from its own recorded compile peak.
  const projects = workerRowProjects(lane, scope, request.packages);
  const lockOptions = { lockPath: join(state, 'worktree.lock'), timeoutMs: null };
  const admissionOptions = [
    ...(argv.includes('--queue-first') ? ['--queue-first'] : []),
    `--workspace-locks=${JSON.stringify([{ path: lockOptions.lockPath, timeoutMs: null }])}`,
  ];
  const measureApp = isAppScope(scope);
  const prepare = treeDependencyPreparer({ repo: request.repo, state, env: process.env, worktreeRev: request.ref });
  const rows = {};
  const stopProgress = startWorkerRowsCpuProgress();
  try {
    for (const [index, tree] of request.trees.entries()) {
      const job = { ...request, trees: [tree], sides: [request.sides[index]], sharedWorktree: true };
      const workerEnv = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state,
        HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST: JSON.stringify(job) };
      const worktreeRequestedAt = Date.now();
      reportWorkerRowsProgress(`waiting for the ${lane || 'rolling'} worktree (${request.packages.length} workspaces)`);
      const appScope = measureApp && !request.gate ? scope : undefined;
      const defaultClass = request.gate ? GATE_PACKAGE_CHECK_CLASS : 'compilation';
      let className = await withWorkspaceBundleLock(() => {
        if (measureApp) reportWorkerRowsProgress(`worktree acquired after ${Date.now() - worktreeRequestedAt}ms`);
        if (!prepare.prepared(tree)) return null;
        return appScope ? selectWorkerAppCompiler({ ...request, state, tree, scope: appScope, env: workerEnv }) : defaultClass;
      }, lockOptions);

      // Protocol typechecks with the installed graph alone. Other scopes can
      // need bootstrap outputs such as Prisma clients or a specific compiler class.
      let publishedInstallIdentity = !className && !appScope && argv.includes(PROTOCOL_WORKER_PACKAGE)
        ? await prepare.publishedInstall(tree) : undefined;
      for (;;) {
        if (!className && !publishedInstallIdentity) {
          const started = Date.now();
          reportWorkerRowsProgress(`preparing dependencies for ${job.sides[0]} ${tree.slice(0, 11)}`);
          const step = admittedCommand(state, [process.execPath, ...process.execArgv, workerEntry, '--prepare-dependencies'],
            false, undefined, 'dependency-install', undefined, undefined, admissionOptions);
          const env = appScope ? { ...workerEnv,
            HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST: JSON.stringify({ ...job, appScope }) } : workerEnv;
          const prepared = spawn(step[0], step.slice(1), { env, stdio: ['inherit', 'pipe', 'inherit'] });
          let output = '';
          prepared.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
          const [status] = await once(prepared, 'close');
          className = appScope ? output.split('\n').find(line => line.startsWith(WORKER_COMPILER_CLASS))
            ?.slice(WORKER_COMPILER_CLASS.length).trim() : defaultClass;
          if (status !== 0 || !className) return status || 2;
          if (measureApp) reportWorkerRowsProgress(`dependencies prepared in ${Date.now() - started}ms`);
        }

        const compileClass = className ?? defaultClass;
        reportWorkerRowsProgress(`requesting ${compileClass} admission for ${job.sides[0]} ${tree.slice(0, 11)}`);
        const command = admittedCommand(state, payload, false, projects, compileClass, { trees: [tree], files: request.packages },
          undefined, admissionOptions);
        const env = { ...workerEnv, HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST: JSON.stringify({
          ...job, ...(publishedInstallIdentity ? { publishedInstallIdentity } : {}),
          ...(measureApp ? { admissionRequestedAt: Date.now() } : {}),
        }) };
        const child = spawn(command[0], command.slice(1), { env, stdio: ['inherit', 'pipe', 'inherit'] });
        let output = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        const [status] = await once(child, 'close');
        if (publishedInstallIdentity && status === EXACT_GATE_INSTALL_REQUIRED) {
          reportWorkerRowsProgress(`matching dependency publication unavailable at compiler admission for ${tree.slice(0, 11)}`);
          publishedInstallIdentity = undefined;
          continue;
        }
        // Preserve the worker dispatch's result envelope and diagnostics.
        for (const line of output.trimEnd().split('\n')) {
          if (line.startsWith(WORKER_ROWS)) Object.assign(rows, JSON.parse(line.slice(WORKER_ROWS.length)));
          else if (line) process.stdout.write(line + '\n');
        }
        if (status !== 0 || !Object.hasOwn(rows, tree)) return status || 2;
        break;
      }
    }
  } finally {
    stopProgress();
    // A successor may already own the shared replay worktree. Leave retirement
    // to it or the retention scan instead of holding completed rows behind it.
    if (retireOnFinish) await withWorkspaceBundleLock(({ assertOwned }) => {
      assertOwned();
      const worktree = join(state, 'worktree');
      if (existsSync(join(worktree, '.git'))) {
        gitAt(request.repo)(['worktree', 'remove', '--force', '--force', worktree]);
      }
      for (const name of ['declarations', 'results', 'dependencies-generation', 'worktree-tree']) {
        rmSync(join(state, name), { recursive: true, force: true });
      }
    }, { ...lockOptions, wait: false }).catch(error => {
      if (error?.code !== WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) {
        console.error(`[rolling-head-typecheck] worktree retirement failed: ${redactFailureDiagnostic(error?.message ?? String(error), process.env)}`);
      }
    });
  }
  process.stdout.write(`${WORKER_ROWS}${JSON.stringify(rows)}\n`);
  return 0;
}

const rollingPendingPath = (state, scope) => join(state, `attribution-pending-${scope.replaceAll('/', '__')}.json`);

function readRollingPending(state, scope) {
  const path = rollingPendingPath(state, scope);
  if (!existsSync(path)) return [];
  const pending = JSON.parse(readFileSync(path, 'utf8'));
  if (Array.isArray(pending)) return pending;
  const ledger = join(state, 'verdicts.log');
  // Old pending files coalesced from the first ever unreported RED range.
  // Restore the last judged comparison from the verdict already on disk.
  const last = existsSync(ledger) && readFileSync(ledger, 'utf8').split('\n').findLast(line =>
    line.includes(` ROLLING-RED scope=${scope} `) && line.includes(` head=${pending.head} `));
  const base = / base=([a-f0-9]+) /u.exec(last || '')?.[1];
  return base && base !== pending.base
    ? [{ base, head: pending.head }, { ...pending, head: base, legacy: true }]
    : [{ ...pending, legacy: true }];
}

async function changeRollingPending(state, scope, change) {
  const path = rollingPendingPath(state, scope);
  return await withWorkspaceBundleLock(() => {
    const before = readRollingPending(state, scope);
    const after = change(before);
    if (isDeepStrictEqual(before, after)) return false;
    if (after.length) {
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(after));
      renameSync(temp, path);
    } else rmSync(path, { force: true });
    return true;
  }, { lockPath: `${path}.lock`, timeoutMs: null });
}

const pendingKey = ({ base, head }) => `${base}..${head}`;

/** Prune only with cached diagnostic evidence for the current HEAD on the same history. */
async function pruneFixedRollingRanges({ repo, state, env, scope, ranges, log }) {
  const git = gitAt(repo);
  const checkpoint = rollingHeadPath(state, scope);
  const head = existsSync(checkpoint) ? readFileSync(checkpoint, 'utf8').trim() : git(['rev-parse', 'HEAD']).trim();
  const headTree = git(['rev-parse', `${head}^{tree}`]).trim();
  const history = firstParentRevisions(git, head);
  const ledger = join(state, 'verdicts.log');
  const greens = rollingGreenWorkspaces(existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n') : [], history);
  const { rowsAtMany } = treeTypechecker({ repo, state, env, log });
  const pruned = new Set();
  for (const range of ranges) {
    if (range.head === head || !history.has(range.head)) continue;
    const packages = range.packages ?? rollingScopeDirs({ repo, ...range, scope });
    if (!packages.length) continue;
    if (packages.every(dir => history.get(greens.get(dir)) <= history.get(range.head))) {
      pruned.add(pendingKey(range));
      continue;
    }
    const [current] = await rowsAtMany([{ treeId: headTree, packages, side: 'current' }], { cachedOnly: true });
    if (!packages.every(dir => current.has(dir))) continue;
    if (!packages.every(dir => current.get(dir).length === 0)) {
      const [oldBase, oldHead] = [rollingEvidenceBase(state, scope, range.base), range.head]
        .map(commit => git(['rev-parse', `${commit}^{tree}`]).trim());
      const [before, after] = await rowsAtMany([
        { treeId: oldBase, packages, side: 'base' }, { treeId: oldHead, packages, side: 'range head' },
      ], { cachedOnly: true });
      if (!packages.every(dir => before.has(dir) && after.has(dir))) continue;
      const introduced = freshBetween(git, oldBase, oldHead, packages, before, after).fresh;
      const absent = new Set(freshBetween(git, headTree, oldHead, packages, current, after).fresh.map(({ row }) => row));
      if (!introduced.every(({ row }) => absent.has(row))) continue;
    }
    pruned.add(pendingKey(range));
  }
  if (pruned.size) {
    await changeRollingPending(state, scope, current => current.filter(range => !pruned.has(pendingKey(range))));
    log(`[rolling-head-typecheck] ${scope} pruned ${pruned.size} fixed attribution range(s) at ${head}`);
  }
}

/** Continues the newest RED range using the same cached tree rows as verdicts. */
export async function attributeRollingRange({ repo, env = process.env, scope = 'packages', excluded = new Set(),
  log = console.error, ...options }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  const ranges = readRollingPending(state, scope);
  if (!ranges.length) return null;
  const eligible = range => !excluded.has(pendingKey(range));
  let pending = ranges.findLast(range => range.batch && eligible(range));
  if (!pending) {
    await pruneFixedRollingRanges({ repo, env, state, scope, ranges: ranges.filter(range => !range.batch), log });
    const reversed = readRollingPending(state, scope).reverse().filter(eligible);
    pending = reversed.find(range => !range.legacy) ?? reversed[0];
  }
  if (!pending) return null;
  try {
    const result = await rollingHeadTypecheckPass({ repo, env, scope, log, ...options, attribute: true, pending });
    const completed = !result.failures.length;
    if (completed) await changeRollingPending(state, scope, current => current.filter(range => pendingKey(range) !== pendingKey(pending)));
    return { ...result, completed };
  } catch (error) {
    if (error !== attributionDeferred) throw error;
    return { scope, ...pending, attributions: [], failures: [], deferred: true };
  }
}

const rollingScopeLock = scope => `rolling-${scope.replaceAll('/', '__')}`;

const activeRollingScope = state => ROLLING_VERDICT_SCOPES.some(scope =>
  isWorkspaceBundleLockActive(join(state, `${rollingScopeLock(scope)}.lock`)));

function activeHeadFollower(state, mode) {
  const active = lane => isWorkspaceBundleLockActive(join(state, `${lane}.lock`));
  if (mode === '--rolling') return active('rolling') || activeRollingScope(state);
  if (mode === '--rolling-types') return active('rolling-types');
  if (mode === '--rolling-entry-loads') return active('runtime-entry-loads');
  if (mode === '--rolling-generated') return active('rolling-generated');
  if (mode === '--rolling-changed-tests') return active(CHANGED_TESTS_LANE);
  if (mode === '--rolling-reports') return active('rolling-reports');
  if (mode === '--rolling-attribution') return active('rolling-attribution');
  return false;
}

function spawnRollingModes(repo, env, state, modes) {
  const ready = modes.filter(mode => !activeHeadFollower(state, mode));
  if (!ready.length) return;
  const start = resolveReleasedSpawn();
  mkdirSync(join(state, 'runs'), { recursive: true });
  const descriptor = openSync(join(state, 'runs', 'rolling.log'), 'a');
  try {
    for (const mode of ready) {
      const args = [fileURLToPath(import.meta.url), mode];
      if (mode === '--rolling') args.push('--follow');
      // A transient publisher can exit before systemd moves the child to its
      // own scope. Keep only the startup channel open until Node is running.
      const stdio = ['ignore', descriptor, descriptor];
      if (start !== spawn) stdio.push('ipc');
      const child = start(process.execPath, args, { cwd: repo, env, detached: true, stdio });
      child.channel?.ref();
      child.unref();
    }
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Commit paths call this after HEAD moved (commit-partial.sh, commitFromPrivateIndex, the coherence
 * finalizer). It never waits: the detached checks use separate locks. The compiler
 * coordinator follows HEAD so its freshness timer stays active between commits.
 */
export function kickRollingHeadTypecheck({ repo, env = process.env }) {
  const state = commitPackageTypecheckStateDir(repo, env);
  const modes = [];
  if (existsSync(join(state, 'census', 'fixtures')) || existsSync(join(state, 'census', 'inbox'))) {
    modes.push('--rolling-census');
  }
  // A repository without a requested report or a typecheckable workspace has nothing to follow.
  const requested = readGateReportQueue(state).some(entry => entry.startsWith(EXACT_REPORT));
  const selection = !requested && compilerSelection({ repo, base: EMPTY_TREE, tree: 'HEAD' });
  if (requested || selection.packages.length || selection.apps.length) {
    modes.push('--rolling-types', '--rolling', '--rolling-entry-loads', '--rolling-reports');
  }
  const git = gitAt(repo);
  if (git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim() === 'refs/heads/v0.3'
    && git(['ls-tree', '--name-only', 'HEAD', '--', 'scripts/workspaces/commitGate.mjs']).trim()
    && git(['show', 'HEAD:scripts/workspaces/commitGate.mjs']).includes('export const supportsRollingGeneratedOutputs = true;')) {
    modes.push('--rolling-generated');
  }
  if (modes.length || changedTestFiles(gitAt(repo), 'HEAD').length) modes.push('--rolling-changed-tests');
  if (!modes.length) return 'rolling HEAD typecheck: no packages/* or apps to check';
  const childEnv = { ...env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete childEnv[name];
  spawnRollingModes(repo, childEnv, state, modes);
  return `rolling HEAD typecheck kicked; verdicts in ${join(state, 'verdicts.log')}`;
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

/** Give packages every other pending turn. Rotate apps and the broad report between those turns. */
export function nextRollingScope({ pending, lastScope, lastApp }) {
  if (pending.includes('packages') && (lastScope !== 'packages' || pending.length === 1)) return 'packages';
  const start = ROLLING_TURN_SCOPES.indexOf(lastApp) + 1;
  return [...ROLLING_TURN_SCOPES.slice(start), ...ROLLING_TURN_SCOPES.slice(0, start)].find(scope => pending.includes(scope));
}

/** Give every scope a turn before revisiting it, always against the latest HEAD. */
export async function runRollingVerdictRound({ scopes, head, recorded, run, log, onStalled }) {
  const tried = new Set();
  const retrying = new Set();
  const stalled = new Set();
  let lastApp, lastScope;
  const verdictScopes = scopes.filter(scope => scope === 'packages' || ROLLING_TURN_SCOPES.includes(scope));
  for (;;) {
    const current = head();
    const pending = verdictScopes.filter(scope => recorded(scope) !== current && !stalled.has(scope));
    if (!pending.length) return scopes.some(scope => recorded(scope) !== current) ? current : undefined;
    let eligible = pending.filter(scope => !tried.has(scope));
    if (!eligible.length) {
      tried.clear();
      eligible = pending;
    }
    const scope = nextRollingScope({ pending: eligible, lastScope, lastApp });
    const before = recorded(scope);
    const outcome = await run(scope, before, current);
    tried.add(scope);
    lastScope = scope;
    if (scope !== 'packages') lastApp = scope;
    if (outcome === rollingHeadSuperseded) {
      retrying.delete(scope);
      continue;
    }
    const { status, retryable = true } = typeof outcome === 'number' ? { status: outcome } : outcome;
    if (recorded(scope) !== before) {
      retrying.delete(scope);
      continue;
    }
    log(`[rolling-head-typecheck] ${scope} incomplete at ${current} (exit=${status}); last judged verdict remains ${before || 'unset'}`);
    if (!retryable || status !== COMMIT_GATE_EXIT.unavailable || retrying.has(scope)) {
      onStalled?.({ scope, head: current, status });
    }
    if (retryable && !retrying.has(scope) && (status === COMMIT_GATE_EXIT.unavailable || status === TYPECHECK_INCOMPLETE_EXIT)) {
      retrying.add(scope);
    } else stalled.add(scope);
  }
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
        let status;
        try {
          status = await rollingRuntimeEntryLoads({
            repo, head: attempted, env, post, log, isCurrent: () => head() === attempted,
            onAttribution: graph => log(`[rolling-entry-loads] ${attempted} attribution pending for ${graph}`),
          });
        } catch (error) {
          await publishRuntimeEntryLoadEpisode({ repo, state, head: attempted, env, log, post, error,
            baseline: verdict?.status === 'RED' && !verdict.culprit ? verdict.base : verdict?.revision });
          throw error;
        }
        if (status === 0) {
          const { kickQaGreenCheck } = await import('../../apps/stack/scripts/stack/qa_green.mjs');
          console.error(await kickQaGreenCheck({ repoDir: repo }));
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

function rollingRevisions(repo, state) {
  return {
    head: () => gitAt(repo)(['rev-parse', 'HEAD']).trim(),
    recorded: scope => {
      const path = rollingHeadPath(state, scope);
      return existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
    },
  };
}

async function withRollingLane(state, lane, run) {
  mkdirSync(state, { recursive: true });
  try {
    return await withWorkspaceBundleLock(run, { lockPath: join(state, `${lane}.lock`), timeoutMs: null, wait: false });
  } catch (error) {
    if (error?.code !== WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) throw error;
    console.error(`[rolling-head-typecheck] ${lane} did not start: ${error.message}`);
    return COMMIT_GATE_EXIT.unavailable;
  }
}

const ROLLING_GENERATED_COMMIT = 'chore(generated): refresh Action and plugin outputs\n\nLane: P03-COMMIT-CHECKS';
const GENERATED_PROOF_TRAILER = 'Generated-Proof: v1';
const GENERATED_CURRENT_REF = 'refs/p03/generated-current';

function treeWithGeneratedOutputs(git, tree, outputs, publishFirst) {
  if (!outputs?.length) return tree;
  const allowed = publishFirst
    ? path => path === PROTOCOL_EXPORTS_MANIFEST || isRegisteredGeneratedOutput(path)
    : path => isRollingGeneratedOutput(path) || isRollingDeferredProductOutput(path);
  const dir = mkdtempSync(join(tmpdir(), 'happier-rolling-generated-'));
  try {
    const env = { ...gitEnv(), GIT_INDEX_FILE: join(dir, 'index') };
    git(['read-tree', tree], { env });
    const updates = outputs.map(([path, output]) => {
      if (!allowed(path)) throw new Error(`Unexpected rolling output: ${path}`);
      if (output === null) return `0 ${'0'.repeat(tree.length)}\t${path}\0`;
      const blob = git(['hash-object', '-w', '--stdin'], { input: Buffer.from(output.content, 'base64') }).trim();
      return `${output.mode} ${blob}\t${path}\0`;
    });
    git(['update-index', '-z', '--index-info'], { env, input: updates.join('') });
    return git(['write-tree'], { env }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Carry a render onto a newer tree, except for outputs that changed there since the capture. */
function rebaseGeneratedOutputs(git, { source, rendered, current, moved }) {
  const skipped = new Set(moved);
  const fields = nulList(git(['diff-tree', '-r', '-z', '--no-renames', source, rendered]));
  const updates = [];
  for (let index = 0; index < fields.length; index += 2) {
    const [, mode, , oid] = fields[index].split(' ');
    if (!skipped.has(fields[index + 1])) updates.push(`${mode === '000000' ? '0' : mode} ${oid}\t${fields[index + 1]}\0`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'happier-rolling-generated-'));
  try {
    const env = { ...gitEnv(), GIT_INDEX_FILE: join(dir, 'index') };
    git(['read-tree', current], { env });
    git(['update-index', '-z', '--index-info'], { env, input: updates.join('') });
    return git(['write-tree'], { env }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function generatedFollowupCommit(git, head, tree, proof = false) {
  const identityEnv = gitEnv();
  for (const name of Object.keys(identityEnv)) {
    if (/^GIT_(?:AUTHOR|COMMITTER)_/u.test(name)) delete identityEnv[name];
  }
  const message = proof ? `${ROLLING_GENERATED_COMMIT}\n${GENERATED_PROOF_TRAILER}` : ROLLING_GENERATED_COMMIT;
  return git(['commit-tree', tree, '-p', head, '-m', message], { env: identityEnv }).trim();
}

function readGeneratedProof(git, proof) {
  if (!proof) return;
  const version = git(['show', '-s', '--format=%(trailers:key=Generated-Proof,valueonly,unfold)', proof]).trim();
  if (!version) return { source: proof, versioned: false };
  if (version !== 'v1') throw new Error(`Unknown generated-output proof format at ${proof}`);
  const [, parent, ...otherParents] = git(['rev-list', '--parents', '-1', proof]).trim().split(' ');
  if (!parent || otherParents.length) throw new Error(`Generated-output proof ${proof} must have one captured parent`);
  return { source: parent, versioned: true };
}

function isPublishedGeneratedRefresh(git, revision, proof, source) {
  const [parents, tree, message] = git(['show', '-s', '--format=%P%x00%T%x00%B', revision]).split('\0');
  return parents === source && message.trim() === ROLLING_GENERATED_COMMIT
    && tree === git(['rev-parse', `${proof}^{tree}`]).trim();
}

function publishGeneratedCurrent(git, { branch, checked, recorded, isAncestor }) {
  const checkedProof = readGeneratedProof(git, checked);
  const captured = checkedProof.source;
  const priorLocalCapture = readGeneratedProof(git, recorded)?.source;
  const verifyLocalProgress = source => {
    if (priorLocalCapture && !isAncestor(priorLocalCapture, source)) {
      throw new Error('Generated-output proof would move the local ref backwards');
    }
  };
  let published = checked;
  if (git(['remote']).split('\n').includes('origin')) {
    const originRefs = () => new Map(git(['ls-remote', '--refs', 'origin', branch, GENERATED_CURRENT_REF])
      .trim().split('\n').filter(Boolean).map(row => {
        const [hash, name] = row.split('\t');
        return [name, hash];
      }));
    const fetchIfUnknown = revision => {
      try {
        git(['cat-file', '-e', revision + '^{commit}'], { stdio: 'ignore' });
      } catch {
        git(['fetch', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', '--refmap=', 'origin', revision]);
      }
    };
    const originProof = refs => {
      const source = refs.get(branch);
      if (!source) throw new Error(`Origin does not publish ${branch}`);
      fetchIfUnknown(source);
      if (!isAncestor(captured, source)) throw new Error(`Generated-output proof capture ${captured} is outside origin ${branch}`);
      const current = refs.get(GENERATED_CURRENT_REF);
      if (!current) return;
      fetchIfUnknown(current);
      const previousProof = readGeneratedProof(git, current);
      const previousCapture = previousProof.source;
      if (!isAncestor(previousCapture, source)) throw new Error(`Previous generated-output proof capture ${previousCapture} is outside origin ${branch}`);
      if (captured === previousCapture && checkedProof.versioned && !previousProof.versioned) return;
      if (isAncestor(captured, previousCapture)) return current;
      if (!isAncestor(previousCapture, captured)) throw new Error('Generated-output proof would move the origin ref backwards');
    };
    const refs = originRefs();
    published = originProof(refs);
    if (!published) {
      verifyLocalProgress(captured);
      const previous = refs.get(GENERATED_CURRENT_REF);
      const lease = previous && !isAncestor(previous, checked) ? [`--force-with-lease=${GENERATED_CURRENT_REF}:${previous}`] : [];
      try {
        git(['push', '--no-follow-tags', '--recurse-submodules=no', ...lease, 'origin', `${checked}:${GENERATED_CURRENT_REF}`]);
        published = checked;
      } catch (error) {
        // A newer capture or a lost transport acknowledgement can win the push.
        published = originProof(originRefs());
        if (!published) throw error;
      }
    }
  } else if (!isAncestor(captured, git(['rev-parse', branch]).trim())) {
    throw new Error(`Generated-output proof capture ${captured} is outside ${branch}`);
  }
  verifyLocalProgress(readGeneratedProof(git, published).source);
  if (recorded !== published) git(['update-ref', '-m', 'rolling generated-output proof', GENERATED_CURRENT_REF,
    published, recorded || '0'.repeat(published.length)]);
  return published;
}

export async function rollingGenerated(repo, { env = process.env, post, log = console.error,
  toolingChanged = () => false, handOver = () => {} } = {}) {
  const git = gitAt(repo);
  const ref = 'refs/heads/v0.3';
  if (git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim() !== ref) return 0;
  const state = commitPackageTypecheckStateDir(repo, env);
  const head = () => git(['rev-parse', ref]).trim();
  const checkpoint = rollingHeadPath(state, 'generated-outputs');
  const recordedHead = publishProof => publishProof
    ? git(['for-each-ref', '--format=%(objectname)', GENERATED_CURRENT_REF]).trim()
    : existsSync(checkpoint) ? readFileSync(checkpoint, 'utf8').trim() : '';
  const isAncestor = (base, tip) => base === tip || spawnSync('git', ['merge-base', '--is-ancestor', base, tip],
    { cwd: repo, env: gitEnv(), stdio: 'ignore' }).status === 0;
  const pathsBetween = (base, tip) => nulList(git(['diff', '--no-renames', '--name-only', '-z', base, tip]));
  const ledger = join(state, 'verdicts.log');
  const lastGeneratedVerdict = () => existsSync(ledger)
    ? readFileSync(ledger, 'utf8').split('\n').findLast(line => / ROLLING-GENERATED-(?:RED|GREEN|LANDED|RECOVERED) /u.test(line))
    : undefined;
  const { withCommittedCommitGate } = await import('./commitGateBootstrap.mjs');
  const { reconcileExactTreeCheckout, updatePeerCheckouts } = await import('../git/commitFromPrivateIndex.mjs');
  let attempted;
  let publishedApi;
  const run = async () => {
    for (;;) {
      if (toolingChanged()) return 0;
      const revision = attempted = head();
      const { publishFirst, detachedProof } = await withCommittedCommitGate({ repo, ref }, gate => ({
        publishFirst: gate.supportsPublishFirstGeneratedOutputs === true,
        detachedProof: typeof gate.validateRollingGeneratedProof === 'function',
      }));
      const recorded = recordedHead(publishFirst);
      const recordedProof = publishFirst ? readGeneratedProof(git, recorded) : undefined;
      const recordedSource = recordedProof?.source ?? recorded;
      if (recordedSource && (revision !== recordedSource && isAncestor(revision, recordedSource)
        || (!detachedProof || recordedProof?.versioned) && revision === recordedSource
        || recordedProof?.versioned && isPublishedGeneratedRefresh(git, revision, recorded, recordedSource))) return 0;
      let unresolvedImportsFrom = / importsFrom=([a-f0-9]+) /u.exec(lastGeneratedVerdict() ?? '')?.[1];
      let hasBaseline;
      const refusedInputs = new Set();
      let firstNotice;
      const importBaseline = () => unresolvedImportsFrom ? ` importsFrom=${unresolvedImportsFrom}` : '';
      const reportRefusal = async error => {
        const diagnostic = redactFailureDiagnostic(error.message, env).replace(/\s+/gu, ' ').trim();
        const detail = diagnostic.slice(0, 1000);
        const failure = createHash('sha256').update(diagnostic).digest('hex');
        const summary = `ROLLING-GENERATED-RED head=${revision} failure=${failure}`;
        log(`[rolling-generated] ${summary}${importBaseline()} ${detail}`);
        // A failed board write is not a delivery. Retry on the next ordinary pass.
        let delivered = lastGeneratedVerdict()?.includes(` failure=${failure} notified `);
        if (!delivered) {
          try {
            const window = hasBaseline && refusedInputs.size && !unresolvedImportsFrom
              ? commitLanesSince(git, recordedSource, revision, refusedInputs).filter(({ commit, lane }) =>
                lane !== 'P03-COMMIT-CHECKS' || !recordedProof?.versioned
                || !isPublishedGeneratedRefresh(git, commit, recorded, recordedSource)) : [];
            const lanes = new Set(window.map(({ lane }) => lane));
            const commits = window.map(({ commit, lane }) => `- ${commit.slice(0, 12)} ${lane ?? 'no unique lane'}`);
            await postRollingVerdict({ repo, git, head: revision, kind: 'Rolling generated outputs', status: 'RED',
              priority: 'URGENT', rows: [failure],
              lane: lanes.size === 1 && !lanes.has('P03-COMMIT-CHECKS') ? [...lanes][0] : undefined,
              subject: `Rolling generated outputs RED at ${revision.slice(0, 11)}`,
              body: [detail, '', ...(commits.length ? ['Changes to generator inputs since the last successful check', ...commits]
                : ['The failing input is unconfirmed. Please route this failure.']), '', 'Lane: P03-COMMIT-CHECKS'].join('\n'), post });
            delivered = true;
          } catch (postError) {
            log(`[rolling-generated] board post failed: ${postError.message}`);
          }
        }
        return { summary, delivered, detail };
      };
      const onWriterRefusal = error => firstNotice ??= reportRefusal(error);
      try {
        hasBaseline = recordedSource && isAncestor(recordedSource, revision);
        // Compare with the last proven output bytes as well as authored inputs.
        // A prior proof may still have outputs to repair on v0.3.
        const base = hasBaseline ? recorded : EMPTY_TREE;
        const paths = pathsBetween(base, revision);
        const sourceTree = git(['rev-parse', `${revision}^{tree}`]).trim();
        let tree = sourceTree;
        const failures = [];
        const generatedImportFindings = [];
        const inputs = new Set();
        const recordInputs = paths => paths.forEach(path => inputs.add(path));
        const onFailure = error => {
          if (error?.code === COMMIT_GATE_DISK_LOW) throw error;
          failures.push(error.message);
          return onWriterRefusal(error);
        };
        const renderOptions = { repo, env, base, onFailure, onWriterRefusal, recordInputs, publishFirst, skipApi: revision === publishedApi,
          recordRefusedInputs: paths => paths.forEach(path => refusedInputs.add(path)),
          onIsolation: error => log(`[rolling-generated] isolating output families: ${redactFailureDiagnostic(error.message, env)}`),
        };
        const applyOutputs = (tree, outputs) => treeWithGeneratedOutputs(git, tree, outputs, publishFirst);
        let phaseStarted = performance.now();
        const reportPhase = phase => {
          log(`[rolling-generated] phase head=${revision.slice(0, 11)} ${phase}=${((performance.now() - phaseStarted) / 1000).toFixed(1)}s`);
          phaseStarted = performance.now();
        };
        if (publishFirst) tree = await renderRollingRuntimeGeneratedOutputs({ ...renderOptions, tree, paths, applyOutputs });
        reportPhase('runtime');
        const runtimeChanged = tree !== sourceTree;
        const producerPaths = runtimeChanged ? [...new Set([...paths, ...pathsBetween(sourceTree, tree)])] : paths;
        const sdk = await renderRollingGeneratedOutputs({ ...renderOptions, catalogOnly: false, tree, paths: producerPaths });
        tree = applyOutputs(tree, sdk);
        reportPhase('sdk');
        let parent = revision;
        if (!detachedProof && tree !== sourceTree && sdk?.some(([path]) => path === SDK_API_CENSUS) && !failures.length) {
          const current = head();
          if (current !== revision && pathsBetween(sourceTree, tree).every(path => path === SDK_API_CENSUS)
            && !rollingApiInputsChanged(repo, sourceTree, pathsBetween(revision, current))) {
            // Carry the census before rendering the catalog. That writer must
            // read the new keyboard and manifest inputs, even with pending edits.
            parent = current;
            tree = applyOutputs(current, sdk.filter(([path]) => path === SDK_API_CENSUS));
          }
        }
        const catalogPaths = parent !== revision || tree !== sourceTree
          ? [...new Set([...producerPaths, ...pathsBetween(sourceTree, tree)])] : producerPaths;
        const catalog = await renderRollingGeneratedOutputs({ ...renderOptions, catalogOnly: true, tree, paths: catalogPaths });
        const renderedTree = applyOutputs(tree, catalog);
        reportPhase('catalog');
        const parentTree = parent === revision ? sourceTree : git(['rev-parse', `${parent}^{tree}`]).trim();
        const outputChanged = renderedTree !== parentTree;
        let proven;
        let landed;
        let checked = revision;
        const checkPriorImports = async tree => {
          if (!unresolvedImportsFrom) return;
          const { commitLocalImportClosure } = await import('./commitProducerClosure.mjs');
          generatedImportFindings.push(...commitLocalImportClosure({ repo, base: unresolvedImportsFrom, tree, checkUncommitted: false }).findings);
        };
        const complete = detachedProof && !failures.length;
        const refusalError = (gate, result) => {
          if (result.gate?.check === 'local import closure') {
            for (const path of inputs) refusedInputs.add(path);
          }
          return new Error(result.gate?.verdict === 'incomplete'
            ? gate.formatCommitGateIncomplete(result.gate) : gate.formatCommitGateRefusal(result.gate));
        };
        let proofCandidate;
        if (complete) {
          proofCandidate = generatedFollowupCommit(git, revision, renderedTree, true);
          let gate;
          const result = await withCommittedCommitGate({ repo, ref }, (loaded, verifyTooling) => {
            gate = loaded;
            return loaded.validateRollingGeneratedProof?.({ repo, candidate: proofCandidate, ref, verifyTooling, rollingGeneratedInputs: [...inputs] });
          });
          if (!result) return 0;
          if (result.gate?.verdict !== 'pass') {
            if (result.gate?.check === 'local import closure' && hasBaseline) {
              for (const path of pathsBetween(recordedSource, revision)) refusedInputs.add(path);
            }
            throw refusalError(gate, result);
          }
          proven = publishGeneratedCurrent(git, { branch: ref, checked: proofCandidate, recorded, isAncestor });
          reportPhase('proof');
        }
        if (outputChanged && (!proven || proven === proofCandidate)) {
          // Inputs usually move during a render. The proof is already published, so v0.3 can take these newer copies
          // on its current tree. Building there leaves only the landing itself exposed to another input change.
          const current = proven ? head() : revision;
          const moved = pathsBetween(revision, current);
          // Attributes can change what a generator reads without naming an input. Leave those copies to the next render.
          const candidate = current === revision || moved.some(path => /(?:^|\/)\.gitattributes$/u.test(path))
            ? generatedFollowupCommit(git, parent, renderedTree)
            : generatedFollowupCommit(git, current, rebaseGeneratedOutputs(git, { source: sourceTree, rendered: renderedTree, current, moved }));
          let gate;
          let result;
          try {
            result = await withCommittedCommitGate({ repo, ref }, (loaded, verifyTooling, publication) => {
              gate = loaded;
              if (!loaded.supportsRollingGeneratedOutputs || (publishFirst && !loaded.supportsPublishFirstGeneratedOutputs)) return;
              return loaded.finalizeFrozenCommit({
                repo, candidate, ref, verifyTooling, publication, rollingGeneratedOutputs: true, rollingGeneratedInputs: [...inputs],
                provenGeneratedOutputs: Boolean(proven),
                label: 'rolling-generated',
              });
            });
          } catch (error) {
            if (!proven) throw error;
            log(`[rolling-generated] v0.3 refresh after proof ${proven}: ${redactFailureDiagnostic(error.message, env)}`);
          }
          if (!proven && !result) return 0; // A pre-cutover gate does not recognize this writer.
          if (result && !result.commit) {
            if (!proven && head() !== revision && result.gate?.check === 'stale_base') continue;
            if (!proven) throw refusalError(gate, result);
            log(`[rolling-generated] v0.3 refresh after proof ${proven}: ${redactFailureDiagnostic(refusalError(gate, result).message, env)}`);
          }
          landed = result?.commit;
          reportPhase('refresh');
          if (result?.head === revision) attempted = landed;
          generatedImportFindings.push(...(result?.importFindings ?? []));
        }
        if (landed) {
          // A partial publication of our own outputs is not a new source revision.
          if (parent !== revision) {
            publishedApi = landed;
            checked = publishFirst ? undefined : revision;
          } else checked = landed;
          try {
            await reconcileExactTreeCheckout({ repo, commit: landed, rollingGeneratedOutputs: true });
            updatePeerCheckouts(repo);
          } catch (error) {
            log('WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT ' + landed + ': ' + error.message);
          }
        }
        if (!detachedProof) await checkPriorImports(landed ?? revision);
        unresolvedImportsFrom = generatedImportFindings.length ? unresolvedImportsFrom ?? revision : undefined;
        if (failures.length || generatedImportFindings.length) {
          if (landed) appendFileSync(ledger, `${new Date().toISOString()} ROLLING-GENERATED-PARTIAL head=${revision} commit=${landed}\n`);
          throw new Error([...new Set([...generatedImportFindings, ...failures])].join('\n'));
        }
        if (checked && !detachedProof) {
          if (publishFirst) publishGeneratedCurrent(git, { branch: ref, checked, recorded, isAncestor });
          else {
            writeFileSync(`${checkpoint}.tmp`, checked);
            renameSync(`${checkpoint}.tmp`, checkpoint);
          }
        }
        const status = landed ? `LANDED head=${revision} commit=${landed}` : `GREEN head=${revision}`;
        if (runtimeChanged || sdk || catalog) appendFileSync(ledger, `${new Date().toISOString()} ROLLING-GENERATED-${status}\n`);
        else if (lastGeneratedVerdict()?.includes(' ROLLING-GENERATED-RED ')) {
          appendFileSync(ledger, `${new Date().toISOString()} ROLLING-GENERATED-RECOVERED head=${revision}\n`);
        }
      } catch (error) {
        const diagnostic = redactFailureDiagnostic(error.message, env).replace(/\s+/gu, ' ').trim();
        if (error?.code === COMMIT_GATE_DISK_LOW) {
          const line = `ROLLING-GENERATED-NOT-RUN head=${revision} ${diagnostic}`;
          log(`[rolling-generated] ${line}`);
          appendFileSync(ledger, `${new Date().toISOString()} ${line}\n`);
          await waitForCommitGateDisk(env, error.path);
          continue;
        }
        const { summary, delivered, detail } = await (firstNotice ?? reportRefusal(error));
        if (firstNotice) log(`[rolling-generated] unfinished head=${revision} ${diagnostic}`);
        appendFileSync(ledger, `${new Date().toISOString()} ${summary}${delivered ? ' notified' : ''}${importBaseline()} ${detail}\n`);
        return COMMIT_GATE_EXIT.unavailable;
      }
    }
  };
  for (;;) {
    attempted = undefined;
    const status = await withRollingLane(state, 'rolling-generated', run);
    // Commits can land without a pause for hours. The successor starts once the lock is free.
    if (toolingChanged()) {
      handOver();
      return status;
    }
    // A correction can land while its kick still sees the failed writer's lock.
    if (!attempted || attempted === head()) return status;
  }
}

const changedTestDiff = ['diff-tree', '--root', '-r', '-z', '--name-only', '--diff-filter=AMRT'];
const testPaths = output => nulList(output).filter(path => TEST_FILE_RE.test(path));

function changedTestFiles(git, commit, base) {
  return testPaths(git([...changedTestDiff, '--no-commit-id', ...(base ? [base] : ['--first-parent', '-m']), commit]));
}

function changedTestHistory(git, base, head) {
  const input = git(['rev-list', '--first-parent', `${base}..${head}`]);
  const output = git([...changedTestDiff, '--first-parent', '-m', '--stdin', '--pretty=format:%H'], { input });
  const touched = [];
  // With -z, each path ends in NUL and format: separates records with another NUL.
  // Only the first newline separates the hash from paths, which can contain newlines.
  for (const record of output.split('\0\0')) {
    if (!record) continue;
    const separator = record.indexOf('\n');
    const commit = record.slice(0, separator);
    const files = testPaths(record.slice(separator + 1));
    if (!files.length) continue;
    // -m can emit several consecutive parent diffs for a single merge.
    if (touched.at(-1)?.commit === commit) touched.at(-1).files.push(...files);
    else touched.push({ commit, files });
  }
  return touched;
}

async function probeChangedTests(git, dispatch, commit, files, controller) {
  const tree = git(['rev-parse', `${commit}^{tree}`]).trim();
  const run = await dispatch([tree], { label: `changed tests ${commit}`,
    toolingTree: controller === commit ? tree : git(['rev-parse', `${controller}^{tree}`]).trim(),
    unavailable: (code, worker) => ({ status: 75, failure: { code }, worker }),
    args: ['--worker-changed-tests', `--tree=${tree}`], request: files,
    // A worker exit without rows is incomplete, not evidence that moving the same test will help.
    retry: result => [COMMIT_GATE_DISK_LOW, 'worker-unreachable', 'HSTACK_MEMORY_BUSY', 'HSTACK_CPU_BUSY',
      'HSTACK_WORKSPACE_RESOURCE_BUSY', 'HSTACK_ADMISSION_UNAVAILABLE', 'HSTACK_DISK_UNAVAILABLE'].includes(result.refusal?.code) });
  const worker = run.worker ?? 'none eligible';
  const notRun = (code, detail) =>
    Object.assign(new Error(`Worker ${inlineCode(worker)}: not run. ${detail}`), { code, worker });
  if (run.refusal) throw notRun(run.refusal.code, run.refusal.detail);
  const envelope = run.stdout?.split('\n').find(line => line.startsWith(CHANGED_TESTS_RESULT));
  let results;
  try {
    results = run.status === 0 && envelope ? JSON.parse(envelope.slice(CHANGED_TESTS_RESULT.length)) : null;
  } catch {
    throw notRun('worker-invalid-rows', 'Invalid changed-tests result.');
  }
  if (results?.tree !== tree || !Array.isArray(results.rows)
    || !isDeepStrictEqual(results.rows.map(row => row.file).sort(), [...files].sort())
    || !results.rows.every(row => ['pass', 'fail', 'unavailable'].includes(row.status))) {
    const reason = run.failure?.code ?? run.signal ?? run.status ?? 'unknown';
    throw notRun(String(reason), `No complete changed-tests result (${reason}).`);
  }
  return { ...results, worker: run.worker };
}

function notifyChangedTests({ repo, git, head, attribution, status, rows, context, refusal }) {
  const lane = attribution ? commitLane(git, attribution) : null;
  const author = attribution ? git(['show', '-s', '--format=%an', attribution]).trim() : '';
  postRollingVerdict({ repo, git, head, noticeRevision: attribution ?? head, kind: 'changed tests', status, lane,
    rows: refusal ? [refusal.code] : rows.map(row => [row.file, row.status]),
    subject: `Changed tests ${status} at ${head.slice(0, 11)}`,
    body: `Checked revision: ${inlineCode(head)}. ${context}${author && !lane ? ` Route to ${author}.` : ''}\n\n`
      + rows.map(row => `- ${inlineCode(row.file)} ${row.status === 'unavailable' ? 'not run' : row.status}. ${row.detail ?? ''}`).join('\n'),
  });
}

async function attributeChangedTests({ repo, git, dispatch, head, checked, touched, rows }) {
  const groups = new Map();
  for (const row of rows) {
    const commit = touched.find(candidate => candidate.files.includes(row.file))?.commit;
    const group = groups.get(commit) ?? [];
    group.push(row);
    groups.set(commit, group);
  }
  const unattributed = [];
  for (const [commit, group] of groups) {
    // Historical probes share the current worker and checkpoint. Finish any
    // admitted probe, but don't start another while a newer revision waits.
    if (commit && commit !== checked && (unattributed.length || head() !== checked)) {
      unattributed.push(...group);
      continue;
    }
    let confirmed = [];
    if (commit) {
      try {
        if (commit === checked) confirmed = group;
        else {
          const replay = await probeChangedTests(git, dispatch, commit, group.map(row => row.file), checked);
          confirmed = replay.rows.filter(row => row.status === 'fail');
          const unavailable = replay.rows.filter(row => row.status === 'unavailable');
          if (unavailable.length) notifyChangedTests({ repo, git, head: checked, status: 'INCOMPLETE', rows: unavailable,
            context: `Worker ${inlineCode(replay.worker)} could not verify the attribution tree for ${inlineCode(commit)}.` });
        }
      } catch (error) {
        const detail = redactFailureDiagnostic(error.message);
        console.error(`[rolling-changed-tests] could not attribute ${checked} to ${commit}: ${detail}`);
        notifyChangedTests({ repo, git, head: checked, rows: [], status: 'INCOMPLETE', context: detail, refusal: error });
      }
    }
    if (confirmed.length) notifyChangedTests({ repo, git, head: checked, attribution: commit, status: 'RED', rows: confirmed,
      context: `The changed tests also fail on ${inlineCode(commit)}, the commit that last changed them.` });
    const unresolved = group.filter(row => !confirmed.some(result => result.file === row.file));
    if (unresolved.length) notifyChangedTests({ repo, git, head: checked, rows: unresolved,
      status: 'RED',
      context: `Checked coalesced HEAD ${inlineCode(checked)}. ${commit ? `A failure on test change ${inlineCode(commit)} could not be confirmed.` : 'No exact author attribution is available.'}` });
  }
  if (unattributed.length) notifyChangedTests({ repo, git, head: checked, rows: unattributed, status: 'RED',
    context: 'A newer revision is waiting. Historical comparisons were not run for these failures.' });
}

async function rollingChangedTests(repo, env = process.env) {
  const state = commitPackageTypecheckStateDir(repo, env);
  const { head, recorded } = rollingRevisions(repo, state);
  const git = gitAt(repo);
  const workerEnv = { ...env };
  delete workerEnv.HAPPIER_COMMIT_GATE_ARRIVED_AT;
  const dispatch = gitTreeWorker({ repo, state, env: workerEnv, log: console.error, lane: CHANGED_TESTS_LANE,
    entry: 'scripts/workspaces/commitPackageTypecheck.mjs', resourceClass: 'focused-validation' });
  let incomplete;
  for (;;) {
    let attempted;
    const status = await withRollingLane(state, CHANGED_TESTS_LANE, async () => {
      attempted = head();
      if (attempted === recorded(CHANGED_TESTS_LANE)) return 0;
      const base = rollingBase(repo, recorded(CHANGED_TESTS_LANE), attempted);
      const touched = changedTestHistory(git, base, attempted);
      const exact = touched.length === 1 ? touched[0] : undefined;
      const checked = exact?.commit ?? attempted;
      // A newer HEAD can still select the same single test commit. Keep its failure,
      // but let a newly arrived test change receive the catch-up it was promised.
      if (checked === incomplete?.checked
        && !git(['diff', '--name-only', incomplete.attempted, attempted, '--', ...GIT_WORKER_TOOL_PATHS, ':(glob)**/.gitattributes'])) return 75;
      const files = exact?.files ?? (touched.length ? changedTestFiles(git, checked, base) : []);
      if (files.length) {
        let results;
        try {
          results = await probeChangedTests(git, dispatch, checked, files, attempted);
        } catch (error) {
          incomplete = { checked, attempted };
          const detail = redactFailureDiagnostic(error.message);
          appendFileSync(join(state, 'verdicts.log'), `${new Date().toISOString()} CHANGED-TESTS-INCOMPLETE head=${checked} base=${base} ${detail}\n`);
          if (existsSync(join(repo, BOARD_PATH))) notifyChangedTests({ repo, git, head: checked, status: 'INCOMPLETE', rows: [], context: detail, refusal: error });
          return 75;
        }
        const failed = results.rows.filter(row => row.status === 'fail');
        const unavailable = results.rows.filter(row => row.status === 'unavailable');
        const record = (status, rows) => appendFileSync(join(state, 'verdicts.log'),
          `${new Date().toISOString()} CHANGED-TESTS-${status} scope=${CHANGED_TESTS_LANE} head=${checked} base=${base} tree=${results.tree} worker=${results.worker} coalesced=${touched.length > 1} ${JSON.stringify(rows)}\n`);
        if (failed.length) record('RED', failed);
        if (unavailable.length) record('INCOMPLETE', unavailable);
        if (!failed.length && !unavailable.length) record('GREEN', results.rows);
        if (existsSync(join(repo, BOARD_PATH))) {
          if (unavailable.length) notifyChangedTests({ repo, git, head: checked, status: 'INCOMPLETE', rows: unavailable,
            context: `Worker ${inlineCode(results.worker)} could not complete these tests on ${inlineCode(checked)}.` });
          if (failed.length) {
            if (exact) notifyChangedTests({ repo, git, head: checked, attribution: checked, status: 'RED', rows: failed,
              context: `Commit ${inlineCode(checked)} added or changed these tests. The worker checked its exact tree.` });
            else await attributeChangedTests({ repo, git, dispatch, head, checked, touched, rows: failed });
          }
        }
      }
      const checkpoint = rollingHeadPath(state, CHANGED_TESTS_LANE);
      writeFileSync(`${checkpoint}.tmp`, attempted);
      renameSync(`${checkpoint}.tmp`, checkpoint);
      return 0;
    });
    if (!attempted || attempted === head()) return status;
  }
}

async function rollingAttribution(repo) {
  const state = commitPackageTypecheckStateDir(repo);
  return await withRollingLane(state, 'rolling-attribution', async () => {
    const scopes = ['packages', ...ROLLING_APP_SCOPES];
    const excluded = new Map(scopes.map(scope => [scope, new Set()]));
    for (;;) {
      let attempted = false;
      for (const scope of scopes) {
        const result = await attributeRollingRange({ repo, scope, excluded: excluded.get(scope), oneProbe: true });
        if (!result) continue;
        attempted = true;
        if (!result.completed && !result.deferred) excluded.get(scope).add(pendingKey(result));
      }
      if (!attempted) return 0;
    }
  });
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

/** Files changed in the range that a file imports. Matches the path tail of each specifier. */
function changedImports({ repo, git, base, head }) {
  const stem = path => path.replace(/(?:\/index)?(?:\.d)?\.[cm]?[jt]sx?$/u, '');
  const changed = nulList(git(['diff', '--name-only', '--no-renames', '-z', base, head])).map(path => ({ path, stem: stem(path) }));
  return file => {
    const source = readBlobs(repo, [`${head}:${file}`])[0] ?? '';
    const tails = [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/gu)]
      .map(([, specifier]) => stem(specifier).replace(/^(?:\.{1,2}\/)+|^@\/|^@happier-dev\/[^/]+\/?/u, '')).filter(Boolean);
    return changed.filter(({ stem: changedStem }) => tails.some(tail => changedStem.endsWith(`/${tail}`))).map(({ path }) => path);
  };
}

/**
 * A landed caller can name a member whose implementation was left uncommitted in the shared checkout. Its runtime
 * effect is silent: an ignored option or an undefined function. Returns the uncommitted files that add the name,
 * in the same workspace or a shared package.
 */
function uncommittedImplementations({ repo, git, head, rows }) {
  const names = new Map(rows.map(row => [row, /^(?:Property|Cannot find name) .*?'(\w+)'|, (?:and|but) '(\w+)' does not exist/u.exec(row.text)?.slice(1).find(Boolean)]));
  const found = new Map();
  if (![...names.values()].some(Boolean)) return () => [];
  let file;
  for (const line of git(['diff', '--no-ext-diff', '--no-renames', '-U0', head, '--', ':(glob)**/*.ts', ':(glob)**/*.tsx']).split('\n')) {
    if (line.startsWith('+++ ')) file = line.startsWith('+++ b/') && !/\.(?:test|spec|generated)\.|testkit|^\+\+\+ b\/packages\/tests\//iu.test(line) ? line.slice(6) : undefined;
    else if (file && line.startsWith('+')) for (const [name] of line.matchAll(/\w+/gu)) found.set(name, (found.get(name) ?? new Set()).add(file));
  }
  const missingAtHead = (name, path) => !new RegExp(`\\b${name}\\b`, 'u').test(readBlobs(repo, [`${head}:${path}`])[0] ?? '');
  return row => {
    const name = names.get(row);
    const files = [...(found.get(name) ?? [])].filter(path => path !== row.file
      && (path.split('/')[1] === row.file.split('/')[1] || /^packages\/(?!plugins\/)/u.test(path)) && missingAtHead(name, path));
    // A name added in many files is a common word, not evidence.
    return files.length <= 3 ? files.map(path => ({ name, path })) : [];
  };
}

/**
 * Compare the TypeScript changed since the last completed verdict, and its direct importers, at one exact HEAD.
 * Commits that land meanwhile are covered by the next comparison, never by one of their own. The full package and
 * app sweep takes hours and still covers importers reached only through barrels.
 */
export async function rollingTypesPass({ repo, env = process.env, head, compare = commitTypeCoherenceDiagnostics,
  post = entry => postBoardEntry(repo, entry), log = console.error }) {
  const git = gitAt(repo);
  const state = commitPackageTypecheckStateDir(repo, env);
  const { recorded } = rollingRevisions(repo, state);
  // The broad report owned this comparison before it had a checkpoint of its own.
  const base = rollingBase(repo, recorded(TYPES_SCOPE) || recorded(BROAD_SCOPE), head);
  const started = Date.now();
  const append = (status, detail) => {
    const line = `ROLLING-TYPES status=${status} base=${base} head=${head} ${detail} ms=${Date.now() - started}`;
    appendFileSync(join(state, 'verdicts.log'), `${new Date().toISOString()} ${line}\n`);
    log(`[rolling-types] ${line}`);
  };
  const incomplete = reason => {
    append('INCOMPLETE', `reason=${JSON.stringify(redactFailureDiagnostic(reason, env))}`);
    try { syncRollingFreshness({ repo, state, scope: TYPES_SCOPE, checkpoint: base, head, post: (...stall) => postRollingStall(...stall, post) }); }
    catch (error) { log(`[rolling-types] freshness update failed: ${error.message}`); }
    return COMMIT_GATE_EXIT.unavailable;
  };
  log(`[rolling-types] comparing base=${base} head=${head}`);
  let result;
  try {
    // Each comparison arrives now. An inherited packet arrival would age across every later pass.
    // It waits its turn: a pass that starts later covers the same commits.
    result = await compare({ repo, base, tree: head, parts: ROLLING_TYPES_PARTS,
      env: { ...env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(started), HSTACK_EXEC_ROLLING_TYPES: '1' } });
  } catch (error) {
    return incomplete(error.message);
  }
  if (hasGlobalDiagnostic(result.fresh)) {
    return incomplete(formatRollingDiagnostic(result.fresh.find(row => row.file === '<global>')));
  }
  const findings = [...result.fresh.map(row => ({ file: row.file, row, text: formatRollingDiagnostic(row) })),
    ...result.unowned.map(file => ({ file, text: `${file}: source has no compiler project` }))];
  append(findings.length ? 'RED' : 'GREEN', `new=${findings.length} roots=${result.roots}`);
  for (const { text } of findings) log(`[rolling-types] ${head} ${text}`);
  const lastChange = paths => git(['--literal-pathspecs', 'log', '--first-parent', '--format=%H', `${base}..${head}`, '--', ...paths]).split('\n')[0];
  const imported = changedImports({ repo, git, base, head });
  const byCommit = Map.groupBy(findings, ({ file }) => {
    const sources = lastChange([file]) ? [file] : imported(file);
    return sources.length ? lastChange(sources) : '';
  });
  try {
    const uncommitted = uncommittedImplementations({ repo, git, head, rows: result.fresh });
    let undelivered;
    for (const [commit, items] of byCommit) {
      const halves = [...new Map(items.flatMap(({ row }) => row ? uncommitted(row).map(half => ({ ...half, row })) : [])
        .map(half => [`${half.name}\0${half.path}`, half])).values()];
      const lane = commit ? commitLane(git, commit) : undefined;
      const send = addressee => postRollingVerdict({ repo, git, head, kind: 'type errors', status: 'RED', noticeRevision: commit || head, lane: addressee, post,
        rows: items.map(({ text }) => text), subject: halves.length ? `Your commit calls code that is not on v0.3: ${halves[0].name}`
          : `${items.length} new type error(s) at ${head.slice(0, 11)}`,
        body: [
          `- ${lane ? `${lane}: fix forward` : `${ROLLING_NOTICE_OWNER}: route for a fix forward`}. Checked HEAD ${head}; ${base} does not have these errors.`,
          commit ? `- Last change to these files, or to what they import, in that range: ${inlineCode(commit.slice(0, 11))} (${git(['log', '-1', '--format=%an, "%s"', commit]).trim()}).`
            : '- No commit in that range changed these files, so a source they import did.',
          ...halves.slice(0, 8).map(({ name, path, row }) => `- ${inlineCode(`${row.file}:${row.line}`)} uses ${inlineCode(name)}, which exists only as an uncommitted change in ${inlineCode(path)}. Land that change too, or remove the use.`),
          ...items.slice(0, 8).map(({ text }) => `  - ${text}`),
          ...(items.length > 8 ? [`  - ${items.length - 8} more in ${inlineCode('runs/rolling.log')}`] : []),
        ].join('\n') });
      // The board sends a lane that has ended to its orchestrator. One failed post must not hold back the others.
      try { await send(lane); } catch (error) { undelivered = error; }
    }
    if (undelivered) throw undelivered;
  } catch (error) {
    // Keep the old checkpoint: an unreported error must stay in the next range.
    log(`[rolling-types] board post failed for ${head}: ${error.message}`);
    return COMMIT_GATE_EXIT.unavailable;
  }
  const checkpoint = rollingHeadPath(state, TYPES_SCOPE);
  writeFileSync(`${checkpoint}.tmp`, head);
  renameSync(`${checkpoint}.tmp`, checkpoint);
  syncRollingFreshness({ repo, state, scope: TYPES_SCOPE, checkpoint: head, head });
  return findings.length ? 10 : 0;
}

export async function rollingTypes(repo, { env = process.env, pass = rollingTypesPass } = {}) {
  const state = commitPackageTypecheckStateDir(repo, env);
  const { head, recorded } = rollingRevisions(repo, state);
  let attempted;
  const status = await withRollingLane(state, 'rolling-types', async () => {
    attempted = head();
    return attempted === recorded(TYPES_SCOPE) ? 0 : await pass({ repo, env, head: attempted });
  });
  // A new process checks the newer HEAD, so every pass runs the current tooling and dependencies.
  if (attempted && attempted !== head()) spawnRollingModes(repo, env, state, ['--rolling-types']);
  return status;
}

async function rollingReports(repo) {
  const state = commitPackageTypecheckStateDir(repo);
  const { head, recorded } = rollingRevisions(repo, state);
  let attempted;
  for (;;) {
    const status = await withRollingLane(state, 'rolling-reports', async () => {
      attempted = head();
      if (attempted !== recorded(BROAD_SCOPE)) {
        await rollingBroadReport({ repo, recorded: recorded(BROAD_SCOPE), head: attempted });
      }
      try {
        const { postCommitGateDiskAdvisory } = await import('./commitGateDiskAdvisory.mjs');
        await postCommitGateDiskAdvisory({ repo });
      } catch (error) {
        console.error(`[rolling-commit-reports] disk advisory unavailable: ${error.message}`);
      }
      return 0;
    });
    if (status !== 0 || attempted === head()) return status;
  }
}

// The scope lease serializes transitions. A new checkpoint is still part of
// the same episode until the age of the oldest unchecked commit recovers.
export function syncRollingFreshness({ repo, state, scope, checkpoint, head, now = Date.now(), post = postRollingStall }) {
  if (!checkpoint && scope === 'generated-outputs') checkpoint = rollingRevisions(repo, state).recorded('generated');
  if (!checkpoint) return;
  const range = `${rollingBase(repo, checkpoint, head)}..${head}`;
  const oldest = checkpoint === head ? 0
    : Number(gitAt(repo)(['log', '--first-parent', '--reverse', '--format=%ct', range]).split('\n')[0]);
  const remaining = oldest ? oldest * 1000 + ROLLING_STALE_MS - now : undefined;
  const stale = remaining !== undefined && remaining <= 0;
  const ledger = join(state, 'verdicts.log');
  const last = existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').findLast(line =>
    line.includes(` ROLLING-STALE scope=${scope} `) || line.includes(` ROLLING-FRESH scope=${scope} `)) : undefined;
  if (stale !== Boolean(last?.includes(' ROLLING-STALE '))) {
    appendFileSync(ledger, `${new Date(now).toISOString()} ROLLING-${stale ? 'STALE' : 'FRESH'} scope=${scope} lastJudged=${checkpoint} head=${head}\n`);
    if (stale) post(repo, head, `Rolling ${scope} verdict is stale`,
      `The oldest unchecked commit is more than two hours old. Last judged revision: ${checkpoint}.`);
  }
  return stale ? undefined : remaining;
}

// The old declaration producer emitted UNKNOWN for this explicit source drift.
function deterministicRollingFailure({ code, detail }) {
  return code === 'declaration-preparation:UNKNOWN'
    && detail?.includes('Protocol exports are stale (package.json exports or the generated Plugin UI host modules)')
    && detail.includes('packages/protocol/scripts/generate-exports.mjs:');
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

export async function rollingAppTypecheckRound({ repo, env = process.env, revision,
  post = entry => postBoardEntry(repo, entry), log = console.error, remoteForScope, pinned: prioritizeCut = false }) {
  const started = Date.now();
  const git = gitAt(repo);
  const state = commitPackageTypecheckStateDir(repo, env);
  log(`[rolling-head-typecheck] apps round starting at ${revision}`);
  const outcomes = await Promise.all(ROLLING_APP_SCOPES.map(async scope => {
    const started = Date.now();
    const result = await rollingHeadTypecheckPass({ repo, env, scope, revision, exactApp: true, attribute: false, pinned: prioritizeCut,
      remote: remoteForScope?.(scope, { pinned: prioritizeCut }), post: null, log });
    const status = !result.headTree || result.failures.length ? 'INCOMPLETE' : result.diagnostics ? 'RED' : 'CLEAN';
    return { ...result, status, ms: Date.now() - started };
  }));
  const diagnostics = outcomes.flatMap(result => [
    ...(result.reportRows ?? []), ...declarationFailureDiagnostics(result.failures),
  ]);
  const { rows, cascades, unmatched } = rollingBoardDiagnostics(diagnostics);
  const status = outcomes.some(outcome => outcome.status === 'INCOMPLETE') || (cascades && !rows.length) ? 'INCOMPLETE'
    : rows.length ? 'RED' : 'CLEAN';
  const elapsed = ms => `${(ms / 1000).toFixed(1)}s`;
  const duration = elapsed(Date.now() - started);
  const timing = outcomes.map(result => `${result.scope}=${result.status}/${elapsed(result.ms)}`).join(' ');
  const verdict = `ROLLING-APP-ROUND head=${revision} status=${status} ${timing} elapsed=${duration}`;
  const now = new Date();
  const latest = git(['rev-parse', 'HEAD']).trim();
  try {
    await postRollingVerdict({ repo, git, head: revision, kind: 'app typecheck round', status, post,
      rows: [...outcomes.map(result => [result.scope, result.status, result.failures.map(({ code }) => code)]),
        ...diagnostics.map(diagnosticLocation)],
      subject: `Rolling app checks ${status} at ${revision.slice(0, 11)}`,
      body: [
        `- Round for ${inlineCode(revision)} took ${duration}.`,
        ...outcomes.map(result => `- ${result.scope}: ${result.status} in ${elapsed(result.ms)}`
          + (result.status === 'INCOMPLETE'
            ? ` (not run to completion, ${result.failures.map(({ code }) => code).join(', ') || 'missing compiler evidence'})`
            : ` (${result.diagnostics} compiler diagnostics)`)),
        ...rows.slice(0, 8).map(row => `- ${formatRollingDiagnostic(row)}`),
        ...(cascades ? [`- ${cascades} declaration cascade row(s) omitted. ${unmatched} had no captured upstream diagnostic.`] : []),
        ...(latest === revision ? [] : [`- Next app round starts at the newest HEAD; current HEAD is ${inlineCode(latest)}.`]),
      ].join('\n') });
  } catch (error) {
    log(`[rolling-head-typecheck] app round board post failed for ${revision}: ${error.message}`);
    return false;
  }
  appendFileSync(join(state, 'verdicts.log'), `${now.toISOString()} ${verdict}\n`);
  log(`[rolling-head-typecheck] ${verdict}`);
  return true;
}

const VERIFIED_ROLLING_REF = 'refs/happier/verified/v0.3';
const ROLLING_HEAD_STALE_MS = 30 * 60 * 1000;
const ROLLING_PACKAGE_STALE_MS = 3 * 60 * 60 * 1000;

function rollingPackageProgress({ repo, state, git, lines, lastVerdict, lastJudged }) {
  const completed = new Map();
  const alerted = new Map();
  for (const line of lines) {
    const match = /^(\S+) ROLLING-PACKAGE-(COMPLETE|STALE) head=(\S+) packages=(\S+)$/u.exec(line);
    if (!match) continue;
    const [, stamp, kind, head, packages] = match;
    for (const dir of packages.split(',')) {
      if (kind === 'STALE') alerted.set(dir, head);
      else if ((completed.get(dir)?.at ?? 0) <= Date.parse(stamp)) {
        completed.set(dir, { head, at: Date.parse(stamp) });
      }
    }
  }
  // Explicit scope completion may be newer than the last all-scope verdict.
  if (lastJudged) {
    const tree = git(['rev-parse', `${lastJudged}^{tree}`]).trim();
    const at = Date.parse(lastVerdict.split(' ')[0]);
    const dirs = rollingCompilerWorkspaces(repo, tree);
    for (const dir of dirs) {
      if (completed.has(dir)) continue;
      try {
        if (lstatSync(resultCachePath(state, tree, dir)).mtimeMs <= at) completed.set(dir, { head: lastJudged, at });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  return { completed, alerted };
}

function rollingCompilerWorkspaces(repo, tree) {
  const { workspaces, typed } = commitWorkspaceCompilerInputs({ repo, base: EMPTY_TREE, tree });
  return [...typed].map(name => workspaces.get(name).root);
}

function legacyRollingBoundary(git, lines, head) {
  const history = firstParentRevisions(git, head);
  let packages;
  let apps;
  for (let index = lines.length - 1; index >= 0 && !(packages && apps); index--) {
    const line = lines[index];
    const packageHead = / ROLLING-(?:ok|RED) scope=packages base=\S+ head=(\S+) /u.exec(line)?.[1];
    const appHead = / ROLLING-APP-ROUND head=(\S+) status=(?:GREEN|RED)(?: |$)/u.exec(line)?.[1];
    if (!packages && history.has(packageHead) && !line.includes(' stalePackages=')) packages = packageHead;
    if (!apps && history.has(appHead)) apps = appHead;
  }
  // The earlier completed scope keeps all outstanding commits in the initial
  // attribution range. Neither legacy checkpoint establishes an all-green tree.
  if (!packages || !apps) return packages ?? apps;
  return history.get(packages) > history.get(apps) ? packages : apps;
}

function rollingCompilerScopes(repo, git, baseline, tree) {
  const sharedInputsChanged = baseline && nulList(git(['diff', '--name-only', '-z', baseline, tree])).some(path =>
    /^(?:pnpm-(?:lock|workspace)\.yaml$|package\.json$|\.npmrc$|tsconfig[^/]*\.json$|patches\/|\.github\/feature-policy\/|scripts\/workspaces\/)/u.test(path));
  const { packages, apps } = compilerSelection({ repo, base: !baseline || sharedInputsChanged ? EMPTY_TREE : baseline, tree });
  return new Map([
    ['packages', packages],
    ...apps.map(scope => [scope, [scope]]),
  ]);
}

function rollingBatchComparison({ repo, state, env, revision, verified, baseline, log, remoteForScope, activeWorkers }) {
  const git = gitAt(repo);
  const tree = git(['rev-parse', `${revision}^{tree}`]).trim();
  const baselineTree = baseline === EMPTY_TREE ? EMPTY_TREE : git(['rev-parse', `${baseline}^{tree}`]).trim();
  const scopes = rollingCompilerScopes(repo, git, verified, tree);
  let files;
  let lockfile;
  const judgeScope = async (scope, dirs, onCurrent, afterHistory) => {
    const override = remoteForScope?.(scope);
    // The CLI check names the errors that stop CLI builds. Priority jobs start in order of arrival,
    // so it never passes a CLI build that already waits.
    const remote = override ?? workerTreeRows({ repo, state, env, log, scope, activeWorkers, queueFirst: scope === 'apps/cli' });
    const { rowsAt } = treeTypechecker({ repo, state, env, log, remote });
    let rows;
    try {
      rows = await rowsAt(tree, dirs, 'head');
    } catch (error) {
      log(`[rolling-head-typecheck] ${scope} worker failed at ${revision}: ${error.message}`);
      onCurrent([]);
      await afterHistory();
      return { scope, red: [], failures: [`${scope}: worker-execution-failed`] };
    }
    const red = [];
    const failures = [];
    const mismatches = new Set();
    const dependencies = [];
    const accepted = [];
    for (const dir of dirs) {
      const diagnostics = rows.get(dir);
      const detail = rows.failureDetails?.get(dir);
      const declarationDiagnostics = declarationFailureDiagnostics([{ detail }]);
      const cited = [...(diagnostics ?? []), ...declarationDiagnostics].filter(row => row.file !== '<global>');
      if (cited.length) files ??= new Set(nulList(git(['ls-tree', '-r', '-z', '--name-only', tree])));
      const offTree = cited.filter(row => !files.has(row.file));
      const absent = offTree.filter(row => !installedDependencyPath(row.file));
      if (absent.length) {
        for (const { file } of absent) mismatches.add(file);
        // Discard rejected ordinary rows so the same SHA can be checked again.
        if (diagnostics) rmSync(resultCachePath(state, tree, dir, env), { force: true });
        continue;
      }
      if (offTree.length) {
        lockfile ??= git(['rev-parse', `${tree}:pnpm-lock.yaml`]).trim();
        if (offTree.some(row => row.installedLockfile !== lockfile)) {
          if (diagnostics) rmSync(resultCachePath(state, tree, dir, env), { force: true });
          failures.push(`${dir}: installed-lockfile-mismatch (expected pnpm-lock.yaml ${lockfile})`);
          continue;
        }
        const report = `${dir}: ${offTree.length} installed dependency diagnostic(s), pnpm-lock.yaml ${lockfile} (${formatRollingDiagnostic(offTree[0])})`;
        dependencies.push(report);
        log(`[rolling-head-typecheck] ${revision} ${report}`);
      }
      if (!diagnostics || hasGlobalDiagnostic(diagnostics)) {
        const code = rows.failures?.get(dir) ?? (diagnostics ? 'compiler-global-diagnostic' : 'compiler-incomplete');
        const first = declarationDiagnostics.find(row => files?.has(row.file));
        failures.push(`${dir}: ${code}${first ? ` (${formatRollingDiagnostic(first)})` : ''}`);
      } else {
        accepted.push({ dir, diagnostics });
        if (diagnostics.length) {
          red.push(dir);
          const first = diagnostics.find(row => files?.has(row.file));
          if (first) log(`[rolling-head-typecheck] ${revision} ${dir} ${diagnostics.length} diagnostic(s): ${formatRollingDiagnostic(first)}`);
        }
      }
    }
    onCurrent(accepted);
    await afterHistory();
    if (red.length && baselineTree !== EMPTY_TREE) {
      let baselineRows;
      try {
        // Historical comparisons share the attribution worktree and leave the
        // rolling head worktree and its priority available to a newer tip.
        const history = override ?? workerTreeRows({ repo, state, env, log, scope,
          lane: ATTRIBUTION_LANE, verifyInstalledLockfile: true });
        const { rowsAt: historicalRowsAt } = treeTypechecker({ repo, state, env, log, remote: history });
        baselineRows = await historicalRowsAt(baselineTree, red, 'base');
      } catch (error) {
        log(`[rolling-head-typecheck] ${scope} baseline worker failed at ${baseline}: ${error.message}`);
        return { scope, red: [], failures: [...failures, `${scope}: baseline-worker-execution-failed`], mismatches, dependencies };
      }
      const baselineFiles = new Set(nulList(git(['ls-tree', '-r', '-z', '--name-only', baselineTree])));
      let baselineLockfile;
      for (const dir of red) {
        const invalid = baselineRows.get(dir)?.some(row => {
          if (baselineFiles.has(row.file)) return false;
          if (!installedDependencyPath(row.file)) return true;
          baselineLockfile ??= git(['rev-parse', `${baselineTree}:pnpm-lock.yaml`]).trim();
          return row.installedLockfile !== baselineLockfile;
        });
        if (invalid) baselineRows.delete(dir);
      }
      const { fresh, unavailable } = freshBetween(git, baselineTree, tree, red, baselineRows, rows);
      const compared = new Map(red.map(dir => [dir, []]));
      for (const dir of unavailable) {
        failures.push(`${dir}: baseline-compiler-incomplete`);
        compared.delete(dir);
      }
      for (const { dir, row } of fresh) compared.get(dir).push(row);
      return { scope, red: red.filter(dir => compared.get(dir)?.length), failures, mismatches, dependencies, compared };
    }
    return { scope, red, failures, mismatches, dependencies };
  };
  return { revision, baseline, scopes, judgeScope };
}

function lastCompletedPackage(lines, dir, revision) {
  for (const line of lines.toReversed()) {
    const match = / ROLLING-PACKAGE-COMPLETE head=(\S+) packages=(\S+)$/u.exec(line);
    if (match && match[1] !== revision && match[2].split(',').includes(dir)) return match[1];
  }
}

const BOARD_CAUSES = 9;

/** The board gets the causes and their lanes. The full list goes to a file. */
function rollingCauseReport({ repo, git, scope, base, revision, items }) {
  const { rows, cascades } = rollingBoardDiagnostics(items.map(({ row }) => row));
  const causes = groupDiagnosticCauses(rows);
  const file = `.project/tmp/rolling-types/${scope.replaceAll('/', '-')}-${revision.slice(0, 11)}.md`;
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), [`# New type errors in ${scope} at ${revision}`, '', `Compared with ${base}.`, '',
    ...causes.flatMap(cause => [`## ${cause.rows.length} × ${cause.label}`, '', ...cause.rows.map(row => `- ${formatRollingDiagnostic(row)}`), ''])].join('\n'));
  const byLane = Map.groupBy(causes.slice(0, BOARD_CAUSES).map(cause => {
    const files = [...new Set(cause.rows.map(row => row.file))];
    const commit = git(['--literal-pathspecs', 'log', '-1', '--first-parent', '--format=%H', `${base}..${revision}`, '--', ...files]).trim();
    const lane = commit ? commitLane(git, commit) : undefined;
    const source = !commit ? 'none of these files changed, so a type they use did'
      : `last change ${inlineCode(commit.slice(0, 11))}${lane ? ` (${lane})` : ''}`;
    return { lane, line: `- **${cause.rows.length}** in ${files.length} file(s): ${cause.label.replace(/\s+/gu, ' ')} First at ${inlineCode(formatRollingDiagnostic({ ...cause.rows[0], text: '' }).trim())}; ${source}.` };
  }), ({ lane }) => lane);
  return { file, notices: [...byLane].map(([lane, own]) => ({ lane, body: [
    `Exact revision: ${revision}. Compared with ${base}. ${rows.length} new error(s) from ${causes.length} cause(s).${cascades ? ` ${cascades} declaration cascade row(s) not counted.` : ''}`,
    ...own.map(({ line }) => line),
    `- ${causes.length > own.length ? `The other ${causes.length - own.length} cause(s) and the full list` : 'Full list'}: ${inlineCode(file)}`,
  ].join('\n') })) };
}

const ROLLING_NOW_FILE = '.project/tmp/P03-ASSESS-1223/NOW.md';
const ROLLING_NOW_LINE = '- **Full type check overdue** (this line writes and removes itself): ';

/** Leads read NOW.md, so an unfinished check is named there until it finishes. */
function writeRollingNowLine(repo, text) {
  const path = join(repo, ROLLING_NOW_FILE);
  if (!existsSync(path)) return;
  const current = readFileSync(path, 'utf8');
  const kept = current.split('\n').filter(line => !line.startsWith(ROLLING_NOW_LINE)).join('\n');
  const next = text ? `${kept.trimEnd()}\n${ROLLING_NOW_LINE}${text}\n` : kept;
  if (next === current) return;
  const temporary = `${path}.${process.pid}`;
  writeFileSync(temporary, next);
  renameSync(temporary, path);
}

/** Publish each exact batch from its own evidence while free scopes follow newer HEAD. */
export async function runRollingHeadBatches({ repo, env = process.env, log = console.error,
  post = entry => postBoardEntry(repo, entry), remoteForScope, kickAttribution = () => {},
  follow = false, now = Date.now, toolingChanged = () => false, handOver = () => {} }) {
  const git = gitAt(repo);
  const state = commitPackageTypecheckStateDir(repo, env);
  const head = () => git(['rev-parse', 'HEAD']).trim();
  const ledger = join(state, 'verdicts.log');
  const readLedger = () => existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n') : [];
  const append = line => appendFileSync(ledger, `${new Date(now()).toISOString()} ${line}\n`);
  const announce = (kind, subject, body, lane, revision = head()) => {
    try {
      // Several lanes can get a post with one subject. The key keeps them apart.
      postRollingVerdict({ repo, git, head: revision, kind: lane ? `${subject} → ${lane}` : subject, status: kind, rows: [], subject, body,
        sender: 'ROLLING-VERIFIER-1208', priority: kind, lane, now, post });
      return true;
    } catch (error) {
      log(`[rolling-head-typecheck] board post failed: ${error.message}`);
      return false;
    }
  };
  const waitForNextHead = revision => followRollingRef(repo, head, revision, async ({ signal }) => {
    await once(signal, 'abort');
    signal.throwIfAborted();
  });
  let attempted;
  for (;;) {
    const scopeTurns = new Map();
    const settled = () => Promise.allSettled([...scopeTurns.values()].map(turn => turn.result));
    const runBatches = async () => {
      if (activeRollingScope(state)) {
        log('[rolling-head-typecheck] rolling did not start: a legacy rolling scope is still active');
        return COMMIT_GATE_EXIT.unavailable;
      }
      const activeWorkers = new Map();
      let onAccepted;
      const sameTurn = (turn, { revision, baseline }, dirs) =>
        turn?.revision === revision && turn.baseline === baseline && isDeepStrictEqual(turn.dirs, dirs);
      const runScope = (comparison, scope, dirs, currentFinished) => {
        const { revision, baseline } = comparison;
        const previous = scopeTurns.get(scope);
        if (sameTurn(previous, comparison, dirs)) return previous.result;
        const reported = previous?.reported ?? new Map();
        const current = Promise.withResolvers();
        const turn = { revision, baseline, dirs, active: true, reported, current: current.promise };
        const releaseCurrent = () => {
          if (!turn.active) return;
          turn.active = false;
          current.resolve();
          queueMicrotask(currentFinished);
        };
        // Apply each scope's historical results in observation order. Reading
        // current rows does not depend on that history, and a second comparison
        // can reuse baseline rows from the one already in flight.
        const afterHistory = () => previous && Promise.allSettled([previous.result]);
        const judge = async () => {
          const clean = [];
          const verdict = await comparison.judgeScope(scope, dirs, accepted => {
            for (const { dir, diagnostics } of accepted) if (!diagnostics.length) clean.push(dir);
            onAccepted(revision, scope, accepted);
            releaseCurrent();
          }, afterHistory);
          // Only complete comparisons change a workspace's report history.
          // An unavailable sibling can leave different prior revisions in one scope.
          for (const dir of reported.keys()) if (!dirs.includes(dir)) reported.delete(dir);
          for (const dir of clean) reported.delete(dir);
          if (verdict.compared) {
            // A restarted follower continues from the last completed check. Comparing with the green
            // baseline again would report every error since then as new.
            if (!previous) {
              const { rowsAtMany } = treeTypechecker({ repo, state, env, log });
              for (const dir of verdict.red) {
                const prior = lastCompletedPackage(readLedger(), dir, revision);
                if (!prior) continue;
                const [cached] = await rowsAtMany([{ treeId: git(['rev-parse', `${prior}^{tree}`]).trim(), packages: [dir], side: 'previous' }], { cachedOnly: true });
                if (cached.get(dir)) reported.set(dir, { revision: prior, rows: cached.get(dir) });
              }
            }
            // Without a finished check, everything since an old green revision would look new. The first
            // result is then the starting point: counted and listed, and nobody is asked to act on it.
            const age = revision => Number(git(['log', '-1', '--format=%ct', revision])) * 1000;
            const starting = baseline !== EMPTY_TREE && age(revision) - age(baseline) > ROLLING_PACKAGE_STALE_MS
              ? verdict.red.filter(dir => !reported.has(dir)) : [];
            if (starting.length) {
              const items = starting.flatMap(dir => verdict.compared.get(dir).map(row => ({ dir, row })));
              const { file } = rollingCauseReport({ repo, git, scope, revision, base: baseline, items });
              announce('CLAIM', `First finished ${scope} check at ${revision.slice(0, 11)}: ${items.length} error(s) as the starting point`,
                `Exact revision: ${revision}. There is no earlier finished check, so none of these count as new. Later posts name only what is added from here.\n- Errors since ${baseline}: ${inlineCode(file)}`,
                `${ROLLING_NOTICE_OWNER} (info)`, revision);
              for (const dir of starting) reported.set(dir, { revision, rows: verdict.compared.get(dir) });
            }
            const newRows = [];
            for (const [prior, packages] of Map.groupBy(verdict.red, dir => reported.get(dir)?.revision)) {
              if (!prior) {
                for (const dir of packages) for (const row of verdict.compared.get(dir)) newRows.push({ dir, row });
                continue;
              }
              const before = new Map(packages.map(dir => [dir, reported.get(dir).rows]));
              const { fresh } = freshBetween(git, prior, revision, packages, before, verdict.compared);
              for (const item of fresh) newRows.push(item);
            }
            const priors = new Set(verdict.red.map(dir => reported.get(dir)?.revision ?? baseline));
            // The board sends a lane that has ended to its orchestrator.
            const announceCauses = () => rollingCauseReport({ repo, git, scope, revision,
              base: priors.size === 1 ? [...priors][0] : baseline, items: newRows }).notices
              .map(({ lane, body }) => announce('CLAIM', `Rolling new diagnostics for ${scope} at ${revision.slice(0, 11)}`, body, lane, revision))
              .every(Boolean);
            if (!newRows.length || announceCauses()) {
              for (const [dir, rows] of verdict.compared) {
                if (rows.length) reported.set(dir, { revision, rows });
                else reported.delete(dir);
              }
            }
          }
          return { ...verdict, clean };
        };
        turn.result = judge().finally(async () => {
          releaseCurrent();
          await afterHistory();
        });
        scopeTurns.set(scope, turn);
        return turn.result;
      };
      for (;;) {
        // New tooling waits for the checks already running. Free scopes keep following HEAD until
        // then: a packages check once held the hand-over for eight hours without one CLI check.
        if (follow && toolingChanged() && ![...scopeTurns.values()].some(turn => turn.active)) return rollingToolingChanged;
        attempted = head();
        const revision = attempted;
        const lines = readLedger();
        const lastVerdict = lines.findLast(line => / ROLLING-HEAD status=(?:GREEN|RED) /u.test(line));
        const lastJudged = lastVerdict?.match(/ head=([a-f0-9]+)/u)?.[1];
        const verified = git(['for-each-ref', '--format=%(objectname)', VERIFIED_ROLLING_REF]).trim();
        const firstAttempt = lines.find(line => line.includes(' ROLLING-HEAD-START '));
        const monitoringSince = Date.parse(firstAttempt?.split(' ')[0]) || now();
        const batchDeadline = (lastVerdict ? Date.parse(lastVerdict.split(' ')[0]) : monitoringSince) + ROLLING_HEAD_STALE_MS;
        const batchStaleKey = `ROLLING-HEAD-STALE lastJudged=${lastJudged ?? '-'}`;
        let batchPending = lastJudged !== revision && !lines.some(line => line.includes(` ${batchStaleKey} `));
        const { completed, alerted } = rollingPackageProgress({ repo, state, git, lines, lastVerdict, lastJudged });
        const inventory = rollingCompilerWorkspaces(repo, revision);
        const reportStalePackages = () => {
          const groups = new Map();
          const overdue = new Map();
          const changed = new Map();
          // A workspace without a change since its last check owes no new one.
          const changedSince = checked => {
            if (!changed.has(checked)) {
              changed.set(checked, new Set([...rollingCompilerScopes(repo, git, checked, git(['rev-parse', `${head()}^{tree}`]).trim()).values()].flat()));
            }
            return changed.get(checked);
          };
          let next;
          for (const dir of inventory) {
            const last = completed.get(dir);
            const key = last?.head ?? '-';
            const deadline = (last?.at ?? monitoringSince) + ROLLING_PACKAGE_STALE_MS;
            if (deadline <= now() && (!last || changedSince(last.head).has(dir))) {
              const finished = last ? `last finished ${new Date(last.at).toISOString().slice(0, 16).replace('T', ' ')} UTC at ${key.slice(0, 11)}` : 'never finished';
              overdue.set(finished, [...overdue.get(finished) ?? [], dir]);
            }
            if (alerted.get(dir) === key) continue;
            if (deadline > now()) {
              next = Math.min(next ?? deadline, deadline);
              continue;
            }
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(dir);
          }
          if (groups.size && announce('HOLD', 'Rolling has gone 3 hours without a completed package typecheck',
            [`Newest HEAD: ${head()}.`, ...[...groups].map(([key, dirs]) =>
              `- Last completed revision ${key === '-' ? 'unknown' : key}: ${dirs.join(', ')}.`)].join('\n'))) {
            for (const [key, dirs] of groups) {
              for (const dir of dirs) alerted.set(dir, key);
              append(`ROLLING-PACKAGE-STALE head=${key} packages=${dirs.join(',')}`);
            }
          }
          try {
            writeRollingNowLine(repo, [...overdue].map(([finished, dirs]) =>
              `${dirs.length > 4 ? `${dirs.slice(0, 3).join(', ')} and ${dirs.length - 3} more` : dirs.join(', ')} ${finished}`).join('; '));
          } catch (error) {
            log(`[rolling-head-typecheck] NOW.md update failed: ${error.message}`);
          }
          return next;
        };
        let freshnessTimer;
        const refreshFreshness = () => {
          clearTimeout(freshnessTimer);
          let next = reportStalePackages();
          const observedAt = now();
          const generatedAgeRemaining = syncRollingFreshness({ repo, state, scope: 'generated-outputs',
            checkpoint: rollingRevisions(repo, state).recorded('generated-outputs'), head: head(), now: observedAt });
          if (generatedAgeRemaining !== undefined) {
            const due = observedAt + generatedAgeRemaining;
            next = Math.min(next ?? due, due);
          }
          if (batchPending) {
            if (batchDeadline > now()) {
              next = Math.min(next ?? batchDeadline, batchDeadline);
            } else if (announce('HOLD', 'Rolling HEAD has gone 30 minutes without a verdict',
              `Newest HEAD: ${head()}. Last complete verdict: ${lastJudged ?? 'none'}.`)) {
              append(`${batchStaleKey} head=${head()}`);
              batchPending = false;
            }
          }
          if (next !== undefined) {
            freshnessTimer = setTimeout(() => {
              try {
                refreshFreshness();
              } catch (error) {
                log(`[rolling-head-typecheck] freshness update failed: ${error.message}`);
              }
            }, Math.max(0, next - now()));
          }
        };
        let refreshOnResult = true;
        onAccepted = (checked, scope, accepted) => {
          const fresh = accepted.filter(({ dir }) => completed.get(dir)?.head !== checked);
          if (!fresh.length) return;
          for (const { dir } of fresh) completed.set(dir, { head: checked, at: now() });
          append(`ROLLING-PACKAGE-COMPLETE head=${checked} packages=${fresh.map(({ dir }) => dir).join(',')}`);
          for (const { dir, diagnostics } of fresh) {
            log([`[rolling-head-typecheck] Rolling ${dir} ${diagnostics.length ? 'RED' : 'CLEAN'} at ${checked}: ${diagnostics.length} diagnostic(s)`,
              ...diagnostics.slice(0, 5).map(row => formatRollingDiagnostic(row))].join('\n'));
          }
          if (refreshOnResult) refreshFreshness();
        };
        if (lastJudged === attempted) {
          if (!follow) {
            reportStalePackages();
            log(`[rolling-head-typecheck] up to date at ${attempted}`);
            return lastVerdict.includes(' status=RED ') ? 10 : 0;
          }
          try {
            refreshFreshness();
            await waitForNextHead(attempted);
          } finally {
            clearTimeout(freshnessTimer);
          }
          continue;
        }
        if (verified && spawnSync('git', ['merge-base', '--is-ancestor', verified, attempted], { cwd: repo, env: gitEnv() }).status !== 0) {
          throw new Error(`Rolling HEAD ${attempted} does not descend from verified revision ${verified}`);
        }
        const parent = git(['rev-list', '--parents', '-1', attempted]).trim().split(' ')[1];
        const checkpoint = lastJudged || verified || legacyRollingBoundary(git, lines, attempted);
        const base = checkpoint && checkpoint !== attempted ? rollingBase(repo, checkpoint, attempted) : parent || EMPTY_TREE;
        const batch = `base=${base} head=${attempted}`;
        if (!firstAttempt) append(`ROLLING-HEAD-START ${batch}`);
        try {
          refreshFreshness();
          log(`[rolling-head-typecheck] batch starting ${batch}`);
          // Bootstrap from the existing checkpoint and pin that comparison across
          // red batches until the first verified cut can be published.
          const bootstrapBase = lines.findLast(line => line.includes(' ROLLING-HEAD ') && line.includes(' diagnosticBase='))
            ?.match(/ diagnosticBase=([a-f0-9]+)/u)?.[1] ?? base;
          const diagnosticBase = verified || bootstrapBase;
          const comparisonAt = revision => rollingBatchComparison({ repo, state, env, revision, verified,
            baseline: diagnosticBase, log, remoteForScope, activeWorkers });
          const comparison = comparisonAt(revision);
          const required = [...comparison.scopes].filter(([, dirs]) => dirs.length);
          // Keep the original blockers separate from any work started while
          // they run. Steady landings must not keep extending the wait.
          const busy = [];
          for (const [scope, dirs] of required) {
            const turn = scopeTurns.get(scope);
            if (turn?.active && !sameTurn(turn, comparison, dirs)) busy.push(turn);
          }
          const stopLookahead = new AbortController();
          let nextRevision;
          let nextTree;
          let nextComparison;
          const changedScopes = new Map();
          const advanceFreeScopes = () => {
            if (stopLookahead.signal.aborted || ROLLING_VERDICT_SCOPES.every(scope => scopeTurns.get(scope)?.active)) return;
            if (busy.length && !busy.some(turn => turn.active)) return;
            const newest = head();
            if (newest === revision && !busy.length) return;
            if (nextRevision !== newest) {
              if (spawnSync('git', ['merge-base', '--is-ancestor', revision, newest],
                { cwd: repo, env: gitEnv() }).status !== 0) return;
              nextRevision = newest;
              nextTree = git(['rev-parse', `${newest}^{tree}`]).trim();
              nextComparison = newest === revision ? comparison : undefined;
              changedScopes.clear();
            }
            for (const scope of ROLLING_VERDICT_SCOPES) {
              const turn = scopeTurns.get(scope);
              if (turn?.active || turn?.revision === newest) continue;
              const checked = turn?.revision ?? (busy.length ? verified : revision);
              if (!changedScopes.has(checked)) changedScopes.set(checked, rollingCompilerScopes(repo, git, checked, nextTree));
              if (!changedScopes.get(checked).get(scope)?.length) continue;
              nextComparison ??= comparisonAt(newest);
              const dirs = nextComparison.scopes.get(scope);
              if (dirs?.length) runScope(nextComparison, scope, dirs, reportCurrent).catch(logLookaheadError);
              else if (turn) turn.reported = undefined;
            }
          };
          const logLookaheadError = error => log(`[rolling-head-typecheck] scope lookahead failed: ${error.message}`);
          const reportCurrent = () => {
            try { advanceFreeScopes(); }
            catch (error) { logLookaheadError(error); }
          };
          const watchLookahead = async () => {
            while (!stopLookahead.signal.aborted) {
              const observed = head();
              advanceFreeScopes();
              await followRollingRef(repo, head, observed, async ({ signal }) => {
                const waiting = AbortSignal.any([signal, stopLookahead.signal]);
                if (!waiting.aborted) await once(waiting, 'abort');
                if (!stopLookahead.signal.aborted) signal.throwIfAborted();
              });
            }
          };
          let verdicts;
          let watcher;
          try {
            if (busy.length) {
              watcher = watchLookahead().catch(logLookaheadError);
              await Promise.all(busy.map(turn => turn.current.then(reportCurrent)));
              // Lookahead is now paused. Drain only current checks, never history.
              await Promise.all(required.map(([scope]) => scopeTurns.get(scope)?.current));
              if (head() !== revision || (follow && toolingChanged())) continue;
              busy.length = 0;
            }
            // A revert to verified inputs needs no turn. Detach the old history
            // without changing what an in-flight turn sees when it finishes.
            for (const [scope, turn] of scopeTurns) {
              if (!comparison.scopes.get(scope)?.length) turn.reported = undefined;
            }
            const exact = Promise.all(required.map(([scope, dirs]) =>
              runScope(comparison, scope, dirs, reportCurrent)));
            watcher ??= watchLookahead().catch(logLookaheadError);
            verdicts = await exact;
          } finally {
            stopLookahead.abort();
            await watcher;
          }
          const mismatches = [...new Set(verdicts.flatMap(result => [...result.mismatches ?? []]))];
          if (mismatches.length) {
            log(`[rolling-head-typecheck] withheld verdict for ${attempted}: files absent from its tree: ${mismatches.join(', ')}`);
            if (head() !== attempted) continue;
            if (!follow) return TYPECHECK_INCOMPLETE_EXIT;
            await waitForNextHead(attempted);
            continue;
          }
          const failures = verdicts.flatMap(result => result.failures);
          const red = verdicts.filter(result => result.red.length);
          const dependencies = verdicts.flatMap(result => result.dependencies ?? []);
          const verdict = failures.length ? 'INCOMPLETE' : red.length ? 'RED' : 'GREEN';
          const result = `ROLLING-HEAD status=${verdict} ${batch}`;
          if (verdict === 'GREEN' && verified !== attempted) {
            git(['update-ref', '-m', 'rolling HEAD compiler verdict', VERIFIED_ROLLING_REF, attempted, verified || '0'.repeat(attempted.length)]);
          }
          // Inherited diagnostics can produce a green comparison. Only truly clean
          // workspace rows subsume outstanding exact reports.
          const clean = verdicts.flatMap(result => result.clean);
          const coverage = verdict === 'GREEN' ? ` greenPackages=${clean.sort().join(',') || '-'}` : '';
          append(`${result}${coverage} diagnosticBase=${diagnosticBase}${failures.length ? ` failures=${JSON.stringify(failures)}` : ''}${dependencies.length ? ` dependencies=${JSON.stringify(dependencies)}` : ''}`);
          if (verdict !== 'INCOMPLETE') {
            try { await retireCommitGateReports({ repo, env, log }); }
            catch (error) { log(`[rolling-head-typecheck] gate report retirement unavailable: ${error.message}`); }
          }
          log(`[rolling-head-typecheck] ${result}`);
          // A package can finish before its baseline fails. Only batch verdicts
          // establish whether the same app comparison was unavailable twice.
          const previous = lines.findLast(line => line.includes(' ROLLING-HEAD status='));
          const priorFailures = new Set();
          if (previous?.includes(' ROLLING-HEAD status=INCOMPLETE ')) {
            const encoded = / failures=(\[.*?\])(?: dependencies=|$)/u.exec(previous)?.[1];
            if (encoded) {
              try {
                for (const failure of JSON.parse(encoded)) priorFailures.add(failure.split(':', 1)[0]);
              } catch { /* An incomplete ledger line cannot establish a repeat. */ }
            }
          }
          const urgent = verdicts.filter(({ scope, failures }) => isAppScope(scope) && failures.length
            && priorFailures.has(scope))
            .flatMap(item => item.failures);
          if (verdict === 'INCOMPLETE') {
            announce(urgent.length ? 'URGENT' : 'HOLD', `Rolling HEAD INCOMPLETE at ${attempted.slice(0, 11)}`,
              [`Batch: ${base} through ${attempted}.`, ...urgent, ...failures.filter(item => !urgent.includes(item)).slice(0, 4), ...dependencies.slice(0, 4)].join('\n'),
              urgent.length ? 'ITERATION-LEAD-1217' : undefined, attempted);
          }
          if (verdict === 'RED' && diagnosticBase !== EMPTY_TREE) {
            for (const { scope, red: packages } of red) {
              const pending = { base: diagnosticBase, head: attempted, packages, batch: true };
              await changeRollingPending(state, scope, ranges => [
                ...ranges.filter(range => pendingKey(range) !== pendingKey(pending)), pending,
              ]);
            }
            kickAttribution();
          }
          if (head() !== attempted) continue;
          if (!follow) return verdict === 'GREEN' ? 0 : verdict === 'RED' ? 10 : TYPECHECK_INCOMPLETE_EXIT;
          if (verdict !== 'INCOMPLETE') {
            batchPending = false;
            refreshFreshness();
          }
          await waitForNextHead(attempted);
        } finally {
          refreshOnResult = false;
          clearTimeout(freshnessTimer);
        }
      }
    };
    const status = await withRollingLane(state, 'rolling', async () => {
      let status;
      try {
        return status = await runBatches();
      } finally {
        if (status !== rollingToolingChanged) await settled();
      }
    });
    // Only comparisons with old revisions remain, in their own worktree. The successor need not wait for them.
    if (status === rollingToolingChanged) {
      handOver();
      await settled();
    }
    // A kick can see the lease held immediately before it is released.
    if (status === rollingToolingChanged || status === COMMIT_GATE_EXIT.unavailable || head() === attempted) return status;
  }
}

/** Tells a rolling process whether the code it started with is still the current one. */
function rollingToolingWatch(repo) {
  // Node keeps loaded modules and resolved package paths for the life of the process. A dependency
  // refresh retired the compiler path under a three-day follower, and apps/ui then never compiled.
  const tooling = () => {
    let compiler = null;
    try { compiler = realpathSync(join(repo, 'node_modules/tsrs')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return JSON.stringify([gitAt(repo)(['rev-parse', 'HEAD:scripts/workspaces']).trim(), compiler]);
  };
  const loaded = tooling();
  return () => tooling() !== loaded;
}

async function rolling(repo, follow) {
  const state = commitPackageTypecheckStateDir(repo);
  const status = await runRollingHeadBatches({ repo, follow, toolingChanged: rollingToolingWatch(repo),
    handOver: () => spawnRollingModes(repo, process.env, state, ['--rolling']),
    kickAttribution: () => spawnRollingModes(repo, process.env, state, ['--rolling-attribution']) });
  return status === rollingToolingChanged ? 0 : status;
}

function compilerWorkerRows(request, state, env = process.env, borrowed = false) {
  if (request.admissionRequestedAt) reportWorkerRowsProgress(`compiler admitted after ${Date.now() - request.admissionRequestedAt}ms`);
  const { rowsAt } = treeTypechecker({ repo: request.repo ?? join(state, 'repo.git'), state, env, borrowed,
    log: message => process.stderr.write(`${message}\n`), worktreeRev: request.ref ?? 'rolling',
    onCompilePackage: (side, dir) => reportWorkerRowsProgress(`compiling ${side} ${dir}`) });
  const byTree = Object.fromEntries(request.trees.map((tree, index) => {
    const installedLockfile = request.verifyInstalledLockfile && verifiedWorkerLockfile(request.repo, tree, join(state, 'worktree'));
    if (request.verifyInstalledLockfile && !installedLockfile) {
      return [tree, Object.fromEntries(request.packages.map(dir => [dir, { failure: 'installed-lockfile-mismatch' }]))];
    }
    const identifyInstalled = row => installedLockfile && installedDependencyPath(row.file) ? { ...row, installedLockfile } : row;
    const rows = rowsAt(tree, request.packages, request.sides[index] || tree.slice(0, 10), request);
    return [tree, Object.fromEntries([...rows].map(([dir, value]) => {
      const failure = rows.failures?.get(dir);
      let detail = rows.failureDetails?.get(dir);
      if (installedLockfile && detail) {
        const diagnostics = declarationFailureDiagnostics([{ detail }]).map(identifyInstalled);
        if (diagnostics.some(row => row.installedLockfile)) {
          detail = `[typecheck-declaration-failure] ${JSON.stringify({ diagnostics })}`;
        }
      }
      return [dir, failure ? { failure, detail } : value?.map(identifyInstalled) ?? value];
    }))];
  }));
  process.stdout.write(`${WORKER_ROWS}${JSON.stringify(byTree)}\n`);
  // A known environmental failure is a usable worker response. Passing it
  // through keeps the failed scope out of the controller's diagnostic delta.
  return !request.gate || request.trees.every(tree => request.packages.every(dir => {
    const value = byTree[tree][dir];
    return Array.isArray(value) || workspaceOutputFailure(value?.failure);
  })) ? 0 : 2;
}

/** CLI; `entry` is the script the worker admits (commitGateTypecheck.mjs runs the same CLI under its own identity). */
export async function commitPackageTypecheckMain(argv, entry = fileURLToPath(import.meta.url)) {
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete process.env[name];
  if (argv.includes('--worker-rows')) return await workerRows(argv, entry);
  if (argv.includes('--worker-runtime-entry-loads')) return await workerRuntimeEntryLoads(argv, entry);
  if (argv.includes('--worker-coherence')) return await workerCoherence(argv, entry);
  if (argv.includes('--worker-changed-tests')) return await workerChangedTests(argv, entry);
  if (argv.includes('--changed-tests-admitted') && process.env.HAPPIER_DEV_TARGET_EXECUTION === '1') {
    const { selectionFile, ...request } = JSON.parse(readFileSync(process.env.HAPPIER_ROLLING_TEST_REQUEST_FILE, 'utf8'));
    const files = JSON.parse(readFileSync(selectionFile, 'utf8'));
    const { runChangedTests } = await import('./rollingChangedTestsRunner.mjs');
    prepareExactTreeFeaturePolicies(request.worktree, process.env);
    process.stdout.write(`${CHANGED_TESTS_RESULT}${JSON.stringify(await runChangedTests({ ...request, files }))}\n`);
    return 0;
  }
  if (argv.includes('--prepare-dependencies') && process.env.HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST) {
    // Admitted on the worker as a dependency-install step for the selected tree.
    const request = JSON.parse(process.env.HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST);
    const state = process.env.HAPPIER_COMMIT_TYPECHECK_DIR;
    const prepare = () => {
      const tree = request.trees[0];
      treeDependencyPreparer({ repo: request.repo, state, env: process.env,
        log: console.error, worktreeRev: request.ref ?? 'rolling' })(tree);
      if (request.appScope) {
        const className = selectWorkerAppCompiler({ ...request, state, tree, scope: request.appScope, env: process.env });
        process.stdout.write(`${WORKER_COMPILER_CLASS}${className}\n`);
      }
      return 0;
    };
    return request.sharedWorktree
      ? await withWorkspaceBundleLock(prepare, { lockPath: join(state, 'worktree.lock'), timeoutMs: null })
      : prepare();
  }
  if (argv.includes('--compiler-admitted') && process.env.HAPPIER_COMMIT_TYPECHECK_CONTROLLER_REQUEST) {
    return await compileControllerDeclarations(JSON.parse(process.env.HAPPIER_COMMIT_TYPECHECK_CONTROLLER_REQUEST));
  }
  if (argv.includes('--compiler-admitted') && process.env.HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST) {
    // Admitted on the worker: rows for one tree in the worker's warm worktree.
    const state = process.env.HAPPIER_COMMIT_TYPECHECK_DIR;
    const request = JSON.parse(process.env.HAPPIER_COMMIT_TYPECHECK_WORKER_REQUEST);
    if (!request.sharedWorktree) return compilerWorkerRows(request, state);
    return await withWorkspaceBundleLock(async () => {
      const tree = request.trees[0];
      const options = { repo: request.repo, state, worktreeRev: request.ref, log: console.error };
      const job = { ...request, worktreePrepared: true };
      if (request.publishedInstallIdentity && !treeDependencyPreparer(options).prepared(tree)) {
        const { withRemoteValidationDependencies } = await import('../../apps/stack/scripts/utils/dev_targets/remote_validation_dependency_view.mjs');
        const { REVISION_DEPENDENCIES_MISMATCH_CODE } = await import('../../apps/stack/scripts/build/source_revision_install.mjs');
        const repoDir = join(state, 'worktree');
        moveWorktree(options, tree);
        try {
          return await withRemoteValidationDependencies({
            repoDir, expectedInstallIdentity: request.publishedInstallIdentity, prepared: true,
          }, ({ env }) => compilerWorkerRows(job, state, env, true));
        } catch (error) {
          if (error.code !== REVISION_DEPENDENCIES_MISMATCH_CODE) throw error;
          return EXACT_GATE_INSTALL_REQUIRED;
        }
      }
      prepareAdmittedCompilerWorktree(options, tree);
      return compilerWorkerRows(job, state);
    }, { lockPath: join(state, 'worktree.lock'), timeoutMs: null });
  }
  if (argv.includes('--compiler-admitted') && process.env.HAPPIER_COMMIT_TYPECHECK_ROLLING === '1') {
    const options = { repo: process.env.HAPPIER_COMMIT_TYPECHECK_REPO, scope: process.env.HAPPIER_COMMIT_TYPECHECK_SCOPE || 'packages' };
    const result = process.env.HAPPIER_COMMIT_TYPECHECK_PHASE === 'attribute'
      ? await attributeRollingRange({ ...options, oneProbe: true }) : await rollingHeadTypecheckPass({ ...options, attribute: false });
    if (!result) return 0;
    if (result.deferred) return TYPECHECK_ATTRIBUTION_DEFERRED_EXIT;
    const failures = result.failures.length ? ` failures=${result.failures.length}` : '';
    console.log(`[rolling-head-typecheck] ${result.scope} ${result.base.slice(0, 11)}..${result.head.slice(0, 11)} packages=${result.packages.length} new=${rollingDiagnosticDelta(result)} attributions=${result.attributions.map(entry => `${entry.commit.slice(0, 11)}:${entry.rows.length}`).join(',') || 'none'}${failures}`);
    return result.failures.length ? TYPECHECK_INCOMPLETE_EXIT : 0;
  }
  const admitted = argv.includes('--compiler-admitted') && process.env.HAPPIER_COMMIT_TYPECHECK_REQUEST;
  if (admitted) {
    const repo = process.env.HAPPIER_COMMIT_TYPECHECK_REPO;
    let exit = 0;
    for (const target of JSON.parse(process.env.HAPPIER_COMMIT_TYPECHECK_REQUEST)) {
      const result = await commitPackageTypecheck({ repo, base: target.base, tree: target.tree, scope: target.scope });
      exit = Math.max(exit, reportManualPackageReplay(target.label, result));
    }
    return exit;
  }
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  if (argv.includes('--kick')) {
    console.log(kickRollingHeadTypecheck({ repo }));
    return 0;
  }
  if (argv.includes('--rolling')) return await rolling(repo, argv.includes('--follow'));
  if (argv.includes('--rolling-attribution')) return await rollingAttribution(repo);
  if (argv.includes('--rolling-types')) return await rollingTypes(repo);
  if (argv.includes('--rolling-reports')) return await rollingReports(repo);
  if (argv.includes('--rolling-changed-tests')) return await rollingChangedTests(repo);
  if (argv.includes('--rolling-entry-loads')) return await rollingEntryLoads(repo);
  if (argv.includes('--rolling-generated')) {
    return await rollingGenerated(repo, { toolingChanged: rollingToolingWatch(repo),
      handOver: () => spawnRollingModes(repo, process.env, commitPackageTypecheckStateDir(repo), ['--rolling-generated']) });
  }
  if (argv.includes('--rolling-census')) {
    const state = commitPackageTypecheckStateDir(repo);
    const { rollingRequestCensus } = await import('./rollingRequestCensus.mjs');
    return await withRollingLane(state, 'rolling-census', () => rollingRequestCensus({
      git: gitAt(repo),
      state,
      reportRed: ({ range, lines }, resultPath) => {
        if (!existsSync(join(repo, BOARD_PATH))) return;
        const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16);
        const endpoints = lines.filter(line => / (?:routes|routeBytes):/u.test(line));
        postBoardEntry(repo, [
          `### ${stamp} UTC — FLOW-CENSUS-1205 → P03 ORCH — CLAIM — Request budget RED at ${range.split('..')[1].slice(0, 11)}`,
          '',
          ...(endpoints.length ? endpoints : lines).slice(0, 5).map(line => `- ${line}`),
          `- Full verdict: \`${resultPath}\``,
          '',
        ].join('\n'));
      },
    }));
  }
  // By hand: one or more packets, each against its parent (or --base/--tree).
  const rev = spec => execFileSync('git', ['rev-parse', '--verify', spec], { cwd: repo, encoding: 'utf8' }).trim();
  const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const replayWorker = scope => {
    // Native Windows has no remote replay pool. The local compiler owns its worktree lock.
    if (process.platform === 'win32') return null;
    const state = commitPackageTypecheckStateDir(repo);
    mkdirSync(state, { recursive: true });
    const env = { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT || String(Date.now()) };
    return workerTreeRows({ repo, state, scope, env, lane: 'replay', queueFirst: argv.includes('--queue-first') });
  };
  if (option('scope')) {
    const scope = option('scope');
    if (!option('tree')) {
      console.error('usage: commitPackageTypecheck.mjs --scope=<apps/ui|apps/cli|apps/server> --tree=<revision>');
      return 2;
    }
    const tree = rev(`${option('tree')}^{tree}`);
    const result = await commitPackageTypecheck({ repo, tree, scope, remote: replayWorker(scope) });
    console.log(`[typecheck-replay] tree=${tree} scope=${scope}`);
    return reportManualPackageReplay(scope, result);
  }
  const targets = [];
  if (option('tree')) targets.push({ label: option('tree'), base: rev(option('base') ?? 'HEAD'), tree: rev(option('tree')) });
  for (const spec of argv.filter(arg => !arg.startsWith('--'))) {
    const commit = rev(`${spec}^{commit}`);
    targets.push({ label: commit.slice(0, 10), base: rev(`${commit}^`), tree: commit });
  }
  if (!targets.length) {
    console.error('usage: commitPackageTypecheck.mjs --kick | --rolling [--follow] | --base=<rev> --tree=<tree-ish> | <commit>...');
    return 2;
  }
  const remote = replayWorker();
  let exit = 0;
  for (const target of targets) {
    const result = await commitPackageTypecheck({ repo, base: target.base, tree: target.tree, remote });
    exit = Math.max(exit, reportManualPackageReplay(target.label, result));
  }
  return exit;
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
