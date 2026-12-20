import { resolveStackDefaultUiBuildDir } from './runtime/shared/runtime_paths.mjs';
import { assertStackTestLifecycleScope } from './utils/stack/test_lifecycle_scope.mjs';
import './utils/env/env.mjs';
import { emitSourceReloadRefusal, formatSourceReloadRefusal } from './runtime/shared/source_reload_refusal.mjs';
import { parseArgs } from './utils/cli/args.mjs';
import { pathExists } from './utils/fs/fs.mjs';
import { killProcessTree, runCapture, spawnProc } from './utils/proc/proc.mjs';
import { getComponentDir, getDefaultAutostartPaths, getRepoDir, getRootDir } from './utils/paths/paths.mjs';
import { killPortListeners, observeTcpPortAvailability } from './utils/net/ports.mjs';
import { fetchHappierHealth, getServerComponentName, isHappierServerRunning, resolveServerReadyTimeoutMs, waitForServerReady } from './utils/server/server.mjs';
import { resolveServerShutdownGraceMs } from './utils/server/shutdown_grace.mjs';
import { createStackRelayStartup } from './utils/server/infra/iroh/runtime.mjs';
import { createCommandDependencyAdmission, requireDir } from './utils/proc/pm.mjs';
import { dirname, join } from 'node:path';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { maybeResetTailscaleServe } from './tailscale.mjs';
import { checkDaemonState, checkDaemonStatePingAware, getDaemonEnv, isDaemonRunning, startLocalDaemonWithAuth, stopLocalDaemon } from './daemon.mjs';
import { readRunningStackIdentityDaemons, restartStackIdentityDaemons } from './stack/identity_daemon_reload.mjs';
import { resolveCliHomeDirForIdentity } from './utils/stack/cli_identities.mjs';
import { printResult, wantsHelp, wantsJson } from './utils/cli/cli.mjs';
import { assertServerComponentDirMatches, assertServerPrismaProviderMatches } from './utils/server/validate.mjs';
import { resolveServerStartScript } from './utils/server/flavor_scripts.mjs';
import { applyHappyServerMigrations, ensureHappyServerManagedInfra } from './utils/server/infra/happy_server_infra.mjs';
import { applyServerLightEnvDefaults } from './utils/server/apply_server_light_env_defaults.mjs';
import {
  getAccountCountForServerComponent,
  prepareDaemonAuthSeedIfNeeded,
  probeExistingAccountCountForServerComponent,
  resolveAutoCopyFromMainEnabled,
} from './utils/stack/startup.mjs';
import {
  captureStackRuntimeStopSnapshot,
  finalizeStackRuntimeOwnerShutdown,
  readStackRuntimeStateFile,
  recordStackRuntimeServerActivation,
  recordStackRuntimeServerPids,
  recordStackRuntimeStart,
} from './utils/stack/runtime_state.mjs';
import { STACK_RUNTIME_DAEMON_MEMBERSHIP_INTERVAL_MS, syncStackRuntimeDaemonPidFromDaemonState } from './utils/stack/runtime_daemon_state.mjs';
import { startOwnerDaemonLifecycleReconciler } from './utils/dev/daemonLifecycleReconciler.mjs';
import { formatDaemonReadinessLine } from './utils/dev_targets/daemon_readiness.mjs';
import { resolveStackContext } from './utils/stack/context.mjs';
import { getPublicServerUrlEnvOverride, resolveServerUrls, resolveStackCanonicalServerUrl } from './utils/server/urls.mjs';
import { preferStackLocalhostUrl } from './utils/paths/localhost_host.mjs';
import { openUrlInBrowser } from './utils/ui/browser.mjs';
import { ensureDevExpoServer, resolveExpoTailscaleEnabled } from './utils/dev/expo_dev.mjs';
import { resolveStackOwnedServerListenPid } from './utils/dev/server.mjs';
import { maybeRunInteractiveStackAuthSetup } from './utils/auth/interactive_stack_auth.mjs';
import { getInvokedCwd, inferComponentFromCwd } from './utils/cli/cwd_scope.mjs';
import {
  daemonStartGate,
  formatDaemonAuthRequiredError,
  resolveDaemonStartAdmission,
  resolveStackDaemonStartRequested,
} from './utils/auth/daemon_gate.mjs';
import { isSourceSelectionRollbackComponentAbsent } from './runtime/shared/source_selection_rollback.mjs';
import { buildServerRuntimeEnv } from './utils/server/server_env.mjs';
import { applyBindModeToEnv, resolveBindModeFromArgs } from './utils/net/bind_mode.mjs';
import { cmd, sectionTitle } from './utils/ui/layout.mjs';
import { renderTerminalUsageInstructions } from './utils/stack/terminal_usage_instructions.mjs';
import { resolveStackActiveServerId } from './utils/auth/stable_scope_id.mjs';
import { cyan, dim, green, yellow } from './utils/ui/ansi.mjs';
import { isSandboxed } from './utils/env/sandbox.mjs';
import { installExitCleanup } from './utils/proc/exit_cleanup.mjs';
import { expandHome } from './utils/paths/canonical_home.mjs';
import { validateUiServingConfig } from './utils/server/ui_build_check.mjs';
import { observeRuntimePortOwnedByStackDevProxy, resolveLocalServerPortForStack, selectLocalServerPortCandidateForStack } from './utils/server/resolve_stack_server_port.mjs';
import {
  createListenerOwnershipCommandScope,
  resolveSpawnedProcessGroupListenPid,
} from './utils/server/listener_ownership.mjs';
import { findExistingStackCredentialPath } from './utils/auth/credentials_paths.mjs';
import { createServiceDaemonAutostarter } from './utils/service/daemon_autostart.mjs';
import { applyRuntimeServerDatabaseEnv, applyServerHostDatabaseProviderEnv } from './utils/server/apply_runtime_server_database_env.mjs';
import { spawnSourceServerScript } from './utils/server/source_server_workspace_deps.mjs';
import { applyEffectiveDbProviderEnv } from './utils/server/effective_db_provider.mjs';
import { resolveStackRuntimeLaunchContext } from './runtime/launch/resolveStackRuntimeLaunchContext.mjs';
import {
  applyCliRuntimeLaunchProvenanceEnv,
  resolveCliRuntimeLaunchProvenance,
  resolveCliRuntimeLaunchSpec,
} from './runtime/launch/resolveCliRuntimeLaunchSpec.mjs';
import { resolveServerRuntimeLaunchSpec } from './runtime/launch/resolveServerRuntimeLaunchSpec.mjs';
import { spawnRuntimeServerAfterMigration } from './runtime/launch/runServerRuntimeMigration.mjs';
import { spawnStackOwnerDeathWatchdog } from './utils/stack/owner_death_watchdog.mjs';
import { completeInterruptedStackStopBeforeStart } from './utils/stack/stop.mjs';
import { decideDevStartupTopology, observeDevServerStartupTopology, reclaimDevServerStartupOrphan } from './utils/dev/devStartupTopology.mjs';
import { resolveDevServerConnection } from './utils/dev/resolveDevServerConnection.mjs';
import { isBorrowedExpoConsumer, projectBorrowedExpoWebappEnv, resolveSourceQaUiMode } from './runtime/shared/borrowed_expo.mjs';
import { resolveServerMigrationsEnabled } from '@happier-dev/cli-common/firstPartyRuntime/selfHostServerEnv';
import { persistControlledServerPlacement, resolveControlledRuntimePlacement } from './utils/dev_targets/service_placement.mjs';
import { resolveStackRuntimeMode } from './runtime/shared/runtime_mode.mjs';
import { beginPendingSourceStart, emitSourcePreparationPhase, emitSourceStartSuperseded } from './runtime/shared/pending_source_start.mjs';
import { readJsonIfExists } from './utils/fs/json.mjs';
import { resolvePreservedDaemonTargetPlans, startStackDevTargets } from './utils/dev_targets/supervisor.mjs';
import { resolveRemoteServerRuntimeConfig } from './utils/dev_targets/remote_commands.mjs';
import { recordStackRuntimeUpdate } from './utils/stack/runtime_state.mjs';
import { watchStackRunnerLogRetention } from './utils/stack/runner_log_retention.mjs';

/**
 * Run the local stack in "production-like" mode:
 * - server (happier-server-light by default)
 * - happier-cli daemon
 * - optionally serve prebuilt UI (via server or gateway)
 *
 * Optional: Expo dev-client Metro for mobile reviewers (`--mobile`).
 */

