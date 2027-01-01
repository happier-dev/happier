import { assertStackTestLifecycleScope } from './utils/stack/test_lifecycle_scope.mjs';
import './utils/env/env.mjs';
import { emitSourceReloadRefusal, formatSourceReloadRefusal } from './runtime/shared/source_reload_refusal.mjs';
import { watchStackRunnerLogRetention } from './utils/stack/runner_log_retention.mjs';
import { parseArgs } from './utils/cli/args.mjs';
import { killProcessTree } from './utils/proc/proc.mjs';
import { spawnProc } from './utils/proc/proc.mjs';
import { getComponentDir, getDefaultAutostartPaths, getRepoDir, getRootDir } from './utils/paths/paths.mjs';
import { killPortListeners, observeTcpPortAvailability } from './utils/net/ports.mjs';
import { beginPendingSourceStart, publishSourceRestartFailure } from './runtime/shared/pending_source_start.mjs';
import { fetchHappierHealth, getServerComponentName, resolveServerReadyTimeoutMs, waitForServerReady } from './utils/server/server.mjs';
import { createStackRelayStartup } from './utils/server/infra/iroh/runtime.mjs';
import { resolveServerShutdownGraceMs } from './utils/server/shutdown_grace.mjs';
import { ensureDepsInstalled, requireDir } from './utils/proc/pm.mjs';
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { checkDaemonState, checkDaemonStatePingAware, getDaemonEnv, stopLocalDaemon } from './daemon.mjs';
import { printResult, wantsHelp, wantsJson } from './utils/cli/cli.mjs';
import { assertServerComponentDirMatches, assertServerPrismaProviderMatches } from './utils/server/validate.mjs';
import { getExpoStatePaths, isStateProcessRunning, STACK_EXPO_STATE_KINDS } from './utils/expo/expo.mjs';
import {
  captureStackRuntimeStopSnapshot,
  finalizeStackRuntimeOwnerShutdown,
  readStackRuntimeStateFile,
  recordStackRuntimeServerPids,
  recordStackRuntimeStart,
  recordStackRuntimeUpdate,
} from './utils/stack/runtime_state.mjs';
import { STACK_RUNTIME_DAEMON_MEMBERSHIP_INTERVAL_MS, syncStackRuntimeDaemonPidFromDaemonState } from './utils/stack/runtime_daemon_state.mjs';
import { startOwnerDaemonLifecycleReconciler } from './utils/dev/daemonLifecycleReconciler.mjs';
import { publishDevTargetRuntimeState } from './utils/dev/target_runtime_state.mjs';
import { resolveStackContext } from './utils/stack/context.mjs';
import { resolveServerPortFromEnv, resolveServerUrls } from './utils/server/urls.mjs';
import {
  createHappyCliReloadDescriptors,
  createHappyCliReloadExecutor,
  createHappyCliWorkspacePreparationExecutor,
  prepareDaemonAuthSeed,
  startDevDaemon,
} from './utils/dev/daemon.mjs';
import {
  createDevServerReloadDescriptors,
  createDevServerReloadExecutor,
  resolveStackOwnedServerListenPid,
  resolveStackOwnedServerRuntimePid,
  startDevServer,
} from './utils/dev/server.mjs';
import {
  decideDevStartupTopology,
  observeDevServerStartupTopology,
  reclaimDevServerStartupOrphan,
  resolveDevRefreshPolicy,
  shouldResolveAdoptedServerRuntimePid,
  shouldExitAdoptedDevRuntime,
} from './utils/dev/devStartupTopology.mjs';
import {
  createDevDependencyReload,
  followReloadNowFile,
  prepareDevComponent,
  requestInitialDevRefreshes,
  resolveDevReloadPollIntervalMs,
  startDevReloadCoordinator,
} from './utils/dev/devReloadCoordinator.mjs';
import { resolveDevPriorRuntimeServer } from './utils/dev/priorRuntimeServer.mjs';
import { prepareDevProxyStartup, resolveDevProxyStableHost, shouldEnableStackDevProxy } from './utils/dev/devProxy.mjs';
import { isDevServerRequested, resolveDevServerConnection } from './utils/dev/resolveDevServerConnection.mjs';
import { observeRuntimePortOwnedByStackDevProxy, selectLocalServerPortCandidateForStack } from './utils/server/resolve_stack_server_port.mjs';
import { createListenerOwnershipCommandScope } from './utils/server/listener_ownership.mjs';
import {
  createDirectExpoSourceAssetsReload,
  ensureDevExpoServer,
  inspectExpoMetroConfigState,
  resolveExpoDevHost,
  resolveExpoTailscaleEnabled,
} from './utils/dev/expo_dev.mjs';
import { preferStackLocalhostUrl } from './utils/paths/localhost_host.mjs';
import { openUrlInBrowser } from './utils/ui/browser.mjs';
import { waitForHttpOk } from './utils/server/server.mjs';
import { sanitizeDnsLabel } from './utils/net/dns.mjs';
import { getAccountCountForServerComponent, probeExistingAccountCountForServerComponent, resolveAutoCopyFromMainEnabled } from './utils/stack/startup.mjs';
import { maybeRunInteractiveStackAuthSetup } from './utils/auth/interactive_stack_auth.mjs';
import { getInvokedCwd, inferComponentFromCwd } from './utils/cli/cwd_scope.mjs';
import {
  daemonStartGate,
  formatDaemonAuthRequiredError,
  resolveStackDaemonStartRequested,
} from './utils/auth/daemon_gate.mjs';
import { applyBindModeToEnv, resolveBindModeFromArgs } from './utils/net/bind_mode.mjs';
import { cmd, sectionTitle } from './utils/ui/layout.mjs';
import { renderTerminalUsageInstructions } from './utils/stack/terminal_usage_instructions.mjs';
import { resolveStackActiveServerId } from './utils/auth/stable_scope_id.mjs';
import { cyan, dim, green } from './utils/ui/ansi.mjs';
import { isSandboxed } from './utils/env/sandbox.mjs';
import { installExitCleanup } from './utils/proc/exit_cleanup.mjs';
import { expandHome } from './utils/paths/canonical_home.mjs';
import { buildConfigureServerLinks } from '@happier-dev/cli-common/links';
import { spawnStackOwnerDeathWatchdog } from './utils/stack/owner_death_watchdog.mjs';
import { completeInterruptedStackStopBeforeStart } from './utils/stack/stop.mjs';
import { resolveTauriPaneInvocation } from './utils/tui/tauri_mode.mjs';
import { resolveReactNativeDevtoolsUrl } from './utils/dev/react_native_devtools.mjs';
import { loadDevTargetsConfig, resolveDevTargetExecutionPolicy } from './utils/dev_targets/config.mjs';
import { openPinnedExpoForward, parsePinnedExpoForward, retiredExpoForwardPatch } from './utils/dev_targets/pinned_expo_forward.mjs';
import { publishExpoPlacementControl } from './utils/dev/expo_placement_control.mjs';
import { runDevTargetsDoctor } from './utils/dev_targets/doctor.mjs';
import {
  resolveDevTargetServicePlans,
  resolveServicePlansAfterTargetPreflight,
} from './utils/dev_targets/service_placement.mjs';
import { resolveRemoteServerRuntimeConfig } from './utils/dev_targets/remote_commands.mjs';
import { createSourceRuntimeProducerReload } from './utils/dev_targets/source_runtime_producer.mjs';
import { resolveEffectiveDbProvider } from './utils/server/effective_db_provider.mjs';
import {
  planRequiresRemoteCliWorkspacePreparation,
  resolvePreservedDaemonTargetPlans,
  startStackDevTargetsInBackground,
} from './utils/dev_targets/supervisor.mjs';
import { findExistingStackCredentialPath } from './utils/auth/credentials_paths.mjs';
import { selectExpoDevMetroPort } from './utils/expo/metro_ports.mjs';
import {
  hasExplicitMobileReachableHost,
  resolveMobileReachableServerUrl,
} from './utils/server/mobile_api_url.mjs';
import { hasExplicitStackRuntimeModeArg, isCommittedSourceMode, resolveStackRuntimeMode } from './runtime/shared/runtime_mode.mjs';
import { isDirectSourceRuntimeMode, resolveDirectSourceRuntimeLaunch } from './runtime/launch/directSourceRuntime.mjs';
import { describeWayBack, prepareCommittedStackWorktree, publishAnsweringHomeRevision, readCommittedHead, startCommittedStackFollower } from './runtime/launch/committed_head_follower.mjs';
import { formatSourceCaptureIdentity } from './runtime/shared/source_bundle_record.mjs';
import { isBorrowedExpoConsumer, projectBorrowedExpoWebappEnv } from './runtime/shared/borrowed_expo.mjs';

 /**
  * Dev mode stack:
 * - happier-server-light
 * - happier-cli daemon
 * - Expo web dev server (watch/reload)
 */

