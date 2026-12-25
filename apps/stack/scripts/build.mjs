import { resolveStackDefaultUiBuildDir } from './runtime/shared/runtime_paths.mjs';
import './utils/env/env.mjs';
import { parseArgs } from './utils/cli/args.mjs';
import { getComponentDir, getDefaultAutostartPaths, getRepoDir, getRootDir, resolveStackBaseDir } from './utils/paths/paths.mjs';
import {
  ensureDepsInstalled,
  pmExecBin,
  requireDir,
} from './utils/proc/pm.mjs';
import { exitWithCommandResult, runCommand } from './utils/proc/proc.mjs';
import { resolveServerPortFromEnv } from './utils/server/urls.mjs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tailscaleServeHttpsUrl } from './tailscale.mjs';
import { printResult, wantsHelp, wantsJson } from './utils/cli/cli.mjs';
import { ensureExpoIsolationEnv, getExpoStatePaths, resolveExpoTmpDir, wantsExpoClearCache, STACK_EXPO_STATE_KINDS } from './utils/expo/expo.mjs';
import { expoExec } from './utils/expo/command.mjs';
import { getInvokedCwd, inferComponentFromCwd } from './utils/cli/cwd_scope.mjs';
import { applyStackTauriOverrides } from './utils/tauri/stack_overrides.mjs';
import { buildIntoTempThenReplace } from './utils/fs/atomic_dir_swap.mjs';
import { pathExists } from './utils/fs/fs.mjs';
import { buildStackTauriExportEnv, buildStackWebExportEnv } from './utils/ui/ui_export_env.mjs';
import { parseBuildSelection } from './build/build_targets.mjs';
import { shouldBuildStackArtifacts } from './build/build_mode.mjs';
import { resolveRuntimeBuildAuthority } from './runtime/shared/runtime_build_authority.mjs';
import { readStackRuntimeStateFile, updateStackRuntimeStateFile } from './utils/stack/runtime_state.mjs';
import { beginPendingSourceStart } from './runtime/shared/pending_source_start.mjs';
import { loadDevTargetsConfig } from './utils/dev_targets/config.mjs';
import { resolveObservedDevTargetService } from './utils/dev_targets/service_placement.mjs';
import { runRemoteStackOperation } from './stack/remote_stack_operation.mjs';

async function prepareTauriSidecarForBuild({ env }) {
  const moduleUrl = new URL('../../ui/scripts/prepareTauriSidecar.mjs', import.meta.url);
  const { prepareTauriSidecar } = await import(moduleUrl.href);
  await prepareTauriSidecar({ env });
}

/**
 * Build a lightweight static web UI bundle (no Expo dev server).
 *
 * Output directory default: ~/.happier/stacks/main/ui (legacy: ~/.happier/local/ui)
 * Server will serve it at / when HAPPIER_SERVER_UI_DIR is set.
 * (Legacy /ui paths are redirected to /.)
 */

