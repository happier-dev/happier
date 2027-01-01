import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDevRuntimeReloadIgnoredPath, readDevReloadWatchChangeSignatureAsync } from './watchSignature.mjs';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ensureExpoIsolationEnv,
  getExpoStatePaths,
  getExpoDevPluginUiInventoryPath,
  isStateProcessRunning,
  resolveExpoTmpDir,
  STACK_EXPO_STATE_KINDS,
  wantsExpoClearCache,
  waitForExpoMetroRunning,
  writePidState,
} from '../expo/expo.mjs';
import { selectExpoDevMetroPort, wantsStablePortStrategy } from '../expo/metro_ports.mjs';
import { preflightNativeHermes } from '../expo/nativeHermesPreflight.mjs';
import { ensureEnvFileUpdated } from '../env/env_file.mjs';
import {
  getStackRuntimeProcessInstanceFingerprint,
  isPidAlive,
  readStackRuntimeStateFile,
  recordStackRuntimeUpdate,
} from '../stack/runtime_state.mjs';
import { killProcessGroupOwnedByStack, listPidsWithEnvNeedle } from '../proc/ownership.mjs';
import { readDependencyPublicationState, resolveDependencyInstallRoot, waitForDependencyRefresh } from '../proc/dependency_refresh.mjs';
import { inspectPinnedExpoSource } from './pinned_expo_source.mjs';
import { readCurrentDependencyGeneration, resolveDependencyGenerationContainer } from '../proc/dependency_generations.mjs';
import { completeSourceRestart, publishSourceRestartFailure } from '../../runtime/shared/pending_source_start.mjs';
import {
  ensureExpoWorkspacePrepared,
  expoSpawn,
  hasUsableExpoWorkspaceLastGreen,
  resolveExpoBin,
  reapExpoPluginUiArtifacts,
  withExpoPreparationEnv,
  withExpoStartProcessMode,
} from '../expo/command.mjs';
import { pathExists } from '../fs/fs.mjs';
import { killProcessTree } from '../proc/proc.mjs';
import { ensureDepsInstalled, prepareWorkspaceComponentStartup } from '../proc/pm.mjs';
import { resolveMobileExpoConfig } from '../mobile/config.mjs';
import { resolveMobileReachableServerUrl } from '../server/mobile_api_url.mjs';
import { getTailscaleStatus } from '../tailscale/ip.mjs';
import { isTcpPortFree } from '../net/ports.mjs';
import { resolveExpoTailscaleEnabled, startExpoTailscaleForwarder } from './expo_dev_tailscale.mjs';
import { reapHistoricalTempRoots } from '../dev_targets/historical_temp_roots.mjs';
import {
  computeExpoRestartDelayMs,
  createExpoCrashOutputTracker,
  describeExpoTermination,
  resolveExpoRestartPolicy,
  EXPO_HEAP_RECYCLE_PREFIX,
  createPluginUiRetirement,
} from './expo_dev_supervision.mjs';
import { withoutSourceRunnerPublicKey } from '../../../../../scripts/pipeline/release/lib/source-runner-trust-root.mjs';

export { resolveExpoTailscaleEnabled, startExpoTailscaleForwarder } from './expo_dev_tailscale.mjs';

function normalizeExpoHost(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'localhost' || v === 'lan' || v === 'tunnel') return v;
  return 'lan';
}

export function resolveExpoDevHost({ env = process.env } = {}) {
  // Always prefer LAN by default so phones can reach Metro.
  const raw = (env.HAPPIER_STACK_EXPO_HOST ?? '').toString();
  return normalizeExpoHost(raw || 'lan');
}

export function buildExpoStartArgs({ port, host, wantWeb, wantDevClient, scheme, clearCache }) {
  const metroPort = Number(port);
  if (!Number.isFinite(metroPort) || metroPort <= 0) {
    throw new Error(`[expo] invalid Metro port: ${String(port)}`);
  }
  if (!wantWeb && !wantDevClient) {
    throw new Error('[expo] cannot build Expo args: neither web nor dev-client requested');
  }

  // IMPORTANT:
  // - We must only run one Expo per stack.
  // - Expo dev-client mode is known to still serve web when accessed locally, so when mobile is
  //   requested we prefer `--dev-client` as the single shared process (no second `--web` process).
  const args = wantDevClient
    ? ['start', '--dev-client', '--host', host, '--port', String(metroPort)]
    : ['start', '--web', '--host', host, '--port', String(metroPort)];

  if (wantDevClient) {
    const s = String(scheme ?? '').trim();
    if (s) {
      args.push('--scheme', s);
    }
  }

  if (clearCache && !args.includes('--clear')) {
    args.push('--clear');
  }

  return args;
}

function expoModeLabel({ wantWeb, wantDevClient }) {
  if (wantWeb && wantDevClient) return 'dev-client+web';
  if (wantDevClient) return 'dev-client';
  if (wantWeb) return 'web';
  return 'disabled';
}

