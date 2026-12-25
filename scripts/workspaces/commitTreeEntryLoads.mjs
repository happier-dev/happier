import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, renameSync, writeFileSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { lstat, mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundledPluginPackageName } from '../../apps/cli/scripts/build-owned/bundledPluginMembership.ts';
import { isRuntimeImportProgressLine } from '../../apps/stack/scripts/utils/proc/runtimeImportProbe.mjs';
import { readProcessJobScopeOomCount } from '../../apps/stack/scripts/utils/proc/admission_memory.mjs';
import { ACTION_TYPE_MAP_ENTRY, actionDtoPathsTouched, isActionDtoOutput, sdkApiPathsTouched, TEST_OR_DOC, SDK_API_CENSUS, SDK_ROOT, SDK_TOOLCHAIN_OUTPUT, PROTOCOL_POLICY_INPUTS } from './actionDtoCommitInputs.mjs';
import { BUNDLED_MANIFEST_ASSET, selectBundledManifestChecks } from './commitPluginManifests.mjs';
import { COMMIT_GATE_DISK_LOW } from './commitGateScratch.mjs';
import { parsePnpmWorkspacePackages } from '../../apps/stack/scripts/utils/proc/workspace_package_manifests.mjs';
import { SERVER_GENERATED_CLIENT_INPUTS, SERVER_SCHEMA_SYNC, serverGeneratedClientPaths } from '../../apps/stack/scripts/build/server_generated_clients.mjs';
import { ACTION_TYPE_MAP_GRAPH, BUNDLED_MANIFEST_GRAPH } from '../../apps/stack/scripts/perf/entry-graphs.mjs';
import { TEST_FILE_RE } from '../testing/lib/testFileNames.mjs';
import { workspaceSourcePackageClosure } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { pluginSdkPreparedScriptEnv } from './pluginSdkPreparedScriptEnv.mjs';

const self = fileURLToPath(import.meta.url);
const tooling = new URL('../../', import.meta.url);
const ENTRY_LOAD_ADMISSION_CLASS = 'gate-entry-loads';
const ENTRY_LOAD_RESULT = 'HAPPIER_COMMIT_ENTRY_LOAD_RESULT ';
export const ROLLING_ENTRY_LOAD_RESULT = 'HAPPIER_ROLLING_ENTRY_LOAD_RESULT ';
export function reportRollingEntryLoadDiskRefusal(error) {
  if (error?.code !== COMMIT_GATE_DISK_LOW) return false;
  console.log(ROLLING_ENTRY_LOAD_RESULT + JSON.stringify({ admissionBlocked: error.message }));
  return true;
}

const ENTRY_LOAD_OOM = 'HAPPIER_COMMIT_ENTRY_LOAD_OOM ';
const ENTRY_ACTIVE = 'ENTRY_ACTIVE ';
// Twice the 2.672 GiB process-tree RSS peak on 2f4434a5bc0, rounded up
// to a GiB. The cap also accounts for reclaimable cache and kernel memory.
const ENTRY_LOAD_MEMORY_CAP_BYTES = 6 * 1024 ** 3;
const ENTRY_GRAPHS_PATH = 'apps/stack/scripts/perf/entry-graphs.mjs';
const ENTRY_LOAD_PATH = 'apps/stack/scripts/perf/entry-load.mjs';
const ACTION_DTO_GRAPH = ACTION_TYPE_MAP_GRAPH.id;
const CLI_GRAPH = 'cli';
const DAEMON_GRAPH = 'daemon';
const DAEMON_ENTRY = 'apps/cli/src/daemon/startDaemon.ts';
const REQUIRED_RUNTIME_GRAPHS = new Set([CLI_GRAPH, DAEMON_GRAPH]);
const GENERATED = 'apps/server/generated';
// Route composition of the tree's server (P03 ORCH 2026-11-18): the entry graphs stop at the server's import probe,
// so an Action a route names but the packet's Protocol lacks (1f986f64d8a: review.get) passed them. This graph
// composes the server's routes on a bare app with a disposable SQLite database and no listener,
// and runs only for packets that touch Protocol Action specs or server sources.
const SERVER_ROUTES_GRAPH = 'server-routes';
const SERVER_ROUTES_ENTRY = 'apps/server/sources/app/api/api.ts';
const SERVER_ROUTES_INPUT = /^packages\/protocol\/src\/actions\/|^apps\/server\/sources\//;
// Root-level paths a source graph can load (scripts, configs, manifests, the lockfile, patches).
const COMMIT_ROOT_RUNTIME_INPUT = /^(?:package\.json$|pnpm-(?:lock|workspace)\.yaml$|\.npmrc$|tsconfig[^/]*\.json$|\.github\/feature-policy\/|patches\/)/u;
const ROOT_RUNTIME_INPUT = /(\.[cm]?[jt]sx?|\.json|\.ya?ml)$|^patches\//;
// The entry-load harness and the process probe it runs every graph through.
const HARNESS = /^apps\/stack\/scripts\/(perf|utils\/proc)\//;
// Extracted trees and derived server clients share one filesystem so a derivation is renamed, never copied.
const defaultRoot = () => join(process.env.P03_COMMIT_TREE_HOST_TMP || tmpdir(), 'happier-commit-tree');

function gitAt(repo) {
  return (args, input) => execFileSync('git', args, { cwd: repo, input, maxBuffer: 2 ** 31, stdio: ['pipe', 'pipe', 'pipe'] });
}

/** Workspace packages of a tree, from its Git objects: `{ name -> { root, manifest } }`. */
function treeWorkspacePackages(git, tree, files) {
  const treeFiles = files ? [...files] : git(['ls-tree', '-r', '--name-only', '-z', tree]).toString().split('\0');
  const patterns = treeFiles.includes('pnpm-workspace.yaml')
    ? parsePnpmWorkspacePackages(git(['show', `${tree}:pnpm-workspace.yaml`]).toString())
    : ['apps/*', 'packages/*', 'packages/plugins/*'];
  const manifests = treeFiles.filter(path => path.endsWith('/package.json')
    && patterns.some(pattern => !pattern.startsWith('!') && posix.matchesGlob(posix.dirname(path), pattern))
    && !patterns.some(pattern => pattern.startsWith('!') && posix.matchesGlob(posix.dirname(path), pattern.slice(1))));
  const packages = new Map();
  if (!manifests.length) return packages;
  const out = git(['cat-file', '--batch'], `${manifests.map(path => `${tree}:${path}`).join('\n')}\n`);
  let pos = 0;
  for (const path of manifests) {
    const nl = out.indexOf(10, pos);
    const size = Number(out.subarray(pos, nl).toString().split(' ')[2]);
    const bytes = out.subarray(nl + 1, nl + 1 + size);
    pos = nl + 1 + size + 1;
    try {
      const manifest = JSON.parse(bytes.toString());
      if (typeof manifest.name === 'string') packages.set(manifest.name, { root: dirname(path), manifest });
    } catch { /* An unparsable manifest owns no graph; the manifest gate judges it. */ }
  }
  return packages;
}

export function readCommitTreeWorkspacePackages(repo, tree, files) {
  return treeWorkspacePackages(gitAt(repo), tree, files);
}

const BUNDLED_PLUGIN_COMPILER_INPUT = /^packages\/(?:plugin-sdk|protocol)\//u;
const COMPILER_TEST_OR_DOCS = /(?:^|\/)(?:docs|tests?|__tests__|__fixtures__)(?:\/|$)/u;

function isPluginCompilerInput(path) {
  return !TEST_FILE_RE.test(path) && !COMPILER_TEST_OR_DOCS.test(path) && /\.(?:[cm]?[jt]sx?|json)$/u.test(path);
}

export function touchesBundledPluginCompilerInputs(paths) {
  return paths.some(({ path }) => BUNDLED_PLUGIN_COMPILER_INPUT.test(path) && isPluginCompilerInput(path));
}

function bundledWorkspaceEntries(workspaces) {
  return new Map([...workspaces].filter(([, { root, manifest }]) => {
    const id = /^packages\/plugins\/([a-z0-9-]+)$/u.exec(root)?.[1];
    return id && bundledPluginPackageName(id, manifest);
  }));
}

function bundledPluginWorkspaceNames(packages) {
  return [...bundledWorkspaceEntries(packages).keys()];
}

export function bundledPluginCompilerRoots(repo, tree) {
  const packages = readCommitTreeWorkspacePackages(repo, tree);
  return bundledPluginWorkspaceNames(packages).map(name => packages.get(name).root);
}

