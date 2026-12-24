import './utils/env/env.mjs';
import { inspectStackRelay } from './utils/server/infra/iroh/runtime.mjs';
import { parseArgs } from './utils/cli/args.mjs';
import { pathExists } from './utils/fs/fs.mjs';
import { runCapture, runCaptureResult } from './utils/proc/proc.mjs';
import { fileURLToPath } from 'node:url';
import { resolveCommandPath } from './utils/proc/commands.mjs';
import {
  getComponentDir,
  getDefaultAutostartPaths,
  getHappyStacksHomeDir,
  getRootDir,
  getStackName,
  getWorkspaceDir,
  resolveStackBaseDir,
  resolveStackEnvPath,
} from './utils/paths/paths.mjs';
import { killPortListeners } from './utils/net/ports.mjs';
import { getServerComponentName } from './utils/server/server.mjs';
import { fetchHappierHealth } from './utils/server/server.mjs';
import { checkDaemonStatePingAware } from './daemon.mjs';
import { tailscaleServeStatus } from './tailscale.mjs';
import { findExistingStackCredentialPath, resolveStackCredentialPaths } from './utils/auth/credentials_paths.mjs';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { printResult, wantsHelp, wantsJson } from './utils/cli/cli.mjs';
import { getRuntimeDir } from './utils/paths/runtime.mjs';
import { assertServerComponentDirMatches } from './utils/server/validate.mjs';
import { resolveServerUrls } from './utils/server/urls.mjs';
import { resolveStackContext } from './utils/stack/context.mjs';
import {
  getStackRuntimeStatePath,
  readStackRuntimeStateFile,
} from './utils/stack/runtime_state.mjs';
import { readJsonIfExists } from './utils/fs/json.mjs';
import { readPackageJsonVersion } from './utils/fs/package_json.mjs';
import { banner, bullets, cmd, kv, sectionTitle } from './utils/ui/layout.mjs';
import { cyan, dim, green, red, yellow } from './utils/ui/ansi.mjs';
import { detectSwiftbarPluginInstalled } from './utils/menubar/swiftbar.mjs';
import { expandHome } from './utils/paths/canonical_home.mjs';
import { inspectStackRuntimeSelection } from './runtime/launch/inspectActiveRuntimeSnapshot.mjs';
import { resolveStackRuntimeMode } from './runtime/shared/runtime_mode.mjs';
import { isBorrowedExpoConsumer, resolveBorrowedExpoRuntime, resolveSourceQaUiMode } from './runtime/shared/borrowed_expo.mjs';
import { resolveRuntimeRemoteServiceObservation } from './utils/tui/runtime_placement_summary.mjs';
import { readExecutionHostProfile } from './utils/execution_host/config.mjs';
import { GHOPS_BROKER_FIX_COMMAND, inspectExecutionHostGhopsBroker } from './utils/execution_host/recovery.mjs';
import { loadDevTargetsConfig } from './utils/dev_targets/config.mjs';

/**
 * Doctor script for common happy-stacks failure modes.
 *
 * Checks:
 * - server port in use / server health
 * - UI build directory existence
 * - daemon status
 * - tailscale serve status (if available)
 * - launch agent status (macOS)
 *
 * Flags:
 * - --fix : best-effort fixes (kill server port listener)
 */

async function fetchHealth(url) {
  const tryGet = async (path) => {
    try {
      const res = await fetch(`${url}${path}`, { method: 'GET' });
      const body = await res.text();
      return { ok: res.ok, status: res.status, body: body.trim() };
    } catch {
      return { ok: false, status: null, body: null };
    }
  };

  // Prefer /health when available, but fall back to / (matches waitForServerReady).
  const healthRaw = await fetchHappierHealth(url);
  const health = { ok: healthRaw.ok, status: healthRaw.status, body: healthRaw.text ? healthRaw.text.trim() : null };
  if (health.ok) {
    return health;
  }
  const root = await tryGet('/');
  if (root.ok && root.body?.includes('Welcome to Happier Server!')) {
    return root;
  }
  return health.ok ? health : root;
}

