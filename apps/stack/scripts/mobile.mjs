import './utils/env/env.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from './utils/cli/args.mjs';
import { run, runCapture, spawnProc } from './utils/proc/proc.mjs';
import { getComponentDir, getComponentRepoDir, getDefaultAutostartPaths, getRootDir } from './utils/paths/paths.mjs';
import { ensureDepsInstalled, requireDir } from './utils/proc/pm.mjs';
import { printResult, wantsHelp, wantsJson } from './utils/cli/cli.mjs';
import { ensureExpoIsolationEnv, getExpoStatePaths, resolveExpoTmpDir, STACK_EXPO_STATE_KINDS } from './utils/expo/expo.mjs';
import { resolveServerUrls } from './utils/server/urls.mjs';
import { resolveMobileExpoConfig } from './utils/mobile/config.mjs';
import { resolveStackContext } from './utils/stack/context.mjs';
import { expoExec } from './utils/expo/command.mjs';
import { ensureReactNativeLibsodiumNativeBuild } from './utils/expo/libsodiumNativeBuild.mjs';
import { ensureReactNativeSkiaIosBinaries } from './utils/expo/skiaPrebuiltBinaries.mjs';
import { ensureDevExpoServer, resolveExpoTailscaleEnabled } from './utils/dev/expo_dev.mjs';
import { resolveMobileReachableServerUrl } from './utils/server/mobile_api_url.mjs';
import {
  patchIosXcodeProjectsForSigningAndIdentity,
  repairDuplicateNamedIosTargets,
  resolveIosAppXcodeProjects,
} from './utils/mobile/ios_xcodeproj_patch.mjs';
import { pickMetroPort, resolveStablePortStart } from './utils/expo/metro_ports.mjs';
import { runIosProfilingRuntime } from './utils/mobile/ios_profiling_runtime.mjs';
import { verifyIosPodfilePropertiesForMobileBuild } from './utils/mobile/ios_podfile_properties.mjs';
import {
  clearAndroidGeneratedBuildState,
  shouldClearAndroidNativeBuildState,
} from './utils/mobile/android_generated_build_state.mjs';
import { withoutSourceRunnerPublicKey } from '../../../scripts/pipeline/release/lib/source-runner-trust-root.mjs';

/**
 * Mobile dev helper for the Happier UI Expo app (typically `apps/ui`).
 *
 * Goals:
 * - Avoid editing upstream config files in-place.
 * - Ensure the QR/deeplink opens the *dev build* even if the App Store app is installed.
 *
 * Usage:
 *   hstack mobile
 *   hstack mobile --host=lan
 *   hstack mobile --scheme=happier-internaldev
  *   hstack mobile --no-metro
 *   hstack mobile --run-ios --device="Your iPhone"
 */