export function affectsBundledPluginCompile({ repo, tree, paths }) {
  if (paths.some(({ path }) => /^(?:package\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc|\.pnpmfile\.cjs|tsconfig[^/]*\.json|apps\/cli\/package\.json)$|^(?:patches|\.github\/feature-policy)\//u.test(path))) return true;
  const compilerPaths = paths.map(({ path }) => path).filter(isPluginCompilerInput);
  if (!compilerPaths.length) return false;
  const packages = readCommitTreeWorkspacePackages(repo, tree);
  const known = bundledPluginWorkspaceNames(packages);
  const workspaces = [...workspaceSourcePackageClosure(packages, known)].map(name => packages.get(name).root);
  return compilerPaths.some(path => BUNDLED_PLUGIN_COMPILER_INPUT.test(path)
    || workspaces.some(root => path.startsWith(root + '/')));
}

/** The commit gate loads affected runtime entry points. Reports can include the full harness. */
export async function selectCommitTreeEntryGraphs({ repo, base, tree, phase = 'report', fullCommitScope = false, rollingOwnsOutputs = false }) {
  const git = gitAt(repo);
  const hasPath = (revision, path) => git(['ls-tree', '--name-only', revision, '--', path]).length > 0;
  const hasRegistry = revision => hasPath(revision, ENTRY_GRAPHS_PATH);
  if (!hasRegistry(tree)) {
    if (hasRegistry(base)) throw new Error(`candidate removed the entry graph registry at ${ENTRY_GRAPHS_PATH}`);
    if (hasPath(tree, 'apps/cli/package.json')) throw new Error('candidate is missing the required CLI entry graph');
    return { graphs: [], selected: [], changed: [] };
  }
  const source = git(['show', `${tree}:${ENTRY_GRAPHS_PATH}`]);
  const { ENTRY_GRAPHS: graphs } = await import(`data:text/javascript;base64,${source.toString('base64')}`);
  if (!Array.isArray(graphs) || !graphs.length || graphs.some(graph => !graph?.id || !graph?.entry)
    || new Set(graphs.map(graph => graph.id)).size !== graphs.length) {
    throw new Error(`invalid entry graph registry at ${ENTRY_GRAPHS_PATH}`);
  }
  if (!graphs.some(graph => graph.id === CLI_GRAPH) && hasPath(tree, 'apps/cli/package.json')) {
    throw new Error('candidate is missing the required CLI entry graph');
  }
  if (!graphs.some(graph => graph.id === DAEMON_GRAPH) && hasPath(tree, DAEMON_ENTRY)) {
    throw new Error('candidate is missing the required daemon entry graph');
  }
  const pathsBetween = (from, to) => git(['diff', '--no-renames', '--name-only', '-z', from, to]).toString().split('\0').filter(Boolean);
  const changed = pathsBetween(base, tree);
  const { workspaceSourcePackageClosure } = await import(new URL('packages/cli-common/sourceRuntimeEntries.mjs', tooling).href);
  const reaches = (paths, packages, rootInput) => {
    const roots = [...packages].map(([name, { root }]) => [name, root]).sort((a, b) => b[1].length - a[1].length);
    const ownerOf = path => roots.find(([, root]) => path.startsWith(`${root}/`))?.[0] ?? null;
    const owners = new Set();
    for (const path of paths) {
      const owner = ownerOf(path);
      if (HARNESS.test(path) || (!owner && rootInput.test(path))) return () => true;
      if (owner) owners.add(owner);
    }
    return entry => {
      const owner = ownerOf(entry);
      if (!owner) return owners.size > 0;
      const closure = workspaceSourcePackageClosure(packages, [owner]);
      return [...owners].some(name => closure.has(name));
    };
  };

  let routes = false;
  try { git(['cat-file', '-e', `${tree}:${SERVER_ROUTES_ENTRY}`]); routes = true; } catch { /* no server in this tree */ }
  const entries = routes ? [...graphs, { id: SERVER_ROUTES_GRAPH, entry: SERVER_ROUTES_ENTRY }] : graphs;
  const inputs = phase === 'commit' ? changed.filter(path => !TEST_OR_DOC.test(path) || HARNESS.test(path)) : changed;
  if (!inputs.length && !fullCommitScope) {
    return { graphs: entries.map(graph => graph.id), changed,
      selected: !rollingOwnsOutputs && phase === 'deferred' && entries.some(graph => graph.id === ACTION_DTO_GRAPH) ? [ACTION_DTO_GRAPH] : [] };
  }
  const rootInput = phase === 'commit' ? COMMIT_ROOT_RUNTIME_INPUT : ROOT_RUNTIME_INPUT;
  const candidatePackages = treeWorkspacePackages(git, tree);
  const basePackages = phase === 'commit' ? treeWorkspacePackages(git, base) : null;
  const candidateReaches = reaches(inputs, candidatePackages, rootInput);
  const baseReaches = basePackages ? reaches(inputs, basePackages, rootInput) : () => false;
  const reachesWorkspaceInputs = (packages, workspaceRoots) => {
    const roots = [...packages].filter(([, { root }]) => workspaceRoots.test(root)).map(([name]) => name);
    return [...workspaceSourcePackageClosure(packages, roots)]
      .some(name => inputs.some(path => path.startsWith(`${packages.get(name).root}/`)));
  };
  const checkRoutes = routes && (fullCommitScope || inputs.some(path => SERVER_ROUTES_INPUT.test(path)));
  const selected = entries.filter(({ id, entry, args, testFiles, preparationComponent, commitInputs }) => {
    if (rollingOwnsOutputs && (id === ACTION_DTO_GRAPH || id === BUNDLED_MANIFEST_GRAPH.id)) return false;
    if (id === ACTION_DTO_GRAPH) return phase === 'deferred';
    if (commitInputs && phase === 'deferred') return false;
    if (commitInputs && phase === 'commit') {
      return fullCommitScope || inputs.some(path => commitInputs.paths.some(pattern => pattern.test(path)))
        || reachesWorkspaceInputs(candidatePackages, commitInputs.workspaceRoots)
        || reachesWorkspaceInputs(basePackages, commitInputs.workspaceRoots);
    }
    const broad = args || testFiles || preparationComponent || id === 'sdk-browser' || id === 'daemon-entry-preparation';
    if (phase === 'commit' && broad || phase === 'deferred' && !broad) return false;
    if (phase === 'report' && id === CLI_GRAPH) return changed.length > 0;
    // Route composition includes the server startup probe in the same process.
    if (phase === 'commit' && id === 'server' && checkRoutes) return false;
    if (id === SERVER_ROUTES_GRAPH) return checkRoutes;
    return fullCommitScope || candidateReaches(entry) || baseReaches(entry);
  });
  return { graphs: entries.map(graph => graph.id), selected: selected.map(graph => graph.id), changed };
}

async function pruneGenerated(dir, keep) {
  const entries = await readdir(dir).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  const dated = await Promise.all(entries.filter(name => /^[a-f0-9]{64}$/.test(name))
    .map(async name => ({ name, at: (await stat(join(dir, name))).mtimeMs })));
  for (const { name } of dated.sort((a, b) => b.at - a.at).slice(keep)) await rm(join(dir, name), { recursive: true, force: true });
}

/**
 * Server clients derived for a tree, reused across trees with the same generator inputs. The shared
 * checkout's clients follow its (possibly uncommitted) schema, so a tree never borrows them.
 */
async function prepareGeneratedInputs({ git, tree, dir, installDir, root, env, signal }) {
  const installIdentity = await installedInputIdentity(installDir, env, signal);
  const { key, cacheDir, cached, own } = await serverGeneratedClientPaths({ dir, installIdentity, root });
  const reusable = installIdentity && !git(['ls-tree', '--name-only', tree, '--', GENERATED]).toString().trim();
  // A hardlink clone, never a symlink: the clients resolve their runtime packages from their real path,
  // which must stay inside the tree. Entry loads only read them; a matching stamp makes derivation a no-op.
  const { cloneTree } = await import(new URL('apps/stack/scripts/build/source_immutable_payload.mjs', tooling).href);
  if (reusable && existsSync(cached)) await cloneTree(cached, own);
  await deriveTreeGeneratedInputs({ dir, installDir, env, signal });
  if (reusable && !existsSync(cached) && (await lstat(own).catch(() => null))?.isDirectory()) {
    await mkdir(cacheDir, { recursive: true });
    const staging = `${cached}.tmp-${process.pid}`;
    try { await rename(own, staging); }
    catch (error) {
      if (error.code === 'EXDEV') return key; // The disposable tree is on its own filesystem.
      throw error;
    }
    await rename(staging, cached).catch(async error => {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      await rm(staging, { recursive: true, force: true });
    });
    await cloneTree(cached, own);
    await pruneGenerated(cacheDir, 3);
  }
  return key;
}

function childCpuMs() {
  // Linux: cutime + cstime of waited-for children, in clock ticks (100 Hz).
  try {
    const fields = readFileSync('/proc/self/stat', 'utf8').split(') ')[1].split(' ');
    return (Number(fields[13]) + Number(fields[14])) * 10;
  } catch { return null; }
}

async function installedInputIdentity(installDir, env, signal) {
  const { readDependencyPublicationState, withDependencyConsumption } =
    await import(new URL('apps/stack/scripts/utils/proc/dependency_refresh.mjs', tooling).href);
  try {
    return await withDependencyConsumption({ installDir, env, signal, wait: false }, async () => {
      const state = await readDependencyPublicationState({ installDir, env });
      return state.identity && !state.writerActive && state.generation === state.completedGeneration
        ? JSON.stringify([realpathSync(installDir), state.identity, state.generation]) : null;
    });
  } catch (error) {
    signal?.throwIfAborted();
    return null;
  }
}

function verifiedGraphCacheDirectory(root, ...scope) {
  const cacheDir = join(root, 'verified-entry-graphs', ...scope);
  try {
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const directory = lstatSync(cacheDir);
    if (!directory.isDirectory() || directory.uid !== process.getuid?.() || (directory.mode & 0o077)) return null;
    return cacheDir;
  } catch (error) {
    console.error(`entry-load verdict cache unavailable (${error.code ?? error.name})`);
    return null;
  }
}

async function verifiedGraphInputs({ repo, tree, installDir, root, selected, env, signal, environment = commitEntryLoadEnvironmentKey(env) }) {
  const installed = await installedInputIdentity(installDir, env, signal);
  if (!installed) return null;
  const cacheDir = verifiedGraphCacheDirectory(root);
  if (!cacheDir) return null;
  const git = gitAt(repo);
  const registry = git(['show', `${tree}:${ENTRY_GRAPHS_PATH}`]);
  const { ENTRY_GRAPHS: graphs } = await import(`data:text/javascript;base64,${registry.toString('base64')}`);
  const { workspaceSourcePackageClosure } = await import(new URL('packages/cli-common/sourceRuntimeEntries.mjs', tooling).href);
  const packages = treeWorkspacePackages(git, tree);
  const owners = [...packages].sort(([, a], [, b]) => b.root.length - a.root.length);
  const ownerOf = path => owners.find(([, item]) => path.startsWith(item.root + '/'))?.[0];
  const blobs = git(['ls-tree', '-r', '-z', tree]).toString().split('\0').filter(Boolean).map(line => {
    const path = line.slice(line.indexOf('\t') + 1);
    return { line, path, owner: ownerOf(path) };
  });
  // Workspace manifests also describe loader resolution. Include the shared
  // harness, feature policy and server derivation inputs even outside a graph's
  // application closure. Git records include path, mode and blob identity.
  const common = blobs.filter(({ path, owner }) => !owner || path.endsWith('/package.json')
    || SERVER_GENERATED_CLIENT_INPUTS.includes(path)
    || /^(?:apps\/stack\/|packages\/cli-common\/|apps\/server\/(?:prisma|scripts)\/|packages\/protocol\/scripts\/)/u.test(path));
  const basis = createHash('sha256').update(JSON.stringify([installed, process.execPath, process.versions, environment]))
    .update(readFileSync(self)).update(JSON.stringify(common.map(({ line }) => line))).digest('hex');
  const records = new Map();
  for (const id of selected) {
    const graph = graphs.find(candidate => candidate.id === id);
    const owner = graph && ownerOf(graph.entry);
    // Route composition has a wider source footprint. A live ticket can carry
    // its result only for the identical candidate tree, never across a rebase.
    if (id === SERVER_ROUTES_GRAPH) {
      const key = createHash('sha256').update(JSON.stringify([basis, id, tree])).digest('hex');
      records.set(id, { key });
      continue;
    }
    if (!owner || graph.args || graph.testFiles || graph.preparationComponent) continue;
    const closure = workspaceSourcePackageClosure(packages, [owner]);
    const owned = blobs.filter(entry => closure.has(entry.owner)
      || (graph.cwd === 'apps/cli' && entry.path.startsWith('packages/plugins/')));
    const key = createHash('sha256').update(JSON.stringify([basis, graph, owned.map(({ line }) => line)])).digest('hex');
    const file = join(cacheDir, createHash('sha256').update(JSON.stringify([repo, id])).digest('hex'));
    records.set(id, { key, file, hit: readFileIfPresent(file) === key });
  }
  return { installed, records };
}

function entryLoadEnvironment(env) {
  return Object.entries(env).filter(([name]) => ![
    'HAPPIER_COMMIT_GATE_ARRIVED_AT', 'P03_CP_ARRIVED_AT', 'P03_CP_FROZEN', 'P03_CP_PACKET_BASE',
    'P03_COMMIT_TREE_WORK_DIR', 'P03_COMMIT_TREE_HOST_TMP', 'PWD', 'OLDPWD', 'SHLVL', '_',
  ].includes(name)).sort(([a], [b]) => a.localeCompare(b));
}

export function commitEntryLoadEnvironmentKey(env = process.env) {
  return createHash('sha256').update(JSON.stringify(entryLoadEnvironment(env))).digest('hex');
}

function readFileIfPresent(file) {
  try { return readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') console.error(`entry-load verdict cache read failed (${error.code ?? error.name})`);
    return null;
  }
}

async function compareWithVerifiedGraphs(request, { env, signal, run, entryProof, expectedEnvironment, prepare }) {
  const { selected, graphs, installDir } = request;
  const environment = expectedEnvironment ?? commitEntryLoadEnvironmentKey(env);
  const remoteEnvironment = environment !== commitEntryLoadEnvironmentKey(env);
  if (remoteEnvironment && entryProof?.environment !== environment) throw new EntryLoadAdmissionRequired();
  const cache = await verifiedGraphInputs({ ...request, env, signal, environment });
  // The accepted graph must still see the same tracked inputs and installation.
  // A ticket's proof is bound to the original writer, not the lock holder.
  const hit = id => {
    const record = cache?.records.get(id);
    return record && (record.hit || (entryProof?.environment === environment && entryProof?.keys?.[id] === record.key));
  };
  if (prepare && !selected.every(id => cache?.records.has(id))) return;
  const hits = selected.filter(hit);
  const missing = selected.filter(id => !hit(id));
  const probed = missing.length ? await run({ ...request, selected: missing })
    : { findings: [], preexisting: [], results: [], timings: {} };
  const stable = cache && (!missing.length || cache.installed === await installedInputIdentity(installDir, env, signal));
  if (stable) {
    for (const row of probed.results) {
      const record = cache.records.get(row.graph);
      if (row.status !== 'passed' || !record?.file) continue;
      const temporary = `${record.file}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, record.key, { mode: 0o600 });
        renameSync(temporary, record.file);
      } catch (error) {
        console.error(`entry-load verdict cache write failed (${error.code ?? error.name})`);
        try { rmSync(temporary, { force: true }); } catch { /* cache stays optional */ }
      }
    }
  }
  const rows = new Map(probed.results.map(row => [row.graph, row]));
  for (const id of hits) rows.set(id, { graph: id, status: 'passed', elapsedMs: 0 });
  if (prepare) {
    return stable && selected.every(id => rows.get(id)?.status === 'passed')
      ? { environment, keys: Object.fromEntries(selected.map(id => [id, cache.records.get(id).key])) } : undefined;
  }
  return { ...probed, selected, graphs, results: selected.map(id => rows.get(id)).filter(Boolean),
    timings: { ...probed.timings, ...(hits.length ? { cacheHits: hits.length } : {}) } };
}

export function routesExactCommitWorkToNl3(repo, env = process.env, ref = 'HEAD') {
  if (process.platform !== 'linux' || env.HAPPIER_DEV_TARGET_EXECUTION === '1'
    || !existsSync(join(repo, 'apps/stack/bin/hstack-exec')) || !existsSync(join(repo, 'pnpm-workspace.yaml'))) return false;
  const git = gitAt(repo);
  if (git(['rev-parse', '--symbolic-full-name', ref]).toString().trim() !== 'refs/heads/v0.3') return false;
  // A working-tree writer can load the rollout before Git can supply it to nl3.
  return git(['ls-tree', '--name-only', ref, '--', 'scripts/workspaces/commitPackageTypecheck.mjs']).length > 0;
}

/**
 * Entry loads of the exact commit tree. The tree's tracked bytes come from Git objects (`git archive`,
 * no worktree), its server clients and Protocol feature-policy module are derived from its own inputs,
 * and the shared installation is mounted read-only with every workspace resolving inside the tree. The
 * tree supplies the selected graph definitions and entry points. The tooling harness owns the read
 * lease for the mounted installation, including when judging an older tree. A packet that needs
 * another lane's uncommitted producer fails, and another lane's
 * unfinished edit never fails an unrelated packet (owner ruling 2026-11-18).
 *
 * Returns `{ findings, preexisting, results, selected, timings }`. A CLI or daemon load failure always refuses the candidate.
 * Other graphs report failures they share with the base. Extraction, derivation or missing harness results make
 * the check unavailable.
 */
export async function commitTreeEntryLoads({ repo, base, tree, installDir = repo, root = defaultRoot(), env = process.env, signal, graphIds, phase = 'report', compareAdmittedEntryLoads, expectedEnvironment, entryProof, prepare = false }) {
  const git = gitAt(repo);
  [base, tree] = git(['rev-parse', `${base}^{tree}`, `${tree}^{tree}`]).toString().trim().split('\n');
  const selection = await selectCommitTreeEntryGraphs({ repo, base, tree, phase });
  const selected = graphIds ? selection.graphs.filter(id => graphIds.includes(id)) : selection.selected;
  const empty = { findings: [], preexisting: [], results: [], selected, graphs: selection.graphs.length, timings: {} };
  if (!selected.length) return prepare ? undefined : empty;
  const request = { repo, base, tree, installDir, root, selected, graphs: selection.graphs.length, phase, waitForDependencies: phase !== 'commit' };
  const run = compareAdmittedEntryLoads ?? (routesExactCommitWorkToNl3(repo, env)
    ? async candidate => {
      const { workerCommitEntryLoads } = await import('./commitPackageTypecheck.mjs');
      return await workerCommitEntryLoads({ ...candidate, env, signal });
    }
    : candidate => admitEntryLoads(candidate, { env, signal }));
  return phase === 'commit' ? await compareWithVerifiedGraphs(request, { env, signal, run, entryProof, expectedEnvironment, prepare }) : await run(request);
}

function entryLoadAdmissionCommand(repo, projects, payload, { base, tree, admissionClass = ENTRY_LOAD_ADMISSION_CLASS } = {}) {
  if (process.platform === 'win32') return payload;
  const localLauncher = join(repo, 'apps/stack/bin/hstack-exec');
  const launcher = existsSync(localLauncher) ? localLauncher : fileURLToPath(new URL('apps/stack/bin/hstack-exec', tooling));
  return [launcher, '--heavyweight-admission', `--class=${admissionClass}`, `--machine=${process.env.HAPPIER_DEV_TARGET_EXECUTION === '1' ? 'worker' : 'local'}`,
    `--projects=${projects.join('\n')}`, '--identity-arg=node', '--identity-arg=scripts/workspaces/commitTreeEntryLoads.mjs',
    ...(base && tree ? [`--judged-trees=${base},${tree}`] : []),
    '--', ...payload];
}

async function spawnEntryLoadCommand({ repo, installDir, projects, payload, signal, env, stdio, ...options }) {
  const cwd = existsSync(join(repo, 'apps/stack/bin/hstack-exec')) ? repo : installDir ?? repo;
  const [command, ...args] = entryLoadAdmissionCommand(cwd, projects, payload, options);
  const { spawnForegroundCommand } = await import(new URL('apps/stack/scripts/utils/proc/proc.mjs', tooling).href);
  return spawnForegroundCommand(command, args, { cwd, env, signal, stdio, ownedProcessGroup: true });
}

export class EntryLoadAdmissionRequired extends Error {}

class EntryLoadMemoryLimitExceeded extends Error {
  constructor(graphs) {
    super(`entry-load memory limit exceeded while checking ${graphs.join(', ')}`);
    this.graphs = graphs;
  }
}

function scopeOomIncreased(previous) {
  return previous !== null && readProcessJobScopeOomCount() > previous;
}

export class EntryLoadAdmissionUnavailable extends Error {
  constructor(status) {
    super(`entry-load admission did not grant the commit gate (exit ${status})`);
    this.status = status;
  }
}

async function withEntryLoadScratch(env, cacheRoot, run) {
  const { assertCommitGateDisk, commitGateScratchRoot } = await import('./commitGateScratch.mjs');
  const root = commitGateScratchRoot(env);
  assertCommitGateDisk(env, cacheRoot);
  await mkdir(root, { recursive: true });
  const { allocateRegisteredScratch } = await import('../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs');
  const { removeHappierTempDirAsync } = await import('../../packages/cli-common/tempDirOwnership.mjs');
  const scratch = allocateRegisteredScratch('commit-scratch', root, 'happier-entry-load-');
  try {
    return await run({ ...env, P03_COMMIT_TREE_WORK_DIR: scratch });
  } finally {
    try {
      await removeHappierTempDirAsync(scratch);
    } catch (error) {
      console.error(`WARNING HSTACK_COMMIT_SCRATCH_CLEANUP_FAILED: ${error.message}`);
    }
  }
}

async function entryLoadPayload(installDir) {
  const launchSpec = { filePath: process.execPath, args: [self, '--entry-load-admitted'] };
  if (process.platform !== 'linux') return [launchSpec.filePath, ...launchSpec.args];

  // The cap contains unanticipated descendants of archived code, including
  // raw compiler binaries. Admission remains the independent capacity check.
  const cliRoot = existsSync(join(installDir, 'apps/cli/tsconfig.runtime.json')) ? installDir : fileURLToPath(tooling);
  const { createCliSourceLoader } = await import(pathToFileURL(join(cliRoot, 'packages/cli-common/cliSourceLoader.mjs')).href);
  const loader = await createCliSourceLoader('happier-commit-entry-load-governor');
  try {
    const { buildSystemdUserScopedLaunchSpec } = await loader.import(pathToFileURL(join(
      cliRoot, 'apps/cli/src/daemon/platform/linux/systemdUserResourceGovernor.ts')).href, import.meta.url);
    const scope = buildSystemdUserScopedLaunchSpec({ launchSpec, expandEnvironment: false,
      // Stack's native launcher recognizes this as an existing per-job scope,
      // so a nested launcher inherits the limit instead of creating a sibling.
      unit: `happier-jobs-${process.pid}-${randomUUID()}.scope`,
      properties: [`MemoryMax=${ENTRY_LOAD_MEMORY_CAP_BYTES}`] });
    return [scope.filePath, ...scope.args];
  } finally {
    await loader.unregister();
  }
}

async function admitEntryLoads(request, { env, signal, admissionClass }) {
  return await withEntryLoadScratch(env, request.root, async admittedEnv => {
    const child = await spawnEntryLoadCommand({ ...request, projects: request.selected, signal, admissionClass,
      payload: await entryLoadPayload(request.installDir),
      env: { ...admittedEnv, HAPPIER_COMMIT_ENTRY_LOAD: request.phase === 'report' ? '' : '1',
        HAPPIER_COMMIT_ENTRY_LOAD_REQUEST: JSON.stringify(request) },
      stdio: ['ignore', 'pipe', 'inherit'] });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
    const status = await waitForTreeChild(child);
    const lines = stdout.split('\n');
    const oom = lines.find(line => line.startsWith(ENTRY_LOAD_OOM));
    if (oom) throw new EntryLoadMemoryLimitExceeded(JSON.parse(oom.slice(ENTRY_LOAD_OOM.length)));
    const line = lines.find(line => line.startsWith(ENTRY_LOAD_RESULT));
    if (status !== 0 || !line) {
      if (request.phase === 'commit') throw new EntryLoadAdmissionUnavailable(status);
      throw new Error(`entry-load admission did not return a verdict (exit ${status})`);
    }
    return JSON.parse(line.slice(ENTRY_LOAD_RESULT.length));
  });
}

async function compareSelectedEntryLoads({ repo, base, tree, installDir, root, selected, graphs, phase, waitForDependencies }, env, signal) {
  const started = performance.now();
  const cpuBefore = process.cpuUsage();
  const childBefore = childCpuMs();
  const timings = {};
  const finish = result => {
    const cpu = process.cpuUsage(cpuBefore);
    const children = childCpuMs();
    return { ...result, selected, graphs, timings: { ...timings, totalMs: Math.round(performance.now() - started),
      cpuMs: Math.round((cpu.user + cpu.system) / 1000) + (children !== null && childBefore !== null ? children - childBefore : 0) } };
  };
  const candidate = await loadTreeGraphs({ repo, tree, ids: selected, installDir, root, env, signal, timings, waitForDependencies, phase });
  const requiredFailures = candidate.failures.filter(failure => REQUIRED_RUNTIME_GRAPHS.has(failure.graph));
  if (requiredFailures.length) return finish({
    findings: requiredFailures.map(failure => failure.finding), preexisting: [], results: candidate.results,
  });
  // The post-commit report attributes new failed entries. Their diagnostic
  // paths and text are evidence for the owner and can differ across trees.
  const keyOf = failure => phase === 'deferred' && failure.graph !== ACTION_DTO_GRAPH ? failure.graph : failure.key;
  const comparable = candidate.failures.length
    ? new Set((await selectCommitTreeEntryGraphs({ repo, base, tree: base, phase })).graphs)
    : new Set();
  const failing = candidate.failures.filter(failure => comparable.has(failure.graph)).map(failure => failure.graph);
  const baseFailures = failing.length
    ? new Set((base === tree ? candidate.failures
      : (await loadTreeGraphs({ repo, tree: base, ids: failing, installDir, root, env, signal, timings: {}, waitForDependencies, phase })).failures).map(keyOf))
    : new Set();
  const findings = [];
  const preexisting = [];
  for (const failure of candidate.failures) {
    (baseFailures.has(keyOf(failure)) ? preexisting : findings).push(failure.finding);
  }
  return finish({ findings, preexisting, results: candidate.results });
}

const WEBSITE_ACTION_CATALOG_ENTRY = 'apps/website/scripts/generate-actions-catalog.mjs';
const WEBSITE_ACTION_CATALOG_PATHS = [WEBSITE_ACTION_CATALOG_ENTRY, 'apps/website/scripts/writeChangedFile.mjs',
  'apps/website/src/r11/generated/actions-catalog.js', 'apps/website/src/r11/generated/actions-catalog-entries.js',
  'apps/website/src/r11/generated/bundled-plugins.ts', 'apps/ui/sources/keyboard', 'apps/ui/sources/text/translations',
  'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs',
  'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts',
  'apps/cli/assets/bundled-plugin-manifests'];

const PROTOCOL_EXPORTS_ENTRY = 'packages/protocol/scripts/generate-exports.mjs';
const WORKFLOW_STARTERS_ENTRY = 'apps/website/scripts/generate-workflow-starters.mjs';
const WORKFLOW_STARTERS_OUTPUTS = [
  'apps/website/src/r11/generated/workflow-starters.js',
  'apps/website/src/r11/generated/workflow-starter-maps.js',
];
const WORKFLOW_STARTERS_INPUTS = [WORKFLOW_STARTERS_ENTRY, 'apps/website/scripts/writeChangedFile.mjs',
  ...WORKFLOW_STARTERS_OUTPUTS, 'packages/protocol/src/workflows/builtins',
  'apps/ui/sources/text/translations/workflowExamplesTranslations.shared.ts'];

const SDK_TOOLCHAIN_ENTRY = `${SDK_ROOT}/scripts/generatePublicToolchainCompatibility.mjs`;
const SDK_TOOLCHAIN_MANIFESTS = ['apps/cli/package.json', 'apps/ui/package.json',
  'packages/plugin-ui/package.json', `${SDK_ROOT}/package.json`, 'package.json', 'pnpm-lock.yaml'];
const SDK_TOOLCHAIN_PROTOCOL_INPUTS = ['packages/protocol/src/plugins/publicToolchainFactsV1.ts',
  'packages/protocol/src/plugins/manifest', 'packages/protocol/src/plugins/ui'];
const sdkToolchainPathsTouched = paths => paths.some(path =>
  SDK_TOOLCHAIN_MANIFESTS.includes(path) || path === SDK_TOOLCHAIN_ENTRY || path === SDK_TOOLCHAIN_OUTPUT
  || (!TEST_OR_DOC.test(path) && SDK_TOOLCHAIN_PROTOCOL_INPUTS.some(input => path === input || path.startsWith(input + '/'))));

const WEBSITE_REPLAY_OUTPUTS = new Set(WEBSITE_ACTION_CATALOG_PATHS.slice(2, 5));

const SDK_API_SURFACE_ENTRY = SDK_ROOT + '/scripts/apiSurfaceCli.mjs';

const CLI_REPLAY_OUTPUT = /^(?:apps\/cli\/src\/plugins\/projection\/registry\/sources\/generatedBundled(?:PluginManifests|ActionCliHelp|CliHelpFacts|ActionCliCommandPaths)\.ts|apps\/cli\/assets\/bundled-plugin-manifests\/[a-z0-9-]+\.json)$/u;

const isStandaloneProductOutput = path => standaloneProductProjections.some(({ outputs }) => outputs.includes(path));

function generatedOutputProducer(path) {
  if (path === SDK_API_CENSUS) return 'sdk-api';
  if (WEBSITE_REPLAY_OUTPUTS.has(path)) return 'website';
  if (CLI_REPLAY_OUTPUT.test(path)) return 'cli';
  if (isActionDtoOutput(path)) return 'dto';
}

export function isCommitRegenerableOutput(path) {
  return generatedOutputProducer(path) !== undefined || isStandaloneProductOutput(path);
}


/** Run the owning renderers against the same captured tree the commit gate judges. */
function selectGeneratedOutputChecks(paths, hasWorkspace, revisions) {
  const sourceTouched = inputs => paths.some(path => !TEST_OR_DOC.test(path)
    && inputs.some(input => path === input || path.startsWith(`${input}/`)));
  const protocolSource = 'packages/protocol/src';
  const website = sourceTouched([...WEBSITE_ACTION_CATALOG_PATHS, 'apps/cli/package.json', 'pnpm-workspace.yaml',
    protocolSource, ...PROTOCOL_POLICY_INPUTS, 'packages/deployment-protocol/src', 'packages/brand/src'])
    && hasWorkspace('apps/website/package.json');
  const dto = (actionDtoPathsTouched(paths, revisions) || paths.some(isActionDtoOutput)) && hasWorkspace(ACTION_TYPE_MAP_ENTRY);
  const api = (sdkApiPathsTouched(paths) || dto) && hasWorkspace(SDK_API_SURFACE_ENTRY);
  const toolchain = sdkToolchainPathsTouched(paths) && hasWorkspace(SDK_TOOLCHAIN_ENTRY);
  const protocolExports = sourceTouched(['packages/protocol', 'packages/plugin-sdk', 'packages/plugin-ui',
    'packages/plugins', 'apps/cli/package.json', ...PROTOCOL_POLICY_INPUTS])
    && hasWorkspace(PROTOCOL_EXPORTS_ENTRY);
  const workflowStarters = sourceTouched(WORKFLOW_STARTERS_INPUTS) && hasWorkspace(WORKFLOW_STARTERS_ENTRY);
  return { website, api, toolchain, dto, protocolExports, workflowStarters };
}

function registeredGeneratedOutputChecks(git, tree, paths, base) {
  return selectGeneratedOutputChecks(paths, path => git(['ls-tree', '--name-only', tree, '--', path]).length > 0, { git, base, tree });
}


const sdkActionsEntry = 'packages/sdk/scripts/generateActions.ts';
const sdkActionsOutput = 'packages/sdk/src/actions/generated.ts';
const artifactViewersEntry = 'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs';
const artifactViewersOutputs = [
  'apps/ui/sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.d.ts',
  'apps/ui/sources/components/artifacts/artifactReadOnlyViewerIds.generated.ts',
];
const settingsEnglishEntry = 'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts';
const settingsEnglishOutput = 'packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts';
const publicProfileFontsEntry = 'apps/server/scripts/generatePublicProfileFontCoverage.mjs';
const publicProfileFontsOutput = 'apps/server/sources/app/account/profile/render/publicProfileFontCoverage.generated.ts';
const embedTokenIdsEntry = 'packages/embed/scripts/generateThemeTokenIds.mjs';
const embedTokenIdsOutput = 'packages/embed/src/themeTokenIds.ts';
const embedPlaceholderEntry = 'apps/ui/scripts/generateEmbedPlaceholderTheme.mjs';
const embedPlaceholderOutput = 'packages/embed/src/placeholderTheme.ts';
const embedPlaceholderInputs = 'apps/ui/scripts/embedPlaceholderThemeInputs.json';
const websiteCatalogueEntry = 'apps/website/scripts/i18n-extract.mjs';
const websiteSliceEntry = 'apps/website/scripts/i18n-slice-overlays.mjs';
const websiteWriteChangedFile = 'apps/website/scripts/writeChangedFile.mjs';
const websiteI18n = 'apps/website/src/i18n';
const websiteSliceRoot = `${websiteI18n}/generated/slices/`;
const websiteOverlayRoot = `${websiteI18n}/messages/overlays/`;
const overlayLocale = /^([a-z]{2,3}(?:-[A-Za-z0-9]+)*)\.json$/u;
export const isWebsiteSliceOutput = path => path.startsWith(websiteSliceRoot)
  && /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*\/(?!_routes\.json$)[\w-]+\.json$/u.test(path.slice(websiteSliceRoot.length));

const standaloneProductProjections = [
  { entry: 'apps/website/scripts/generate-plugin-manifest-schema.mjs', args: [],
    outputs: ['apps/website/public/schemas/plugin-manifest-v2.json'], requiresFeaturePolicies: true, scoped: true,
    inputs: ['packages/protocol/src/plugins/manifest', 'packages/protocol/src/plugins/contributions/agentCliMetadata.ts',
      websiteWriteChangedFile], capture: ['apps/website/package.json'] },
  { ...SERVER_SCHEMA_SYNC, args: ['--quiet'] },
  { entry: 'packages/plugins/pi/scripts/generateNativeProviderAuthEnv.mjs', args: [],
    outputs: ['packages/plugins/pi/src/agent/auth/nativeProviderAuthEnv.generated.ts'],
    inputs: ['packages/plugins/pi/package.json'], capture: ['pnpm-lock.yaml'] },
  { entry: 'apps/ui/tools/pdfjs/buildPdfjsWebViewBundle.mjs', args: [],
    outputs: ['apps/ui/sources/components/ui/media/pdf/pdfjsWebViewBundle.generated.ts'],
    inputs: ['apps/ui/package.json', 'apps/ui/tsconfig.json', 'pnpm-lock.yaml',
      'apps/ui/tools/pdfjs/pluginUiPresentationPure.ts', 'apps/ui/sources/encryption/base64.ts',
      'apps/ui/sources/scm/utils/filePresentation.ts', 'apps/ui/sources/components/ui/motion/gestureTokens.ts',
      'apps/ui/sources/components/ui/media/pdf', 'apps/ui/sources/components/ui/media/zoom',
      'packages/plugin-ui/src/presentation/find', 'packages/plugin-ui/src/presentation/media',
      'packages/plugin-ui/tsconfig.json', 'packages/protocol/src/crypto/base64.ts',
      'packages/protocol/package.json', 'packages/protocol/tsconfig.json'],
    capture: ['packages/plugin-ui/package.json'] },
  { entry: sdkActionsEntry, args: ['--write'], outputs: [sdkActionsOutput], requiresFeaturePolicies: true,
    inputs: ['packages/protocol/src/actions'], capture: ['packages/sdk', 'scripts/workspaces/workspaceBundleLock.mjs'] },
  { entry: artifactViewersEntry, args: [], outputs: artifactViewersOutputs,
    inputs: ['apps/ui/scripts/sourceUiAssetPaths.mjs', 'apps/cli/assets/bundled-plugin-manifests',
      'packages/protocol/src/plugins/openableContentViewerV1.ts',
      'packages/protocol/src/plugins/contributionKey.ts', 'scripts/workspaces/collectBundledArtifactViewers.mjs'],
    capture: ['apps/ui/scripts/localeAssetPaths.cjs',
      'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs'] },
  { entry: settingsEnglishEntry, args: ['--write'], outputs: [settingsEnglishOutput], scoped: true, requiresFeaturePolicies: true,
    inputs: ['packages/protocol/src/actions/settings', 'apps/ui/sources/text/translations'],
    workspaceInputs: ['@happier-dev/brand', '@happier-dev/deployment-protocol', '@happier-dev/plugins-telemetry'],
    capture: ['apps/ui/package.json'] },
  { entry: publicProfileFontsEntry, args: [], outputs: [publicProfileFontsOutput],
    inputs: ['apps/server/assets/public-profile', 'apps/ui/sources/assets/fonts/Inter-Regular.ttf',
      'apps/ui/sources/assets/fonts/Inter-Medium.ttf', 'apps/ui/sources/assets/fonts/Inter-SemiBold.ttf'] },
  { entry: 'packages/protocol/scripts/generate-artifact-html-guest.mjs', args: [],
    outputs: ['packages/protocol/src/artifacts/artifactHtmlGuest.generated.json'],
    inputs: ['packages/protocol/src/artifacts/artifactHtmlFrameAdmissionV1.ts', 'packages/protocol/package.json', 'pnpm-lock.yaml'] },
  { entry: embedTokenIdsEntry, args: ['--write'], outputs: [embedTokenIdsOutput],
    inputs: ['packages/protocol/src/account/settings/themeProfileTokens.ts'] },
  { entry: embedPlaceholderEntry, args: ['--write'], outputs: [embedPlaceholderOutput], scoped: true,
    inputs: [embedPlaceholderInputs], inputDeclaration: embedPlaceholderInputs, capture: ['apps/ui/package.json'] },
  { entry: 'apps/website/scripts/i18n-dump-route-meta.mjs', args: ['--write-locales'],
    // i18n-apply-route-meta reads only routeMeta.<locale>.json in .parts.
    // The full website source capture below still supplies every locale.
    inputPrefix: `${websiteOverlayRoot}.parts/routeMeta.`,
    outputs: [`${websiteI18n}/generated/routeMeta.en.json`, 'apps/website/src/data/routeMetaI18n.ts'],
    inputs: ['apps/website/src/routes.tsx', 'apps/website/src/data', 'apps/website/src/r11/agentRoster.ts',
      'apps/website/scripts/i18n-apply-route-meta.mjs', 'apps/website/scripts/siteDeployment.mjs'],
    capture: ['apps/website/package.json', 'apps/website/src', 'apps/website/tsconfig.json', 'apps/website/worker'],
    workspaceInputs: ['@happier-dev/brand', '@happier-dev/plugin-ui'] },
  { entry: websiteCatalogueEntry, args: [], outputs: [`${websiteI18n}/generated/en.json`, `${websiteI18n}/generated/dnt.json`],
    inputs: ['apps/website/src/data', `${websiteI18n}/overlay.ts`, websiteWriteChangedFile],
    capture: ['apps/website/package.json', 'apps/website/src', 'apps/website/tsconfig.json'],
    workspaceInputs: ['@happier-dev/brand', '@happier-dev/plugin-ui'] },
];

// Use the publication registries to recognize a packet's generated companions.
export function registeredPackageCoherenceOutputs(repo, tree, root, inputs, paths) {
  const git = gitAt(repo);
  const outputs = new Set(paths.filter(path => BUNDLED_MANIFEST_ASSET.test(path)
    && selectBundledManifestChecks([root + '/src/manifest.ts', path]).selected.size === 1
    && root.startsWith('packages/plugins/')));
  const projections = selectStandaloneProductProjections(git, tree, inputs);
  for (const projection of projections) for (const path of projection.outputs) outputs.add(path);
  if (outputs.size && registeredGeneratedOutputChecks(git, tree, [...outputs]).website) {
    for (const path of WEBSITE_REPLAY_OUTPUTS) outputs.add(path);
  }
  return outputs;
}

function selectWebsiteSliceContent(git, tree, paths) {
  const locales = new Set(paths.map(path => {
    if (path.startsWith(websiteOverlayRoot)) return overlayLocale.exec(path.slice(websiteOverlayRoot.length))?.[1];
    if (path.startsWith(websiteSliceRoot)) return path.slice(websiteSliceRoot.length).split('/')[0];
  }).filter(Boolean));
  const writerChanged = paths.includes(websiteSliceEntry) || paths.includes(websiteWriteChangedFile);
  if (!(locales.size || writerChanged) || !git(['ls-tree', '--name-only', tree, '--', websiteSliceEntry]).length) return;
  // The SSR writer owns slice membership. This copy writer refreshes the
  // tracked bodies from the rendered tree, including newly authored topology.
  const roots = writerChanged ? [websiteSliceRoot] : [...locales].map(locale => websiteSliceRoot + locale + '/');
  const outputs = git(['ls-tree', '-r', '--name-only', '-z', tree, '--', ...roots]).toString().split('\0')
    .filter(isWebsiteSliceOutput);
  if (!outputs.length) return;
  for (const path of outputs) locales.add(path.slice(websiteSliceRoot.length).split('/')[0]);
  return {
    entry: websiteSliceEntry,
    args: ['--refresh-content', ...outputs.map(path => path.slice(websiteSliceRoot.length))],
    outputs,
    inputs: [websiteWriteChangedFile, ...[...locales].flatMap(locale => [
      websiteOverlayRoot + locale + '.json', websiteSliceRoot + locale + '/_routes.json',
    ])],
  };
}

function selectStandaloneProductProjections(git, tree, paths, inlinePaths) {
  const sources = paths.filter(path => !TEST_OR_DOC.test(path));
  if (!sources.length) return [];
  const selected = standaloneProductProjections.flatMap(projection => {
    const { entry, inputs, outputs, inputDeclaration } = projection;
    if (!git(['ls-tree', '--name-only', tree, '--', entry]).length) return [];
    const declaredInputs = inputDeclaration && git(['ls-tree', '--name-only', tree, '--', inputDeclaration]).length
      ? JSON.parse(git(['show', `${tree}:${inputDeclaration}`]).toString()) : [];
    const projectionInputs = [...inputs, ...declaredInputs];
    const triggers = [entry, ...projectionInputs, ...outputs];
    const matches = path => (projection.inputPrefix && path.startsWith(projection.inputPrefix))
      || triggers.some(input => path === input || path.startsWith(input + '/'));
    // On retry the previous render's recorded inputs were already checked.
    // A parent can select a new writer only if this packet also selects it.
    if (!sources.some(matches) || (inlinePaths && !inlinePaths.some(path => !TEST_OR_DOC.test(path) && matches(path)))) {
      return [];
    }
    return [{ ...projection, inputs: projectionInputs }];
  });
  const sliceContent = selectWebsiteSliceContent(git, tree, paths);
  if (sliceContent) selected.push(sliceContent);
  return selected;
}

/* A passing group needs one disposable source tree for its selected entry loads. */
async function withMountedCommitTree({ repo, tree, installDir, root, env, signal, timings, waitForDependencies, paths }, run) {
  const { assertCommitGateDisk, commitGateScratchRoot } = await import('./commitGateScratch.mjs');
  const { extractRevision } = await import(new URL('apps/stack/scripts/build/source_immutable_payload.mjs', tooling).href);
  const { mountCapturedWorkspaceDependencies } = await import(new URL('scripts/workspaces/buildInputConvergence.mjs', tooling).href);
  const { readWorkspacePackages } = await import(new URL('packages/cli-common/sourceRuntimeEntries.mjs', tooling).href);
  const { withDependencyConsumption } = await import(new URL('apps/stack/scripts/utils/proc/dependency_refresh.mjs', tooling).href);
  assertCommitGateDisk(env, root);
  return await withDependencyConsumption({ installDir, env, signal, wait: waitForDependencies }, async readerEnv => {
    assertCommitGateDisk(env, root);
    const scratchRoot = commitGateScratchRoot(env);
    await mkdir(scratchRoot, { recursive: true });
    const { allocateRegisteredScratch } = await import('../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs');
    const { removeHappierTempDirAsync } = await import('../../packages/cli-common/tempDirOwnership.mjs');
    const dir = allocateRegisteredScratch('commit-scratch', await realpath(scratchRoot), 'happier-commit-tree-');
    let at = performance.now();
    const report = name => {
      timings[name] = Math.round(performance.now() - at);
      at = performance.now();
    };
    try {
      await extractRevision({ repoDir: repo, revision: tree, outputDir: dir, paths });
      signal?.throwIfAborted();
      report('extractMs');
      const workspaceDirs = [...(await readWorkspacePackages(dir)).values()].map(workspace => relative(dir, workspace.root)).filter(Boolean);
      const mount = () => mountCapturedWorkspaceDependencies({ sourceDir: installDir, captureDir: dir, workspaceDirs, capturedOnly: true });
      await mount();
      report('mountMs');
      return await run({ dir, mount, report, readerEnv });
    } finally {
      try {
        await removeHappierTempDirAsync(dir);
      } catch (error) {
        console.error(`WARNING HSTACK_COMMIT_SCRATCH_CLEANUP_FAILED: ${error.message}`);
      }
    }
  });
}

/** One tree: derive its generated inputs, then load the graphs. */
async function generatedInstalledInputs({ installDir, env }) {
  const { readDependencyPublicationState } = await import(new URL('apps/stack/scripts/utils/proc/dependency_refresh.mjs', tooling).href);
  const state = await readDependencyPublicationState({ installDir, env });
  if (!state.identity || state.writerActive || state.generation !== state.completedGeneration) return null;
  return JSON.stringify([state.identity, state.completedGeneration]);
}

/** The Action producer reads Protocol schemas, authored SDK declarations, and their resolution inputs. */
function actionDtoInputRoots(git, tree) {
  const packages = treeWorkspacePackages(git, tree);
  const roots = ['packages/plugin-sdk', 'packages/protocol', 'packages/cli-common'];
  const names = [...packages].filter(([, { root }]) => roots.includes(root)).map(([name]) => name);
  const closure = [...workspaceSourcePackageClosure(packages, names)].map(name => packages.get(name).root);
  return [...new Set([...roots, ...closure]),
    'pnpm-workspace.yaml', 'pnpm-lock.yaml', '.npmrc', '.github/feature-policy', 'patches',
    'apps/stack/scripts/build', 'apps/stack/scripts/utils/proc', ENTRY_LOAD_PATH, ENTRY_GRAPHS_PATH,
    'scripts/workspaces/workspaceBundleLock.mjs',
    'scripts/workspaces/commitProducerClosure.mjs'];
}

const isRootResolutionFile = path => /^[^/]*\.(?:json|d\.[cm]?ts)$/u.test(path);

async function actionDtoVerdictFile({ repo, tree, root, env }, installed) {
  const dir = verifiedGraphCacheDirectory(root, 'action-dtos-v1');
  if (!dir) return null;
  const git = gitAt(repo);
  // Directory entries are Git Merkle nodes, including all checked generated outputs.
  const records = git(['ls-tree', '-z', tree, '--', ...actionDtoInputRoots(git, tree)]);
  const rootResolution = git(['ls-tree', '-z', tree]).toString().split('\0').filter(line => {
    const [header, path] = line.split('\t');
    return header.includes(' blob ') && isRootResolutionFile(path);
  });
  const key = createHash('sha256').update(records).update(JSON.stringify([
    rootResolution, installed, process.versions, process.platform, process.arch,
    env.HAPPIER_REQUIRE_FEATURE_POLICY, env.HAPPIER_EMBEDDED_POLICY_ENV,
    pluginSdkPreparedScriptEnv({}).NODE_OPTIONS,
  ])).digest('hex');
  return join(dir, key);
}

function readActionDtoVerdict(file) {
  const previous = readFileIfPresent(file);
  if (previous === null) return null;
  let record;
  try { record = JSON.parse(previous); }
  catch { /* An unreadable record is not a verdict. */ }
  if (record?.result?.graph === ACTION_DTO_GRAPH && (record.result.status === 'passed'
    || (record.result.status === 'failed' && record.failure?.graph === ACTION_DTO_GRAPH))) return record;
  console.error('Action DTO verdict cache contains an invalid record');
  return null;
}

function actionDtoFailure(result, dir) {
  const diagnostic = result.loadError?.message ?? '';
  const { code, name } = result.loadError ?? {};
  const typed = name === 'ActionDtoDriftError' ? diagnostic.split(' | ').map(part =>
    /^(is stale|is missing output|has obsolete output) ((?:[0-9a-f]{2})+)$/u.exec(part)) : [];
  // Older archived producers reported drift with the original error text.
  const legacy = code === 'ENOENT'
    ? /^ENOENT: no such file or directory, open '(.+?\.generated\.ts)'$/u.exec(diagnostic)?.[1]
    : name === 'Error'
      ? /^Generated Action type map (?:is stale|has obsolete output): (.+?\.generated\.ts)(?: \(.*|$)/u.exec(diagnostic)?.[1]
      : null;
  const paths = legacy ? [legacy] : typed.every(Boolean)
    ? typed.map(match => Buffer.from(match[2], 'hex').toString('utf8')) : [];
  const outputs = paths.map(output => relative(dir, resolve(dir, output)));
  if (result.signal || result.exitCode !== 1 || !outputs.length
    || outputs.some(output => !/^packages\/(?:plugin-sdk|protocol)\/src\/[\w./-]+\.generated\.ts$/u.test(output))) {
    throw new Error(`Action DTO check INCOMPLETE (${result.signal ?? result.exitCode ?? 'no exit'}): ${diagnostic.split('\n')[0]}`);
  }
  const [module] = outputs;
  const message = legacy ? diagnostic.replaceAll(`${dir}/`, '').slice(0, 300) : `Generated Action type map ${typed[0][1]}`;
  return { graph: ACTION_DTO_GRAPH, key: module, outputs, finding: `${ACTION_DTO_GRAPH}: ${module}: ${message}` };
}

async function loadTreeGraphs({ repo, tree, ids, installDir, root, env, signal, timings, waitForDependencies, phase }) {
  const rollingAction = phase === 'deferred' && ids.includes(ACTION_DTO_GRAPH);
  const context = { repo, tree, installDir, root, env, signal, timings, waitForDependencies };
  const load = selected => loadUnverifiedTreeGraphs(context, selected, rollingAction);
  return rollingAction ? await loadWithActionDtoVerdict(context, ids, load) : await load(ids);
}

async function loadWithActionDtoVerdict(context, ids, load) {
  const installed = await generatedInstalledInputs(context);
  const file = installed ? await actionDtoVerdictFile(context, installed) : null;
  const cached = file && await generatedInstalledInputs(context) === installed ? readActionDtoVerdict(file) : null;
  const missing = cached ? ids.filter(id => id !== ACTION_DTO_GRAPH) : ids;
  const loaded = missing.length ? await load(missing) : { failures: [], results: [] };
  if (cached) {
    context.timings.actionDtoCacheHit = true;
    loaded.results.push({ ...cached.result, elapsedMs: 0 });
    if (cached.failure) loaded.failures.push(cached.failure);
  } else if (file && installed === await generatedInstalledInputs(context)) {
    const result = loaded.results.find(row => row.graph === ACTION_DTO_GRAPH);
    const failure = loaded.failures.find(row => row.graph === ACTION_DTO_GRAPH);
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({ result, failure }), { mode: 0o600 });
      renameSync(temporary, file);
    } catch (error) {
      console.error(`Action DTO verdict cache write failed (${error.code ?? error.name})`);
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  return loaded;
}

async function loadUnverifiedTreeGraphs(context, ids, rollingAction) {
  const { repo, tree, installDir, root, signal, timings } = context;
  return await withMountedCommitTree(context, async ({ dir, mount, report, readerEnv }) => {
    const generatedKey = await prepareGeneratedInputs({ git: gitAt(repo), tree, dir, installDir, root, env: readerEnv, signal });
    timings.generatedKey = generatedKey.slice(0, 12);
    // Prisma generation releases borrowed tool links; rebind them before loading entries.
    await mount();
    report('generatedMs');
    const harnessIds = ids.filter(id => id !== SERVER_ROUTES_GRAPH);
    const results = harnessIds.length ? await runTreeHarness({ dir, installDir, selected: harnessIds, env: readerEnv, signal, rollingAction }) : [];
    if (ids.includes(SERVER_ROUTES_GRAPH)) results.push(await runServerRoutes({ dir, env: readerEnv, signal }));
    report('loadsMs');
    const reported = new Set(results.map(result => result?.graph));
    if (results.length !== ids.length || ids.some(id => !reported.has(id))
      || results.some(result => !['passed', 'failed'].includes(result?.status) || !Number.isFinite(result.elapsedMs))) {
      throw new Error(`entry-load harness did not return one valid result for each selected graph: ${ids.join(', ')}`);
    }
    for (const result of results) {
      if (result.status !== 'failed') continue;
      const code = result.loadError?.code;
      if (result.signal || code === 'import_timeout' || (result.exitCode === null
        && ['ENOENT', 'EACCES', 'EAGAIN', 'ENOMEM', 'ENOSPC', 'EMFILE', 'ENFILE', 'EIO'].includes(code))) {
        throw new Error(`entry-load probe ${result.graph} did not complete (${result.signal ?? code})`);
      }
    }
    const failures = results.filter(result => result.status === 'failed').map(result => {
      if (rollingAction && result.graph === ACTION_DTO_GRAPH) return actionDtoFailure(result, dir);
      const module = result.firstFailingModule ? relative(dir, resolve(dir, result.firstFailingModule)) : result.entry;
      // A historical tree can return diagnostics from its older probe.
      const diagnostic = String(result.loadError?.message ?? '').split(/\r?\n/u)
        .find(line => line.trim() && !isRuntimeImportProgressLine(line));
      const message = (diagnostic ?? 'failed without a public diagnostic').trim()
        .replaceAll(`${dir}/`, '').slice(0, 300);
      const phase = /(?:^|\s)phase=([a-z][\w-]*)\b/u.exec(message)?.[1] ?? null;
      return { graph: result.graph, key: JSON.stringify([result.graph, module, phase]),
        finding: `${result.graph}: ${module}: ${message}` };
    });
    return { failures, results: results.map(({ graph, status, elapsedMs }) => ({
      graph, status, elapsedMs: Math.round(elapsedMs),
      ...(rollingAction && graph === ACTION_DTO_GRAPH && status === 'failed'
        ? { failureKey: failures.find(failure => failure.graph === graph).key } : {}),
    })) };
  });
}

// AbortSignal emits an error before the subprocess exits. The tree stays until its reader closes.
function waitForTreeChild(child) {
  return new Promise((resolvePromise, reject) => {
    let failure;
    child.once('error', error => { failure = error; });
    child.once('close', code => { if (failure) reject(failure); else resolvePromise(code); });
  });
}

const treeEnvironment = (dir, env) => ({
  ...env,
  HAPPIER_STACK_REPO_DIR: dir,
  HAPPIER_STACK_TOOLING_PACKAGES: 'live',
  // Each publication capture has unique absolute paths and is removed after use.
  HAPPIER_SOURCE_RUNTIME_ONE_SHOT: '1',
});

/** Load preparation through the judged tree's loader and workspace packages. */
async function deriveTreeGeneratedInputs({ dir, installDir, env, signal }) {
  const entry = pathToFileURL(join(dir, 'apps/stack/scripts/build/source_revision.mjs')).href;
  const generator = join(dir, 'packages/protocol/scripts/generate-embedded-feature-policies.mjs');
  // Some imports of the revision preparation module already load Protocol.
  // Materialize its exact policy input before loading that wider graph.
  const primePolicy = existsSync(generator) ? `
    const { writeEmbeddedFeaturePolicies } = await import(${JSON.stringify(pathToFileURL(generator).href)});
    if (writeEmbeddedFeaturePolicies) await writeEmbeddedFeaturePolicies({ repoRoot: process.cwd() });
  ` : '';
  const code = `${primePolicy}
const { deriveRevisionGeneratedInputs } = await import(${JSON.stringify(entry)});
await deriveRevisionGeneratedInputs({ captureDir: process.cwd(), sourceDir: process.argv[1] });`;
  const child = spawn(process.execPath, ['--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs'),
    '--input-type=module', '-e', code, installDir],
  { cwd: dir, env: treeEnvironment(dir, env), signal, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1600); });
  const status = await waitForTreeChild(child);
  if (status !== 0) throw new Error(`tree generated inputs exited ${status}: ${stderr.trim()}`);
}

async function runTreeHarness({ dir, installDir, selected, env, signal, rollingAction }) {
  // Only overlap the measured independent probes when the broker grants two
  // cores and the full entry-load memory floor. Other graphs remain serial.
  const coreGraphs = [DAEMON_GRAPH, CLI_GRAPH];
  let overlapCore = false;
  if (coreGraphs.every(id => selected.includes(id)) && Number(env.HAPPIER_ADMISSION_WORKERS) >= coreGraphs.length) {
    const { HEAVYWEIGHT_COMMAND_RESOURCES } = await import(new URL('apps/stack/scripts/utils/dev_targets/command_resources.mjs', tooling).href);
    overlapCore = Number(env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB) >= HEAVYWEIGHT_COMMAND_RESOURCES[ENTRY_LOAD_ADMISSION_CLASS].memoryKiB;
  }
  const initialOoms = readProcessJobScopeOomCount();
  const code = `import { writeSync } from 'node:fs';
import { readProcessJobScopeOomCount } from ${JSON.stringify(new URL(
    'apps/stack/scripts/utils/proc/admission_memory.mjs', tooling).href)};
const reportActive = graphs => writeSync(1, ${JSON.stringify(ENTRY_ACTIVE)} + JSON.stringify(graphs) + '\\n');
const stopAfterOom = () => {
  if (${initialOoms} !== null && readProcessJobScopeOomCount() > ${initialOoms}) throw new Error('cgroup memory exhausted');
};
const { loadEntryGraph } = await import(${JSON.stringify(new URL(ENTRY_LOAD_PATH, tooling).href)});
const { ENTRY_GRAPHS } = await import(${JSON.stringify(pathToFileURL(join(dir, ENTRY_GRAPHS_PATH)).href)});
const source = { repoDir: ${JSON.stringify(dir)}, dependencyInstallDir: ${JSON.stringify(installDir)} };
const ids = ${JSON.stringify(selected)};
const graphs = ENTRY_GRAPHS.filter(graph => ids.includes(graph.id));
const results = new Map();
if (${overlapCore}) {
  const core = graphs.filter(graph => ${JSON.stringify(coreGraphs)}.includes(graph.id));
  const env = { ...process.env, GOMAXPROCS: '1', UV_THREADPOOL_SIZE: '1', HAPPIER_ADMISSION_WORKERS: '1' };
  reportActive(core.map(graph => graph.id));
  const settled = await Promise.allSettled(core.map(graph => loadEntryGraph(graph, { ...source, env })));
  stopAfterOom();
  for (const [i, result] of settled.entries()) {
    if (result.status === 'rejected') throw result.reason;
    results.set(core[i].id, result.value);
  }
}
for (const graph of graphs) {
  if (!results.has(graph.id)) {
    reportActive([graph.id]);
    const options = graph.id === ${JSON.stringify(rollingAction ? ACTION_DTO_GRAPH : null)}
      ? { ...process.env, NODE_OPTIONS: ${JSON.stringify(pluginSdkPreparedScriptEnv({}).NODE_OPTIONS)}, HAPPIER_ACTION_DTO_PROBE: '1' } : process.env;
    results.set(graph.id, await loadEntryGraph(graph, { ...source, env: options }));
    stopAfterOom();
  }
  console.log('ENTRY_RESULT ' + JSON.stringify(results.get(graph.id)));
}`;
  // The tree is the commit: its packages load as they are, never through the checkout's HEAD pin.
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: dir, env: treeEnvironment(dir, env), signal, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  let code_;
  try {
    code_ = await waitForTreeChild(child);
  } finally {
    if (scopeOomIncreased(initialOoms)) {
      const active = stdout.split('\n').findLast(line => line.startsWith(ENTRY_ACTIVE));
      throw new EntryLoadMemoryLimitExceeded(active ? JSON.parse(active.slice(ENTRY_ACTIVE.length)) : selected);
    }
  }
  const results = stdout.split('\n').filter(line => line.startsWith('ENTRY_RESULT ')).map(line => JSON.parse(line.slice('ENTRY_RESULT '.length)));
  if (code_ !== 0 || results.length !== selected.length) {
    throw new Error(`tree entry-load harness exited ${code_} with ${results.length}/${selected.length} results: ${stderr.slice(-400)}`);
  }
  return results;
}

const SERVER_ROUTES_PROBE = `const [dir, home] = process.argv.slice(2);
const { createRequire } = await import('node:module');
const { join } = await import('node:path');
const { pathToFileURL } = await import('node:url');
const importFromPath = path => import(pathToFileURL(path).href);
const requireFromServer = createRequire(join(dir, 'apps/server/package.json'));
const started = performance.now();
const result = { graph: '${SERVER_ROUTES_GRAPH}', entry: '${SERVER_ROUTES_ENTRY}', cleanupErrors: [] };
const cleanup = async (resource, close) => {
  try { await close(); } catch (error) {
    result.cleanupErrors.push([resource, error?.code ?? error?.name ?? 'Error']);
  }
};
let app;
let closeDatabase;
let phase = 'registration';
try {
  const { resolveLightSqliteDatabaseUrl } = await importFromPath(join(dir, 'apps/server/sources/flavors/light/env.ts'));
  process.env.DATABASE_URL = resolveLightSqliteDatabaseUrl(home);
  await importFromPath(join(dir, 'apps/server/sources/configureZodLocale.ts'));
  await importFromPath(join(dir, 'apps/server/sources/flavors/full/main.ts'));
  const { runLightServerMain } = await importFromPath(join(dir, 'apps/server/sources/flavors/light/main.ts'));
  await runLightServerMain(['--probe-runtime-import']);
  const { default: fastify } = await importFromPath(requireFromServer.resolve('fastify'));
  const { default: rateLimit } = await importFromPath(requireFromServer.resolve('@fastify/rate-limit'));
  const { registerApiRoutes } = await importFromPath(join(dir, '${SERVER_ROUTES_ENTRY}'));
  const { enableSchemaValidation } = await importFromPath(join(dir, 'apps/server/sources/app/api/utils/enableSchemaValidation.ts'));
  const { resolveApiRateLimitPluginOptions } = await importFromPath(join(dir, 'apps/server/sources/app/api/utils/apiRateLimitPolicy.ts'));
  app = fastify({ logger: false });
  await app.register(rateLimit, resolveApiRateLimitPluginOptions(process.env));
  app.decorate('authenticate', async () => {});
  enableSchemaValidation(app);
  registerApiRoutes(app);
  phase = 'sqlite-setup';
  const { runSqliteMigrationDeploy } = await importFromPath(join(dir, 'apps/server/scripts/migrate.sqlite.deploy.ts'));
  const { initDbSqlite, shutdownDbClient } = await importFromPath(join(dir, 'apps/server/sources/storage/db.ts'));
  // The judged tree's generated-client preparation has already synchronized the schema.
  await runSqliteMigrationDeploy({ env: process.env, runSchemaSync: async () => {} });
  closeDatabase = shutdownDbClient;
  await initDbSqlite();
  phase = 'ready';
  await app.ready();
  Object.assign(result, { status: 'passed' });
} catch (error) {
  Object.assign(result, { status: 'failed', firstFailingModule: '${SERVER_ROUTES_ENTRY}',
    loadError: { name: error?.name ?? 'Error', message: 'phase=' + phase + ' ' + String(error?.message ?? error) } });
} finally {
  if (app) await cleanup('Fastify app', () => app.close());
  if (closeDatabase) await cleanup('SQLite client', closeDatabase);
}
console.log('ENTRY_RESULT ' + JSON.stringify({ ...result, elapsedMs: performance.now() - started }));
process.exit(0);`;

/** Composes the tree server's routes with the tree's own source runtime; the probe file lives inside the tree. */
async function runServerRoutes({ dir, env, signal }) {
  const { mkdtemp: makeTemp, writeFile } = await import('node:fs/promises');
  const home = await makeTemp(join(tmpdir(), 'commit-tree-routes-'));
  const probe = join(dir, 'apps/server/.commit-tree-route-probe.mjs');
  const reportCleanupError = (resource, cause) => console.error(`${SERVER_ROUTES_GRAPH} cleanup ${resource}: ${cause}`);
  try {
    const prepareRenderers = join(dir, 'apps/server/scripts/preparePublicRendererAssets.mjs');
    const source = existsSync(prepareRenderers)
      ? `const { preparePublicRendererAssets } = await import(${JSON.stringify(pathToFileURL(prepareRenderers).href)});
await preparePublicRendererAssets();
${SERVER_ROUTES_PROBE}`
      : SERVER_ROUTES_PROBE;
    await writeFile(probe, source);
    const child = spawn(process.execPath, ['--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs'), probe, dir, home], {
      cwd: join(dir, 'apps/server'), signal, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...treeEnvironment(dir, env), TSX_TSCONFIG_PATH: join(dir, 'apps/server/tsconfig.json'), TSX_DISABLE_CACHE: '1',
        HAPPIER_HOME_DIR: home, HAPPIER_SERVER_LIGHT_DATA_DIR: home, HAPPIER_STACK_CLI_HOME_DIR: home,
        HAPPIER_SERVER_LIGHT_FILES_DIR: join(home, 'files'), HAPPIER_SERVER_LIGHT_DB_DIR: join(home, 'pglite'),
        HAPPIER_DB_PROVIDER: 'sqlite', HAPPIER_SQLITE_MIGRATIONS_DIR: join(dir, 'apps/server/prisma/sqlite/migrations') } });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const code = await waitForTreeChild(child);
    if (code === null) throw new Error(`entry-load probe ${SERVER_ROUTES_GRAPH} did not complete (${child.signalCode})`);
    const line = stdout.split('\n').find(entry => entry.startsWith('ENTRY_RESULT '));
    // A probe that dies before reporting failed to load the server's startup graph; the stderr names the cause.
    if (!line) {
      return { graph: SERVER_ROUTES_GRAPH, entry: SERVER_ROUTES_ENTRY, status: 'failed', elapsedMs: 0, firstFailingModule: SERVER_ROUTES_ENTRY,
        loadError: { name: 'Error', message: `route composition probe exited ${code}: ${stderr.trim().split('\n').filter(entry => !/^\s+at /.test(entry)).slice(-3).join(' | ')}` } };
    }
    const result = JSON.parse(line.slice('ENTRY_RESULT '.length));
    for (const [resource, cause] of result.cleanupErrors) reportCleanupError(resource, cause);
    return result;
  } finally {
    await rm(home, { recursive: true, force: true }).catch(error => reportCleanupError('temporary Home', error?.code ?? error?.name ?? 'Error'));
  }
}

/** Where standalone reports write a verdict, one JSON line per candidate. */
export function defaultCommitTreeLedger(repo) {
  return join(repo, '.project/tmp/commit-tree-gate/ledger.jsonl');
}

/**
 * A standalone diagnostic can run detached and write its verdict to the ledger. Trees without the
 * entry-load harness have nothing to load.
 */
function startCommitTreeEntryLoadReport({ repo, base, tree, label, ledger = defaultCommitTreeLedger(repo), env = process.env }) {
  try { gitAt(repo)(['cat-file', '-e', `${tree}:${ENTRY_GRAPHS_PATH}`]); } catch { return null; }
  mkdirSync(dirname(ledger), { recursive: true });
  const log = openSync(`${ledger}.log`, 'a');
  // A detached report owns its tree and can outlive the packet that launched it.
  const { P03_COMMIT_TREE_WORK_DIR: packetWork, P03_COMMIT_TREE_HOST_TMP: hostTmp, ...reportEnv } = env;
  if (packetWork) reportEnv.TMPDIR = hostTmp || '/tmp';
  const child = spawn(process.execPath, [self, '--report', '--repo', repo, '--base', base, '--tree', tree, '--label', label, '--ledger', ledger],
    { cwd: repo, env: reportEnv, detached: true, stdio: ['ignore', log, log] });
  closeSync(log);
  child.unref();
  return child.pid;
}

// Under `node -e '<importer>' <args>` argv[1] is an argument, not a path: compare only an existing file (a throw here
// broke every importer's load, gate.sh's textual step included).
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(self)) {
  const args = process.argv.slice(2);
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  if (args.includes('--entry-load-admitted')) {
    let selected;
    const initialOoms = readProcessJobScopeOomCount();
    try {
      const request = JSON.parse(process.env.HAPPIER_COMMIT_ENTRY_LOAD_REQUEST);
      selected = request.selected;
      const result = await compareSelectedEntryLoads(request, process.env, stop.signal);
      if (scopeOomIncreased(initialOoms)) throw new EntryLoadMemoryLimitExceeded(selected);
      process.stdout.write(`${ENTRY_LOAD_RESULT}${JSON.stringify(result)}\n`);
    } catch (error) {
      const activeGraphs = error instanceof EntryLoadMemoryLimitExceeded ? error.graphs
        : scopeOomIncreased(initialOoms) ? selected : undefined;
      if (activeGraphs) process.stdout.write(`${ENTRY_LOAD_OOM}${JSON.stringify(activeGraphs)}\n`);
      const detail = activeGraphs ? new EntryLoadMemoryLimitExceeded(activeGraphs) : error;
      console.error(`commit tree entry loads unavailable: ${detail.message}`);
      process.exitCode = 75;
    }
  } else {
    const option = name => { const index = args.indexOf(`--${name}`); return index < 0 ? undefined : args[index + 1]; };
    const repo = resolve(option('repo') ?? process.cwd());
    const git = gitAt(repo);
    const base = git(['rev-parse', option('base') ?? 'HEAD']).toString().trim();
    const tree = git(['rev-parse', option('tree')]).toString().trim();
    if (args.includes('--select')) {
      const { selected } = await selectCommitTreeEntryGraphs({ repo, base, tree });
      if (selected.length) console.log(selected.join('\n'));
      process.exit(0);
    }
    const ledger = option('ledger') ?? defaultCommitTreeLedger(repo);
    const label = option('label') ?? 'manual';
    if (args.includes('--detach')) {
      const pid = startCommitTreeEntryLoadReport({ repo, base, tree, label, ledger });
      console.log(pid ? `commit tree entry loads: report started (pid ${pid}; ledger ${ledger})` : 'commit tree entry loads: the tree has no entry-load harness; nothing to report');
      process.exit(0);
    }
    const record = entry => { if (ledger) appendFileSync(ledger, `${JSON.stringify({ at: new Date().toISOString(), label, base, tree, ...entry })}\n`); };
    try {
      const rolling = args.includes('--rolling-runtime');
      const graphIds = rolling && option('graphs') ? JSON.parse(option('graphs')) : undefined;
      if (graphIds !== undefined && (!Array.isArray(graphIds) || !graphIds.every(graph => typeof graph === 'string'))) {
        throw new Error('rolling entry-load graphs must be an array of graph ids');
      }
      const result = await commitTreeEntryLoads({ repo, base, tree,
        phase: rolling ? option('phase') ?? 'commit' : args.includes('--post-commit') ? 'deferred' : 'report',
        graphIds, installDir: resolve(option('install-dir') ?? repo), signal: stop.signal });
      if (rolling) {
        console.log(ROLLING_ENTRY_LOAD_RESULT + JSON.stringify(result));
        process.exit(0); // The controller attributes runtime failures from the structured result.
      }
      for (const finding of result.findings) console.error(`tree entry load: ${finding}`);
      if (args.includes('--post-commit')) {
        for (const { graph, status, failureKey } of result.results) {
          if (status === 'passed' || status === 'failed') {
            console.log(`HAPPIER_POST_COMMIT_CHECK\tEntry load (${graph})${status === 'failed' ? `\t${failureKey ?? 'failed'}` : ''}`);
          }
        }
      }
      if (args.includes('--post-commit') && result.findings.length) {
        const [, graph, path] = /^([^:]+): (.*?): /u.exec(result.findings[0]) ?? [];
        const key = result.results.find(row => row.graph === graph)?.failureKey;
        console.log(`HAPPIER_POST_COMMIT_FAILURE\tEntry load (${graph})\t${path ?? ''}${key ? `\t${key}` : ''}`);
      }
      for (const finding of result.preexisting) console.error(`tree entry load (also fails at the base): ${finding}`);
      console.log(`commit tree entry loads: ${result.selected.length}/${result.graphs} graph(s), ${result.findings.length} failure(s), ${JSON.stringify(result.timings)}`);
      record({ verdict: result.findings.length ? 'would-refuse' : 'pass', selected: result.selected, findings: result.findings, preexisting: result.preexisting, results: result.results, timings: result.timings });
      process.exitCode = result.findings.length ? (args.includes('--post-commit') ? 10 : 1) : 0;
    } catch (error) {
      console.error(`commit tree entry loads unavailable: ${String(error?.stack ?? error).slice(0, 800)}`);
      if (args.includes('--rolling-runtime')) reportRollingEntryLoadDiskRefusal(error);
      else record({ verdict: 'unavailable', error: String(error?.message ?? error).slice(0, 400) });
      process.exitCode = 75;
    }
  }
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
