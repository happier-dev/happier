import { createHash } from 'node:crypto';
import { mkdtempSync, existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { cp, link, lstat, mkdir, readFile, readdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { readBundledPluginPackageNames } from '../../apps/cli/scripts/build-owned/bundledPluginMembership.ts';
import { createCliSourceLoader } from '../../packages/cli-common/cliSourceLoader.mjs';

import { createOwnedBuildStaging } from '../../apps/stack/scripts/utils/fs/abandoned_build_staging.mjs';
import { removeOwnedDirectorySync } from '../../apps/stack/scripts/utils/fs/fs.mjs';
import { isDirectoryTreeOlderThan } from '../../apps/stack/scripts/utils/fs/directory_retention.mjs';
import { buildIntoTempThenReplace } from '../../apps/stack/scripts/utils/fs/atomic_dir_swap.mjs';
import { readCachedFileDigestSync } from '../../apps/stack/scripts/utils/fs/cached_file_digest.mjs';
import { readSourceRuntimeDependencyIdentity } from '../../apps/stack/scripts/build/source_author_inputs.mjs';
import { collectExternalRuntimeDependencies } from '../../packages/cli-common/workspaceRuntimeDependencies.mjs';
import { writeJsonAtomic } from '../../apps/stack/scripts/utils/fs/json.mjs';
import { readWorkspaceBuildInputs } from '../../apps/stack/scripts/utils/fs/workspaceBuildInputs.mjs';
export { readWorkspaceBuildInputs } from '../../apps/stack/scripts/utils/fs/workspaceBuildInputs.mjs';
import { coerceHappyMonorepoRootFromPath } from '../../apps/stack/scripts/utils/paths/paths.mjs';
import { getCanonicalHomeDirFromEnv } from '../../apps/stack/scripts/utils/paths/canonical_home.mjs';
import { incompleteWorkerError, runWorkspaceBuildAdmission, withWorkspaceBuildResources } from '../../apps/stack/scripts/utils/proc/workspace_build_admission.mjs';
import { dependencyGenerationIdentityPath } from '../../apps/stack/scripts/utils/proc/dependency_generations.mjs';
import { createWorkspaceBuildWaitNotifier } from '../../apps/stack/scripts/utils/proc/workspaceBuildWaitNotifier.mjs';
import { run } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { collectWorkspacePackageJsonPaths } from '../../apps/stack/scripts/utils/proc/workspace_package_manifests.mjs';
import { resolveWorkspaceToolBinDirs } from '../../apps/stack/scripts/utils/proc/workspace_tool_bins.mjs';
import { assertNoMissingLocalImports } from './distLocalImports.mjs';
import { resolvePnpmCommandInvocation, resolvePnpmInvocation } from './execPnpmCommand.mjs';
import { withWorkspaceOutputScriptArgs } from './workspaceOutputScriptArgs.mjs';
import { resolveTypeScriptCliInvocation, requiresTypeScriptAdmission } from './resolveTypeScriptCliInvocation.mjs';
import {
  WORKSPACE_PACKAGE_BUILD_INPUT_RECORD as BUILD_INPUT_RECORD,
  PLUGIN_UI_DIST_DIRECTORY,
  SOURCE_PLUGIN_UI_PUBLISHER_ENTRIES,
  collectPackageBuildOutputTargets,
  isLocalPackageBuildOutputTarget,
  isPackageBuildDistOutputTarget,
  resolvePackageBuildOutputTargetMatches,
  resolvePackageBuildOutputTargetPath,
} from './packageBuildOutputTargets.mjs';
import {
  resolveWorkspaceBundleLockPath,
  callerHoldsWorkspaceBundleLock,
  WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE,
  withWorkspaceBundleLock,
} from './workspaceBundleLock.mjs';
import { resolveWorkspacePackageBuildLockPath } from './workspacePackageBuildLock.mjs';
import { WORKSPACE_PACKAGE_PREREQUISITES_READY_ENV_VAR, WORKSPACE_BUILD_MODE_ENV, WORKSPACE_DIST_CHECK_ONLY_ENV, resolveWorkspaceBuildMode } from './workspaceChildBuildEnv.mjs';
export { WORKSPACE_BUILD_MODE_ENV, resolveWorkspaceBuildMode } from './workspaceChildBuildEnv.mjs';
import { resolveWorkspaceBundlePublicationMode } from './workspaceBundlePublication.mjs';
import { syncBundledWorkspacePackages } from './syncBundledWorkspacePackages.mjs';
import { createBundledPluginPublicationFailure } from './bundledPluginPublicationFailure.mjs';
import { BuildInputDriftError, WorkspacePackageBuildError, captureBuildInputFiles, mountCapturedWorkspaceDependencies, withBuildInputDependencies, withSingleTrailingBuildPass } from './buildInputConvergence.mjs';
import {
  collectInternalWorkspaceDependencyNames,
  collectAdmittedInternalWorkspacePeerDependencyNames,
} from './workspacePackageDependencies.mjs';

const GENERATED_PLUGIN_UI_ARTIFACTS_MANIFEST_RELATIVE_PATH =
  `dist/${PLUGIN_UI_DIST_DIRECTORY}/ui-artifacts.json`;
// Dist paths the source Plugin UI publisher owns. The whole subtree is its own
// unless the package build ran `build:ui` (and so recorded the subtree); then
// only its packaged resources and reuse record are.
const SOURCE_PLUGIN_UI_PUBLISHER_PATHS = Object.freeze([PLUGIN_UI_DIST_DIRECTORY,
  ...SOURCE_PLUGIN_UI_PUBLISHER_ENTRIES.map((entry) => `${PLUGIN_UI_DIST_DIRECTORY}/${entry}`)]);

/** Dist files the package record owns, excluding what the source Plugin UI publisher writes. */
function collectPackageOwnedDistFiles(distDir, recordedFiles) {
  const prefix = `${PLUGIN_UI_DIST_DIRECTORY}/`;
  const ownsPluginUi = Array.isArray(recordedFiles) && recordedFiles.some((path) => path.startsWith(prefix));
  const foreign = ownsPluginUi ? SOURCE_PLUGIN_UI_PUBLISHER_PATHS.slice(1) : [PLUGIN_UI_DIST_DIRECTORY];
  return collectPublishedDistFiles(distDir)
    .filter((path) => !foreign.some((owned) => path === owned || path.startsWith(`${owned}/`)));
}
function isCompilerDeclarationOutput(path) {
  return /\.d\.[cm]?ts(?:\.map)?$/u.test(path);
}

const DEFAULT_MAX_CONCURRENT_WORKSPACE_BUILDS = 2;

function createWorkspaceBuildResultDirectory(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const cleanupOnExit = () => removeOwnedDirectorySync(root);
  process.once('exit', cleanupOnExit);
  return {
    root,
    async cleanup() {
      await rm(root, { recursive: true, force: true });
      process.off('exit', cleanupOnExit);
    },
  };
}

const WORKSPACE_BUILD_EVENT_PREFIX = '[workspace-build-progress] ';
let bundledPluginUiManifestGenerator;
function serializeWorkspaceBuildError(error) {
  return { name: error.name, message: error.message, code: error.code,
    trailingPassExhausted: error.trailingPassExhausted,
    exitCode: error.exitCode, signal: error.signal,
    ...(error.cause instanceof Error ? { cause: serializeWorkspaceBuildError(error.cause) } : {}) };
}

function deserializeWorkspaceBuildError(value) {
  const cause = value.cause ? deserializeWorkspaceBuildError(value.cause) : undefined;
  const error = value.name === 'BuildInputDriftError'
    ? new BuildInputDriftError(value.message, { cause, trailingPassExhausted: value.trailingPassExhausted })
    : value.name === 'WorkspacePackageBuildError'
      ? new WorkspacePackageBuildError(cause ?? new Error(value.message))
      : new Error(value.message, { cause });
  if (value.code !== undefined) error.code = value.code;
  if (value.exitCode !== undefined) error.exitCode = value.exitCode;
  if (value.signal !== undefined) error.signal = value.signal;
  return error;
}

export { BUILD_INPUT_RECORD };

/** Startup requires runnable output, not freshness against a moving checkout.
 * Readers describe their producer-owned output; this owner decides whether to
 * wait. Development lifecycle owners may supply their existing refresh/reload
 * operation instead of starting another build.
 */
export async function prepareWorkspaceComponentStartup({
  readLastGreen, prepare, refresh = prepare, signal, logger = console,
} = {}) {
  signal?.throwIfAborted();
  const retained = await readLastGreen();
  signal?.throwIfAborted();
  if (!retained) return await prepare();
  if (!refresh) return retained;
  const pending = Promise.resolve().then(() => {
    signal?.throwIfAborted();
    return refresh();
  });
  void pending.catch(error => {
    if (!signal?.aborted) logger.warn(`[workspace-build] background refresh failed; retained last-green output. ${error instanceof Error ? error.message : String(error)}`);
  });
  return { ...retained, refresh: pending };
}

/** Inspect the recorded dependency closure, never current source fingerprints.
 * Source consumers with an atomic generated output supply that output's paths;
 * Metro's source graph is not described by CLI/package dist receipts.
 */
export async function hasUsableWorkspaceLastGreen(componentDir, { requiredFiles } = {}) {
  if (requiredFiles) {
    return requiredFiles.length > 0 && requiredFiles.every(path => {
      try { return statSync(path).isFile(); } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
        throw error;
      }
    });
  }
  const monorepoRoot = coerceHappyMonorepoRootFromPath(componentDir);
  if (!monorepoRoot || !existsSync(join(componentDir, 'package.json'))) return false;
  const graph = await readWorkspaceComponentDependencyGraph(componentDir, { monorepoRoot });
  const plan = planWorkspacePackageBuilds(graph.packageNames, graph, { visitedNames: [graph.componentPackageJson.name] });
  for (const [name, input] of plan) {
    const { dir: packageDir, manifest: metadata } = input;
    if (collectExpectedPackageOutputTargets(metadata).length === 0) continue;
    const dependencyDirs = plannedWorkspaceFingerprintDirectories(name, input, graph.packageDirsByName);
    if (!isWorkspacePackageOutputValid(packageDir, { monorepoRoot, dependencyDirs })) return false;
    const record = await readJson(join(packageDir, 'dist', BUILD_INPUT_RECORD));
    const state = await inspectWorkspacePackageOutput(packageDir, metadata, {
      inputFingerprint: record.fingerprint,
      builtDependencies: readWorkspaceBuiltDependencies({ monorepoRoot, dependencyDirs }),
      allowQaFailure: true,
      requireCompleteDigests: true,
      env: { [WORKSPACE_BUILD_MODE_ENV]: 'qa-runtime' },
    });
    if (!state.complete) return false;
  }
  return true;
}

function compilerDiagnosticSummary(error) {
  if (!(error instanceof WorkspacePackageBuildError) || error.code !== 'EEXIT') return null;
  const cause = error.cause;
  if (cause?.signal || cause?.exitCode === null) return null;
  return summarizeTypeScriptDiagnostics(error.message)?.diagnosticSummary ?? null;
}

/** One semantic-diagnostic admission for retained-package and current CLI QA output. */
export function summarizeTypeScriptDiagnostics(text) {
  const lines = String(text).replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/)
    .filter((line) => /\berror TS\d+:/.test(line));
  if (!lines.length) return null;
  // TypeScript's 1000-range diagnostics are parser failures. A partial source
  // edit must abort both retained-output admission and current CLI publication.
  if (lines.some(line => /\berror TS1\d{3}:/.test(line))) return null;
  const files = [...new Set(lines.flatMap((line) => {
    const match = line.match(/^(.+?)\(\d+,\d+\):\s*error TS\d+:/);
    return match ? [match[1].replaceAll('\\', '/')] : [];
  }))].sort();
  return { diagnosticSummary: lines.join('\n'), errorCount: lines.length, files };
}

function readQaStalePackage(packageDir, packageName, { monorepoRoot, dependencyDirs }) {
  const record = JSON.parse(readFileSync(join(packageDir, 'dist', BUILD_INPUT_RECORD), 'utf8'));
  if (!record.qaFailure || !isWorkspacePackageOutputValid(packageDir, { monorepoRoot, dependencyDirs })) return null;
  const { qaFailure, ...lastGreenBuildRecord } = record;
  const hash = createHash('sha256').update('happier:qa-last-green-output:v1\0');
  hash.update(JSON.stringify({ fingerprint: record.fingerprint, dependencies: record.dependencies,
    outputs: record.outputs.map(({ path, digest }) => ({ path, digest })), files: record.files }));
  for (const path of record.files) {
    const outputPath = resolve(packageDir, 'dist', path);
    if (!outputPath.startsWith(`${resolve(packageDir, 'dist')}${sep}`)) throw new Error(`[workspace-build] invalid recorded output: ${path}`);
    hash.update(`${path}\0${readWorkspaceBuildFileDigestAtStat(outputPath, lstatSync(outputPath, { bigint: true }),
      record.outputs.find(output => output.path === path))}\0`);
  }
  return { packageName, lastGreenBuildRecord, lastGreenBuiltAt: qaFailure.lastGreenBuiltAt,
    diagnosticSummary: qaFailure.diagnosticSummary, outputIdentity: hash.digest('hex') };
}

/** Project QA failures from the same package records used by source-dev. */
export async function inspectWorkspaceQaStalePackages(monorepoPath, packageNames, { includeDevDependencies = false } = {}) {
  const monorepoRoot = coerceHappyMonorepoRootFromPath(monorepoPath);
  if (!monorepoRoot) return [];
  const graph = await readWorkspacePackageGraph(monorepoRoot);
  const plan = planWorkspacePackageBuilds(packageNames, graph, { includeDevDependencies });
  const stalePackages = [];
  for (const [packageName, input] of [...plan].sort(([a], [b]) => a.localeCompare(b))) {
    const { dir: packageDir } = input;
    const recordPath = join(packageDir, 'dist', BUILD_INPUT_RECORD);
    if (!existsSync(recordPath)) continue;
    const dependencyDirs = plannedWorkspaceFingerprintDirectories(packageName, input, graph.packageDirsByName);
    const stale = readQaStalePackage(packageDir, packageName, { monorepoRoot, dependencyDirs });
    if (stale) stalePackages.push(stale);
  }
  return stalePackages;
}

/** Read the same dependency outputs admitted by the component preflight. */
export async function inspectWorkspaceQaStalePackagesForComponent(componentDir) {
  const monorepoRoot = coerceHappyMonorepoRootFromPath(componentDir);
  if (!monorepoRoot || !existsSync(join(componentDir, 'package.json'))) return [];
  const component = await readJson(join(componentDir, 'package.json'));
  const { packageDirsByName } = await readWorkspacePackageGraph(monorepoRoot);
  const names = collectInternalWorkspaceDependencyNames(component, component.name, {
    workspacePackageNames: packageDirsByName.keys(),
  });
  return await inspectWorkspaceQaStalePackages(monorepoRoot, names, { includeDevDependencies: true });
}

function createAsyncConcurrencyLimiter(maxConcurrent) {
  const limit = Number.isInteger(maxConcurrent) && maxConcurrent > 0
    ? maxConcurrent
    : DEFAULT_MAX_CONCURRENT_WORKSPACE_BUILDS;
  let active = 0;
  const waiters = [];

  const release = () => {
    active -= 1;
    const next = waiters.shift();
    if (next) next();
  };

  return async (operation) => {
    if (active >= limit) {
      await new Promise((resolveWaiter) => waiters.push(resolveWaiter));
    }
    active += 1;
    try {
      return await operation();
    } finally {
      release();
    }
  };
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf-8'));
}

async function readWorkspacePackageGraph(monorepoRoot) {
  const paths = await collectWorkspacePackageJsonPaths(monorepoRoot);
  const packageDirsByName = new Map();
  const packageJsonByDir = new Map();

  const loaded = await Promise.all(paths.map(async (packageJsonPath) => {
    try {
      return { packageJsonPath, packageJson: await readJson(packageJsonPath) };
    } catch {
      return { packageJsonPath, packageJson: null };
    }
  }));
  for (const { packageJsonPath, packageJson } of loaded) {
    const packageName = typeof packageJson?.name === 'string' ? packageJson.name.trim() : '';
    if (packageName) {
      const packageDir = dirname(packageJsonPath);
      packageDirsByName.set(packageName, packageDir);
      packageJsonByDir.set(packageDir, packageJson);
    }
  }

  return { packageDirsByName, packageJsonByDir };
}