async function main() {
  const argv = process.argv.slice(2);
  const { flags, kv } = parseArgs(argv);
  const json = wantsJson(argv, { flags });
  if (wantsHelp(argv, { flags })) {
    printResult({
      json,
      data: { flags: ['--web', '--server', '--daemon', '--all', '--target', '--activate-runtime', '--force-rebuild', '--tauri', '--no-tauri', '--no-ui', '--runtime=source'], json: true },
      text: [
        '[build] usage:',
        '  hstack build [--tauri] [--json]',
        '  hstack stack build <name> [--web|--server|--daemon|--all] [--activate-runtime] [--force-rebuild] [--json]',
        '  hstack stack build <name> --web --runtime=source [--json]  # reload the served source export',
        '  node scripts/build.mjs [--web|--server|--daemon|--all] [--activate-runtime] [--tauri|--no-tauri] [--no-ui] [--json]',
        '',
        'note:',
        '  If run from inside the Happier UI checkout/worktree, the build uses that checkout.',
        '  Explicit component flags publish or reuse repository-authority artifacts for named stacks.',
        '  Components build for their service placement hosts; different platforms publish separate snapshots.',
        '  --target=<linux|darwin|windows>-<x64|arm64> constrains matching placed components; it does not retarget other services.',
        '  Use `hstack stack runtime <name> select` to adopt published artifacts without rebuilding.',
        '  Initialize a target with --all when no complete snapshot exists. --activate-runtime also selects the requesting consumer.',
        '  --tauri remains a legacy local UI/Tauri build flag and cannot be mixed with named-stack artifact/runtime flags.',
      ].join('\n'),
    });
    return;
  }
  const rootDir = getRootDir(import.meta.url);

  // If invoked from inside the Happier UI checkout/worktree, prefer that directory without requiring `hstack wt use ...`.
  const inferred = inferComponentFromCwd({
    rootDir,
    invokedCwd: getInvokedCwd(process.env),
    components: ['happier-ui', 'happy'],
  });
  if (inferred?.component === 'happier-ui' || inferred?.component === 'happy') {
    if (!(process.env.HAPPIER_STACK_REPO_DIR ?? '').toString().trim()) {
      process.env.HAPPIER_STACK_REPO_DIR = inferred.repoDir;
    }
  }

  const selection = parseBuildSelection({ argv });
  if (argv.includes('--runtime=source')) {
    if (!selection.components.web || selection.components.server || selection.components.daemon || selection.components.tauri) {
      throw new Error('[build] source reload supports only --web; use stack daemon restart --runtime=source for the daemon.');
    }
    const stackName = String(process.env.HAPPIER_STACK_STACK ?? '').trim() || 'main';
    const { baseDir } = resolveStackBaseDir(stackName, process.env);
    const runtimeStatePath = process.env.HAPPIER_STACK_RUNTIME_STATE_PATH || join(baseDir, 'stack.runtime.json');
    const runtimeState = await readStackRuntimeStateFile(runtimeStatePath);
    if (runtimeState?.runtimeMode !== 'source-snapshot' || runtimeState?.sourceUi !== 'export') {
      throw new Error('[build] web source reload requires an existing source Stack serving an export.');
    }
    if (process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1') {
      const { config } = await loadDevTargetsConfig({ stackName, env: process.env });
      const placed = resolveObservedDevTargetService({ config, runtimeState, service: 'server' });
      if (placed) {
        await runRemoteStackOperation({ rootDir, stackName, placed, operation: 'build', passthrough: argv, env: process.env });
        return;
      }
    }
    const uiDir = runtimeState.sourceUiLaunch?.uiDir;
    if (!uiDir || !await pathExists(uiDir)) throw new Error('[build] the served source web export is unavailable.');
    const sourceRoot = join(baseDir, 'source-runtime');
    await mkdir(sourceRoot, { recursive: true });
    const { exportSourceWebUi, publishSourceWebUi } = await import('./build/build_source_web_ui.mjs');
    const pending = await beginPendingSourceStart({ stackBaseDir: baseDir });
    let result;
    try {
      const built = await exportSourceWebUi({ repoDir: getRepoDir(rootDir, process.env), baseDir: sourceRoot,
        stackBaseDir: baseDir, pending, env: process.env, sourceCapturedAfter: kv.get('--source-after'),
        replaceUiDir: runtimeState.sourceUiLaunch.exportDir ? null : uiDir });
      // Older loaded Stacks keep their serving path, but adopt the same
      // completed producer bytes before the publication owner replaces it.
      if (!runtimeState.sourceUiLaunch.exportDir) {
        result = built;
      } else {
        result = await publishSourceWebUi({ built, uiDir, pending });
      }
      await pending.publish(() => updateStackRuntimeStateFile(runtimeStatePath, { sourceUiLaunch: {
        uiDir: result.uiDir, ...(result.exportDir ? { exportDir: result.exportDir } : {}),
      } }));
    } finally { await pending.dispose(); }
    printResult({ json, data: { ok: true, stackName, ...result }, text: `[build] source web export reloaded: ${result.uiDir}` });
    return;
  }
  const wantsArtifactBuild = shouldBuildStackArtifacts({ selection, argv, env: process.env });
  if (wantsArtifactBuild) {
    if (process.platform === 'linux' && !process.env.HSTACK_RUNNING) {
      // One start for the whole build: the launcher gives it its memory limit and its turn on this computer.
      exitWithCommandResult(await runCommand(join(getRepoDir(rootDir, process.env), 'apps/stack/bin/hstack-exec'),
        ['--large', '--', process.execPath, ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' }));
      return;
    }
    const stackName = String(process.env.HAPPIER_STACK_STACK ?? '').trim() || 'main';
    const authority = resolveRuntimeBuildAuthority({
      rootDir,
      consumerStackName: stackName,
      env: process.env,
    });
    const { buildStackArtifacts } = await import('./build/build_stack_artifacts.mjs');
    const result = await buildStackArtifacts({ rootDir, argv, env: process.env, authority });
    if (json) {
      printResult({ json, data: result });
    } else {
      console.log(`[build] stack artifacts ready for ${result.consumerStackName} (producer: ${result.producerStackName})`);
      for (const [component, artifact] of Object.entries(result.artifacts ?? {})) {
        console.log(`[build] ${component}: ${artifact.artifactDir}`);
      }
      if (result.targetResults?.length) {
        for (const targetResult of result.targetResults) {
          if (targetResult.snapshotPath) console.log(`[build] runtime snapshot published (${targetResult.target.platform}/${targetResult.target.arch}): ${targetResult.snapshotPath}`);
        }
      } else if (result.snapshotPath) console.log(`[build] runtime snapshot published: ${result.snapshotPath}`);
      if (result.runtime?.snapshotPath) {
        console.log(`[build] runtime snapshot selected: ${result.runtime.snapshotPath}`);
      }
    }
    return;
  }

  // Optional: skip building the web UI bundle.
  //
  // This is useful for evidence capture flows that validate non-UI components (e.g. `happy-cli`)
  // but still require a "build" step.
  const skipUi = flags.has('--no-ui');

  const serverPort = resolveServerPortFromEnv({ env: process.env, defaultPort: 3005 });

  // For Tauri builds we embed an explicit API base URL (tauri:// origins cannot use window.location.origin).
  const internalServerUrl = `http://127.0.0.1:${serverPort}`;

  const outDir = process.env.HAPPIER_STACK_UI_BUILD_DIR?.trim()
    ? process.env.HAPPIER_STACK_UI_BUILD_DIR.trim()
    : resolveStackDefaultUiBuildDir(getDefaultAutostartPaths().baseDir);

  // UI is served at root; /ui redirects to /.

  if (skipUi) {
    // Ensure the output dir exists so server-light doesn't crash if used, but do not run Expo export.
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, '.hstack-build-skipped'), 'no-ui\n', 'utf-8');
    if (json) {
      printResult({ json, data: { ok: true, outDir, skippedUi: true, tauriBuilt: false } });
    } else {
      console.log(`[local] skipping UI export (--no-ui); created empty UI dir at ${outDir}`);
    }
    return;
  }

  const uiDir = getComponentDir(rootDir, 'happier-ui');
  await requireDir('happier-ui', uiDir);

  await ensureDepsInstalled(uiDir, 'happier-ui');
  const vadToolPath = join(uiDir, 'tools/voice/webVadAssets.cjs');
  // This command also builds older UI checkouts that predate the browser detector.
  const stageWebVadAssets = await pathExists(vadToolPath)
    ? (await import(pathToFileURL(vadToolPath).href)).default.stageWebVadAssets
    : undefined;

  console.log(`[local] exporting web UI to ${outDir}...`);

  // Build for root hosting (the server redirects /ui -> /).
  const env = buildStackWebExportEnv({ baseEnv: process.env });

  // Expo CLI is available via node_modules/.bin once dependencies are installed.
  await buildIntoTempThenReplace(outDir, async (tmpOutDir) => {
    // Ensure the output dir exists (Expo writes into it).
    await rm(tmpOutDir, { recursive: true, force: true });
    await mkdir(tmpOutDir, { recursive: true });

    const paths = getExpoStatePaths({
      baseDir: getDefaultAutostartPaths().baseDir,
      kind: STACK_EXPO_STATE_KINDS.webExport,
      projectDir: uiDir,
      stateFileName: 'ui.export.state.json',
    });
    const tmpDir = resolveExpoTmpDir({ env, defaultTmpDir: paths.tmpDir, kind: STACK_EXPO_STATE_KINDS.webExport, projectDir: uiDir });
    await ensureExpoIsolationEnv({ env, stateDir: paths.stateDir, expoHomeDir: paths.expoHomeDir, tmpDir });
    const args = ['export', '--platform', 'web', '--output-dir', tmpOutDir, ...(wantsExpoClearCache({ env }) ? ['-c'] : [])];
    await expoExec({ dir: uiDir, args, env, ensureDepsLabel: 'happier-ui' });

    const indexPath = join(tmpOutDir, 'index.html');
    if (!(await pathExists(indexPath))) {
      throw new Error(
        `[local] UI export incomplete: missing ${indexPath}\nFix: re-run hstack build (or run hstack dev for dev mode)`,
      );
    }
    await stageWebVadAssets?.({ outputRoot: tmpOutDir });
  });

  if (json) {
    printResult({ json, data: { ok: true, outDir, tauriBuilt: false } });
  } else {
    console.log('[local] UI build complete');
  }

  //
  // Tauri build (optional)
  //
  // Default: do NOT build Tauri (it's slow and requires extra toolchain).
  // Enable explicitly with:
  // - `hstack build -- --tauri`, or
  // - `HAPPIER_STACK_BUILD_TAURI=1`
  const envBuildTauri = (process.env.HAPPIER_STACK_BUILD_TAURI ?? '').trim();
  const buildTauriFromEnv = envBuildTauri !== '' ? envBuildTauri !== '0' : false;
  const buildTauri = !flags.has('--no-tauri') && (flags.has('--tauri') || buildTauriFromEnv);
  if (!buildTauri) {
    return;
  }

  // Default to debug builds for local development so devtools are available.
  const tauriDebug = (process.env.HAPPIER_STACK_TAURI_DEBUG ?? '1') === '1';

  // Choose the API endpoint the Tauri app should use.
  //
  // Priority:
  // 1) HAPPIER_STACK_TAURI_SERVER_URL (explicit override)
  // 2) If available, a Tailscale Serve https://*.ts.net URL (portable across machines on the same tailnet)
  // 3) Fallback to internal loopback (same-machine)
  const tauriServerUrlOverride = process.env.HAPPIER_STACK_TAURI_SERVER_URL?.trim()
    ? process.env.HAPPIER_STACK_TAURI_SERVER_URL.trim()
    : '';
  const preferTailscale = (process.env.HAPPIER_STACK_TAURI_PREFER_TAILSCALE ?? '1') !== '0';
  const tailscaleUrl = preferTailscale ? await tailscaleServeHttpsUrl() : null;
  const tauriServerUrl = tauriServerUrlOverride || tailscaleUrl || internalServerUrl;

  const tauriDistDir = process.env.HAPPIER_STACK_TAURI_UI_DIR?.trim()
    ? process.env.HAPPIER_STACK_TAURI_UI_DIR.trim()
    : join(uiDir, 'dist');

  await prepareTauriSidecarForBuild({ env: process.env });

  await rm(tauriDistDir, { recursive: true, force: true });
  await mkdir(tauriDistDir, { recursive: true });

  console.log(`[local] exporting web UI for Tauri to ${tauriDistDir}...`);

  const tauriEnv = buildStackTauriExportEnv({ baseEnv: process.env, tauriServerUrl });
  delete tauriEnv.EXPO_PUBLIC_WEB_BASE_URL;

  {
      const paths = getExpoStatePaths({
        baseDir: getDefaultAutostartPaths().baseDir,
        kind: STACK_EXPO_STATE_KINDS.tauriExport,
        projectDir: uiDir,
        stateFileName: 'ui.export.tauri.state.json',
      });
      const tmpDir = resolveExpoTmpDir({ env: tauriEnv, defaultTmpDir: paths.tmpDir, kind: STACK_EXPO_STATE_KINDS.tauriExport, projectDir: uiDir });
      await ensureExpoIsolationEnv({ env: tauriEnv, stateDir: paths.stateDir, expoHomeDir: paths.expoHomeDir, tmpDir });
    }

  await expoExec({
    dir: uiDir,
    args: [
      'export',
      '--platform',
      'web',
      '--output-dir',
      tauriDistDir,
      // Important: clear bundler cache so EXPO_PUBLIC_* inlining doesn't reuse
      // the previous (web) export's transform results.
      '-c',
    ],
    env: tauriEnv,
    ensureDepsLabel: 'happy',
  });
  await stageWebVadAssets?.({ outputRoot: tauriDistDir });

  // Build the Tauri app using a generated config that skips upstream beforeBuildCommand (which uses yarn).
  const tauriConfigPath = join(uiDir, 'src-tauri', 'tauri.conf.json');
  const tauriConfigRaw = await readFile(tauriConfigPath, 'utf-8');
  const tauriConfig = JSON.parse(tauriConfigRaw);
  tauriConfig.build = tauriConfig.build ?? {};
  // Prefer the upstream relative dist dir when possible (less surprising for Tauri tooling).
  tauriConfig.build.frontendDist = tauriDistDir === join(uiDir, 'dist') ? '../dist' : tauriDistDir;
  tauriConfig.build.beforeBuildCommand = null;
  tauriConfig.build.beforeDevCommand = null;

  // Build a separate "local" app so it doesn't reuse previous storage (server URL, auth, etc).
  // This avoids needing any changes in the Happy source code to override a previously saved server.
  applyStackTauriOverrides({ tauriConfig, env: process.env });

  if (tauriDebug) {
    // Enable devtools in debug builds (useful for troubleshooting connectivity).
    tauriConfig.app = tauriConfig.app ?? {};
    tauriConfig.app.windows = Array.isArray(tauriConfig.app.windows) ? tauriConfig.app.windows : [];
    if (tauriConfig.app.windows.length > 0) {
      tauriConfig.app.windows = tauriConfig.app.windows.map((w) => ({ ...w, devtools: true }));
    }
  }

  const generatedConfigPath = join(getDefaultAutostartPaths().baseDir, 'tauri.conf.happier-stack.json');
  await mkdir(dirname(generatedConfigPath), { recursive: true });
  await writeFile(generatedConfigPath, JSON.stringify(tauriConfig, null, 2), 'utf-8');

  console.log('[local] building Tauri app...');
  const cargoTargetDir = join(getDefaultAutostartPaths().baseDir, 'tauri-target');
  await mkdir(cargoTargetDir, { recursive: true });

  const tauriBuildEnv = {
    ...process.env,
    // Fixes builds after moving the repo by isolating cargo outputs from old absolute paths.
    CARGO_TARGET_DIR: cargoTargetDir,
    // Newer Tauri CLI parses CI as a boolean; many environments set CI=1 which fails.
    CI: 'false',
  };

  const tauriArgs = ['build', '--config', generatedConfigPath];
  if (tauriDebug) {
    tauriArgs.push('--debug');
  }
  const { createTauriActoolEnvironment } = await import(pathToFileURL(join(uiDir, 'scripts', 'tauriActoolEnvironment.mjs')).href);
  const actool = createTauriActoolEnvironment({ env: tauriBuildEnv });
  try {
    await pmExecBin({ dir: uiDir, bin: 'tauri', args: tauriArgs, env: actool.env });
  } finally {
    actool.cleanup();
  }
  if (json) {
    printResult({ json, data: { ok: true, outDir, tauriBuilt: true, tauriServerUrl } });
  } else {
  console.log('[local] Tauri build complete');
  }
}

main().catch((err) => {
  console.error('[local] build failed:', err);
  process.exit(1);
});
