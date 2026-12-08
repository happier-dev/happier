import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readdirSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { ensureDepsInstalled, ensureWorkspacePackagesBuiltForComponent, hasUsableWorkspaceLastGreen, prepareWorkspaceComponentStartup, resolveDependencyInstallRoot } from '../proc/pm.mjs';
import { waitForDependencyRefresh } from '../proc/dependency_refresh.mjs';
import { resolveWorkspaceToolBinDirs } from '../proc/workspace_tool_bins.mjs';
import { run } from '../proc/proc.mjs';
import { killProcessTree, spawnProc } from '../proc/proc.mjs';
import { ensureExpoIsolationEnv, getExpoStatePaths, resolveExpoTmpDir, wantsExpoClearCache } from './expo.mjs';
import { coerceHappyMonorepoRootFromPath } from '../paths/paths.mjs';
import { pathExists } from '../fs/fs.mjs';
import { applyExpoNodeHeapEnv } from './expoNodeHeapEnv.mjs';
import { applyExpoExportMaxWorkersArgs } from './exportWorkers.mjs';
export { applyExpoExportMaxWorkersArgs } from './exportWorkers.mjs';
import { repairExpoYarnPackageBinShims } from './expoPackageBinShims.mjs';
import { ensureReactNativeLibsodiumNativeBuild } from './libsodiumNativeBuild.mjs';
import { reapHistoricalTempRoots } from '../dev_targets/historical_temp_roots.mjs';
import {
  ensureReactNativeSkiaAndroidBinaries,
  ensureReactNativeSkiaIosBinaries,
  resolveReactNativeSkiaAndroidArchitecturesFromEnv,
} from './skiaPrebuiltBinaries.mjs';

const CANONICAL_UI_PREFLIGHT_ERROR_CODE = 'HAPPIER_EXPO_CANONICAL_UI_PREFLIGHT_FAILED';
const activePreparationRoots = new Set();

export function reapExpoPreparationRoots({ tmpDir, dryRun = false }) {
  const retained = { reclaimedBytes: 0, reclaimedRoots: 0, reclaimableBytes: 0, reclaimableRoots: 0,
    retainedRoots: 0, observationUnavailable: null };
  try {
    const parent = realpathSync(tmpDir);
    const candidateNames = readdirSync(parent).filter(name => /^happier-expo-preparation-[A-Za-z0-9]{6}$/.test(name));
    if (process.platform !== 'linux') {
      return { ...retained, retainedRoots: candidateNames.length,
        observationUnavailable: 'historical process references require Linux procfs' };
    }
    return reapHistoricalTempRoots(parent, '/proc', { candidateNames, dryRun,
      retainCandidate: directory => activePreparationRoots.has(directory) });
  } catch (error) {
    retained.observationUnavailable = String(error.code ?? error.name);
    console.warn(`[expo] historical preparation cleanup withheld: ${retained.observationUnavailable}`);
    return retained;
  }
}

export async function withExpoPreparationEnv(envIn, action) {
  if (typeof action !== 'function') {
    throw new TypeError('withExpoPreparationEnv requires an action function');
  }
  const env = { ...(envIn ?? process.env) };
  // Match QA browser IPC placement: inherited workspace/macOS temp roots can
  // exceed sun_path once tools such as tsx append their socket names.
  const scratchBase = process.platform === 'win32'
    ? String(env.TMPDIR ?? env.TMP ?? env.TEMP ?? tmpdir()).trim() || tmpdir()
    : '/tmp';
  await mkdir(scratchBase, { recursive: true });
  reapExpoPreparationRoots({ tmpDir: scratchBase });
  const scratchDir = await mkdtemp(join(realpathSync(scratchBase), 'happier-expo-preparation-'));
  activePreparationRoots.add(scratchDir);
  env.TMPDIR = scratchDir;
  env.TMP = scratchDir;
  env.TEMP = scratchDir;
  try {
    return await action(env);
  } finally {
    await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
    activePreparationRoots.delete(scratchDir);
  }
}

export function isCanonicalExpoUiPreflightError(error) {
  return error?.code === CANONICAL_UI_PREFLIGHT_ERROR_CODE;
}