async function collectWorkspaceDependencyClosure(packageNames, packageDirsByName, { includeDevDependencies = true, packageJsonByDir } = {}) {
  const admitted = new Set();
  const workspacePackageNames = new Set(packageDirsByName.keys());
  const visit = async (name) => {
    if (admitted.has(name)) return;
    const dir = packageDirsByName.get(name);
    if (!dir) return;
    admitted.add(name);
    const packageJson = packageJsonByDir?.get(dir) ?? await readJson(join(dir, 'package.json'));
    await Promise.all(collectInternalWorkspaceDependencyNames(packageJson, name, {
      includeDevDependencies, workspacePackageNames,
    }).map(visit));
  };
  await Promise.all(packageNames.map(visit));
  return admitted;
}

/** The verified input view for a warm cycle must agree with its publisher,
 * even when the next consumer enters that cycle through another member. */
function planWorkspacePackageBuilds(packageNames, { packageDirsByName, packageJsonByDir }, {
  includeDevDependencies = true, visitedNames = [],
} = {}) {
  const workspacePackageNames = new Set(packageDirsByName.keys());
  const excluded = new Set(visitedNames);
  const direct = new Map();
  const collect = name => {
    const dir = packageDirsByName.get(name);
    if (excluded.has(name) || direct.has(name) || !dir) return;
    const dependencies = collectInternalWorkspaceDependencyNames(packageJsonByDir.get(dir), name, {
      includeDevDependencies, workspacePackageNames,
    });
    direct.set(name, dependencies);
    for (const dependency of dependencies) collect(dependency);
  };
  for (const name of packageNames) collect(name);

  const admittedWorkspacePackageNames = new Set(direct.keys());
  for (const [name, dependencies] of direct) {
    const manifest = packageJsonByDir.get(packageDirsByName.get(name));
    direct.set(name, [...new Set([
      ...dependencies,
      ...collectAdmittedInternalWorkspacePeerDependencyNames(manifest, name, {
        admittedWorkspacePackageNames, workspacePackageNames,
      }),
    ])].filter(dependency => direct.has(dependency)));
  }

  const backEdges = new Set();
  const order = (roots, onBackEdge = () => {}) => {
    const active = new Set();
    const plan = new Map();
    const visit = name => {
      if (plan.has(name)) return;
      const omit = new Set(active);
      active.add(name);
      const dependencies = direct.get(name).filter(dependency => {
        if (!active.has(dependency)) return true;
        onBackEdge(dependency);
        return false;
      });
      for (const dependency of dependencies) visit(dependency);
      active.delete(name);
      const dir = packageDirsByName.get(name);
      plan.set(name, { dir, manifest: packageJsonByDir.get(dir), dependencies, omit });
    };
    for (const name of roots) visit(name);
    return plan;
  };

  const plan = order(direct.keys(), name => backEdges.add(name));
  if (backEdges.size === 0) return plan;

  const reachable = name => {
    const seen = new Set();
    const visit = member => {
      if (seen.has(member)) return;
      seen.add(member);
      for (const dependency of direct.get(member)) visit(dependency);
    };
    visit(name);
    return seen;
  };
  const preferredRoots = [];
  const groupsSeen = new Set();
  for (const target of backEdges) {
    if (groupsSeen.has(target)) continue;
    const group = [...reachable(target)].filter(name => reachable(name).has(target));
    for (const name of group) groupsSeen.add(name);

    // The existing receipt records which dependency outputs were consumed.
    // Preserve that orientation only when it describes a complete compatible
    // cycle view. Cold cycles keep the caller's existing dependency order.
    const root = coerceHappyMonorepoRootFromPath(packageDirsByName.get(target));
    const packagePaths = new Map(group.map(name =>
      [name, relative(root, packageDirsByName.get(name)).split(sep).join('/')]));
    const groupPaths = new Set(packagePaths.values());
    const recorded = new Map();
    for (const name of group) {
      const path = join(packageDirsByName.get(name), 'dist', BUILD_INPUT_RECORD);
      try {
        const record = JSON.parse(readFileSync(path, 'utf8'));
        if (record.version !== 2 || !Array.isArray(record.dependencies)) break;
        recorded.set(name, new Set(record.dependencies.map(value => value?.packageDir)
          .filter(path => groupPaths.has(path))));
      } catch (error) {
        if (error instanceof SyntaxError || error.code === 'ENOENT') break;
        throw error;
      }
    }
    if (recorded.size !== group.length) continue;

    const fingerprintPeers = new Map(group.map(name => {
      const { manifest } = plan.get(name);
      const peers = collectWorkspacePackageFingerprintDependencyNames(manifest, name, workspacePackageNames,
        { packageDirsByName }).filter(peer => packagePaths.has(peer));
      return [name, peers];
    }));
    const preferred = group.find(root => {
      const candidate = order([root]);
      return group.every(name => {
        const expected = fingerprintPeers.get(name).filter(peer => !candidate.get(name).omit.has(peer));
        const actual = recorded.get(name);
        return expected.length === actual.size && expected.every(peer => actual.has(packagePaths.get(peer)));
      });
    });
    if (preferred) preferredRoots.push(preferred);
  }
  return preferredRoots.length === 0 ? plan : order([...preferredRoots, ...direct.keys()]);
}

function plannedWorkspaceFingerprintDirectories(name, { manifest, omit }, packageDirsByName) {
  return collectWorkspacePackageFingerprintDependencyNames(manifest, name, new Set(packageDirsByName.keys()),
    { packageDirsByName }).filter(dependency => !omit.has(dependency)).map(dependency => packageDirsByName.get(dependency));
}

/** Build admission, retained-output inspection and recovery watches consume
 * the same transitive workspace graph, including compiler dependencies.
 */
export async function readWorkspaceComponentDependencyGraph(componentDir, {
  monorepoRoot = coerceHappyMonorepoRootFromPath(componentDir),
} = {}) {
  if (!monorepoRoot || !existsSync(join(componentDir, 'package.json'))) return null;
  const componentPackageJson = await readJson(join(componentDir, 'package.json'));
  const graph = await readWorkspacePackageGraph(monorepoRoot);
  const packageNames = collectInternalWorkspaceDependencyNames(componentPackageJson, componentPackageJson.name, {
    workspacePackageNames: graph.packageDirsByName.keys(),
  });
  const closure = await collectWorkspaceDependencyClosure(packageNames, graph.packageDirsByName, { packageJsonByDir: graph.packageJsonByDir });
  return { ...graph, componentPackageJson, packageNames, closure };
}

/** Failure-only reader diagnostic. This does not certify the reader or rebuild
 * anything; currentness remains the publisher's recorded-output decision. */
export async function findFirstNoncurrentWorkspaceDependency(componentDir, { env = process.env, buildMode = 'strict' } = {}) {
  const graph = await readWorkspaceComponentDependencyGraph(componentDir);
  if (!graph) return null;
  const plan = planWorkspacePackageBuilds(graph.packageNames, graph, { visitedNames: [graph.componentPackageJson.name] });
  for (const [name, input] of plan) {
    const { dir: packageDir, manifest: metadata } = input;
    if (collectExpectedPackageOutputTargets(metadata).length === 0) continue;
    const dependencyDirs = plannedWorkspaceFingerprintDirectories(name, input, graph.packageDirsByName);
    if (!isWorkspacePackageOutputCurrent(packageDir, { dependencyDirs, env, buildMode })) return name;
  }
  return null;
}

/** Collect before requesting capacity. Repeating this observation beneath the
 * admitted leases detects a changed graph without extending a held lock set. */
export async function readWorkspaceBuildBatchDemand(componentDirs, { env = process.env, admissionClass = '' } = {}) {
  const components = [...new Set(componentDirs.map(path => resolve(path)))].sort();
  if (components.length === 0) throw new Error('Workspace build batch requires a consuming component');
  const monorepoRoot = coerceHappyMonorepoRootFromPath(components[0]);
  // Component preparation is a no-op outside a Happier workspace or without
  // its manifest. Metadata observes that same producer contract.
  if (!monorepoRoot || components.some(path => !existsSync(join(path, 'package.json')))) return null;
  if (components.some(path => coerceHappyMonorepoRootFromPath(path) !== monorepoRoot)) {
    throw new Error('Workspace build batch components must belong to one monorepo');
  }
  const { packageDirsByName, packageJsonByDir } = await readWorkspacePackageGraph(monorepoRoot);
  const componentInputs = await Promise.all(components.map(async path => [path, await readJson(join(path, 'package.json'))]));
  const closures = await Promise.all(componentInputs.map(async ([, manifest]) => {
    const requested = collectInternalWorkspaceDependencyNames(manifest, manifest.name, {
      workspacePackageNames: packageDirsByName.keys(),
    });
    const closure = await collectWorkspaceDependencyClosure(requested, packageDirsByName, { packageJsonByDir });
    // Match the publisher's own visited consumer, while preserving this
    // component as a producer when another selected component needs its dist.
    closure.delete(manifest.name);
    return [...closure];
  }));
  const packageNames = [...new Set(closures.flat())].sort();
  const consumerOnlyPackageNames = componentInputs.map(([, manifest]) => manifest.name)
    .filter(name => typeof name === 'string' && !packageNames.includes(name)).sort();
  admissionClass = await resolveWorkspaceBatchAdmissionClass({ monorepoRoot, packageNames, packageDirsByName,
    packageJsonByDir, env, admissionClass });
  return { monorepoRoot, componentInputs, packageNames, consumerOnlyPackageNames, packageDirsByName, packageJsonByDir, admissionClass };
}

/** The largest producer class of a batch; one admission covers every package build inside it. */
async function resolveWorkspaceBatchAdmissionClass({ monorepoRoot, packageNames, packageDirsByName, packageJsonByDir, env, admissionClass = '' }) {
  const { resolveWorkspacePackageBuildAdmissionClass, resolveHeavyweightMemoryFloorKiB } = await import(
    '../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs'
  );
  const producerClasses = await Promise.all(packageNames.map(async name => {
    const cwd = packageDirsByName.get(name);
    const packageJson = packageJsonByDir.get(cwd);
    return collectExpectedPackageOutputTargets(packageJson).length
      ? await resolveWorkspacePackageBuildAdmissionClass({ packageJson, cwd, env, repoRoot: monorepoRoot }) : null;
  }));
  for (const required of producerClasses) {
    if (required && (!admissionClass || resolveHeavyweightMemoryFloorKiB(required) > resolveHeavyweightMemoryFloorKiB(admissionClass))) {
      admissionClass = required;
    }
  }
  return admissionClass;
}

export async function collectWorkspaceBuildBatchResources(componentDirs, { env = process.env, admissionClass = 'compilation' } = {}) {
  const demand = await readWorkspaceBuildBatchDemand(componentDirs, { env, admissionClass });
  if (!demand) throw new Error('Workspace build batch components must belong to one monorepo');
  return workspaceBuildBatchResources(demand);
}

function workspaceBuildBatchResources(demand) {
  const { monorepoRoot, componentInputs, packageNames, consumerOnlyPackageNames, packageDirsByName, packageJsonByDir } = demand;
  const admissionClass = demand.admissionClass;
  // Capacity covers the closure, but publication custody belongs to each
  // package's compile/publish transaction (and the final bundled-host sync).
  // Current and completed packages must remain available to other publishers.
  const locks = [];
  const identity = createHash('sha256').update(JSON.stringify({ componentInputs, locks, admissionClass,
    packages: packageNames.map(name => {
      const dir = packageDirsByName.get(name);
      return [name, dir, packageJsonByDir.get(dir)];
    }),
  })).digest('hex');
  return { locks, identity, packageNames, consumerOnlyPackageNames, admissionClass };
}

/** One finite producer transaction for a consuming component union. Readers
 * start only after this function returns and native custody has unwound. */
export async function ensureWorkspacePackagesBuiltForComponents(componentDirs, {
  env = process.env, buildMode, quiet = false, deferBundledWorkspaceSync = false, signal,
  admissionClass = '',
} = {}) {
  signal?.throwIfAborted();
  const components = [...new Set(componentDirs.map(path => resolve(path)))].filter(path =>
    coerceHappyMonorepoRootFromPath(path) && existsSync(join(path, 'package.json')));
  if (!components.length) return { ok: true, built: [], skipped: ['missing-component-package-json'] };
  env = { ...env, [WORKSPACE_BUILD_MODE_ENV]: resolveWorkspaceBuildMode({ buildMode, env }) };
  return await withSingleTrailingBuildPass({ run: async () => {
    signal?.throwIfAborted();
    const demand = await readWorkspaceBuildBatchDemand(components, { env, admissionClass });
    const plan = planWorkspacePackageBuilds(demand.packageNames, demand, {
      visitedNames: demand.consumerOnlyPackageNames,
    });
    let current = true;
    for (const [name, input] of plan) {
      signal?.throwIfAborted();
      const { dir: packageDir, manifest: packageJson } = input;
      const dependencyDirs = plannedWorkspaceFingerprintDirectories(name, input, demand.packageDirsByName);
      const state = await inspectWorkspacePackageBuildState(packageDir, packageJson, {
        monorepoRoot: demand.monorepoRoot, dependencyDirs, env,
      });
      if (!workspacePackageBuildStateCurrent(state)) { current = false; break; }
    }
    if (current) {
      if (!deferBundledWorkspaceSync) for (const component of components) {
        await syncWorkspaceComponentBundledDependencies(component, { env, signal });
      }
      return { ok: true, built: [], skipped: [] };
    }
    await preparePlannedProtocolExports(plan, demand.packageJsonByDir, { env, signal });
    const resources = workspaceBuildBatchResources(demand);
    const { root: resultDir, cleanup: cleanupResultDir } = createWorkspaceBuildResultDirectory('happier-typecheck-batch-result-');
    const resultPath = join(resultDir, 'result.json');
    const request = { repoDir: demand.monorepoRoot, components, identity: resources.identity,
      readerAdmissionClass: admissionClass, resultPath, buildMode: env[WORKSPACE_BUILD_MODE_ENV],
      quiet, deferBundledWorkspaceSync };
    try {
      const result = await runWorkspaceBuildAdmission({ command: process.execPath,
        args: [fileURLToPath(new URL('../../apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs', import.meta.url)),
          '--typecheck-batch-worker', JSON.stringify(request)],
        locks: resources.locks, admissionClass: resources.admissionClass,
        admissionRequired: requiresTypeScriptAdmission({ env }), cwd: demand.monorepoRoot, env, signal,
      });
      if (result.error) throw result.error;
      const response = await readFile(resultPath, 'utf8').then(JSON.parse).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (result.status !== 0 || result.signal) {
        if (!result.signal && response?.code === 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED') {
          throw new BuildInputDriftError(response.message);
        }
        throw Object.assign(new Error('Typecheck preparation batch failed'),
          { exitCode: result.status, signal: result.signal,
            ...(response?.error ? { cause: deserializeWorkspaceBuildError(response.error) } : {}) });
      }
      if (!response?.result) throw new Error('Workspace preparation batch did not publish its result');
      return response.result;
    } finally { await cleanupResultDir(); }
  } });
}

/** Existing queued worker requests default to strict publication and bundled
 * synchronization. Only the public compiler explicitly requests source-dev. */
