import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { resolvePnpmCommandInvocation } from '../../../../../scripts/workspaces/execPnpmCommand.mjs';
import { exitWithCommandResult, run, runCommand } from '../proc/proc.mjs';
import { readJsonIfExists } from '../fs/json.mjs';
import { resolveRemoteValidationPreparationEnv } from './validation_env.mjs';
import { adoptDependencyInstallation, assertDependenciesReady, isDependencyRefreshDisabled, withDependencyConsumption, withDependencyInstallAdmission, withDependencyRefresh } from '../proc/dependency_refresh.mjs';
import { ensureUiPostinstallOutputs } from '../proc/ui_postinstall.mjs';
import { applyPackageManagerCachePaths, ensurePackageManagerStore, resolvePnpmStoreInvocation } from '../proc/package_manager_cache.mjs';
import { isYarnWorkspace } from '../proc/workspace_package_manifests.mjs';

export const REMOTE_INITIAL_DEPENDENCY_INSTALL_ARGS = [
  'install',
  '--prod=false',
  '--ignore-scripts',
  '--frozen-lockfile',
];

// Bytes written by the nl3 Yarn predecessor preparation on 2026-12-20
// (happier-jobs-624913-7029154.scope, 11:58:16–11:59:16 UTC).
const measuredPredecessorDependencyWriteBytes = 7_198_633_984;

function resolveInitialInstallEnv(env) {
  const resolved = {
    ...(env ?? process.env),
    NODE_ENV: 'development',
    pnpm_config_production: 'false',
    npm_config_production: 'false',
    NPM_CONFIG_PRODUCTION: 'false',
  };
  const cacheBaseDir = String(resolved.HAPPIER_STACK_PM_CACHE_BASE_DIR ?? '').trim();
  applyPackageManagerCachePaths(resolved, cacheBaseDir);
  return resolved;
}

async function installInitialDependencies({ repoDir, env, signal, stdio = 'inherit' }) {
  const installEnv = resolveInitialInstallEnv(env);
  await ensurePackageManagerStore(installEnv);
  for (const path of [
    installEnv.XDG_CACHE_HOME,
    installEnv.pnpm_config_cache_dir,
    installEnv.npm_config_cache,
  ]) {
    if (path) await mkdir(path, { recursive: true });
  }
  const invocation = resolvePnpmStoreInvocation(resolvePnpmCommandInvocation(REMOTE_INITIAL_DEPENDENCY_INSTALL_ARGS, { preferPath: true }), { pnpmArgs: REMOTE_INITIAL_DEPENDENCY_INSTALL_ARGS });
  await run(invocation.command, invocation.args, {
    cwd: repoDir,
    env: installEnv,
    signal,
    ownedProcessGroup: Boolean(signal),
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    stdio,
    captureFailureDiagnostic: true,
  });
}

