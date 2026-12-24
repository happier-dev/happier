import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, writeFileSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { bundledPluginPackageName } from '../../apps/cli/scripts/build-owned/bundledPluginMembership.ts';
import { isPluginTestSupportPath } from '../../packages/cli-common/bundledPluginPublicationPolicy.mjs';
import { isPublicRuntimeImportDiagnostic, isRuntimeImportProgressLine, probeRuntimeImport } from '../../apps/stack/scripts/utils/proc/runtimeImportProbe.mjs';
import { readProcessJobScopeOomCount } from '../../apps/stack/scripts/utils/proc/admission_memory.mjs';
import { withJsonOwnerFileLock } from '../../apps/stack/scripts/utils/proc/jsonOwnerFileLock.mjs';
import { ACTION_TYPE_MAP_ENTRY, ACTION_TYPE_MAP_REPAIR, actionDtoPathsTouched, canDeferSdkDeclarations, isActionDtoOutput, isSdkActionDtoOutput, readActionDtoOutputInventory, sdkApiPathsTouched, TEST_OR_DOC, SDK_API_CENSUS, SDK_ROOT, SDK_TOOLCHAIN_OUTPUT, PROTOCOL_POLICY_INPUTS } from './actionDtoCommitInputs.mjs';
import { readBundledPluginPublicationFailures } from './bundledPluginPublicationFailure.mjs';
import { BUNDLED_MANIFEST_ASSET, selectBundledManifestChecks } from './commitPluginManifests.mjs';
import { COMMIT_GATE_DISK_LOW } from './commitGateScratch.mjs';
import { projectionInspectionConcurrency } from './commitWriterLock.mjs';
import { watchBundledRenderer } from './workerRowsProgress.mjs';
import { DEPENDENCY_INPUT } from './commitLockfile.mjs';
import { COMMIT_RESOLUTION_CONFIG, COMMIT_SOURCE_PATH, commitChangedPaths, createRevisionViewReader,
  observedRevisionInputChanged, rootsDependingOnSources } from './commitProducerClosure.mjs';
import { parsePnpmWorkspacePackages } from '../../apps/stack/scripts/utils/proc/workspace_package_manifests.mjs';
import { SERVER_GENERATED_CLIENT_INPUTS, SERVER_SCHEMA_SYNC, serverGeneratedClientPaths } from '../../apps/stack/scripts/build/server_generated_clients.mjs';
import { BUNDLED_MANIFEST_GRAPH, ENTRY_GRAPHS } from '../../apps/stack/scripts/perf/entry-graphs.mjs';
import { TEST_FILE_RE } from '../testing/lib/testFileNames.mjs';
import { workspaceSourcePackageClosure } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { pluginSdkPreparedScriptEnv } from './pluginSdkPreparedScriptEnv.mjs';
import { BUNDLED_VOICE_RUNTIME_PLATFORMS, resolveBundledVoiceRuntimeProjectionOutPath,
  resolveGeneratorHostProjectionOutPaths } from '../../apps/cli/scripts/build-owned/bundledPlugins/projectionPaths.mjs';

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
const ACTION_DTO_GRAPH = 'plugin-sdk-action-type-map';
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