export async function runWorkspaceBuildBatchWorker(request) {
  try {
    if (Object.hasOwn(request, 'reader')) {
      throw Object.assign(new Error('Typecheck publication workers cannot run readers; rerun the batch from current source'),
        { code: 'HSTACK_TYPECHECK_PRODUCER_READER_FORBIDDEN' });
    }
    const buildMode = request.buildMode ?? 'strict';
    const env = { ...process.env, [WORKSPACE_BUILD_MODE_ENV]: buildMode };
    const current = await collectWorkspaceBuildBatchResources(request.components, { env,
      admissionClass: request.readerAdmissionClass });
    if (current.identity !== request.identity) {
      throw Object.assign(new Error('Typecheck batch resources changed while queued; retry after releasing admission'),
        { code: 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED' });
    }
    const started = performance.now();
    const result = await ensureWorkspacePackagesBuiltByName(request.repoDir, current.packageNames, {
      env, buildMode, quiet: request.quiet ?? false, maxConcurrentBuilds: 1, inheritedAdmission: true,
      visitedNames: current.consumerOnlyPackageNames,
    });
    if (!request.deferBundledWorkspaceSync) for (const component of request.components) {
      await syncWorkspaceComponentBundledDependencies(component, { env });
    }
    await writeJsonAtomic(request.resultPath, { result });
    if (!request.quiet) process.stderr.write(`[typecheck-preparation] ready ${JSON.stringify({
      built: result.built, elapsedMs: Math.round(performance.now() - started),
    })}\n`);
  } catch (error) {
    await writeJsonAtomic(request.resultPath, { code: error.code, message: error.message,
      error: serializeWorkspaceBuildError(error) });
    throw error;
  }
}

export function collectWorkspacePackageFingerprintDependencyNames(
  packageJson,
  currentPackageName,
  workspacePackageNames,
  { packageDirsByName = null } = {},
) {
  const names = new Set();
  const visit = (metadata, name, includeDevDependencies) => {
    const dependencies = [...collectInternalWorkspaceDependencyNames(metadata, name, {
      includeDevDependencies, workspacePackageNames,
    }), ...Object.keys(metadata?.peerDependencies ?? {}).filter((peer) => workspacePackageNames.has(peer))];
    for (const dependency of dependencies) {
      if (dependency === currentPackageName || names.has(dependency)) continue;
      names.add(dependency);
      const dir = packageDirsByName?.get(dependency);
      // Emitted declarations can reference another workspace's declarations
      // even when the immediate dependency's own emitted bytes do not change.
      if (dir) visit(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), dependency, false);
    }
  };
  visit(packageJson, currentPackageName, false);
  return [...names];
}

function collectBundledWorkspaceDependencyNames(packageJson) {
  const bundledDependencies = Array.isArray(packageJson?.bundledDependencies)
    ? packageJson.bundledDependencies
    : Array.isArray(packageJson?.bundleDependencies)
      ? packageJson.bundleDependencies
      : [];
  return bundledDependencies
    .map((packageName) => typeof packageName === 'string' ? packageName.trim() : '')
    .filter((packageName) => packageName.startsWith('@happier-dev/'));
}

function hasBundledWorkspaceDependencies(packageJson) {
  return collectBundledWorkspaceDependencyNames(packageJson).length > 0;
}

function isBundledPluginUiWorkspacePackage(packageJson, { monorepoRoot, packageDir }) {
  const packageName = String(packageJson.name ?? '');
  return packageName.startsWith('@happier-dev/plugins-')
    && typeof packageJson.scripts?.['build:ui'] === 'string'
    && Boolean(packageJson.scripts['build:ui'].trim())
    && resolve(packageDir) === resolve(monorepoRoot, 'packages/plugins', packageName.slice('@happier-dev/plugins-'.length))
    && readBundledPluginPackageNames(monorepoRoot).includes(packageName);
}

function collectExpectedPackageOutputTargets(packageJson) {
  const candidates = collectPackageBuildOutputTargets(packageJson);
  // A declared plugin UI build is part of the package's atomic dist contract,
  // even though its generated graph is not a JavaScript export target.
  if (
    typeof packageJson?.scripts?.['build:ui'] === 'string'
    && packageJson.scripts['build:ui'].trim()
  ) {
    candidates.push(GENERATED_PLUGIN_UI_ARTIFACTS_MANIFEST_RELATIVE_PATH);
  }

  return [...new Set(candidates)].filter(isPackageBuildDistOutputTarget);
}

function resolveExpectedPackageOutputTargetMatches({ packageDir, distDir, expectedTargets }) {
  return expectedTargets.map((target) => ({
    target,
    paths: resolvePackageBuildOutputTargetMatches({
      packageDir,
      outputDir: distDir,
      target,
    }),
  }));
}

function remapPathToDirectory(path, { sourceDir, destinationDir }) {
  const absolutePath = resolve(path);
  const sourceRoot = resolve(sourceDir);
  if (absolutePath === sourceRoot) return resolve(destinationDir);
  if (absolutePath.startsWith(sourceRoot + sep)) {
    return join(resolve(destinationDir), relative(sourceRoot, absolutePath));
  }
  return absolutePath;
}

function remapDistPathToDir(path, { packageDir, distDir }) {
  return remapPathToDirectory(path, {
    sourceDir: join(packageDir, 'dist'),
    destinationDir: distDir,
  });
}

export function readWorkspaceBuildFileDigest(path, { followSymlinks = false } = {}) {
  const stat = (followSymlinks ? statSync : lstatSync)(path, { bigint: true });
  return readWorkspaceBuildFileDigestAtStat(path, stat);
}

const OUTPUT_FILE_IDENTITY_FIELDS = ['size', 'dev', 'ino'];
const OUTPUT_VERIFICATION_FIELDS = [...OUTPUT_FILE_IDENTITY_FIELDS, 'mtimeNs', 'ctimeNs'];

function outputVerification(stat) {
  return Object.fromEntries(OUTPUT_VERIFICATION_FIELDS.map(key => [key, String(stat[key])]));
}

function outputVerificationMatches(verification, stat) {
  return verification && OUTPUT_VERIFICATION_FIELDS.every(key =>
    typeof verification[key] === 'string' && verification[key] === String(stat[key]));
}

function outputVerificationNeedsPublication(previous, current) {
  // The digest has already been checked. A timestamp change on the same
  // file invalidates the fast digest proof, but does not require a publisher.
  return typeof previous?.mtimeNs !== 'string' || typeof previous.ctimeNs !== 'string'
    || OUTPUT_FILE_IDENTITY_FIELDS.some(key => previous[key] !== current[key]);
}

function readWorkspaceBuildFileDigestAtStat(path, stat, recordedOutput) {
  if (!stat.isFile()) throw new Error(`[workspace-build] expected a build input file: ${path}`);
  if (/^[a-f0-9]{64}$/.test(recordedOutput?.digest)
    && outputVerificationMatches(recordedOutput.verification, stat)) return recordedOutput.digest;
  const digest = readCachedFileDigestSync(path, stat);
  if (digest.startsWith('metadata:')) throw new Error(`[workspace-build] unreadable build input: ${path}`);
  return digest;
}

function digestDirectory(path, hash, { declarationsOnly = false, root = path, followSymlinks = false, recordedOutputs } = {}) {
  if (!existsSync(path)) return;
  for (const name of readdirSync(path).sort()) {
    if (name === BUILD_INPUT_RECORD) continue;
    const child = join(path, name);
    const stat = (followSymlinks ? statSync : lstatSync)(child, { bigint: true });
    if (stat.isDirectory()) digestDirectory(child, hash, { declarationsOnly, root, followSymlinks, recordedOutputs });
    else if (!declarationsOnly || /\.d\.(?:ts|mts|cts)$/.test(name)) {
      hash.update(`${relative(root, child).split(sep).join('/')}\0`);
      if (stat.isFile()) hash.update(readWorkspaceBuildFileDigestAtStat(child, stat,
        recordedOutputs?.get(relative(root, child).split(sep).join('/'))));
      else hash.update(`other:${stat.mode}:${stat.size}:${stat.mtimeNs}`);
      hash.update('\0');
    }
  }
}

function digestDependencyOutputs(packageDir, packageJson, hash, { declarationsOnly = false } = {}) {
  const distDir = join(packageDir, 'dist');
  let recordedOutputs;
  try {
    const record = JSON.parse(readFileSync(join(distDir, BUILD_INPUT_RECORD), 'utf8'));
    if (record.version === 2 && Array.isArray(record.outputs)) {
      recordedOutputs = new Map([...(Array.isArray(record.outputVerification) ? record.outputVerification : []),
        ...record.outputs].map(output => [output.path, output]));
    }
  } catch { /* An unrecorded dependency still uses real content verification. */ }
  digestDirectory(distDir, hash, { declarationsOnly, recordedOutputs });
  const targets = new Set(collectPackageBuildOutputTargets({
    ...packageJson,
    exports: [packageJson.exports, packageJson.imports],
  })
    .filter(isLocalPackageBuildOutputTarget)
    .map((target) => declarationsOnly ? target.replace(/\.(mjs|cjs|js)$/, (_match, extension) => (
      { mjs: '.d.mts', cjs: '.d.cts', js: '.d.ts' }[extension]
    )) : target)
    .filter((target) => (!declarationsOnly || /\.d\.(?:ts|mts|cts)$/.test(target)) && !isPackageBuildDistOutputTarget(target)));
  for (const target of [...targets].sort()) {
    hash.update(`output-target:${target}\0`);
    for (const path of resolvePackageBuildOutputTargetMatches({ packageDir, outputDir: distDir, target })) {
      hash.update(`${relative(packageDir, path).split(sep).join('/')}\0`);
      if (lstatSync(path).isDirectory()) digestDirectory(path, hash, { declarationsOnly, root: packageDir });
      else hash.update(readWorkspaceBuildFileDigest(path));
      hash.update('\0');
    }
  }
}

export function readWorkspacePackageInputFingerprint({
  packageDir,
  dependencyDirs = [],
  env = process.env,
  includeShippedFiles = false,
  excludeGeneratedPluginManifest,
  excludeGeneratedPluginArtifacts = false,
  additionalInputPaths = [],
  dependencyIdentityPathFor,
  identitySourceRepoDir = coerceHappyMonorepoRootFromPath(packageDir) ?? env.HAPPIER_STACK_REPO_DIR,
  identityRepoDir = env.HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR,
  installedDependencyRepoDir,
  resolveTypeScriptCliInvocationImpl = resolveTypeScriptCliInvocation,
  inputParts,
}) {
  const fingerprint = createHash('sha256');
  // The same bytes also feed one digest per input part, so a rebuild can name
  // the part that changed. The fingerprint itself is unchanged by the parts.
  const parts = new Map();
  const partHash = name => {
    if (!inputParts) return fingerprint;
    if (!parts.has(name)) parts.set(name, createHash('sha256'));
    const part = parts.get(name);
    return { update(data) { fingerprint.update(data); part.update(data); return this; } };
  };
  // This orchestrator's own bytes are not hashed: an edit to retention, locking
  // or reporting here rebuilt every package on every host (3de3025bca4). Bump
  // this version when a change here alters what a compilation emits.
  fingerprint.update('happier:workspace-package-build:v3\0');
  const packageJson = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  const inputPaths = readWorkspaceBuildInputs(packageDir, {
    includeShippedFiles,
    // First-party plugin compilation consumes authored src/manifest.ts. Its
    // serialized plugin.json is downstream publisher output; full shipped
    // byte/integrity consumers still include it unless explicitly excluded.
    excludeGeneratedPluginManifest: excludeGeneratedPluginManifest
      ?? (!includeShippedFiles && String(packageJson.name ?? '').startsWith('@happier-dev/plugins-')),
    excludeGeneratedPluginArtifacts,
    additionalInputPaths,
  })
    .map((path) => join(packageDir, path));
  const invocation = resolveTypeScriptCliInvocationImpl({ args: [], env, invocationKind: 'build' });
  const compilerPath = invocation.compilerPath ?? invocation.argsPrefix[0];
  const compilerPackageJson = resolve(dirname(compilerPath), '..', 'package.json');
  // The canonical selector's @typescript installation owns the actual native
  // executable and launcher helpers. Its launcher alone is not tool identity.
  const compilerInstallationDir = dirname(dirname(dirname(compilerPath)));
  // The modules that invoke the compiler and shape its output directory.
  const buildOwnerPaths = ['buildTypeScriptPackageDist.mjs', 'pruneRetiredCompilerOutputs.mjs', 'workspaceOutputScriptArgs.mjs'].map(name => {
    const capturedPath = identitySourceRepoDir && join(identitySourceRepoDir, 'scripts/workspaces', name);
    return capturedPath && existsSync(capturedPath) ? capturedPath : fileURLToPath(new URL(`./${name}`, import.meta.url));
  });
  // Identity is the checkout-relative path: emitted dists carry no checkout-absolute
  // paths, so a relocated copy (snapshot, mirror, worktree) of the same bytes is current.
  const frameRoot = coerceHappyMonorepoRootFromPath(identityRepoDir && identitySourceRepoDir
    ? identityRepoDir : identitySourceRepoDir ?? packageDir);
  const publication = env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR;
  const frameIdentity = path => {
    if (!frameRoot) return path;
    // Routed validation mounts the selected installation outside the checkout.
    // Preserve its module layout and contents, not its lockfile-specific root.
    const mountedPath = publication
      ? remapPathToDirectory(path, { sourceDir: publication, destinationDir: frameRoot })
      : path;
    const relativePath = relative(frameRoot, dependencyGenerationIdentityPath(frameRoot, mountedPath));
    return relativePath && relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)
      ? `repo:${relativePath.split(sep).join('/')}` : path;
  };
  const identityPathFor = path => {
    if (!identityRepoDir || !identitySourceRepoDir) return frameIdentity(path);
    const capturedIdentity = remapPathToDirectory(path, { sourceDir: identitySourceRepoDir, destinationDir: identityRepoDir });
    // Package captures mount installed tools from their immediate source repo.
    // Keep those compiler paths in the same producer frame as captured inputs.
    return frameIdentity(installedDependencyRepoDir && capturedIdentity === path
      ? remapPathToDirectory(capturedIdentity, { sourceDir: installedDependencyRepoDir, destinationDir: identityRepoDir })
      : capturedIdentity);
  };
  const paths = [...new Set([
    ...inputPaths,
    compilerPath,
    compilerPackageJson,
    ...buildOwnerPaths,
  ])].sort((a, b) => identityPathFor(a) < identityPathFor(b) ? -1 : identityPathFor(a) > identityPathFor(b) ? 1 : 0);
  const packageRoot = `${resolve(packageDir)}${sep}`;
  const pathPart = path => path === compilerPath || path === compilerPackageJson ? 'compiler'
    : buildOwnerPaths.includes(path) ? 'build-owners'
      : resolve(path).startsWith(packageRoot) ? 'sources' : 'other-inputs';
  for (const path of paths) {
    const identityPath = identityPathFor(path);
    const stat = lstatSync(path, { bigint: true });
    partHash(pathPart(path)).update(`${identityPath}\0${stat.mode}\0${readWorkspaceBuildFileDigestAtStat(path, stat)}\0`);
  }
  const compiler = partHash('compiler');
  compiler.update(`compiler-installation:${identityPathFor(compilerInstallationDir)}\0`);
  digestDirectory(compilerInstallationDir, compiler, { followSymlinks: true });
  // Installation policy is not a package's dependency identity: unrelated UI
  // lock/patch updates must not invalidate every workspace. Reuse the installed
  // closure owner. Runtime dependencies consume bytes; development and peer
  // dependencies supply declarations to this TypeScript compilation. Routed
  // callers already mount their selected install, so resolve from the caller.
  // Only an explicit capture owner may move the lookup to another view.
  const resolveFrom = join(installedDependencyRepoDir && identitySourceRepoDir
    ? remapPathToDirectory(packageDir, { sourceDir: identitySourceRepoDir, destinationDir: installedDependencyRepoDir })
    : packageDir, 'package.json');
  const runtimeDependencies = collectExternalRuntimeDependencies(packageJson)
    .filter(dependency => !dependency.declaredSpec.startsWith('workspace:'));
  const runtimeDependencyNames = new Set(runtimeDependencies.map(dependency => dependency.name));
  const declarationDependencies = collectExternalRuntimeDependencies({
    dependencies: { ...packageJson.peerDependencies, ...packageJson.devDependencies },
  }).filter(dependency => !dependency.declaredSpec.startsWith('workspace:') && !runtimeDependencyNames.has(dependency.name));
  for (const [dependencies, declarationsOnly] of [[runtimeDependencies, false], [declarationDependencies, true]]) {
    partHash('external-dependencies').update(readSourceRuntimeDependencyIdentity({
      imports: dependencies.map(dependency => ({ path: dependency.name, resolveFrom })),
      declarationsOnly,
      identityPathFor,
    }));
  }
  const dependencyIdentity = dependencyIdentityPathFor ?? identityPathFor;
  for (const dependencyDir of [...dependencyDirs].sort((a, b) => dependencyIdentity(a).localeCompare(dependencyIdentity(b)))) {
    const identityDependencyDir = dependencyIdentity(dependencyDir);
    const hash = partHash(`declarations:${identityDependencyDir}`);
    hash.update(`dependency:${identityDependencyDir}\0`);
    const metadata = JSON.parse(readFileSync(join(dependencyDir, 'package.json'), 'utf8'));
    hash.update(JSON.stringify(Object.fromEntries(
      ['name', 'type', 'main', 'module', 'types', 'typings', 'typesVersions', 'exports', 'imports']
        .map((key) => [key, metadata[key]]),
    )));
    digestDependencyOutputs(dependencyDir, metadata, hash, { declarationsOnly: true });
  }
  if (inputParts) for (const [name, part] of [...parts].sort(([a], [b]) => a.localeCompare(b))) inputParts[name] = part.digest('hex');
  return fingerprint.digest('hex');
}