async function main() {
  const argv = process.argv.slice(2);
  const { flags, kv } = parseArgs(argv);
  if (flags.has('--server-cpu-prof')) process.env.HAPPIER_STACK_SERVER_CPU_PROF = '1';
  const preparedBorrowedWebappOrigin = String(kv.get('--prepared-borrowed-webapp-origin') ?? '').trim();
  if (preparedBorrowedWebappOrigin) {
    // The wrapper projects the borrowed origin for cold starts as well as reloads.
    if (resolveStackRuntimeMode({ argv, env: process.env }).mode !== 'source-snapshot') {
      throw new Error('[reload] borrowed webapp origin handoff is restricted to source snapshot starts');
    }
    const parsedBorrowedWebappOrigin = new URL(preparedBorrowedWebappOrigin);
    if (!['http:', 'https:'].includes(parsedBorrowedWebappOrigin.protocol)
        || parsedBorrowedWebappOrigin.origin !== preparedBorrowedWebappOrigin) {
      throw new Error('[reload] borrowed webapp origin handoff must be an HTTP(S) origin');
    }
    process.env.HAPPIER_WEBAPP_URL = preparedBorrowedWebappOrigin;
  }
  const json = wantsJson(argv, { flags });
  if (wantsHelp(argv, { flags })) {
    printResult({
      json,
      data: {
        flags: [
          '--server=happier-server|happier-server-light',
          '--server-flavor=light|full',
          '--no-ui',
          '--ui=export|borrowed',
          '--no-server',
          '--server-url=<url>',
          '--server-cpu-prof',
          '--no-daemon',
          '--restart',
          '--no-browser',
          '--mobile',
          '--expo-tailscale',
          '--bind=loopback|lan',
          '--loopback',
          '--lan',
        ],
        json: true,
      },
      text: [
        '[start] usage:',
        '  hstack start [--server=happier-server|happier-server-light] [--server-flavor=light|full] [--restart] [--json]',
        '  hstack start --mobile        # also start Expo dev-client Metro for mobile',
        '  hstack start --runtime=source --server-cpu-prof # profile only the source server until it exits',
        '  hstack start --expo-tailscale # forward Expo to Tailscale interface for remote access',
        '  hstack start --bind=loopback  # prefer localhost-only URLs (not reachable from phones)',
        '  note: --json prints the resolved config (dry-run) and exits.',
        '',
        'note:',
        '  If run from inside a repo checkout/worktree, that checkout is used for this run (without requiring `hstack wt use`).',
      ].join('\n'),
    });
    return;
  }

  const rootDir = getRootDir(import.meta.url);

  // Optional bind-mode override (affects Expo host/origins; best-effort sets HOST too).
  const bindMode = resolveBindModeFromArgs({ flags, kv });
  if (bindMode) {
    applyBindModeToEnv(process.env, bindMode);
  }

  // Outside sandbox mode we allow a convenience: if you run `hstack start` from inside a repo checkout/worktree,
  // we use that checkout even if you never ran `hstack wt use`.
  //
  // In sandbox mode this would break isolation by pointing at your "real" checkout, so we disable it.
  if (!isSandboxed()) {
    const inferred = inferComponentFromCwd({
      rootDir,
      invokedCwd: getInvokedCwd(process.env),
      components: ['happier-ui', 'happier-cli', 'happier-server-light', 'happier-server'],
    });
    if (inferred) {
      // Stack env should win. Only infer from CWD when the repo dir isn't already configured.
      if (!(process.env.HAPPIER_STACK_REPO_DIR ?? '').toString().trim()) {
        process.env.HAPPIER_STACK_REPO_DIR = inferred.repoDir;
      }
    }
  }

  let serverPort = 3005;
  let internalServerUrl = '';
  let publicServerUrl = '';
  let defaultPublicUrl = '';
  let canonicalServerUrl = '';

  const serverComponentName = getServerComponentName({ kv });
  if (serverComponentName === 'both') {
    throw new Error(`[local] --server=both is not supported for run (pick one: happier-server-light or happier-server)`);
  }
  const serverConnection = resolveDevServerConnection({
    flags, kv, env: process.env,
    resolvedLocalUrls: { internalServerUrl, publicServerUrl },
  });
  const serverRequested = serverConnection.startServer;
  if (!serverRequested) {
    internalServerUrl = serverConnection.internalServerUrl;
    publicServerUrl = serverConnection.publicServerUrl;
  }
  const autostart = getDefaultAutostartPaths();
  if (!json) {
    assertStackTestLifecycleScope(process.env, { baseDir: autostart.baseDir });
    watchStackRunnerLogRetention({ logPath: process.env.HAPPIER_STACK_RUNNER_LOG_PATH });
  }
  delete process.env.HAPPIER_STACK_RUNNER_LOG_PATH;
  const requestedRuntimeMode = resolveStackRuntimeMode({ argv, env: process.env }).mode;
  const pendingSourceStart = !json && requestedRuntimeMode === 'source-snapshot'
    ? await beginPendingSourceStart({ stackBaseDir: autostart.baseDir,
      requestId: kv.get('--source-start-request-id'),
      activation: process.env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD === '1',
      onPhase: process.env.HAPPIER_DEV_TARGET_EXECUTION === '1' ? emitSourcePreparationPhase : undefined }) : null;
  try {
  const cleanupEnv = { ...process.env };
  const cleanupStackCtx = resolveStackContext({ env: cleanupEnv, autostart });
  if (!json && cleanupStackCtx.stackMode && cleanupStackCtx.runtimeStatePath) {
    await completeInterruptedStackStopBeforeStart({
      rootDir,
      stackName: cleanupStackCtx.stackName,
      baseDir: autostart.baseDir,
      env: cleanupEnv,
      json,
    });
  }
  const daemonRequested = resolveStackDaemonStartRequested({ env: process.env, noDaemon: flags.has('--no-daemon') });
  let controlledPlacement = requestedRuntimeMode !== 'source'
    && !flags.has('--no-dev-targets')
    ? await resolveControlledRuntimePlacement({ stackName: autostart.stackName, stackBaseDir: autostart.baseDir,
      sourceDir: process.env.HAPPIER_STACK_REPO_DIR, runtimeMode: requestedRuntimeMode,
      daemonLaunchRequested: daemonRequested, env: process.env })
    : null;
  const requiredComponents = process.env.HAPPIER_STACK_SHARED_DB_SOURCE_STACK ? ['server'] : undefined;
  let runtimeLaunchContext = await resolveStackRuntimeLaunchContext({ argv, env: process.env,
    target: controlledPlacement?.runtimeTarget, requiredComponents, purpose: 'deployment', placement: controlledPlacement });
  pendingSourceStart?.signal.throwIfAborted();
  let runtimeSnapshot = runtimeLaunchContext.snapshot;
  const sourceSnapshot = runtimeLaunchContext.runtimeMode.mode === 'source-snapshot';
  const preparedSourceReload = process.env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD === '1';
  const reuseSourceRuntime = flags.has('--reuse-source-runtime') || preparedSourceReload;
  if (flags.has('--reuse-source-runtime') && (!sourceSnapshot || !flags.has('--no-dev-targets'))) {
    throw new Error('[source-bundle] runtime reuse requires a source runtime with --no-dev-targets');
  }
  if (sourceSnapshot && !json && !reuseSourceRuntime && (serverRequested || daemonRequested)) {
    const { selectsSourceTreeReload } = await import('./build/source_revision_tree.mjs');
    if (selectsSourceTreeReload({ revisionPinned: true })) {
      throw Object.assign(new Error('[stack] use stack reload to select the source revision before activation'),
        { code: 'source_start_requires_explicit_selection' });
    }
  }
  let sourceUi = sourceSnapshot ? resolveSourceQaUiMode({ uiMode: kv.get('--ui') ?? (flags.has('--ui') ? '' : undefined),
    noUi: flags.has('--no-ui'), consumerStackName: autostart.stackName,
    producerStackName: process.env.HAPPIER_STACK_EXPO_SOURCE_STACK }) : null;
  let functionalWebRevision;
  if (sourceUi === 'export' && !reuseSourceRuntime && !json) {
    const { admitQaUiExport } = await import('./stack/qa_green.mjs');
    const { resolveSourceRevisionIdentity, parseSourceOverlayPaths } = await import('./build/source_revision.mjs');
    const repoDir = getRepoDir(rootDir);
    const revision = await resolveSourceRevisionIdentity({ repoDir, rev: kv.get('--rev') || 'HEAD',
      overlay: parseSourceOverlayPaths(kv.get('--overlay') ?? process.env.HAPPIER_STACK_SOURCE_OVERLAY ?? '') });
    // The existing Stack process tee retains candidate diagnostics from stdout.
    const admitted = await admitQaUiExport({ repoDir, revision, candidateReason: kv.get('--ui-export-candidate'),
      functionalQa: flags.has('--ui-export-functional-qa'), env: process.env });
    if (admitted.functionalQa) functionalWebRevision = revision;
  }
  if (sourceSnapshot && controlledPlacement?.target) {
    await runControlledRemoteStack({ rootDir, argv, flags, json, autostart, runtimeSnapshot: null,
      runtimeLaunchContext, placement: controlledPlacement, serverComponentName, sourceSnapshot: true, sourceUi, pendingSourceStart,
      sourceCapturedAfter: kv.get('--source-after') });
    return;
  }
  const unavailableTargets = [];
  while (runtimeSnapshot && controlledPlacement?.target) {
    try {
      await runControlledRemoteStack({ rootDir, argv, flags, json, autostart, runtimeSnapshot,
        runtimeLaunchContext, placement: controlledPlacement, serverComponentName });
      return;
    } catch (error) {
      if (!error.remotePreDispatchUnavailable || controlledPlacement.config.runtimePlacement.server.mode === 'prefer-target') throw error;
      unavailableTargets.push(controlledPlacement.target.name);
      console.warn(`[dev-targets] QA target ${controlledPlacement.target.name} became unavailable before dispatch; selecting another runtime host`);
      controlledPlacement = await resolveControlledRuntimePlacement({ stackName: autostart.stackName,
        stackBaseDir: autostart.baseDir, sourceDir: getRepoDir(rootDir), daemonLaunchRequested: daemonRequested,
        runtimeMode: requestedRuntimeMode, env: process.env, excludeTargetNames: unavailableTargets });
      runtimeLaunchContext = await resolveStackRuntimeLaunchContext({ argv, env: process.env,
        target: controlledPlacement.runtimeTarget, requiredComponents, purpose: 'deployment', placement: controlledPlacement });
      runtimeSnapshot = runtimeLaunchContext.snapshot;
    }
  }
  if ((runtimeSnapshot || sourceSnapshot) && !json && flags.has('--no-dev-targets') && process.env.HAPPIER_DEV_TARGET_EXECUTION === '1') {
    if (sourceSnapshot) await mkdir(join(autostart.baseDir, 'workspace'), { recursive: true });
    process.chdir(join(autostart.baseDir, 'workspace'));
  }
  const runtimeBackedStart = Boolean(runtimeSnapshot || sourceSnapshot);
  let cliLaunchSpec = runtimeSnapshot && !flags.has('--no-daemon')
    ? await resolveCliRuntimeLaunchSpec({ snapshot: runtimeLaunchContext.componentSnapshots?.daemon ?? runtimeSnapshot }) : null;
  // This point runs on the server host, after remote placement. Resolve before
  // choosing a provider-specific bundle, migration path or account probe.
  const dbProvider = serverRequested
    ? applyServerHostDatabaseProviderEnv({ serverComponentName, env: process.env })
    : applyEffectiveDbProviderEnv({ serverComponentName, env: process.env });
  let serverLaunchSpec = runtimeSnapshot && serverRequested
    ? resolveServerRuntimeLaunchSpec({
        serverComponent: serverComponentName,
        dbProvider,
        snapshot: runtimeSnapshot,
        migrationsEnabled: resolveServerMigrationsEnabled(process.env),
        env: process.env, stackBaseDir: autostart.baseDir,
      })
    : null;
  const remoteSourceTargetPlans = sourceSnapshot && controlledPlacement ? resolvePreservedDaemonTargetPlans({
    targetPlans: controlledPlacement.targetPlans, targets: controlledPlacement.syncTargets,
    runtimeState: !json && !daemonRequested ? await readStackRuntimeStateFile(cleanupStackCtx.runtimeStatePath) : null,
    daemonRequested,
  }) : [];
  const remoteSourceDaemonPlan = remoteSourceTargetPlans.find(plan => plan.services.daemon);
  const remoteSourceDaemonRequested = sourceSnapshot && Boolean(remoteSourceDaemonPlan);
  const localDaemonRequested = daemonRequested && !remoteSourceDaemonRequested;
  // An incumbent restart starts only what the incumbent ran on this host.
  const incumbentDaemonAbsent = sourceSnapshot && localDaemonRequested
    && process.env.HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK === '1'
    && await isSourceSelectionRollbackComponentAbsent({ stackBaseDir: autostart.baseDir, component: 'daemon' });
  const localDaemonLaunch = localDaemonRequested && !incumbentDaemonAbsent;
  const sourceRuntimeIdentities = {};
  let sourceRuntimeEnv = {};
  let sourceUiLaunch = null;
  if (sourceSnapshot && !json && (serverRequested || localDaemonLaunch)) {
    const { buildSourceRuntimeBundle, prepareSourceRuntimeProducer } = await import('./build/build_source_runtime.mjs');
    const sourceRoot = join(autostart.baseDir, 'source-runtime');
    await mkdir(sourceRoot, { recursive: true });
    const repoDir = getRepoDir(rootDir);
    const requireCoherentSelection = serverRequested && localDaemonLaunch;
    const prepared = reuseSourceRuntime ? null : await prepareSourceRuntimeProducer({ repoDir,
      stackBaseDir: autostart.baseDir, env: process.env, signal: pendingSourceStart?.signal,
      sourceCapturedAfter: kv.get('--source-after'), components: [
        ...(serverRequested ? [{ component: 'server', serverComponent: serverComponentName, dbProvider }] : []),
        ...(localDaemonLaunch ? [{ component: 'daemon' }] : []),
      ] });
    if (serverRequested) {
      const built = prepared?.server ?? await buildSourceRuntimeBundle({ repoDir, stackBaseDir:autostart.baseDir, component: 'server', serverComponent: serverComponentName, dbProvider, env: process.env, preparation: pendingSourceStart, signal:pendingSourceStart?.signal, reuseSelected: reuseSourceRuntime, requireCoherentSelection });
      serverLaunchSpec = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: built,
        migrationsEnabled: resolveServerMigrationsEnabled(process.env),
        env: process.env, stackBaseDir: autostart.baseDir });
      sourceRuntimeIdentities.server = { selected: built.identity, loaded: null };
    }
    if (localDaemonLaunch) {
      const built = prepared?.daemon ?? await buildSourceRuntimeBundle({ repoDir, stackBaseDir:autostart.baseDir, component: 'daemon', env: process.env, preparation: pendingSourceStart, signal:pendingSourceStart?.signal, reuseSelected: reuseSourceRuntime, requireCoherentSelection });
      cliLaunchSpec = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: built });
      sourceRuntimeEnv = applyCliRuntimeLaunchProvenanceEnv({ cliLaunchSpec });
      sourceRuntimeIdentities.daemon = { selected: built.identity, loaded: null };
    }
    // A one-shot builder releases its esbuild service before the next phase;
    // the long-lived Stack owner must not retain their large idle heaps.
    if ((sourceUi === 'auto' || sourceUi === 'export') && serverRequested) {
      if (reuseSourceRuntime) {
        // On a remote reload, the serving host has already selected the export
        // alongside the server. Startup must use that selection in either mode.
        const uiDir = kv.get('--source-ui-dir') ?? (await readJsonIfExists(join(sourceRoot, 'selected-ui.json')))?.uiDir;
        if (uiDir ? !await pathExists(uiDir) : sourceUi === 'export') {
          throw new Error('[source-bundle] selected source UI is unavailable; explicitly restart the Stack to select current source');
        }
        if (uiDir) {
          const { publishSourceWebUi } = await import('./build/build_source_web_ui.mjs');
          sourceUi = 'export';
          sourceUiLaunch = await publishSourceWebUi({ built: { uiDir }, uiDir: join(sourceRoot, 'ui'), pending: pendingSourceStart });
        }
      } else {
        const { prepareSourceQaWebUi, publishSourceWebUi } = await import('./build/build_source_web_ui.mjs');
        const { mode, built } = await prepareSourceQaWebUi({ mode: sourceUi, repoDir, baseDir: sourceRoot,
          stackBaseDir: autostart.baseDir, pending: pendingSourceStart, env: process.env,
          signal: pendingSourceStart?.signal, sourceCapturedAfter: kv.get('--source-after'),
          functionalQa: Boolean(functionalWebRevision), revision: functionalWebRevision,
          sourceRevision: functionalWebRevision && { overlay: Object.keys(functionalWebRevision.overlay) } });
        sourceUi = mode;
        if (built) sourceUiLaunch = await publishSourceWebUi({ built, uiDir: join(sourceRoot, 'ui'), pending: pendingSourceStart });
      }
    }
  }
  if (sourceUi === 'auto') sourceUi = serverRequested ? 'borrowed' : 'disabled';
  if (sourceUi === 'borrowed') {
    const projected = await projectBorrowedExpoWebappEnv({ rootDir, consumerStackName: autostart.stackName,
      producerStackName: process.env.HAPPIER_STACK_EXPO_SOURCE_STACK, env: process.env });
    if (projected.HAPPIER_WEBAPP_URL) process.env.HAPPIER_WEBAPP_URL = projected.HAPPIER_WEBAPP_URL;
  }
  pendingSourceStart?.signal.throwIfAborted();
  const cliRuntimeProvenance = resolveCliRuntimeLaunchProvenance(cliLaunchSpec);
  if (serverRequested && dbProvider === 'mysql' && !String(process.env.DATABASE_URL ?? '').trim()) {
    throw new Error('[local] mysql requires an explicit DATABASE_URL before startup');
  }
  const usesFullManagedInfra = serverComponentName === 'happier-server'
    && (process.env.HAPPIER_STACK_MANAGED_INFRA ?? '1') !== '0';
  if (serverRequested && dbProvider === 'postgres' && !usesFullManagedInfra && !String(process.env.DATABASE_URL ?? '').trim()) {
    throw new Error('[local] postgres requires DATABASE_URL when the selected preset does not manage Postgres');
  }

  let startDaemon = localDaemonLaunch;
  const serveUiWanted = sourceSnapshot ? sourceUi === 'export' && serverRequested
    : !flags.has('--no-ui') && (process.env.HAPPIER_STACK_SERVE_UI ?? '1') !== '0';
  let serveUi = serveUiWanted;
  // Capability semantics: if UI serving is enabled, default to "required" (fail closed)
  // unless explicitly disabled.
  const uiRequiredRaw = (process.env.HAPPIER_STACK_UI_REQUIRED ?? '').toString().trim();
  const uiRequired = uiRequiredRaw ? uiRequiredRaw !== '0' : Boolean(serveUiWanted);
  const startMobile = flags.has('--mobile') || flags.has('--with-mobile');
  const borrowedExpoProducerStackName = String(process.env.HAPPIER_STACK_EXPO_SOURCE_STACK ?? '').trim();
  const borrowedExpo = (!sourceSnapshot || sourceUi === 'borrowed') && isBorrowedExpoConsumer({
    consumerStackName: autostart.stackName,
    producerStackName: borrowedExpoProducerStackName,
  });
  const startOwnedExpo = Boolean(!sourceSnapshot && startMobile && !borrowedExpo);
  const expoTailscale = flags.has('--expo-tailscale') || resolveExpoTailscaleEnabled({ env: process.env });
  const noBrowser = flags.has('--no-browser') || (process.env.HAPPIER_STACK_NO_BROWSER ?? '').toString().trim() === '1';
  const uiPrefix = process.env.HAPPIER_STACK_UI_PREFIX?.trim() ? process.env.HAPPIER_STACK_UI_PREFIX.trim() : '/';
  const uiBuildDir = sourceUiLaunch?.uiDir ?? (runtimeSnapshot
    ? join(runtimeSnapshot.launchPath ?? runtimeSnapshot.snapshotPath, 'ui')
    : process.env.HAPPIER_STACK_UI_BUILD_DIR?.trim()
      ? process.env.HAPPIER_STACK_UI_BUILD_DIR.trim()
      : resolveStackDefaultUiBuildDir(autostart.baseDir));

  const enableTailscaleServe = (process.env.HAPPIER_STACK_TAILSCALE_SERVE ?? '0') === '1';

  const sourceServerDir = getComponentDir(rootDir, serverComponentName);
  const serverDir = serverLaunchSpec?.serverDir ?? sourceServerDir;
  const cliDir = cliLaunchSpec?.cliDir ?? getComponentDir(rootDir, 'happier-cli');
  const uiDir = getComponentDir(rootDir, 'happier-ui');

  const cliBin = join(cliDir, 'bin', 'happier.mjs');
  const cliNodeEntrypoint = cliLaunchSpec?.nodeEntrypoint ?? '';
  const cliCommand = cliLaunchSpec?.command ?? '';
  const cliCommandArgs = cliLaunchSpec?.args ?? [];

  const cliHomeDir = process.env.HAPPIER_STACK_CLI_HOME_DIR?.trim()
    ? expandHome(process.env.HAPPIER_STACK_CLI_HOME_DIR.trim())
    : join(autostart.baseDir, 'cli');
  const restart = flags.has('--restart');

  if (json) {
    printResult({
      json,
      data: {
        mode: 'start',
        serverComponentName,
        dbProvider,
        serverDir,
        uiDir,
        cliDir,
        serverPort,
        internalServerUrl,
        publicServerUrl,
        startDaemon,
        daemonPlacement: remoteSourceDaemonRequested ? controlledPlacement.daemonTarget.name : localDaemonRequested ? 'local' : 'disabled',
        serveUi,
        sourceUi,
        uiRequired,
        startMobile,
        startOwnedExpo,
        expoOwnership: borrowedExpo ? 'borrowed' : sourceSnapshot ? 'disabled' : 'owned',
        uiPrefix,
        uiBuildDir,
        cliHomeDir,
        launchMode: sourceSnapshot ? 'source-snapshot' : runtimeSnapshot ? 'runtime' : 'source',
        runtimeSnapshotId: runtimeSnapshot?.snapshotId ?? null,
      },
    });
    return;
  }

  const serverStartScript = runtimeBackedStart || !serverRequested ? null : resolveServerStartScript({ serverComponentName, serverDir });

  if (!runtimeBackedStart && serverRequested) {
    assertServerComponentDirMatches({ rootDir, serverComponentName, serverDir });
    assertServerPrismaProviderMatches({ serverComponentName, serverDir });
  }

  if (!runtimeBackedStart) {
    if (serverRequested) await requireDir(serverComponentName, serverDir);
    if (startDaemon) {
      await requireDir('happier-cli', cliDir);
    }
  }
  if (startOwnedExpo) {
    await requireDir('happier-ui', uiDir);
  }

  const uiBuildDirExists = await pathExists(uiBuildDir);
  const uiIndexExists = serveUi && uiBuildDirExists ? await pathExists(join(uiBuildDir, 'index.html')) : false;
  {
    const validated = validateUiServingConfig({
      serverComponentName,
      serveUiWanted: serveUi,
      uiRequired,
      uiBuildDir,
      uiBuildDirExists,
      uiIndexExists,
    });
    serveUi = validated.serveUi;
    if (!serveUi && validated.warning) {
      // For happier-server, UI serving is optional; warn and continue.
      if (serverComponentName !== 'happier-server-light') {
        console.log(`${yellow('!')} ${validated.warning}`);
      }
    }
  }

	  const children = [];
	  let shuttingDown = false;
    let shutdown = null;
    let pendingShutdownSignal = null;
    let shutdownDispatchStarted = false;
    const relayAbort = new AbortController();
    const dispatchShutdown = (signal) => {
      if (shutdownDispatchStarted) return;
      relayAbort.abort();
      if (!shutdown) {
        pendingShutdownSignal = signal;
        for (const child of children.filter((candidate) => candidate?.exitCode == null)) {
          void killProcessTree(child, 'SIGINT').catch(() => {});
        }
        return;
      }
      shutdownDispatchStarted = true;
      shutdown({ signal }).then(() => process.exit(0)).catch((error) => {
        console.error('[local] shutdown failed:', error);
        process.exit(1);
      });
    };
    process.on('SIGINT', () => dispatchShutdown('SIGINT'));
    process.on('SIGTERM', () => dispatchShutdown('SIGTERM'));
    process.on('SIGHUP', () => dispatchShutdown('SIGHUP'));
	  let ownedDaemonPid = null;
	  let daemonAutostarter = null;
	  let daemonLifecycleReconciler = null;
  let sourceRemoteController;
  let ownerDeathWatchdog;
	  installExitCleanup({ label: 'local', children });
	  let baseEnv = { ...process.env };
	  const stackCtx = resolveStackContext({ env: baseEnv, autostart });
	  const { stackMode, runtimeStatePath, stackName, envPath, ephemeral } = stackCtx;
	  if (borrowedExpo && !sourceSnapshot) {
	    baseEnv = await projectBorrowedExpoWebappEnv({
	      rootDir,
	      consumerStackName: stackName,
	      producerStackName: borrowedExpoProducerStackName,
	      env: baseEnv,
	    });
	  }
	  let daemonScopeEnv;
	  const serviceMode = (baseEnv.HAPPIER_STACK_SERVICE_MODE ?? '').toString().trim() === '1';
  const terminalIsInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  serverPort = await selectLocalServerPortCandidateForStack({
    env: baseEnv,
    stackMode,
    stackName,
    runtimeStatePath,
    defaultPort: 3005,
  });

  // Internal URL used by local processes on this machine.
  internalServerUrl = serverRequested ? `http://127.0.0.1:${serverPort}` : serverConnection.internalServerUrl;
  // Public URL is what you might share/open (e.g. https://<machine>.<tailnet>.ts.net).
  // We auto-prefer the Tailscale HTTPS URL when available, unless explicitly overridden.
  const { publicServerUrl: publicServerUrlPreview } = getPublicServerUrlEnvOverride({ serverPort, env: baseEnv, stackName });
  publicServerUrl = serverRequested ? publicServerUrlPreview : serverConnection.publicServerUrl;

  daemonScopeEnv = await getDaemonEnv({
    baseEnv: { ...baseEnv, ...sourceRuntimeEnv }, cliHomeDir, stackName, cliIdentity: 'default',
    internalServerUrl, publicServerUrl,
  });

  const daemonStartAdmission = resolveDaemonStartAdmission({
    daemonRequested: localDaemonLaunch,
    runtimeBackedStart,
    terminalIsInteractive,
    env: daemonScopeEnv,
    cliHomeDir,
    serverUrl: internalServerUrl,
  });
  startDaemon = daemonStartAdmission.startDaemon;
  // A host placed to run only the daemon keeps its owner up while that daemon
  // waits for sign-in or was not part of the incumbent being restarted.
  const controlledDaemonCustody = runtimeBackedStart && localDaemonRequested && !serverRequested
    && flags.has('--no-dev-targets') && baseEnv.HAPPIER_DEV_TARGET_EXECUTION === '1';

  const runtimeOwnershipObservationScope = createListenerOwnershipCommandScope();
  const serverHealthObservation = await fetchHappierHealth(internalServerUrl);
  const serverAlreadyRunning = serverHealthObservation.ok;
  const daemonAlreadyRunning = startDaemon
    ? (reuseSourceRuntime ? ['running'] : ['running', 'starting']).includes((await checkDaemonStatePingAware(
        cliHomeDir,
        { serverUrl: internalServerUrl, env: daemonScopeEnv },
      )).status)
    : false;
  const serverTopologyObservation = await observeDevServerStartupTopology({
    serverRequested, stackMode, serverPort, serverHealthObservation,
    ownershipArgs: { env: baseEnv, port: serverPort, stackName, runtimeStatePath, listenerObservationScope: runtimeOwnershipObservationScope },
  }, {
    observeTcpPortAvailabilityImpl: observeTcpPortAvailability,
    observeRuntimePortOwnedByStackDevProxyImpl: observeRuntimePortOwnedByStackDevProxy,
    resolveStackOwnedServerListenPidImpl: () => resolveStackOwnedServerListenPid(
      { serverPort, stackName, envPath }, { observationScope: runtimeOwnershipObservationScope },
    ),
  });
  const serverTopology = serverTopologyObservation.topology;
  const existingServerOwnership = serverTopologyObservation.proxyOwned
    ? { status: 'proxy-owned', pid: null }
    : serverTopologyObservation.listenerPid
      ? { status: 'known', pid: serverTopologyObservation.listenerPid }
      : { status: serverTopology === 'foreign' ? 'foreign' : 'not-running', pid: null };
  const startupDecision = decideDevStartupTopology({
    serverRequested,
    serverTopology,
    serverTopologyReason: serverTopologyObservation.reason,
    serverTopologyFailure: serverTopologyObservation.failure,
    daemonRequested: startDaemon,
    // Explicit source starts select new code. Transport recovery keeps the
    // selection and adopts only a ping-healthy daemon through its existing owner.
    daemonRunning: (!sourceSnapshot || reuseSourceRuntime) && daemonAlreadyRunning,
    expoRequested: startOwnedExpo,
    expoRunning: false,
    restart: restart && (!reuseSourceRuntime || preparedSourceReload),
  });
  await reclaimDevServerStartupOrphan({
    topologyObservation: serverTopologyObservation, serverPort, stackName, envPath, env: baseEnv,
  });

  if (daemonStartAdmission.awaitingSignIn) {
    console.log('[local] daemon: waiting for sign-in; it starts when this host has credentials');
    process.stdout.write(formatDaemonReadinessLine({ state: 'sign-in-required' }));
  } else if (incumbentDaemonAbsent) {
    console.log('[local] daemon: not started (the incumbent revision ran no daemon on this host)');
  }

  if (startupDecision.startDaemon && !serviceMode && !terminalIsInteractive) {
    const initialGate = daemonStartGate({ env: daemonScopeEnv, cliHomeDir, serverUrl: internalServerUrl });
    if (!initialGate.ok) {
      throw new Error(
        formatDaemonAuthRequiredError({
          stackName: autostart.stackName,
          cliHomeDir,
          serverUrl: internalServerUrl,
        })
      );
    }
  }

  // Ensure server deps exist before any Prisma/docker work.
  const admitDependencies = createCommandDependencyAdmission();
  if (!runtimeBackedStart && startupDecision.startServer) {
    await admitDependencies(serverDir, serverComponentName);
  }
  if (startupDecision.startExpo) {
    await admitDependencies(uiDir, 'happier-ui');
  }

  // Public URL automation:
  // - Only the main stack should ever auto-enable Tailscale Serve by default.
  // - Local stack URLs retain their stack-scoped hostname so the server's signed auth audience
  //   matches the same origin that stack info and browser launch advertise to the UI.
  const allowEnableTailscale =
    !stackMode ||
    stackName === 'main' ||
    (baseEnv.HAPPIER_STACK_TAILSCALE_SERVE ?? '0').toString().trim() === '1';
  const resolvedUrls = serverRequested
    ? await resolveServerUrls({ env: baseEnv, serverPort, allowEnable: allowEnableTailscale })
    : {
      defaultPublicUrl: serverConnection.publicServerUrl,
      publicServerUrl: serverConnection.publicServerUrl,
      canonicalServerUrl: await resolveStackCanonicalServerUrl({
        env: baseEnv, serverPort, stackName, envPublicUrl: serverConnection.publicServerUrl,
      }),
    };
  defaultPublicUrl = resolvedUrls.defaultPublicUrl;
  publicServerUrl = resolvedUrls.publicServerUrl;
  canonicalServerUrl = resolvedUrls.canonicalServerUrl;
  pendingSourceStart?.signal.throwIfAborted();

  const publishExistingServerOwnership = async () => {
    if (!(startupDecision.adoptedServer && stackMode && runtimeStatePath)) return;
    if (existingServerOwnership.status === 'proxy-owned') return;
    if (existingServerOwnership.status === 'known') {
      await recordStackRuntimeServerPids(runtimeStatePath, {
        listenerPid: existingServerOwnership.pid,
        wrapperPid: null,
        serverPort,
        clearProxyState: false,
      });
      return;
    }
  };
  if (startupDecision.adoptedServer) {
    await publishExistingServerOwnership();
  }
  if (!startupDecision.startServer && !startupDecision.startDaemon && !startupDecision.startExpo && !controlledDaemonCustody && !remoteSourceDaemonRequested) {
    console.log(
      `${green('✓')} start: already running ${dim('(')}` +
        `${dim('server=')}${cyan(internalServerUrl)}` +
        `${startDaemon ? ` ${dim('daemon=')}${daemonAlreadyRunning ? green('running') : dim('stopped')}` : ''}` +
        `${dim(')')}`
    );
    return;
  }

  // Retire the old source launch while its recorded entrypoint still belongs to
  // the previous daemon. Publishing the replacement first loses that custody.
  if (sourceSnapshot && startupDecision.startDaemon && !reuseSourceRuntime) {
    await stopLocalDaemon({
      cliBin,
      cliEntrypoint: cliLaunchSpec?.entrypoint ?? '',
      cliNodeEntrypoint,
      cliCommand,
      cliCommandArgs,
      internalServerUrl,
      publicServerUrl,
      cliHomeDir,
      runtimeStatePath,
      env: daemonScopeEnv,
      stackName,
      cliIdentity: 'default',
    });
  }

  // Stack runtime state (stack-scoped commands only): record the runner PID + chosen ports so stop/restart never kills other stacks.
  if (stackMode && runtimeStatePath) {
    const publishRuntimeStart = () => recordStackRuntimeStart(runtimeStatePath, {
      stackName,
      script: 'run.mjs',
      ephemeral,
      ownerPid: process.pid,
      ports: { server: serverRequested ? serverPort : null },
      serverConnection: serverRequested ? null : { internalServerUrl, publicServerUrl },
      runtimeSnapshotId: runtimeSnapshot?.snapshotId ?? null,
      sourceRuntimeIdentities: sourceSnapshot ? sourceRuntimeIdentities : null,
      sourceRuntimeLaunch: sourceSnapshot && cliLaunchSpec ? { entrypoint: cliLaunchSpec.entrypoint, cliDir: cliLaunchSpec.cliDir,
        env: sourceRuntimeEnv } : null,
      adoptedSourceRoles: sourceSnapshot ? [
        ...(startDaemon && daemonAlreadyRunning && !startupDecision.startDaemon ? ['daemon'] : []),
        ...(startupDecision.adoptedServer ? ['server'] : []),
      ] : [],
      sourceUi,
      sourceUiLaunch: sourceUiLaunch ? { uiDir: sourceUiLaunch.uiDir, exportDir: sourceUiLaunch.exportDir } : null,
      ...(sourceSnapshot ? { placement: { server: serverRequested ? 'local' : 'external',
        daemon: remoteSourceDaemonRequested ? remoteSourceDaemonPlan.target.name : localDaemonRequested ? 'local' : 'disabled',
        expo: borrowedExpo ? 'borrowed' : 'disabled' } } : {}),
      serveUi,
    }, { continueOwner: true });
    const startedRuntime = pendingSourceStart
      ? await pendingSourceStart.publishPreparation(publishRuntimeStart) : await publishRuntimeStart();
    ownerDeathWatchdog = spawnStackOwnerDeathWatchdog({
      rootDir,
      stackName,
      baseDir: autostart.baseDir,
      envPath,
      runtimeStatePath,
      ownerPid: process.pid,
      ownerStartedAt: startedRuntime.startedAt,
      env: baseEnv,
    });
  }

  // One readiness budget for a server this runner starts, the same owner remote
  // placement and dev use: a cold source-tree server needs minutes on a loaded host.
  const serverStartReadyTimeoutMs = resolveServerReadyTimeoutMs({ serverComponentName, env: baseEnv });
  const relayStartup = await createStackRelayStartup({ repoDir: getRepoDir(rootDir, baseEnv), env: baseEnv,
    runtimeStatePath, signal: pendingSourceStart
      ? AbortSignal.any([relayAbort.signal, pendingSourceStart.signal]) : relayAbort.signal });
  baseEnv = relayStartup.env;
  daemonScopeEnv = await getDaemonEnv({
    baseEnv: { ...baseEnv, ...sourceRuntimeEnv }, cliHomeDir, stackName, cliIdentity: 'default',
    internalServerUrl, publicServerUrl,
  });

  // Server
  // If a previous run left a server behind, free the port first (prevents false "ready" checks).
  // NOTE: In stack mode we avoid killing arbitrary port listeners (fail-closed instead).
  if (startupDecision.startServer && !stackMode) {
    await killPortListeners(serverPort, { label: 'server' });
  }

  const serverEnv = buildServerRuntimeEnv({
    baseEnv: { ...baseEnv, ...serverLaunchSpec?.env },
    serverPort,
    canonicalServerUrl,
    publicServerUrl,
    serveUi,
    uiRequired,
    uiBuildDir,
    uiPrefix,
    uiBuildDirExists: Boolean(serveUi && uiBuildDirExists && uiIndexExists),
    // Source-snapshot starts are development/QA runs; prod-like and built-runtime starts are real installs.
    development: sourceSnapshot,
  });
  let serverLightAccountCount = null;
  let happierServerAccountCount = null;
  if (serverRequested && (serverComponentName === 'happier-server-light' || dbProvider === 'sqlite' || dbProvider === 'pglite')) {
    applyServerLightEnvDefaults({ baseEnv, serverEnv, baseDir: autostart.baseDir, serverComponentName });
    if (runtimeBackedStart) {
      applyRuntimeServerDatabaseEnv({ env: serverEnv, serverDir });
    }

    if (serverComponentName === 'happier-server-light' && !runtimeBackedStart && !startupDecision.adoptedServer) {
      // Source-backed starts ensure the light DB schema exists before daemon startup.
      const acct = await getAccountCountForServerComponent({
        serverComponentName,
        serverDir: sourceServerDir,
        env: serverEnv,
        bestEffort: Boolean(serverAlreadyRunning && !restart),
      });
      serverLightAccountCount = typeof acct.accountCount === 'number' ? acct.accountCount : null;
    } else if (serverComponentName === 'happier-server-light') {
      // A runtime payload carries no database client owner; the checkout's server
      // opens the same database (serverEnv) through it.
      const acct = await probeExistingAccountCountForServerComponent({
        serverComponentName,
        serverDir: sourceServerDir,
        env: serverEnv,
      });
      serverLightAccountCount = typeof acct.accountCount === 'number' ? acct.accountCount : null;
    }
  }
  let effectiveInternalServerUrl = internalServerUrl;
  let activeServerProcess = null;
  // Readiness names this stack's own Home identity record only when the live server proved to
  // publish it instead of the profile's established Home (shared-database consumer, 2129113c152).
  let serverHomeReadiness = null;
  if (serverComponentName === 'happier-server') {
    const managed = (baseEnv.HAPPIER_STACK_MANAGED_INFRA ?? '1') !== '0';
    if (managed) {
      if (startupDecision.startServer) {
        const explicitDatabaseUrl = serverEnv.DATABASE_URL;
        const infra = await ensureHappyServerManagedInfra({
          stackName: autostart.stackName,
          baseDir: autostart.baseDir,
          serverPort,
          envPath,
          env: serverEnv,
          dbProvider,
        });
        if (dbProvider === 'mysql') infra.env.DATABASE_URL = explicitDatabaseUrl;

        // Backend runs on a separate port; gateway owns the public port.
        const backendPortRaw = (baseEnv.HAPPIER_STACK_SERVER_BACKEND_PORT ?? '').trim();
        const backendPort = backendPortRaw ? Number(backendPortRaw) : serverPort + 10;
        const backendUrl = `http://127.0.0.1:${backendPort}`;
        if (!stackMode) {
          await killPortListeners(backendPort, { label: 'happier-server-backend' });
        }

        const backendEnv = { ...serverEnv, ...infra.env, PORT: String(backendPort) };
        if (!runtimeBackedStart) {
          const autoMigrate = resolveServerMigrationsEnabled(backendEnv);
          if (autoMigrate) {
            await applyHappyServerMigrations({ serverDir: sourceServerDir, env: backendEnv, dbProvider });
          }
          // Account probe should use the *actual* DATABASE_URL/infra env (ephemeral stacks do not persist it in env files).
          const accountProbeImpl = startupDecision.adoptedServer
            ? probeExistingAccountCountForServerComponent
            : getAccountCountForServerComponent;
          const acct = await accountProbeImpl({
            serverComponentName,
            serverDir: sourceServerDir,
            env: backendEnv,
            bestEffort: true,
          });
          happierServerAccountCount = typeof acct.accountCount === 'number' ? acct.accountCount : null;
        }
        const backend = serverLaunchSpec
          ? await spawnRuntimeServerAfterMigration({
              serverLaunchSpec,
              sourceServerDir,
              env: backendEnv,
              children,
              isCancellationRequested: () => pendingShutdownSignal !== null,
            })
          : await spawnSourceServerScript({ label: 'server', serverDir, script: 'start', env: backendEnv });
        if (!serverLaunchSpec) children.push(backend);
        activeServerProcess = backend;
        serverHomeReadiness = await waitForServerReady(backendUrl, { childProcess: backend, env: daemonScopeEnv, cliHomeDir,
          timeoutMs: serverStartReadyTimeoutMs });
        if (sourceRuntimeIdentities.server) await recordStackRuntimeUpdate(runtimeStatePath, {
          sourceRuntimeIdentities: { server: { ...sourceRuntimeIdentities.server, loaded: sourceRuntimeIdentities.server.selected } },
        });
        if (stackMode && runtimeStatePath) {
          await recordStackRuntimeServerActivation(runtimeStatePath, {
            stablePort: serverPort,
            backendPort,
            managedBackendPid: backend.pid,
            mode: 'managed-backend',
          });
        }

        const gatewayArgs = [
          join(rootDir, 'scripts', 'ui_gateway.mjs'),
          `--port=${serverPort}`,
          `--backend-url=${backendUrl}`,
        ];
        const gateway = spawnProc('ui', process.execPath, gatewayArgs, { ...backendEnv, PORT: String(serverPort) }, { cwd: rootDir });
        children.push(gateway);
        serverHomeReadiness = await waitForServerReady(internalServerUrl, { childProcess: gateway, env: daemonScopeEnv, cliHomeDir,
          timeoutMs: serverStartReadyTimeoutMs });
        if (stackMode && runtimeStatePath) {
          await recordStackRuntimeServerActivation(runtimeStatePath, {
            stablePort: serverPort,
            backendPort,
            managedBackendPid: backend.pid,
            managedGatewayPid: gateway.pid,
            mode: 'managed-gateway',
          });
        }
        effectiveInternalServerUrl = internalServerUrl;

        // Skip default server spawn below
      } else {
        serverHomeReadiness = await waitForServerReady(internalServerUrl, { env: daemonScopeEnv, cliHomeDir });
        console.log(`${green('✓')} server: already running at ${cyan(internalServerUrl)}`);
      }
    }
  }

  // Default server start (happier-server-light, or happier-server without managed infra).
  if (!(serverComponentName === 'happier-server' && (baseEnv.HAPPIER_STACK_MANAGED_INFRA ?? '1') !== '0')) {
    if (startupDecision.startServer) {
      const server = serverLaunchSpec
        ? await spawnRuntimeServerAfterMigration({
            serverLaunchSpec,
            sourceServerDir,
            env: serverEnv,
            children,
            isCancellationRequested: () => pendingShutdownSignal !== null,
          })
        : await spawnSourceServerScript({ label: 'server', serverDir, script: serverStartScript, env: serverEnv });
      if (!serverLaunchSpec) children.push(server);
      activeServerProcess = server;
      serverHomeReadiness = await waitForServerReady(internalServerUrl, { childProcess: server, env: daemonScopeEnv, cliHomeDir,
          timeoutMs: serverStartReadyTimeoutMs });
      if (sourceRuntimeIdentities.server) await recordStackRuntimeUpdate(runtimeStatePath, {
        sourceRuntimeIdentities: { server: { ...sourceRuntimeIdentities.server, loaded: sourceRuntimeIdentities.server.selected } },
      });
      if (stackMode && runtimeStatePath) {
        const listenerPid = await resolveSpawnedProcessGroupListenPid({
          port: serverPort,
          spawnedPid: server.pid,
        });
        const provenListenerPid = Number.isFinite(Number(listenerPid)) && Number(listenerPid) > 1
          ? Number(listenerPid)
          : null;
        if (provenListenerPid === null) {
          console.warn(
            `[local] server listener ownership on port ${serverPort} could not be proven ` +
              `(listener discovery inconclusive); keeping the ready server (pid=${server.pid}) ` +
              'and recording no listener PID.'
          );
        }
        await recordStackRuntimeServerActivation(runtimeStatePath, {
          listenerPid: provenListenerPid,
          wrapperPid: server.pid,
          stablePort: serverPort,
          mode: 'direct',
          clearProxyState: true,
        });
      }
    } else {
      serverHomeReadiness = await waitForServerReady(internalServerUrl, { env: daemonScopeEnv, cliHomeDir });
      console.log(`${green('✓')} server: already running at ${cyan(internalServerUrl)}`);
    }
  }

  relayStartup.prepare();

  if (enableTailscaleServe) {
    try {
      const status = await runCapture(process.execPath, [join(rootDir, 'scripts', 'tailscale.mjs'), 'status']);
      const line = status.split('\n').find((l) => l.toLowerCase().includes('https://'))?.trim();
      if (line) {
        console.log(`${green('✓')} tailscale serve: ${cyan(line)}`);
      } else {
        console.log(`${green('✓')} tailscale serve enabled`);
      }
    } catch {
      console.log(`${green('✓')} tailscale serve enabled`);
    }
  }

  if (serveUi) {
    const localUi = effectiveInternalServerUrl.replace(/\/+$/, '') + '/';
    console.log('');
    console.log(sectionTitle('Web UI'));
    console.log(`${green('✓')} local:  ${cyan(localUi)}`);
    if (publicServerUrl && publicServerUrl !== effectiveInternalServerUrl && publicServerUrl !== localUi && publicServerUrl !== defaultPublicUrl) {
      const pubUi = publicServerUrl.replace(/\/+$/, '') + '/';
      console.log(`${green('✓')} public: ${cyan(pubUi)}`);
    }
    if (enableTailscaleServe) {
      console.log(`${dim('Tip:')} use the HTTPS *.ts.net URL for remote access`);
    }

    console.log('');
    console.log(renderTerminalUsageInstructions({
      internalServerUrl: effectiveInternalServerUrl,
      cliHomeDir,
      publicServerUrl,
      activeServerId: resolveStackActiveServerId({ env: baseEnv, stackName: autostart.stackName }),
      stackName: autostart.stackName,
    }).join('\n'));

    // Auto-open UI (interactive only) using the stack-scoped hostname when applicable.
    if (terminalIsInteractive && !noBrowser) {
      const prefix = uiPrefix.startsWith('/') ? uiPrefix : `/${uiPrefix}`;
      const openUrl = await preferStackLocalhostUrl(`http://localhost:${serverPort}${prefix}`, { stackName: autostart.stackName });
      const res = await openUrlInBrowser(openUrl);
      if (!res.ok) {
        console.warn(`[local] ui: failed to open browser automatically (${res.error}).`);
      }
    }
  }

  // Daemon
  const startDaemonAndRecord = async ({
    forceRestart = restart && (!reuseSourceRuntime || preparedSourceReload) && !serviceMode,
    preserveExistingRunning = reuseSourceRuntime && !preparedSourceReload && daemonAlreadyRunning,
  } = {}) => {
    const sourceRuntime = sourceSnapshot && localDaemonRequested
      ? await readStackRuntimeStateFile(runtimeStatePath) : null;
    const sourceLaunch = sourceRuntime?.sourceRuntimeLaunch;
    const skipped = [];
    const identities = sourceLaunch
      ? await readRunningStackIdentityDaemons({
        runtimeState: sourceRuntime, cliHomeDir, skipped,
        stackName, serverUrl: effectiveInternalServerUrl, env: daemonScopeEnv,
      }) : [];
    const launchOptions = {
      cliBin,
      cliEntrypoint: cliLaunchSpec?.entrypoint ?? '',
      cliNodeEntrypoint,
      cliCommand,
      cliCommandArgs,
      cliHomeDir,
      internalServerUrl: effectiveInternalServerUrl,
      publicServerUrl,
      runtimeStatePath,
      isShuttingDown: () => shuttingDown,
      forceRestart,
      preserveExistingRunning,
      allowSignInRequired: true,
      env: daemonScopeEnv,
      stackName,
      cliIdentity: 'default',
      homeIdentityRecordPath: serverHomeReadiness?.homeIdentityRecordPath ?? null,
      ...cliRuntimeProvenance,
    };
    const startResult = await startLocalDaemonWithAuth(launchOptions);
    if (startResult?.ok === false && startResult.reason === 'sign-in-required') {
      process.stdout.write(formatDaemonReadinessLine({ state: 'sign-in-required' }));
    }
    const daemonEnvForState = await getDaemonEnv({
      baseEnv: daemonScopeEnv,
      cliHomeDir,
      internalServerUrl: effectiveInternalServerUrl,
      publicServerUrl: publicServerUrl || effectiveInternalServerUrl,
      stackName,
      cliIdentity: 'default',
    });
    const daemonState = await checkDaemonStatePingAware(cliHomeDir, {
      serverUrl: effectiveInternalServerUrl,
      env: daemonEnvForState,
    });
    ownedDaemonPid = typeof daemonState?.pid === 'number' ? daemonState.pid : null;
    if (daemonState?.status === 'running') {
      await restartStackIdentityDaemons({ stackName, identities, skipped, stackBaseDir: runtimeStatePath ? dirname(runtimeStatePath) : null }, {
        startIdentityDaemonImpl: identity => startLocalDaemonWithAuth({
          ...launchOptions,
          cliHomeDir: resolveCliHomeDirForIdentity({ cliHomeDir, identity }),
          cliIdentity: identity,
          env: { ...daemonScopeEnv, HAPPIER_STACK_CLI_IDENTITY: identity },
          forceRestart: true, preserveExistingRunning: false, preserveSessionsOnRestart: true,
          refreshSelectedSource: true,
          sourceRuntimeLaunchUpdate: {
            launch: sourceLaunch,
            identity: sourceRuntime.sourceRuntimeIdentities.daemon.selected,
          },
        }),
      });
    }
  };

  if (startupDecision.startDaemon) {
    const initialGate = daemonStartGate({ env: daemonScopeEnv, cliHomeDir, serverUrl: effectiveInternalServerUrl });

    if (initialGate.reason !== 'auth_flow_missing_credentials') {
      if (serverRequested && !runtimeBackedStart && serverComponentName === 'happier-server' && happierServerAccountCount == null) {
        const accountProbeImpl = startupDecision.adoptedServer
          ? probeExistingAccountCountForServerComponent
          : getAccountCountForServerComponent;
        const acct = await accountProbeImpl({
          serverComponentName,
          serverDir: sourceServerDir,
          env: serverEnv,
          bestEffort: true,
        });
        happierServerAccountCount = typeof acct.accountCount === 'number' ? acct.accountCount : null;
      }
      const accountCount =
        serverComponentName === 'happier-server-light' ? serverLightAccountCount : happierServerAccountCount;
      const autoSeedEnabled = resolveAutoCopyFromMainEnabled({ env: daemonScopeEnv, stackName, isInteractive: terminalIsInteractive });
      await maybeRunInteractiveStackAuthSetup({
        rootDir,
        env: daemonScopeEnv,
        stackName,
        cliHomeDir,
        accountCount,
        isInteractive: terminalIsInteractive,
        autoSeedEnabled,
      });
      await prepareDaemonAuthSeedIfNeeded({
      rootDir,
      env: daemonScopeEnv,
      stackName,
      cliHomeDir,
        startDaemon,
        isInteractive: terminalIsInteractive,
        accountCount,
        quiet: false,
      });
    }

    const gate = daemonStartGate({ env: daemonScopeEnv, cliHomeDir, serverUrl: effectiveInternalServerUrl });
    if (!gate.ok) {
      // In orchestrated auth flows, keep server/UI up and let the orchestrator start daemon post-auth.
      if (gate.reason === 'auth_flow_missing_credentials') {
        console.log('[local] auth flow: skipping daemon start until credentials exist');
        if (serviceMode) {
          const pollMs = daemonScopeEnv.HAPPIER_STACK_SERVICE_DAEMON_AUTOSTART_POLL_MS ?? '';
          const maxAttemptsPerCredentials =
            daemonScopeEnv.HAPPIER_STACK_SERVICE_DAEMON_AUTOSTART_MAX_ATTEMPTS_PER_CREDENTIALS ?? '';
          const retryBaseMs = daemonScopeEnv.HAPPIER_STACK_SERVICE_DAEMON_AUTOSTART_RETRY_BASE_MS ?? '';
          const retryMaxMs = daemonScopeEnv.HAPPIER_STACK_SERVICE_DAEMON_AUTOSTART_RETRY_MAX_MS ?? '';

          const getCredentialFingerprint = () => resolveStackCredentialFingerprint({ cliHomeDir, serverUrl: effectiveInternalServerUrl, env: daemonScopeEnv });

          daemonAutostarter = createServiceDaemonAutostarter({
            enabled: true,
            isShuttingDown: () => shuttingDown,
            isServerReady: async () => await isHappierServerRunning(effectiveInternalServerUrl),
            pollMs,
            maxAttemptsPerCredentials,
            retryBaseMs,
            retryMaxMs,
            getCredentialFingerprint,
            isDaemonRunning: () => isDaemonRunning(cliHomeDir, { serverUrl: effectiveInternalServerUrl, env: daemonScopeEnv }),
            startDaemon: startDaemonAndRecord,
            logger: console,
          });
          daemonAutostarter.start();
        }
      } else if (!terminalIsInteractive) {
        throw new Error(
          formatDaemonAuthRequiredError({
            stackName: autostart.stackName,
            cliHomeDir,
            serverUrl: effectiveInternalServerUrl,
          })
        );
      }
    } else {
      await startDaemonAndRecord();
	    }
	  }

  if (startDaemon && (controlledDaemonCustody || reuseSourceRuntime) && !startupDecision.startDaemon) {
    // The remote supervisor needs a foreground owner and loaded identity even
    // when its own daemon survived an earlier worker. Reconcile/adopt through
    // the existing lifecycle owner without restarting a healthy matching daemon.
    await startDaemonAndRecord({ forceRestart: false, preserveExistingRunning: true });
  }

  if ((startDaemon || daemonStartAdmission.awaitingSignIn) && stackMode && runtimeStatePath) {
    const daemonRuntimeEnv = await getDaemonEnv({
      baseEnv: daemonScopeEnv,
      cliHomeDir,
      internalServerUrl: effectiveInternalServerUrl,
      publicServerUrl: publicServerUrl || effectiveInternalServerUrl,
      stackName,
      cliIdentity: 'default',
    });
    daemonLifecycleReconciler = startOwnerDaemonLifecycleReconciler({
      enabled: true,
      runtimeStatePath,
      intervalMs: serviceMode ? STACK_RUNTIME_DAEMON_MEMBERSHIP_INTERVAL_MS : 1_000,
      isShuttingDown: () => shuttingDown,
      observe: async () => await checkDaemonStatePingAware(cliHomeDir, {
        serverUrl: effectiveInternalServerUrl,
        env: daemonRuntimeEnv,
        stackName,
      }),
      observePresence: () => checkDaemonState(cliHomeDir, { serverUrl: effectiveInternalServerUrl, env: daemonRuntimeEnv }),
      onObservationIntervalMs: STACK_RUNTIME_DAEMON_MEMBERSHIP_INTERVAL_MS,
      onObservation: async (daemonState) => await syncStackRuntimeDaemonPidFromDaemonState({
        runtimeStatePath,
        cliHomeDir,
        internalServerUrl: effectiveInternalServerUrl,
        env: daemonRuntimeEnv,
        daemonState,
      }),
      isRecoveryEnabled: () => daemonStartGate({
        env: daemonScopeEnv, cliHomeDir, serverUrl: effectiveInternalServerUrl,
      }).ok,
      recover: serviceMode ? undefined : async () => {
        await startDaemonAndRecord({
          forceRestart: false,
          preserveExistingRunning: true,
        });
        return { started: true };
      },
    });
    await daemonLifecycleReconciler?.reconcileNow();
  }

  // Optional: start Expo dev-client Metro for mobile reviewers.
  if (remoteSourceDaemonRequested) {
    sourceRemoteController = await startStackDevTargets({ stackName, stackBaseDir: autostart.baseDir,
      syncStackBaseDir: controlledPlacement.authority.producerStackBaseDir,
      sourceDir: getRepoDir(rootDir, baseEnv), localServerPort: serverPort,
      existingServerUrl: serverRequested ? undefined : effectiveInternalServerUrl,
      publicServerUrl, canonicalServerUrl, sourceSnapshot: true,
      sourceStartRequestId: pendingSourceStart?.requestId,
      sourceCapturedAfter: kv.get('--source-after'),
      activeServerId: resolveStackActiveServerId({ env: daemonScopeEnv, stackName }),
      credentialPath: findExistingStackCredentialPath({ cliHomeDir, serverUrl: effectiveInternalServerUrl, env: daemonScopeEnv }),
      cliHomeDir, targetPlans: remoteSourceTargetPlans, syncTargets: controlledPlacement.syncTargets,
      onTargetStateChange: async ({ name, ...state }) => {
        await recordStackRuntimeUpdate(runtimeStatePath, { remoteTargets: { [name]: state },
          ...(state.sourceRuntimeIdentities ? { sourceRuntimeIdentities: state.sourceRuntimeIdentities } : {}),
        });
      }, env: { ...daemonScopeEnv, HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH: '1' },
    });
    void sourceRemoteController.superseded.then(() => dispatchShutdown('source-start-superseded'));
  }
  if (startupDecision.startExpo) {
    const expoRes = await ensureDevExpoServer({
      startUi: false,
      startMobile: true,
      uiDir,
      autostart,
      baseEnv,
      apiServerUrl: publicServerUrl,
      restart,
      stackMode,
      runtimeStatePath,
      stackName,
      envPath,
      children,
      expoTailscale,
    });
    if (expoRes?.tailscale?.ok && expoRes.tailscale.tailscaleIp && expoRes.port) {
      console.log(`[local] expo tailscale: http://${expoRes.tailscale.tailscaleIp}:${expoRes.port}`);
    }
  }

  // State publication precedes spawn. Retire startup exclusion only after the
  // existing service readiness checks above have completed.
  await pendingSourceStart?.publish(async () => {});

  shutdown = async ({ signal = 'SIGTERM' } = {}) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (sourceRemoteController?.isSuperseded && ownerDeathWatchdog) {
      await killProcessTree(ownerDeathWatchdog, 'SIGTERM');
    }
    await pendingSourceStart?.dispose();
    let shutdownRequest = null;
    let expectedStopState = null;
    if (runtimeStatePath && !sourceRemoteController?.isSuperseded) {
      shutdownRequest = (await readStackRuntimeStateFile(runtimeStatePath).catch(() => null))?.stopRequest ?? null;
      expectedStopState = await captureStackRuntimeStopSnapshot(runtimeStatePath).catch(() => null);
    }
    console.log(`\n[local] shutting down (${signal})...`);
    if (shutdownRequest) {
      const requestedBy = String(shutdownRequest.requestedBy ?? '').trim();
      const reason = String(shutdownRequest.reason ?? '').trim();
      const preserveDaemon = shutdownRequest.preserveDaemon === true;
      const requestedAt = String(shutdownRequest.requestedAt ?? '').trim();
      console.log(
        `[local] shutdown request: ` +
          [
            requestedBy ? `requestedBy=${requestedBy}` : null,
            reason ? `reason=${reason}` : null,
            preserveDaemon ? 'preserveDaemon=true' : null,
            requestedAt ? `requestedAt=${requestedAt}` : null,
          ]
            .filter(Boolean)
            .join(' ')
      );
    }

    try {
      daemonAutostarter?.stop?.();
    } catch {
      // ignore
    }
    try {
      daemonLifecycleReconciler?.close?.();
    } catch {
      // ignore
    }

    const preserveDaemonOnShutdown = sourceRemoteController?.isSuperseded || shutdownRequest?.preserveDaemon === true;
    await sourceRemoteController?.close({ preserveDaemon: preserveDaemonOnShutdown });

	    if (startDaemon && !preserveDaemonOnShutdown) {
	      if (ownedDaemonPid && Number.isFinite(ownedDaemonPid) && ownedDaemonPid > 0) {
		        await stopLocalDaemon({
		          cliBin,
              cliNodeEntrypoint,
              cliCommand,
              cliCommandArgs,
		          internalServerUrl: effectiveInternalServerUrl,
		          cliHomeDir,
		          runtimeStatePath,
		          expectedPid: ownedDaemonPid,
		          env: daemonScopeEnv,
		          stackName,
	          cliIdentity: 'default',
	        });
	      } else {
		        await stopLocalDaemon({
		          cliBin,
              cliNodeEntrypoint,
              cliCommand,
              cliCommandArgs,
		          internalServerUrl: effectiveInternalServerUrl,
		          cliHomeDir,
		          runtimeStatePath,
		          env: daemonScopeEnv,
		          stackName,
		          cliIdentity: 'default',
	        });
	      }
	    }

    const serverShutdownGraceMs = resolveServerShutdownGraceMs(baseEnv);
    const cleanupResults = [];
    for (const child of children) {
      if (child.exitCode == null) {
        cleanupResults.push(await killProcessTree(child, 'SIGINT',
          child === activeServerProcess ? { graceMs: serverShutdownGraceMs } : undefined));
      }
    }

    await delay(1500);
    for (const child of children) {
      if (child.exitCode == null) {
        cleanupResults.push(await killProcessTree(child, 'SIGKILL'));
      }
    }

    if (!sourceRemoteController?.isSuperseded) await maybeResetTailscaleServe();
    if (runtimeStatePath && expectedStopState) {
      await finalizeStackRuntimeOwnerShutdown(runtimeStatePath, expectedStopState, {
        preserveDaemon: preserveDaemonOnShutdown,
        cleanupResults,
      }).catch(() => {});
    }
  };

  if (pendingShutdownSignal) dispatchShutdown(pendingShutdownSignal);

  // A daemon-only runner has no foreground server child; its maintenance
  // timers are deliberately unreferenced. Keep its existing signal/cleanup
  // owner alive until shutdown, without adding a poll or an operation timeout.
  const ownerLifetime = setInterval(() => {}, 2_147_483_647);
  try {
    await new Promise(() => {});
  } finally {
    clearInterval(ownerLifetime);
  }
  } finally {
    await pendingSourceStart?.dispose();
  }
}