function normalizeApiServerUrl(raw) {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

export async function resolveMetroConfigFingerprint({ projectDir, env = process.env } = {}) {
  const installDir = resolveDependencyInstallRoot(projectDir);
  const inputs = [];
  for (const [name, file] of [
    ['metro', join(String(projectDir ?? '').trim(), 'metro.config.js')],
    ['babel', join(String(projectDir ?? '').trim(), 'babel.config.js')],
    ['store', join(String(projectDir ?? '').trim(), 'scripts', 'metroCache.cjs')],
    ['dependencies', join(installDir, 'pnpm-lock.yaml')],
  ]) {
    try {
      inputs.push([name, createHash('sha256').update(await readFile(file)).digest('hex')]);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  const { completedExpoGeneration: completedGeneration } = await readDependencyPublicationState({
    installDir, env,
  });
  if (!inputs.length && completedGeneration === null) return 'missing';
  const processEnv = withExpoStartProcessMode(env);
  const transformEnv = ['HAPPIER_UI_WORKLETS_BUNDLE_MODE', 'HAPPIER_UI_METRO_CACHE_VERSION_BUST', 'NODE_ENV', 'BABEL_ENV']
    .map(name => [name, String(processEnv[name] ?? '')]);
  return `sha256:${createHash('sha256').update(JSON.stringify({ inputs, completedGeneration, transformEnv })).digest('hex')}`;
}

export function resolveExpoMetroCacheRoot({ tmpDir, currentFingerprint }) {
  if (!/^sha256:[a-f0-9]{64}$/.test(String(currentFingerprint))) return null;
  return join(tmpDir, 'metro-cache-generations', currentFingerprint.replace(':', '-'));
}

export function resolveExpoMetroGenerationRoot({ installDir } = {}) {
  const root = String(installDir ?? '').trim();
  if (!root) return null;
  const generation = readCurrentDependencyGeneration(root);
  return generation
    ? join(resolveDependencyGenerationContainer(root), generation)
    : null;
}

export async function reapExpoMetroCacheGenerations({ tmpDir, currentFingerprint, procRoot = '/proc', dryRun = false }) {
  const cacheRoot = resolveExpoMetroCacheRoot({ tmpDir, currentFingerprint });
  // The canonical reaper requires Linux process-reference evidence. Other
  // platforms retain generations rather than infer that no process uses them.
  if (!cacheRoot || process.platform !== 'linux') return null;
  const parent = dirname(cacheRoot);
  let names;
  try { names = await readdir(parent); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return reapHistoricalTempRoots(parent, procRoot, {
    candidateNames: names.filter(name => /^sha256-[a-f0-9]{64}$/.test(name) && join(parent, name) !== cacheRoot),
    minimumAgeMs: 0,
    dryRun,
    retainCandidate: directory => directory === cacheRoot,
  });
}

export async function inspectExpoMetroConfigState({ projectDir, state, env = process.env } = {}) {
  const currentFingerprint = await resolveMetroConfigFingerprint({ projectDir, env });
  const recordedFingerprint = String(state?.metroConfigFingerprint ?? '').trim();
  return Object.freeze({
    current: recordedFingerprint === currentFingerprint,
    currentFingerprint,
    recordedFingerprint: recordedFingerprint || null,
  });
}

export function resolveExpoSpawnOptions({ autostartBaseDir, spawnOptions } = {}) {
  const options = { ...(spawnOptions ?? {}) };
  const baseDir = String(autostartBaseDir ?? '').trim();
  if (!String(options.teeFile ?? '').trim() && baseDir) {
    options.teeFile = join(baseDir, 'logs', 'expo.log');
  }
  if (!String(options.teeLabel ?? '').trim()) {
    options.teeLabel = 'expo';
  }
  return options;
}

export function buildExpoDevEnv({
  baseEnv,
  apiServerUrl,
  wantDevClient,
  wantWeb,
  stackMode,
  stackName,
  expoTailscaleIp = '',
  expoPublicHost = '',
} = {}) {
  const env = withExpoStartProcessMode(baseEnv ?? process.env);
  delete env.CI;

  // Remote Dev Target workers have no display server. Expo uses this supported
  // headless mode to avoid starting its standalone React Native DevTools shell;
  // retain local Stack DevTools by using the remote command owner's exact marker.
  if (env.HAPPIER_DEV_TARGET_EXECUTION === '1') {
    env.EXPO_UNSTABLE_HEADLESS = '1';
  }

  // Expo app config: this is what both web + native app use to reach the Happy server.
  // When dev-client is enabled, `localhost` / `*.localhost` are not reachable from the phone,
  // so rewrite to LAN IP here (centralized) to avoid relying on call sites.
  const serverPortFromEnvRaw = (env.HAPPIER_STACK_SERVER_PORT ?? '').toString().trim();
  const serverPortFromEnv = serverPortFromEnvRaw ? Number(serverPortFromEnvRaw) : null;
  const effectiveApiServerUrl = wantDevClient
      ? resolveMobileReachableServerUrl({
          env,
          serverUrl: apiServerUrl,
          serverPort: Number.isFinite(serverPortFromEnv) ? serverPortFromEnv : null,
          preferredHost: expoTailscaleIp,
        })
    : apiServerUrl;

  // The UI prefers EXPO_PUBLIC_HAPPIER_SERVER_URL. Keep legacy aliases in sync to avoid
  // accidental precedence from a leaked shell env var (or from older tooling).
  env.EXPO_PUBLIC_HAPPIER_SERVER_URL = effectiveApiServerUrl;
  env.EXPO_PUBLIC_HAPPY_SERVER_URL = effectiveApiServerUrl;
  env.EXPO_PUBLIC_SERVER_URL = effectiveApiServerUrl;
  const publicExpoPort = Number(env.HAPPIER_STACK_EXPO_PUBLIC_PORT);
  if (
    wantDevClient
    && !String(env.EXPO_PACKAGER_PROXY_URL ?? '').trim()
    && Number.isInteger(publicExpoPort)
    && publicExpoPort > 0
  ) {
    const localPublicUrl = `http://localhost:${publicExpoPort}`;
    const reachablePublicUrl = resolveMobileReachableServerUrl({
      env,
      serverUrl: localPublicUrl,
      preferredHost: expoPublicHost,
    });
    if (reachablePublicUrl && reachablePublicUrl !== localPublicUrl) {
      env.EXPO_PACKAGER_PROXY_URL = reachablePublicUrl;
    }
  }
  if (stackMode) {
    env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = 'stack';
  }
  env.EXPO_PUBLIC_DEBUG = env.EXPO_PUBLIC_DEBUG ?? '1';
  env.EXPO_UNSTABLE_WEB_MODAL = '1';

  // Optional: allow per-stack storage isolation inside a single dev-client build by
  // scoping app persistence (MMKV / SecureStore) to a stack-specific namespace.
  //
  // This stays upstream-safe because the app behavior is unchanged unless the Expo public
  // env var is explicitly set. hstack sets it automatically for stack-mode dev-client.
  if (wantDevClient) {
    const explicitScope = (
      env.HAPPIER_STACK_STORAGE_SCOPE ??
      env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE ??
      ''
    )
      .toString()
      .trim();
    const defaultScope = stackMode && stackName ? String(stackName).trim() : '';
    const scope = explicitScope || defaultScope;
    if (scope && !env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE) {
      env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = scope;
    }
  }

  // We own the browser opening behavior in hstack so we can reliably open the correct origin.
  env.EXPO_NO_BROWSER = '1';
  env.BROWSER = 'none';

  // Metro bundles on request; only the source web builder may compile in a source Runner key.
  return withoutSourceRunnerPublicKey(env);
}

export async function prepareDevExpoRestartWorkspace({ uiDir, stackBaseDir, env: baseEnv, signal }) {
  const paths = getExpoStatePaths({ baseDir: stackBaseDir, kind: STACK_EXPO_STATE_KINDS.dev,
    projectDir: uiDir, stateFileName: 'expo.state.json' });
  const env = { ...baseEnv, HAPPIER_STACK_DEV_AUTO_REFRESH_DEPS: '1',
    HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY: getExpoDevPluginUiInventoryPath(paths.stateDir) };
  await ensureDepsInstalled(uiDir, 'happier-ui', { env, signal });
  await withExpoPreparationEnv(env, preparationEnv => ensureExpoWorkspacePrepared({
    projectDir: uiDir, env: preparationEnv, startup: true,
  }));
  signal?.throwIfAborted();
}

export function createDirectExpoSourceAssetsReload({
  uiDir,
  repoDir,
  stackBaseDir,
  env: baseEnv = process.env,
  signal,
  hasUsableLastGreen = hasUsableExpoWorkspaceLastGreen,
  prepareSourceAssets,
} = {}) {
  const paths = getExpoStatePaths({ baseDir: stackBaseDir, kind: STACK_EXPO_STATE_KINDS.dev,
    projectDir: uiDir, stateFileName: 'expo.state.json' });
  const inventoryPath = getExpoDevPluginUiInventoryPath(paths.stateDir);
  const env = { ...baseEnv, HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY: inventoryPath };
  const watchedPaths = [
    join(uiDir, 'scripts', 'sourceUiAssetPaths.mjs'),
    join(uiDir, 'scripts', 'prepareSourceUiAssets.mjs'),
    join(uiDir, 'scripts', 'prepareLocaleAssets.mjs'),
    join(uiDir, 'scripts', 'generateShikiGrammarAssets.mjs'),
    join(uiDir, 'scripts', 'generateDesignIllustrationsAsset.mjs'),
    join(uiDir, 'scripts', 'prepareUiBrowserBundles.mjs'),
    join(uiDir, 'sources', 'text', 'translations'),
    join(uiDir, 'sources', 'text', 'bundledPluginTranslations'),
    ...(repoDir ? [join(repoDir, 'packages', 'plugins', 'design', 'src', 'registry', 'illustrations.json')] : []),
  ].filter(path => existsSync(path));
  const ignoreSourceAssetOutput = (filePath) => {
    const name = basename(String(filePath ?? ''));
    return name === 'localeAssets.generated.js'
      || name === 'localeAssets.generated.web.js'
      || isDevRuntimeReloadIgnoredPath(filePath);
  };
  return {
    descriptor: {
      id: 'expo:source-assets',
      target: 'expo',
      paths: watchedPaths,
      readSignatureAsync: () => readDevReloadWatchChangeSignatureAsync(watchedPaths, {
        ignorePath: ignoreSourceAssetOutput,
      }),
    },
    executor: {
      target: 'expo',
      async needsExplicitReload() {
        return !(await hasUsableLastGreen({ projectDir: uiDir, env }));
      },
      async build() {
        if (prepareSourceAssets) {
          await prepareSourceAssets({ uiPackageDir: uiDir, env, signal, inventoryPath });
          return { skipped: true };
        }
        await withExpoPreparationEnv(env, async (preparationEnv) => {
          const [
            { prepareUiSourcePluginInventory },
            { resolveBundledPluginUiArtifactsInputPaths },
            { UI_BROWSER_BUNDLE_PATHS },
          ] = await Promise.all([
            import(pathToFileURL(join(uiDir, 'scripts', 'ensureWorkspacePackagesBuilt.mjs')).href),
            import(pathToFileURL(join(uiDir, 'scripts', 'generateBundledPluginUiArtifacts.mjs')).href),
            import(pathToFileURL(join(uiDir, 'scripts', 'sourceUiAssetPaths.mjs')).href),
          ]);
          const inventoryInputs = resolveBundledPluginUiArtifactsInputPaths(inventoryPath);
          const preparePlugins = !inventoryInputs?.length || inventoryInputs.some(path => !existsSync(path));
          const prepareBrowserBundles = Object.values(UI_BROWSER_BUNDLE_PATHS)
            .some(relativePath => !existsSync(join(uiDir, relativePath)));
          await prepareUiSourcePluginInventory({
            uiPackageDir: uiDir,
            env: preparationEnv,
            preparePlugins,
            prepareBrowserBundles,
            signal,
          });
        });
        return { skipped: true };
      },
    },
  };
}

function expoRestartFailure(error) {
  if (error.code === 'EHERMESBUNDLE') {
    const { code, platform, line, column, modulePath } = error;
    return { code, reason: 'native_bundle_preflight_failed', platform, line, column, modulePath };
  }
  return { code: error.code ?? 'ESOURCERESTARTFAILED', reason: 'expo_startup_failed' };
}

export async function ensureDevExpoServer(options = {}) {
  const publishesRuntime = options.stackMode && options.runtimeStatePath && (options.startUi || options.startMobile);
  const publishStatus = async status => {
    if (publishesRuntime) await recordStackRuntimeUpdate(options.runtimeStatePath, { expo: { status } });
  };
  await publishStatus('starting');
  try {
    return await startDevExpoServer(options);
  } catch (error) {
    // Keep the startup result even when its diagnostic publication fails.
    await publishStatus('unavailable').catch(() => {});
    if (publishesRuntime) await publishSourceRestartFailure({ stackBaseDir: options.autostart.baseDir, runnerPid: process.pid,
      failure: expoRestartFailure(error),
    }).catch(() => {});
    throw error;
  }
}

async function startDevExpoServer({
  startUi,
  startMobile,
  uiDir,
  expoProjectDir = '',
  autostart,
  baseEnv,
  apiServerUrl,
  restart,
  stackMode,
  runtimeStatePath,
  stackName,
  envPath,
  children,
  spawnOptions = {},
  expoTailscale = false,
  isShuttingDown = () => false,
  quiet = false,
  workspacePrepared = false,
  prepareExpoWorkspace = ensureExpoWorkspacePrepared,
  hasUsableWorkspaceLastGreen = hasUsableExpoWorkspaceLastGreen,
} = {}) {
  const wantWeb = Boolean(startUi);
  const wantDevClient = Boolean(startMobile);
  if (!wantWeb && !wantDevClient) {
    return { ok: true, skipped: true, reason: 'disabled' };
  }

  const pinnedRevision = baseEnv?.HAPPIER_STACK_EXPO_PINNED_REVISION;
  const wantTailscale = resolveExpoTailscaleEnabled({ env: baseEnv, expoTailscale });
  const publicExpoPort = Number(baseEnv?.HAPPIER_STACK_EXPO_PUBLIC_PORT);
  const needsPublicExpoHost = wantDevClient && Number.isInteger(publicExpoPort) && publicExpoPort > 0;
  const tailscaleStatus = wantTailscale || needsPublicExpoHost
    ? await getTailscaleStatus({ env: baseEnv })
    : null;
  const expoTailscaleIp = tailscaleStatus?.available && tailscaleStatus?.ip ? tailscaleStatus.ip : '';

  const env = buildExpoDevEnv({
    baseEnv,
    apiServerUrl,
    wantDevClient,
    wantWeb,
    stackMode,
    stackName,
    expoTailscaleIp,
    expoPublicHost: expoTailscaleIp,
  });
  if (stackMode) {
    // The caller owns this infrastructure child. A coding session's inherited
    // bindings must not relabel Expo or another stack as its lifecycle owner.
    env.HAPPIER_STACK_PROCESS_KIND = 'expo';
    if (String(stackName ?? '').trim()) env.HAPPIER_STACK_STACK = String(stackName).trim();
    if (String(envPath ?? '').trim()) env.HAPPIER_STACK_ENV_FILE = String(envPath).trim();
  }
  env.HAPPIER_STACK_DEV_AUTO_REFRESH_DEPS = '1';
  const restartPolicy = resolveExpoRestartPolicy({ env, stackMode });
  let initialAttempt = 0;
  const retryStartup = async (start) => {
    for (;;) {
      if (isShuttingDown?.() === true) throw new DOMException('Expo startup cancelled', 'AbortError');
      try {
        return await start();
      } catch (error) {
        if (isShuttingDown?.() === true || !restartPolicy.enabled || restartPolicy.maxAttempts <= 0
          || error?.name === 'AbortError' || error?.retryable === false) {
          if (!quiet && isShuttingDown?.() !== true && error?.name !== 'AbortError') {
            const recovery = !restartPolicy.enabled ? 'supervision_disabled'
              : restartPolicy.maxAttempts <= 0 ? 'restart_attempts_disabled' : 'non_retryable';
            process.stderr.write(`[expo] Expo startup stopped (code=${error?.code ?? 'unknown'}, reason=${error?.observation?.reason ?? 'startup_failed'}, recovery=${recovery}); no automatic retry. Owner action or changed inputs required.\n`);
          }
          throw error;
        }
        initialAttempt++;
        const delayMs = computeExpoRestartDelayMs({ attempt: initialAttempt, policy: restartPolicy });
        if (!quiet) process.stderr.write(`[expo] Expo startup failed (${error instanceof Error ? error.message : String(error)}); retrying in ${Math.ceil(delayMs / 1000)}s (attempt ${initialAttempt}).\n`);
        await delay(delayMs);
        if (isShuttingDown?.() === true) throw error;
      }
    }
  };

  // Mobile config is needed for `--scheme` and for the app's environment.
  let scheme = '';
  if (wantDevClient) {
    const cfg = resolveMobileExpoConfig({ env });
    env.APP_ENV = cfg.appEnv;
    scheme = cfg.scheme;
  }

  const projectDir = String(expoProjectDir ?? '').trim() || uiDir;
  const paths = getExpoStatePaths({
    baseDir: autostart.baseDir,
    kind: STACK_EXPO_STATE_KINDS.dev,
    projectDir,
    stateFileName: 'expo.state.json',
  });
  const tmpDir = resolveExpoTmpDir({ env, defaultTmpDir: paths.tmpDir, kind: STACK_EXPO_STATE_KINDS.dev, projectDir });
  await ensureExpoIsolationEnv({ env, stateDir: paths.stateDir, expoHomeDir: paths.expoHomeDir, tmpDir });
  env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY = getExpoDevPluginUiInventoryPath(paths.stateDir);
  if (!workspacePrepared) await retryStartup(() => ensureDepsInstalled(uiDir, 'happier-ui', { env, quiet }));
  const running = await isStateProcessRunning(paths.statePath);
  const alreadyRunning = Boolean(running.running);
  let metroConfigInspection = null;
  const refreshMetroConfigInspection = async () => {
    try {
      metroConfigInspection = await inspectExpoMetroConfigState({ projectDir, state: running.state, env });
    } catch (error) {
      if (!quiet) {
        const detail = error instanceof Error ? error.message : String(error);
        // A config-inspection failure must not make the rest of the Stack unavailable.
        console.warn(`[local] expo: unable to inspect metro.config.js; preserving the current Expo lifecycle.\n${detail}`);
      }
    }
  };

  const prepareWorkspace = async () => {
    await withExpoPreparationEnv(env, async (preparationEnv) => {
      await prepareExpoWorkspace({ projectDir, env: preparationEnv, quiet });
    });
  };
  const prepareWorkspaceForAvailability = async () => await prepareWorkspaceComponentStartup({
    readLastGreen: async () => alreadyRunning || await hasUsableWorkspaceLastGreen({ projectDir, env }) ? { lastGreen: true } : null,
    prepare: prepareWorkspace,
  });
  if (restartPolicy.enabled && restartPolicy.maxAttempts > 0) {
    env.HAPPIER_STACK_EXPO_HEAP_GUARD = '1';
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --import=${JSON.stringify(new URL('./expo_heap_guard_preload.mjs', import.meta.url).href)}`.trim();
  }
  // Cold preparation and dependency repair belong to this same launch owner.
  // A failed attempt must not abandon Expo until another source edit arrives.
  if (!workspacePrepared) await retryStartup(prepareWorkspaceForAvailability);

  // Starters wait for an installer already writing the tree. Running Metro
  // never holds custody or delays a subsequent installer.
  const startPreparedExpo = async (env, initialAttempt) => {
    await waitForDependencyRefresh({ installDir: resolveDependencyInstallRoot(uiDir), env });
    if (isShuttingDown?.() === true) throw new DOMException('Expo startup cancelled', 'AbortError');
    // Preparation and an installer already in progress may publish a new
    // dependency generation. Select cache lifetime from the admitted inputs.
    await refreshMetroConfigInspection();
    let desiredApiServerUrl = normalizeApiServerUrl(env.EXPO_PUBLIC_HAPPIER_SERVER_URL || apiServerUrl);
    const cliHomeDir = (baseEnv?.HAPPIER_STACK_CLI_HOME_DIR ?? '').toString().trim();
    const stablePortMode = stackMode && wantsStablePortStrategy({
      env: baseEnv,
      strategyKey: 'HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY',
    });

    // Always publish runtime metadata when we can.
    const publishRuntime = async ({ pid, port, pinnedSource = null, status = 'ready', tailscaleForwarderPid = null, tailscaleIp = null, tailscaleEnabled = false }) => {
      if (!stackMode || !runtimeStatePath) return;
      const nPid = Number(pid);
      const nPort = Number(port);
      const nTsPid = Number(tailscaleForwarderPid);
      await recordStackRuntimeUpdate(runtimeStatePath, {
        processes: {
          expoForwardPid: null,
          expoPid: Number.isFinite(nPid) && nPid > 1 ? nPid : null,
          expoTailscaleForwarderPid: Number.isFinite(nTsPid) && nTsPid > 1 ? nTsPid : null,
        },
        expo: {
          status,
          pinnedSource,
          forwardedProducer: null,
          remoteTarget: null,
          port: Number.isFinite(nPort) && nPort > 0 ? nPort : null,
          // For now keep these populated for callers that still expect webPort/mobilePort.
          webPort: wantWeb && Number.isFinite(nPort) && nPort > 0 ? nPort : null,
          mobilePort: wantDevClient && Number.isFinite(nPort) && nPort > 0 ? nPort : null,
          webEnabled: wantWeb,
          devClientEnabled: wantDevClient,
          host: resolveExpoDevHost({ env }),
          scheme: wantDevClient ? scheme : null,
          tailscaleEnabled: Boolean(tailscaleEnabled),
          tailscaleIp: tailscaleIp ?? null,
        },
      }).catch(() => {});
    };

    const runningStateApiServerUrl = normalizeApiServerUrl(running.state?.apiServerUrl);
    const shouldRestartForApiServerMismatch =
      alreadyRunning &&
      !restart &&
      stackMode &&
      (wantWeb || wantDevClient) &&
      desiredApiServerUrl &&
      runningStateApiServerUrl !== desiredApiServerUrl;
    const shouldRestartForMetroConfigMismatch =
      alreadyRunning &&
      !restart &&
      metroConfigInspection?.current === false;
    // In stack mode, never adopt "running by port probe only" state. It may belong to a
    // different stack/session and has no reliable owned pid for lifecycle control.
    const shouldRestartForPortFallbackInStackMode =
      alreadyRunning &&
      !restart &&
      stackMode &&
      running.reason === 'port';
    const shouldRestartForTailscaleMismatch =
      alreadyRunning &&
      !restart &&
      wantTailscale &&
      Boolean(expoTailscaleIp) &&
      !Boolean(running.state?.tailscaleEnabled);
    const tailscaleForwarderPid = Number(running.state?.tailscaleForwarderPid);
    const hasRecordedTailscaleForwarder =
      Number.isFinite(tailscaleForwarderPid) && tailscaleForwarderPid > 1;
    const shouldRestartForDeadTailscaleForwarder =
      alreadyRunning &&
      !restart &&
      wantTailscale &&
      Boolean(expoTailscaleIp) &&
      Boolean(running.state?.tailscaleEnabled) &&
      (!hasRecordedTailscaleForwarder || !isPidAlive(tailscaleForwarderPid));
    const shouldReplaceRunningExpo =
      restart || Boolean(pinnedRevision) ||
      shouldRestartForApiServerMismatch ||
      shouldRestartForMetroConfigMismatch ||
      shouldRestartForPortFallbackInStackMode ||
      shouldRestartForTailscaleMismatch ||
      shouldRestartForDeadTailscaleForwarder;

    if (
      alreadyRunning &&
      !shouldReplaceRunningExpo
    ) {
      const statePid = Number(running.state?.pid);
      const pid = Number.isFinite(statePid) && statePid > 1 && isPidAlive(statePid) ? statePid : null;
      const port = Number(running.state?.port);

      // Capability check: refuse to spawn a second Expo, so if the existing process doesn't match the
      // requested capabilities we fail closed and instruct a restart with the superset.
      const stateWeb = Boolean(running.state?.webEnabled);
      const stateDevClient = Boolean(running.state?.devClientEnabled);
      const stateHasCaps = 'webEnabled' in (running.state ?? {}) || 'devClientEnabled' in (running.state ?? {});
      const missingWeb = wantWeb && stateHasCaps && !stateWeb;
      const missingDevClient = wantDevClient && stateHasCaps && !stateDevClient;
      if (missingWeb || missingDevClient) {
        throw new Error(
          `[expo] Expo already running for stack=${stackName}, but it does not match the requested mode.\n` +
            `- running: ${expoModeLabel({ wantWeb: stateWeb, wantDevClient: stateDevClient })}\n` +
            `- wanted:  ${expoModeLabel({ wantWeb, wantDevClient })}\n` +
            `Fix: re-run with --restart (and include --mobile if you need dev-client).`
        );
      }

      if (wantDevClient) await preflightNativeHermes({ port, projectDir, stateDir: paths.stateDir });
      await publishRuntime({
        pid,
        port,
        tailscaleEnabled: Boolean(running.state?.tailscaleEnabled),
        tailscaleForwarderPid: running.state?.tailscaleForwarderPid ?? null,
        tailscaleIp: running.state?.tailscaleIp ?? null,
      });
      return {
        ok: true,
        skipped: true,
        reason: 'already_running',
        pid: Number.isFinite(pid) && pid > 1 ? pid : null,
        port: Number.isFinite(port) ? port : null,
        mode: expoModeLabel({ wantWeb, wantDevClient }),
      };
    }

    if (shouldRestartForApiServerMismatch && !quiet) {
      // eslint-disable-next-line no-console
      console.log(
        `[local] expo: restarting to align API server URL (running=${runningStateApiServerUrl || 'unset'}, wanted=${desiredApiServerUrl}).`
      );
    }
    if (shouldRestartForMetroConfigMismatch && !quiet) {
      // eslint-disable-next-line no-console
      console.log('[local] expo: restarting because Metro configuration or installed dependencies changed since the running process was started.');
    }
    if (shouldRestartForTailscaleMismatch && !quiet) {
      // eslint-disable-next-line no-console
      console.log('[local] expo: restarting to enable Tailscale dev-client URLs.');
    }
    if (shouldRestartForDeadTailscaleForwarder && !quiet) {
      // eslint-disable-next-line no-console
      console.log('[local] expo: restarting to recover the Tailscale forwarder.');
    }

    const reservedMetroPorts = new Set();
    const readRecordedExpoProcessInstanceFingerprint = async (pid) => {
      const normalizedPid = Number(pid);
      if (!Number.isFinite(normalizedPid) || normalizedPid <= 1) return null;
      if (Number(running.state?.pid) === normalizedPid) {
        const expoStateFingerprint = String(running.state?.processInstanceFingerprint ?? '').trim();
        if (expoStateFingerprint) return expoStateFingerprint;
      }
      if (!runtimeStatePath) return null;
      const runtimeState = await readStackRuntimeStateFile(runtimeStatePath).catch(() => null);
      return getStackRuntimeProcessInstanceFingerprint(runtimeState, 'expoPid', normalizedPid);
    };

    const expoBin = await resolveExpoBin(uiDir);
    if (!(await pathExists(expoBin))) {
      const error = new Error(`Expo executable is missing: ${expoBin}`);
      error.code = 'ENOENT';
      error.path = expoBin;
      throw error;
    }

    const prevPid = Number(running.state?.pid);
    const previousExpoChild = stablePortMode ? children.findLast(
      child => child.pid === prevPid && child.exitCode === null && child.signalCode === null,
    ) : undefined;
    if ((shouldReplaceRunningExpo || previousExpoChild) && running.state?.pid) {
      const prevPort = Number(running.state?.port);
      const prevPidAlive = Number.isFinite(prevPid) && prevPid > 1 && isPidAlive(prevPid);
      if (prevPidAlive) {
        const res = await killProcessGroupOwnedByStack(prevPid, {
          stackName,
          envPath,
          cliHomeDir,
          label: 'expo',
          json: true,
          processInstanceFingerprint: await readRecordedExpoProcessInstanceFingerprint(prevPid),
          recordedStartedAt: running.state?.startedAt,
        });
        if (!res.killed) {
          // eslint-disable-next-line no-console
          console.warn(
            `[local] expo: previous Expo pid=${prevPid} stop did not complete (reason=${res.reason ?? 'unknown'}, signal=${res.signal ?? 'none'}).\n` +
              (stablePortMode
                ? `[local] expo: stable port ${prevPort} remains pinned; replacement requires conclusive availability.`
                : `[local] expo: replacement requires an available port.`)
          );
          if (!stablePortMode && Number.isFinite(prevPort) && prevPort > 0
            && !(await isTcpPortFree(prevPort, { host: '127.0.0.1' }))) {
            reservedMetroPorts.add(prevPort);
          }
        }
      }
    }

    const forcedPortRaw = (baseEnv?.HAPPIER_STACK_EXPO_DEV_PORT ?? '').toString().trim();
    const forcedPortNum = Number(forcedPortRaw);
    const hasForcedPort = forcedPortRaw && Number.isFinite(forcedPortNum) && forcedPortNum > 0;

    // OS liveness and stop results can settle ahead of the tracked child's exit.
    // Stable-port admission takes the remaining wait from its existing budget.
    const previousChildExit = previousExpoChild?.exitCode === null && previousExpoChild.signalCode === null
      ? new AbortController()
      : null;
    const onPreviousChildExit = () => previousChildExit.abort();
    if (previousChildExit) previousExpoChild.once('exit', onPreviousChildExit);
    const metroSelection = await selectExpoDevMetroPort({
      env: baseEnv,
      stackMode,
      stackName,
      reservedPorts: reservedMetroPorts,
      previousChildExitSignal: previousChildExit?.signal,
      onStableOccupied: async ({ observation }) => {
        const needle = `__UNSAFE_EXPO_HOME_DIRECTORY=${paths.expoHomeDir}`;
        const candidates = await listPidsWithEnvNeedle(needle);
        const listenerPids = new Set((observation.pids ?? []).map(Number));
        for (const pid of candidates) {
          if (!listenerPids.has(Number(pid))) continue;
          // eslint-disable-next-line no-await-in-loop
          await killProcessGroupOwnedByStack(pid, {
            stackName,
            envPath,
            cliHomeDir,
            label: 'expo stable-port listener',
            json: true,
            signal: 'SIGTERM',
            graceMs: 800,
            processInstanceFingerprint: await readRecordedExpoProcessInstanceFingerprint(pid),
            recordedStartedAt: Number(running.state?.pid) === Number(pid) ? running.state?.startedAt : null,
          });
        }
      },
    }).finally(() => previousExpoChild?.off('exit', onPreviousChildExit));
    const metroPort = metroSelection.port;

    if (stackMode && envPath && hasForcedPort && forcedPortNum !== metroPort) {
      if (!quiet) {
        // eslint-disable-next-line no-console
        console.warn(
          `[local] expo: requested metro port ${forcedPortNum} is not available; using ${metroPort}.\n` +
            `[local] expo: updating ${envPath} so future runs keep stable ports.`
        );
      }
      await ensureEnvFileUpdated({
        envPath,
        updates: [{ key: 'HAPPIER_STACK_EXPO_DEV_PORT', value: String(metroPort) }],
      }).catch(() => {});
    }
    env.RCT_METRO_PORT = String(metroPort);
    env.HAPPIER_STACK_EXPO_DEV_PORT = String(metroPort);
    const host = resolveExpoDevHost({ env });
    const baseClearCache = wantsExpoClearCache({ env: baseEnv || process.env });
    const buildStartArgs = () => buildExpoStartArgs({
      port: metroPort,
      host,
      wantWeb,
      wantDevClient,
      scheme,
      clearCache: baseClearCache,
    });
    const args = buildStartArgs();

    if (!quiet) {
      // eslint-disable-next-line no-console
      console.log(`[local] expo: starting Expo (${expoModeLabel({ wantWeb, wantDevClient })}, metro port=${metroPort}, host=${host})`);
    }

    let tailscaleResult = null;
    if (wantTailscale) {
      tailscaleResult = await startExpoTailscaleForwarder({
        metroPort,
        baseEnv,
        stackName,
        children,
        tailscaleStatus,
        expoHost: host,
      });
      if (tailscaleResult.ok && tailscaleResult.proxyUrl) {
        env.EXPO_PACKAGER_PROXY_URL = tailscaleResult.proxyUrl;
        desiredApiServerUrl = normalizeApiServerUrl(env.EXPO_PUBLIC_HAPPIER_SERVER_URL || apiServerUrl);
      } else if (!tailscaleResult.ok && !quiet) {
        // eslint-disable-next-line no-console
        console.warn(`[local] expo: Tailscale forwarder not started: ${tailscaleResult.error}`);
      }
    }

    // Some auth flows historically passed `stdio: ['ignore','ignore','ignore']` which drops Expo output entirely.
    // For reliability, treat that as "use default pipes" so errors remain debuggable (and verbose can stream).
    const normalizedSpawnOptions = resolveExpoSpawnOptions({
      autostartBaseDir: autostart?.baseDir,
      spawnOptions,
    });
    if (normalizedSpawnOptions.teeFile) {
      await mkdir(dirname(normalizedSpawnOptions.teeFile), { recursive: true });
    }
    const diagnosticDir = join(autostart.baseDir, 'logs');
    await mkdir(diagnosticDir, { recursive: true });
    const stdio = normalizedSpawnOptions.stdio;
    if (Array.isArray(stdio) && stdio[1] === 'ignore' && stdio[2] === 'ignore') {
      delete normalizedSpawnOptions.stdio;
    }
    const userOnLine = typeof normalizedSpawnOptions.onLine === 'function' ? normalizedSpawnOptions.onLine : null;
    delete normalizedSpawnOptions.onLine;
    const tailscaleEnabled = Boolean(tailscaleResult?.ok && tailscaleResult?.proxyUrl);

    const writeSupervisorLine = (line) => {
      if (quiet) return;
      process.stderr.write(`[expo] ${line}\n`);
    };

    const writeExpoState = async (proc, pinnedSource) => {
      await publishRuntime({
        pid: proc.pid,
        pinnedSource,
        port: metroPort,
        status: 'starting',
        tailscaleForwarderPid: tailscaleResult?.pid ?? null,
        tailscaleIp: tailscaleResult?.tailscaleIp ?? null,
        tailscaleEnabled,
      });

      await writePidState(paths.statePath, {
        pid: proc.pid,
        port: metroPort,
        uiDir,
        projectDir,
        startedAt: new Date().toISOString(),
        webEnabled: wantWeb,
        devClientEnabled: wantDevClient,
        host,
        apiServerUrl: desiredApiServerUrl || null,
        metroConfigFingerprint: metroConfigInspection?.currentFingerprint ?? null,
        pluginUiInventoryPath: env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY,
        scheme: wantDevClient ? scheme : null,
        tailscaleEnabled,
        tailscaleForwarderPid: tailscaleResult?.pid ?? null,
        tailscaleIp: tailscaleResult?.tailscaleIp ?? null,
        stackName,
        envPath,
        cliHomeDir,
      });
    };

    const clearRuntimeIfCurrent = async (pid) => {
      if (!stackMode || !runtimeStatePath) return;
      const runtimeState = await readStackRuntimeStateFile(runtimeStatePath).catch(() => null);
      if (!runtimeState) return;
      const currentPid = Number(runtimeState?.processes?.expoPid);
      if (!Number.isFinite(currentPid) || currentPid <= 1 || currentPid !== Number(pid)) {
        return;
      }
      await recordStackRuntimeUpdate(runtimeStatePath, {
        processes: {
          expoPid: null,
          expoTailscaleForwarderPid: null,
        },
        expo: {
          status: 'unavailable',
          port: null,
          webPort: null,
          mobilePort: null,
          tailscaleEnabled: false,
          tailscaleIp: null,
        },
      }).catch(() => {});
    };

    const requireSpawnedProcess = async (proc) => {
      const pid = Number(proc?.pid);
      if (Number.isFinite(pid) && pid > 1) {
        return proc;
      }
      const completion = await proc?.completion;
      throw completion?.error ?? new Error('Expo process failed to spawn without reporting an error.');
    };

    let closed = false;
    let restartTimer = null;
    let restartOperation = null;
    let ownedExpoProc = null;
    let exitOperation = null;
    let placementRetired = false;
    let spawnedBefore = false;
    let retirementOperation = Promise.resolve();
    const restartAbort = new AbortController();
    // Metro reports each Plugin UI publication; retire superseded graphs after it.
    const pluginUiRetirement = createPluginUiRetirement({
      reap: () => reapExpoPluginUiArtifacts({ projectDir, inventoryPath: env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY,
        signal: restartAbort.signal }),
      onError: () => writeSupervisorLine('Plugin UI retirement deferred: cleanup unavailable.'),
    });
    const stopping = () => closed || isShuttingDown?.() === true;
    const scheduleRestart = (restartAttempt) => {
      if (stopping()) return;
      clearTimeout(restartTimer);
      const delayMs = computeExpoRestartDelayMs({ attempt: restartAttempt, policy: restartPolicy });
      restartTimer = setTimeout(() => {
        restartTimer = null;
        runScheduledRestart({ restartAttempt });
      }, delayMs);
      restartTimer.unref?.();
    };

    function runScheduledRestart({ restartAttempt }) {
      if (stopping()) {
        return;
      }
      const operation = spawnTrackedExpo({ restartAttempt }).catch((error) => {
        scheduleRetryAfterSpawnFailure({
          failedAttempt: restartAttempt,
          error,
        });
      });
      restartOperation = operation;
      void operation.then(() => {
        if (restartOperation === operation) restartOperation = null;
      });
    }

    function scheduleRetryAfterSpawnFailure({ failedAttempt, error }) {
      if (stopping()) {
        return;
      }
      if (error?.retryable === false) {
        writeSupervisorLine(`Expo restart refused: ${error.message}`);
        if (stackMode) void publishSourceRestartFailure({ stackBaseDir: autostart.baseDir, runnerPid: process.pid,
          failure: expoRestartFailure(error),
        }).catch(() => {});
        return;
      }
      const nextAttempt = failedAttempt + 1;
      const delayMs = computeExpoRestartDelayMs({ attempt: nextAttempt, policy: restartPolicy });
      writeSupervisorLine(
        `Expo restart failed (${error instanceof Error ? error.message : String(error)}); retrying in ${Math.ceil(delayMs / 1000)}s (attempt ${nextAttempt}).`
      );
      scheduleRestart(nextAttempt);
    }

    const spawnTrackedExpo = async ({ restartAttempt = 0 } = {}) => {
      // Supervisor restarts share this admission with initial startup, so a
      // dependency/configuration transition also retires its old cache root.
      const installDir = resolveDependencyInstallRoot(uiDir);
      await waitForDependencyRefresh({ installDir, env, signal: restartAbort.signal });
      if (stopping()) throw new DOMException('Expo startup cancelled', 'AbortError');
      await refreshMetroConfigInspection();
      const pinnedSource = pinnedRevision ? await inspectPinnedExpoSource({ revision: pinnedRevision, installDir, env }) : null;
      const metroGenerationRoot = resolveExpoMetroGenerationRoot({ installDir });
      if (metroGenerationRoot) env.HAPPIER_UI_METRO_GENERATION_ROOT = metroGenerationRoot;
      else delete env.HAPPIER_UI_METRO_GENERATION_ROOT;
      const currentFingerprint = metroConfigInspection?.currentFingerprint;
      const metroCacheRoot = resolveExpoMetroCacheRoot({ tmpDir, currentFingerprint });
      if (metroCacheRoot) {
        env.HAPPIER_UI_METRO_CACHE_ROOT = metroCacheRoot;
        env.HAPPIER_UI_METRO_CACHE_IDENTITY = currentFingerprint;
        await mkdir(metroCacheRoot, { recursive: true });
      }
      const outputTracker = createExpoCrashOutputTracker();
      let supervisedProc = null;
      let quietHeapRecycle = false;
      const attachSupervision = (proc) => {
        supervisedProc = proc;
        const runStartedAtMs = Date.now();
        const onExit = (code, signal) => {
          const runEndedAtMs = Date.now();
          exitOperation = (async () => {
            // The process boundary closes only after its pipes and tee settle.
            // Never overlap a replacement with a child still being retired.
            await proc.completion;
            await clearRuntimeIfCurrent(proc.pid);
            if (placementRetired) return;
            if (stopping() || !restartPolicy.enabled || restartPolicy.maxAttempts <= 0) {
              if (stackMode) await publishSourceRestartFailure({
                stackBaseDir: autostart.baseDir, runnerPid: process.pid,
                failure: { code: 'ESOURCERESTARTEXPOEXITED', reason: 'expo_exited', exitCode: code, signal },
              });
              return;
            }
            // A replacement that survives the same bounded stability window used by the session-runner
            // supervisor starts a fresh crash cycle. Rapid crash loops still consume one shared budget.
            const attemptBeforeExit =
              runEndedAtMs - runStartedAtMs >= restartPolicy.stabilityWindowMs
                ? 0
                : restartAttempt;
            const nextAttempt = quietHeapRecycle ? 0 : attemptBeforeExit + 1;
            const delayMs = computeExpoRestartDelayMs({ attempt: nextAttempt, policy: restartPolicy });
            writeSupervisorLine(
              quietHeapRecycle
                ? `Metro quiet heap recycle completed; restarting in ${Math.ceil(delayMs / 1000)}s.`
                : `Expo exited unexpectedly (${describeExpoTermination({ code, signal, outputTracker })}); restarting in ${Math.ceil(delayMs / 1000)}s (attempt ${nextAttempt}).`
            );
            scheduleRestart(nextAttempt);
          })().catch(error => writeSupervisorLine(`Expo exit cleanup failed: ${error.message}`));
        };
        if (proc.exitCode !== null || proc.signalCode !== null) onExit(proc.exitCode, proc.signalCode);
        else proc.once('exit', onExit);
        // A busy Metro may stop answering HTTP while bundling. Its exit is
        // the crash fact; a readiness timeout does not authorize termination.
      };
      const proc = await expoSpawn({
        label: 'expo',
        dir: uiDir,
        projectDir,
        args,
        // Capture the failing isolate without raising the configured heap
        // limit. Keep these options on Metro, not workspace preparation tools.
        env: {
          ...env,
          NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --heapsnapshot-near-heap-limit=1 --diagnostic-dir=${JSON.stringify(diagnosticDir)}`.trim(),
        },
        signal: restartAbort.signal,
        workspacePrepared: true,
        onSpawned: async (proc, readiness) => {
          await requireSpawnedProcess(proc);
          supervisedProc = proc;
          ownedExpoProc = proc;
          children.push(proc);
          await writeExpoState(proc, pinnedSource);
        },
        options: {
          ...normalizedSpawnOptions,
          onLine: (event) => {
            outputTracker.observeLine(event);
            if (!quietHeapRecycle && supervisedProc && event.stream === 'stdout'
              && event.line.startsWith(EXPO_HEAP_RECYCLE_PREFIX) && !stopping()) {
              const state = JSON.parse(event.line.slice(EXPO_HEAP_RECYCLE_PREFIX.length));
              quietHeapRecycle = true;
              writeSupervisorLine(`Metro heap ${state.usedHeapBytes} bytes reached watermark ${state.thresholdBytes} of configured limit ${state.heapLimitBytes}; no in-flight HTTP requests, recycling owned pid=${supervisedProc.pid}.`);
              void killProcessTree(supervisedProc, 'SIGTERM').catch(error => writeSupervisorLine(`Metro heap recycle failed: ${error.message}`));
            }
            if (env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY && event.stream === 'stdout' && !stopping()) {
              pluginUiRetirement.observeLine(event.line);
            }
            userOnLine?.(event);
          },
        },
        quiet,
      }).catch(async error => {
        // expoSpawn retires a child whose publication failed. Its caller owns
        // this retry; attaching an exit retry too would create two supervisors.
        await supervisedProc?.completion;
        throw error;
      });
      await requireSpawnedProcess(proc);
      const retirementAbort = new AbortController();
      void proc.completion.then(() => retirementAbort.abort(), () => retirementAbort.abort());
      const readinessSignal = AbortSignal.any([restartAbort.signal, retirementAbort.signal]);
      const readinessOperation = waitForExpoMetroRunning({ port: metroPort, env, signal: readinessSignal });
      if (wantDevClient) {
        try {
          const readiness = await readinessOperation;
          if (!readiness.ok) throw new Error(`Native Metro unavailable before Hermes preflight (${readiness.reason})`);
          await preflightNativeHermes({ port: metroPort, projectDir, stateDir: paths.stateDir, signal: readinessSignal });
        } catch (error) {
          await killProcessTree(proc, 'SIGTERM').catch(cleanupError => writeSupervisorLine(`Metro cleanup failed: ${cleanupError.message}`));
          await proc.completion;
          await clearRuntimeIfCurrent(proc.pid);
          throw error;
        }
      }
      attachSupervision(proc);
      // Retirement is maintenance, never a Metro startup prerequisite. The
      // existing readiness owner settles it; the reaper still pins live graphs.
      {
        // One Metro readiness operation owns both the pushed runtime result
        // and downstream Plugin UI retirement. Borrowers consume its result.
        retirementOperation = readinessOperation.then(async readiness => {
          if (readiness.reason === 'aborted') return;
          if (stackMode && runtimeStatePath) await recordStackRuntimeUpdate(runtimeStatePath, {
            expo: { status: readiness.ok ? 'ready' : 'unavailable' },
          });
          if (readiness.ok && stackMode) await completeSourceRestart({ stackBaseDir: autostart.baseDir, runnerPid: process.pid });
          if (readiness.ok && metroCacheRoot) {
            // The host process census is maintenance. Keep it out of startup and placement transitions.
            void reapExpoMetroCacheGenerations({ tmpDir, currentFingerprint })
              .catch(error => writeSupervisorLine(`Metro cache cleanup deferred: ${error.message}`));
          }
          if (readiness.ok && env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY) await pluginUiRetirement.request();
          else writeSupervisorLine('Plugin UI retirement deferred: Metro readiness unavailable.');
        }).catch(() => writeSupervisorLine('Plugin UI retirement deferred: cleanup unavailable.'));
      }
      if (restartAttempt > 0 || spawnedBefore) process.stderr.write('[expo] dev Expo restarted (auto)\n');
      spawnedBefore = true;
      return proc;
    };

    // Run the Expo CLI from the runner dir (where deps/bins live), but target the actual Expo project dir.
    const proc = await spawnTrackedExpo({ restartAttempt: initialAttempt });

    const close = async () => {
      closed = true;
      clearTimeout(restartTimer);
      restartAbort.abort();
      // Replacement observes any retry already admitted by this owner.
      await restartOperation;
      await retirementOperation;
      await pluginUiRetirement.idle();
    };
    return {
      ok: true,
      skipped: false,
      pid: proc.pid,
      port: metroPort,
      proc,
      mode: expoModeLabel({ wantWeb, wantDevClient }),
      tailscale: tailscaleResult ?? null,
      close,
      retire: async () => {
        placementRetired = true;
        await close();
        for (const child of [ownedExpoProc, tailscaleResult?.proc]) {
          if (!child || child.exitCode != null || child.signalCode != null) continue;
          const result = await killProcessTree(child, 'SIGTERM');
          if (!result.ok && child.exitCode == null && child.signalCode == null) {
            throw Object.assign(new Error(`[expo] owned process retirement failed (${result.reason})`),
              { code: 'EEXPORETIREFAILED' });
          }
          await child.completion;
        }
        await exitOperation;
      },
    };
  };

  return await retryStartup(() => startPreparedExpo(env, initialAttempt));
}