/** The input parts whose digests differ from an earlier build record, or
 * null when that record predates per-part digests. */
function changedWorkspaceInputParts(previous, current) {
  if (!previous || typeof previous !== 'object' || !current) return null;
  return [...new Set([...Object.keys(previous), ...Object.keys(current)])].filter(name => previous[name] !== current[name]).sort();
}

function changedWorkspaceDependencyOutputs(previous, current) {
  if (!Array.isArray(previous)) return null;
  const before = new Map(previous.map(entry => [entry.packageDir, entry.fingerprint]));
  return current.filter(entry => before.get(entry.packageDir) !== entry.fingerprint).map(entry => `output:${entry.packageDir}`);
}

function collectOutputDigests(distDir, expectedTargetMatches) {
  return [...new Set([
    ...expectedTargetMatches.flatMap(({ paths }) => paths),
    ...collectPublishedDistFiles(distDir).map((path) => join(distDir, path)),
  ])]
    .map((path) => ({
      path: relative(distDir, path).split(sep).join('/'),
      digest: readWorkspaceBuildFileDigest(path),
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

function collectPublishedDistFiles(distDir, relativeDir = '') {
  const directory = relativeDir ? join(distDir, relativeDir) : distDir;
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    if (path === BUILD_INPUT_RECORD) return [];
    if (entry.isDirectory()) return collectPublishedDistFiles(distDir, path);
    return [path];
  }).sort();
}

function readVerifiedOutputRecord(distDir, inputFingerprint, { requirePruned = false, requireCompleteDigests = false, allowQaFailure = true, buildMode = 'qa-runtime' } = {}) {
  try {
    const record = JSON.parse(readFileSync(join(distDir, BUILD_INPUT_RECORD), 'utf8'));
    if (!allowQaFailure && record.qaFailure) return false;
    if (buildMode === 'strict' && record.buildMode === 'qa-runtime') return false;
    if (record.version !== 2 || record.fingerprint !== inputFingerprint || !Array.isArray(record.outputs) || record.outputs.length === 0) {
      return false;
    }
    // Older receipts may cover only declared exports. A semantic-only check
    // can retain emitted bytes only when every recorded file is integrity-bound.
    if (requireCompleteDigests) {
      const digestedPaths = new Set(record.outputs.map(output => output.path));
      if (!Array.isArray(record.files) || record.files.length === 0
        || record.files.some(path => !digestedPaths.has(path))) return false;
    }
    if (requirePruned) {
      const actualFiles = collectPackageOwnedDistFiles(distDir, record.files);
      if (
        !Array.isArray(record.files)
        || record.files.length !== actualFiles.length
        || record.files.some((path, index) => path !== actualFiles[index])
      ) return false;
    }
    let verificationNeeded = false;
    const outputs = record.outputs.map(output => {
      const { path, digest } = output;
      if (typeof path !== 'string' || !path || !/^[a-f0-9]{64}$/.test(digest)) return false;
      const outputPath = resolve(distDir, path);
      if (!outputPath.startsWith(`${resolve(distDir)}${sep}`)) return false;
      const stat = lstatSync(outputPath, { bigint: true });
      if (readWorkspaceBuildFileDigestAtStat(outputPath, stat, output) !== digest) return false;
      const verification = outputVerification(stat);
      if (outputVerificationNeedsPublication(output.verification, verification)) verificationNeeded = true;
      return { ...output, verification };
    });
    if (outputs.some(output => output === false)) return false;
    // Live publication retains older files for already-loaded readers. They
    // still participate in dependency identity, but are not current compiler
    // output. Persist their stat proof in this same publisher-owned record.
    const recordedPaths = new Set(outputs.map(output => output.path));
    const retained = collectPackageOwnedDistFiles(distDir, record.files).filter(path => !recordedPaths.has(path));
    if (retained.some(isCompilerDeclarationOutput)) return false;
    const previousRetained = record.outputVerification ?? [];
    const previousVerification = new Map((Array.isArray(previousRetained) ? previousRetained : [])
      .map(output => [output.path, output]));
    const verification = retained.flatMap(path => {
      const outputPath = join(distDir, path);
      const stat = lstatSync(outputPath, { bigint: true });
      if (!stat.isFile()) return [];
      const previous = previousVerification.get(path);
      const digest = readWorkspaceBuildFileDigestAtStat(outputPath, stat, previous);
      const proof = outputVerification(stat);
      if (previous?.digest !== digest || outputVerificationNeedsPublication(previous.verification, proof)) {
        verificationNeeded = true;
      }
      return [{ path, digest, verification: proof }];
    });
    if (!Array.isArray(previousRetained) || previousRetained.length !== verification.length) verificationNeeded = true;
    return { record: { ...record, outputs, outputVerification: verification }, verificationNeeded };
  } catch {
    return false;
  }
}

function publishedOutputsMatch(distDir, inputFingerprint, options) {
  return Boolean(readVerifiedOutputRecord(distDir, inputFingerprint, options));
}

export function isWorkspacePackageOutputCurrent(packageDir, { dependencyDirs = [], buildMode = 'qa-runtime', env = process.env } = {}) {
  return publishedOutputsMatch(
    join(packageDir, 'dist'),
    readWorkspacePackageInputFingerprint({ packageDir, dependencyDirs, env }),
    { allowQaFailure: false, buildMode },
  ) && publishedDependencyOutputsMatch(join(packageDir, 'dist'), readWorkspaceBuiltDependencies({
    monorepoRoot: coerceHappyMonorepoRootFromPath(packageDir) ?? packageDir, dependencyDirs,
  }));
}

/** Integrity of the recorded build, independently of newer source freshness. */
export function isWorkspacePackageOutputValid(packageDir, { dependencyDirs = [], monorepoRoot } = {}) {
  const distDir = join(packageDir, 'dist');
  try {
    const record = JSON.parse(readFileSync(join(distDir, BUILD_INPUT_RECORD), 'utf8'));
    if (!(typeof record.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(record.fingerprint)
      && publishedOutputsMatch(distDir, record.fingerprint))) return false;
    return JSON.stringify(record.dependencies ?? []) === JSON.stringify(readWorkspaceBuiltDependencies({
      monorepoRoot: monorepoRoot ?? coerceHappyMonorepoRootFromPath(packageDir), dependencyDirs,
    }));
  } catch {
    return false;
  }
}

function readWorkspaceBuiltDependencies({ monorepoRoot, dependencyDirs }) {
  return [...dependencyDirs].sort().map((packageDir) => {
    const hash = createHash('sha256');
    hash.update('happier:workspace-built-dependency:v1\0');
    hash.update(readWorkspaceBuildFileDigest(join(packageDir, 'package.json')));
    digestDependencyOutputs(packageDir, JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')), hash);
    return { packageDir: relative(monorepoRoot, packageDir).split(sep).join('/'), fingerprint: hash.digest('hex') };
  });
}

function publishedDependencyOutputsMatch(distDir, dependencies, { requireRecorded = false } = {}) {
  if (dependencies.length === 0 && !requireRecorded) return true;
  try {
    return JSON.stringify(JSON.parse(readFileSync(join(distDir, BUILD_INPUT_RECORD), 'utf8')).dependencies)
      === JSON.stringify(dependencies);
  } catch {
    return false;
  }
}

function parsePositiveEnvInt(envValue, fallback) {
  const raw = Number.parseInt(String(envValue ?? '').trim(), 10);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}

async function assertNoMissingLocalImportsWithRetry({
  distDir,
  entryPath,
  entryPaths,
  label,
  env,
  onRetry,
}) {
  const attempts = parsePositiveEnvInt(
    env.HAPPIER_WORKSPACE_DIST_IMPORT_VALIDATION_RETRY_ATTEMPTS,
    24,
  );
  const delayMs = parsePositiveEnvInt(
    env.HAPPIER_WORKSPACE_DIST_IMPORT_VALIDATION_RETRY_DELAY_MS,
    250,
  );
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await assertNoMissingLocalImports({ distDir, entryPath, entryPaths, label });
      return;
    } catch (error) {
      lastError = error;
      onRetry?.({
        attempt,
        attempts,
        delayMs,
        entryPath,
        label,
        waitedMs: attempt * delayMs,
        error,
      });
      if (attempt >= attempts - 1) throw error;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, delayMs));
    }
  }

  throw lastError ?? new Error(`[local] ${label} import validation failed for ${entryPath}`);
}

function resolveWorkspacePackageOutputMetadata(packageDir, packageJson, distDir) {
  const expectedTargets = collectExpectedPackageOutputTargets(packageJson);
  const distRoot = resolve(distDir);
  const distEntrypoints = expectedTargets
    .filter((target) => !target.includes('*'))
    .filter((target) => /\.(?:mjs|cjs|js)$/.test(target))
    .map((target) => resolvePackageBuildOutputTargetPath({
      packageDir,
      outputDir: distDir,
      target,
    }))
    .filter((path) => {
      const absolutePath = resolve(path);
      return absolutePath === distRoot || absolutePath.startsWith(distRoot + sep);
    });
  const label = packageJson?.name ? `${packageJson.name} dist build` : 'dist build';
  return { expectedTargets, distEntrypoints, label };
}

async function inspectWorkspacePackageOutput(packageDir, packageJson, {
  env = process.env,
  retryImports = false,
  inputFingerprint,
  builtDependencies = [],
  publicationMode = 'live',
  allowQaFailure = false,
  outputDir = join(packageDir, 'dist'),
  requireCompleteDigests = false,
} = {}) {
  const distDir = outputDir;
  const { expectedTargets, distEntrypoints, label } = resolveWorkspacePackageOutputMetadata(packageDir, packageJson, distDir);
  const expectedTargetMatches = resolveExpectedPackageOutputTargetMatches({
    packageDir,
    distDir,
    expectedTargets,
  });
  const expectedFiles = [...new Set(expectedTargetMatches.flatMap(({ paths }) => paths))];
  const missing = expectedTargetMatches
    .filter(({ paths }) => paths.length === 0)
    .map(({ target }) => target);

  if (expectedTargets.length === 0) {
    return {
      complete: true,
      expectedTargets,
      expectedFiles,
      missing,
      distDir,
      distEntrypoints,
      label,
    };
  }

  const verifiedOutput = missing.length === 0 && inputFingerprint
    && readVerifiedOutputRecord(distDir, inputFingerprint, {
      requirePruned: publicationMode === 'artifact',
      requireCompleteDigests,
      allowQaFailure,
      buildMode: resolveWorkspaceBuildMode({ env }),
    });
  if (verifiedOutput) {
    try {
      if (
        retryImports
        && String(env.HAPPIER_WORKSPACE_DIST_IMPORT_VALIDATION_RETRY_ATTEMPTS ?? '').trim()
      ) {
        await assertNoMissingLocalImportsWithRetry({ distDir, entryPath: distEntrypoints[0], entryPaths: distEntrypoints, label, env });
      } else {
        await assertNoMissingLocalImports({ distDir, entryPaths: distEntrypoints, label });
      }
      return {
        complete: publishedDependencyOutputsMatch(distDir, builtDependencies, { requireRecorded: requireCompleteDigests }),
        compileComplete: true,
        verifiedOutput,
        invalidation: 'dependencies-changed',
        expectedTargets,
        expectedFiles,
        missing,
        distDir,
        distEntrypoints,
        label,
      };
    } catch {
      // A partial import graph is stale even when every package.json target exists.
      return { complete: false, compileComplete: false, invalidation: 'incomplete-imports',
        expectedTargets, expectedFiles, missing, distDir, distEntrypoints, label };
    }
  }

  let invalidation = 'outputs-changed';
  if (missing.length > 0) invalidation = 'missing-outputs';
  else {
    try {
      const record = await readJson(join(distDir, BUILD_INPUT_RECORD));
      if (record.qaFailure && !allowQaFailure) invalidation = 'previous-compiler-failure';
      else if (record.buildMode === 'qa-runtime' && resolveWorkspaceBuildMode({ env }) === 'strict') invalidation = 'unchecked-qa-output';
      else if (record.fingerprint !== inputFingerprint) invalidation = 'inputs-changed';
    } catch { invalidation = 'missing-build-record'; }
  }
  return {
    complete: false,
    compileComplete: false,
    invalidation,
    expectedTargets,
    expectedFiles,
    missing,
    distDir,
    distEntrypoints,
    label,
  };
}

function prependPathEntry(env, entry) {
  const candidate = String(entry ?? '').trim();
  if (!candidate) return;
  const delimiter = process.platform === 'win32' ? ';' : ':';
  const current = String(env.PATH ?? '')
    .split(delimiter)
    .map((value) => value.trim())
    .filter(Boolean);
  env.PATH = [candidate, ...current.filter((value) => value !== candidate)].join(delimiter);
}

async function prepareWorkspaceBuildEnv(packageDir, envIn) {
  const env = { ...(envIn && typeof envIn === 'object' ? envIn : process.env) };
  // PowerShell and cmd.exe name it `Path`. A new `PATH` beside it would hide every inherited entry on Windows.
  const inheritedPathName = Object.keys(env).find((name) => name !== 'PATH' && name.toUpperCase() === 'PATH');
  if (inheritedPathName !== undefined) {
    env.PATH ??= env[inheritedPathName];
    delete env[inheritedPathName];
  }
  env.REDISMS_DISABLE_POSTINSTALL ??= '1';
  prependPathEntry(env, dirname(process.execPath));
  // Node's bin dir can hold a global pnpm. Nested `pnpm` in package scripts must stay the pinned
  // pnpm that runs this build, otherwise it self-switches to packageManager (a download into
  // $HOME that fails with ENOEXEC on macOS) once per script.
  const pnpm = resolvePnpmInvocation(env.npm_execpath).command;
  if (isAbsolute(pnpm)) prependPathEntry(env, dirname(pnpm));
  const workspaceToolBinDirs = await resolveWorkspaceToolBinDirs(packageDir);
  for (const workspaceToolBinDir of workspaceToolBinDirs.reverse()) {
    prependPathEntry(env, workspaceToolBinDir);
  }
  const tsconfigPath = join(packageDir, 'tsconfig.json');
  if (existsSync(tsconfigPath)) env.TSX_TSCONFIG_PATH = tsconfigPath;
  else delete env.TSX_TSCONFIG_PATH;
  return env;
}

async function runPnpm(args, {
  cwd,
  env,
  quiet,
  input = null,
  timeoutMs = null,
  captureFailureDiagnostic = false,
}) {
  const invocation = resolvePnpmCommandInvocation(args, { npmExecPath: env?.npm_execpath });
  const outputMode = quiet ? 'ignore' : 'inherit';
  const stdio = input === null ? outputMode : ['pipe', outputMode, outputMode];
  await run(invocation.command, invocation.args, {
    cwd,
    env,
    stdio,
    ownedProcessGroup: true,
    ...(input === null ? {} : { input }),
    ...(timeoutMs === null ? {} : { timeoutMs }),
    ...(captureFailureDiagnostic ? { captureFailureDiagnostic: true } : {}),
    ...(invocation.windowsVerbatimArguments
      ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments }
      : {}),
  });
}

async function runWorkspacePackageBuild(packageDir, { env, quiet, timeoutMs, captureFailureDiagnostic = quiet }) {
  try {
    await runPnpm(['run', '--silent', 'build'], {
      cwd: packageDir,
      env,
      quiet,
      timeoutMs,
      captureFailureDiagnostic,
    });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(
        `[local] pnpm is required for component at ${packageDir}. Run \`node scripts/ci/setup-pnpm.mjs\` from the repository.`,
        { cause: error },
      );
    }
    throw error;
  }
}

export const defaultWorkspaceBuildBoundary = {
  workerModule: import.meta.url,
  workerExport: 'defaultWorkspaceBuildBoundary',
  prepareEnv: async (packageDir, env) => prepareWorkspaceBuildEnv(packageDir, env),
  runPackageBuild: runWorkspacePackageBuild,
  runPackageScript: (packageDir, script, options) => withWorkspaceOutputScriptArgs(
    { packageDir, scriptName: script, env: options.env },
    (args, env) => runPnpm(args, { cwd: packageDir, ...options, env }),
  ),
};