async function prepareInitialUiOutputs({ repoDir, env, force, signal, stdio = 'inherit', quiet = false }) {
  // Installation precedes source registration; readiness does not require published workspace dist.
  await import(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
  const installEnv = resolveInitialInstallEnv(env);
  const runPnpm = async (args, { env, signal, cwd = repoDir }) => {
    const invocation = resolvePnpmStoreInvocation(resolvePnpmCommandInvocation(args, { preferPath: true }), { pnpmArgs: args });
    await run(invocation.command, invocation.args, {
      cwd, env, signal, ownedProcessGroup: Boolean(signal),
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      stdio, captureFailureDiagnostic: true,
    });
  };
  await ensureUiPostinstallOutputs(join(repoDir, 'apps', 'ui'), repoDir, {
    force, env: installEnv, signal, quiet,
    runPostinstall: (env, signal) => runPnpm(['--filter', '@happier-dev/app', 'run', '--silent', 'postinstall:real'], { env, signal }),
    restoreDependencies: options => runPnpm(['install', '--force', ...REMOTE_INITIAL_DEPENDENCY_INSTALL_ARGS.slice(1)], options),
  });
}

// A provisioner that already ran the canonical frozen install with lifecycle
// scripts (CI's prepare job) records that installed tree's admission here,
// through the same refresh owner and mutation lock, without reinstalling.
// Later local validation then proves freshness against the recorded inputs.
export async function adoptInstalledDependencies({
  repoDir = resolve(process.cwd()),
  env = process.env,
} = {}) {
  if (!existsSync(join(repoDir, 'node_modules'))) {
    throw new Error(`[local] cannot adopt dependencies at ${repoDir}: node_modules is missing`);
  }
  return await adoptDependencyInstallation(
    {
      installDir: repoDir,
      componentDir: join(repoDir, 'apps', 'stack'),
      env,
      onDependenciesReady: async ({ env: readyEnv }) => {
        await prepareInitialUiOutputs({ repoDir, env: readyEnv, force: false });
        const { ensureServerGeneratedProviderOutputs } = await import('../proc/pm.mjs');
        await ensureServerGeneratedProviderOutputs(join(repoDir, 'apps', 'server'), repoDir, { env: readyEnv });
      },
    },
  );
}

export async function bootstrapRemoteDependencies({
  repoDir = resolve(process.cwd()),
  validationKind = 'runtime',
  toolsOnly = false,
  workspacePreparationFollows = false,
  componentRelativeDir = '.',
  executionPlacement = 'local',
  defaultBuildMode = validationKind === 'runtime' ? 'source-dev' : 'strict',
  env = process.env,
  signal,
  packageExists = existsSync,
  installInitialDependencies: installInitialDependenciesImpl = installInitialDependencies,
  withDependencyRefresh: withDependencyRefreshImpl = withDependencyRefresh,
  loadWorkspaceBuildOwner = async () => await import('../../../../../scripts/workspaces/ensureWorkspacePackagesBuilt.mjs'),
  loadDependencyOwner = async () => await import('../proc/pm.mjs'),
} = {}) {
  // Runtime preparation emits executable prerequisites. Semantic checking is
  // owned by explicit strict/publication callers and the separate check lane.
  env = resolveRemoteValidationPreparationEnv(env, validationKind, defaultBuildMode);
  if (executionPlacement === 'remote') env = { ...env, HAPPIER_DEV_TARGET_EXECUTION: '1' };
  const captureSource = String(env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR ?? '').trim();
  if (captureSource && resolve(captureSource) !== resolve(repoDir)) {
    // Build captures already mount their source installation. They consume its
    // publication, including ordinary frozen installs without Stack markers;
    // they never adopt, repair or install into the borrowed view.
    return await withDependencyConsumption({ installDir: captureSource, env, signal },
      async () => ({ refreshed: false, reason: 'up-to-date' }));
  }
  const componentDir = join(repoDir, 'apps', 'stack');
  if (isYarnWorkspace(await readJsonIfExists(join(repoDir, 'package.json')))) {
    // Programmatic validation preserves the predecessor's installed-tree owner.
    // Remote CLI bootstrap delegates installation to that checkout's entrypoint.
    await assertDependenciesReady({ installDir: repoDir, componentDir, env, signal });
    return { refreshed: false, reason: 'up-to-date' };
  }
  const componentPath = posix.normalize(String(componentRelativeDir).replaceAll('\\', '/'));
  const sourceToolsOnly = toolsOnly || validationKind === 'source-test' || validationKind === 'typecheck';
  let refreshed = false;
  // A generation-managed tree installs into `installCwd` (a new dependency
  // generation) and switches to it; readers of the live tree are never drained.
  const installAndPrepare = async ({ env: installEnv = env, signal: installSignal = signal, installCwd = repoDir, publishInstallation } = {}) => {
    await installInitialDependenciesImpl({ repoDir: installCwd, env: installEnv, ...(installSignal ? { signal: installSignal } : {}) });
    await publishInstallation?.();
    refreshed = true;
  };
  // Every role reads the same installed tree. Complete the canonical UI
  // postinstall under its mutation lock, including warm trees with lost patches.
  // A healthy warm tree is inspected without rewriting dependency bytes.
  const onDependenciesReady = async ({ env: readyEnv = env, signal: readySignal = signal } = {}) => {
    await prepareInitialUiOutputs({ repoDir, env: readyEnv, signal: readySignal, force: refreshed });
    const { ensureServerGeneratedProviderOutputs } = await import('../proc/pm.mjs');
    await ensureServerGeneratedProviderOutputs(join(repoDir, 'apps', 'server'), repoDir, { env: readyEnv, signal: readySignal });
  };
  if (sourceToolsOnly) {
    // A warm starter verifies the completed install without retaining a lease.
    // Every host refreshes mismatched inputs through the same writer owner.
    try {
      await assertDependenciesReady({ installDir: repoDir, componentDir, env, signal,
        onInstalledDependenciesReady: async () => {
          await import(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
        },
      });
      return { refreshed: false, reason: 'up-to-date' };
    } catch (error) {
      if (!['HAPPIER_DEPENDENCIES_NEED_REFRESH', 'HAPPIER_DEPENDENCY_REFRESH_FAILED'].includes(error?.code)
        || isDependencyRefreshDisabled(env)) throw error;
    }
    // Source validation does not consume the Stack owner's compiled closure.
    // Typecheck compilers read published declarations and prepare their own
    // project declarations without acquiring workspace publication leases.
    // The readiness verifier and postinstall tools resolve source directly;
    // retain patched dependency preparation without publishing workspace dist.
    return await withDependencyRefreshImpl(
      { installDir: repoDir, componentDir, env, onDependenciesReady, signal, generationInstall: true },
      installAndPrepare,
    );
  }
  const dependencyOwnerEntrypoints = ['workspaces', 'process'].map((domain) => join(
    repoDir,
    'packages',
    'cli-common',
    'dist',
    domain,
    'index.js',
  ));
  const dependencyOwnerReady = dependencyOwnerEntrypoints.every((entrypoint) => packageExists(entrypoint));
  if (!dependencyOwnerReady) {
    await withDependencyRefreshImpl(
      { installDir: repoDir, componentDir, env, onDependenciesReady, signal, generationInstall: true },
      installAndPrepare,
    );
    const { ensureWorkspacePackagesBuiltByName } = await loadWorkspaceBuildOwner();
    await ensureWorkspacePackagesBuiltByName(
      repoDir,
      ['@happier-dev/cli-common'],
      { env, includeDevDependencies: false },
    );
  }

  await import(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
  const {
    ensureDepsInstalled,
    ensureWorkspacePackagesBuiltForComponent,
  } = await loadDependencyOwner();
  await ensureDepsInstalled(
    componentDir,
    'remote Happier workspace',
    { env, ...(signal ? { signal } : {}) },
  );
  const { ensureServerGeneratedProviderOutputs } = await import('../proc/pm.mjs');
  await ensureServerGeneratedProviderOutputs(join(repoDir, 'apps', 'server'), repoDir, { env, signal });
  // Standalone Stack commands need the emitted workspace closure from bootstrap.
  // A paired workspace preparation will emit it before dispatch.
  if (!workspacePreparationFollows && /^apps\/stack(?:\/|$)/u.test(componentPath)) {
    if (typeof ensureWorkspacePackagesBuiltForComponent !== 'function') {
      throw new Error('Remote Happier workspace dependency owner does not expose component workspace preparation');
    }
    await ensureWorkspacePackagesBuiltForComponent(componentDir, { env });
  }
}

// The caller runs this after mounting the selected dependency view. A command
// replica can borrow a warm install with a different browser revision from the
// worker checkout, so dependency refresh alone cannot establish browser readiness.
async function preparePlaywrightBrowser(repoDir) {
  const browser = 'chromium-headless-shell';
  const warn = detail => console.warn(`[dev-targets] WARN HSTACK_PLAYWRIGHT_BROWSER_INSTALL_FAILED ${browser} (${detail})`);
  try {
    const cli = createRequire(join(repoDir, 'packages', 'tests', 'package.json')).resolve('@playwright/test/cli');
    const playwright = createRequire(cli).resolve('playwright/package.json');
    const core = createRequire(playwright);
    // Playwright moved its registry into coreBundle. Let either installed
    // registry resolve its own revision, platform executable and cache path.
    let registryPath;
    try {
      registryPath = core.resolve('playwright-core/lib/server/registry/index');
    } catch (error) {
      if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
    }
    const registry = registryPath ? core(registryPath).registry : core('playwright-core/lib/coreBundle').registry.registry;
    const executable = registry.findExecutable(browser)?.executablePath();
    if (executable && existsSync(executable)) return;

    const result = await runCommand(process.execPath, [cli, 'install', browser], { stdio: ['ignore', 'inherit', 'inherit'] });
    if (result.status !== 0) warn(result.error?.code ?? result.signal ?? `exit ${result.status}`);
  } catch (error) {
    warn(error.code ?? error.name);
  }
}

const entryPath = String(process.argv[1] ?? '').trim();
if (entryPath && pathToFileURL(resolve(entryPath)).href === import.meta.url) {
  if (process.argv.includes('--adopt-installed')) {
    const adoptRepo = process.argv.slice(2).find(value => value.startsWith('--repo-dir='));
    await adoptInstalledDependencies(adoptRepo ? { repoDir: resolve(adoptRepo.slice('--repo-dir='.length)) } : {});
    process.exit(0);
  }
  const kind = process.argv.slice(2).find(value => value.startsWith('--validation-kind='));
  const component = process.argv.slice(2).find(value => value.startsWith('--component-relative-dir='));
  const repo = process.argv.slice(2).find(value => value.startsWith('--repo-dir='));
  if (process.argv.includes('--prepare-playwright')) {
    await preparePlaywrightBrowser(repo ? resolve(repo.slice('--repo-dir='.length)) : process.cwd());
    process.exit(0);
  }
  const placement = process.argv.slice(2).find(value => value.startsWith('--execution-placement='));
  const buildMode = process.argv.slice(2).find(value => value.startsWith('--default-build-mode='));
  if (placement === '--execution-placement=remote') {
    const repoDir = repo ? resolve(repo.slice('--repo-dir='.length)) : process.cwd();
    const manifest = JSON.parse(await readFile(join(repoDir, 'package.json'), 'utf8'));
    if (isYarnWorkspace(manifest)) {
      // The predecessor owns Yarn installation. The executor holds the worker
      // grant across that executable, including its own process exit.
      const sourceBootstrap = join(repoDir, 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs');
      if (sourceBootstrap === fileURLToPath(import.meta.url)) {
        throw new Error('Yarn predecessor bootstrap requires its source-owned entrypoint');
      }
      // 0.2 can retain cli-common dist after losing node_modules. Its installer
      // imports process custody before Yarn has linked the workspace. Resolve
      // those self-references through the predecessor's own package exports.
      const parentURL = pathToFileURL(join(repoDir, 'packages/cli-common/package.json')).href;
      const sourceExportsHook = `
        import { registerHooks } from 'node:module';
        registerHooks({
          resolve(specifier, context, nextResolve) {
            return nextResolve(specifier, specifier.startsWith('@happier-dev/cli-common/')
              ? { ...context, parentURL: ${JSON.stringify(parentURL)} } : context);
          },
        });
      `;
      const result = await withDependencyInstallAdmission({
        installDir: repoDir,
        env: process.env,
        disk: { requiredAdditionalBytes: measuredPredecessorDependencyWriteBytes, scratchRoot: tmpdir() },
      }, (env, signal) => runCommand(process.execPath, [
        '--import', `data:text/javascript,${encodeURIComponent(sourceExportsHook)}`,
        sourceBootstrap, ...process.argv.slice(2),
      ], { cwd: repoDir, env, signal, stdio: 'inherit', ownedProcessGroup: true }));
      exitWithCommandResult(result);
      process.exit(process.exitCode ?? 0);
    }
    // Cold bootstrap must load only dependency-free process boundaries. The
    // containing SSH process group owns cancellation of this synchronous child.
    execFileSync(process.execPath, [fileURLToPath(new URL('../../../../../scripts/ci/setup-pnpm.mjs', import.meta.url)), repoDir], {
      cwd: repoDir, env: resolveInitialInstallEnv(process.env), stdio: 'inherit',
    });
  }
  try {
    await bootstrapRemoteDependencies({
      ...(repo ? { repoDir: resolve(repo.slice('--repo-dir='.length)) } : {}),
      toolsOnly: process.argv.includes('--tools-only'),
      workspacePreparationFollows: process.argv.includes('--workspace-preparation-follows'),
      validationKind: kind?.slice('--validation-kind='.length) ?? 'runtime',
      componentRelativeDir: component?.slice('--component-relative-dir='.length) ?? '.',
      executionPlacement: placement?.slice('--execution-placement='.length) ?? 'local',
      ...(buildMode ? { defaultBuildMode: buildMode.slice('--default-build-mode='.length) } : {}),
    });
  } catch (error) {
    const failureId = process.argv.slice(2).find(value => value.startsWith('--pre-dispatch-failure-id='))
      ?.slice('--pre-dispatch-failure-id='.length);
    // Only this pre-payload owner may certify a retry. A payload's exit status
    // or similarly worded stderr must never authorize replay elsewhere.
    if (failureId && /^[A-Za-z0-9._-]+$/u.test(failureId) && isDependencyRefreshDisabled()
      && error?.code === 'HAPPIER_DEPENDENCIES_NEED_REFRESH' && error.reason === 'stale-or-unadmitted') {
      console.error(`HSTACK_DEPENDENCIES_NEED_REFRESH:${failureId}`);
      process.exit(75);
    }
    throw error;
  }
}