// Include explicitly requested directory entries even when another input is
// nested inside one. The archive consumes roots, not a recursive file list.
function trackedCapturePaths(git, tree, inputs) {
  if (!inputs.length) return [];
  const names = git(['ls-tree', '-t', '--name-only', '-z', tree, '--', ...inputs]);
  const tracked = new Set(names.toString().split('\0').filter(Boolean));
  return inputs.filter(path => tracked.has(path));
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

/** Run the manifest writer's scoped check before publishing the candidate tree. */
export async function checkCommitBundledPluginManifestFreshness({ repo, base, tree, paths, env, recordInputs, reportPreexisting,
  reportParentCacheHit, reportCandidateInputs, measure = (_check, run) => run() }) {
  const git = gitAt(repo);
  const candidateDrift = await measure('bundled manifest candidate', () =>
    readBundledManifestDrift({ repo, git, base, tree, paths, env, recordInputs, reportCandidateInputs }));
  return await compareBundledManifestDrift(candidateDrift, { repo, git, base, paths, env, recordInputs,
    reportPreexisting, reportParentCacheHit, measure });
}

async function compareBundledManifestDrift(candidateDrift, { repo, git, base, paths, env, recordInputs,
  reportPreexisting, reportParentCacheHit, measure = (_check, run) => run() }) {
  if (!base) return candidateDrift.map(drift => drift.finding);

  const inheritedCandidates = [...new Set(candidateDrift.map(drift => drift.path).filter(path => path && !paths.includes(path)))];
  const parents = new Map();
  if (inheritedCandidates.length) {
    const readParent = paths => readBundledManifestDrift({ repo, git, tree: base, paths, env, recordInputs,
      reuseParentVerdict: true, reportParentCacheHit });
    await measure('bundled manifest exact-parent parity', async () => {
      const batch = await readParent(inheritedCandidates);
      for (const drift of batch) parents.set(drift.path, drift);
      // Historical generators can stop on the first stale asset. Confirm only
      // omitted assets when a nonempty batch might be from such a generator.
      if (batch.length && inheritedCandidates.length > 1) {
        for (const path of inheritedCandidates) {
          if (parents.has(path)) continue;
          const omitted = (await readParent([path])).find(drift => drift.path === path);
          if (omitted) parents.set(path, omitted);
        }
      }
    });
  }
  const findings = [];
  for (const drift of candidateDrift) {
    const parent = parents.get(drift.path);
    if (parent && !paths.includes(drift.path) && sameBundledManifestDrift(parent, drift)) {
      reportPreexisting?.({ path: drift.path, digest: drift.digest });
    } else {
      findings.push(drift.finding);
    }
  }
  return findings;
}

/** Attribute inherited drift after publication, starting from the verified exact parent. */
export function sameBundledManifestDrift(left, right) {
  return left.path && left.path === right.path
    && (!left.digest || !right.digest || left.digest === right.digest);
}

// A shared type edit can reach a plugin through a barrel without changing
// its runtime. Match the loader's import elision to retain side-effect changes.
async function sameSharedSourceRuntime(git, base, tree, path, mixedPacket) {
  const pluginUi = path.startsWith('packages/plugin-ui/src/');
  if (!base || base === tree || !(path.startsWith('packages/protocol/src/')
    || pluginUi
    || (mixedPacket && path.startsWith(SDK_ROOT + '/src/protocol/')))
    || !(path.endsWith('.ts') || (pluginUi && path.endsWith('.tsx'))) || path.endsWith('.d.ts')) return false;
  const blobs = [base, tree].map(rev => git(['--literal-pathspecs', 'ls-tree', rev, '--', path])
    .toString().match(/^100644 blob ([0-9a-f]+)\t/u)?.[1]);
  if (!blobs.every(Boolean) || blobs[0] === blobs[1]) return false;
  try {
    const { transform } = createRequire(import.meta.resolve('tsx/esm/api'))('esbuild');
    const sources = blobs.map(oid => git(['cat-file', 'blob', oid]));
    const loader = path.endsWith('.tsx') ? 'tsx' : 'ts';
    const matches = async jsx => {
      const [before, after] = await Promise.all(sources.map(source => transform(source, {
        loader, jsx, format: 'esm', sourcefile: path, keepNames: true, target: 'node' + process.versions.node,
      })));
      return !before.warnings.length && !after.warnings.length && before.code === after.code;
    };
    // The CLI inspector and Plugin UI compile JSX with different runtimes.
    return await matches('transform') && (loader === 'ts' || await matches('automatic'));
  } catch {
    return false;
  }
}

// Both the generator and plugin metadata can read the command registry.
// Neither invokes command handlers. Keep eager imports of the same modules.
function followBundledCommandImport(_path, importer, callback) {
  if (importer === 'apps/cli/src/cli/commandDescriptors.ts' && callback === 'lazyCommandHandler') return false;
  if (importer === 'apps/cli/src/cli/firstClassSessionCommands.ts'
    && (callback === 'delegateToSessionCommand' || callback === 'delegateToCompiledActionCliCommand')) return false;
  return true;
}

function generatorReadsPath(generator, path) {
  return generator.includes(JSON.stringify(path)) || generator.includes("'" + path + "'");
}

const workspacePackageArtifactBuilder = 'scripts/workspaces/ensureWorkspacePackagesBuilt.mjs';

function bundledGeneratorSourceRoots(view, generator) {
  const entry = BUNDLED_MANIFEST_GRAPH.entry;
  // The canonical workspace loader adds roots beside ordinary static imports.
  return [entry, ...[...generator.matchAll(
    /importCanonicalWorkspaceModule\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/gu,
  )].flatMap(([, name, subpath]) => {
    const resolved = view.resolveImport(entry, name + '/' + subpath);
    return resolved.kind === 'file' ? [resolved.path] : [];
  })];
}

function walkBundledGeneratorSources(view, roots, changed) {
  return rootsDependingOnSources({ roots, changed, view, runtimeOnly: true,
    // The source writer never requests --package-artifacts. An eager
    // import, even from this same module, remains a writer input.
    ignoreEdge: (path, importer, callback) => path === workspacePackageArtifactBuilder
      && importer === 'apps/cli/scripts/build-owned/bundledPlugins/runtimeWorkspaces.mjs'
      && callback === 'prepareCanonicalRuntimeWorkspacePackages',
    follow: (path, importer, callback) => !path.startsWith('packages/plugins/') && !isPluginProductOutput(path)
      && followBundledCommandImport(path, importer, callback),
  });
}

function bundledPluginSourceRoots(git, tree, bundled) {
  const pluginRoots = [...bundled.values()].map(({ root }) => root);
  if (!pluginRoots.length) return [];
  // A production import still follows test data even when it is not a root.
  return git(['ls-tree', '-r', '--name-only', '-z', tree, '--', ...pluginRoots])
    .toString().split('\0').filter(path => COMMIT_SOURCE_PATH.test(path) && !TEST_OR_DOC.test(path)
      && !/(?:\/src\/(?:.*\/)?fixtures\/|\.testSupport\.tsx?$)/u.test(path)
      && !isPluginTestSupportPath(path.replace(/^packages\/plugins\/[^/]+\//u, '')));
}

// Selecting a writer can return at the first affected root. A reservation
// needs the sibling inputs as well. Observe the same edges on the actual
// candidate before taking the ref lock.
function bundledPublicationInputs({ repo, git, tree, selected, inputs, walk }) {
  const observed = walk ?? { files: new Set(), missingDirectories: new Set() };
  const view = createRevisionViewReader(repo, { trackedOnly: true, observe: observed })(tree);
  const entry = BUNDLED_MANIFEST_GRAPH.entry;
  const generator = view.read(entry);
  if (!generator) return;
  if (!walk) {
    walkBundledGeneratorSources(view, bundledGeneratorSourceRoots(view, generator), [entry]);
    const bundled = bundledWorkspaceEntries(treeWorkspacePackages(git, tree, view.blobs.keys()));
    for (const name of bundled.keys()) {
      if (selected && !selected.has(name.replace(/^@happier-dev\//u, ''))) bundled.delete(name);
    }
    rootsDependingOnSources({ roots: bundledPluginSourceRoots(git, tree, bundled), changed: [entry],
      view, runtimeOnly: true, follow: followBundledCommandImport });
  }
  const direct = [...inputs.filter(path => view.blobs.has(path)), ...[...view.blobs.keys()].filter(path =>
    generatorReadsPath(generator, path))];
  return new Set([...direct, ...observed.files, ...observed.missingDirectories]);
}

async function bundledPluginsReadingSharedSource({ repo, git, base, tree, paths, bundled, mixedPacket, observe,
  readView = createRevisionViewReader(repo, { trackedOnly: true, observe }) }) {
  const result = new Set();
  const entry = BUNDLED_MANIFEST_GRAPH.entry;
  const candidate = readView(tree);
  // A deleted target can only be resolved in the parent. For a live target,
  // the candidate contains the changed import edges and all their inputs.
  const views = base && base !== tree && paths.some(path => !candidate.blobs.has(path))
    ? [candidate, readView(base)] : [candidate];
  let observedGenerator;
  for (const view of views) {
    const rev = view.tree;
    const generator = view.read(entry) ?? '';
    const generatorRoots = bundledGeneratorSourceRoots(view, generator);
    if (paths.some(path => generatorReadsPath(generator, path))) return new Set(bundled.keys());
    const runtimePaths = [];
    for (const path of paths) {
      if (!await sameSharedSourceRuntime(git, base, tree, path, mixedPacket)) runtimePaths.push(path);
    }
    if (!runtimePaths.length) {
      observedGenerator = undefined;
      continue;
    }
    if (walkBundledGeneratorSources(view, generatorRoots, runtimePaths).length) return new Set(bundled.keys());

    const affected = rootsDependingOnSources({
      roots: bundledPluginSourceRoots(git, rev, bundled), changed: runtimePaths, view,
      runtimeOnly: true, follow: followBundledCommandImport,
    });
    for (const file of affected) {
      const root = /^packages\/plugins\/[^/]+/u.exec(file)?.[0];
      if (root) result.add(root);
    }
    // Keep an observation only when every required traversal completes
    // with the same generator. A literal or generator hit exits early.
    observedGenerator = view === candidate || observedGenerator === generator ? generator : undefined;
  }
  if (observe && observedGenerator !== undefined) {
    observe.generator = observedGenerator;
    if (views.length > 1) observe.parent = base;
  }
  return new Set([...bundled].filter(([, { root }]) => result.has(root)).map(([name]) => name));
}

// Scripts do not redirect workspace imports. Compare the remaining fields in
// order because the first matching condition in an exports map wins.
function onlyWorkspaceScriptsChanged(git, base, path, workspaces) {
  if (!base) return false;
  try {
    const { scripts: before, ...previous } = JSON.parse(git(['cat-file', 'blob', `${base}:${path}`]));
    const current = workspaces.get(previous.name);
    if (!current || current.root !== posix.dirname(path)) return false;
    const { scripts: after, ...next } = current.manifest;
    return JSON.stringify(before) !== JSON.stringify(after) && JSON.stringify(previous) === JSON.stringify(next);
  } catch {
    return false;
  }
}

export async function planBundledManifestCheck({ repo, git = gitAt(repo), base, tree, paths, includeOutputChanges, observe, readView }) {
  const { selected, sharedRoots, generatorChanged, changedPaths } = selectBundledManifestChecks(paths, { includeOutputChanges });
  if (!selected.size && !sharedRoots.size && !generatorChanged) return;
  const graph = BUNDLED_MANIFEST_GRAPH;
  const { workspaceSourcePackageClosure } = await import(new URL('packages/cli-common/sourceRuntimeEntries.mjs', tooling).href);
  const workspaces = treeWorkspacePackages(git, tree);
  if (generatorChanged || sharedRoots.size) {
    const bundled = bundledWorkspaceEntries(workspaces);
    if (bundled.size) {
      // A package export map can redirect an import without touching either
      // resolved source file, so keep the workspace dependency check for it.
      // Keep these manifests in sharedSources for direct imports and generator reads.
      const packageManifests = new Set(paths.filter(path => path.endsWith('/package.json')
        && !(sharedRoots.has(posix.dirname(path)) && onlyWorkspaceScriptsChanged(git, base, path, workspaces))).map(posix.dirname));
      const generatorPackages = [...workspaces].filter(([, { root }]) =>
        !root.startsWith('packages/plugins/') && graph.commitInputs.workspaceRoots.test(root)).map(([name]) => name);
      const manifestAffects = names => packageManifests.size && [...workspaceSourcePackageClosure(workspaces, names)]
        .some(name => packageManifests.has(workspaces.get(name)?.root));
      const sharedSources = changedPaths.filter(path => sharedRoots.has(path.split('/').slice(0, 2).join('/')));
      let affected = [];
      if (generatorChanged || manifestAffects(generatorPackages)) {
        affected = bundled.keys();
      } else if (sharedSources.length) {
        affected = await bundledPluginsReadingSharedSource({
          repo, git, base, tree, paths: sharedSources, bundled, mixedPacket: selected.size > 0, observe, readView,
        });
      }
      for (const name of affected) selected.add(name.replace(/^@happier-dev\//u, ''));
      for (const name of bundled.keys()) {
        if (manifestAffects([name])) selected.add(name.replace(/^@happier-dev\//u, ''));
      }
    }
  }
  if (!selected.size) return;
  const selectedRoots = [...workspaces.keys()].filter(name => selected.has(name.replace(/^@happier-dev\//u, '')));
  const selectedClosure = workspaceSourcePackageClosure(workspaces, selectedRoots);
  // Capture the generator's CLI dependencies and the selected plugins' dependencies.
  // Leave out unrelated plugins pulled in by the CLI's full bundle.
  const packages = new Map([...workspaces].filter(([name, { root }]) =>
    !root.startsWith('packages/plugins/') || selectedClosure.has(name)));
  const roots = [...packages].filter(([, { root }]) => graph.commitInputs.workspaceRoots.test(root)
    || root === graph.preparationComponent).map(([name]) => name);
  const capturePaths = [...workspaceSourcePackageClosure(packages, roots)].map(name => packages.get(name).root);
  const harnessPaths = ['apps/stack/scripts', 'scripts', '.github/feature-policy',
    'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', '.npmrc', 'tsconfig.json', 'patches'];
  capturePaths.push(...trackedCapturePaths(git, tree, harnessPaths));

  return { capturePaths, selected, inputs: [...capturePaths, ...harnessPaths,
    ...(generatorChanged || sharedRoots.size ? ['packages/plugins'] : [])] };
}

function bundledManifestBaselineEnvironment(repo, base) {
  return base ? {
    HAPPIER_PUBLISHED_MANIFEST_REPOSITORY: repo,
    HAPPIER_PUBLISHED_MANIFEST_BASE: base,
  } : {};
}

async function prepareBundledManifestCheck({ repo, git = gitAt(repo), base, tree, paths, env = process.env, recordInputs,
  reportCandidateInputs, includeOutputChanges }) {
  const candidate = await planBundledManifestCheck({ repo, git, base, tree, paths, includeOutputChanges });
  recordInputs?.(candidate?.inputs ?? []);
  reportCandidateInputs?.();
  if (!candidate) return;
  const { capturePaths, selected } = candidate;
  const graph = BUNDLED_MANIFEST_GRAPH;
  const args = [...graph.args, ...[...selected].sort().flatMap(name => ['--workspace', name])];
  const run = async dir => {
    const result = await probeRuntimeImport({ entrypoint: join(dir, graph.entry),
      watchChild: watchBundledRenderer,
      nodeArgs: ['--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs'),
        ...graph.conditions.map(condition => `--conditions=${condition}`)],
      args,
      cwd: dir, env: { ...treeEnvironment(dir, env), ...bundledManifestBaselineEnvironment(repo, base) },
    });
    if (result.status === 'passed') return [];
    const detail = result.loadError.message.replaceAll(`${dir}/`, '');
    // Historical exact trees use this diagnostic from the generator's check
    // mode. A signal, spawn failure or other loader error remains incomplete.
    const invalid = 'Bundled plugin package validation failed:';
    if (result.exitCode === 1 && !result.signal && (detail === invalid || detail.startsWith(invalid + '\n'))) {
      return [{ finding: detail }];
    }
    if (result.loadError.name === 'BundledManifestDriftError') return detail.split(/\r?\n- /u).map(line => {
      const match = /^(?:generated manifest is stale: )?(apps\/cli\/assets\/bundled-plugin-manifests\/[a-z0-9-]+\.json)(?: ([a-f0-9]{64}))?$/u.exec(line);
      const finding = match?.[2] ? `generated manifest is stale: ${match[1]}` : line;
      return { finding, path: match?.[1], digest: match?.[2] };
    });
    throw new Error(`manifest writer did not complete (${result.signal ?? result.exitCode}): ${detail}`);
  };
  return { paths: capturePaths, graph, args, run, selected };
}

class BundledManifestPublicationValidationError extends Error {
  constructor(findings) {
    super(`bundled plugin generator failed:\n- ${findings.join('\n- ')}`);
    this.findings = findings;
  }
}

export async function planBundledManifestPublication({ repo, base, tree, paths, includeOutputChanges = false, selection }) {
  const git = gitAt(repo);
  const graph = BUNDLED_MANIFEST_GRAPH;
  if (!git(['ls-tree', '--name-only', tree, '--', graph.entry]).length) return;
  const candidate = selection ?? await planBundledManifestCheck({ repo, git, base, tree, paths, includeOutputChanges });
  if (!candidate) return;
  const manifestPath = id => `apps/cli/assets/bundled-plugin-manifests/${id}.json`;
  const outputs = [...treeWorkspacePackages(git, tree)].flatMap(([name, { root, manifest }]) => {
    const id = /^packages\/plugins\/([a-z0-9-]+)$/u.exec(root)?.[1];
    return id && candidate.selected.has(name.replace(/^@happier-dev\//u, '')) && bundledPluginPackageName(id, manifest)
      ? [manifestPath(id)] : [];
  });
  const retired = includeOutputChanges ? [...candidate.selected].flatMap(name => {
    const id = /^plugins-([a-z0-9-]+)$/u.exec(name)?.[1];
    if (!id) return [];
    const path = manifestPath(id);
    return !outputs.includes(path) && git(['ls-tree', '--name-only', tree, '--', path]).toString().trim() ? [path] : [];
  }) : [];
  if (!outputs.length && !retired.length) return;
  return { ...candidate, outputs, retired };
}

export async function renderBundledManifestPublication({ repo, base, tree, paths, env, installDir = repo, includeOutputChanges, recordInputs, selection }) {
  const candidate = await planBundledManifestPublication({ repo, base, tree, paths, includeOutputChanges, selection });
  if (!candidate) return;
  const git = gitAt(repo);
  const { outputs, retired, inputs, capturePaths } = candidate;
  recordInputs?.(inputs);
  try {
    const entries = outputs.length ? await regenerateCommitOutputs({
      repo, base, tree, outputs, env, installDir, capturePaths, recordInputs() {},
    }) : [];
    const files = entries.map(([path, entry]) => {
      if (!entry) throw new Error(`Bundled manifest generator did not produce ${path}`);
      return [path, git(['cat-file', 'blob', entry.blob]).toString('base64')];
    });
    return { inputs, files: [...files, ...retired.map(path => [path, null])] };
  } catch (error) {
    if (error instanceof BundledManifestPublicationValidationError) return { findings: error.findings, inputs };
    throw error;
  }
}

async function prepareManifestInputs(dir, repo, env) {
  const { deriveRevisionGeneratedInputs } = await import(new URL('apps/stack/scripts/build/source_revision.mjs', tooling).href);
  await deriveRevisionGeneratedInputs({ captureDir: dir, sourceDir: repo, env });
}

export async function readBundledManifestDrift({ repo, git = gitAt(repo), tree, env = process.env,
  reuseParentVerdict = false, reportParentCacheHit, ...options }) {
  const candidate = await prepareBundledManifestCheck({ repo, git, tree, env, ...options });
  if (!candidate) return [];
  const run = () => withMountedCommitTree({ repo, tree, installDir: repo, root: defaultRoot(),
    paths: bundledProjectionCapturePaths(git, tree, candidate.paths), env, timings: {}, waitForDependencies: false }, async ({ dir }) => {
    await prepareManifestInputs(dir, repo, env);
    return await candidate.run(dir);
  });
  return reuseParentVerdict
    ? await reuseBundledManifestParent({ repo, git, tree, env, capturePaths: candidate.paths,
      graph: candidate.graph, args: candidate.args, reportParentCacheHit }, run)
    : await run();
}

function isBundledManifestVerdict(rows) {
  return Array.isArray(rows) && rows.every(row => row && BUNDLED_MANIFEST_ASSET.test(row.path)
    && typeof row.finding === 'string' && (row.digest === undefined || /^[a-f0-9]{64}$/u.test(row.digest)));
}

async function reuseBundledManifestParent({ repo, git, tree, env, capturePaths, graph, args, reportParentCacheHit }, run) {
  const installed = () => installedInputIdentity(repo, env);
  const installation = await installed();
  const dir = installation && verifiedGraphCacheDirectory(defaultRoot(), 'bundled-manifest-parent-v1');
  if (!dir) return await run();

  // The exact tree pins all tracked inputs. The invocation pins the selected
  // generator and capture scope, and the installation pins borrowed tools.
  // Include policy and loader inputs, which can vary independently of the tree.
  const file = join(dir, createHash('sha256').update(JSON.stringify([
    git(['rev-parse', '--verify', `${tree}^{tree}`]).toString().trim(),
    [...new Set(capturePaths)].sort(), graph.entry, graph.conditions, args, installation,
    process.execPath, process.versions, process.platform, process.arch,
    env.HAPPIER_REQUIRE_FEATURE_POLICY, env.HAPPIER_EMBEDDED_POLICY_ENV,
    env.NODE_ENV, env.NODE_OPTIONS, env.NODE_PATH, env.TSX_TSCONFIG_PATH,
  ])).update(readFileSync(new URL('apps/stack/scripts/build/source_revision.mjs', tooling))).digest('hex'));
  const read = () => {
    const raw = readFileIfPresent(file);
    if (raw === null) return null;
    try {
      const verdict = JSON.parse(raw);
      if (isBundledManifestVerdict(verdict)) return verdict;
    } catch { /* An incomplete cache record is no verdict. */ }
    console.error('bundled manifest parent verdict cache contains an invalid record');
    return null;
  };
  const hit = async () => {
    const verdict = read();
    if (verdict === null || await installed() !== installation) return null;
    reportParentCacheHit?.();
    return verdict;
  };
  const cached = await hit();
  if (cached !== null) return cached;

  let readingParent = false;
  try {
    // Keep the generator deadline owned by the containing preparation. A
    // departed owner is reclaimed by the lock, and other keys run concurrently.
    return await withJsonOwnerFileLock(async () => {
      const cached = await hit();
      if (cached !== null) return cached;
      readingParent = true;
      const verdict = await run();
      if (!isBundledManifestVerdict(verdict) || await installed() !== installation) return verdict;
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify(verdict), { mode: 0o600 });
        renameSync(temporary, file);
      } catch (error) {
        console.error(`bundled manifest parent verdict cache write failed (${error.code ?? error.name})`);
        await rm(temporary, { force: true }).catch(() => {});
      }
      return verdict;
    }, { lockPath: `${file}.lock`, timeoutMs: Infinity, errorLabel: 'bundled manifest parent verdict' });
  } catch (error) {
    if (readingParent) throw error;
    console.error(`bundled manifest parent verdict cache unavailable (${error.code ?? error.name})`);
    return await run();
  }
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

const AUTO_APPROVAL_OUTPUT = 'packages/protocol/src/tools/autoApprovedNames.generated.ts';
const ACTION_ROUTING_ENTRY = 'packages/protocol/scripts/generateActionSpecFamilies.mjs';
const ACTION_ROUTING_OUTPUTS = [
  'packages/protocol/src/actions/actionSpecFamilies.generated.ts',
  'packages/protocol/src/actions/actionSpecFamiliesAsync.generated.ts',
  'packages/protocol/src/actions/actionRpcRegistrations.generated.ts',
];
const SDK_BROWSER_OUTPUT = SDK_ROOT + '/src/index.browser.ts';
const CATALOG_METADATA_ENTRY = SDK_ROOT + '/scripts/projectCatalogMetadata.mjs';
const SDK_API_SURFACE_ENTRY = SDK_ROOT + '/scripts/apiSurfaceCli.mjs';
const isRuntimeGeneratedOutput = path => path === AUTO_APPROVAL_OUTPUT || path === SDK_BROWSER_OUTPUT
  || path === SDK_TOOLCHAIN_OUTPUT || ACTION_ROUTING_OUTPUTS.includes(path);

export function isRollingGeneratedOutput(path) {
  return WEBSITE_REPLAY_OUTPUTS.has(path) || WORKFLOW_STARTERS_OUTPUTS.includes(path) || path === SDK_API_CENSUS;
}
const CLI_REPLAY_OUTPUT = /^(?:apps\/cli\/src\/plugins\/projection\/registry\/sources\/generatedBundled(?:PluginManifests|ActionCliHelp|CliHelpFacts|ActionCliCommandPaths)\.ts|apps\/cli\/assets\/bundled-plugin-manifests\/[a-z0-9-]+\.json)$/u;

const projectionRoot = fileURLToPath(tooling);
const bundledHostProjectionPaths = resolveGeneratorHostProjectionOutPaths(projectionRoot);
const bundledProductEntries = new Set([
  ...Object.values(bundledHostProjectionPaths),
  ...BUNDLED_VOICE_RUNTIME_PLATFORMS.map(platform => resolveBundledVoiceRuntimeProjectionOutPath(projectionRoot, platform)),
].map(path => relative(projectionRoot, path).split(/[\\/]/u).join('/')).concat([
  'apps/cli/src/plugins/projection/registry/sources/generatedBundledActionCliHelp.ts',
  'apps/cli/src/plugins/projection/registry/sources/generatedBundledCliHelpFacts.ts',
  'apps/cli/src/plugins/projection/registry/sources/generatedBundledActionCliCommandPaths.ts',
  'packages/agents/src/generated/agentIds.ts',
  'packages/agents/src/generated/bundledAgentDefinitions.ts',
  'packages/agents/src/generated/runtimeDescriptorReaders.ts',
  'packages/protocol/src/agents/codex/nativeHomePolicy.ts',
  'packages/protocol/src/agents/generated/sessionPresentationCompatV1.ts',
  'packages/protocol/src/agents/generated/externalSession/sources.ts',
  'packages/protocol/src/connect/generatedBuiltInLegacyConnectedAccountCompatibility.ts',
  'packages/protocol/src/generated/agents/bundledAgentIdentitiesV1.ts',
  'packages/protocol/src/generated/providers/agentProviderIdsV1.ts',
]));
const BUNDLED_REMOVED_PRODUCT = /^(?:apps\/cli\/src\/prompts\/assets\/generated\/pluginDescriptors|packages\/agents\/src\/(?:agentSettings\/generated\/bundledAgentSettings|generated\/sessionControlAdapters)|packages\/protocol\/src\/agents\/generated\/runtime\/(?:descriptorContributionsV1|descriptors\/[^/]+))\.ts$/u;
const isBundledProductEntry = path => bundledProductEntries.has(path) || BUNDLED_REMOVED_PRODUCT.test(path);
const isPluginTranslationOutput = path => path === PLUGIN_TRANSLATION_KEYS
  || (path.startsWith(PLUGIN_TRANSLATION_DIR + '/') && /^[a-zA-Z0-9-]+\.generated\.ts$/u.test(path.slice(PLUGIN_TRANSLATION_DIR.length + 1)));
const isPluginProductOutput = path => BUNDLED_MANIFEST_ASSET.test(path)
  || isBundledProductEntry(path) || isPluginTranslationOutput(path);
export const PROTOCOL_EXPORTS_MANIFEST = 'packages/protocol/package.json';
const isHostModuleProjection = path => /^packages\/protocol\/src\/plugins\/ui\/hostProvidedProtocol(?:ModuleLoaders|Modules|Subpaths)\.generated\.ts$/u.test(path);
const isStandaloneProductOutput = path => standaloneProductProjections.some(({ outputs }) => outputs.includes(path));

// A repair names the outputs it needs. Other writers stay with the rolling publisher.
const needs = (outputs, owns) => !outputs || outputs.some(owns);

/** Paths whose whole contents belong to one of the registered writers. */
export function isRegisteredGeneratedOutput(path) {
  return isRollingGeneratedOutput(path) || isRuntimeGeneratedOutput(path) || isActionDtoOutput(path)
    || isPluginProductOutput(path) || isHostModuleProjection(path) || isStandaloneProductOutput(path)
    || isWebsiteSliceOutput(path);
}

/** Installs refuse a stale provider schema, so these copies land with the schema change that needs them. */
export function isServerSchemaOutput(path) {
  return SERVER_SCHEMA_SYNC.outputs.includes(path);
}

export function isProductGeneratedOutput(path) {
  return !isRollingGeneratedOutput(path) && (isRuntimeGeneratedOutput(path) || isActionDtoOutput(path)
    || isPluginProductOutput(path) || isStandaloneProductOutput(path)
    || (!TEST_OR_DOC.test(path) && /(?:\.generated\.(?:(?:d\.)?[cm]?[jt]sx?|json)$|\/generated(?:\/|\.ts$))/u.test(path)));
}

function generatedOutputProducer(path) {
  if (path === SDK_API_CENSUS) return 'sdk-api';
  if (WEBSITE_REPLAY_OUTPUTS.has(path)) return 'website';
  if (CLI_REPLAY_OUTPUT.test(path)) return 'cli';
  if (isActionDtoOutput(path)) return 'dto';
}

export function isCommitRegenerableOutput(path) {
  return generatedOutputProducer(path) !== undefined || isStandaloneProductOutput(path);
}

function sourceSnapshot(root) {
  const snapshot = new Map();
  function visit(parent) {
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const file = join(parent, entry.name);
      if (entry.isDirectory()) {
        visit(file);
        continue;
      }
      const info = lstatSync(file, { bigint: true });
      snapshot.set(relative(root, file).split('\\').join('/'), {
        stamp: [info.ino, info.size, info.mode, info.mtimeNs, info.ctimeNs].join(':'),
        mode: info.isFile() ? (info.mode & 0o111n ? '100755' : '100644') : null,
      });
    }
  }
  visit(root);
  return snapshot;
}

function verifyRendererWrites(before, after, owns) {
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(path)?.stamp !== after.get(path)?.stamp && (!owns(path) || after.get(path)?.mode === null)) {
      throw new Error(`generator wrote an unexpected path: ${path}`);
    }
  }
}

/** Render only the families the frozen packet carries. The caller publishes
 * only the named, producer-owned files from this disposable source capture. */
export async function regenerateCommitOutputs({ repo, base, tree, outputs = [], env, recordInputs = () => {}, installDir = repo, capturePaths }) {
  const git = gitAt(repo);
  // The Action writer can project outside the SDK. It claims remaining
  // requested paths only if its exact output inventory includes them.
  const replayProducer = path => generatedOutputProducer(path) ?? 'dto';
  const families = new Set(outputs.map(replayProducer));
  const website = families.has('website');
  const cli = families.has('cli');
  const dto = families.has('dto');
  const sdkApi = families.has('sdk-api');
  const workspaces = treeWorkspacePackages(git, tree);
  const { workspaceSourcePackageClosure } = await import(new URL('packages/cli-common/sourceRuntimeEntries.mjs', tooling).href);
  const roots = ['@happier-dev/cli-common', '@happier-dev/protocol', ...workspaces,
    ...(website ? ['@happier-dev/deployment-protocol', '@happier-dev/brand'] : []),
    ...(dto ? ['@happier-dev/plugin-sdk'] : []),
    ...(cli ? [...workspaces].filter(([, { root }]) => root === 'apps/cli'
      || BUNDLED_MANIFEST_GRAPH.commitInputs.workspaceRoots.test(root)).map(([name]) => name) : [])];
  const closure = [...workspaceSourcePackageClosure(workspaces, roots)].map(name => workspaces.get(name).root);
  const inputs = capturePaths ?? [...new Set([...closure, ...PROTOCOL_POLICY_INPUTS, ...outputs,
    'packages/cli-common/registerSourceRuntime.mjs', 'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml',
    'tsconfig.json', 'patches',
    ...(sdkApi ? generatedOutputInputs(git, tree, { api: true }) : []),
    ...(website ? [...WEBSITE_ACTION_CATALOG_PATHS, 'apps/website/package.json', 'apps/cli/package.json'] : []),
    ...(dto ? ['scripts/workspaces', 'apps/stack/scripts/utils/proc/runtimeImportProbe.mjs'] : []),
    ...(cli ? ['apps/stack/scripts', 'scripts', 'packages/plugins'] : [])])];
  recordInputs(inputs);
  const paths = trackedCapturePaths(git, tree, inputs);
  return await withMountedCommitTree({ repo, tree, installDir, root: defaultRoot(), env, timings: {},
    waitForDependencies: false, paths: cli ? bundledProjectionCapturePaths(git, tree, paths) : paths,
  }, async ({ dir }) => {
    const run = async (entry, args, { cwd = dir, runnerEnv = treeEnvironment(dir, env) } = {}) => {
      const result = await probeRuntimeImport({ entrypoint: join(dir, entry),
        watchChild: entry === BUNDLED_MANIFEST_GRAPH.entry ? watchBundledRenderer : undefined,
        nodeArgs: ['--conditions=happier-source', '--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs')],
        args, cwd, env: runnerEnv });
      if (result.status !== 'passed') {
        throw new Error(`generator ${entry} failed (${result.signal ?? result.exitCode}): ${result.loadError?.message ?? result.status}`);
      }
    };
    let before = sourceSnapshot(dir);
    const { writeEmbeddedFeaturePolicies, EMBEDDED_FEATURE_POLICIES_OUTPUT } =
      await import(pathToFileURL(join(dir, PROTOCOL_POLICY_INPUTS[0])).href);
    await writeEmbeddedFeaturePolicies({ repoRoot: dir, env });
    verifyRendererWrites(before, sourceSnapshot(dir), path => path === EMBEDDED_FEATURE_POLICIES_OUTPUT);
    const results = new Map();
    const retain = (family, root, files, paths = outputs.filter(path => replayProducer(path) === family)) => {
      for (const path of paths) {
        const mode = files.get(path)?.mode;
        results.set(path, mode ? { mode, blob: git(['hash-object', '-w', '--stdin'], readFileSync(join(root, path))).toString().trim() } : null);
      }
    };
    if (sdkApi) {
      before = sourceSnapshot(dir);
      await run(`${SDK_ROOT}/scripts/apiSurfaceCli.mjs`, ['--write-source-api']);
      const after = sourceSnapshot(dir);
      verifyRendererWrites(before, after, path => path === SDK_API_CENSUS);
      retain('sdk-api', dir, after);
    }
    if (dto) {
      before = sourceSnapshot(dir);
      const graph = ENTRY_GRAPHS.find(graph => graph.id === ACTION_DTO_GRAPH);
      await run(graph.entry, ['--write'], { cwd: join(dir, graph.cwd),
        runnerEnv: pluginSdkPreparedScriptEnv(treeEnvironment(dir, env)) });
      const after = sourceSnapshot(dir);
      const declared = readActionDtoOutputInventory(dir);
      const owns = path => declared.has(path) || (!after.has(path) && isActionDtoOutput(path));
      verifyRendererWrites(before, after, owns);
      for (const path of outputs) {
        if (replayProducer(path) === 'dto' && !declared.has(path)) {
          throw new Error(`Action generator did not declare requested output: ${path}`);
        }
      }
      retain('dto', dir, after);
    }
    if (cli) {
      const staging = await mkdtemp(join(dirname(dir), 'generated-cli-'));
      try {
        before = sourceSnapshot(dir);
        const graph = BUNDLED_MANIFEST_GRAPH;
        await run(graph.entry, ['--root', dir, '--mode', 'write', '--daemon-projections', '--daemon-output-root', staging],
          { runnerEnv: { ...treeEnvironment(dir, env), ...bundledManifestBaselineEnvironment(repo, base) } });
        verifyRendererWrites(before, sourceSnapshot(dir), () => false);
        const { parseBundledPluginPublicationFailures } =
          await import(new URL('packages/cli-common/bundledPluginPublicationPolicy.mjs', tooling).href);
        const { resolveBundledPluginPublicationFailuresPath } = await import('./bundledPluginPublicationFailure.mjs');
        const report = resolveBundledPluginPublicationFailuresPath(staging);
        const failurePath = relative(staging, report).split('\\').join('/');
        const staged = sourceSnapshot(staging);
        verifyRendererWrites(new Map(), staged, path => CLI_REPLAY_OUTPUT.test(path) || path === failurePath
          || /^packages\/plugins\/[a-z0-9-]+\/\.happier-plugin\/plugin\.json$/u.test(path));
        const failures = parseBundledPluginPublicationFailures(readFileSync(report, 'utf8'));
        if (failures.length) {
          const diagnostics = failures.map(({ packageName, diagnostic }) => {
            const detail = diagnostic.message.replaceAll(`${dir}/`, '');
            return `${packageName}: ${isPublicRuntimeImportDiagnostic(detail) ? detail : diagnostic.code}`;
          });
          throw new BundledManifestPublicationValidationError(diagnostics);
        }
        retain('cli', staging, staged);
        if (website) {
          for (const [path, entry] of results) {
            if (!CLI_REPLAY_OUTPUT.test(path)) continue;
            const target = join(dir, path);
            if (entry) {
              await mkdir(dirname(target), { recursive: true });
              writeFileSync(target, readFileSync(join(staging, path)));
            } else {
              await rm(target, { force: true });
            }
          }
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
    if (website) {
      before = sourceSnapshot(dir);
      await run(WEBSITE_ACTION_CATALOG_ENTRY, []);
      const after = sourceSnapshot(dir);
      verifyRendererWrites(before, after, path => WEBSITE_REPLAY_OUTPUTS.has(path));
      retain('website', dir, after);
    }
    return [...results];
  });
}


function sdkGeneratedOutputFindings(result, dir) {
  const { name, message = 'No producer diagnostic' } = result.loadError ?? {};
  if (name === 'SdkGeneratedOutputDriftError' && result.exitCode === 1 && !result.signal
    && /^(?:[0-9a-f]{2})+(?:,(?:[0-9a-f]{2})+)*$/u.test(message)) {
    const paths = message.split(',').map(path => Buffer.from(path, 'hex').toString('utf8'));
    if (paths.every(path => path === SDK_TOOLCHAIN_OUTPUT || path === `${SDK_ROOT}/API.md`
      || path === `${SDK_ROOT}/src/index.browser.ts`)) return paths;
  }
  throw new Error(`SDK projection writer did not complete (${result.signal ?? result.exitCode}): ${message.replaceAll(`${dir}/`, '')}`);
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

export async function checkCommitGeneratedOutputFreshness(options) {
  return await (await prepareCommitGeneratedOutputFreshness(options))();
}

export async function prepareCommitGeneratedOutputFreshness(options) {
  const prepared = await prepareGeneratedOutputCheck(options);
  const { env } = options;
  return prepared ? () => withMountedCommitTree(prepared.context, async ({ dir }) => {
    await prepareGeneratedOutputInputs(dir, env);
    return await prepared.run(dir);
  }) : () => [];
}

async function prepareGeneratedOutputInputs(dir, env) {
  const featurePolicyWriter = join(dir, PROTOCOL_POLICY_INPUTS[0]);
  const { writeEmbeddedFeaturePolicies } = await import(pathToFileURL(featurePolicyWriter).href);
  await writeEmbeddedFeaturePolicies({ repoRoot: dir, env });
}

function registeredGeneratedOutputChecks(git, tree, paths, base) {
  return selectGeneratedOutputChecks(paths, path => git(['ls-tree', '--name-only', tree, '--', path]).length > 0, { git, base, tree });
}

const PLUGIN_TRANSLATION_DIR = 'apps/ui/sources/text/bundledPluginTranslations';
const PLUGIN_TRANSLATION_KEYS = 'apps/ui/sources/text/bundledPluginTranslationKeys.generated.ts';
const PLUGIN_TRANSLATION_INPUT = /^packages\/plugins\/[^/]+\/(?:package\.json$|src\/manifest\.ts$|.*(?:\/|^)(?:i18n|locales?|translations?)(?:\/|\.)|.*\.json$)/u;

function pluginTranslationSourcesTouched(repo, base, tree, paths, conservative) {
  const sources = paths.filter(path => !TEST_OR_DOC.test(path));
  if (sources.some(path => PLUGIN_TRANSLATION_INPUT.test(path) || path.startsWith('apps/cli/scripts/build-owned/'))) return true;
  const roots = [...new Set(sources.flatMap(path => {
    const packageRoot = /^packages\/plugins\/[^/]+\//u.exec(path)?.[0];
    return packageRoot ? [packageRoot + 'src/manifest.ts'] : [];
  }))];
  if (!roots.length) return false;
  if (conservative) return true;
  const readView = createRevisionViewReader(repo, { trackedOnly: true });
  const depends = revision => rootsDependingOnSources({ roots, changed: sources, view: readView(revision),
    follow: path => path.startsWith('packages/plugins/'),
  }).length > 0;
  return depends(tree) || depends(base);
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
    capture: ['apps/website/package.json', 'apps/website/src', 'apps/website/tsconfig.json',
      'apps/website/worker/email/links.ts', 'apps/website/worker/email/encoding.ts'],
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

function runtimeGeneratedSelection(repo, git, base, tree, paths, conservative) {
  const contains = path => [tree, base].some(revision =>
    git(['ls-tree', '--name-only', revision, '--', path]).length > 0);
  const archivesDiffer = paths.some(path => /(?:^|\/)\.gitattributes$/u.test(path));
  const actionCatalogChanged = archivesDiffer || actionDtoPathsTouched(paths, { git, base, tree });
  return {
    translations: (archivesDiffer || paths.some(isPluginTranslationOutput) || pluginTranslationSourcesTouched(repo, base, tree, paths, conservative))
      && contains(PLUGIN_TRANSLATION_KEYS) && contains(BUNDLED_MANIFEST_GRAPH.entry),
    routes: (actionCatalogChanged || paths.includes(ACTION_ROUTING_ENTRY)) && contains(ACTION_ROUTING_ENTRY),
    toolchain: (archivesDiffer || sdkToolchainPathsTouched(paths)) && contains(SDK_TOOLCHAIN_ENTRY),
    metadata: actionCatalogChanged && contains(CATALOG_METADATA_ENTRY)
      && (canDeferSdkDeclarations(paths) || !contains(ACTION_TYPE_MAP_ENTRY)),
    api: (archivesDiffer || sdkApiPathsTouched(paths)) && contains(SDK_BROWSER_OUTPUT) && contains(SDK_API_SURFACE_ENTRY),
  };
}

const isAppSource = path => path.startsWith('apps/ui/sources/') || path.startsWith('apps/server/sources/')
  || path.startsWith('apps/cli/src/');

// A consumer can land with its Protocol producer. The writer selection still
// covers the whole packet, including App paths that select their own outputs.
const isProtocolSourcePacket = paths => paths.some(path => path.startsWith('packages/protocol/src/'))
  && paths.every(path => TEST_OR_DOC.test(path) || path.startsWith('packages/protocol/src/') || isAppSource(path));

function runtimeGenerationScope(selected, standalone, paths) {
  // The router, approval metadata and SDK methods read the Action catalog
  // without running the SDK declaration compiler.
  if (standalone.every(({ entry }) => entry === sdkActionsEntry)
    && selected.metadata && !selected.translations && !selected.api && !selected.toolchain
    && isProtocolSourcePacket(paths)) return 'scoped';
  if (Object.values(selected).some(Boolean)) return 'full';
  if (!standalone.length) return 'none';
  if (standalone.length === 1 && standalone[0].entry === websiteSliceEntry
    && paths.every(path => path.startsWith(websiteOverlayRoot) || standalone[0].outputs.includes(path))) return 'scoped';
  // App sources can travel with their docs and the regenerated copy. A second producer
  // (including schema sync or font coverage) still needs full preparation.
  return standalone.length === 1 && standalone[0].scoped
    && paths.every(path => standalone[0].outputs.includes(path)
      || isAppSource(path) || path.startsWith('apps/docs/content/docs/')) ? 'scoped' : 'full';
}

const isPluginSource = path => /^packages\/plugins\/[a-z0-9-]+\/src\//u.test(path);

function runtimeInputScope({ repo, base, tree, paths, outputs, inputs = [], git = gitAt(repo), conservative, inlinePaths }) {
  if (recordedGeneratedInputsChanged(inputs, paths)) return 'full';
  // Named outputs fix the set of writers, so a parent cannot select another one.
  if (outputs) return 'none';
  // A parent's SDK declarations select their own writers, not the packet's.
  // Any inline writer that reads the SDK already matched its recorded inputs.
  if (inlinePaths) paths = paths.filter(path => !isSdkActionDtoOutput(path) || inlinePaths.includes(path));
  const selected = runtimeGeneratedSelection(repo, git, base, tree, paths, conservative);
  // An unrelated parent's plugin edit can trigger its own translations. Only
  // invalidate inline writers if this packet can also select translations.
  if (inlinePaths && selected.translations) {
    selected.translations = runtimeGeneratedSelection(repo, git, base, tree, inlinePaths, true).translations;
  }
  return runtimeGenerationScope(selected, selectStandaloneProductProjections(git, tree, paths, inlinePaths), paths);
}

export function runtimeGeneratedInputsChanged(options) {
  return runtimeInputScope(options) !== 'none';
}

export async function renderRuntimeGeneratedOutputs({ repo, base, tree, paths, outputs, env, translations = true, scopedOnly, recordRefusedInputs }) {
  const git = gitAt(repo);
  const selected = runtimeGeneratedSelection(repo, git, base, tree, paths);
  selected.translations &&= translations && needs(outputs, isPluginTranslationOutput);
  selected.routes &&= needs(outputs, path => ACTION_ROUTING_OUTPUTS.includes(path));
  selected.metadata &&= needs(outputs, path => path === AUTO_APPROVAL_OUTPUT);
  selected.api &&= needs(outputs, path => path === SDK_BROWSER_OUTPUT);
  selected.toolchain &&= needs(outputs, path => path === SDK_TOOLCHAIN_OUTPUT);
  const standalone = selectStandaloneProductProjections(git, tree, paths)
    .filter(projection => needs(outputs, path => projection.outputs.includes(path)));
  const scope = runtimeGenerationScope(selected, standalone, paths);
  if (scope === 'none') return { files: [], inputs: [], verified: () => false };
  if (scopedOnly && scope === 'full') return { requiresFullPreparation: true };

  const workspaces = standalone.flatMap(({ workspaceInputs = [] }) => workspaceInputs);
  const inputs = [...new Set([...generatedOutputInputs(git, tree, { ...selected, workspaces }),
    ...standalone.flatMap(({ entry, inputs, outputs, capture = [] }) => [entry, ...inputs, ...outputs, ...capture])])];
  const archivePaths = trackedCapturePaths(git, tree, inputs);
  const timings = {};
  const files = await withMountedCommitTree({ repo, tree, installDir: repo, root: defaultRoot(), env,
    timings, waitForDependencies: false,
    paths: selected.translations ? bundledProjectionCapturePaths(git, tree, archivePaths) : archivePaths,
  }, async ({ dir }) => {
    const generated = [];
    const recordProcessRefusal = (result, observed) => {
      if (result.exitCode === 1 && !result.signal) recordRefusedInputs?.(observed());
    };
    if (selected.routes || selected.metadata || selected.translations || standalone.some(({ requiresFeaturePolicies }) => requiresFeaturePolicies)) {
      await prepareGeneratedOutputInputs(dir, env);
    }
    if (selected.translations) {
      const result = await probeRuntimeImport({
        entrypoint: join(dir, BUNDLED_MANIFEST_GRAPH.entry),
        watchChild: watchBundledRenderer,
        nodeArgs: ['--conditions=happier-source', '--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs')],
        args: ['--write-commit-translations'], cwd: dir, env: treeEnvironment(dir, env),
      });
      if (result.status !== 'passed') {
        recordProcessRefusal(result, () => generatedOutputInputs(git, tree, { translations: true }));
        throw new Error('Bundled plugin translation projection failed: '
          + (result.loadError?.message.replaceAll(dir + '/', '') ?? result.signal ?? result.exitCode));
      }
      const localeDir = join(dir, PLUGIN_TRANSLATION_DIR);
      const locales = existsSync(localeDir) ? readdirSync(localeDir) : [];
      for (const path of [PLUGIN_TRANSLATION_KEYS, ...locales
        .filter(name => /^[a-zA-Z0-9-]+\.generated\.ts$/u.test(name)).sort().map(name => PLUGIN_TRANSLATION_DIR + '/' + name)]) {
        generated.push([path, readFileSync(join(dir, path), 'utf8')]);
      }
    }
    if (selected.routes) {
      const { renderCatalogOutputs } = await import(pathToFileURL(join(dir, ACTION_ROUTING_ENTRY)).href);
      const start = performance.now();
      let outputs;
      try {
        outputs = renderCatalogOutputs();
      } catch (error) {
        if (!error?.code) recordRefusedInputs?.(generatedOutputInputs(git, tree, {}));
        throw error;
      }
      timings.actionRoutingMs = Math.round(performance.now() - start);
      for (const path of ACTION_ROUTING_OUTPUTS) {
        const file = join(dir, path);
        const content = outputs.get(file);
        if (typeof content !== 'string' || !content) throw new Error('Empty runtime projection: ' + path);
        writeFileSync(file, content);
        generated.push([path, content]);
      }
    }
    if (selected.metadata) {
      const { projectCatalogMetadata } = await import(pathToFileURL(join(dir, CATALOG_METADATA_ENTRY)).href);
      try {
        const { outputs } = await projectCatalogMetadata({ repoRoot: dir });
        generated.push([AUTO_APPROVAL_OUTPUT, outputs.get(join(dir, AUTO_APPROVAL_OUTPUT))]);
      } catch (error) {
        if (!error?.code) recordRefusedInputs?.(generatedOutputInputs(git, tree, { metadata: true }));
        throw error;
      }
    }
    if (selected.api) {
      const { projectTrackedBrowserSource } = await import(pathToFileURL(join(dir, SDK_API_SURFACE_ENTRY)).href);
      try {
        generated.push([SDK_BROWSER_OUTPUT, await projectTrackedBrowserSource({ packageRoot: join(dir, SDK_ROOT) })]);
      } catch (error) {
        // Browser publication reads package-local specs. Unrelated plugin
        // inspection inputs must not keep an invalid spec in preparation.
        if (error instanceof SyntaxError) recordRefusedInputs?.(generatedOutputInputs(git, tree, { api: true }));
        throw error;
      }
    }
    if (selected.toolchain) {
      const result = await probeRuntimeImport({ entrypoint: join(dir, SDK_TOOLCHAIN_ENTRY),
        nodeArgs: ['--conditions=happier-source', '--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs')],
        args: ['--write-source-output'], cwd: dir, env: treeEnvironment(dir, env),
      });
      if (result.status !== 'passed') {
        recordProcessRefusal(result, () => generatedOutputInputs(git, tree, { toolchain: true }));
        throw new Error('SDK public toolchain projection failed: ' + (result.loadError?.message ?? result.signal ?? result.exitCode));
      }
      generated.push([SDK_TOOLCHAIN_OUTPUT, readFileSync(join(dir, SDK_TOOLCHAIN_OUTPUT), 'utf8')]);
    }
    for (const { entry, args, inputs, outputs, capture = [] } of standalone) {
      const result = await probeRuntimeImport({ entrypoint: join(dir, entry),
        nodeArgs: ['--conditions=happier-source', '--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs')],
        args, cwd: dir, env: treeEnvironment(dir, env),
      });
      if (result.status !== 'passed') {
        recordProcessRefusal(result, () => [entry, ...inputs, ...outputs, ...capture]);
        throw new Error(`${outputs.join(', ')}: ` + (result.loadError?.message ?? result.signal ?? result.exitCode));
      }
      for (const path of outputs) generated.push([path, readFileSync(join(dir, path), 'utf8')]);
    }
    for (const [path, content] of generated) {
      if (typeof content !== 'string' || !content) throw new Error('Empty runtime projection: ' + path);
    }
    return generated;
  });
  const verified = path => (selected.translations && isPluginTranslationOutput(path))
    || (selected.routes && ACTION_ROUTING_OUTPUTS.includes(path)) || (selected.metadata && path === AUTO_APPROVAL_OUTPUT)
    || (selected.api && path === SDK_BROWSER_OUTPUT) || (selected.toolchain && path === SDK_TOOLCHAIN_OUTPUT)
    || standalone.some(({ outputs }) => outputs.includes(path));
  return { files, inputs, verified, actionRoutingMs: timings.actionRoutingMs };
}

// The workspace tooling directory supplies production helpers to the writers.
// An explicit input (or a wider capture such as the plugin writer's scripts tree) still wins.
const workspaceToolTest = path => path.startsWith('scripts/workspaces/') && TEST_FILE_RE.test(path);

export function recordedGeneratedInputsChanged(inputs, paths) {
  return paths.some(path => /(?:^|\/)\.gitattributes$/u.test(path)
    || inputs.some(input => path === input || (path.startsWith(input + '/')
      && (input !== 'scripts/workspaces' || !workspaceToolTest(path)))));
}

export async function rollingGeneratedInputsChanged({ repo, base, tree, paths, inputs, publishFirst, conservative, git = gitAt(repo) }) {
  if (recordedGeneratedInputsChanged(inputs, paths) || paths.some(publishFirst ? isRegisteredGeneratedOutput : isRollingGeneratedOutput)) return true;
  const { website, workflowStarters, api, dto, protocolExports } = registeredGeneratedOutputChecks(git, tree, paths, base);
  if (website || workflowStarters || api || dto) return true;
  if (!publishFirst) return false;
  if (!base || protocolExports || runtimeGeneratedInputsChanged({ repo, git, base, tree, paths, conservative })) return true;
  if (conservative) {
    const { selected, sharedRoots, generatorChanged } = selectBundledManifestChecks(paths);
    return selected.size > 0 || sharedRoots.size > 0 || generatorChanged;
  }
  return Boolean(await planBundledManifestCheck({ repo, base, tree, paths, includeOutputChanges: true }));
}

// Other writers share the capture but do not contribute to the SDK census.
export function rollingApiInputsChanged(repo, tree, paths) {
  return sdkApiPathsTouched(paths) || paths.some(path => path.endsWith('/package.json') || /^[^/]+\.(?:json|d\.[cm]?ts)$/u.test(path))
    || recordedGeneratedInputsChanged(
      [...generatedOutputInputs(gitAt(repo), tree, { api: true }), 'pnpm-lock.yaml', 'patches', '.npmrc'],
      paths.filter(path => !path.startsWith('packages/protocol/src/') || !TEST_FILE_RE.test(path)));
}

export const isRollingDeferredProductOutput = path => isActionDtoOutput(path) && !isRuntimeGeneratedOutput(path);

function needsInlineDto(git, tree, paths, rollingOwnsOutputs) {
  return !(rollingOwnsOutputs && canDeferSdkDeclarations(paths)
    && git(['ls-tree', '--name-only', tree, '--', CATALOG_METADATA_ENTRY]).length);
}

export async function publicationRenderScope({ repo, base, tree, paths }) {
  const git = gitAt(repo);
  const { selected, sharedRoots, generatorChanged, changedPaths: sources } = selectBundledManifestChecks(paths);
  if (selected.size === 1 && sources.some(isPluginSource)) {
    // Ask the renderer's own membership resolver. A retired or unbundled
    // workspace can fall back to a full projection even with one source edit.
    const publication = await planBundledManifestPublication({ repo, base, tree, paths, selection: { selected } });
    if (publication?.outputs.length === selected.size) {
      // The selected writer already verifies its supplied manifest. Only the
      // remaining companions can select a second writer.
      const companions = sources.filter(path => !isPluginSource(path) && !publication.outputs.includes(path));
      if (!companions.length || await publicationRenderScope({ repo, base, tree, paths: companions }) === 'none') return 'scoped';
    }
  }
  if (selected.size || generatorChanged || paths.some(isPluginProductOutput)) return 'full';
  const { dto, protocolExports } = registeredGeneratedOutputChecks(git, tree, paths, base);
  if (dto && (!protocolExports || needsInlineDto(git, tree, paths, true))) return 'full';
  const scope = runtimeInputScope({ repo, base, tree, paths, git });
  if (protocolExports) {
    if (scope === 'full') return 'full';
    // Let the bundled renderer select the actual readers on the replayed tree,
    // just as for other shared sources. It escalates before a multi-plugin run.
    if (isProtocolSourcePacket(sources)) return 'scoped';
    return sources.length === 1 && await sameSharedSourceRuntime(git, base, tree, sources[0]) ? 'scoped' : 'full';
  }
  // A shared edit can reach a plugin through an import. Use scoped admission
  // for selection, and return to full preparation if multiple plugins read it.
  return scope === 'none' && sharedRoots.size && git(['ls-tree', '--name-only', tree, '--', BUNDLED_MANIFEST_GRAPH.entry]).length
    ? 'scoped' : scope;
}

// An empty selection can retain a deletion's two walks by comparing both revisions.
function completedBundledWalk(observe, { allowParent = false } = {}) {
  if (observe?.generator === undefined || (observe.parent && !allowParent)) return;
  const { files, missingDirectories, generator, parent } = observe;
  return { files, missingDirectories, generator, parent };
}

function compareBundledReplayInputs(previous, changes) {
  const moved = changes.map(({ path }) => path).filter(path => recordedGeneratedInputsChanged(previous.inputs, [path]));
  if (!moved.length) return { reuse: true };
  const direct = previous.inputs.filter(input => !['apps/cli', 'apps/ui', 'apps/stack/scripts', 'scripts'].includes(input));
  // The CLI's dev dependencies include live QA fixture data. Follow imports
  // and generator reads for these leaves too, without relaxing config inputs.
  const fixtureData = path => /^packages\/tests\/src\/testkit\/liveQa\/fixtures\/.*\.(?:json|txt)$/u.test(path)
    && !COMMIT_RESOLUTION_CONFIG.test(path);
  const { generatorChanged, sharedRoots, changedPaths } = selectBundledManifestChecks(moved);
  if (generatorChanged
    || moved.some(path => (!COMMIT_SOURCE_PATH.test(path) && path !== SDK_API_CENSUS && !fixtureData(path)) || isPluginProductOutput(path))) return;
  // Follow the same shared source roots as initial selection. The fresh
  // walk below resolves additions and deletions against the relevant tree.
  const walkedEdits = new Set(changes.filter(({ status, path }) => status === 'M'
    && (path.startsWith('scripts/workspaces/') || path === 'scripts/git/commitFromPrivateIndex.mjs'))
    .map(({ path }) => path));
  // SDK and Protocol captures include rolling type declarations. Keep them in the
  // runtime import walk below, but the manifest writer does not read them directly.
  // Workspace devDependencies also capture test launchers, helpers and E2E suites.
  // Check their source through the same import walk and literal inputs below.
  // Only standalone inputs invalidate directly. Keep all moved files in the
  // graph below so a test imported by production still reaches its readers.
  const other = changedPaths.filter(path => !isPluginSource(path) && !isRollingDeferredProductOutput(path) && path !== SDK_API_CENSUS
    && !(/^packages\/[^/]+\/src\//u.test(path) && sharedRoots.has(path.split('/').slice(0, 2).join('/')))
    && !walkedEdits.has(path)
    && !/^packages\/tests\/(?:scripts|src\/testkit|suites)\//u.test(path));
  if (recordedGeneratedInputsChanged(direct, other)
    || other.some(path => !/^(?:apps\/(?:cli\/src|ui\/sources|stack\/scripts)\/|scripts\/(?:(?:board|release|pipeline|testing)\/|workspaces\/commit))/u.test(path))) return;
  // Reuse a completed full dependency walk only for edits to existing
  // shared sources it never read. Added or removed paths can change resolution.
  if (previous.walk && changes.every(({ status }) => status === 'M')
    && moved.every(path => COMMIT_SOURCE_PATH.test(path) && !isPluginSource(path) && !previous.walk.files.has(path)
      && !generatorReadsPath(previous.walk.generator, path))) return { reuse: true };
  return { moved, changedPaths };
}

// Only use a complete source observation from this exact parent under the ref lock.
export function canReuseObservedBundledOutputs(previous, head, changes) {
  return previous?.publicationBase === head && previous.walk && previous.selected?.size !== 0
    && !changes.some(({ path }) => BUNDLED_MANIFEST_ASSET.test(path))
    && compareBundledReplayInputs(previous, changes)?.reuse === true;
}

// A retry may have captured entire apps just to resolve imports. Compare the
// actual merged trees so imports added by the packet participate in replay.
async function planBundledReplay({ repo, git, base, tree, paths, previous, toolingReloaded }) {
  if (!previous?.sourceTree || previous.sourcePaths.symmetricDifference(new Set(paths)).size) return;
  const changes = commitChangedPaths({ repo, base: previous.sourceTree, tree });
  // A reloaded planner cannot inherit observations produced by changed
  // planning code. An edit to the artifact builder is still checked against
  // the source writer's reachable imports below.
  if (toolingReloaded && changes.some(({ path, status }) => path.startsWith('scripts/workspaces/')
    && path !== 'scripts/workspaces/commitGate.mjs' && !TEST_OR_DOC.test(path)
    && !(status === 'M' && path === workspacePackageArtifactBuilder))) return;
  // An empty selection has no outputs to replay. It stays empty only while
  // the complete reverse walk still describes the same import graph.
  if (previous.selected?.size === 0) {
    const walk = previous.walk;
    if (!walk?.missingDirectories) return;
    const compared = walk.parent
      ? [...changes, ...commitChangedPaths({ repo, base: walk.parent, tree: base })] : changes;
    if (compared.every(change => {
      const { path, status } = change;
      // An added plugin source may be a root even if no prior import probed it.
      if (status !== 'M' && (status !== 'A' || path.startsWith('packages/plugins/') || isPluginProductOutput(path))) return false;
      return COMMIT_SOURCE_PATH.test(path) && !observedRevisionInputChanged(walk, change)
        && !generatorReadsPath(walk.generator, path);
    })) return { reuse: true };
    return;
  }
  if (previous.publicationBase !== base && (!previous.publicationBase || !base
    || commitChangedPaths({ repo, base: previous.publicationBase, tree: base }).some(({ path }) => BUNDLED_MANIFEST_ASSET.test(path)))) return;
  const compared = compareBundledReplayInputs(previous, changes);
  if (!compared || compared.reuse) return compared;
  const { moved, changedPaths } = compared;
  let bundled = bundledWorkspaceEntries(treeWorkspacePackages(git, tree));
  // The writer reads published manifests outside its selected workspaces.
  // A new importer of this packet's shared source can change that selection.
  const pluginChanges = changedPaths.filter(isPluginSource);
  if (pluginChanges.length && !previous.selected) return;
  // Selection and invalidation read the same candidate. Share parsed edges
  // within this retry, but only retain observations from a full traversal.
  const observe = previous.selected ? { files: new Set(), missingDirectories: new Set() } : undefined;
  const readView = createRevisionViewReader(repo, { trackedOnly: true, observe });
  let plan;
  if (previous.selected && (pluginChanges.length || previous.selected.size !== bundled.size)) {
    plan = await planBundledManifestCheck({ repo, git, base, tree, paths, includeOutputChanges: true, observe, readView });
    if (!plan || plan.selected.symmetricDifference(previous.selected).size) return { plan, walk: completedBundledWalk(observe) };
    // A strict subset selects a different writer that omits native and Agent
    // projections. Even a clean prior render proves only the old inputs.
    if (recordedGeneratedInputsChanged(plan.capturePaths, pluginChanges)) return { plan };
    bundled = new Map([...bundled].filter(([name]) => plan.selected.has(name.replace(/^@happier-dev\//u, ''))));
    if (bundled.size !== plan.selected.size) return { plan };
  }
  if (!bundled.size) return { plan };
  const affected = await bundledPluginsReadingSharedSource({
    repo, git, base: previous.sourceTree, tree, paths: moved, bundled, readView, observe: plan ? undefined : observe,
  });
  return { plan, reuse: !affected.size, walk: completedBundledWalk(observe) };
}

export async function renderBundledProductOutputs({ repo, base, tree, paths, outputs, env, scopedOnly, previous,
  toolingReloaded, recordRefusedInputs, beforeBundledRender }) {
  if (!needs(outputs, path => isPluginProductOutput(path) && !isPluginTranslationOutput(path))) return;
  const git = gitAt(repo);
  const replay = await planBundledReplay({ repo, git, base, tree, paths, previous, toolingReloaded });
  if (replay?.reuse) return replay.walk ? { ...previous, sourceTree: tree, walk: replay.walk } : previous;
  const has = path => git(['ls-tree', '--name-only', tree, '--', path]).length > 0;
  if (!has(BUNDLED_MANIFEST_GRAPH.entry)) return;
  const entryPacket = paths.some(isBundledProductEntry);
  const observe = { files: new Set(), missingDirectories: new Set() };
  const plan = replay?.plan ?? await planBundledManifestCheck({ repo, base, tree, paths, includeOutputChanges: true, observe });
  if (!plan && !entryPacket) {
    // Movement in an importer can change an initially empty selection.
    const { sharedRoots } = selectBundledManifestChecks(paths);
    if (sharedRoots.size) {
      // Both outer gate shortcuts must account for newly included workspaces
      // and importers outside packages, even when a deletion required both trees.
      const inputs = new Set(['packages', 'apps', 'pnpm-workspace.yaml']);
      for (const observed of [observe.files, observe.missingDirectories]) {
        for (const path of observed) inputs.add(path.split('/', 1)[0]);
      }
      const empty = { files: [], inputs: [...inputs], verified: () => false };
      const walk = completedBundledWalk(observe, { allowParent: true });
      if (!walk) return empty;
      return { ...empty, sourceTree: tree, sourcePaths: new Set(paths),
        selected: new Set(), walk };
    }
    return;
  }
  const uiEntry = 'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts';
  if (!has(uiEntry) && !entryPacket) {
    if (scopedOnly) return { requiresFullPreparation: true };
    if (!has('apps/cli/assets/bundled-plugin-manifests') && !paths.some(path => BUNDLED_MANIFEST_ASSET.test(path))) return;
    const packet = await renderBundledManifestPublication({ repo, base, tree, paths, env, includeOutputChanges: true, selection: plan });
    if (packet) return { ...packet, verified: path => packet.files?.some(([file]) => path === file) };
    return;
  }

  const membershipChanged = paths.some(path => path === 'apps/cli/package.json' || /^packages\/plugins\/[^/]+\/package\.json$/u.test(path));
  const publication = plan && !membershipChanged
    ? await planBundledManifestPublication({ repo, base, tree, paths, includeOutputChanges: true, selection: plan }) : undefined;
  const scoped = publication && publication.outputs.length === plan.selected.size;
  // A new parent can retire the selected workspace while admission waits.
  if (scopedOnly && (!scoped || plan.selected.size !== 1)) return { requiresFullPreparation: true };
  const workspaceArgs = scoped
    ? [...publication.selected].sort().flatMap(name => ['--workspace', name]) : [];

  const inputs = [...new Set([...generatedOutputInputs(git, tree, { translations: true }), ...(plan?.capturePaths ?? []),
    'packages/plugins', 'apps/ui/sources/agents/registry', 'apps/ui/sources/voice/registry',
    PLUGIN_TRANSLATION_KEYS, PLUGIN_TRANSLATION_DIR, 'apps/ui/package.json', uiEntry])];
  const capturePaths = trackedCapturePaths(git, tree, inputs);
  const walk = replay?.walk ?? completedBundledWalk(observe);
  const selected = scoped ? publication.selected : undefined;
  if (beforeBundledRender) {
    if (selected?.size === 1) await beforeBundledRender({ selected });
    else {
      // Only the current selection's complete observation can describe this writer.
      const observed = bundledPublicationInputs({ repo, git, tree, selected, inputs,
        walk: selected ? completedBundledWalk(observe) : undefined });
      if (observed && await beforeBundledRender({ inputs: observed, selected })) return { retryOrigin: true };
    }
  }
  return await withMountedCommitTree({ repo, tree, installDir: repo, root: defaultRoot(), env,
    timings: {}, waitForDependencies: false, paths: bundledProjectionCapturePaths(git, tree, capturePaths),
  }, async ({ dir }) => {
    await prepareGeneratedOutputInputs(dir, env);
    const before = sourceSnapshot(dir);
    const render = env => probeRuntimeImport({
      watchChild: watchBundledRenderer,
      entrypoint: join(dir, BUNDLED_MANIFEST_GRAPH.entry),
      nodeArgs: ['--conditions=happier-source', '--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs')],
      args: ['--root', dir, '--mode', 'write', ...workspaceArgs], cwd: dir,
      env: { ...treeEnvironment(dir, env), ...bundledManifestBaselineEnvironment(repo, base),
        HAPPIER_WORKSPACE_BUNDLE_PUBLICATION_MODE: 'artifact',
        // Only a regular publication seat can expand. Rolling and borrowed renders keep their normal width.
        HAPPIER_BUNDLED_PLUGIN_INSPECTORS: scopedOnly === false && (!scoped || publication.selected.size > 1)
          ? String(projectionInspectionConcurrency()) : '2' },
    });
    const result = scoped && publication.selected.size === 1
      ? await render({ ...env, HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: '' })
      : await withEntryLoadScratch(env, defaultRoot(), scratch => render({ ...env,
        // Isolated inspectors load the same modules. Share bytecode only within this render.
        NODE_COMPILE_CACHE: join(scratch.P03_COMMIT_TREE_WORK_DIR, 'bytecode'),
        HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: scratch.P03_COMMIT_TREE_WORK_DIR }));
    if (result.status !== 'passed') {
      let diagnostic = result.loadError?.message ?? 'No producer diagnostic';
      try {
        const [failure] = readBundledPluginPublicationFailures(dir);
        if (failure && /^@happier-dev\/plugins-[a-z0-9-]+$/u.test(failure.packageName)) {
          const message = failure.diagnostic.message.split(/\r?\n/u).find(isPublicRuntimeImportDiagnostic);
          diagnostic = `${failure.packageName} (${failure.diagnostic.code})` + (message ? `: ${message}` : '');
        }
      } catch {
        diagnostic += '\nCould not read the bundled publication failure report';
      }
      // Only a generator verdict can settle across an unrelated parent move.
      // A signal or failed spawn says nothing about the plugin source.
      if (result.exitCode === 1 && !result.signal) recordRefusedInputs?.([...inputs, ...(plan?.inputs ?? [])]);
      throw new Error(`Bundled plugin projections failed (${result.signal ?? result.exitCode}): ${diagnostic}`);
    }
    const after = sourceSnapshot(dir);
    const productPaths = new Set([...before.keys(), ...after.keys()].filter(isPluginProductOutput));
    const files = [...productPaths].flatMap(path => {
      if (before.get(path)?.stamp === after.get(path)?.stamp) return [];
      return [[path, after.has(path) ? readFileSync(join(dir, path)).toString('base64') : null]];
    });
    return { files, sourceTree: tree, publicationBase: base, sourcePaths: new Set(paths), walk, selected,
      inputs: [...new Set([...inputs, ...(plan?.inputs ?? []), ...productPaths])],
      translations: productPaths.has(PLUGIN_TRANSLATION_KEYS),
      verified: path => productPaths.has(path) };
  });
}

export async function protocolProjectionChanged({ repo, installDir = repo, env }, previous, moved) {
  if (!previous?.protocolOnly) return false;
  return !previous.installed || moved.some(path => DEPENDENCY_INPUT.test(path) || isRootResolutionFile(path))
    || recordedGeneratedInputsChanged(previous.inputs, moved)
    || previous.installed !== await generatedInstalledInputs({ installDir, env });
}

export async function renderRegisteredProductOutputs(options, previous) {
  const { repo, tree, paths, outputs, env } = options;
  const git = gitAt(repo);
  const selected = registeredGeneratedOutputChecks(git, tree, paths, options.base);
  const protocolExports = selected.protocolExports
    && needs(outputs, path => path === PROTOCOL_EXPORTS_MANIFEST || isHostModuleProjection(path));
  const dto = selected.dto && needs(outputs, isActionDtoOutput) && needsInlineDto(git, tree, paths, options.rollingOwnsOutputs);
  if (options.scopedOnly && dto) return { requiresFullPreparation: true };
  // Compare the actual post-routing trees. Changes outside the mounted capture
  // cannot affect Protocol exports unless they change resolution or membership.
  const protocolOnly = protocolExports && !dto;
  if (protocolOnly && previous?.protocolOnly) {
    const moved = commitChangedPaths({ repo, base: previous.tree, tree }).map(({ path }) => path);
    if (!await protocolProjectionChanged(options, previous, moved)) return previous;
  }
  const inputs = dto || protocolExports ? generatedOutputInputs(git, tree, { dto, protocolExports }) : [];
  const productFamilies = { dto, protocolExports, previousDto: previous?.dto, inputs };
  const entries = dto || protocolExports ? await renderSelectedGeneratedOutputs({ ...options, productFamilies }) ?? [] : [];
  // These tables forward whole modules. Only the renderer can identify the
  // verified set, including both supplied tables and newly rendered ones.
  const generatedModuleTables = new Set(protocolExports
    ? [...paths, ...entries.map(([path]) => path)].filter(isHostModuleProjection) : []);
  const verified = path => (dto && isActionDtoOutput(path)) || generatedModuleTables.has(path);
  const retainedDto = dto && protocolExports ? { tree, entries, host: productFamilies.host } : undefined;
  return { entries, verified, generatedModuleTables, dto: retainedDto, inputs, tree, protocolOnly, installed: productFamilies.installed };
}

export async function renderRollingRuntimeGeneratedOutputs({ applyOutputs, recordInputs, ...options }) {
  const { tree, paths } = options;
  const bundled = await renderBundledProductOutputs(options);
  if (bundled?.findings?.length) {
    options.recordRefusedInputs?.(bundled.inputs ?? []);
    throw new Error(bundled.findings.join('\n'));
  }
  recordInputs(bundled?.inputs ?? []);
  const bundledEntries = (bundled?.files ?? []).map(([path, content]) => [path, content === null ? null : { mode: '100644', content }]);
  const bundledTree = applyOutputs(tree, bundledEntries);
  const inline = await renderRuntimeGeneratedOutputs({ ...options, tree: bundledTree, translations: !bundled?.translations,
    paths: [...new Set([...paths, ...bundledEntries.map(([path]) => path)])] });
  recordInputs(inline.inputs);
  return applyOutputs(bundledTree, inline.files.map(([path, content]) => [path,
    { mode: '100644', content: Buffer.from(content).toString('base64') }]));
}

export async function renderRollingGeneratedOutputs({ catalogOnly, publishFirst, skipApi, onFailure, onIsolation, onWriterRefusal, ...options }) {
  const pending = registeredGeneratedOutputChecks(gitAt(options.repo), options.tree, options.paths, publishFirst ? options.base : undefined);
  const { api, website, workflowStarters, dto, protocolExports } = pending;
  const informational = { dto, api: api && !skipApi, website, workflowStarters, protocolExports: publishFirst && protocolExports };
  const families = Object.keys(informational).filter(family => informational[family]
    && (catalogOnly === undefined || (family === 'website') === catalogOnly));
  if (!families.length) return null;
  try {
    return await renderSelectedGeneratedOutputs({
      ...options, publishFirst, rollingFamilies: families, onWriterRefusal,
    });
  } catch (error) {
    if (!onFailure || error?.code === COMMIT_GATE_DISK_LOW) throw error;
    if (families.length === 1) {
      await onFailure(error);
      return [];
    }
    // A failed writer may have left partial bytes in its capture. Retry each
    // family from the input tree so independent outputs can still publish.
    onIsolation?.(error);
    const outputs = [];
    for (const family of families) {
      try {
        outputs.push(...await renderSelectedGeneratedOutputs({ ...options, publishFirst, rollingFamilies: [family], onWriterRefusal }));
      } catch (failure) {
        await onFailure(failure);
      }
    }
    return outputs;
  }
}

async function renderSelectedGeneratedOutputs(options) {
  const prepared = await prepareGeneratedOutputCheck({ ...options, render: true });
  if (!prepared) return null;
  return await withMountedCommitTree(prepared.context, async ({ dir }) => {
    const { productFamilies } = options;
    if (productFamilies?.protocolExports && !productFamilies.dto) {
      // Read the generation inside the same dependency lease as the writer.
      productFamilies.installed = await generatedInstalledInputs(prepared.context);
    }
    await prepareGeneratedOutputInputs(dir, options.env);
    return await prepared.run(dir);
  });
}

async function prepareGeneratedOutputCheck({ repo, tree, paths, env, installDir = repo, recordInputs, recordGeneratorVerdict, recordRefusedInputs,
  protocolParity, protocolOnly = false, skipProtocolExports = false, render = false, rollingFamilies, productFamilies, publishFirst, onWriterRefusal }) {
  const git = gitAt(repo);
  const selected = selectGeneratedOutputChecks(paths, path => {
    if (skipProtocolExports && path === PROTOCOL_EXPORTS_ENTRY) return false;
    recordInputs?.([path]);
    return git(['ls-tree', '--name-only', tree, '--', path]).length > 0;
  });
  const { website, api, toolchain, dto, protocolExports, workflowStarters } = protocolOnly
    ? { protocolExports: selected.protocolExports }
    : productFamilies ?? (rollingFamilies ? Object.fromEntries(rollingFamilies.map(family => [family, selected[family]])) : selected);
  if (!website && !api && !toolchain && !dto && !protocolExports && !workflowStarters) return;
  const capturePaths = productFamilies?.inputs ?? generatedOutputInputs(git, tree, { website, api, toolchain, dto, protocolExports, workflowStarters });
  recordInputs?.(capturePaths);
  // Some candidate fixture trees lack optional root config. An absent checked output
  // is different: its producer must see the absence and return a drift finding.
  const context = { repo, tree, installDir, root: defaultRoot(), env, timings: {}, waitForDependencies: false,
    paths: trackedCapturePaths(git, tree, capturePaths),
  };
  const run = async dir => {
    const run = (entry, args, options = {}) => probeRuntimeImport({ entrypoint: join(dir, entry),
      nodeArgs: ['--conditions=happier-source', '--import', join(dir, 'packages/cli-common/registerSourceRuntime.mjs')],
      args, cwd: dir, env: treeEnvironment(dir, env), ...options,
    });
    const findings = [];
    const rendered = new Map();
    let pendingProtocolDrift;
    const drift = (check, paths) => {
      recordGeneratorVerdict?.({ check, paths });
      findings.push(...paths);
    };
    const write = async (family, entry, args, owns, options) => {
      const before = sourceSnapshot(dir);
      const result = await run(entry, args, options);
      if (result.status !== 'passed') {
        const detail = (result.loadError?.message ?? result.status).replaceAll(dir + '/', '');
        const error = new Error(`generator ${entry} failed (${result.signal ?? result.exitCode}): ${detail}`);
        // Only a writer refusal identifies source inputs. Report the failed
        // family before isolating and retrying the other writers.
        if (result.exitCode === 1 && !result.signal) {
          recordRefusedInputs?.(rollingFamilies ? generatedOutputInputs(git, tree, { [family]: true }) : capturePaths);
          await onWriterRefusal?.(error);
        }
        throw error;
      }
      const after = sourceSnapshot(dir);
      const ownsOutput = await owns(after);
      verifyRendererWrites(before, after, ownsOutput);
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        if (before.get(path)?.stamp === after.get(path)?.stamp || !ownsOutput(path)) continue;
        const mode = after.get(path)?.mode;
        rendered.set(path, mode ? { mode, content: readFileSync(join(dir, path)).toString('base64') } : null);
      }
    };
    const generated = async ({ family, name, entry, checkArgs = ['--check'], writeArgs, owns, parseDrift }) => {
      if (render) return await write(family, entry, writeArgs, owns);
      const result = await run(entry, checkArgs);
      if (result.status === 'passed') { drift(name, []); return; }
      const detail = (result.loadError?.message ?? 'No producer diagnostic').replaceAll(`${dir}/`, '');
      const paths = parseDrift(detail, result);
      if (result.exitCode !== 1 || result.signal || !paths?.length) {
        throw new Error(`${name} did not complete (${result.signal ?? result.exitCode}): ${detail}`);
      }
      if (protocolParity && entry === PROTOCOL_EXPORTS_ENTRY) pendingProtocolDrift = { check: name, paths };
      else drift(name, paths);
    };
    const protocolOutputPaths = async () => {
      const owner = await import(pathToFileURL(join(dir, 'packages/protocol/scripts/hostProvidedModules.mjs')).href);
      return ['package.json', owner.HOST_PROVIDED_SUBPATHS_FILE, owner.HOST_PROVIDED_MODULES_FILE,
        owner.HOST_PROVIDED_MODULE_LOADERS_FILE].map(path => 'packages/protocol/' + path);
    };
    if (protocolExports) {
      await generated({ family: 'protocolExports', name: 'Protocol check:exports', entry: PROTOCOL_EXPORTS_ENTRY, writeArgs: ['--write'],
        owns: async () => {
          const paths = await protocolOutputPaths();
          return path => paths.includes(path);
        },
        parseDrift(detail) {
          const stale = /^Protocol exports are stale \(package\.json exports or the generated Plugin UI host modules\)\.(?: Stale files: (.+)\.)? Run pnpm --filter @happier-dev\/protocol generate:exports\.$/u.exec(detail);
          if (!stale) return [];
          return stale[1]?.split(', ').map(path => `packages/protocol/${path}`) ?? ['packages/protocol: exports or Plugin UI host projections'];
        },
      });
    }
    if (workflowStarters) {
      await generated({ family: 'workflowStarters', name: 'Website workflow starters', entry: WORKFLOW_STARTERS_ENTRY, writeArgs: [],
        owns: () => path => WORKFLOW_STARTERS_OUTPUTS.includes(path),
        parseDrift(detail) {
          const stale = /^Stale generated workflow starter files: (.+)\. Re-run the generator\.$/u.exec(detail)?.[1];
          const files = stale?.split(', ') ?? [/^(.+) is stale: re-run the generator\.$/u.exec(detail)?.[1]];
          return WORKFLOW_STARTERS_OUTPUTS.filter(path => files.includes(posix.basename(path)));
        },
      });
    }
    if (website) {
      await generated({ family: 'website', name: 'Website actions catalog', entry: WEBSITE_ACTION_CATALOG_ENTRY, writeArgs: [],
        owns: () => path => WEBSITE_REPLAY_OUTPUTS.has(path),
        parseDrift(detail) {
          const stale = /^Stale generated website data: (.+)\. Run `pnpm run generate:actions`\.$/mu.exec(detail)?.[1];
          return stale?.split(', ').map(path => `apps/website/${path}`);
        },
      });
    }
    if (dto) {
      // Protocol owns a wider workspace capture than the DTO writer. Always run it
      // first, then compare the actual post-routing trees, including new inputs.
      const previous = productFamilies?.previousDto;
      // The tree comparison below covers the pre-write inputs. Include the
      // Protocol writer's actual delta (paths, modes and bytes) seen by the SDK.
      if (productFamilies && protocolExports) productFamilies.host = new Map(rendered);
      if (previous && protocolExports && isDeepStrictEqual(previous.host, productFamilies.host)) {
        const changed = git(['diff-tree', '-r', '-z', '--name-only', '--no-renames', previous.tree, tree, '--',
          ...actionDtoInputRoots(git, tree), ...ROOT_RESOLUTION_PATHS,
          ':(glob)**/.gitattributes', ':(glob)**/package.json']);
        if (!changed.length) {
          // Other workspace scripts share the capture, not the DTO writer's imports.
          // Additions and deletions can change resolution even without an import edit.
          const helpers = commitChangedPaths({ repo, base: previous.tree, tree })
            .filter(({ path }) => path.startsWith('scripts/workspaces/'));
          if (!helpers.length) return previous.entries;
          if (helpers.every(({ status, path }) => status === 'M' && COMMIT_SOURCE_PATH.test(path))) {
            const view = createRevisionViewReader(repo, { trackedOnly: true })(tree);
            const paths = helpers.map(({ path }) => path);
            const writer = view.read(ACTION_TYPE_MAP_ENTRY);
            if (writer && !paths.some(path => generatorReadsPath(writer, path))
              && !rootsDependingOnSources({ roots: [ACTION_TYPE_MAP_ENTRY], changed: paths, view }).length) return previous.entries;
          }
        }
      }
      const graph = ENTRY_GRAPHS.find(graph => graph.id === ACTION_DTO_GRAPH);
      const dtoOptions = { cwd: join(dir, graph.cwd), env: pluginSdkPreparedScriptEnv(treeEnvironment(dir, env)) };
      if (render) {
        await write('dto', graph.entry, ['--write'], after => {
          const declared = readActionDtoOutputInventory(dir);
          return path => declared.has(path) || (!after.has(path) && isActionDtoOutput(path));
        }, dtoOptions);
      } else {
        const checkDto = async () => {
          const now = performance.now();
          const result = await run(graph.entry, graph.args, { ...dtoOptions, env: { ...dtoOptions.env, HAPPIER_ACTION_DTO_PROBE: '1' } });
          const failure = result.status === 'passed' ? null : actionDtoFailure(result, dir);
          return { failures: failure ? [failure] : [], results: [{ graph: graph.id, status: result.status,
            elapsedMs: Math.round(performance.now() - now), ...(failure ? { failureKey: failure.key } : {}) }] };
        };
        const checked = await loadWithActionDtoVerdict(context, [graph.id], checkDto);
        drift('Plugin SDK Action DTOs', checked.failures.flatMap(failure => failure.outputs ?? [failure.key]));
      }
    }
    if (api) {
      await generated({ family: 'api', name: 'Plugin SDK API projections', entry: `${SDK_ROOT}/scripts/apiSurfaceCli.mjs`,
        checkArgs: ['--check-source-projections'],
        writeArgs: ['--write-source-api'],
        owns: () => path => path === SDK_API_CENSUS,
        parseDrift: (_, result) => sdkGeneratedOutputFindings(result, dir),
      });
    }
    if (toolchain) {
      await generated({ family: 'toolchain', name: 'Plugin SDK toolchain projection', entry: SDK_TOOLCHAIN_ENTRY,
        checkArgs: ['--check-source-output'],
        parseDrift: (_, result) => sdkGeneratedOutputFindings(result, dir),
      });
    }
    if (pendingProtocolDrift) {
      // The old generator lists no changed outputs. Compare its exact repair
      // bytes after all other checks have read the untouched candidate.
      const outputs = await protocolOutputPaths();
      const readOutputs = () => outputs.map(path => readFileIfPresent(join(dir, path)));
      const before = readOutputs();
      const rendered = await run(PROTOCOL_EXPORTS_ENTRY, ['--write']);
      if (rendered.status !== 'passed') throw new Error('Protocol exports projection did not complete: ' + (rendered.loadError?.message ?? rendered.exitCode));
      const changes = readOutputs().flatMap((text, index) => text === before[index] ? [] : [[outputs[index], before[index], text]]);
      if (!changes.length) throw new Error('Protocol exports check reported drift but the owning writer changed no outputs');
      const digest = createHash('sha256').update(JSON.stringify(changes)).digest('hex');
      if (!await protocolParity({ digest, paths: changes.map(([path]) => path) })) {
        drift(pendingProtocolDrift.check, pendingProtocolDrift.paths);
      }
    }
    if (!render) return findings;
    if (!rollingFamilies) return [...rendered];
    const owns = publishFirst
      ? path => path === PROTOCOL_EXPORTS_MANIFEST || isRegisteredGeneratedOutput(path)
      : path => isRollingGeneratedOutput(path) || (dto && isRollingDeferredProductOutput(path));
    return [...rendered].filter(([path]) => owns(path));
  };
  return { context, run };
}

function generatedOutputInputs(git, tree, { website, api, toolchain, dto, metadata, protocolExports, workflowStarters, translations, workspaces = [] }) {
  const packages = treeWorkspacePackages(git, tree);
  const roots = ['@happier-dev/cli-common', '@happier-dev/protocol', ...workspaces,
    ...(website ? ['@happier-dev/deployment-protocol', '@happier-dev/brand'] : []),
    ...(translations ? [...packages].filter(([, { root }]) => root === 'apps/cli'
      || BUNDLED_MANIFEST_GRAPH.commitInputs.workspaceRoots.test(root)).map(([name]) => name) : []),
    ...(api || toolchain || dto || protocolExports ? ['@happier-dev/plugin-sdk'] : []),
    ...(protocolExports ? ['@happier-dev/plugin-ui', ...bundledPluginWorkspaceNames(packages)] : [])];
  const closure = [...workspaceSourcePackageClosure(packages, roots)].map(name => packages.get(name).root);
  return [...new Set([...closure, ...PROTOCOL_POLICY_INPUTS, 'package.json', 'pnpm-workspace.yaml',
    // The inline auto-approval writer reads Protocol, not the SDK type map.
    ...(metadata ? [CATALOG_METADATA_ENTRY, SDK_ROOT + '/package.json'] : []),
    ...(website ? [...WEBSITE_ACTION_CATALOG_PATHS, 'apps/website/package.json', 'apps/cli/package.json'] : []),
    // Protocol export checks and writes never enter the authoring watch command.
    ...(api || dto ? ['apps/stack/scripts/utils/proc'] : []),
    // The Protocol writer imports just the two build locks. Capturing the
    // whole directory made changing the typecheck runner invalidate exports.
    ...(api || dto ? ['scripts/workspaces'] : protocolExports
      ? ['scripts/workspaces/workspaceBundleLock.mjs', 'scripts/workspaces/workspacePackageBuildLock.mjs'] : []),
    ...(api ? ['scripts/api-governance'] : []),
    ...(toolchain ? SDK_TOOLCHAIN_MANIFESTS : []),
    ...(protocolExports ? ['apps/stack/scripts/utils/paths', 'apps/cli/package.json'] : []),
    ...(translations ? [PLUGIN_TRANSLATION_KEYS, PLUGIN_TRANSLATION_DIR,
      'apps/stack/scripts', 'scripts', 'pnpm-lock.yaml', '.npmrc', 'patches'] : []),
    ...(workflowStarters ? WORKFLOW_STARTERS_INPUTS : [])])];
}

/** Identify packets that may need a capture without opening tree inputs. */
export function mayCheckGeneratedFreshness(paths) {
  const { selected, sharedRoots, generatorChanged } = selectBundledManifestChecks(paths);
  return selected.size > 0 || sharedRoots.size > 0 || generatorChanged
    || Object.values(selectGeneratedOutputChecks(paths, () => true)).some(Boolean);
}

/** Run the freshness consumers in one candidate capture. Parent parity
 * still opens only the separately selected parent inputs. */
export async function checkRollingGeneratedFreshness({ repo, base, tree, paths, env, onCheck,
  rollingOwnsOutputs = false, skipProtocolExports = false }) {
  const git = gitAt(repo);
  const manifestCheck = 'bundled plugin manifest freshness';
  const generatedCheck = 'generated output freshness';
  const manifest = await prepareBundledManifestCheck({ repo, git, base, tree, paths, env, includeOutputChanges: true });
  const generated = await prepareGeneratedOutputCheck({ repo, tree, paths, env,
    protocolOnly: rollingOwnsOutputs, skipProtocolExports });
  async function check({ dir, readerEnv } = {}) {
    const findings = [];
    let failedCheck;
    const record = (check, changes) => {
      if (!changes.length) {
        onCheck?.(check);
        return;
      }
      failedCheck ??= check;
      findings.push(...changes);
    };
    if (manifest) {
      await prepareManifestInputs(dir, repo, env);
      record(manifestCheck, await compareBundledManifestDrift(await manifest.run(dir), {
        repo, git, base, paths, env: readerEnv,
      }));
    } else onCheck?.(manifestCheck);
    if (generated) {
      if (!manifest) await prepareGeneratedOutputInputs(dir, env);
      record(generatedCheck, await generated.run(dir));
    } else onCheck?.(generatedCheck);
    if (failedCheck) return { check: failedCheck, findings };
  }
  if (!manifest && !generated) return await check();
  const capturePaths = [...new Set([...(manifest?.paths ?? []), ...(generated?.context.paths ?? [])])];
  return await withMountedCommitTree({ repo, tree, installDir: repo, root: defaultRoot(), env, timings: {},
    waitForDependencies: false,
    paths: manifest ? bundledProjectionCapturePaths(git, tree, capturePaths) : capturePaths,
  }, check);
}

function bundledProjectionCapturePaths(git, tree, paths) {
  const cli = BUNDLED_MANIFEST_GRAPH.preparationComponent;
  if (!paths.includes(cli)) return paths;

  // Expand the implicit CLI workspace root to omit compressed release payloads.
  // Licenses and checksums stay with the source. Explicit paths still apply.
  const tools = `${cli}/tools`;
  const archives = `${tools}/archives/`;
  const children = git(['--literal-pathspecs', 'ls-tree', '--name-only', '-z', tree, '--', `${cli}/`, `${tools}/`, archives])
    .toString().split('\0').filter(path => path && !(path.startsWith(archives) && /\.(?:tar\.gz|zip)$/u.test(path)));
  return [...new Set([...paths.filter(path => path !== cli), ...children])];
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
    'scripts/workspaces/workspaceBundleLock.mjs', 'scripts/workspaces/commitWriterLock.mjs',
    'scripts/workspaces/commitProducerClosure.mjs', 'scripts/workspaces/commitSharedIndex.mjs'];
}

const isRootResolutionFile = path => /^[^/]*\.(?:json|d\.[cm]?ts)$/u.test(path);
const ROOT_RESOLUTION_PATHS = [':(top,glob)*.json', ':(top,glob)*.d.ts', ':(top,glob)*.d.cts', ':(top,glob)*.d.mts'];

function firstGeneratorInputChange(git, base, head, inputs) {
  const paths = [...new Set([...inputs(git, base), ...inputs(git, head)])];
  // A package can enter the closure only by changing an already-reachable manifest.
  return git(['log', '--first-parent', '--full-history', '--reverse', '--format=%H', `${base}..${head}`,
    '--', ...paths, ...ROOT_RESOLUTION_PATHS])
    .toString().trim().split('\n')[0];
}

export function generatedOutputDriftRepair({ repo, base, head, failure }) {
  const { check, path } = failure ?? {};
  const dtoOutput = path && isActionDtoOutput(path);
  const git = gitAt(repo);
  if (check === `Entry load (${ACTION_DTO_GRAPH})` || (check === 'generated output freshness' && dtoOutput)) {
    return { first: firstGeneratorInputChange(git, base, head, actionDtoInputRoots),
      command: ACTION_TYPE_MAP_REPAIR, label: 'Action generator' };
  }
  if (check !== 'generated output freshness' || !path) return;
  const writers = [
    [WORKFLOW_STARTERS_OUTPUTS.includes(path), 'workflowStarters', 'pnpm --filter @happier-dev/website generate:workflow-starters'],
    [WEBSITE_REPLAY_OUTPUTS.has(path), 'website', 'pnpm --filter @happier-dev/website generate:actions'],
    [path === SDK_TOOLCHAIN_OUTPUT, 'toolchain', 'pnpm --filter @happier-dev/plugin-sdk generate:public-toolchain'],
    [path === `${SDK_ROOT}/API.md` || path === `${SDK_ROOT}/src/index.browser.ts`, 'api',
      'pnpm --dir packages/plugin-sdk exec node ./scripts/apiSurfaceCli.mjs --materialize-source --write'],
    [path === 'packages/protocol' || path.startsWith('packages/protocol/'), 'protocolExports',
      'pnpm --filter @happier-dev/protocol generate:exports'],
  ];
  const writer = writers.find(([matches]) => matches);
  if (!writer) return;
  const [, kind, command] = writer;
  const inputs = (git, tree) => [...generatedOutputInputs(git, tree, { [kind]: true }),
    'pnpm-lock.yaml', '.npmrc', 'patches'];
  return { first: firstGeneratorInputChange(git, base, head, inputs), command, label: 'generator' };
}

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