async function captureWorkspacePackage({ monorepoRoot, packageDir, dependencyDirs, includePriorOwnDist, env }) {
  const lifecycleTemp = await realpath(tmpdir());
  let captureRoot = lifecycleTemp;
  // TypeScript omits JSON emits for sources under node_modules even in a
  // private capture. Keep lifecycle temp overrides for all other captures.
  if (lifecycleTemp.split(sep).some(segment => segment.toLowerCase() === 'node_modules')) {
    captureRoot = join(monorepoRoot, '.happier');
    await mkdir(captureRoot, { recursive: true });
  }
  const { directory, cleanup } = await createOwnedBuildStaging(captureRoot, { prefix: 'happier-workspace-capture' });
  const repoDir = join(directory, 'repo');
  const capturedDirs = [packageDir, ...dependencyDirs];
  try {
    const readPaths = async () => {
      const paths = new Set();
      const visit = async path => {
        const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (!info) return;
        paths.add(relative(monorepoRoot, path));
        if (info.isDirectory()) for (const name of await readdir(path)) await visit(join(path, name));
      };
      for (const dir of capturedDirs) {
        for (const path of readWorkspaceBuildInputs(dir, { includeShippedFiles: true })) await visit(resolve(dir, path));
        // Dependencies' published outputs are build inputs. A full rebuild
        // writes its own outputs to a fresh stage and needs no prior own dist.
        if (dir !== packageDir || includePriorOwnDist) await visit(join(dir, 'dist'));
      }
      for (const name of await readdir(monorepoRoot, { withFileTypes: true })) {
        if (name.isFile()) await visit(join(monorepoRoot, name.name));
      }
      // Package scripts execute the canonical build owner and its process/FS
      // adapters; capture that consumed code as well as the package sources.
      await visit(join(monorepoRoot, 'scripts/workspaces'));
      await visit(join(monorepoRoot, 'apps/stack/scripts/utils'));
      // Public package scripts may self-dispatch through this entry. A source
      // symlink would make its physical repo root escape the captured manifest
      // and turn an already-admitted finite build into unknown compilation.
      await visit(join(monorepoRoot, 'apps/stack/bin/hstack-exec'));
      // The staged build:ui launcher must register this capture's workspace
      // graph even if cli-common is outside the package's dependency closure.
      await visit(join(monorepoRoot, 'packages/cli-common/registerSourceRuntime.mjs'));
      return [...paths];
    };
    const capture = await captureBuildInputFiles({ sourceDir: monorepoRoot, captureDir: repoDir, readPaths });
    const branchDirs = new Set(capture.files.flatMap(file => {
      const dirs = [];
      for (let path = dirname(join(monorepoRoot, file)); path !== monorepoRoot; path = dirname(path)) dirs.push(path);
      return dirs;
    }));
    // Installed tools and unrelated workspaces keep their existing resolution
    // paths. Authored inputs and dependency outputs are physical capture files.
    const mount = async (source, target) => {
      await mkdir(target, { recursive: true });
      for (const entry of await readdir(source, { withFileTypes: true })) {
        if (['.git', '.project', '.happier', 'node_modules'].includes(entry.name) || entry.name.startsWith('.dist.')) continue;
        // The capture's physical source is authoritative. A mirrored checkout pin
        // can otherwise overlay older Protocol schemas onto the captured inputs.
        if (source === monorepoRoot && entry.name === '.happier-tooling-pin') continue;
        const path = join(source, entry.name);
        const destination = join(target, entry.name);
        if (existsSync(destination)) {
          if (entry.isDirectory() && !capturedDirs.includes(source) && branchDirs.has(path)) await mount(path, destination);
          continue;
        }
        if (capturedDirs.includes(source)) continue;
        if (entry.isDirectory()) await symlink(path, destination, process.platform === 'win32' ? 'junction' : 'dir');
        else await cp(path, destination, { verbatimSymlinks: true });
      }
    };
    await mount(monorepoRoot, repoDir);
    await mountCapturedWorkspaceDependencies({ sourceDir: monorepoRoot, captureDir: repoDir,
      workspaceDirs: capturedDirs.map(dir => relative(monorepoRoot, dir)), capturedFiles: capture.files });
    const capturePackageDir = join(repoDir, relative(monorepoRoot, packageDir));
    const captureDependencyDirs = dependencyDirs.map(dir => join(repoDir, relative(monorepoRoot, dir)));
    const packageJson = await readJson(join(capturePackageDir, 'package.json'));
    const identityRepoDir = env.HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR || monorepoRoot;
    const inputParts = {};
    const inputFingerprint = readWorkspacePackageInputFingerprint({ packageDir: capturePackageDir, dependencyDirs: captureDependencyDirs, env,
      identitySourceRepoDir: repoDir, identityRepoDir, installedDependencyRepoDir: monorepoRoot, inputParts });
    const builtDependencies = readWorkspaceBuiltDependencies({ monorepoRoot: repoDir, dependencyDirs: captureDependencyDirs });
    return { packageDir: capturePackageDir, dependencyDirs: captureDependencyDirs, repoDir, inputFingerprint, inputParts, builtDependencies,
      packageJson, ...resolveWorkspacePackageOutputMetadata(packageDir, packageJson, join(packageDir, 'dist')),
      env: { ...env, HAPPIER_STACK_REPO_DIR: repoDir,
        HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: monorepoRoot,
        HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR: identityRepoDir },
      cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}


// A workspace package receipt covers the compiler view. The host store also
// keys on runtime dependency output identities and normalized build mode
// ('strict' vs 'qa-runtime'; 'source-dev' compiles identically to 'qa-runtime').
function sharedOutputCacheBuildMode(buildMode) {
  return buildMode === 'strict' ? 'strict' : 'qa-runtime';
}

function sourcePackageOutputStorePath(env, { inputFingerprint, builtDependencies, buildMode }) {
  const key = createHash('sha256')
    .update(JSON.stringify([inputFingerprint, builtDependencies, sharedOutputCacheBuildMode(buildMode)]))
    .digest('hex');
  return join(getCanonicalHomeDirFromEnv(env), 'cache', 'workspace-package-output', key);
}

const WORKSPACE_PACKAGE_OUTPUT_RETENTION_MS = 12 * 60 * 60 * 1000;

export async function reclaimRetiredPackageOutput(publishing, name, { apply = true, now = Date.now() } = {}) {
  if (!/^[a-f0-9]{64}$/.test(name) || name === basename(publishing)) return;
  const entry = join(dirname(publishing), name);
  const cutoff = now - WORKSPACE_PACKAGE_OUTPUT_RETENTION_MS;
  const isExpired = () => isDirectoryTreeOlderThan(entry, cutoff);
  if (!await isExpired()) return;
  if (!apply) return 'candidate';
  try {
    // Recheck the last read under the same lease used by every hit and publisher.
    return await withWorkspaceBundleLock(async ({ assertOwned }) => {
      if (!await isExpired()) return;
      assertOwned();
      removeOwnedDirectorySync(entry);
      return 'removed';
    }, { lockPath: entry + '.lock', wait: false, env: {} });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    if (error.code !== WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) throw error;
    return 'candidate';
  }
}

/** Explicit maintenance uses the same expiry and entry lock as publication. */
export async function reclaimWorkspacePackageOutputs({ cacheDir, apply = false, now = Date.now() }) {
  const result = { candidates: [], removed: [] };
  const entries = await readdir(cacheDir, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const outcome = await reclaimRetiredPackageOutput(join(cacheDir, 'maintenance'), entry.name, { apply, now });
    if (!outcome) continue;
    const path = join(cacheDir, entry.name);
    result.candidates.push(path);
    if (outcome === 'removed') result.removed.push(path);
  }
  return result;
}

const SHARED_PACKAGE_OUTPUT_LATEST_DIR = '_latest';

function sharedPackageOutputLatestPointerPath(cacheDir, packageName) {
  const key = createHash('sha256').update(String(packageName)).digest('hex');
  return join(cacheDir, SHARED_PACKAGE_OUTPUT_LATEST_DIR, `${key}.json`);
}

export async function readSharedPackageOutputLatestEntry(cacheDir, packageName) {
  if (!packageName) return null;
  const pointer = await readJson(sharedPackageOutputLatestPointerPath(cacheDir, packageName)).catch(error => {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return null;
  });
  if (pointer?.version !== 1 || pointer.packageName !== packageName
    || typeof pointer.entry !== 'string' || !/^[a-f0-9]{64}$/.test(pointer.entry)) {
    return null;
  }
  return pointer.entry;
}

async function writeSharedPackageOutputLatestPointer(publishing, packageName) {
  const entry = basename(publishing);
  if (!packageName || !/^[a-f0-9]{64}$/.test(entry)) return;
  await writeJsonAtomic(sharedPackageOutputLatestPointerPath(dirname(publishing), packageName), {
    version: 1,
    packageName,
    entry,
  });
}

export async function copySharedPackageOutput(source, staging, publishing, record) {
  const parent = dirname(publishing);
  const copy = () => cp(source, staging, { recursive: true, verbatimSymlinks: true });
  const latestEntry = await readSharedPackageOutputLatestEntry(parent, record.packageName);
  if (!latestEntry || latestEntry === basename(publishing)) {
    await copy();
    return;
  }
  const path = join(parent, latestEntry);
  const info = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  const cutoff = Date.now() - WORKSPACE_PACKAGE_OUTPUT_RETENTION_MS;
  if (!info?.isDirectory() || info.mtimeMs <= cutoff) {
    await copy();
    return;
  }
  const readReceipt = () => readJson(join(path, BUILD_INPUT_RECORD)).catch(error => {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return null;
  });
  if ((await readReceipt())?.packageName !== record.packageName) {
    await copy();
    return;
  }
  const digests = new Map(record.outputs.map(({ path, digest }) => [path, digest]));
  try {
    const shared = await withWorkspaceBundleLock(async ({ assertOwned }) => {
      const previous = await readReceipt();
      if (previous?.packageName !== record.packageName || !Array.isArray(previous.outputs)) return false;
      const priorDigests = new Map(previous.outputs.map(({ path, digest }) => [path, digest]));
      let linkUnavailable = false;
      await cp(source, staging, {
        recursive: true,
        verbatimSymlinks: true,
        filter: async (from, to) => {
          const name = relative(source, from).split(sep).join('/');
          const digest = digests.get(name);
          if (linkUnavailable || !digest || priorDigests.get(name) !== digest) return true;
          const prior = join(path, name);
          const [fromInfo, priorInfo] = await Promise.all([lstat(from), lstat(prior).catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return null;
          })]);
          if (!fromInfo.isFile() || !priorInfo?.isFile() || fromInfo.mode !== priorInfo.mode
            || readWorkspaceBuildFileDigest(prior) !== digest) return true;
          assertOwned();
          try {
            await link(prior, to);
            return false;
          } catch (error) {
            if (!['EXDEV', 'EPERM', 'ENOSYS', 'ENOTSUP', 'EMLINK'].includes(error.code)) throw error;
            linkUnavailable = true;
            process.stderr.write(`[workspace-build] package output deduplication unavailable for ${record.packageName}: ${error.code}; copying remaining output\n`);
            return true;
          }
        },
      });
      return true;
    }, { lockPath: path + '.lock', wait: false, env: {} });
    if (shared) return;
  } catch (error) {
    if (error.code !== WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) throw error;
  }
  await copy();
}

export async function publishSharedPackageOutput(source, publishing, record, {
  buildIntoTempThenReplaceImpl = buildIntoTempThenReplace,
} = {}) {
  await buildIntoTempThenReplaceImpl(publishing, staging =>
    copySharedPackageOutput(source, staging, publishing, record), {
    reclaimRetiredEntry: name => reclaimRetiredPackageOutput(publishing, name),
  });
  // Advance the O(1) latest pointer only after atomic materialization succeeds.
  await writeSharedPackageOutputLatestPointer(publishing, record.packageName);
}

async function publishWorkspacePackageDist(distDir, build, { publicationMode = 'live', fingerprint, buildMode, packageName }) {
  await buildIntoTempThenReplace(distDir, build, {
    preserveDestinationPath: true,
    pruneStale: publicationMode === 'artifact' || isCompilerDeclarationOutput,
    retainUnstagedPaths: SOURCE_PLUGIN_UI_PUBLISHER_PATHS,
  });
  await certifyWorkspacePackageDist(distDir, await fingerprint(), buildMode, packageName);
}

async function certifyWorkspacePackageDist(distDir, fingerprint, buildMode, packageName) {
  const verified = readVerifiedOutputRecord(distDir, fingerprint, { buildMode });
  if (!verified) throw new Error(`[workspace-build] published output verification failed for ${packageName}`);
  await writeJsonAtomic(join(distDir, BUILD_INPUT_RECORD), verified.record);
}

async function ensureWorkspacePackageBuiltUnderLock(options) {
  const { monorepoRoot: sourceDir, packageDir, env: buildEnv, signal } = options;
  // Shared packages do not compile against the generated server Prisma client.
  const component = relative(sourceDir, packageDir).split(sep)[0] === 'packages' ? 'workspace-package' : undefined;
  return await withBuildInputDependencies({ sourceDir, env: buildEnv, signal, component },
    (env, publication) => consumeWorkspacePackageBuildInputs({ ...options, env, dependencyPublication: publication }));
}

// A batch can outlive its original disk observation. Inherited compute and
// cache copies do not request new capacity. Inspect the actual write roots
// without ever joining a queue while holding publication leases.
async function assertWorkspacePackageWriteBudget(env, packageDir, additionalWriteRoots) {
  const minimumFreeBytes = Number(env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES ?? 0);
  if (minimumFreeBytes === 0) return;
  const { createWorkerFilesystemSweep, inspectWorkerDiskBudget } =
    await import('../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs');
  let budget;
  try {
    budget = await inspectWorkerDiskBudget({ commandClass: 'package-dist', repoDir: packageDir,
      additionalWriteRoots, minimumFreeBytes, observeFilesystem: createWorkerFilesystemSweep() });
  } catch (cause) {
    throw Object.assign(new Error('[workspace-build] disk observation failed', { cause }), { code: 'HSTACK_DISK_UNAVAILABLE' });
  }
  if (!budget.admitted) {
    throw Object.assign(new Error(`[workspace-build] ${budget.reason}`), { code: budget.code ?? 'HSTACK_DISK_UNAVAILABLE' });
  }
}