async function loadCanonicalUiPreflight(projectDir) {
  const canonicalUiPreflightPath = join(
    projectDir,
    'scripts',
    'ensureWorkspacePackagesBuilt.mjs',
  );
  if (!(await pathExists(canonicalUiPreflightPath))) return null;
  return {
    module: await import(pathToFileURL(canonicalUiPreflightPath).href),
    path: canonicalUiPreflightPath,
  };
}

/** Retire Plugin UI graphs by reference: the inventory's graphs, graphs a live
 * process uses and the owner's historical age margin stay; a live Metro does
 * not pin superseded graphs (owner ruling 2026-11-15, growth fixes). */
export async function reapExpoPluginUiArtifacts({ projectDir, inventoryPath, dryRun = false }) {
  const canonical = await loadCanonicalUiPreflight(projectDir);
  if (!inventoryPath || !canonical?.module.reapBundledPluginUiArtifactStore) return null;
  return canonical.module.reapBundledPluginUiArtifactStore({
    artifactStoreDir: join(dirname(inventoryPath), 'artifacts'),
    inventoryPaths: [inventoryPath],
    dryRun,
    retainCandidate: () => false,
  });
}

export async function hasUsableExpoWorkspaceLastGreen({ projectDir, env = process.env }) {
  const canonical = await loadCanonicalUiPreflight(projectDir);
  if (!canonical) return false;
  const describe = canonical.module.resolveUiWorkspaceStartupOutputs;
  if (!describe) return false;
  const requiredFiles = describe({ uiPackageDir: projectDir, env });
  if (requiredFiles && await hasUsableWorkspaceLastGreen(projectDir, { requiredFiles })) return true;
  if (!env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY) return false;
  // Seed this consumer's existing inventory path, so Metro also observes the
  // normal compiler's later atomic publication without a process restart.
  const { HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY: requested, ...producerEnv } = env;
  const producerFiles = describe({ uiPackageDir: projectDir, env: producerEnv });
  if (!producerFiles || !await hasUsableWorkspaceLastGreen(projectDir, { requiredFiles: producerFiles })) return false;
  if (!canonical.module.retainBundledPluginUiArtifactsInventory) return false;
  return await canonical.module.retainBundledPluginUiArtifactsInventory({ inventoryPath: producerFiles[0], outputPath: requested });
}

export async function resolveExpoBin(runnerDir, { dependencyRootDir } = {}) {
  const workspaceToolBinDirs = await resolveWorkspaceToolBinDirs(runnerDir);
  for (const binDir of workspaceToolBinDirs) {
    const isolatedBin = join(binDir, 'expo');
    const isolatedCmdBin = `${isolatedBin}.cmd`;
    if (process.platform === 'win32' && (await pathExists(isolatedCmdBin))) return isolatedCmdBin;
    if (await pathExists(isolatedBin)) return isolatedBin;
  }

  // Yarn owns installed package bins. They remain a read-only fallback when an installed
  // dependency cannot be represented by Stack's deterministic shim publisher.
  const workspaceBin = join(runnerDir, 'node_modules', '.bin', 'expo');
  const workspaceCmdBin = `${workspaceBin}.cmd`;
  if (process.platform === 'win32' && (await pathExists(workspaceCmdBin))) return workspaceCmdBin;
  if (await pathExists(workspaceBin)) return workspaceBin;

  // Revision installations retain dependencies without source manifests, so
  // their consumer supplies the root it already selected at admission.
  const monorepoRoot = dependencyRootDir ?? coerceHappyMonorepoRootFromPath(runnerDir);
  if (monorepoRoot) {
    const rootBin = join(monorepoRoot, 'node_modules', '.bin', 'expo');
    const rootCmdBin = `${rootBin}.cmd`;
    if (process.platform === 'win32' && (await pathExists(rootCmdBin))) return rootCmdBin;
    if (await pathExists(rootBin)) return rootBin;
  }

  return workspaceBin;
}

export async function prepareExpoCommandEnv({
  baseDir,
  kind,
  projectDir,
  baseEnv,
  stateFileName,
}) {
  const env = { ...(baseEnv ?? process.env) };
  const paths = getExpoStatePaths({ baseDir, kind, projectDir, stateFileName });
  const tmpDir = resolveExpoTmpDir({ env, defaultTmpDir: paths.tmpDir, kind, projectDir });
  await ensureExpoIsolationEnv({ env, stateDir: paths.stateDir, expoHomeDir: paths.expoHomeDir, tmpDir });
  return { env, paths };
}