async function main() {
  const argv = process.argv.slice(2);
  const { flags, kv: argsKv } = parseArgs(argv);
  const fix = flags.has('--fix');
  const json = wantsJson(argv, { flags });

	  if (wantsHelp(argv, { flags })) {
	    printResult({
	      json,
	      data: { flags: ['--fix', '--server=happier-server|happier-server-light'], json: true },
	      text: [
	        '',
	        banner('doctor', { subtitle: 'Diagnose common local setup failure modes.' }),
	        '',
	        sectionTitle('Usage'),
	        bullets([
	          `${dim('recommended:')} ${cmd('hstack doctor')} ${dim('[--fix] [--json]')}`,
	          `${dim('direct:')} ${cmd('node scripts/doctor.mjs')} ${dim('[--fix] [--server=happier-server|happier-server-light] [--json]')}`,
	        ]),
        '',
        sectionTitle('Notes'),
        bullets([
          `${dim('--fix:')} best-effort fixes (non-stack mode only; refuses to kill unknown port listeners in stack mode)`,
        ]),
      ].join('\n'),
    });
    return;
  }

  const rootDir = getRootDir(import.meta.url);
  const homeDir = getHappyStacksHomeDir();
  const runtimeDir = getRuntimeDir();
  const workspaceDir = getWorkspaceDir(rootDir);
  const updateCachePath = join(homeDir, 'cache', 'update.json');
  const runtimePkgJson = join(runtimeDir, 'node_modules', '@happier-dev', 'stack', 'package.json');
  const autostart = getDefaultAutostartPaths();
  const stackCtx = resolveStackContext({ env: process.env, autostart });
  const stackMode = stackCtx.stackMode;
  const stackName = (process.env.HAPPIER_STACK_STACK ?? '').toString().trim() || getStackName(process.env);
  const { baseDir: stackBaseDir } = resolveStackBaseDir(stackName, process.env);
  const runtimeStatePath = process.env.HAPPIER_STACK_RUNTIME_STATE_PATH?.trim() || getStackRuntimeStatePath(stackName);
  const [runtimeVersion, updateCache, runtimeState] = await Promise.all([
    readPackageJsonVersion(runtimePkgJson),
    readJsonIfExists(updateCachePath, { defaultValue: null }),
    readStackRuntimeStateFile(runtimeStatePath).catch(() => null),
  ]);
  const runtimeMode = resolveStackRuntimeMode({ argv, env: process.env, activeRuntimeState: runtimeState });
  const sourceSnapshot = runtimeMode.mode === 'source-snapshot';
  const runtimeInspection = sourceSnapshot
    ? { snapshot: null, activeSnapshotId: null, snapshotPath: null, sourceFingerprint: null, valid: true, errors: [] }
    : await inspectStackRuntimeSelection({ stackName, stackBaseDir });
  const runtimeSnapshot = runtimeMode.mode === 'source' ? null : runtimeInspection.snapshot;
  const runtimeSnapshotRequired = runtimeMode.mode === 'require' && !runtimeInspection.valid;
  const borrowedExpoProducerStackName = String(process.env.HAPPIER_STACK_EXPO_SOURCE_STACK ?? '').trim();
  const sourceUi = sourceSnapshot ? resolveSourceQaUiMode({
    uiMode: runtimeState?.sourceUi === 'disabled' ? undefined : runtimeState?.sourceUi ?? 'borrowed',
    noUi: runtimeState?.sourceUi === 'disabled' || (runtimeState?.sourceUi == null
      && (runtimeState?.serveUi === false || process.env.HAPPIER_STACK_SERVE_UI === '0')),
    consumerStackName: stackName, producerStackName: borrowedExpoProducerStackName,
  }) : null;
  const remoteServer = resolveRuntimeRemoteServiceObservation(runtimeState, 'server');
  const sourceUiLaunch = sourceUi === 'export'
    ? runtimeState?.sourceUiLaunch ?? runtimeState?.remoteTargets?.[remoteServer.target]?.sourceUiLaunch ?? null : null;
  const borrowedExpo = (!sourceSnapshot || sourceUi === 'borrowed') && isBorrowedExpoConsumer({
    consumerStackName: stackName,
    producerStackName: borrowedExpoProducerStackName,
  })
    ? await resolveBorrowedExpoRuntime({
        rootDir,
        producerStackName: borrowedExpoProducerStackName,
        env: process.env,
      })
    : null;

  const resolvedUrls = await resolveServerUrls({ allowEnable: false });
  const serverPort = resolvedUrls.serverPort;
  const internalServerUrl = resolvedUrls.internalServerUrl;
  const publicServerUrl = resolvedUrls.publicServerUrl;

  const cliHomeDir = process.env.HAPPIER_STACK_CLI_HOME_DIR?.trim()
    ? expandHome(process.env.HAPPIER_STACK_CLI_HOME_DIR.trim())
    : join(autostart.baseDir, 'cli');

  const serveUi = sourceSnapshot ? sourceUi === 'export' : (process.env.HAPPIER_STACK_SERVE_UI ?? '1') !== '0';
  const sourceUiBuildDir = process.env.HAPPIER_STACK_UI_BUILD_DIR?.trim()
    ? process.env.HAPPIER_STACK_UI_BUILD_DIR.trim()
    : join(autostart.baseDir, 'ui');
  const uiBuildDir = runtimeSnapshot
    ? join(runtimeSnapshot.launchPath ?? runtimeSnapshot.snapshotPath, 'ui')
    : sourceSnapshot ? sourceUiLaunch?.uiDir ?? null : runtimeSnapshotRequired
      ? null
      : sourceUiBuildDir;

	  const serverComponentName = getServerComponentName({ kv: argsKv });
	  if (serverComponentName === 'both') {
	    throw new Error(`[doctor] --server=both is not supported (pick one: happier-server-light or happier-server)`);
	  }

	  const serverDir = getComponentDir(rootDir, serverComponentName);
	  const cliDir = getComponentDir(rootDir, 'happier-cli');

  assertServerComponentDirMatches({ rootDir, serverComponentName, serverDir });

  // Launch independent read-only diagnostic probes concurrently while keeping
  // mutations (--fix) sequential and output ordering deterministic.
  const [
    irohRelay,
    serverDirExists,
    broker,
    cliDirExists,
    health,
    uiExportReachable,
    uiBuildDirExists,
    uiIndexExists,
    daemonProbe,
    tailscaleProbe,
    launchdProbe,
    swiftbarProbe,
    happyPathProbe,
    hstackPathProbe,
  ] = await Promise.all([
    inspectStackRelay({ env: process.env, runtimeState, repoDir: rootDir, stackBaseDir }),
    pathExists(serverDir),
    (async () => {
      if (process.platform === 'darwin' && readExecutionHostProfile(process.env)) {
        return await inspectExecutionHostGhopsBroker();
      }
      if (process.platform !== 'win32') {
        const { config, path } = await loadDevTargetsConfig({ stackName, env: process.env, allowMissing: true });
        if (config.targets.some((target) => target.name === 'mac-host' && target.platform === 'posix')) {
          const result = await runCaptureResult(fileURLToPath(new URL('../bin/hstack-exec-exact', import.meta.url)), [
            '--target=mac-host', '--', 'node', 'apps/stack/scripts/ghops_credential_broker.mjs', '--status',
          ], { env: { ...process.env, HAPPIER_EXEC_CONFIG_PATH: path } });
          const parsed = result.exitCode === 0 ? JSON.parse(result.out) : { health: { ok: false }, status: 'unavailable' };
          parsed.fixCommand = `./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- ${GHOPS_BROKER_FIX_COMMAND}`;
          return parsed;
        }
      }
      return null;
    })(),
    pathExists(cliDir),
    fetchHealth(internalServerUrl),
    sourceSnapshot && sourceUi === 'export'
      ? (async () => {
          const url = `${internalServerUrl.replace(/\/$/, '')}/`;
          try {
            const response = await fetch(url);
            return response.ok && /<html(?:\s|>)/i.test(await response.text());
          } catch {
            return false;
          }
        })()
      : Promise.resolve(false),
    !(sourceSnapshot && (sourceUi === 'export' || sourceUi === 'borrowed')) && serveUi && !runtimeSnapshotRequired
      ? pathExists(uiBuildDir)
      : Promise.resolve(false),
    !(sourceSnapshot && (sourceUi === 'export' || sourceUi === 'borrowed')) && serveUi && !runtimeSnapshotRequired && uiBuildDir
      ? pathExists(join(uiBuildDir, 'index.html'))
      : Promise.resolve(false),
    checkDaemonStatePingAware(cliHomeDir, {
      serverUrl: internalServerUrl,
      env: process.env,
      stackName: stackMode ? stackName : null,
    }).then((state) => ({ ok: true, state }), (error) => ({ ok: false, error })),
    tailscaleServeStatus().then((status) => ({ ok: true, status }), () => ({ ok: false })),
    process.platform === 'darwin'
      ? runCapture('launchctl', ['list']).then((list) => ({ ok: true, list }), () => ({ ok: false }))
      : Promise.resolve(null),
    process.platform === 'darwin' ? detectSwiftbarPluginInstalled() : Promise.resolve(null),
    resolveCommandPath('happy').then((value) => ({ ok: true, value }), () => ({ ok: false })),
    resolveCommandPath('hstack').then((value) => ({ ok: true, value }), () => ({ ok: false })),
  ]);

  const report = {
    // Optional transport health must not turn an ordinary HTTPS Home unhealthy.
    irohRelay,
    paths: {
      rootDir,
      homeDir,
      runtimeDir,
      workspaceDir,
      updateCachePath,
    },
    runtime: {
      installed: Boolean(runtimeVersion),
      version: runtimeVersion,
      packageJson: runtimePkgJson,
      updateCache,
      mode: runtimeMode.mode,
      activeSnapshotId: runtimeInspection.activeSnapshotId,
      snapshotPath: runtimeInspection.snapshotPath,
      sourceFingerprint: runtimeInspection.sourceFingerprint,
      valid: runtimeInspection.valid,
      errors: runtimeInspection.errors,
      components: runtimeInspection.manifest?.components ?? null,
      componentSnapshotIds: Object.fromEntries(Object.entries(runtimeInspection.componentSnapshots ?? {}).map(([component, snapshot]) => [component, snapshot.snapshotId])),
      componentTargets: runtimeInspection.componentTargets ?? null,
      borrowedExpo,
      sourceUi,
      sourceUiLaunch,
    },
    env: {
      homeEnv: join(homeDir, '.env'),
      homeLocal: join(homeDir, 'env.local'),
      mainStackEnv: resolveStackEnvPath('main').envPath,
      activeEnv: process.env.HAPPIER_STACK_ENV_FILE?.trim() || null,
    },
    internalServerUrl,
    publicServerUrl,
    serverComponentName,
    uiBuildDir,
    cliHomeDir,
    checks: {},
  };
  if (!json) {
    console.log('');
    console.log(banner('hstack doctor', { subtitle: 'Diagnose common local setup failure modes.' }));
    console.log('');
    console.log(sectionTitle('Details'));
    console.log(bullets([
      kv('internal:', cyan(internalServerUrl)),
      kv('public:', publicServerUrl ? cyan(publicServerUrl) : dim('(none)')),
      kv('server:', cyan(serverComponentName)),
      kv('uiBuild:', uiBuildDir ?? dim('(runtime snapshot required)')),
      kv('cliHome:', cliHomeDir),
      kv('home:', homeDir),
      kv('runtime:', runtimeVersion ? `${runtimeDir} (${runtimeVersion})` : `${runtimeDir} (${yellow('not installed')})`),
      kv('stackRuntime:', runtimeSnapshot?.snapshotId ? `${runtimeSnapshot.snapshotId} (${runtimeMode.mode})` : `(${dim(runtimeMode.mode)})`),
      ...(borrowedExpo
        ? [kv('expoProvider:', `${borrowedExpo.producerStackName} (${borrowedExpo.status}, borrowed)`)]
        : []),
      kv('workspace:', workspaceDir),
    ]));
    console.log('');
    console.log(sectionTitle('Checks'));
  }

  if (!serverDirExists) {
    report.checks.serverDir = { ok: false, missing: serverDir };
    if (!json) console.log(`${red('x')} missing component: ${serverDir}`);
  }
  if (broker) {
    report.checks.executionHostGhopsBroker = { ...broker, ok: broker.health.ok };
    if (!json) console.log(`${broker.health.ok ? green('✓') : red('x')} execution-host ghops broker: ${broker.status ?? `installed=${broker.installed}, loaded=${broker.launchAgent.loaded}, socket-live=${broker.socketLive}`} → ${cmd(broker.fixCommand)} (from the 0.3 checkout)`);
  }
  if (!cliDirExists) {
    report.checks.cliDir = { ok: false, missing: cliDir };
    if (!json) console.log(`${red('x')} missing component: ${cliDir}`);
  }

  if (runtimeSnapshotRequired) {
    const snapshotStatus = runtimeInspection.missing ? 'missing' : 'invalid';
    report.checks.runtimeSnapshot = {
      ok: false,
      status: snapshotStatus,
      activeSnapshotId: runtimeInspection.activeSnapshotId,
      errors: runtimeInspection.errors,
    };
    if (!json) {
      const runtimeRecovery = {
        action: 'select an already-published producer runtime snapshot',
        command: `hstack stack runtime ${stackName} select`,
      };
      console.log(
        `${red('x')} runtime snapshot: ${snapshotStatus} → ${runtimeRecovery.action}: `
          + `${cmd(runtimeRecovery.command)}`,
      );
    }
  }

  if (borrowedExpo) {
    report.checks.borrowedExpo = {
      ok: borrowedExpo.running,
      producerStackName: borrowedExpo.producerStackName,
      status: borrowedExpo.status,
      port: borrowedExpo.port,
      remoteTarget: borrowedExpo.remoteTarget,
    };
    if (!json) {
      console.log(
        `${borrowedExpo.running ? green('✓') : red('x')} borrowed Expo: ${borrowedExpo.producerStackName} `
          + `(${borrowedExpo.status}${borrowedExpo.remoteTarget ? ` via ${borrowedExpo.remoteTarget}` : ''})`,
      );
      if (!borrowedExpo.running) {
        console.log(
          `${dim('↪ prerequisite:')} park UI/QA-UI until Expo READY on ${borrowedExpo.producerStackName}; --ui=export is release/boundary acceptance only, never a fallback.`,
        );
      }
    }
  }

  // Server health / port conflicts
  if (health.ok) {
    report.checks.serverHealth = { ok: true, status: health.status, body: health.body };
    if (!json) console.log(`${green('✓')} server health: ${health.status} ${health.body}`);
  } else {
    report.checks.serverHealth = { ok: false };
    if (!json) console.log(`${red('x')} server health: unreachable (${internalServerUrl})`);
    if (fix) {
      if (stackMode) {
        if (!json) {
          console.log(`${yellow('!')} fix skipped: refusing to kill unknown port listeners in stack mode.`);
          console.log(
            `${dim('Tip:')} use stack-safe controls instead: ${cmd(`hstack stack stop ${(process.env.HAPPIER_STACK_STACK ?? 'main').toString()} --aggressive`)}`
          );
        }
      } else {
        if (!json) console.log(`${yellow('!')} attempting fix: freeing tcp:${serverPort}`);
        await killPortListeners(serverPort, { label: 'doctor' });
      }
    }
  }

  // UI build dir check
  if (sourceSnapshot && sourceUi === 'export') {
    const url = `${internalServerUrl.replace(/\/$/, '')}/`;
    const ok = uiExportReachable;
    report.checks.uiServing = { ok, mode: 'export', url, remoteTarget: remoteServer.target, path: sourceUiLaunch?.uiDir ?? null };
    if (!json) {
      console.log(`${ok ? green('✓') : red('x')} source UI export: ${ok ? 'reachable' : 'unreachable'} (${url}${remoteServer.target ? ` via ${remoteServer.target}` : ''})`);
      if (!ok) console.log(`${dim('↪ recovery:')} reload this source stack to rebuild its UI export: ${cmd(`hstack stack reload ${stackName} --runtime=source`)}`);
    }
  } else if (sourceSnapshot && sourceUi === 'borrowed') {
    report.checks.uiServing = { ok: borrowedExpo?.running === true, mode: 'borrowed', producerStackName: borrowedExpo?.producerStackName ?? null };
  } else if (serveUi && !runtimeSnapshotRequired) {
    if (uiBuildDirExists) {
      const indexPath = join(uiBuildDir, 'index.html');
      if (uiIndexExists) {
        report.checks.uiBuildDir = { ok: true, path: uiBuildDir };
        report.checks.uiIndex = { ok: true, path: indexPath };
        if (!json) console.log(`${green('✓')} ui build dir present`);
      } else {
        report.checks.uiBuildDir = { ok: true, path: uiBuildDir };
        report.checks.uiIndex = { ok: false, missing: indexPath };
        if (!json) console.log(`${red('x')} ui index missing (${indexPath}) → run: ${cmd('hstack build')}`);
      }
    } else {
      report.checks.uiBuildDir = { ok: false, missing: uiBuildDir };
      if (!json) console.log(`${red('x')} ui build dir missing (${uiBuildDir}) → run: ${cmd('hstack build')}`);
    }
  } else if (!serveUi) {
    const reason = sourceSnapshot ? 'disabled (--no-ui)' : 'disabled (HAPPIER_STACK_SERVE_UI=0)';
    report.checks.uiServing = { ok: false, ...(sourceSnapshot ? { mode: 'disabled' } : {}), reason };
    if (!json) console.log(`${dim('ℹ')} ui serving ${reason}`);
  }

  // Daemon status
  if (daemonProbe.ok) {
    const daemonState = daemonProbe.state;
    const daemonCheck = {
      ok: daemonState.status === 'running',
      line: daemonState.status === 'running'
        ? '✓ Daemon is running'
        : daemonState.status === 'starting'
          ? '⚠ Daemon is starting'
          : daemonState.status === 'unreachable'
            ? '❌ Daemon is unreachable'
            : '❌ Daemon is not running',
    };
    report.checks.daemon = daemonCheck;
    if (!json) {
      const statusText = daemonCheck.line ?? 'status unavailable';
      console.log(`${daemonCheck.ok ? green('✓') : red('x')} daemon: ${statusText}`);
    }
  } else {
    const credentialPaths = resolveStackCredentialPaths({ cliHomeDir, serverUrl: internalServerUrl });
    const existingCredentialPath = findExistingStackCredentialPath({ cliHomeDir, serverUrl: internalServerUrl });
    const hasAccessKey = Boolean(existingCredentialPath);
    report.checks.daemon = { ok: false, hasAccessKey, accessKeyPath: existingCredentialPath || credentialPaths.legacyPath };
    if (!json) {
      console.log(`${red('x')} daemon: not running / status failed`);
      if (!hasAccessKey) {
        const stackName = (process.env.HAPPIER_STACK_STACK ?? '').trim() || 'main';
        console.log(`  ${dim('↪ likely cause:')} missing credentials at:`);
        for (const p of credentialPaths.paths) {
          console.log(`    ${p}`);
        }
        console.log(`  ${dim('↪ fix:')} authenticate for this stack:`);
        console.log(`    ${cmd(stackName === 'main' ? 'hstack auth login' : `hstack stack auth ${stackName} login`)}`);
      }
    }
  }

  // Tailscale Serve status (best-effort)
  if (tailscaleProbe.ok) {
    const httpsLine = tailscaleProbe.status.split('\n').find((l) => l.toLowerCase().includes('https://'))?.trim();
    report.checks.tailscaleServe = { ok: true, httpsLine: httpsLine || null };
    if (!json) console.log(`${green('✓')} tailscale serve: ${httpsLine ? httpsLine : 'configured'}`);
  } else {
    report.checks.tailscaleServe = { ok: false };
    if (!json) console.log(`${dim('ℹ')} tailscale serve: unavailable (tailscale not installed / not running)`);
  }

  // macOS LaunchAgent status
  if (process.platform === 'darwin') {
    if (launchdProbe?.ok) {
      const { label } = getDefaultAutostartPaths();
      const line = launchdProbe.list.split('\n').find((l) => l.includes(label))?.trim() || null;
      report.checks.launchd = { ok: true, line: line || null };
      if (!json) console.log(`${green('✓')} launchd: ${line ? line : 'not loaded'}`);
    } else {
      report.checks.launchd = { ok: false };
      if (!json) console.log(`${dim('ℹ')} launchd: unable to query`);
    }
  }

  // SwiftBar plugin status (macOS)
  if (process.platform === 'darwin' && swiftbarProbe) {
    report.checks.swiftbar = { ok: true, pluginsDir: swiftbarProbe.pluginsDir, pluginInstalled: swiftbarProbe.installed };
    if (!json) {
      console.log(`${green('✓')} swiftbar: ${swiftbarProbe.installed ? 'plugin installed' : 'not installed'}`);
    }
  }

  // happy wrapper (CLI binary)
  if (happyPathProbe.ok) {
    if (happyPathProbe.value) {
      report.checks.happyOnPath = { ok: true, path: happyPathProbe.value };
      if (!json) console.log(`${green('✓')} happy on PATH: ${happyPathProbe.value}`);
    }
  } else {
    report.checks.happyOnPath = { ok: false };
    if (!json) console.log(`${dim('ℹ')} happy on PATH: not found (run: ${cmd('hstack init --install-path')})`);
  }

  // hstack on PATH
  if (hstackPathProbe.ok) {
    if (hstackPathProbe.value) {
      report.checks.happysOnPath = { ok: true, path: hstackPathProbe.value };
      if (!json) console.log(`${green('✓')} hstack on PATH: ${hstackPathProbe.value}`);
    }
  } else {
    report.checks.happysOnPath = { ok: false };
    if (!json) console.log(`${dim('ℹ')} hstack on PATH: not found (run: ${cmd('hstack init --install-path')})`);
  }

  if (!json) {
    if (!runtimeVersion) {
      console.log('');
      console.log(sectionTitle('Tips'));
      console.log(`- ${cmd('hstack self update')} ${dim('(install a stable runtime; recommended for SwiftBar/services)')}`);
    }
    if (!report.checks.happysOnPath?.ok) {
      console.log(`- Add shims to PATH: ${cmd(`export PATH="${join(getHappyStacksHomeDir(), 'bin')}:$PATH"`)} ${dim(`(or: ${cmd('hstack init --install-path')})`)}`);
    }
    console.log('');
  }

  if (json) {
    printResult({ json, data: report });
  }
}

main().catch((err) => {
  console.error('[doctor] failed:', err);
  process.exit(1);
});