async function main() {
  const argv = process.argv.slice(2);
  const { flags, kv } = parseArgs(argv);
  const json = wantsJson(argv, { flags });
  const restart = flags.has('--restart');

  if (wantsHelp(argv, { flags })) {
    printResult({
      json,
      data: {
        flags: [
          '--host=lan|localhost|tunnel',
          '--port=8081',
          '--scheme=<url-scheme>',
          '--ios-bundle-id=<bundle-id>',
          '--ios-app-name=<name>',
          '--android-package=<package-name>',
          '--app-env=development|production',
          '--prebuild [--platform=ios|all] [--clean]',
          '--run-ios [--device=<id-or-name>] [--configuration=Debug|Release]',
          '--profiling-runtime',
          '--run-android [--device=<id-or-name>]',
          '--metro / --no-metro',
          '--expo-tailscale',
          '--restart',
          '--no-signing-fix',
        ],
        json: true,
      },
      text: [
        '[mobile] usage:',
        '  hstack mobile [--host=lan|localhost|tunnel] [--port=8081] [--scheme=...] [--json]',
        '  hstack mobile --restart   # force-restart Metro for this stack/worktree',
        '  hstack mobile --run-ios [--device=...] [--configuration=Debug|Release]',
        '  hstack mobile --prebuild --run-ios --profiling-runtime [--device=<simulator-udid>]',
        '  hstack mobile --run-android [--device=...]',
        '  hstack mobile --prebuild [--platform=ios|all] [--clean]',
        '  hstack mobile --no-metro   # just build/install (if --run-ios) without starting Metro',
        '',
        'Notes:',
        '- This script is designed to avoid editing upstream UI config in-place.',
        '- If you explicitly set HAPPIER_PUBLIC_SERVER_URL (or HAPPIER_STACK_SERVER_URL as a fallback), it bakes that URL into the app via EXPO_PUBLIC_HAPPY_SERVER_URL.',
      ].join('\n'),
    });
    return;
  }

  const rootDir = getRootDir(import.meta.url);
  const uiRepoDir = getComponentDir(rootDir, 'happier-ui');
  const uiRepoRoot = getComponentRepoDir(rootDir, 'happier-ui');
  await requireDir('happier-ui', uiRepoDir);
  const dependencyInstallEnv = {
    ...process.env,
    SKIP_SKIA_DOWNLOAD: process.env.SKIP_SKIA_DOWNLOAD || '1',
  };
  await ensureDepsInstalled(uiRepoDir, 'happier-ui', { env: dependencyInstallEnv });
  const happyDir = uiRepoDir;

  // Happy monorepo layouts (historical):
  // - legacy: <happyDir>/expo-app (split-repo era)
  // - current: <happyDir>/apps/ui (monorepo packages/)
  //
  // `hstack mobile` should operate on the Expo project root, not the monorepo root.
  const packagesAppDir = join(uiRepoDir, 'apps', 'ui');
  const legacyExpoAppDir = join(uiRepoDir, 'expo-app');
  const uiDir = existsSync(join(packagesAppDir, 'app.config.js'))
    ? packagesAppDir
    : existsSync(join(legacyExpoAppDir, 'package.json'))
      ? legacyExpoAppDir
      : uiRepoDir;

  async function readXcdeviceList() {
    if (process.platform !== 'darwin') {
      return [];
    }
    const raw = await runCapture('xcrun', ['xcdevice', 'list'], { cwd: uiRepoDir, env: process.env });
    const start = raw.indexOf('[');
    const jsonText = start >= 0 ? raw.slice(start) : raw;
    const parsed = JSON.parse(jsonText);
    return Array.isArray(parsed) ? parsed : [];
  }

  // Default to a dev bundle identifier/scheme that is distinct from the App Store build so iOS opens
  // the dev build instead of the App Store app when scanning QR/deeplinks.
  const appEnv = process.env.APP_ENV ?? kv.get('--app-env') ?? 'development';
  const host = kv.get('--host') ?? process.env.HAPPIER_STACK_MOBILE_HOST ?? 'lan';
  const expoTailscale = flags.has('--expo-tailscale') || resolveExpoTailscaleEnabled({ env: process.env });
  const portFromArg = kv.get('--port') ?? '';
  const portFromEnv = process.env.HAPPIER_STACK_MOBILE_PORT ?? '';
  const portRaw = portFromArg || portFromEnv || '8081';
  // Default behavior:
  // - `hstack mobile` starts Metro and keeps running.
  // - `hstack mobile --run-ios` / `hstack mobile:ios` just builds/installs and exits (unless --metro is provided).
  const shouldStartMetro =
    flags.has('--metro') ||
    (!flags.has('--no-metro') && !flags.has('--run-ios') && !flags.has('--run-android') && !flags.has('--prebuild'));
  const profilingRuntime = flags.has('--profiling-runtime') || flags.has('--profiling');

  // A native build bundles the app; only the source web builder may compile in a source Runner key.
  const env = withoutSourceRunnerPublicKey({
    ...dependencyInstallEnv,
    APP_ENV: appEnv,
  });

  const cfgBase = resolveMobileExpoConfig({ env });
  const iosAppName = (kv.get('--ios-app-name') ?? cfgBase.iosAppName ?? '').toString();
  const iosBundleId = (kv.get('--ios-bundle-id') ?? cfgBase.iosBundleId ?? '').toString();
  const androidPackage = (kv.get('--android-package') ?? cfgBase.androidPackage ?? '').toString();
  const scheme = (kv.get('--scheme') ?? cfgBase.scheme ?? iosBundleId).toString();

  const autostart = getDefaultAutostartPaths();
  const stackCtx = resolveStackContext({ env, autostart });
  const { stackMode, runtimeStatePath, stackName, envPath } = stackCtx;

  // Expo CLI resolves a Metro port early, but it won't actually bind it until late in the native build.
  // If we stick to the default 8081, builds are much more likely to fail late if another Metro/Expo claims 8081 mid-build.
  //
  // Strategy:
  // - If the user explicitly sets --port or HAPPIER_STACK_MOBILE_PORT, honor it.
  // - Otherwise pick a stable, collision-resistant port in a higher range for build-only steps.
  const needsNativeBuildPort = flags.has('--prebuild') || flags.has('--run-ios') || flags.has('--run-android');
  if (needsNativeBuildPort) {
    const forcedPort = (portFromArg || portFromEnv).toString().trim();
    const stableKey = (stackMode && stackName ? stackName : '') || iosBundleId || scheme || 'happier';
    const startPort = resolveStablePortStart({
      env,
      stackName: stableKey,
      baseKey: 'HAPPIER_STACK_MOBILE_BUILD_PORT_BASE',
      rangeKey: 'HAPPIER_STACK_MOBILE_BUILD_PORT_RANGE',
      defaultBase: 19000,
      defaultRange: 10000,
    });
    const metroPort = await pickMetroPort({ startPort, forcedPort, host: '127.0.0.1' });
    env.RCT_METRO_PORT = String(metroPort);
    env.EXPO_PACKAGER_PORT = String(metroPort);
  }

  // Ensure the built iOS app registers the same scheme we use for dev-client QR links.
  // (Happy app reads EXPO_APP_SCHEME in app.config.js; default remains unchanged when unset.)
  env.EXPO_APP_SCHEME = scheme;
  // Ensure the app display name + bundle id are consistent with what we install.
  // (app.config.js keeps upstream defaults unless these are explicitly set.)
  if (iosAppName && iosAppName.trim()) {
    env.EXPO_APP_NAME = iosAppName.trim();
  }
  if (iosBundleId && iosBundleId.trim()) {
    env.EXPO_APP_BUNDLE_ID = iosBundleId.trim();
  }
  if (androidPackage && androidPackage.trim()) {
    env.EXPO_ANDROID_PACKAGE = androidPackage.trim();
  }

  // Always isolate Expo home + TMPDIR to avoid cross-worktree cache pollution (and to keep sandbox runs contained).
  const expoPaths = getExpoStatePaths({
    baseDir: autostart.baseDir,
    kind: STACK_EXPO_STATE_KINDS.dev,
    projectDir: uiDir,
    stateFileName: 'expo.state.json',
  });
  const tmpDir = resolveExpoTmpDir({ env, defaultTmpDir: expoPaths.tmpDir, kind: STACK_EXPO_STATE_KINDS.dev, projectDir: uiDir });
  await ensureExpoIsolationEnv({
    env,
    stateDir: expoPaths.stateDir,
    expoHomeDir: expoPaths.expoHomeDir,
    tmpDir,
  });

  // Allow happy-stacks to define the default server URL baked into the app bundle.
  // This is read by the app via `process.env.EXPO_PUBLIC_HAPPY_SERVER_URL`.
  const allowEnableTailscale =
    !stackMode || stackName === 'main' || (env.HAPPIER_STACK_TAILSCALE_SERVE ?? '0').toString().trim() === '1';
  const resolvedUrls = await resolveServerUrls({ env, allowEnable: allowEnableTailscale });
  const serverPort = resolvedUrls.serverPort;
  if (resolvedUrls.publicServerUrl && !env.EXPO_PUBLIC_HAPPY_SERVER_URL) {
    env.EXPO_PUBLIC_HAPPY_SERVER_URL = resolvedUrls.publicServerUrl;
  }
  if (env.EXPO_PUBLIC_HAPPY_SERVER_URL) {
    env.EXPO_PUBLIC_HAPPY_SERVER_URL = resolveMobileReachableServerUrl({
      env,
      serverUrl: env.EXPO_PUBLIC_HAPPY_SERVER_URL,
      serverPort,
    });
  }

  if (json) {
    printResult({
      json,
      data: {
        ok: true,
        uiDir,
        appEnv,
        iosAppName,
        iosBundleId,
        scheme,
        host,
        port: portRaw,
        shouldPrebuild: flags.has('--prebuild'),
        shouldRunIos: flags.has('--run-ios'),
        profilingRuntime,
        shouldStartMetro,
        expoTailscale,
        expoPublicHappyServerUrl: env.EXPO_PUBLIC_HAPPY_SERVER_URL ?? '',
      },
    });
    return;
  }

  const shouldPrebuild = flags.has('--prebuild');
  if (shouldPrebuild) {
    const platform = kv.get('--platform') ?? 'ios';
    const shouldClean = flags.has('--clean');
    // Prebuild can fail during `pod install` if deployment target mismatches.
    // We skip installs, patch deployment target + RN build mode, then run `pod install` ourselves.
    const prebuildArgs = ['prebuild', '--no-install', '--platform', platform];
    if (shouldClean) {
      prebuildArgs.push('--clean');
    }
    // Run Expo from the monorepo deps (runnerDir=happyDir), but target the Expo project (projectDir=uiDir).
    await expoExec({ dir: happyDir, projectDir: uiDir, args: prebuildArgs, env, ensureDepsLabel: 'happy' });

    // Verify the iOS props the Expo config owns, if iOS was generated.
    if (platform === 'ios' || platform === 'all') {
      const fs = await import('node:fs/promises');
      await verifyIosPodfilePropertiesForMobileBuild({ uiDir });

      const iosProjects = await resolveIosAppXcodeProjects({ uiDir });
      for (const project of iosProjects) {
        try {
          const raw = await fs.readFile(project.pbxprojPath, 'utf-8');
          const next = raw
            .replaceAll('IPHONEOS_DEPLOYMENT_TARGET = 15.1;', 'IPHONEOS_DEPLOYMENT_TARGET = 16.4;')
            .replaceAll('IPHONEOS_DEPLOYMENT_TARGET = 16.0;', 'IPHONEOS_DEPLOYMENT_TARGET = 16.4;');
          if (next !== raw) {
            await fs.writeFile(project.pbxprojPath, next, 'utf-8');
          }
        } catch {
          // ignore missing/invalid pbxproj; Expo will surface actionable errors if needed
        }
      }

      const duplicateTargetRepairs = await repairDuplicateNamedIosTargets({ uiDir, targetName: 'ExpoWidgetsTarget' });
      for (const repair of duplicateTargetRepairs) {
        console.log(`[mobile] repaired ${repair.removedTargetCount} duplicate ExpoWidgetsTarget entries in ${repair.project}.xcodeproj`);
      }

      await ensureReactNativeSkiaIosBinaries({ runnerDir: happyDir, projectDir: uiDir, env });
      await ensureReactNativeLibsodiumNativeBuild({ runnerDir: happyDir, projectDir: uiDir, env });

      // Ensure CocoaPods doesn't crash due to locale issues.
      env.LANG = env.LANG ?? 'en_US.UTF-8';
      env.LC_ALL = env.LC_ALL ?? 'en_US.UTF-8';

      // Help Node module resolution during `pod install` in Yarn workspace layouts:
      // some deps are hoisted to repo root while `react-native` is not, so Node invocations
      // from hoisted packages can fail to resolve `react-native/package.json`.
      const appNodeModulesDir = join(uiDir, 'node_modules');
      if (existsSync(appNodeModulesDir)) {
        const delim = process.platform === 'win32' ? ';' : ':';
        env.NODE_PATH = env.NODE_PATH ? `${appNodeModulesDir}${delim}${env.NODE_PATH}` : appNodeModulesDir;
      }

      // CocoaPods repo state can be stale on first runs; `--repo-update` fixes missing specs.
      const podCmd = shouldClean ? 'cd ios && pod install --repo-update' : 'cd ios && pod install';
      await run('sh', ['-lc', podCmd], { cwd: uiDir, env });
    }
  }

  if (flags.has('--run-ios')) {
    let device = kv.get('--device') ?? '';
    let resolvedDevice = null;
    if (process.platform === 'darwin') {
      try {
        const list = await readXcdeviceList();
        resolvedDevice = device
          ? list.find((d) => d && (d.identifier === device || d.name === device)) ?? null
          : null;
      } catch {
        resolvedDevice = null;
      }
    }

    if (!device && process.platform === 'darwin' && !profilingRuntime) {
      // Auto-pick a connected physical iPhone/iPad if available.
      // This avoids needing to know the exact "Your iPhone" string.
      try {
        const list = await readXcdeviceList();
        const firstConnectedIosDevice = Array.isArray(list)
          ? list.find(
              (d) =>
                d &&
                d.platform === 'com.apple.platform.iphoneos' &&
                d.interface === 'usb' &&
                (d.available === true || d.available === 'YES') &&
                typeof d.identifier === 'string' &&
                d.identifier.length > 0
            )
          : null;
        if (firstConnectedIosDevice?.identifier) {
          device = firstConnectedIosDevice.identifier;
          resolvedDevice = firstConnectedIosDevice;
          // eslint-disable-next-line no-console
          console.log(`[mobile] using connected device: ${firstConnectedIosDevice.name} (${device})`);
        }
      } catch {
        // ignore and let Expo choose
      }
    }

    const isPhysicalIosDevice =
      resolvedDevice?.platform === 'com.apple.platform.iphoneos' && resolvedDevice?.simulator === false;

    const shouldPatchXcodeProject = isPhysicalIosDevice || !!iosAppName;
    if (shouldPatchXcodeProject && !flags.has('--no-signing-fix')) {
      // Expo CLI only passes `-allowProvisioningUpdates` when it *needs* to configure signing.
      // If the pbxproj already has a DEVELOPMENT_TEAM set but no local provisioning profile exists yet,
      // xcodebuild fails with:
      //   "Automatic signing is disabled ... pass -allowProvisioningUpdates"
      //
      // We force Expo CLI to go through its signing configuration path by clearing any pre-existing
      // team/profile identifiers, so it will re-set the team and include the provisioning flags.
      await patchIosXcodeProjectsForSigningAndIdentity({ uiDir, iosBundleId, iosAppName });
    }

    const configuration = kv.get('--configuration') ?? (profilingRuntime ? 'Release' : 'Debug');
    const metroPort = String(env.RCT_METRO_PORT ?? portRaw ?? '8081');
    if (profilingRuntime) {
      const result = await runIosProfilingRuntime({
        uiDir,
        device,
        configuration,
        env,
      });
      console.log(`[mobile] profiling runtime launched: ${result.bundleId} on ${result.device.name} (${result.device.udid})`);
      console.log(`[mobile] profiling runtime app: ${result.appPath}`);
      if (result.hermesBytecodeVersion !== null) {
        console.log(`[mobile] Hermes bytecode version: ${result.hermesBytecodeVersion}`);
      }
      return;
    }

    const args = ['run:ios', '--port', metroPort, '--no-build-cache', '--configuration', configuration];
    if (device) {
      args.push('-d', device);
    }
    // Ensure CocoaPods doesn't crash due to locale issues.
    env.LANG = env.LANG ?? 'en_US.UTF-8';
    env.LC_ALL = env.LC_ALL ?? 'en_US.UTF-8';
    await expoExec({ dir: happyDir, projectDir: uiDir, args, env, ensureDepsLabel: 'happy' });
  }

  if (flags.has('--run-android')) {
    const device = (kv.get('--device') ?? '').toString().trim();
    if (device) {
      // Prefer ANDROID_SERIAL over passing Expo CLI flags (keeps this robust across Expo versions).
      env.ANDROID_SERIAL = device;
    }

    const metroPort = String(env.RCT_METRO_PORT ?? portRaw ?? '8081');
    const args = ['run:android', '--port', metroPort, '--no-build-cache'];
    await clearAndroidGeneratedBuildState({
      repoRoot: uiRepoRoot,
      uiDir,
      includeNativeModuleBuildState: shouldClearAndroidNativeBuildState(env),
    });
    await expoExec({ dir: happyDir, projectDir: uiDir, args, env, ensureDepsLabel: 'happy' });
  }

  if (!shouldStartMetro) {
    return;
  }

  // Unify Expo: one Expo dev server per stack/worktree. If dev mode already started Expo, we reuse it.
  // If Expo is already running without dev-client enabled, we fail closed (no second Expo).
  env.HAPPIER_STACK_EXPO_HOST = host;
  env.HAPPIER_STACK_MOBILE_HOST = host;
  env.HAPPIER_STACK_MOBILE_SCHEME = scheme;
  env.HAPPIER_STACK_EXPO_DEV_PORT = String(portRaw);

  const children = [];
  await ensureDevExpoServer({
    startUi: false,
    startMobile: true,
    uiDir: happyDir,
    expoProjectDir: uiDir,
    autostart,
    baseEnv: env,
    apiServerUrl: env.EXPO_PUBLIC_HAPPY_SERVER_URL ?? '',
    restart,
    stackMode,
    runtimeStatePath,
    stackName,
    envPath,
    children,
    expoTailscale,
  });

  await new Promise(() => {});
}

main().catch((err) => {
  console.error('[mobile] failed:', err);
  process.exit(1);
});