export function maybeAddExpoClear({ args, env }) {
  const next = [...(args ?? [])];
  if (wantsExpoClearCache({ env: env ?? process.env })) {
    // Expo supports `--clear` for start, and `-c` for export.
    // Callers should pass the right flag for their subcommand; we only add when missing.
    if (!next.includes('--clear') && !next.includes('-c')) {
      // Prefer `--clear` as a safe default; callers can override per-command.
      next.push('--clear');
    }
  }
  return next;
}

function isIosRunCommand(args) {
  return Array.isArray(args) && args[0] === 'run:ios';
}

function isAndroidRunCommand(args) {
  return Array.isArray(args) && args[0] === 'run:android';
}

export async function ensureExpoWorkspacePrepared({ projectDir, env = process.env, quiet = false, startup = false }) {
  if (startup) return await prepareWorkspaceComponentStartup({
    readLastGreen: async () => await hasUsableExpoWorkspaceLastGreen({ projectDir, env }) ? { lastGreen: true } : null,
    prepare: () => ensureExpoWorkspacePrepared({ projectDir, env, quiet }),
  });
  const canonical = await loadCanonicalUiPreflight(projectDir);
  if (canonical) {
    try {
      const preflightModule = canonical.module;
      if (typeof preflightModule.ensureUiWorkspacePackagesBuilt !== 'function') {
        throw new Error(
          `[expo] canonical UI workspace preflight is unavailable: ${canonical.path}`,
        );
      }
      const result = await preflightModule.ensureUiWorkspacePackagesBuilt({
        env,
        uiPackageDir: projectDir,
        source: true,
      });
      if (result?.outputPath) env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY = result.outputPath;
      return result;
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      const error = new Error(`[expo] canonical UI workspace preflight failed: ${detail}`, { cause });
      error.code = CANONICAL_UI_PREFLIGHT_ERROR_CODE;
      throw error;
    }
  }
  return await ensureWorkspacePackagesBuiltForComponent(projectDir, { quiet, env });
}

export function withExpoStartProcessMode(env, { noDev = false } = {}) {
  const mode = noDev ? 'production' : 'development';
  return { ...env, NODE_ENV: mode, BABEL_ENV: mode };
}

export async function expoExec({
  dir,
  projectDir,
  args,
  env,
  ensureDepsLabel = 'happy',
  quiet = false,
}) {
  const runnerDir = dir;
  const cwd = projectDir ?? runnerDir;
  const workspaceDepsDir = projectDir ?? runnerDir;
  env = { ...(env ?? process.env) };
  const developmentStart = args?.[0] === 'start';
  if (developmentStart) {
    env = withExpoStartProcessMode(env, { noDev: args.includes('--no-dev') });
    env.HAPPIER_STACK_DEV_AUTO_REFRESH_DEPS = '1';
  }
  await withExpoPreparationEnv(env, async (preparationEnv) => {
    await ensureDepsInstalled(runnerDir, ensureDepsLabel, { quiet, env: preparationEnv });
    await ensureExpoWorkspacePrepared({ projectDir: workspaceDepsDir, quiet, env: preparationEnv, startup: developmentStart });
    if (preparationEnv.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY) {
      env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY = preparationEnv.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY;
    }
    if (!developmentStart) await repairExpoYarnPackageBinShims({ runnerDir, projectDir: workspaceDepsDir });
    if (isIosRunCommand(args)) {
      await ensureReactNativeSkiaIosBinaries({ runnerDir, projectDir: workspaceDepsDir, env: preparationEnv, quiet });
      await ensureReactNativeLibsodiumNativeBuild({ runnerDir, projectDir: workspaceDepsDir, env: preparationEnv, quiet });
    }
    if (isAndroidRunCommand(args)) {
      await ensureReactNativeLibsodiumNativeBuild({ runnerDir, projectDir: workspaceDepsDir, platform: 'android', env: preparationEnv, quiet });
      await ensureReactNativeSkiaAndroidBinaries({
        runnerDir,
        projectDir: workspaceDepsDir,
        architectures: resolveReactNativeSkiaAndroidArchitecturesFromEnv(preparationEnv),
        env: preparationEnv,
        quiet,
      });
    }
  });
  const expoBin = await resolveExpoBin(runnerDir);
  const effectiveEnv = applyExpoNodeHeapEnv(env, {
    envKey: 'HAPPIER_STACK_EXPO_MAX_OLD_SPACE_SIZE_MB',
  });
  effectiveEnv.EXPO_UNSTABLE_WEB_MODAL = '1';
  const effectiveArgs = applyExpoExportMaxWorkersArgs(args, effectiveEnv);
  await waitForDependencyRefresh({ installDir: resolveDependencyInstallRoot(runnerDir), env });
  await run(expoBin, effectiveArgs, { cwd, env: effectiveEnv, stdio: quiet ? 'ignore' : 'inherit' });
}