async function consumeWorkspacePackageBuildInputs({
  dependencyPublication,
  monorepoRoot,
  packageDir,
  packageJsonPath,
  manifestIdentity,
  quiet,
  env,
  force,
  requestedBuildAt,
  timeoutMs,
  onPackageBuildStart,
  onPackageBuildDone,
  waited,
  heldLockValue,
  workspaceBuildBoundary,
  publicationMode,
  buildMode,
  dependencyDirs,
  sharedOutput,
  cacheOnly = false,
}) {
  const initialPackageJson = await readJson(packageJsonPath);
  // Workers queued by an earlier owner already checked the live manifest.
  const expectedManifest = manifestIdentity ?? workspacePackageManifestIdentity(initialPackageJson);
  assertWorkspacePackageManifest(initialPackageJson, expectedManifest, packageDir);
  let inputFingerprint = readWorkspacePackageInputFingerprint({ packageDir, dependencyDirs, env });
  let builtDependencies = readWorkspaceBuiltDependencies({ monorepoRoot, dependencyDirs });
  const state = await inspectWorkspacePackageOutput(packageDir, initialPackageJson, {
    env,
    retryImports: true,
    inputFingerprint,
    builtDependencies,
    publicationMode,
  });
  const {
    expectedTargets: initialExpectedTargets,
    missing: missingBefore,
    distDir,
  } = state;
  if (initialExpectedTargets.length === 0) return { built: false, reason: 'no-expected-files' };
  // Force requests a new compile relative to this demand. A concurrent
  // publisher may already have satisfied it while admission was pending.
  const forcedBuildCompleted = force && state.complete
    && typeof state.verifiedOutput.record.builtAt === 'string'
    && state.verifiedOutput.record.builtAt !== requestedBuildAt;
  if (state.complete && (!force || forcedBuildCompleted)) {
    await dependencyPublication.assertCurrent();
    if (state.verifiedOutput.verificationNeeded) {
      // Initial inspection is read-only. Only this admitted publisher may
      // persist successful migration/reverification of worker-local identity.
      await assertWorkspacePackageWriteBudget(env, packageDir);
      await writeJsonAtomic(join(distDir, BUILD_INPUT_RECORD), state.verifiedOutput.record);
    }
    return {
      built: false,
      reason: waited || forcedBuildCompleted ? 'concurrent_build_already_completed' : 'already-built',
    };
  }

  if (sharedOutput && sourcePackageOutputStorePath(env, { inputFingerprint, builtDependencies, buildMode }) === sharedOutput) {
    const cached = await inspectWorkspacePackageOutput(packageDir, initialPackageJson, {
      env, inputFingerprint, builtDependencies, outputDir: sharedOutput, publicationMode: 'artifact', requireCompleteDigests: true,
    });
    if (cached.complete) {
      await assertWorkspacePackageWriteBudget(env, packageDir);
      await publishWorkspacePackageDist(distDir, async staging => {
        await cp(sharedOutput, staging, { recursive: true, verbatimSymlinks: true });
        await dependencyPublication.assertCurrent();
      }, { publicationMode, fingerprint: () => inputFingerprint, buildMode, packageName: initialPackageJson.name });
      const now = new Date();
      await utimes(sharedOutput, now, now);
      return { built: false, reason: 'shared-output-reused' };
    }
  }

  if (cacheOnly) return null;
  await assertWorkspacePackageWriteBudget(env, packageDir, sharedOutput ? [tmpdir(), sharedOutput] : [tmpdir()]);
  let refreshOnly = !force && state.compileComplete;
  let checkOnly = !force && buildMode === 'strict' && state.invalidation === 'unchecked-qa-output'
    && publishedOutputsMatch(distDir, inputFingerprint, {
      requireCompleteDigests: true, allowQaFailure: false,
    }) && publishedDependencyOutputsMatch(distDir, builtDependencies);
  const priorRecord = refreshOnly || checkOnly ? await readJson(join(distDir, BUILD_INPUT_RECORD)) : null;
  // The record this preparation replaces: this tree's own, else the newest
  // shared output of the package on this host. It names what changed.
  const readComparedRecord = async () => {
    const local = await readJson(join(distDir, BUILD_INPUT_RECORD)).catch(() => null);
    if (local) return local;
    const cacheDir = join(getCanonicalHomeDirFromEnv(env), 'cache', 'workspace-package-output');
    const latest = await readSharedPackageOutputLatestEntry(cacheDir, initialPackageJson.name).catch(() => null);
    return latest ? await readJson(join(cacheDir, latest, BUILD_INPUT_RECORD)).catch(() => null) : null;
  };
  const comparedRecord = force ? null : await readComparedRecord();

  if (!initialPackageJson?.scripts?.build) {
    throw new Error(
      `[local] missing build outputs for ${initialPackageJson?.name ?? packageDir}:\n`
      + missingBefore.map((path) => `- ${path}`).join('\n')
      + '\nFix: add a build script, or ensure the package does not export dist/* paths.',
    );
  }

  syncBundledWorkspacePackages({
    repoRoot: monorepoRoot,
    hostPackageDirs: [packageDir],
    // This is the live compiler host, even when its output is an artifact.
    // Physical artifact packages belong to packaging's own staged destination.
    publicationMode: 'live',
    replaceExisting: true,
    pruneStale: true,
    syncId: `workspace-build.${process.pid}`,
  });

  if (!refreshOnly) await onPackageBuildStart?.({
    packageDir,
    packageName: String(initialPackageJson?.name ?? '').trim(),
  });
  // Every compiler consumes one private input view, including strict builds.
  // Later authored edits invalidate the next demand, never this publication.
  const capture = await captureWorkspacePackage({
    monorepoRoot, packageDir, dependencyDirs, includePriorOwnDist: refreshOnly || checkOnly, env,
  });
  const shareCapturedOutput = sharedOutput && sourcePackageOutputStorePath(env, { ...capture, buildMode }) === sharedOutput;
  if (sharedOutput && !shareCapturedOutput) {
    process.stderr.write(`[workspace-build] building captured inputs for ${initialPackageJson.name} without shared output reuse\n`);
  }
  const { packageDir: buildPackageDir, packageJson, expectedTargets, distEntrypoints, label } = capture;
  const reportImportRetry = createWorkspaceBuildWaitNotifier({ env, label, kind: 'imports' });
  if (capture.inputFingerprint !== inputFingerprint) {
    refreshOnly = false;
    checkOnly = false;
  }
  inputFingerprint = capture.inputFingerprint;
  builtDependencies = capture.builtDependencies;
  let publishedRecord;
  const publishOutputs = async (tmpDistDir) => {
    if (isBundledPluginUiWorkspacePackage(packageJson, { monorepoRoot, packageDir })) {
      // Derive the UI compiler's manifest from the same private authored inputs.
      // Later checkout edits invalidate the next demand, never this publication.
      bundledPluginUiManifestGenerator ??= createCliSourceLoader('happier-workspace-plugin-generator')
        .then(loader => loader.import(new URL('../../apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', import.meta.url).href, import.meta.url));
      const { prepareBundledPluginUiManifestForWorkspaceBuild } = await bundledPluginUiManifestGenerator;
      await prepareBundledPluginUiManifestForWorkspaceBuild({
        repoRoot: capture.repoDir, packageName: packageJson.name, env: capture.env,
      });
    }
    const buildEnv = {
      ...capture.env,
      HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue,
      HAPPIER_WORKSPACE_DIST_OUTPUT_DIR: tmpDistDir,
      [WORKSPACE_PACKAGE_PREREQUISITES_READY_ENV_VAR]: '1',
      [WORKSPACE_DIST_CHECK_ONLY_ENV]: checkOnly ? '1' : '0',
    };
    // QA fallback needs the compiler's diagnostic even when preparation is
    // verbose. The adapters transport evidence; this owner decides eligibility.
    const options = { env: buildEnv, quiet, timeoutMs, captureFailureDiagnostic: quiet || buildMode !== 'strict' };
    try {
      if (refreshOnly) {
        const runScript = workspaceBuildBoundary.runPackageScript ?? defaultWorkspaceBuildBoundary.runPackageScript;
        if (packageJson.scripts?.prebuild) await runScript(buildPackageDir, 'prebuild', options);
        if (packageJson.scripts?.['build:ui']) {
          // Live dist may retain prior generations. Only the recorded current
          // tree may seed an output-only refresh or an artifact publication.
          for (const path of priorRecord.files) {
            const sourceDistDir = join(buildPackageDir, 'dist');
            const sourcePath = resolve(sourceDistDir, path);
            if (!sourcePath.startsWith(`${resolve(sourceDistDir)}${sep}`)) throw new Error(`[workspace-build] invalid recorded output: ${path}`);
            const destinationPath = join(tmpDistDir, path);
            await mkdir(dirname(destinationPath), { recursive: true });
            await cp(sourcePath, destinationPath);
          }
          await runScript(buildPackageDir, 'build:ui', options);
        }
      } else {
        if (checkOnly) {
          for (const path of priorRecord.files) {
            const sourcePath = resolve(distDir, path);
            if (!sourcePath.startsWith(`${resolve(distDir)}${sep}`)) throw new Error(`[workspace-build] invalid recorded output: ${path}`);
            const destinationPath = join(tmpDistDir, path);
            await mkdir(dirname(destinationPath), { recursive: true });
            await cp(sourcePath, destinationPath, { preserveTimestamps: true });
          }
        }
        await workspaceBuildBoundary.runPackageBuild(buildPackageDir, options);
      }
    } catch (error) {
      throw new WorkspacePackageBuildError(error);
    }

    const stagedExpectedTargetMatches = resolveExpectedPackageOutputTargetMatches({
      packageDir,
      distDir: tmpDistDir,
      expectedTargets,
    });
    const missingStaged = stagedExpectedTargetMatches
      .filter(({ paths }) => paths.length === 0)
      .map(({ target }) => target);
    if (missingStaged.length > 0) {
      throw new Error(
        `[local] build completed but expected staged outputs are still missing for ${packageJson?.name ?? packageDir}:\n`
        + missingStaged.map((path) => `- ${path}`).join('\n')
        + '\nFix: ensure the package build honors HAPPIER_WORKSPACE_DIST_OUTPUT_DIR or generates the files referenced by package.json exports/main/types.',
      );
    }
    const stagedEntrypoints = distEntrypoints.map(entryPath => remapDistPathToDir(entryPath, { packageDir, distDir: tmpDistDir }));
    await assertNoMissingLocalImportsWithRetry({
      distDir: tmpDistDir,
      entryPath: stagedEntrypoints[0],
      entryPaths: stagedEntrypoints,
      label,
      env,
      onRetry: reportImportRetry,
    });
    if (JSON.stringify(readWorkspaceBuiltDependencies({ monorepoRoot: capture.repoDir, dependencyDirs: capture.dependencyDirs })) !== JSON.stringify(builtDependencies)
      || (checkOnly && !publishedOutputsMatch(distDir, inputFingerprint, { requireCompleteDigests: true, allowQaFailure: false }))) {
      // A compiler must not rewrite its admitted dependency outputs or the
      // checked candidate. Source generators may derive private inputs.
      throw new BuildInputDriftError(`[workspace-build] dependency or checked output changed while building ${packageJson.name ?? packageDir}; candidate not published; rerun the phase`);
    }
    const record = {
      version: 2,
      packageName: packageJson.name,
      // A runtime-only refresh cannot upgrade emit-only compiler evidence.
      buildMode: refreshOnly ? priorRecord.buildMode ?? 'strict' : buildMode === 'source-dev' ? 'qa-runtime' : buildMode,
      builtAt: refreshOnly ? priorRecord.builtAt : new Date().toISOString(),
      fingerprint: inputFingerprint,
      inputParts: capture.inputParts,
      dependencies: builtDependencies,
      outputs: refreshOnly && tmpDistDir === distDir
        ? priorRecord.outputs
        : collectOutputDigests(tmpDistDir, stagedExpectedTargetMatches),
      files: refreshOnly && tmpDistDir === distDir ? priorRecord.files : collectPublishedDistFiles(tmpDistDir),
      ...(refreshOnly && tmpDistDir === distDir && priorRecord.outputVerification
        ? { outputVerification: priorRecord.outputVerification } : {}),
    };
    // Reference-only refreshes replace the receipt, never the compiler output.
    await dependencyPublication.assertCurrent();
    await writeJsonAtomic(join(tmpDistDir, BUILD_INPUT_RECORD), record);
    publishedRecord = record;
    if (shareCapturedOutput && tmpDistDir !== distDir) {
      await publishSharedPackageOutput(tmpDistDir, sharedOutput, record);
    }
  };
  try {
    assertWorkspacePackageManifest(packageJson, expectedManifest, packageDir);
    if (refreshOnly && !packageJson.scripts?.['build:ui']) {
      await publishOutputs(distDir);
      await certifyWorkspacePackageDist(distDir, publishedRecord.fingerprint, buildMode, packageJson.name ?? packageDir);
    } else {
      await publishWorkspacePackageDist(distDir, publishOutputs, {
        publicationMode, fingerprint: () => publishedRecord.fingerprint, buildMode, packageName: packageJson.name ?? packageDir,
      });
    }
  } catch (error) {
    // Compiler diagnostics retain the existing development-only fallback.
    // Unsafe dependency/output drift never admits retained output as success.
    const diagnosticSummary = buildMode !== 'strict' && !refreshOnly ? compilerDiagnosticSummary(error) : null;
    if (!diagnosticSummary || !isWorkspacePackageOutputValid(packageDir, { monorepoRoot, dependencyDirs })) throw error;
    const recordPath = join(distDir, BUILD_INPUT_RECORD);
    const record = await readJson(recordPath);
    const lastGreen = await inspectWorkspacePackageOutput(packageDir, packageJson, {
      env: { ...env, [WORKSPACE_BUILD_MODE_ENV]: 'qa-runtime' },
      inputFingerprint: record.fingerprint, builtDependencies, allowQaFailure: true,
    });
    if (!lastGreen.complete || !Array.isArray(record.files) || record.files.some((path) => !existsSync(join(distDir, path)))) throw error;
    await writeJsonAtomic(recordPath, { ...record, qaFailure: {
      diagnosticSummary,
      lastGreenBuiltAt: record.builtAt ?? record.qaFailure?.lastGreenBuiltAt ?? statSync(recordPath).mtime.toISOString(),
    } });
    const stalePackage = readQaStalePackage(packageDir, packageJson.name, { monorepoRoot, dependencyDirs });
    if (!stalePackage) throw error;
    await onPackageBuildDone?.({ packageDir, packageName: packageJson.name, stalePackage });
    process.stderr.write(`[workspace-build] QA last-green fallback: ${packageJson.name}; output=${stalePackage.outputIdentity}; builtAt=${stalePackage.lastGreenBuiltAt}; dist=${distDir}\n${diagnosticSummary}\n`);
    return { built: false, reason: 'qa-last-green', stalePackage };
  } finally {
    await capture.cleanup();
  }
  if (!refreshOnly) await onPackageBuildDone?.({
    packageDir,
    packageName: String(packageJson?.name ?? '').trim(),
  });


  const changedInputs = force || !comparedRecord ? null : refreshOnly
    ? changedWorkspaceDependencyOutputs(comparedRecord.dependencies, builtDependencies)
    : comparedRecord.fingerprint === inputFingerprint
      ? changedWorkspaceDependencyOutputs(comparedRecord.dependencies, builtDependencies)
      : changedWorkspaceInputParts(comparedRecord.inputParts, capture.inputParts);
  return { built: !refreshOnly, refreshed: refreshOnly, reason: refreshOnly ? 'runtime-outputs-refreshed' : 'rebuilt',
    invalidation: force ? 'forced' : state.invalidation, changedInputs };
}

function workspacePackageBuildStateCurrent(state) {
  return state.expectedTargets.length === 0
    || (state.complete && !state.verifiedOutput.verificationNeeded);
}

function currentWorkspacePackageResult(state, force) {
  if (state.expectedTargets.length === 0) return { built: false, reason: 'no-expected-files' };
  if (!force && workspacePackageBuildStateCurrent(state)) return { built: false, reason: 'already-built' };
  return null;
}

async function inspectWorkspacePackageBuildState(packageDir, packageJson, {
  monorepoRoot, dependencyDirs, env, publicationMode = 'live',
}) {
  const inputFingerprint = readWorkspacePackageInputFingerprint({ packageDir, dependencyDirs, env });
  const builtDependencies = readWorkspaceBuiltDependencies({ monorepoRoot, dependencyDirs });
  return { inputFingerprint, builtDependencies, ...await inspectWorkspacePackageOutput(packageDir, packageJson, {
    env, publicationMode, inputFingerprint, builtDependencies,
  }) };
}