async function runControlledRemoteStack({ rootDir, flags, json, autostart, runtimeSnapshot, runtimeLaunchContext, placement, serverComponentName, sourceSnapshot = false, sourceUi = null, pendingSourceStart = null, sourceCapturedAfter }) {
  let env = { ...process.env, HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH: '1' };
  const context = resolveStackContext({ env, autostart });
  const borrowedExpoProducerStackName = !sourceSnapshot || sourceUi === 'borrowed' || sourceUi === 'auto'
    ? String(env.HAPPIER_STACK_EXPO_SOURCE_STACK ?? '').trim() : '';
  if (!sourceSnapshot && isBorrowedExpoConsumer({
    consumerStackName: context.stackName,
    producerStackName: borrowedExpoProducerStackName,
  })) {
    env = await projectBorrowedExpoWebappEnv({
      rootDir,
      consumerStackName: context.stackName,
      producerStackName: borrowedExpoProducerStackName,
      env,
    });
  }
  const serverPort = await resolveLocalServerPortForStack({ env, stackMode: true,
    stackName: context.stackName, runtimeStatePath: context.runtimeStatePath, defaultPort: 3005 });
  const urls = await resolveServerUrls({ env, serverPort, allowEnable: false });
  const cliHomeDir = env.HAPPIER_STACK_CLI_HOME_DIR?.trim() || join(autostart.baseDir, 'cli');
  const credentialPath = findExistingStackCredentialPath({ cliHomeDir, serverUrl: `http://127.0.0.1:${serverPort}`, env });
  const daemonRequested = resolveStackDaemonStartRequested({ env, noDaemon: flags.has('--no-daemon') });
  const localDaemonRequested = placement.policy.daemons.mode === 'local' && daemonRequested;
  const daemonSnapshot = daemonRequested ? runtimeLaunchContext.componentSnapshots?.daemon ?? null : null;
  let localCli = localDaemonRequested && daemonSnapshot ? await resolveCliRuntimeLaunchSpec({ snapshot: daemonSnapshot }) : null;
  let localSourceIdentity;
  const targetPlans = resolvePreservedDaemonTargetPlans({ targetPlans: placement.targetPlans.map(plan => ({ ...plan,
    services: { ...plan.services, daemon: plan.services.daemon && daemonRequested },
    ...(plan.services.daemon && daemonSnapshot ? { runtimeSnapshot: daemonSnapshot, runtimeTarget: placement.daemonRuntimeTarget } : {}) })),
    targets: placement.syncTargets,
    runtimeState: !json && !daemonRequested ? await readStackRuntimeStateFile(context.runtimeStatePath) : null,
    daemonRequested });
  const daemonPlacement = localDaemonRequested ? 'local'
    : targetPlans.find(plan => plan.services.daemon)?.target.name ?? 'disabled';
  if (json) {
    printResult({ json, data: { mode: 'start', launchMode: sourceSnapshot ? 'source-snapshot' : 'runtime', runtimeSnapshotId: runtimeSnapshot?.snapshotId ?? null,
      target: placement.target.name, runtimeTarget: placement.runtimeTarget, serverPort,
      publicServerUrl: urls.publicServerUrl, cliHomeDir, daemonPlacement,
      sourceUi,
      serveUi: sourceSnapshot ? sourceUi === 'export' : !flags.has('--no-ui'),
      daemonSnapshotId: daemonSnapshot?.snapshotId ?? null } });
    return;
  }
  if (sourceSnapshot && localDaemonRequested) {
    const sourceRoot = join(autostart.baseDir, 'source-runtime');
    await mkdir(sourceRoot, { recursive: true });
    const { buildSourceRuntimeBundle } = await import('./build/build_source_runtime.mjs');
    const built = await buildSourceRuntimeBundle({ repoDir: getRepoDir(rootDir, env),
      stackBaseDir:autostart.baseDir, component: 'daemon', env, preparation: pendingSourceStart, signal:pendingSourceStart?.signal,
      reuseSelected: env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD === '1', sourceCapturedAfter });
    localCli = await resolveCliRuntimeLaunchSpec({ sourceRuntimeLaunch: built });
    localSourceIdentity = { selected: built.identity, loaded: null };
    env = applyCliRuntimeLaunchProvenanceEnv({ env, cliLaunchSpec: localCli });
  }
  if (sourceSnapshot && localCli) {
    await stopLocalDaemon({ cliBin: join(localCli.cliDir, 'bin/happier.mjs'),
      cliEntrypoint: localCli.entrypoint, cliNodeEntrypoint: localCli.nodeEntrypoint,
      cliCommand: localCli.command, cliCommandArgs: localCli.args,
      cliHomeDir, internalServerUrl: `http://127.0.0.1:${serverPort}`,
      publicServerUrl: urls.publicServerUrl, runtimeStatePath: context.runtimeStatePath,
      env, stackName: context.stackName, cliIdentity: 'default' });
  }
  const publishRuntimeStart = () => recordStackRuntimeStart(context.runtimeStatePath, { stackName: context.stackName,
    script: 'run.mjs', ephemeral: context.ephemeral, ownerPid: process.pid, ports: { server: serverPort },
    runtimeMode: sourceSnapshot ? 'source-snapshot' : 'controlled',
    serverConnection: null,
    runtimeSnapshotId: null, serveUi: sourceSnapshot ? sourceUi === 'export' : !flags.has('--no-ui'),
    sourceUi: sourceUi === 'auto' ? 'borrowed' : sourceUi,
    sourceUiLaunch: null,
    sourceRuntimeIdentities: sourceSnapshot ? localSourceIdentity ? { daemon: localSourceIdentity } : {} : null,
    sourceRuntimeLaunch: sourceSnapshot && localCli ? { entrypoint: localCli.entrypoint, cliDir: localCli.cliDir, env: localCli.env } : null,
    placement: { server: placement.target.name, daemon: daemonPlacement,
      expo: (!sourceSnapshot || sourceUi === 'borrowed') && env.HAPPIER_STACK_EXPO_SOURCE_STACK ? 'borrowed' : 'disabled' } }, { continueOwner: true });
  const started = pendingSourceStart
    ? await pendingSourceStart.publishPreparation(publishRuntimeStart) : await publishRuntimeStart();
  const ownerDeathWatchdog = spawnStackOwnerDeathWatchdog({ rootDir, stackName: context.stackName, baseDir: autostart.baseDir,
    envPath: context.envPath, runtimeStatePath: context.runtimeStatePath, ownerPid: process.pid, ownerStartedAt: started.startedAt, env });
  const relayAbort = new AbortController();
  let controller;
  let daemonAutostarter;
  let daemonReconciler;
  let shuttingDown = false;
  const internalServerUrl = `http://127.0.0.1:${serverPort}`;
  let resolveStop;
  const stopRequested = new Promise(resolve => { resolveStop = resolve; });
  const onSignal = () => { shuttingDown = true; relayAbort.abort(); resolveStop(); };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);
  try {
    const relayStartup = await createStackRelayStartup({ repoDir: getRepoDir(rootDir, env), env,
      runtimeStatePath: context.runtimeStatePath, signal: pendingSourceStart
        ? AbortSignal.any([relayAbort.signal, pendingSourceStart.signal]) : relayAbort.signal,
      serverTarget: placement.target, stackBaseDir: placement.authority.producerStackBaseDir });
    env = relayStartup.env;
    controller = await startStackDevTargets({ stackName: context.stackName, stackBaseDir: autostart.baseDir,
      syncStackBaseDir: placement.authority.producerStackBaseDir,
      sourceDir: getRepoDir(rootDir, env), localServerPort: serverPort,
      publicServerUrl: urls.publicServerUrl, canonicalServerUrl: urls.canonicalServerUrl,
      runtimeSnapshot, runtimeTarget: placement.runtimeTarget,
      sourceSnapshot,
      sourceStartRequestId: pendingSourceStart?.requestId,
      sourceCapturedAfter,
      ...(sourceSnapshot ? { sourceUi } : {}),
      borrowedExpoProducerStackName,
      activeServerId: resolveStackActiveServerId({ env, stackName: context.stackName }), credentialPath, cliHomeDir,
      remoteServerRuntimeConfig: resolveRemoteServerRuntimeConfig({ serverComponentName, env }),
      targetPlans, syncTargets: placement.syncTargets,
      onServerDataAuthority: async ({ targetName, dataObserved }) => persistControlledServerPlacement({ stackName: context.stackName,
        sourceDir: getRepoDir(rootDir, env), targetName, dataObserved, env }),
      onTargetStateChange: async ({ name, ...state }) => {
        await recordStackRuntimeUpdate(context.runtimeStatePath, {
          remoteTargets: { [name]: state },
          ...(sourceSnapshot && state.sourceRuntimeIdentities ? { sourceRuntimeIdentities: state.sourceRuntimeIdentities } : {}),
          ...(sourceSnapshot && state.services?.server && state.sourceUi
            ? { sourceUi: sourceUi === 'auto' ? state.sourceUi : sourceUi, serveUi: state.sourceUi === 'export', sourceUiLaunch: state.sourceUiLaunch ?? null } : {}),
          ...(state.services?.server && state.runtimeSnapshotId ? { runtimeSnapshotId: state.runtimeSnapshotId } : {}),
        });
        // Remote dispatch returns before health readiness. Retire this
        // controller's request from existing server readiness/failure facts.
        // Auth-deferred daemon autostart is not a pending source start.
        if (state.services?.server && (
          (state.serviceStatus?.server ?? state.status) === 'running'
          || ['failed', 'degraded', 'stopped'].includes(state.status)
        )) {
          await pendingSourceStart?.dispose();
        }
      }, env,
    });
    if (!controller.isSuperseded) relayStartup.prepare();
    if (localCli && !controller.isSuperseded) {
      const daemonOptions = { cliBin: join(localCli.cliDir, 'bin/happier.mjs'), cliEntrypoint: localCli.entrypoint,
        cliNodeEntrypoint: localCli.nodeEntrypoint, cliCommand: localCli.command, cliCommandArgs: localCli.args,
        cliHomeDir, internalServerUrl, publicServerUrl: urls.publicServerUrl, runtimeStatePath: context.runtimeStatePath,
        env, stackName: context.stackName, cliIdentity: 'default' };
      daemonAutostarter = createServiceDaemonAutostarter({ enabled: true, isShuttingDown: () => shuttingDown,
        isServerReady: () => isHappierServerRunning(internalServerUrl),
        getCredentialFingerprint: () => resolveStackCredentialFingerprint({ cliHomeDir, serverUrl: internalServerUrl, env }),
        isDaemonRunning: () => isDaemonRunning(cliHomeDir, { serverUrl: internalServerUrl, env }),
        startDaemon: async () => {
          await startLocalDaemonWithAuth({ ...daemonOptions,
            isShuttingDown: () => shuttingDown, ...resolveCliRuntimeLaunchProvenance(localCli) });
        }, logger: console });
      daemonAutostarter.start();
      const daemonRuntimeEnv = await getDaemonEnv({ baseEnv: env, cliHomeDir, internalServerUrl,
        publicServerUrl: urls.publicServerUrl, stackName: context.stackName, cliIdentity: 'default' });
      daemonReconciler = startOwnerDaemonLifecycleReconciler({ enabled: true,
        runtimeStatePath: context.runtimeStatePath,
        intervalMs: STACK_RUNTIME_DAEMON_MEMBERSHIP_INTERVAL_MS,
        isShuttingDown: () => shuttingDown,
        observe: () => checkDaemonStatePingAware(cliHomeDir, {
          serverUrl: internalServerUrl, env: daemonRuntimeEnv, stackName: context.stackName,
        }),
        onObservation: (daemonState) => syncStackRuntimeDaemonPidFromDaemonState({
          runtimeStatePath: context.runtimeStatePath, cliHomeDir, internalServerUrl,
          env: daemonRuntimeEnv, daemonState,
        }),
      });
    }
    console.log(`[runtime] ${context.stackName}: ${sourceSnapshot ? 'source snapshot' : runtimeSnapshot.snapshotId} on ${placement.target.name}; server ${urls.publicServerUrl}`);
    await Promise.race([stopRequested, controller.superseded]);
  } finally {
    shuttingDown = true;
    relayAbort.abort();
    // This watchdog belongs to this controller. Its owner-death sweep must not
    // retire a native runtime that explicitly superseded our source request.
    if (controller?.isSuperseded && ownerDeathWatchdog) await killProcessTree(ownerDeathWatchdog, 'SIGTERM');
    daemonAutostarter?.stop();
    daemonReconciler?.close();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
    const shutdownRequest = controller?.isSuperseded ? null : (await readStackRuntimeStateFile(context.runtimeStatePath))?.stopRequest;
    const preserveDaemonOnShutdown = controller?.isSuperseded || shutdownRequest?.preserveDaemon === true;
    const expected = controller?.isSuperseded ? null : await captureStackRuntimeStopSnapshot(context.runtimeStatePath);
    try {
      if (localCli && !preserveDaemonOnShutdown) await stopLocalDaemon({ cliBin: join(localCli.cliDir, 'bin/happier.mjs'),
        cliNodeEntrypoint: localCli.nodeEntrypoint, cliCommand: localCli.command, cliCommandArgs: localCli.args,
        cliHomeDir, internalServerUrl, runtimeStatePath: context.runtimeStatePath, env,
        stackName: context.stackName, cliIdentity: 'default' });
    } finally { await controller?.close({ preserveDaemon: preserveDaemonOnShutdown }); }
    if (expected) await finalizeStackRuntimeOwnerShutdown(context.runtimeStatePath, expected, {
      preserveDaemon: preserveDaemonOnShutdown, cleanupResults: [],
    });
  }
}

function resolveStackCredentialFingerprint({ cliHomeDir, serverUrl, env }) {
  const path = findExistingStackCredentialPath({ cliHomeDir, serverUrl, env });
  if (!path) return null;
  try {
    const stat = statSync(path);
    return `${path}:${Number(stat.mtimeMs) || 0}:${Number(stat.size) || 0}`;
  } catch { return path; }
}

main().catch((err) => {
  emitSourceReloadRefusal(err);
  if (emitSourceStartSuperseded(err)) {
    console.log('[local] pending source start superseded by a newer start for this stack');
    process.exit(0);
  }
  console.error('[local] failed:', (err instanceof Error ? err.message : String(err)).replaceAll('\n', ' ') + formatSourceReloadRefusal(err));
  process.exit(1);
});