export async function expoSpawn({
  label,
  dir,
  projectDir,
  args,
  env,
  ensureDepsLabel = 'happy',
  quiet = false,
  workspacePrepared = false,
  onSpawned = null,
  signal,
  options,
}) {
  const runnerDir = dir;
  const cwd = projectDir ?? runnerDir;
  const workspaceDepsDir = projectDir ?? runnerDir;
  env = { ...(env ?? process.env) };
  const developmentStart = args?.[0] === 'start';
  if (developmentStart) {
    env = withExpoStartProcessMode(env, { noDev: args.includes('--no-dev') });
    env.HAPPIER_STACK_DEV_AUTO_REFRESH_DEPS = '1';
  }
  await withExpoPreparationEnv(env, async (preparationEnv) => {
    // Managed development already prepared dependencies. Other commands
    // still prepare mandatory component outputs here.
    if (!workspacePrepared || !developmentStart) {
      await ensureDepsInstalled(runnerDir, ensureDepsLabel, {
        quiet,
        env: preparationEnv,
        refreshExisting: !workspacePrepared,
        prepareComponentOutputs: true,
      });
    }
    if (!workspacePrepared) {
      try {
        await ensureExpoWorkspacePrepared({ projectDir: workspaceDepsDir, quiet, env: preparationEnv, startup: developmentStart });
        if (preparationEnv.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY) {
          env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY = preparationEnv.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY;
        }
      } catch (error) {
        if (isCanonicalExpoUiPreflightError(error)) throw error;
        const detail = error instanceof Error ? error.message : String(error);
        console.warn(
          '[local] Expo workspace package build failed; starting the development server with the current workspace source and last-green outputs.\n'
          + detail,
        );
      }
    }
  });
  const installDir = resolveDependencyInstallRoot(runnerDir);
  await waitForDependencyRefresh({ installDir, env, signal });
  await withExpoPreparationEnv(env, async (preparationEnv) => {
    if (!developmentStart) await repairExpoYarnPackageBinShims({ runnerDir, projectDir: workspaceDepsDir });
    if (isIosRunCommand(args)) {
      await ensureReactNativeSkiaIosBinaries({ runnerDir, projectDir: workspaceDepsDir, env: preparationEnv, quiet });
      await ensureReactNativeLibsodiumNativeBuild({ runnerDir, projectDir: workspaceDepsDir, env: preparationEnv, quiet });
    }
    if (isAndroidRunCommand(args)) {
      await ensureReactNativeLibsodiumNativeBuild({ runnerDir, projectDir: workspaceDepsDir, platform: 'android', env: preparationEnv, quiet });
      await ensureReactNativeSkiaAndroidBinaries({
        runnerDir,
        projectDir: workspaceDepsDir,
        architectures: resolveReactNativeSkiaAndroidArchitecturesFromEnv(preparationEnv),
        env: preparationEnv,
        quiet,
      });
    }
  });
  const expoBin = await resolveExpoBin(runnerDir);
  const effectiveEnv = applyExpoNodeHeapEnv(env, {
    envKey: 'HAPPIER_STACK_EXPO_MAX_OLD_SPACE_SIZE_MB',
  });
  effectiveEnv.EXPO_UNSTABLE_WEB_MODAL = '1';
  const effectiveArgs = applyExpoExportMaxWorkersArgs(args, effectiveEnv);
  signal?.throwIfAborted();
  const proc = spawnProc(label, expoBin, effectiveArgs, effectiveEnv, { cwd, ...(options ?? {}) });
  try {
    await onSpawned?.(proc);
    return proc;
  } catch (error) {
    await killProcessTree(proc, 'SIGTERM');
    throw error;
  }
}