function workspacePackageManifestIdentity(manifest) {
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

function assertWorkspacePackageManifest(manifest, identity, packageDir) {
  if (workspacePackageManifestIdentity(manifest) !== identity) {
    throw new BuildInputDriftError(`[workspace-build] package graph changed: ${packageDir}`);
  }
}

async function ensureWorkspacePackageBuilt(packageDir, {
  monorepoRoot,
  plannedManifest,
  quiet,
  env: envIn,
  force,
  timeoutMs,
  onPackageBuildStart,
  onPackageBuildDone,
  workspaceBuildBoundary,
  publicationMode,
  buildMode,
  dependencyDirs,
  signal,
  inheritedAdmission,
  typecheckDeclarationPhase,
  waitForAdmission,
}) {
  signal?.throwIfAborted();
  const packageJsonPath = join(packageDir, 'package.json');
  const packageJson = await readJson(packageJsonPath);
  const manifestIdentity = workspacePackageManifestIdentity(plannedManifest);
  assertWorkspacePackageManifest(packageJson, manifestIdentity, packageDir);
  // Reuse the existing successful compiler receipt, not a separate generation
  // or completion ledger. Failed builds and reference-only refreshes retain it.
  const requestedBuildAt = force
    ? (await readJson(join(packageDir, 'dist', BUILD_INPUT_RECORD)).catch(() => null))?.builtAt ?? null
    : null;
  const initial = await inspectWorkspacePackageBuildState(packageDir, packageJson, {
    monorepoRoot, dependencyDirs, env: envIn, publicationMode,
  });
  const current = currentWorkspacePackageResult(initial, force);
  if (current) return current;

  const env = await workspaceBuildBoundary.prepareEnv(packageDir, envIn);
  const lockPath = resolveWorkspacePackageBuildLockPath(packageDir, packageJson);
  // UI manifests and bundles are produced in the private capture. Only a
  // publisher of shared bundled dependency copies needs workspace custody.
  const workspaceBundleLockPath = hasBundledWorkspaceDependencies(packageJson)
    ? resolveWorkspaceBundleLockPath(monorepoRoot)
    : null;
  const sharedOutput = publicationMode === 'live' && !force
    && !workspaceBundleLockPath && !packageJson.scripts?.['build:ui'] && !initial.compileComplete
    ? sourcePackageOutputStorePath(env, { ...initial, buildMode }) : null;
  const locks = [...(workspaceBundleLockPath ? [workspaceBundleLockPath] : []), lockPath,
    ...(sharedOutput ? [`${sharedOutput}.lock`] : [])];
  const resources = { locks: locks.map(path => ({ path })), env, signal };
  const publish = (env, { waited }, cacheOnly = false) => ensureWorkspacePackageBuiltUnderLock({
    monorepoRoot, packageDir, packageJsonPath, manifestIdentity, quiet, env, force, requestedBuildAt, timeoutMs,
    onPackageBuildStart, onPackageBuildDone, waited, heldLockValue: env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
    workspaceBuildBoundary, publicationMode, buildMode, dependencyDirs, sharedOutput, cacheOnly,
  });
  // A verified shared result does not need compiler capacity. The under-lock
  // lookup can reject a moved/corrupt entry, in which case admit a real build.
  if (sharedOutput && existsSync(join(sharedOutput, BUILD_INPUT_RECORD))) {
    // Cache hits use the admitted publication wait even inside an exact test
    // slot. Admission unwinds partial locks before observing the publisher.
    const result = await withWorkspaceBuildResources({ ...resources, admittedResourceWait: true, typecheckDeclarationPhase },
      (leaseEnv, custody) => publish(leaseEnv, custody, true));
    if (result) return result;
  }
  // A standalone publisher needs its own admission. The admitted batch already
  // runs in its worker and uses the in-process publication path below.
  if (workspaceBuildBoundary.workerModule) {
    const { resolveWorkspacePackageBuildAdmissionClass } = await import('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
    const { root: resultDir, cleanup: cleanupResultDir } = createWorkspaceBuildResultDirectory('happier-workspace-build-result-');
    const resultPath = join(resultDir, 'result.json');
    const request = { monorepoRoot, packageDir, packageJsonPath, manifestIdentity, quiet, force, requestedBuildAt, timeoutMs,
      publicationMode, buildMode, dependencyDirs, resultPath,
      boundaryModule: workspaceBuildBoundary.workerModule,
      boundaryExport: workspaceBuildBoundary.workerExport,
      sharedOutput, locks };
    // The admission adapter already transports stdout incrementally. Keep
    // compiler output visible, while serializing callbacks before returning
    // the worker's terminal result (including failure with an active package).
    const decoder = new StringDecoder('utf8');
    let buffered = '', callbackError, callbacks = Promise.resolve();
    const consumeLine = line => {
      if (!line.startsWith(WORKSPACE_BUILD_EVENT_PREFIX)) {
        process.stdout.write(line);
        return;
      }
      callbacks = callbacks.then(async () => {
        const event = JSON.parse(line.slice(WORKSPACE_BUILD_EVENT_PREFIX.length));
        if (event.kind !== 'start' && event.kind !== 'done') throw new Error('Invalid workspace build progress event');
        await (event.kind === 'start' ? onPackageBuildStart : onPackageBuildDone)?.(event.value);
      }).catch(error => { callbackError ??= error; });
    };
    const consumeStdout = chunk => {
      buffered += decoder.write(chunk);
      for (let index; (index = buffered.indexOf('\n')) !== -1;) {
        consumeLine(buffered.slice(0, index + 1));
        buffered = buffered.slice(index + 1);
      }
    };
    try {
      const runWorker = async env => runWorkspaceBuildAdmission({
        command: process.execPath,
        args: [fileURLToPath(import.meta.url), '--workspace-package-worker', JSON.stringify(request)],
        locks: request.locks.map(path => ({ path })),
        ...(workspaceBuildBoundary.workerLauncherPath ? { launcherPath: workspaceBuildBoundary.workerLauncherPath } : {}),
        cwd: packageDir,
        env,
        signal,
        admissionRequired: requiresTypeScriptAdmission({ env }),
        admissionClass: await resolveWorkspacePackageBuildAdmissionClass({ packageJson, cwd: packageDir, env, repoRoot: monorepoRoot }),
        inheritedAdmission,
        waitForAdmission,
        stdio: ['inherit', 'pipe', 'inherit'], stderrTail: true,
        captureStdout: false,
        onStdout: consumeStdout,
      });
      // Reuse the batch's capacity, acquiring the same publication leases as
      // an independent package build only until this worker has published.
      const terminal = inheritedAdmission
        ? await withWorkspaceBuildResources({ locks: request.locks.map(path => ({ path })),
          env, signal, admittedResourceWait: true }, runWorker)
        : await runWorker(env);
      buffered += decoder.end();
      if (buffered) consumeLine(buffered);
      await callbacks;
      if (callbackError) throw callbackError;
      if (!existsSync(resultPath)) {
        if (terminal.error) throw terminal.error;
        throw incompleteWorkerError(`[workspace-build] preparation worker failed for ${packageJson.name ?? packageDir}`, terminal, env);
      }
      const response = JSON.parse(await readFile(resultPath, 'utf8'));
      if (response.error) throw deserializeWorkspaceBuildError(response.error);
      if (terminal.error || terminal.status !== 0 || terminal.signal) {
        throw terminal.error ?? new Error(`[workspace-build] preparation worker did not complete for ${packageJson.name ?? packageDir}`);
      }
      return response.result;
    } finally {
      await cleanupResultDir();
    }
  }
  // The in-process compiler boundary uses the same joint resource owner.
  // Never retain dependency/global publication custody while awaiting a
  // package publisher. The under-lock inspection already resolves completed
  // concurrent builds, so a second waiter-specific currentness probe is redundant.
  return await withWorkspaceBuildResources({ ...resources, admittedResourceWait: inheritedAdmission }, publish);
}

// Wait for already admitted siblings before returning a failure.
// Prefer a genuine build error over drift: movement must not hide compilation
// failures or leave admitted sibling work unsettled.
async function settleWorkspaceBuilds(promises) {
  const results = await Promise.allSettled(promises);
  const failures = results.filter((result) => result.status === 'rejected');
  if (failures.length) {
    throw (failures.find((result) => !(result.reason instanceof BuildInputDriftError)) ?? failures[0]).reason;
  }
  return results.map((result) => result.value);
}

async function runWorkspaceBuildPlan(plan, operation) {
  const pending = new Map();
  for (const [name, input] of plan) {
    const dependencies = input.dependencies.map(dependency => pending.get(dependency));
    pending.set(name, settleWorkspaceBuilds(dependencies).then(() => operation(name, input)));
  }
  await settleWorkspaceBuilds([...pending.values()]);
}

async function ensureWorkspacePackageNamesBuilt(monorepoRoot, packageNames, options) {
  return await withSingleTrailingBuildPass({ run: trailing => ensureWorkspacePackageNamesBuiltPass(
    monorepoRoot, packageNames, trailing ? { ...options, workspaceGraph: null } : options,
  ) });
}

async function preparePlannedProtocolExports(plan, packageJsonByDir, { env, publicationMode, signal, inheritedAdmission }) {
  const protocol = plan.get('@happier-dev/protocol');
  if (!protocol) return;
  const generator = join(protocol.dir, 'scripts/generate-exports.mjs');
  if (!existsSync(generator)) return;
  const { prepareProtocolExports } = await import(pathToFileURL(generator).href);
  try {
    const manifest = await prepareProtocolExports({ packageRoot: protocol.dir, env, publicationMode, signal });
    // Export publication changes no dependency edges. Use the prepared
    // manifest for admission identity and for the compiler input capture.
    protocol.manifest = manifest;
    packageJsonByDir.set(protocol.dir, manifest);
  } catch (error) {
    if (inheritedAdmission && error.code === WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) {
      // Inputs can change while queued. Yield capacity before the existing
      // trailing pass repeats preparation and competes for the lease.
      throw Object.assign(new Error(error.message, { cause: error }), {
        code: 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED',
      });
    }
    throw error;
  }
}

/** One line per preparation pass in the job output: how many package outputs
 * were current, reused, refreshed or rebuilt, and the inputs that caused it. */
function summarizeWorkspacePackageOutcomes(outcomes, { detailed = false } = {}) {
  const counts = { current: 0, reused: 0, refreshed: 0, rebuilt: 0, other: 0 };
  const causes = new Map();
  const lines = [];
  for (const { packageName, reason, invalidation, changedInputs } of outcomes) {
    const kind = reason === 'already-built' || reason === 'no-expected-files' || reason === 'concurrent_build_already_completed' ? 'current'
      : reason === 'shared-output-reused' ? 'reused'
        : reason === 'runtime-outputs-refreshed' ? 'refreshed'
          : reason === 'rebuilt' ? 'rebuilt' : 'other';
    counts[kind] += 1;
    if (kind !== 'rebuilt' && kind !== 'refreshed') continue;
    const named = changedInputs?.length ? changedInputs : [invalidation ?? 'unknown'];
    for (const cause of named) causes.set(cause, (causes.get(cause) ?? 0) + 1);
    if (detailed) lines.push(`[workspace-build] ${packageName}: ${kind} (${invalidation}; ${named.join(', ')})\n`);
  }
  if (counts.reused + counts.refreshed + counts.rebuilt + counts.other === 0) return '';
  const ranked = [...causes].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([cause, count]) => `${cause} x${count}`);
  return `${lines.join('')}[workspace-build] ${outcomes.length} package outputs: ${counts.current} current, ${counts.reused} reused, `
    + `${counts.refreshed} refreshed, ${counts.rebuilt} rebuilt${counts.other ? `, ${counts.other} other` : ''}`
    + `${ranked.length ? `; because: ${ranked.join(', ')}` : ''}\n`;
}

async function ensureWorkspacePackageNamesBuiltPass(monorepoRoot, packageNames, {
  quiet,
  env,
  forcePackageNames = [],
  timeoutMs,
  onPackageBuildStart,
  onPackageBuildDone,
  onPackageBuildResult,
  visitedNames = [],
  includeDevDependencies,
  workspaceGraph: workspaceGraphIn = null,
  workspaceBuildBoundary,
  publicationMode,
  buildMode,
  maxConcurrentBuilds,
  inheritedAdmission,
  typecheckDeclarationPhase,
  waitForAdmission,
  isolatePluginFailures = false,
  failFast = false,
  signal,
}) {
  const built = [];
  const refreshed = [];
  const outcomes = [];
  const pluginFailures = [];
  const stalePackages = new Map();
  let firstBuildError;
  signal?.throwIfAborted();
  const forced = new Set(forcePackageNames);
  // Scheduling shares one graph observation. Admission and publication still
  // read current inputs independently. No observation survives this demand.
  const { packageDirsByName, packageJsonByDir } = workspaceGraphIn
    ? workspaceGraphIn : await readWorkspacePackageGraph(monorepoRoot);
  const plan = planWorkspacePackageBuilds(packageNames ?? [], { packageDirsByName, packageJsonByDir }, {
    includeDevDependencies, visitedNames,
  });
  await preparePlannedProtocolExports(plan, packageJsonByDir, { env, publicationMode, signal, inheritedAdmission });
  const scheduleConcurrentPackageBuild = createAsyncConcurrencyLimiter(maxConcurrentBuilds);
  const scheduleBundledWorkspacePackageBuild = createAsyncConcurrencyLimiter(1);
  const schedulePackageBuild = (packageJson, packageDir, operation) => (
    hasBundledWorkspaceDependencies(packageJson)
      // Queue before taking general build capacity: a sibling otherwise starts
      // waiting on the shared publication lease held by this same invocation.
      ? scheduleBundledWorkspacePackageBuild(() => scheduleConcurrentPackageBuild(operation))
      : scheduleConcurrentPackageBuild(operation)
  );

  const recordPluginFailure = (packageName, error) => {
    if (signal?.aborted || !isolatePluginFailures || publicationMode === 'artifact'
      || !packageName.startsWith('@happier-dev/plugins-')) throw error;
    pluginFailures.push(createBundledPluginPublicationFailure({
      repoRoot: monorepoRoot, packageName, error,
    }));
  };

  await runWorkspaceBuildPlan(plan,
    async (packageName, input) => {
      const { dir: resolvedPackageDir, manifest: packageJson, dependencies } = input;
      const failedDependency = dependencies.find((name) => (
        pluginFailures.some((failure) => failure.packageName === name)
      ));
      if (failedDependency) {
        recordPluginFailure(packageName, new Error(`Required workspace dependency '${failedDependency}' did not publish`));
        return;
      }
      const dependencyDirs = plannedWorkspaceFingerprintDirectories(packageName, input, packageDirsByName);

      let result;
      const queuedAt = performance.now();
      let startedAt = queuedAt;
      try {
        result = await schedulePackageBuild(packageJson, resolvedPackageDir, async () => {
          signal?.throwIfAborted();
          if (firstBuildError) throw firstBuildError;
          startedAt = performance.now();
          try {
            return await ensureWorkspacePackageBuilt(resolvedPackageDir, {
              monorepoRoot,
              plannedManifest: packageJson,
              quiet,
              env,
              force: forced.has(packageName),
              timeoutMs,
              onPackageBuildStart,
              onPackageBuildDone,
              workspaceBuildBoundary,
              publicationMode,
              buildMode,
              dependencyDirs,
              signal,
              inheritedAdmission,
              typecheckDeclarationPhase,
              waitForAdmission,
            }).catch(error => {
              recordPluginFailure(packageName, error);
              return null;
            });
          } catch (error) {
            if (!failFast || signal?.aborted || error instanceof BuildInputDriftError) throw error;
            const diagnostic = Object.assign(new Error(
              `Required workspace ${packageName} (${relative(monorepoRoot, resolvedPackageDir)}): ${error.message}`,
              { cause: error },
            ), { code: error.code });
            firstBuildError ??= new WorkspacePackageBuildError(diagnostic);
            throw firstBuildError;
          }
        });
      } finally {
        if (!result) {
          await onPackageBuildResult?.({ packageDir: resolvedPackageDir, packageName, reason: 'failed',
            elapsedMs: performance.now() - startedAt, queueWaitMs: startedAt - queuedAt });
        }
      }
      if (!result) return;
      await onPackageBuildResult?.({ packageDir: resolvedPackageDir, packageName, ...result,
        elapsedMs: performance.now() - startedAt, queueWaitMs: startedAt - queuedAt });
      outcomes.push({ packageName, ...result });
      if (result.built && packageName) built.push(packageName);
      if (result.stalePackage) stalePackages.set(packageName, result.stalePackage);
      else stalePackages.delete(packageName);
      if (result.refreshed && packageName) refreshed.push(packageName);
    });
  const summary = summarizeWorkspacePackageOutcomes(outcomes, { detailed: !quiet });
  if (summary) process.stderr.write(summary);

  return {
    built: [...new Set(built)].sort((left, right) => left.localeCompare(right)),
    ...(stalePackages.size ? { stalePackages: [...stalePackages.values()].sort((a, b) => a.packageName.localeCompare(b.packageName)) } : {}),
    ...(refreshed.length > 0 ? { refreshed: [...new Set(refreshed)].sort((left, right) => left.localeCompare(right)) } : {}),
    ...(pluginFailures.length > 0 ? {
      pluginFailures: pluginFailures.sort((left, right) => left.packageName.localeCompare(right.packageName)),
    } : {}),
  };
}

export async function ensureWorkspacePackagesBuiltByName(monorepoPath, packageNames, {
  quiet = false,
  env = process.env,
  force = false,
  timeoutMs = null,
  onPackageBuildStart = null,
  onPackageBuildDone = null,
  onPackageBuildResult = null,
  includeDevDependencies = true,
  workspaceBuildBoundary = defaultWorkspaceBuildBoundary,
  publicationMode = 'live',
  maxConcurrentBuilds = DEFAULT_MAX_CONCURRENT_WORKSPACE_BUILDS,
  isolatePluginFailures = false,
  buildMode,
  signal,
  inheritedAdmission = false,
  typecheckDeclarationPhase = false,
  batchAdmission = true,
  waitForAdmission,
  visitedNames = [],
} = {}) {
  signal?.throwIfAborted();
  const monorepoRoot = coerceHappyMonorepoRootFromPath(monorepoPath);
  if (!monorepoRoot) return { ok: true, built: [], skipped: ['not-monorepo'] };

  const normalizedPackageNames = [...new Set(
    (packageNames ?? [])
      .map((name) => String(name ?? '').trim())
      .filter(Boolean),
  )];
  const resolvedPublicationMode = resolveWorkspaceBundlePublicationMode({ mode: publicationMode });
  const resolvedBuildMode = resolveWorkspaceBuildMode({ buildMode, env });
  const batchOptions = { quiet, force, timeoutMs, includeDevDependencies, publicationMode: resolvedPublicationMode,
    buildMode: resolvedBuildMode, maxConcurrentBuilds, isolatePluginFailures, visitedNames };
  if (batchAdmission && !inheritedAdmission && workspaceBuildBoundary.workerModule && requiresTypeScriptAdmission({ env })) {
    const batch = await withSingleTrailingBuildPass({ run: () => buildWorkspacePackageNamesInOneAdmission(monorepoRoot, normalizedPackageNames, {
      ...batchOptions, env: { ...env, [WORKSPACE_BUILD_MODE_ENV]: resolvedBuildMode }, workspaceBuildBoundary,
      onPackageBuildStart, onPackageBuildDone, onPackageBuildResult, signal, waitForAdmission }) });
    return { ok: true, ...batch, skipped: [] };
  }
  const result = await ensureWorkspacePackageNamesBuilt(monorepoRoot, normalizedPackageNames, {
    quiet,
    env: { ...env, [WORKSPACE_BUILD_MODE_ENV]: resolvedBuildMode },
    forcePackageNames: force ? normalizedPackageNames : [],
    timeoutMs,
    onPackageBuildStart,
    onPackageBuildDone,
    onPackageBuildResult,
    includeDevDependencies,
    workspaceBuildBoundary,
    publicationMode: resolvedPublicationMode,
    buildMode: resolvedBuildMode,
    maxConcurrentBuilds,
    isolatePluginFailures,
    signal,
    inheritedAdmission,
    typecheckDeclarationPhase,
    waitForAdmission,
    visitedNames,
  });
  return { ok: true, ...result, skipped: [] };
}

/**
 * One compiler admission for a named closure (P03-BUILD-REUSE, Systemic ruling 2026-11-13 19:30Z):
 * per-package admissions queued a 126-package build:shared ~10 min per 1.8 min compile.
 */
async function buildWorkspacePackageNamesInOneAdmission(monorepoRoot, packageNames, { env, workspaceBuildBoundary,
  onPackageBuildStart, onPackageBuildDone, onPackageBuildResult, signal, waitForAdmission, ...options }) {
  const { packageDirsByName, packageJsonByDir } = await readWorkspacePackageGraph(monorepoRoot);
  const plan = planWorkspacePackageBuilds(packageNames, { packageDirsByName, packageJsonByDir }, options);
  signal?.throwIfAborted();
  await preparePlannedProtocolExports(plan, packageJsonByDir, { env, publicationMode: options.publicationMode, signal });
  if (!options.force) {
    // A cold worker reports the whole closure. Publish inspection results only
    // when every package is current, so each observer receives one result.
    const results = new Map();
    for (const [packageName, input] of plan) {
      signal?.throwIfAborted();
      const startedAt = performance.now();
      const { dir: packageDir, manifest } = input;
      const packageJson = await readJson(join(packageDir, 'package.json'));
      assertWorkspacePackageManifest(packageJson, workspacePackageManifestIdentity(manifest), packageDir);
      const dependencyDirs = plannedWorkspaceFingerprintDirectories(packageName, input, packageDirsByName);
      const state = await inspectWorkspacePackageBuildState(packageDir, packageJson, {
        monorepoRoot, dependencyDirs, env, publicationMode: options.publicationMode,
      });
      const result = currentWorkspacePackageResult(state, options.force);
      if (!result) break;
      results.set(packageName, { packageDir, packageName, ...result, elapsedMs: performance.now() - startedAt, queueWaitMs: 0 });
    }
    if (results.size === plan.size) {
      if (onPackageBuildResult) await runWorkspaceBuildPlan(plan, packageName => {
        signal?.throwIfAborted();
        return onPackageBuildResult(results.get(packageName));
      });
      signal?.throwIfAborted();
      return { built: [] };
    }
  }
  const closure = [...await collectWorkspaceDependencyClosure(packageNames, packageDirsByName, {
    includeDevDependencies: options.includeDevDependencies, packageJsonByDir })].sort();
  const admissionClass = await resolveWorkspaceBatchAdmissionClass({ monorepoRoot, packageNames: closure,
    packageDirsByName, packageJsonByDir, env });
  const resources = workspaceBuildBatchResources({ monorepoRoot, componentInputs: [], packageNames: closure,
    consumerOnlyPackageNames: [], packageDirsByName, packageJsonByDir, admissionClass });
  const { root: resultDir, cleanup: cleanupResultDir } = createWorkspaceBuildResultDirectory('happier-workspace-batch-result-');
  const resultPath = join(resultDir, 'result.json');
  const request = { monorepoRoot, packageNames, options, resultPath, identity: resources.identity,
    boundaryModule: workspaceBuildBoundary.workerModule, boundaryExport: workspaceBuildBoundary.workerExport };
  const callbacks = { start: onPackageBuildStart, done: onPackageBuildDone, result: onPackageBuildResult };
  const decoder = new StringDecoder('utf8');
  let buffered = '', callbackError, pending = Promise.resolve();
  const consumeLine = line => {
    if (!line.startsWith(WORKSPACE_BUILD_EVENT_PREFIX)) { process.stdout.write(line); return; }
    pending = pending.then(async () => {
      const event = JSON.parse(line.slice(WORKSPACE_BUILD_EVENT_PREFIX.length));
      if (!Object.hasOwn(callbacks, event.kind)) throw new Error('Invalid workspace build progress event');
      await callbacks[event.kind]?.(event.value);
    }).catch(error => { callbackError ??= error; });
  };
  try {
    const terminal = await runWorkspaceBuildAdmission({ command: process.execPath,
      args: [fileURLToPath(import.meta.url), '--workspace-package-batch-worker', JSON.stringify(request)],
      locks: resources.locks, admissionClass: resources.admissionClass, admissionRequired: true, waitForAdmission,
      ...(workspaceBuildBoundary.workerLauncherPath ? { launcherPath: workspaceBuildBoundary.workerLauncherPath } : {}),
      cwd: monorepoRoot, env, signal, stdio: ['inherit', 'pipe', 'inherit'], stderrTail: true, captureStdout: false,
      onStdout: chunk => {
        buffered += decoder.write(chunk);
        for (let index; (index = buffered.indexOf('\n')) !== -1;) {
          consumeLine(buffered.slice(0, index + 1));
          buffered = buffered.slice(index + 1);
        }
      } });
    buffered += decoder.end();
    if (buffered) consumeLine(buffered);
    await pending;
    if (callbackError) throw callbackError;
    const response = await readFile(resultPath, 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (response?.code === 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED') throw new BuildInputDriftError(response.message);
    if (response?.error) throw deserializeWorkspaceBuildError(response.error);
    if (terminal.error) throw terminal.error;
    if (!response?.result || terminal.status !== 0 || terminal.signal) {
      throw incompleteWorkerError('[workspace-build] package batch did not complete', terminal, env);
    }
    return response.result;
  } finally {
    await cleanupResultDir();
  }
}

async function runWorkspacePackageBatchWorker(rawRequest) {
  const request = JSON.parse(rawRequest);
  const report = (kind, value) => new Promise((resolveWritten, rejectWritten) => {
    process.stdout.write(`${WORKSPACE_BUILD_EVENT_PREFIX}${JSON.stringify({ kind, value })}\n`, error => {
      if (error) rejectWritten(error); else resolveWritten();
    });
  });
  try {
    const { packageDirsByName, packageJsonByDir } = await readWorkspacePackageGraph(request.monorepoRoot);
    const closure = [...await collectWorkspaceDependencyClosure(request.packageNames, packageDirsByName, {
      includeDevDependencies: request.options.includeDevDependencies, packageJsonByDir })].sort();
    const admissionClass = await resolveWorkspaceBatchAdmissionClass({ monorepoRoot: request.monorepoRoot,
      packageNames: closure, packageDirsByName, packageJsonByDir, env: process.env });
    if (workspaceBuildBatchResources({ monorepoRoot: request.monorepoRoot, componentInputs: [], packageNames: closure,
      consumerOnlyPackageNames: [], packageDirsByName, packageJsonByDir, admissionClass }).identity !== request.identity) {
      throw Object.assign(new Error('Workspace package batch resources changed while queued; retry after releasing admission'),
        { code: 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED' });
    }
    // Keep compiler subprocesses and per-package publication leases, without
    // launching an inherited admission client and publisher for every package.
    const { prepareEnv, runPackageBuild, runPackageScript } = (await import(request.boundaryModule))[request.boundaryExport];
    const workspaceBuildBoundary = { prepareEnv, runPackageBuild, runPackageScript };
    const result = await ensureWorkspacePackagesBuiltByName(request.monorepoRoot, request.packageNames, {
      ...request.options, env: process.env, workspaceBuildBoundary, inheritedAdmission: true,
      onPackageBuildStart: value => report('start', value),
      onPackageBuildDone: value => report('done', value),
      onPackageBuildResult: value => report('result', value),
    });
    await writeJsonAtomic(request.resultPath, { result });
  } catch (error) {
    await writeJsonAtomic(request.resultPath, { code: error.code, message: error.message,
      error: serializeWorkspaceBuildError(error) });
    throw error;
  }
}

async function runWorkspacePackageWorker(rawRequest) {
  const request = JSON.parse(rawRequest);
  const leases = JSON.parse(process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES || '[]');
  const values = [process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD, ...leases];
  if (!Array.isArray(request.locks) || request.locks.some(path =>
    !values.some(value => callerHoldsWorkspaceBundleLock(path, value)))) {
    throw new Error('Workspace package worker requires its exact inherited publication leases');
  }
  const workspaceBuildBoundary = (await import(request.boundaryModule))[request.boundaryExport];
  const reportProgress = (kind, value) => new Promise((resolveWritten, rejectWritten) => {
    process.stdout.write(`${WORKSPACE_BUILD_EVENT_PREFIX}${JSON.stringify({ kind, value })}\n`, error => {
      if (error) rejectWritten(error); else resolveWritten();
    });
  });
  let response;
  try {
    response = { result: await ensureWorkspacePackageBuiltUnderLock({ ...request,
      env: process.env, workspaceBuildBoundary, waited: true,
      heldLockValue: process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
      onPackageBuildStart: value => reportProgress('start', value),
      onPackageBuildDone: value => reportProgress('done', value),
    }) };
  } catch (error) {
    response = { error: serializeWorkspaceBuildError(error) };
    process.exitCode = 1;
  }
  await writeFile(request.resultPath, JSON.stringify(response));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  && process.argv[2] === '--workspace-package-worker') {
  runWorkspacePackageWorker(process.argv[3]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  && process.argv[2] === '--workspace-package-batch-worker') {
  runWorkspacePackageBatchWorker(process.argv[3]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

export async function ensureWorkspacePackagesBuiltForComponent(componentDir, {
  quiet = false,
  env = process.env,
  workspaceBuildBoundary = defaultWorkspaceBuildBoundary,
  publicationMode = 'live',
  maxConcurrentBuilds = DEFAULT_MAX_CONCURRENT_WORKSPACE_BUILDS,
  isolatePluginFailures,
  failFast = false,
  buildMode,
  signal,
  startup = false,
  refresh,
  logger = console,
  onPackageBuildResult = null,
  deferBundledWorkspaceSync = false,
  inheritedAdmission = false,
} = {}) {
  signal?.throwIfAborted();
  if (startup && resolveWorkspaceBuildMode({ buildMode, env }) !== 'strict' && publicationMode === 'live') {
    const prepare = () => ensureWorkspacePackagesBuiltForComponent(componentDir, {
      quiet, env, workspaceBuildBoundary, publicationMode, maxConcurrentBuilds,
      isolatePluginFailures, failFast, buildMode, signal,
      logger, onPackageBuildResult, deferBundledWorkspaceSync,
      inheritedAdmission,
    });
    return await prepareWorkspaceComponentStartup({
      readLastGreen: async () => await hasUsableWorkspaceLastGreen(componentDir)
        ? { ok: true, built: [], skipped: [], lastGreen: true } : null,
      prepare,
      refresh: refresh === undefined ? prepare : refresh,
      signal,
      logger,
    });
  }
  const monorepoRoot = coerceHappyMonorepoRootFromPath(componentDir);
  if (!monorepoRoot) return { ok: true, built: [], skipped: ['not-monorepo'] };

  const componentPackageJsonPath = join(componentDir, 'package.json');
  if (!existsSync(componentPackageJsonPath)) {
    return { ok: true, built: [], skipped: ['missing-component-package-json'] };
  }

  const workspaceGraph = await readWorkspaceComponentDependencyGraph(componentDir, { monorepoRoot });
  const { componentPackageJson, packageNames } = workspaceGraph;
  const componentName = typeof componentPackageJson?.name === 'string'
    ? componentPackageJson.name
    : '';
  const isServerComponent = componentName === '@happier-dev/server';
  const resolvedPublicationMode = resolveWorkspaceBundlePublicationMode({ mode: publicationMode });
  const resolvedBuildMode = resolveWorkspaceBuildMode({ buildMode, env });
  const result = await ensureWorkspacePackageNamesBuilt(monorepoRoot, packageNames, {
    quiet,
    env: { ...env, [WORKSPACE_BUILD_MODE_ENV]: resolvedBuildMode },
    visitedNames: [componentName].filter(Boolean),
    includeDevDependencies: true,
    workspaceGraph,
    workspaceBuildBoundary,
    publicationMode: resolvedPublicationMode,
    buildMode: resolvedBuildMode,
    maxConcurrentBuilds,
    isolatePluginFailures: isolatePluginFailures ?? isServerComponent,
    failFast,
    signal,
    onPackageBuildResult,
    inheritedAdmission,
  });
  if (!deferBundledWorkspaceSync) {
    await syncWorkspaceComponentBundledDependencies(componentDir, {
      env, publicationMode: resolvedPublicationMode, pluginFailures: result.pluginFailures, signal,
    });
  }
  if (isServerComponent) {
    for (const { packageName, diagnostic } of result.pluginFailures ?? []) {
      logger.warn(`[bundled-plugin] ${packageName} unavailable (${diagnostic.code})`);
    }
  }
  return { ok: true, ...result, skipped: [] };
}

export async function syncWorkspaceComponentBundledDependencies(componentDir, {
  env = process.env,
  publicationMode = 'live',
  pluginFailures = [],
  signal,
} = {}) {
  signal?.throwIfAborted();
  const monorepoRoot = coerceHappyMonorepoRootFromPath(componentDir);
  const componentPackageJsonPath = join(componentDir, 'package.json');
  if (!monorepoRoot || !existsSync(componentPackageJsonPath)) return;
  const componentPackageJson = await readJson(componentPackageJsonPath);
  const resolvedPublicationMode = resolveWorkspaceBundlePublicationMode({ mode: publicationMode });
  if (hasBundledWorkspaceDependencies(componentPackageJson)) {
    await withWorkspaceBundleLock(
      async () => {
        syncBundledWorkspacePackages({
          repoRoot: monorepoRoot,
          hostPackageDirs: [componentDir],
          publicationMode: resolvedPublicationMode,
          packages: collectBundledWorkspaceDependencyNames(componentPackageJson)
            .filter((packageName) => !pluginFailures.some((failure) => failure.packageName === packageName))
            .map((packageName) => packageName.split('/').at(-1))
            .filter(Boolean),
          replaceExisting: true,
          pruneStale: resolvedPublicationMode === 'artifact',
          syncId: `component-workspace-preflight.${process.pid}`,
        });
      },
      {
        lockPath: resolveWorkspaceBundleLockPath(monorepoRoot),
        heldLockValue: env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
        env,
        signal,
      },
    );
  }
}