async function main() {
  watchStackRunnerLogRetention({ logPath: process.env.HAPPIER_STACK_RUNNER_LOG_PATH });
  delete process.env.HAPPIER_STACK_RUNNER_LOG_PATH;
  const argv = process.argv.slice(2);
  const { flags, kv } = parseArgs(argv);
  if (flags.has('--server-cpu-prof')) process.env.HAPPIER_STACK_SERVER_CPU_PROF = '1';
  const json = wantsJson(argv, { flags });
  if (hasExplicitStackRuntimeModeArg(argv)) {
    throw new Error('[dev] hstack dev does not support runtime mode flags. Use hstack start for runtime snapshots.');
  }
  const persistedRuntimeMode = resolveStackRuntimeMode({ argv: [], env: process.env }).mode;
  if (persistedRuntimeMode === 'require' || persistedRuntimeMode === 'source-snapshot') {
    throw new Error(
      `[dev] this is a controlled runtime stack (HAPPIER_STACK_RUNTIME_MODE=${persistedRuntimeMode}). `
      + 'Use hstack start or a runtime TUI, then restart explicitly when you want to load the selected snapshot.',
    );
  }
  if (wantsHelp(argv, { flags })) {
    printResult({
      json,
	      data: {
		        flags: [
		          '--server=happier-server|happier-server-light',
		          '--server-flavor=light|full',
              '--server-url=http(s)://host[:port]',
              '--server-public-url=http(s)://host[:port]',
              '--server-cpu-prof',
              '--no-server',
		          '--no-ui',
		          '--no-daemon',
          '--no-dev-targets',
          '--restart',
          '--watch',
          '--no-watch',
          '--no-proxy',
          '--no-browser',
          '--mobile',
          '--rn-devtools',
          '--react-native-devtools',
          '--tauri',
          '--expo-tailscale',
          '--expo-from=TARGET/STACK',
          '--expo-revision=SHA',
          '--bind=loopback|lan',
          '--loopback',
          '--lan',
        ],
        json: true,
      },
		      text: [
		        '[dev] usage:',
		        '  hstack dev [--server=happier-server|happier-server-light] [--server-flavor=light|full] [--server-url=<http(s)://...>] [--server-public-url=<http(s)://...>] [--no-server] [--restart] [--json]',
	        '  hstack dev --watch         # rebuild/restart happier-cli daemon on file changes (TTY default)',
	        '  hstack dev --no-watch      # disable watch mode (always disabled in non-interactive mode)',
          '  hstack dev --no-dev-targets # skip configured Mutagen-backed remote daemons for this run',
	        '  hstack dev --no-proxy      # bind the dev server directly instead of using the stable-port proxy',
	        '  hstack dev --no-browser    # do not open the UI in your browser automatically',
	        '  hstack dev --mobile        # also start Expo dev-client Metro for mobile',
	        '  hstack dev --rn-devtools   # open React Native DevTools (Metro debugger UI) in your browser',
	        '  hstack dev --tauri         # start the desktop Tauri shell against this stack',
          '  hstack dev --expo-from=TARGET/STACK --expo-revision=SHA # forward a running exact web producer',
	        '  hstack dev --expo-tailscale # forward Expo to Tailscale interface for remote access',
	        '  hstack dev --bind=loopback  # prefer localhost-only URLs (not reachable from phones)',
	        '  hstack dev --no-server --server-url=https://api.example.com',
	        '  note: --json prints the resolved config (dry-run) and exits.',
        '',
        'note:',
        '  If run from inside a repo checkout/worktree, that checkout is used for this run (without requiring `hstack wt use`).',
        '',
        'env:',
        '  HAPPIER_STACK_DEV_PROXY=0       # disable the default-on stack-owned dev proxy',
        '  HAPPIER_STACK_EXPO_TAILSCALE=1   # enable Expo Tailscale forwarding via env var',
        '  HAPPIER_STACK_EXPO_MAX_OLD_SPACE_SIZE_MB=8192  # default: 8192 (8GB) heap for the Expo/Metro Node process',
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

  // Outside sandbox mode we allow a convenience: if you run `hstack dev` from inside a repo checkout/worktree,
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

  // Convenience alias: allow `--server-flavor=light|full` for parity with `stack pr` and `tools setup-pr`.
  // `--server=...` always wins when both are specified.

	  const serverComponentName = getServerComponentName({ kv });
	  if (serverComponentName === 'both') {
	    throw new Error(`[local] --server=both is not supported for dev (pick one: happier-server-light or happier-server)`);
	  }

  const startTauri = flags.has('--tauri') || flags.has('--with-tauri');
  const startUi = !flags.has('--no-ui');
  const requestedStartDaemon = resolveStackDaemonStartRequested({
    env: process.env,
    noDaemon: flags.has('--no-daemon'),
  });
  const openReactNativeDevtools = flags.has('--rn-devtools') || flags.has('--react-native-devtools');
  const noBrowser = startTauri || flags.has('--no-browser') || (process.env.HAPPIER_STACK_NO_BROWSER ?? '').toString().trim() === '1';
  const expoTailscale = flags.has('--expo-tailscale') || resolveExpoTailscaleEnabled({ env: process.env });
  const startMobile = flags.has('--mobile') || flags.has('--with-mobile') || expoTailscale;

  if (startTauri && !startUi) {
    throw new Error('[local] --tauri requires the ui');
  }

	  const serverDir = getComponentDir(rootDir, serverComponentName);
	  const uiDir = getComponentDir(rootDir, 'happier-ui');
	  const cliDir = getComponentDir(rootDir, 'happier-cli');

	  const cliBin = join(cliDir, 'bin', 'happier.mjs');
  const autostart = getDefaultAutostartPaths();
  if (!json) assertStackTestLifecycleScope(process.env, { baseDir: autostart.baseDir });
  let baseEnv = { ...process.env };
  baseEnv.HAPPIER_STACK_DEV_AUTO_REFRESH_DEPS = '1';
  const repoDir = getRepoDir(rootDir, baseEnv);
  const parentServerRestartPreflightAlreadyDone = String(
    baseEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE ?? '',
  ).trim() === '1';
  delete baseEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE;
  const preparedRestart = JSON.parse(baseEnv.HAPPIER_STACK_DEV_PREPARED_RESTART ?? 'null');
  delete baseEnv.HAPPIER_STACK_DEV_PREPARED_RESTART;
  delete process.env.HAPPIER_STACK_DEV_PREPARED_RESTART;
  const stackCtx = resolveStackContext({ env: baseEnv, autostart });
  const { stackMode, runtimeStatePath, stackName, envPath, ephemeral } = stackCtx;
  const borrowedExpoProducerStackName = String(baseEnv.HAPPIER_STACK_EXPO_SOURCE_STACK ?? '').trim();
  const borrowedExpo = isBorrowedExpoConsumer({
    consumerStackName: stackName,
    producerStackName: borrowedExpoProducerStackName,
  });
  if (borrowedExpo) {
    baseEnv = await projectBorrowedExpoWebappEnv({
      rootDir,
      consumerStackName: stackName,
      producerStackName: borrowedExpoProducerStackName,
      env: baseEnv,
    });
  }
  const pinnedExpoSelection = kv.has('--expo-from') || kv.has('--expo-revision')
    ? parsePinnedExpoForward(kv.get('--expo-from'), kv.get('--expo-revision')) : null;
  if (pinnedExpoSelection && (!stackMode || borrowedExpo || !startUi || startMobile || startTauri)) {
    throw new Error('[expo] an exact producer forward requires a named web-only dev Stack that owns its UI route');
  }
  const pinnedRevision = baseEnv.HAPPIER_STACK_EXPO_PINNED_REVISION;
  const startOwnedExpo = Boolean((startUi || startMobile) && !borrowedExpo && !pinnedExpoSelection);
  const devTargetsEnabled = !flags.has('--no-dev-targets');
  const loadedDevTargets = await loadDevTargetsConfig({ stackName, env: baseEnv, allowMissing: true });
  if (!json && stackMode && runtimeStatePath) {
    await completeInterruptedStackStopBeforeStart({
      rootDir,
      stackName,
      baseDir: autostart.baseDir,
      env: baseEnv,
      json,
    });
  }

  const serverPort = isDevServerRequested({ flags, kv })
    ? await selectLocalServerPortCandidateForStack({
        env: baseEnv,
        stackMode,
        stackName,
        runtimeStatePath,
        defaultPort: 3005,
      })
    : null;
  // IMPORTANT:
  // - Only the main stack should ever auto-enable (or prefer) Tailscale Serve by default.
  // - Non-main stacks should default to localhost URLs unless the user explicitly configured a public URL
  //   OR Tailscale Serve is already configured for this stack's internal URL (status matches).
  const allowEnableTailscale =
    !stackMode ||
    stackName === 'main' ||
    (baseEnv.HAPPIER_STACK_TAILSCALE_SERVE ?? '0').toString().trim() === '1';
  const resolvedUrls = serverPort == null
    ? null
    : await resolveServerUrls({ env: baseEnv, serverPort, allowEnable: allowEnableTailscale });
  const serverConnection = resolveDevServerConnection({
    flags,
    kv,
    env: baseEnv,
    resolvedLocalUrls: resolvedUrls,
    requireMobileReachability: startMobile,
  });
  const requestedStartServer = serverConnection.startServer;
  const localInternalServerUrl = resolvedUrls?.internalServerUrl;
  const internalServerUrl = serverConnection.internalServerUrl;
  let publicServerUrl = serverConnection.publicServerUrl;
  // The public ingress origin is resolved per start (Tailscale/relay/LAN) and every UI client uses it.
  // The server's signed auth audience uses the stack-owned canonical origin instead, so a changed
  // ingress can never rotate it.
  const canonicalServerUrl = resolvedUrls?.canonicalServerUrl;
  const uiApiUrl = serverConnection.uiApiUrl;
  const serverConnectionSource = serverConnection.source;
  const restart = flags.has('--restart');
  const cliHomeDir = process.env.HAPPIER_STACK_CLI_HOME_DIR?.trim()
    ? expandHome(process.env.HAPPIER_STACK_CLI_HOME_DIR.trim())
    : join(autostart.baseDir, 'cli');

  const executionPolicy = resolveDevTargetExecutionPolicy(loadedDevTargets.config, {
    targetsEnabled: devTargetsEnabled,
    serverRequested: requestedStartServer,
  });
  const devTargets = devTargetsEnabled ? loadedDevTargets.config.targets : [];
  const configuredServicePlans = resolveDevTargetServicePlans({
    targets: devTargets,
    policy: executionPolicy,
    requested: {
      server: requestedStartServer,
      expo: startOwnedExpo,
      daemon: requestedStartDaemon,
    },
  });
  if (
    configuredServicePlans.targets.some((plan) => Object.values(plan.services).some(Boolean))
    && !requestedStartServer
  ) {
    throw new Error(
      '[dev-targets] remote runtime placement cannot currently consume an external --server-url; '
        + 'set runtime placement to local or use --no-dev-targets for this run',
    );
  }
  let remoteServerRuntimeConfig = configuredServicePlans.targets.some((plan) => plan.services.server)
    ? resolveRemoteServerRuntimeConfig({ serverComponentName, env: baseEnv })
    : null;
  let servicePlans = configuredServicePlans;
  const exclusiveTargetPlans = configuredServicePlans.targets.filter((plan) => (
    Object.entries(plan.services).some(([service, enabled]) => enabled && !configuredServicePlans.local[service])
  ));
  if (!json && exclusiveTargetPlans.length > 0) {
    const diagnosis = await runDevTargetsDoctor({
      targets: exclusiveTargetPlans.map((plan) => plan.target),
      env: baseEnv,
    });
    const reachable = new Set(diagnosis.targets.filter((target) => target.ok).map((target) => target.name));
    const preflightPlans = resolveServicePlansAfterTargetPreflight({
      configured: configuredServicePlans,
      mutagenAvailable: diagnosis.mutagen.ok,
      reachableTargets: reachable,
    });
    for (const fallback of preflightPlans.fallbacks) {
      console.warn(
        `[dev-targets] ${fallback.target} is unreachable during placement preflight; `
          + `using sticky local fallback for ${fallback.services.join(', ')}`,
      );
    }
    servicePlans = {
      local: preflightPlans.local,
      targets: preflightPlans.targets,
    };
  }
  if (devTargetsEnabled) {
    servicePlans = { ...servicePlans, targets: resolvePreservedDaemonTargetPlans({
      targetPlans: servicePlans.targets, targets: devTargets,
      runtimeState: !json && stackMode && !requestedStartDaemon ? await readStackRuntimeStateFile(runtimeStatePath) : null,
      daemonRequested: requestedStartDaemon,
    }) };
  }
  const startServer = servicePlans.local.server;
  const restoringSourceSelection = baseEnv.HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK === '1';
  const startDaemon = servicePlans.local.daemon && !(restoringSourceSelection &&
    await (await import('./runtime/shared/source_selection_rollback.mjs')).isSourceSelectionRollbackComponentAbsent({
      stackBaseDir: autostart.baseDir, component: 'daemon',
    }));
  const startExpo = servicePlans.local.expo;
  const localDaemonWaitsForRemoteServer = servicePlans.targets.some((plan) => plan.services.server);

  if (json) {
    printResult({
      json,
      data: {
        mode: 'dev',
        serverComponentName,
        serverDir,
        uiDir,
        cliDir,
        serverPort,
        internalServerUrl,
        publicServerUrl,
        startServer,
        serverConnectionSource,
        startUi,
        startMobile,
        startOwnedExpo,
        expoOwnership: borrowedExpo ? 'borrowed' : 'owned',
        startTauri,
        startDaemon,
        devTargets,
        executionPolicy,
        servicePlans,
        openReactNativeDevtools,
        cliHomeDir,
      },
    });
    return;
  }

  const committedWorktree = stackMode && isCommittedSourceMode(baseEnv)
    ? await prepareCommittedStackWorktree({ worktreeDir: repoDir, env: baseEnv })
    : null;
  const children = [];
  let devTargetsController = null;
  let shuttingDown = false;
  let shutdown = null;
  let pendingShutdownSignal = null;
  const startupAbort = new AbortController();
  let shutdownDispatchStarted = false;
  const dispatchShutdown = (signal) => {
    if (shutdownDispatchStarted) return;
    if (!shutdown) {
      pendingShutdownSignal = signal;
      startupAbort.abort();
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
  installExitCleanup({ label: 'local', children });

  const servingRevision = committedWorktree
    ? await (await import('./runtime/launch/committed_head_follower.mjs')).resolveCommittedServingRevision({ repoDir, stackName })
      .catch(error => {
        if (!restoringSourceSelection) throw error;
        console.error(`[local] the restored version runs without following its ref: ${error.message}`);
        return null;
      })
    : null;
  // Read before the incumbent is ready: the record goes away then.
  const fallback = servingRevision && restoringSourceSelection
    ? await (await import('./runtime/shared/source_selection_rollback.mjs')).readSourceSelectionRollbackFailure({ stackBaseDir: autostart.baseDir })
      ?? { message: 'the replacement did not start' }
    : null;

  // Watch mode (interactive only by default): rebuild happier-cli and restart daemon when code changes.
  const { watchEnabled, followCommittedRuntime, refreshLocalRuntime } = resolveDevRefreshPolicy({
    committed: Boolean(committedWorktree),
    restoringSourceSelection,
    followsServingRef: Boolean(servingRevision),
    watchRequested: flags.has('--watch'),
    noWatchRequested: flags.has('--no-watch'),
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  });
  const watchers = [];

  const serverHealthObservation = startServer
    ? await fetchHappierHealth(localInternalServerUrl)
    : null;
  const serverAlreadyRunning = serverHealthObservation?.ok === true;
  let serverRuntimeProxyAlreadyOwned = false;
  let serverTopology = 'absent';
  let serverTopologyObservation = null;
  if (startServer) {
    const topologyScope = createListenerOwnershipCommandScope();
    serverTopologyObservation = await observeDevServerStartupTopology({
      serverRequested: true, stackMode, serverPort, serverHealthObservation,
      ownershipArgs: { env: baseEnv, port: serverPort, stackName, runtimeStatePath, listenerObservationScope: topologyScope },
    }, {
      observeTcpPortAvailabilityImpl: observeTcpPortAvailability,
      observeRuntimePortOwnedByStackDevProxyImpl: observeRuntimePortOwnedByStackDevProxy,
      resolveStackOwnedServerListenPidImpl: () => resolveStackOwnedServerListenPid(
        { serverPort, stackName, envPath }, { observationScope: topologyScope },
      ),
    });
    serverTopology = serverTopologyObservation.topology;
    serverRuntimeProxyAlreadyOwned = serverTopologyObservation.proxyOwned;
  }
  const daemonAlreadyRunning = startDaemon
    ? ['running', 'starting'].includes((await checkDaemonStatePingAware(cliHomeDir, { serverUrl: internalServerUrl, env: baseEnv })).status)
    : false;

  // Expo dev server state (worktree-scoped): single Expo process per stack/worktree.
  const reportStartupFailure = (component, error) => {
    emitSourceReloadRefusal(error, baseEnv);
    console.error(`[local] ${component} startup failed; keeping other components running. `
      + (error instanceof Error ? error.message : String(error)).replaceAll('\n', ' ') + formatSourceReloadRefusal(error, baseEnv));
    return { ok: false, skipped: true, reason: 'startup_failed' };
  };
  // Admit dependencies before observing an incumbent's Metro inputs. The
  // no-watch adopted-runtime decision must also see any initial refresh.
  if (!preparedRestart && (!pinnedExpoSelection || startServer || startDaemon)) {
    await ensureDepsInstalled(repoDir, 'development stack', {
      env: baseEnv, prepareComponentOutputs: false,
    }).catch(error => reportStartupFailure('dependencies', error));
  }

  const expoPaths = getExpoStatePaths({
    baseDir: autostart.baseDir,
    kind: STACK_EXPO_STATE_KINDS.dev,
    projectDir: uiDir,
    stateFileName: 'expo.state.json',
  });
  const expoRunning = startExpo ? await isStateProcessRunning(expoPaths.statePath) : { running: false, state: null };
  let expoAlreadyRunning = Boolean(expoRunning.running);
  if (expoAlreadyRunning) {
    try {
      const metroConfig = await inspectExpoMetroConfigState({ projectDir: uiDir, state: expoRunning.state, env: baseEnv });
      expoAlreadyRunning = metroConfig.current && !pinnedRevision;
    } catch {
      // Config inspection must not make an otherwise available Stack fail closed.
    }
  }
  const startupDecision = decideDevStartupTopology({
    serverRequested: startServer,
    serverTopology,
    serverTopologyReason: serverTopologyObservation?.reason,
    serverTopologyFailure: serverTopologyObservation?.failure,
    daemonRequested: startDaemon,
    daemonRunning: daemonAlreadyRunning,
    expoRequested: startExpo,
    expoRunning: expoAlreadyRunning,
    restart,
  });
  await reclaimDevServerStartupOrphan({
    topologyObservation: serverTopologyObservation, serverPort, stackName, envPath, env: baseEnv,
  });
  // Direct mode serves the checkout itself; a retained bundle would serve older code first.
  const priorRuntimeServer = startServer && startupDecision.startServer && !isDirectSourceRuntimeMode(baseEnv)
    ? await resolveDevPriorRuntimeServer({
        stackBaseDir: autostart.baseDir,
        serverComponentName,
      })
    : { admitted: false, reason: 'not_requested', detail: null };

  if (shouldExitAdoptedDevRuntime({
    serviceTargetCount: servicePlans.targets.length + Number(Boolean(pinnedExpoSelection)),
    restart,
    watchEnabled,
    serverRequested: startServer,
    adoptedServer: startupDecision.adoptedServer,
    daemonRequested: startDaemon,
    daemonRunning: daemonAlreadyRunning,
    expoRequested: startExpo,
    expoRunning: expoAlreadyRunning,
  })) {
    console.log(
      `${green('✓')} dev: already running ${dim('(')}` +
        `${dim('server=')}${cyan(internalServerUrl)}${startServer ? '' : dim(' (external)')}` +
        `${startDaemon ? ` ${dim('daemon=')}${daemonAlreadyRunning ? green('running') : dim('stopped')}` : ''}` +
        `${startUi ? ` ${dim('ui=')}${expoAlreadyRunning ? green('running') : dim('stopped')}` : ''}` +
        `${startMobile ? ` ${dim('mobile=')}${expoAlreadyRunning ? green('running') : dim('stopped')}` : ''}` +
        `${dim(')')}`
    );
    return;
  }

  const remoteExpoPlan = servicePlans.targets.find((plan) => plan.services.expo) ?? null;
  const configuredRemoteExpoPort = Number(baseEnv.HAPPIER_STACK_EXPO_DEV_PORT);
  const initialRemoteExpoProjection = remoteExpoPlan
    && Number.isInteger(configuredRemoteExpoPort)
    && configuredRemoteExpoPort > 0
    ? {
        port: configuredRemoteExpoPort,
        webPort: startUi ? configuredRemoteExpoPort : null,
        mobilePort: startMobile ? configuredRemoteExpoPort : null,
        webEnabled: startUi,
        devClientEnabled: startMobile,
        host: resolveExpoDevHost({ env: baseEnv }),
        remoteTarget: remoteExpoPlan.target.name,
      }
    : null;

  if (stackMode && runtimeStatePath) {
    const startedRuntime = await recordStackRuntimeStart(runtimeStatePath, {
      stackName,
      script: 'dev.mjs',
      ephemeral,
      ownerPid: process.pid,
      ports: { server: requestedStartServer ? serverPort : null },
      serverConnection: requestedStartServer ? null : { internalServerUrl, publicServerUrl },
      placement: {
        expo: startExpo ? 'local' : remoteExpoPlan?.target.name ?? 'disabled',
        daemon: startDaemon ? 'local' : servicePlans.targets.find(plan => plan.services.daemon)?.target.name ?? 'disabled',
      },
      ...((remoteExpoPlan || pinnedExpoSelection) ? { expo: initialRemoteExpoProjection } : {}),
      expoControlSocket: null,
      runtimeSnapshotId: null,
      serveUi: null,
    }, { continueOwner: true });
    spawnStackOwnerDeathWatchdog({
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

  // One persistent host relay, not a child of this stack's teardown lifecycle.
  const relayServerTarget = servicePlans.targets.find(plan => plan.services.server)?.target;
  const relayStartup = await createStackRelayStartup({ repoDir, env: baseEnv, runtimeStatePath,
    signal: startupAbort.signal, serverTarget: relayServerTarget,
    stackBaseDir: loadedDevTargets.path ? dirname(loadedDevTargets.path) : autostart.baseDir });
  baseEnv = relayStartup.env;
  if (remoteServerRuntimeConfig) remoteServerRuntimeConfig = resolveRemoteServerRuntimeConfig({ serverComponentName, env: baseEnv });

  // Start server (only if not already healthy)
  // NOTE: In stack mode we avoid killing arbitrary port listeners (fail-closed instead).
  if (startServer && (!serverAlreadyRunning || restart) && !stackMode) {
    await killPortListeners(serverPort, { label: 'server' });
  }

  const devProxyEnabled = shouldEnableStackDevProxy({ startServer, flags, env: baseEnv });
  let proxyPlan = {
    mode: 'direct',
    stablePort: serverPort,
    backendPort: serverPort,
    proxyController: null,
    fallbackReason: null,
  };
  if (startServer && devProxyEnabled && startupDecision.startServer) {
    const stableHost = resolveDevProxyStableHost({ env: baseEnv });
    proxyPlan = await prepareDevProxyStartup({
      enabled: true,
      stablePort: serverPort,
      stableHost,
      targetHost: '127.0.0.1',
      label: `${stackName ?? 'stack'}-server-proxy`,
      logger: console,
      env: baseEnv,
    });
  }
  const serverBindPort = proxyPlan.backendPort;
  const serverBackendInternalUrl = `http://127.0.0.1:${serverBindPort}`;
  const wantsAuthFlow =
    (baseEnv.HAPPIER_STACK_AUTH_FLOW ?? '').toString().trim() === '1' ||
    (baseEnv.HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH ?? '').toString().trim() === '1';

  // Expo can serve the configured API origin from its retained source inventory
  // before the source server proves a replacement is buildable. Keep that
  // independently available boundary ahead of server and daemon source work.
  let expoResEarly = null;
  let expoWorkspacePrepared = preparedRestart?.expo === true;
  const ensureExpoAvailable = async () => {
    if (expoResEarly) return expoResEarly;
    const workspacePrepared = expoWorkspacePrepared;
    expoWorkspacePrepared = false;
    await requireDir('happier-ui', uiDir);
    expoResEarly = await prepareDevComponent({
      enabled: watchEnabled,
      target: 'expo',
      descriptors: watchEnabled ? [
        ...createHappyCliReloadDescriptors({ cliDir }),
        {
          id: 'expo:ui',
          target: 'expo',
          paths: [
            'sources', 'scripts', 'tools', 'patches', 'package.json',
            'metro.config.js', 'babel.config.js', 'tsconfig.json',
          ].map((input) => join(uiDir, input)).filter((input) => existsSync(input)),
        },
      ] : [],
      signal: startupAbort.signal,
      pollIntervalMs: resolveDevReloadPollIntervalMs(baseEnv),
      prepare: () => ensureDevExpoServer({
        startUi,
        startMobile,
        uiDir,
        autostart,
        baseEnv,
        apiServerUrl: uiApiUrl,
        restart,
        stackMode,
        runtimeStatePath,
        stackName,
        envPath,
        children,
        workspacePrepared,
        ...(wantsAuthFlow && startUi
          ? { spawnOptions: { stdio: ['ignore', 'ignore', 'ignore'] } }
          : {}),
        expoTailscale,
        isShuttingDown: () => shuttingDown || startupAbort.signal.aborted,
      }),
    });
    return expoResEarly;
  };
  // Dependency publication replaces Metro through its existing lifecycle owner.
  // Other source refreshes keep the serving process until an explicit restart.
  // A cold or broken component must not gate admission of another component's
  // last-green output. Retain this single Expo operation for auth and UI readers.
  let localExpoRetired = false;
  let expoTransition = Promise.resolve();
  const transitionExpo = operation => {
    const next = expoTransition.then(operation);
    expoTransition = next.catch(() => {});
    return next;
  };
  const dependencyReload = await createDevDependencyReload({
    repoDir, env: baseEnv,
    reloadExpo: startExpo ? async () => {
      await expoStartup;
      return await transitionExpo(async () => {
        if (localExpoRetired || startupAbort.signal.aborted) return;
        console.log('[local] dependency publication: replacing Expo for the current installed generation');
        // Retire the old crash supervisor before the lifecycle owner replaces its child.
        await expoResEarly?.close?.();
        expoResEarly = null;
        return await ensureExpoAvailable();
      });
    } : null,
  });
  // Installation publication is runtime maintenance, independent of optional
  // source watching. Admit it before server/daemon startup can wait on builds.
  if (dependencyReload.expo) {
    const publicationWatcher = startDevReloadCoordinator({
      descriptors: [dependencyReload.expo.descriptor],
      executors: [dependencyReload.expo.executor],
      isShuttingDown: () => shuttingDown || startupAbort.signal.aborted,
      logger: console,
    });
    if (publicationWatcher) watchers.push(publicationWatcher);
    console.log(`[local] Expo dependency publications: observing ${dependencyReload.expo.descriptor.paths[0]}`);
  }
  let pinnedExpoForward;
  const attachPinnedExpo = async (selection, retirePrevious) => {
    const forward = await openPinnedExpoForward({
      selection, targets: loadedDevTargets.config.targets, stackName,
      stackBaseDir: autostart.baseDir, env: baseEnv, signal: startupAbort.signal,
    });
    try {
      forward.signal.throwIfAborted();
      await retirePrevious?.();
      if (forward.signal.aborted) {
        await recordStackRuntimeUpdate(runtimeStatePath, retiredExpoForwardPatch);
        forward.signal.throwIfAborted();
      }
      await recordStackRuntimeUpdate(runtimeStatePath, forward.patch);
    } catch (error) {
      await forward.close().catch(cleanup => console.error(cleanup.message));
      throw error;
    }
    pinnedExpoForward = forward;
    void forward.completion.then(() => transitionExpo(async () => {
      if (pinnedExpoForward !== forward) return;
      pinnedExpoForward = null;
      await recordStackRuntimeUpdate(runtimeStatePath, retiredExpoForwardPatch);
    })).catch(error => reportStartupFailure('expo forward', error));
    return forward;
  };
  const expoStartup = (pinnedExpoSelection ? attachPinnedExpo(pinnedExpoSelection)
    : startExpo ? ensureExpoAvailable() : Promise.resolve(null)).catch(error => {
    expoResEarly = reportStartupFailure('expo', error);
    return expoResEarly;
  });

  const retireExpoPlacement = async () => {
    if (expoResEarly?.reason === 'already_running') {
      throw Object.assign(new Error('[expo] the dev supervisor did not launch the adopted Metro'),
        { code: 'EEXPONOTOWNED' });
    }
    await expoResEarly?.retire?.();
    expoResEarly = null;
    localExpoRetired = true;
    const previousForward = pinnedExpoForward;
    if (previousForward) {
      await previousForward.close();
      pinnedExpoForward = null;
    }
  };
  const expoControl = stackMode && runtimeStatePath && process.platform !== 'win32' && !remoteExpoPlan && !borrowedExpo
    && startUi && !startMobile && !startTauri
    ? await publishExpoPlacementControl({
        runtimeStatePath,
        apply: async ({ action, from, revision }) => {
          await expoStartup;
          return await transitionExpo(async () => {
            startupAbort.signal.throwIfAborted();
            if (action === 'retire') {
              await retireExpoPlacement();
              await recordStackRuntimeUpdate(runtimeStatePath, retiredExpoForwardPatch);
              return { placement: 'disabled', port: null };
            }
            if (action !== 'apply') throw new Error('[expo] expected apply or retire');
            const selection = parsePinnedExpoForward(from, revision);
            const forward = await attachPinnedExpo(selection, retireExpoPlacement);
            return { placement: selection.targetName, port: forward.port, pinnedSource: forward.patch.expo.pinnedSource };
          });
        },
      }).catch(error => { reportStartupFailure('expo placement control', error); return null; })
    : null;

  if (priorRuntimeServer.admitted) {
    console.log(
      `[local] dev: booting prior runtime snapshot ${priorRuntimeServer.snapshotId ?? '(unknown)'}; `
      + 'the source refresh will continue in the background.',
    );
  }

  let serverEnv = baseEnv;
  let serverScript = null;
  let serverProc = null;
  let serverSourceRuntimeLaunchSpec = null;
  const sourceRuntimeOptions = { repoDir, stackBaseDir: autostart.baseDir, signal: startupAbort.signal,
    ...(committedWorktree ? { committed: true } : {}),
    ...(servingRevision ? { requireRetainedRecovery: true } : {}) };
  let committedStartup;
  if (committedWorktree && !preparedRestart && (startupDecision.startServer || startupDecision.startDaemon)) {
    if (restoringSourceSelection) {
      const { readSelectedSourceRuntimeRecord } = await import('./runtime/shared/source_bundle_record.mjs');
      committedStartup = {};
      if (startupDecision.startServer) committedStartup.server = await readSelectedSourceRuntimeRecord({
        stackBaseDir: autostart.baseDir, component: 'server' });
      if (startupDecision.startDaemon) committedStartup.daemon = await readSelectedSourceRuntimeRecord({
        stackBaseDir: autostart.baseDir, component: 'daemon' });
    } else {
      const { activatePreparedSourceRuntimeSelection, probePreparedSourceRuntimeBundle } = await import('./build/build_source_runtime.mjs');
      const { prepareCommittedSourceRuntimeComponents } = await import('./build/source_revision_tree.mjs');
      const { applyServerHostDatabaseProviderEnv } = await import('./utils/server/apply_runtime_server_database_env.mjs');
      const components = [
        ...(startupDecision.startServer ? [{ component: 'server', serverComponent: serverComponentName,
          dbProvider: applyServerHostDatabaseProviderEnv({ serverComponentName, env: { ...baseEnv } }) }] : []),
        ...(startupDecision.startDaemon ? [{ component: 'daemon' }] : []),
      ];
      committedStartup = await prepareCommittedSourceRuntimeComponents({ ...sourceRuntimeOptions, components, env: baseEnv,
        ...(servingRevision ? { sourceRevision: { rev: servingRevision.rev } } : {}) });
      if (committedStartup.daemon) await probePreparedSourceRuntimeBundle({ built: committedStartup.daemon, component: 'daemon',
        repoDir, env: baseEnv, signal: startupAbort.signal });
      await activatePreparedSourceRuntimeSelection({ ...sourceRuntimeOptions, components: committedStartup });
    }
  }
  if (startServer && startupDecision.startServer) {
    ({ serverEnv, serverScript, serverProc, sourceRuntimeLaunchSpec: serverSourceRuntimeLaunchSpec } = await (async () => {
      if (!priorRuntimeServer.admitted) {
        assertServerComponentDirMatches({ rootDir, serverComponentName, serverDir });
        assertServerPrismaProviderMatches({ serverComponentName, serverDir });
        await requireDir(serverComponentName, serverDir);
      }
      const preparedSource = preparedRestart?.serverIdentity && await beginPendingSourceStart({ repoDir,
        stackBaseDir: autostart.baseDir, requestId: preparedRestart.requestId, activation: true, env: baseEnv });
      try {
        return await startDevServer({
          serverComponentName,
          serverDir,
          autostart,
          cliHomeDir,
          baseEnv: parentServerRestartPreflightAlreadyDone
            ? { ...baseEnv, HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE: '1' }
            : baseEnv,
          serverPort,
          serverBindPort,
          internalServerUrl: serverBackendInternalUrl,
          canonicalServerUrl,
          publicServerUrl,
          envPath,
          stackMode,
          runtimeStatePath,
          serverAlreadyRunning,
          restart,
          admitPriorBuildsImmediately: true,
          sourceRuntimeOptions,
          preparedSourceIdentity: preparedRestart?.serverIdentity ?? committedStartup?.server?.identity,
          preparedSourceMigrations: preparedRestart?.serverMigrations ?? (restoringSourceSelection || undefined),
          priorRuntimeServerLaunchSpec: priorRuntimeServer.admitted
            ? priorRuntimeServer.launchSpec
            : null,
          children,
          serverProxyRuntime: proxyPlan.mode === 'proxy'
            ? {
                enabled: true,
                proxyPid: proxyPlan.proxyController?.pid,
                mode: 'proxy',
              }
            : proxyPlan.mode === 'directFallback'
              ? {
                  enabled: true,
                  proxyPid: null,
                  mode: 'directFallback',
                  fallbackReason: proxyPlan.fallbackReason,
                }
              : null,
        });
      } finally {
        if (preparedSource) await preparedSource.dispose();
      }
    })());
  }
  if (!startupDecision.startServer && !localDaemonWaitsForRemoteServer) {
    await waitForServerReady(internalServerUrl, {
      env: baseEnv, cliHomeDir, signal: startupAbort.signal,
      timeoutMs: resolveServerReadyTimeoutMs({ serverComponentName, env: baseEnv }),
    });
  }
  if (!relayServerTarget) relayStartup.prepare();
  if (!startServer) {
    console.log(`${green('✓')} server: external ${cyan(internalServerUrl)}`);
  } else if (startupDecision.startServer && serverProc) {
    const sourceIdentity = serverSourceRuntimeLaunchSpec
      ? ` ${formatSourceCaptureIdentity(serverSourceRuntimeLaunchSpec.sourceCapture)}` : '';
    console.log(`${green('✓')} server: ready at ${cyan(internalServerUrl)}${sourceIdentity}`);
  } else if (!startupDecision.startServer) {
    console.log(`${green('✓')} server: already running at ${cyan(internalServerUrl)}`);
  }
  console.log(
    renderTerminalUsageInstructions({
      internalServerUrl,
      cliHomeDir,
      publicServerUrl,
      activeServerId: resolveStackActiveServerId({ env: baseEnv, stackName }),
      stackName,
    }).join('\n'),
  );

  // Reliability before daemon start:
  // - Ensure schema exists (server-light: canonical provider migration script; happier-server: migrate deploy if tables missing)
  // - Auto-seed from main only when needed (non-main + non-interactive default, and only if missing creds or 0 accounts)
  const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const accountProbeImpl = startupDecision.adoptedServer
    ? probeExistingAccountCountForServerComponent
    : getAccountCountForServerComponent;
  const accountProbe = startServer
    ? await accountProbeImpl({
        serverComponentName,
        serverDir,
        env: serverEnv,
        bestEffort: true,
      })
    : null;
  const accountCount =
    startServer && typeof accountProbe?.accountCount === 'number'
      ? accountProbe.accountCount
      : null;
  const autoSeedEnabled = resolveAutoCopyFromMainEnabled({ env: baseEnv, stackName, isInteractive });
  let preparedDaemonIdentity = preparedRestart?.daemonIdentity ?? committedStartup?.daemon?.identity;

  if (startServer) {
    await maybeRunInteractiveStackAuthSetup({
      rootDir,
      // In dev mode, guided login must target the Expo web UI origin (not the server port).
      // Mark this as an auth-flow so URL resolution fails closed if Expo isn't ready.
      env: startUi ? { ...baseEnv, HAPPIER_STACK_AUTH_FLOW: '1' } : baseEnv,
      stackName,
      cliHomeDir,
      accountCount,
      isInteractive,
      autoSeedEnabled,
      beforeLogin: async () => {
        if (!startExpo || !startUi) {
          throw new Error(
            `[local] auth: interactive login requires the web UI.\n` +
              `Re-run without --no-ui, or set HAPPIER_WEBAPP_URL to a reachable Happier UI for this stack.`
          );
        }
        const expo = await expoStartup;
        if (expo?.ok === false) throw new Error('[local] auth: Expo is unavailable for guided login');
      },
    }).catch(error => reportStartupFailure('auth', error));
    await prepareDaemonAuthSeed({
      rootDir,
      env: baseEnv,
      stackName,
      cliHomeDir,
      startDaemon: startupDecision.startDaemon,
      isInteractive,
      serverComponentName,
      serverDir,
      serverEnv,
      quiet: false,
    }).catch(error => reportStartupFailure('daemon auth seed', error));
  }

  if (startupDecision.startDaemon) {
    const gate = daemonStartGate({ env: baseEnv, cliHomeDir, serverUrl: internalServerUrl });
    if (!gate.ok) {
      // In orchestrated auth flows (setup-pr/review-pr), we intentionally keep server/UI up
      // for guided login and start daemon post-auth from the orchestrator.
      if (gate.reason === 'auth_flow_missing_credentials') {
        console.log('[local] auth flow: skipping daemon start until credentials exist');
      } else {
        const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
        if (!isInteractive) {
          reportStartupFailure('daemon', new Error(formatDaemonAuthRequiredError({ stackName, cliHomeDir, serverUrl: internalServerUrl })));
        }
      }
    } else if (localDaemonWaitsForRemoteServer && stackMode && runtimeStatePath) {
      console.log('[local] daemon: waiting for target-hosted server readiness before starting');
    } else {
      await startDevDaemon({
        startDaemon: true,
        cliBin,
        cliHomeDir,
        internalServerUrl,
        publicServerUrl,
        runtimeStatePath,
        restart,
        isShuttingDown: () => shuttingDown,
        env: baseEnv,
        stackName,
        sourceRuntimeOptions,
        preparedSourceIdentity: preparedDaemonIdentity,
      });
      preparedDaemonIdentity = undefined;
    }
  }

  if (startDaemon && stackMode && runtimeStatePath) {
    const daemonRuntimeEnv = await getDaemonEnv({
      baseEnv,
      cliHomeDir,
      internalServerUrl,
      publicServerUrl: publicServerUrl || internalServerUrl,
      stackName,
      cliIdentity: 'default',
    });
    const daemonLifecycleReconciler = startOwnerDaemonLifecycleReconciler({
      enabled: true,
      runtimeStatePath,
      isShuttingDown: () => shuttingDown,
      observe: () => checkDaemonStatePingAware(cliHomeDir, {
        serverUrl: internalServerUrl,
        env: daemonRuntimeEnv,
        stackName,
      }),
      observePresence: () => checkDaemonState(cliHomeDir, { serverUrl: internalServerUrl, env: daemonRuntimeEnv }),
      onObservationIntervalMs: STACK_RUNTIME_DAEMON_MEMBERSHIP_INTERVAL_MS,
      onObservation: (daemonState) => syncStackRuntimeDaemonPidFromDaemonState({
        runtimeStatePath,
        cliHomeDir,
        internalServerUrl,
        env: daemonRuntimeEnv,
        daemonState,
      }),
      isRecoveryEnabled: () => daemonStartGate({ env: baseEnv, cliHomeDir, serverUrl: internalServerUrl }).ok,
      isRecoveryReady: async () => {
        if (!localDaemonWaitsForRemoteServer) return true;
        const serverHealth = await fetchHappierHealth(internalServerUrl);
        return serverHealth.ready === true;
      },
      recover: async () => {
        const preparedSourceIdentity = preparedDaemonIdentity;
        preparedDaemonIdentity = undefined;
        return await startDevDaemon({
          startDaemon: true,
          cliBin,
          cliHomeDir,
          internalServerUrl,
          publicServerUrl,
          runtimeStatePath,
          restart: false,
          preserveExistingRunning: true,
          isShuttingDown: () => shuttingDown,
          env: baseEnv,
          stackName,
          sourceRuntimeOptions,
          preparedSourceIdentity,
        });
      },
    });
    if (daemonLifecycleReconciler) {
      watchers.push(daemonLifecycleReconciler);
      await daemonLifecycleReconciler.reconcileNow();
    }
  }

  if (stackMode && runtimeStatePath && !startDaemon && isDirectSourceRuntimeMode(baseEnv)) {
    // No default daemon records it, and the test computers of this Stack restart into it.
    const { launch } = resolveDirectSourceRuntimeLaunch({ repoDir, component: 'daemon' });
    await recordStackRuntimeUpdate(runtimeStatePath, { sourceRuntimeLaunch: launch });
  }

  const reloadDescriptors = [dependencyReload.descriptor];
  const reloadExecutors = [dependencyReload.executor];
  const localProducerProvider = resolveEffectiveDbProvider({ serverComponentName, env: serverEnv });
  const remoteProducerServer = remoteServerRuntimeConfig
    ?? resolveRemoteServerRuntimeConfig({ serverComponentName: 'happier-server-light' });
  // Direct mode builds nothing for other Stacks.
  const sourceProducerReload = stackMode && localProducerProvider.ok && !isDirectSourceRuntimeMode(baseEnv) ? await createSourceRuntimeProducerReload({
    repoDir, syncSourceDir: committedWorktree?.sourceRepoDir, stackBaseDir: autostart.baseDir, stackName, servicePlans: servicePlans.targets, localServicePlan: servicePlans.local,
    localComponents: committedWorktree ? [] : [{ component: 'server', serverComponent: serverComponentName,
      dbProvider: localProducerProvider.provider }, { component: 'daemon' }],
    remoteComponents: [{ component: 'server', serverComponent: remoteProducerServer.serverComponentName,
      dbProvider: remoteProducerServer.dbProvider }, { component: 'daemon' }],
    env: baseEnv, signal: startupAbort.signal,
  }) : null;
  if (sourceProducerReload) {
    reloadDescriptors.push(...sourceProducerReload.descriptors);
    reloadExecutors.push(sourceProducerReload.executor);
  }
  const daemonReloadEnabled =
    refreshLocalRuntime && startDaemon
    && daemonStartGate({ env: baseEnv, cliHomeDir, serverUrl: internalServerUrl }).ok;
  const remoteCliWorkspacePreparationEnabled = servicePlans.targets.some(
    planRequiresRemoteCliWorkspacePreparation,
  );
  const remoteWorkspacePreparationExecutor = remoteCliWorkspacePreparationEnabled
    ? createHappyCliWorkspacePreparationExecutor({
        repoRoot: repoDir,
        cliDir,
        env: baseEnv,
      })
    : null;
  const daemonRefreshEnabled = daemonReloadEnabled || remoteCliWorkspacePreparationEnabled;
  if (daemonRefreshEnabled) {
    reloadDescriptors.push(...createHappyCliReloadDescriptors({ cliDir }));
    const daemonRefreshExecutor = daemonReloadEnabled
      ? createHappyCliReloadExecutor({
        startDaemon: daemonReloadEnabled,
        cliBin,
        cliHomeDir,
        internalServerUrl,
        publicServerUrl,
        runtimeStatePath,
        isShuttingDown: () => shuttingDown,
        env: baseEnv,
        stackName,
        sourceRuntimeOptions,
        workspacePreparation: servingRevision ? null : remoteWorkspacePreparationExecutor,
      })
      : remoteWorkspacePreparationExecutor;
    reloadExecutors.push(daemonRefreshExecutor);
  }

  const serverProcRef = { current: serverProc };
  if (shouldResolveAdoptedServerRuntimePid({
    serverRequested: startServer,
    stackMode,
    runtimeStatePath,
    serverProcessPid: serverProcRef.current?.pid,
    runtimeProxyAlreadyOwned: serverRuntimeProxyAlreadyOwned,
    adoptedServer: startupDecision.adoptedServer,
  })) {
    // If the server was already running when we started dev, `startDevServer` won't spawn a new process
    // (and therefore we don't have a ChildProcess handle). For safe watch/restart we need a PID.
    const state = await readStackRuntimeStateFile(runtimeStatePath);
    const pid = await resolveStackOwnedServerRuntimePid({
      runtimeServerPid: state?.processes?.serverPid,
      serverPort,
      stackName,
      envPath,
    });
    if (Number.isFinite(pid) && pid > 1) {
      await recordStackRuntimeServerPids(runtimeStatePath, { listenerPid: Number(pid), wrapperPid: null });
      serverProcRef.current = { pid: Number(pid), exitCode: null };
    }
  }
  const serverReloadEnabled = refreshLocalRuntime && startServer
    && Boolean(serverProcRef.current?.pid);
  if (serverReloadEnabled) {
    reloadDescriptors.push(...await createDevServerReloadDescriptors({ serverDir }));
    const serverReloadExecutor = createDevServerReloadExecutor({
      enabled: true,
      stackMode,
      serverComponentName,
      serverDir,
      serverPort,
      serverBindPort,
      internalServerUrl: serverBackendInternalUrl,
      serverScript,
      serverEnv,
      cliHomeDir,
      runtimeStatePath,
      stackName,
      envPath,
      children,
      serverProcRef,
      isShuttingDown: () => shuttingDown,
      proxyController: proxyPlan.mode === 'proxy' ? proxyPlan.proxyController : null,
      sourceRuntimeOptions: sourceRuntimeOptions,
      sourceRuntimeLaunchSpec: serverSourceRuntimeLaunchSpec,
      priorRuntimeServerLaunchSpec: priorRuntimeServer.admitted
        ? priorRuntimeServer.launchSpec
        : null,
    });
    reloadExecutors.push(serverReloadExecutor);
  }
  if (startExpo && isDirectSourceRuntimeMode(baseEnv) && !watchEnabled) {
    const expoSourceAssetsReload = createDirectExpoSourceAssetsReload({
      uiDir,
      repoDir,
      stackBaseDir: autostart.baseDir,
      env: baseEnv,
      signal: startupAbort.signal,
    });
    if (expoSourceAssetsReload.descriptor.paths.length > 0) {
      reloadDescriptors.push(expoSourceAssetsReload.descriptor);
      reloadExecutors.push(expoSourceAssetsReload.executor);
    }
  }
  let servingSelection;
  let committedFollower;
  if (servingRevision && (serverReloadEnabled || daemonReloadEnabled)) {
    const { readSelectedSourceRuntimeRecord } = await import('./runtime/shared/source_bundle_record.mjs');
    const initial = {};
    for (const [component, enabled] of [['server', serverReloadEnabled], ['daemon', daemonReloadEnabled]]) {
      if (!enabled) continue;
      const selected = await readSelectedSourceRuntimeRecord({ stackBaseDir: autostart.baseDir, component });
      initial[component] = selected?.sourceCapture?.revision;
    }
    servingSelection = { descriptor: servingRevision.descriptor, initial,
      ...(restoringSourceSelection ? { refused: fallback?.revision ?? servingRevision.rev } : {}),
      onRefused: refusal => committedFollower?.tellServing(refusal),
      async onServerActivated(revision) {
        await publishAnsweringHomeRevision({ repoDir, stackName, revision });
        await committedFollower?.tellServing(null);
      } };
  }
  const reloadWatcher = startDevReloadCoordinator({
    enabled: true,
    observeChanges: watchEnabled,
    servingRevision: servingSelection,
    descriptors: reloadDescriptors,
    executors: reloadExecutors,
    debounceMs: 500,
    // Every landing changes something the shared Home runs. With 5 minutes it was away 23 times in two hours.
    gatherMs: isDirectSourceRuntimeMode(baseEnv) ? 1_200_000 : 0,
    pollIntervalMs: resolveDevReloadPollIntervalMs(baseEnv),
    isShuttingDown: () => shuttingDown,
    ...(committedWorktree ? {
      readSourceRevision: async () => ({ rev: await readCommittedHead(repoDir), overlay: [] }),
      onActiveRefresh: activeRefresh => recordStackRuntimeUpdate(runtimeStatePath, { activeRefresh }),
    } : {}),
    logger: console,
  });
  if (reloadWatcher) watchers.push(reloadWatcher);
  const initialRefreshes = requestInitialDevRefreshes({
    reloadWatcher,
    dependencyReloadEnabled: true,
    // A direct Home has just started from this checkout. Edits made meanwhile matter only when they are watched.
    serverReloadEnabled: serverReloadEnabled && !servingSelection && (watchEnabled || !isDirectSourceRuntimeMode(baseEnv)),
    daemonReloadEnabled: daemonRefreshEnabled && !(servingSelection && daemonReloadEnabled),
  });
  if (sourceProducerReload) initialRefreshes.push(reloadWatcher.requestReload('source-runtime'));
  if (committedWorktree) {
    if (servingSelection) console.log(`[local] Server and daemon selection follows the repo-dev serving ref (${servingRevision.rev.slice(0, 11)})`);
    else if (!followCommittedRuntime) console.warn('[local] committed mode: Server and daemon refresh on explicit restart');
    if (startServer) {
      // Also after a rollback: the App goes back with its Home.
      const { readSelectedSourceRuntimeRecord } = await import('./runtime/shared/source_bundle_record.mjs');
      const home = await readSelectedSourceRuntimeRecord({ stackBaseDir: autostart.baseDir, component: 'server',
        required: false, forLaunch: false });
      await publishAnsweringHomeRevision({ repoDir, stackName, revision: home?.sourceCapture?.revision });
    }
    committedFollower = await startCommittedStackFollower({ worktree: committedWorktree, stackName, runtimeStatePath, env: baseEnv,
      requestRuntimeReconcile: followCommittedRuntime ? reloadWatcher?.requestReconcile : undefined,
      isShuttingDown: () => shuttingDown });
    watchers.push(committedFollower);
    if (servingRevision) await committedFollower.tellServing(fallback
      && { loaded: servingSelection?.initial.server, head: fallback.revision ?? servingRevision.rev, error: fallback });
    if (fallback) reloadWatcher?.requestReconcile(); // the ref may have moved while the incumbent came back
  }
  // Without --watch a direct Stack takes its checkout when somebody asks, and only then.
  if (reloadWatcher && stackMode && isDirectSourceRuntimeMode(baseEnv)) {
    void Promise.allSettled(initialRefreshes).then(() => {
      if (!shuttingDown) watchers.push(followReloadNowFile({ stackBaseDir: autostart.baseDir, reloadNow: () => reloadWatcher.reloadNow() }));
    });
  } else if (!watchEnabled && !followCommittedRuntime && !servingSelection && reloadWatcher) {
    void Promise.allSettled(initialRefreshes).then(() => reloadWatcher.close());
  }

  if (startServer && watchEnabled && stackMode && serverComponentName === 'happier-server' && !serverReloadEnabled) {
    console.warn(
      `[local] watch: server restart is disabled because the running server PID is unknown.\n` +
        `[local] watch: fix: re-run with --restart so hstack can (re)spawn the server and track its PID.`
    );
  }

  let remoteExpoPort = null;
  if (remoteExpoPlan) {
    const configuredExpoPort = Number(baseEnv.HAPPIER_STACK_EXPO_DEV_PORT);
    remoteExpoPort = Number.isInteger(configuredExpoPort) && configuredExpoPort > 0
      ? configuredExpoPort
      : (await selectExpoDevMetroPort({
          env: baseEnv,
          stackMode,
          stackName,
          host: resolveExpoDevHost({ env: baseEnv }) === 'lan' ? '0.0.0.0' : '127.0.0.1',
        })).port;
  }

  let devTargetsStartOptions = null;
  if (servicePlans.targets.length > 0) {
    const credentialPath = servicePlans.targets.some((plan) => plan.services.daemon)
      ? findExistingStackCredentialPath({
          cliHomeDir,
          serverUrl: internalServerUrl,
          env: baseEnv,
        })
      : null;
    const remotePublicServerUrl = startMobile
      ? resolveMobileReachableServerUrl({
          env: baseEnv,
          serverUrl: uiApiUrl,
          serverPort,
        })
      : uiApiUrl;
    const expoPublicUrl = remoteExpoPort
      ? resolveMobileReachableServerUrl({
          env: baseEnv,
          serverUrl: `http://localhost:${remoteExpoPort}`,
          serverPort: remoteExpoPort,
        })
      : '';
    const resolveMobilePublicUrlsOnTarget =
      startMobile
      && !serverConnection.publicServerUrlIsExplicit
      && !hasExplicitMobileReachableHost({ env: baseEnv });
    if (stackMode && runtimeStatePath) {
      await recordStackRuntimeUpdate(runtimeStatePath, {
        placement: {
          server: startServer ? 'local' : servicePlans.targets.find((plan) => plan.services.server)?.target.name ?? 'external',
          ...(!pinnedExpoSelection && !localExpoRetired ? { expo: startExpo ? 'local' : remoteExpoPlan?.target.name ?? 'disabled' } : {}),
        },
        remoteTargets: Object.fromEntries(servicePlans.targets.map((plan) => [
          plan.target.name,
          {
            commands: plan.commands,
            services: plan.services,
            serviceStatus: Object.fromEntries(
              Object.entries(plan.services)
                .filter(([, enabled]) => enabled === true)
                .map(([service]) => [service, 'starting']),
            ),
            status: 'starting',
            phase: null,
            error: null,
          },
        ])),
        ...(remoteExpoPort ? {
          expo: {
            port: remoteExpoPort,
            webPort: startUi ? remoteExpoPort : null,
            mobilePort: startMobile ? remoteExpoPort : null,
            webEnabled: startUi,
            devClientEnabled: startMobile,
            host: resolveExpoDevHost({ env: baseEnv }),
            remoteTarget: remoteExpoPlan?.target.name ?? null,
          },
        } : {}),
      }).catch(() => {});
    }
    devTargetsStartOptions = {
      stackName,
      stackBaseDir: loadedDevTargets.path ? dirname(loadedDevTargets.path) : autostart.baseDir,
      sourceDir: repoDir,
      localServerPort: serverPort,
      existingServerUrl: requestedStartServer ? undefined : internalServerUrl,
      localExpoPort: remoteExpoPort,
      publicServerUrl: remotePublicServerUrl,
      canonicalServerUrl,
      expoPublicUrl,
      resolveMobilePublicUrlsOnTarget,
      expoListenHost: resolveExpoDevHost({ env: baseEnv }) === 'lan' ? '0.0.0.0' : '127.0.0.1',
      startMobile,
      activeServerId: resolveStackActiveServerId({ env: baseEnv, stackName }),
      credentialPath,
      cliHomeDir,
      remoteServerRuntimeConfig,
      syncTargets: devTargets,
      targetPlans: servicePlans.targets,
      onTargetStateChange: async state => {
        if (!stackMode || !runtimeStatePath) return;
        await publishDevTargetRuntimeState({ runtimeStatePath, stackBaseDir: autostart.baseDir, state });
      },
      env: baseEnv,
    };
  }

  const expoRes = await expoStartup ?? {
    ok: true,
    skipped: true,
    reason: 'remote_target',
    port: remoteExpoPort,
    target: remoteExpoPlan?.target.name ?? null,
  };
  if (devTargetsStartOptions) {
    const remoteWorkspacePreparation = remoteWorkspacePreparationExecutor
      ? Object.assign(() => remoteWorkspacePreparationExecutor.prepare(), {
          waitForBuild: options => remoteWorkspacePreparationExecutor.waitForBuild(options),
        })
      : null;
    if (remoteWorkspacePreparation) {
      void remoteWorkspacePreparation().catch((error) => {
        console.error(
          '[local] remote workspace preparation failed; remote targets will retry while local last-green services remain available. '
            + (error instanceof Error ? error.message : String(error)),
        );
      });
    }
    devTargetsController = startStackDevTargetsInBackground({
      ...devTargetsStartOptions,
      remoteWorkspacePreparation,
    });
    if (relayServerTarget) {
      void devTargetsController.ready.then(controller => {
        if (controller && !controller.isSuperseded) relayStartup.prepare();
      }, () => {});
    }
  }
  if (startUi) {
    const uiPort = expoRes?.port;
    const uiUrlRaw = uiPort ? `http://localhost:${uiPort}` : '';
    const uiUrl = uiUrlRaw ? await preferStackLocalhostUrl(uiUrlRaw, { stackName }) : '';
    const uiOpenUrl = uiUrl
      ? buildConfigureServerLinks({ webappUrl: uiUrl, serverUrl: publicServerUrl }).webUrl
      : '';
    if (expoRes?.reason === 'already_running' && expoRes.port) {
      console.log(`[local] ui already running (pid=${expoRes.pid}, port=${expoRes.port})`);
      if (uiOpenUrl) console.log(`[local] ui: open ${uiOpenUrl}`);
    } else if (expoRes?.skipped === false && expoRes.port) {
      if (uiOpenUrl) console.log(`[local] ui: open ${uiOpenUrl}`);
    } else if (expoRes?.skipped && expoRes?.reason === 'already_running') {
      console.log('[local] ui already running (skipping Expo start)');
    }

    const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const shouldOpen = isInteractive && !noBrowser && Boolean(expoRes?.port);
    if (shouldOpen) {
      // Prefer localhost for readiness checks (faster/more reliable), but open the stack-scoped hostname.
      await waitForHttpOk(`http://localhost:${expoRes.port}`, { timeoutMs: 30_000 }).catch(() => {});
      const res = await openUrlInBrowser(uiOpenUrl || uiUrl);
      if (!res.ok) {
        console.warn(`[local] ui: failed to open browser automatically (${res.error}).`);
      }
    }
  }

  if (openReactNativeDevtools && expoRes?.port) {
    const metroOriginRaw = `http://localhost:${expoRes.port}`;
    const metroOrigin = await preferStackLocalhostUrl(metroOriginRaw, { stackName });
    const devtoolsUrl = resolveReactNativeDevtoolsUrl({ metroUrl: metroOrigin, env: baseEnv });
    if (devtoolsUrl) {
      console.log(`[local] rn-devtools: open ${devtoolsUrl}`);
      const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
      const shouldOpen = isInteractive && !noBrowser;
      if (shouldOpen) {
        await waitForHttpOk(devtoolsUrl, { timeoutMs: 30_000 }).catch(() => {});
        const res = await openUrlInBrowser(devtoolsUrl);
        if (!res.ok) {
          console.warn(`[local] rn-devtools: failed to open browser automatically (${res.error}).`);
        }
      }
    }
  }

  if (startMobile && expoRes?.port) {
    const metroUrl = await preferStackLocalhostUrl(`http://localhost:${expoRes.port}`, { stackName });
    console.log(`[local] mobile: metro ${metroUrl}`);
  }

  if (startTauri) {
    const invocation = resolveTauriPaneInvocation({ rootDir, env: baseEnv });
    const tauri = spawnProc('tauri', invocation.command, invocation.args, baseEnv, {
      cwd: invocation.cwd,
      ...(process.platform === 'win32'
        ? { windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments }
        : {}),
    });
    children.push(tauri);
  }

  // Show Tailscale URL if forwarder is running
  if (expoRes?.tailscale?.ok && expoRes.tailscale.tailscaleIp && expoRes.port) {
    console.log(`[local] expo tailscale: http://${expoRes.tailscale.tailscaleIp}:${expoRes.port}`);
  }

  shutdown = async () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    startupAbort.abort();
    await expoControl?.close().catch(error => console.error(error.message));
    await expoTransition;
    const shutdownRequest = runtimeStatePath ? (await readStackRuntimeStateFile(runtimeStatePath).catch(() => null))?.stopRequest ?? null : null;
    const expectedStopState = runtimeStatePath ? await captureStackRuntimeStopSnapshot(runtimeStatePath).catch(() => null) : null;
    const preserveDaemonOnShutdown = shutdownRequest?.preserveDaemon === true;
    console.log('\n[local] shutting down...');

    const forward = pinnedExpoForward;
    pinnedExpoForward = null;
    await forward?.close().catch(error => console.error(error.message));
    if (devTargetsController) {
      await devTargetsController.close({ preserveDaemon: preserveDaemonOnShutdown }).catch(() => {});
    }

    for (const w of watchers) {
      try {
        await w.close?.();
      } catch {
        // ignore
      }
    }

    if (proxyPlan?.proxyController) {
      await proxyPlan.proxyController.stop().catch(() => {});
    }

    if (startDaemon && !preserveDaemonOnShutdown) {
      await stopLocalDaemon({ cliBin, internalServerUrl, cliHomeDir, runtimeStatePath });
    }

    const serverShutdownGraceMs = resolveServerShutdownGraceMs(baseEnv);
    const cleanupResults = [];
    for (const child of children) {
      if (child.exitCode == null) {
        cleanupResults.push(await killProcessTree(child, 'SIGINT',
          child === serverProcRef.current ? { graceMs: serverShutdownGraceMs } : undefined));
      }
    }

    await delay(1500);
    for (const child of children) {
      if (child.exitCode == null) {
        cleanupResults.push(await killProcessTree(child, 'SIGKILL'));
      }
    }
    if (runtimeStatePath && expectedStopState) {
      await finalizeStackRuntimeOwnerShutdown(runtimeStatePath, expectedStopState, {
        preserveDaemon: preserveDaemonOnShutdown,
        cleanupResults,
      }).catch(() => {});
    }
  };

  if (pendingShutdownSignal) dispatchShutdown(pendingShutdownSignal);

  await new Promise(() => {});
}

main().catch(async (err) => {
  emitSourceReloadRefusal(err);
  // A restart controller sees only this process's exit code.
  if (err?.serverError) {
    await publishSourceRestartFailure({ stackBaseDir: getDefaultAutostartPaths().baseDir, runnerPid: process.pid,
      failure: { code: err.code ?? 'ESOURCERESTARTFAILED', serverError: err.serverError } })
      .catch(error => console.error('[local] restart failure publication failed:', error));
  }
  if (err?.name === 'AbortError') process.exit(0);
  console.error('[local] failed:', err);
  if (isCommittedSourceMode(process.env)) {
    const wayBack = await describeWayBack({ repoDir: getRepoDir(getRootDir(import.meta.url), process.env),
      stackName: getDefaultAutostartPaths().stackName });
    if (wayBack) console.error(wayBack);
  }
  process.exit(1);
});
