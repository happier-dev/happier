// @ts-check

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { ensureTauriSigningKeyFile } from './ensure-signing-key-file.mjs';
import { resolveTauriSigningPrivateKeyPassword } from './resolve-signing-key-password.mjs';
import { resolvePnpmInvocation } from '../../workspaces/execPnpmCommand.mjs';
import { formatPublicReleaseChannelChoices, normalizePublicReleaseChannel } from '../release/lib/public-release-rings.mjs';
import { withoutSourceRunnerPublicKey } from '../release/lib/source-runner-trust-root.mjs';
import { execFileSyncPortable } from '../lib/exec-file-sync-portable.mjs';
import { createTauriActoolEnvironment } from '../../../apps/ui/scripts/tauriActoolEnvironment.mjs';
import { readTauriMainBinaryName, resolveTauriChannelConfigFile } from './channel-config.mjs';
import { validateLinuxWebKitRuntime, linuxWebKitAppImageFilesConfig } from './linux-webkit-runtime.mjs';
import { LINUX_HOST_GRAPHICS_LIBRARY_PATTERNS } from './linux-desktop-artifact-policy.mjs';

function fail(message) {
  console.error(message);
  process.exit(1);
}

function shouldRunLinuxHsetupLddPreflight() {
  const raw = String(process.env.HAPPIER_TAURI_LINUX_HSETUP_LDD_PREFLIGHT ?? '').trim().toLowerCase();
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  return process.env.GITHUB_ACTIONS === 'true' || process.env.CI === 'true';
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function parseBool(value, name) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  fail(`${name} must be 'true' or 'false' (got: ${value})`);
}

/**
 * Keep the app's semantic version identical to the updater feed on every platform.
 * WiX needs a numeric fourth component (<= 65535); its dedicated override must not
 * replace the app version, or Windows repeatedly offers its own dev/preview build.
 *
 * @param {string} buildVersion
 * @param {NodeJS.Platform} platform
 */
export function resolveTauriBuildVersionConfig(buildVersion, platform) {
  const version = String(buildVersion ?? '').trim();
  const match = platform === 'win32' ? version.match(/^(\d+\.\d+\.\d+)-(?:dev|preview|alpha)\.(\d+)$/) : null;
  if (!match) return { version };

  const n = Number.parseInt(match[2], 10);
  const build = !Number.isFinite(n) || n <= 0 ? 1 : Math.min(65535, n);
  return { version, bundle: { windows: { wix: { version: `${match[1]}.${build}` } } } };
}

/**
 * linuxdeploy's AppImage plugin is (still) brittle around spaces/shell quoting in artifact names.
 * Tauri uses `productName` as the basis for bundle filenames, so we override it on Linux for
 * preview-like lanes while keeping the human-friendly window title untouched (set in config).
 *
 * @param {{ environment: string }} opts
 * @returns {string | null}
 */
/**
 * Resolves the `--features` arguments for a Tauri build.
 *
 * `devtools` compiles in the native webview inspector. It belongs in the development and preview
 * channels — the `tauri:build:dev` / `tauri:build:preview` package scripts already declare that
 * intent — and must never be compiled into a production artifact users install. This resolver is
 * the single owner of that decision for the release pipeline, which builds via the Tauri CLI
 * directly rather than through those package scripts.
 *
 * Unrecognized or missing environments fail closed (no devtools).
 */
export function resolveTauriFeatureArgs(opts) {
  const environment = String(opts?.environment ?? '');
  const devtoolsEnvironments = new Set(['publicdev', 'preview']);
  return devtoolsEnvironments.has(environment) ? ['--features', 'devtools'] : [];
}

export function resolveLinuxProductNameOverride(opts) {
  const env = String(opts.environment ?? '').trim();
  if (!env || env === 'production') return null;
  if (env === 'dev' || env === 'publicdev') return 'HappierDev';
  if (env === 'preview') return 'HappierPreview';
  if (env === 'alpha') return 'HappierAlpha';
  return null;
}

/**
 * Linux AppImage bundling uses linuxdeploy + appimagetool. On modern distros, the bundled `strip`
 * binary can fail on newer ELF sections (for example `.relr.dyn`) which can abort the linuxdeploy
 * plugin execution. For dev/preview lanes, prefer reliable builds over marginal size savings.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveLinuxTauriBundlerEnvOverrides(env = process.env) {
  return {
    // AppImage tooling is frequently the flakiest part of Linux packaging on CI runners.
    // Ensure we get actionable backtraces in logs when linuxdeploy/AppImageKit fails.
    APPIMAGE_EXTRACT_AND_RUN: env.APPIMAGE_EXTRACT_AND_RUN ?? '1',

    // Wayland client libraries must match the host EGL/Mesa stack. Bundling the Ubuntu
    // build-host copies makes WebKitGTK abort with EGL_BAD_PARAMETER on newer Wayland hosts.
    LINUXDEPLOY_EXCLUDED_LIBRARIES:
      env.LINUXDEPLOY_EXCLUDED_LIBRARIES ??
      LINUX_HOST_GRAPHICS_LIBRARY_PATTERNS.map((name) => `${name}*`).join(';'),

    // Disable stripping to avoid failures from older AppImageKit/tooling when encountering
    // newer ELF metadata/sections. Size impact is acceptable for rolling dev builds.
    NO_STRIP: env.NO_STRIP ?? '1',

    RUST_BACKTRACE: env.RUST_BACKTRACE ?? '1',
    RUST_LOG: env.RUST_LOG ?? 'tauri_bundler=debug',
  };
}

/**
 * linuxdeploy (via Tauri's AppImage bundling) can fail when it tries to run `ldd` on our bundled
 * `hsetup` sidecar binary. On Linux, we don't need `hsetup` to be an `externalBin` in `usr/bin`:
 * the Tauri runtime can resolve and execute it from the app's resource directory.
 *
 * Bundling it as a resource avoids linuxdeploy attempting to patch/scan the binary during AppImage creation.
 *
 * @returns {{ bundle: { externalBin: string[]; resources: Record<string, string> } }}
 */
export function resolveLinuxHsetupResourcesOverrideConfig() {
  return {
    bundle: {
      // Remove externalBin so Tauri does not place hsetup into AppDir/usr/bin.
      externalBin: [],
      // This override replaces the base resource collection. Preserve the
      // shared Iroh evidence while moving hsetup into the resource directory.
      resources: {
        'binaries/hsetup-*.gz': 'binaries/',
        '../../../packages/iroh-native/release-evidence/THIRD-PARTY-NOTICES.txt':
          'licenses/iroh-native/THIRD-PARTY-NOTICES.txt',
        '../../../packages/iroh-native/release-evidence/sbom.cdx.json':
          'licenses/iroh-native/sbom.cdx.json',
      },
    },
  };
}

/**
 * @param {{ environment: string; tauriDir?: string }} opts
 * @returns {{
 *   productName: string;
 *   appRelativePath: string;
 *   legacyHsetupRelativePath: string;
 *   resourceHsetupDirRelativePath: string;
 *   resourceHsetupPrefix: string;
 * }}
 */
export function resolveLinuxAppImageDiagnosticsLayout(opts) {
  const environment = String(opts.environment ?? '').trim();
  const productName = resolveLinuxProductNameOverride({ environment }) ?? 'Happier';
  return {
    productName,
    appRelativePath: path.join('usr', 'bin', readTauriMainBinaryName(opts)),
    legacyHsetupRelativePath: path.join('usr', 'bin', 'hsetup'),
    resourceHsetupDirRelativePath: path.join('usr', 'lib', productName, 'binaries'),
    resourceHsetupPrefix: 'hsetup-',
  };
}

/**
 * @param {{ dryRun: boolean }} opts
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd: string; env?: NodeJS.ProcessEnv; stdio?: import('node:child_process').StdioOptions }} extra
 */
function run(opts, cmd, args, extra) {
  const printable = `${cmd} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`;
  if (opts.dryRun) {
    console.log(`[dry-run] (cwd: ${extra.cwd}) ${printable}`);
    return;
  }

  execFileSyncPortable(cmd, args, {
    cwd: extra.cwd,
    env: { ...process.env, ...(extra.env ?? {}) },
    stdio: extra.stdio ?? 'inherit',
  });
}

/**
 * @param {{ dryRun: boolean }} opts
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string; env: NodeJS.ProcessEnv; tmpRoot: string }} build
 */
function bundleMacosWithDmgRetry(opts, command, args, { tmpRoot, ...build }) {
  const logDir = fs.mkdtempSync(path.join(tmpRoot, 'tauri-bundle-'));
  const logPath = path.join(logDir, 'stderr.log');
  let stderr = '';
  try {
    const fd = fs.openSync(logPath, 'w', 0o600);
    try {
      run(opts, command, args, { ...build, stdio: ['inherit', 'inherit', fd] });
    } finally {
      try {
        fs.closeSync(fd);
        stderr = fs.readFileSync(logPath, 'utf8');
        process.stderr.write(stderr);
      } catch (error) {
        console.warn('[tauri] Could not replay bundler stderr:', error);
      }
    }
  } catch (error) {
    if (!(error instanceof Error && 'status' in error && typeof error.status === 'number' && error.status > 0)
        || !stderr.split(/\r?\n/u).includes('hdiutil: create failed - Resource busy')) {
      throw error;
    }
    console.warn('[tauri] Retrying macOS bundling once after hdiutil create reported Resource busy');
    run(opts, command, args, build);
  } finally {
    try {
      fs.rmSync(logDir, { recursive: true, force: true });
    } catch (error) {
      console.warn('[tauri] Could not remove bundler log:', error);
    }
  }
}

/**
 * @param {{ dryRun: boolean }} opts
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd: string; env?: NodeJS.ProcessEnv }} extra
 * @returns {string}
 */
function runCapture(opts, cmd, args, extra) {
  const printable = `${cmd} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`;
  if (opts.dryRun) {
    console.log(`[dry-run] (cwd: ${extra.cwd}) ${printable}`);
    return '';
  }

  return execFileSyncPortable(cmd, args, {
    cwd: extra.cwd,
    env: { ...process.env, ...(extra.env ?? {}) },
    stdio: 'pipe',
    timeout: 2 * 60_000,
  });
}

/**
 * Best-effort diagnostics for Linux AppImage bundling failures.
 * The linuxdeploy plugin stack can swallow ldd output; dump actionable details when bundling fails.
 *
 * @param {{ repoRoot: string; absUiDir: string; environment: string }} opts
 */
function dumpLinuxAppImageDiagnostics(opts) {
  if (process.platform !== 'linux') return;

  const repoRoot = String(opts.repoRoot ?? '').trim();
  const absUiDir = String(opts.absUiDir ?? '').trim();
  const environment = String(opts.environment ?? '').trim();

  const layout = resolveLinuxAppImageDiagnosticsLayout({ environment, tauriDir: path.join(absUiDir, 'src-tauri') });
  const productName = layout.productName;
  const appDirPath = path.join(absUiDir, 'src-tauri', 'target', 'release', 'bundle', 'appimage', `${productName}.AppDir`);
  const appPath = path.join(appDirPath, layout.appRelativePath);
  const legacyHsetupPath = path.join(appDirPath, layout.legacyHsetupRelativePath);
  const resourceHsetupDirPath = path.join(appDirPath, layout.resourceHsetupDirRelativePath);

  /**
   * @param {unknown} error
   */
  function formatExecErrorOutput(error) {
    if (!error || typeof error !== 'object') return String(error);
    const stdout = /** @type {{ stdout?: unknown }} */ (error).stdout;
    const stderr = /** @type {{ stderr?: unknown }} */ (error).stderr;
    const stdoutText =
      typeof stdout === 'string'
        ? stdout
        : stdout instanceof Uint8Array
          ? Buffer.from(stdout).toString('utf8')
          : '';
    const stderrText =
      typeof stderr === 'string'
        ? stderr
        : stderr instanceof Uint8Array
          ? Buffer.from(stderr).toString('utf8')
          : '';
    const parts = [String(error)];
    if (stdoutText.trim()) parts.push(`stdout:\n${stdoutText}`);
    if (stderrText.trim()) parts.push(`stderr:\n${stderrText}`);
    return parts.join('\n');
  }

  console.log('::group::[pipeline] tauri linux diagnostics');
  try {
    if (!fs.existsSync(appDirPath)) {
      console.log(`[pipeline] AppDir not found: ${appDirPath}`);
      return;
    }

    try {
      const entries = fs.readdirSync(path.join(appDirPath, 'usr', 'bin'));
      console.log(`[pipeline] AppDir usr/bin entries: ${entries.join(', ')}`);
    } catch {
      // ignore
    }

    /** @type {string[]} */
    const candidates = [];
    if (fs.existsSync(appPath)) candidates.push(appPath);
    if (fs.existsSync(legacyHsetupPath)) candidates.push(legacyHsetupPath);

    if (fs.existsSync(resourceHsetupDirPath)) {
      try {
        const entries = fs.readdirSync(resourceHsetupDirPath).filter((name) => name.startsWith(layout.resourceHsetupPrefix));
        console.log(`[pipeline] AppDir resource hsetup entries: ${entries.join(', ') || '<none>'}`);
        for (const entry of entries) {
          candidates.push(path.join(resourceHsetupDirPath, entry));
        }
      } catch {
        // ignore
      }
    } else {
      console.log(`[pipeline] AppDir resource hsetup dir missing: ${resourceHsetupDirPath}`);
    }

    for (const candidatePath of candidates) {
      try {
        const out = execFileSyncPortable('bash', ['-lc', `ls -l ${JSON.stringify(candidatePath)}`], {
          cwd: repoRoot || process.cwd(),
          env: process.env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 10_000,
        });
        process.stdout.write(`[pipeline] perms ${candidatePath}\n${out}`);
      } catch (error) {
        console.log(`[pipeline] perms failed for ${candidatePath}: ${formatExecErrorOutput(error)}`);
      }

      try {
        const out = execFileSyncPortable('file', [candidatePath], {
          cwd: repoRoot || process.cwd(),
          env: process.env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 10_000,
        });
        process.stdout.write(`[pipeline] file ${candidatePath}\n${out}`);
      } catch (error) {
        console.log(`[pipeline] file failed for ${candidatePath}: ${formatExecErrorOutput(error)}`);
      }

      try {
        // Use bash so we can capture ldd stderr reliably even when it exits non-zero.
        const out = execFileSyncPortable('bash', ['-lc', `ldd ${JSON.stringify(candidatePath)} 2>&1 || true`], {
          cwd: repoRoot || process.cwd(),
          env: process.env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 10_000,
        });
        process.stdout.write(`[pipeline] ldd ${candidatePath}\n${out}`);
      } catch (error) {
        console.log(`[pipeline] ldd failed for ${candidatePath}: ${formatExecErrorOutput(error)}`);
      }
    }

    try {
      for (const rel of ['usr/lib', 'usr/lib64']) {
        const dir = path.join(appDirPath, rel);
        if (!fs.existsSync(dir)) continue;
        const entries = fs
          .readdirSync(dir)
          .filter((name) => name === 'libc.so.6' || name.startsWith('ld-linux') || name.startsWith('ld-musl'));
        if (entries.length > 0) {
          console.log(`[pipeline] ${rel} glibc-ish entries: ${entries.join(', ')}`);
        }
      }
    } catch {
      // ignore
    }
  } finally {
    console.log('::endgroup::');
  }
}

/**
 * @param {string} dir
 * @param {string} filename
 */
function tempFile(dir, filename) {
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, filename);
}

/**
 * The environment every Tauri build child runs with, over `process.env`. A
 * release desktop app never carries a source Runner key from its caller's
 * environment or apps/ui/.env.
 *
 * @param {{ environment: string; tauriTarget?: string; signingKeyPath?: string; signingKeyPassword?: string; baseEnv?: NodeJS.ProcessEnv }} input
 */
export function resolveBaseTauriEnv({ environment, tauriTarget = '', signingKeyPath = '', signingKeyPassword = '', baseEnv = process.env }) {
  return withoutSourceRunnerPublicKey({
    CI: 'true',
    APP_ENV: environment,
    EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL: environment,
    HAPPIER_CONTROLLER_BUILD_ORIGIN: 'official',
    // Preparation runs outside Tauri's hook, so forward the same target to hsetup.
    ...(tauriTarget ? { TAURI_ENV_TARGET_TRIPLE: tauriTarget } : {}),
    EXPO_UNSTABLE_WEB_MODAL: '1',
    // The release relayout owns the DMG appearance. Override any inherited Finder opt-in.
    ...(process.platform === 'darwin' ? { TAURI_BUNDLER_DMG_IGNORE_CI: 'false' } : {}),
    ...(process.platform === 'linux' ? resolveLinuxTauriBundlerEnvOverrides(baseEnv) : {}),
    ...(signingKeyPath ? { TAURI_SIGNING_PRIVATE_KEY: signingKeyPath } : {}),
    ...(signingKeyPassword ? { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: signingKeyPassword } : {}),
  });
}

/**
 * The portable process owner encodes Windows batch shims when spawning.
 *
 * @param {{ platform: NodeJS.Platform; nodeExecPath: string; npmExecPath?: string }} opts
 * @param {string[]} script
 */
export function resolveTauriPrepareBuildInvocation(opts, script = ['tauri:prepare:build']) {
  if (opts.platform !== 'win32') {
    throw new Error('resolveTauriPrepareBuildInvocation is Windows-only');
  }

  const invocation = resolvePnpmInvocation(opts.npmExecPath, { platform: opts.platform, processExecPath: opts.nodeExecPath });
  return { cmd: invocation.command, args: [...invocation.args, 'run', '--silent', ...script] };
}

/**
 * The Tauri CLI's own script, started with this Node. Packages are installed at the top of the
 * repository, so apps/ui has no node_modules/.bin entry for it.
 *
 * @param {string} absUiDir
 */
export function resolveTauriCliInvocation(absUiDir) {
  const packageJson = createRequire(path.join(absUiDir, 'package.json')).resolve('@tauri-apps/cli/package.json');
  return { cmd: process.execPath, args: [path.join(path.dirname(packageJson), 'tauri.js')] };
}

function main() {
  // The shipped app keeps these modes, so a private umask on the build machine must not reach it.
  process.umask(0o022);
  const repoRoot = path.resolve(process.cwd());
  const { values } = parseArgs({
    options: {
      environment: { type: 'string' },
      'build-version': { type: 'string', default: '' },
      'tauri-target': { type: 'string', default: '' },
      'ui-dir': { type: 'string', default: 'apps/ui' },
      'no-bundle': { type: 'boolean', default: false },
      'web-only': { type: 'boolean', default: false },
      'prepared-web': { type: 'boolean', default: false },
      'bundle-only': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const requestedEnvironment = String(values.environment ?? '').trim();
  const normalizedChannel = normalizePublicReleaseChannel(requestedEnvironment);
  const environment = normalizedChannel === 'stable' ? 'production' : normalizedChannel;
  if (!environment) {
    fail(
      `--environment must be ${JSON.stringify(
        formatPublicReleaseChannelChoices({ stableAlias: 'production', preferredOrder: ['dev', 'preview', 'alpha', 'stable'] })
      )} (got: ${requestedEnvironment || '<empty>'})`
    );
  }

  const buildVersion = String(values['build-version'] ?? '').trim();
  if (environment !== 'production' && !buildVersion) {
    fail('--build-version is required for a rolling desktop release');
  }

  const tauriTarget = String(values['tauri-target'] ?? '').trim();
  const uiDir = String(values['ui-dir'] ?? '').trim() || 'apps/ui';
  const noBundle = values['no-bundle'] === true;
  const bundleOnly = values['bundle-only'] === true;
  if (noBundle && bundleOnly) {
    fail('--no-bundle and --bundle-only are mutually exclusive');
  }
  const webOnly = values['web-only'] === true;
  const preparedWeb = values['prepared-web'] === true;
  if (webOnly && (noBundle || bundleOnly || preparedWeb || tauriTarget)) {
    fail('--web-only does not accept a native build mode or target');
  }
  if (preparedWeb && !noBundle) {
    fail('--prepared-web requires --no-bundle');
  }
  const dryRun = values['dry-run'] === true;
  const opts = { dryRun };

  const absUiDir = path.resolve(repoRoot, uiDir);
  if (!fs.existsSync(absUiDir)) {
    fail(`ui dir not found: ${uiDir}`);
  }

  const platform = process.platform;
  const pnpm = platform === 'win32' ? null : resolvePnpmInvocation();
  /**
   * @param {string[]} script
   * @param {NodeJS.ProcessEnv} env
   */
  function runPreparationScript(script, env) {
    const invocation = pnpm
      ? { cmd: pnpm.command, args: [...pnpm.args, 'run', '--silent', ...script] }
      : resolveTauriPrepareBuildInvocation({
          platform,
          nodeExecPath: process.execPath,
          npmExecPath: process.env.npm_execpath,
        }, script);
    run(opts, invocation.cmd, invocation.args, { cwd: absUiDir, env });
  }

  if (webOnly) {
    runPreparationScript(['tauri:prepare:web'], resolveBaseTauriEnv({ environment }));
    return;
  }

  if (preparedWeb && !dryRun) {
    const entry = path.join(absUiDir, 'dist', 'index.html');
    const stat = fs.statSync(entry, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size === 0) {
      fail(`Prepared desktop web export is missing: ${entry}`);
    }
  }

  const tmpRoot = String(process.env.RUNNER_TEMP ?? '').trim() || os.tmpdir();

  if (tauriTarget) {
    run(opts, 'rustup', ['target', 'add', tauriTarget], { cwd: absUiDir });
  }

  if (platform === 'linux' && !noBundle && !dryRun) {
    try {
      // This pipeline bundles all configured Linux formats. Native candidate
      // compilation uses --no-bundle and retains the distro headers and symbols.
      validateLinuxWebKitRuntime({ root: '/', layout: 'installed' });
    } catch (error) {
      throw new Error('Linux AppImage packaging requires the pinned WebKit SDK. Prepare it with .github/actions/install-tauri-linux-dependencies (bundled-webkit: true) before bundling.', { cause: error });
    }
  }
  const targetArgs = tauriTarget ? ['--target', tauriTarget] : [];
  /** @type {string[]} */
  const configs = [];

  const linuxProductNameOverride = resolveLinuxProductNameOverride({ environment });
  if (platform === 'linux' && linuxProductNameOverride) {
    const linuxProductNameOverridePath = tempFile(tmpRoot, 'tauri.linux.productName.override.json');
    if (opts.dryRun) {
      console.log(`[dry-run] write ${linuxProductNameOverridePath} (productName=${linuxProductNameOverride})`);
    } else {
      fs.writeFileSync(
        linuxProductNameOverridePath,
        `${JSON.stringify({ productName: linuxProductNameOverride })}\n`,
        'utf8',
      );
    }
    configs.push('--config', linuxProductNameOverridePath);
  }

  if (platform === 'linux') {
    const linuxHsetupOverridePath = tempFile(tmpRoot, 'tauri.linux.hsetup.resources.override.json');
    if (opts.dryRun) {
      console.log(`[dry-run] write ${linuxHsetupOverridePath} (bundle hsetup as resource)`);
    } else {
      fs.writeFileSync(
        linuxHsetupOverridePath,
        `${JSON.stringify(resolveLinuxHsetupResourcesOverrideConfig())}\n`,
        'utf8',
      );
    }
    configs.push('--config', linuxHsetupOverridePath);
  }

  if (platform === 'linux' && !noBundle) {
    const webkitFilesOverridePath = tempFile(tmpRoot, 'tauri.linux.webkit.appimage.files.override.json');
    if (opts.dryRun) {
      console.log(`[dry-run] write ${webkitFilesOverridePath} (AppImage WebKit GPU helper)`);
    } else {
      fs.writeFileSync(webkitFilesOverridePath, `${JSON.stringify(linuxWebKitAppImageFilesConfig())}\n`, 'utf8');
    }
    configs.push('--config', webkitFilesOverridePath);
  }

  const signingKeyValue = noBundle ? '' : String(process.env.TAURI_SIGNING_PRIVATE_KEY ?? '').trim();
  const signingKeyPassword = resolveTauriSigningPrivateKeyPassword(process.env);
  const signingKeyPath = signingKeyValue
    ? ensureTauriSigningKeyFile({ tmpRoot, keyValue: signingKeyValue, dryRun: opts.dryRun })
    : '';
  if (signingKeyPath) {
    const updaterOverridePath = tempFile(tmpRoot, 'tauri.updater.override.json');
    if (opts.dryRun) {
      console.log(`[dry-run] write ${updaterOverridePath} (enable updater artifacts)`);
    } else {
      const payload = { bundle: { createUpdaterArtifacts: true } };
      fs.writeFileSync(updaterOverridePath, `${JSON.stringify(payload)}\n`, 'utf8');
    }
    configs.push('--config', updaterOverridePath);
  }
  if (bundleOnly && !signingKeyPath && !opts.dryRun) {
    fail('TAURI_SIGNING_PRIVATE_KEY is required for --bundle-only updater finalization');
  }

  // Tauri `beforeBuildCommand` uses Corepack internally (`corepack pnpm -s tauri:prepare:build`) which
  // has proven flaky on Windows runners (Corepack tries to spawn `pnpm` and fails). We avoid that
  // by running the frontend build ourselves and overriding the hook to a fast no-op.
  const beforeBuildOverridePath = tempFile(tmpRoot, 'tauri.beforeBuild.override.json');
  if (opts.dryRun) {
    console.log(`[dry-run] write ${beforeBuildOverridePath} (disable beforeBuildCommand; already built)`);
  } else {
    const payload = { build: { beforeBuildCommand: 'node -p 1' } };
    fs.writeFileSync(beforeBuildOverridePath, `${JSON.stringify(payload)}\n`, 'utf8');
  }
  configs.push('--config', beforeBuildOverridePath);

  if (bundleOnly) {
    const beforeBundleOverridePath = tempFile(tmpRoot, 'tauri.beforeBundle.override.json');
    if (opts.dryRun) {
      console.log(`[dry-run] write ${beforeBundleOverridePath} (disable beforeBundleCommand)`);
    } else {
      fs.writeFileSync(beforeBundleOverridePath, `${JSON.stringify({ build: { beforeBundleCommand: '' } })}\n`, 'utf8');
    }
    configs.push('--config', beforeBundleOverridePath);
  }

  const appleSigningIdentity = String(process.env.APPLE_SIGNING_IDENTITY ?? '').trim();
  if (process.platform === 'darwin' && appleSigningIdentity) {
    const codesignOverride = tempFile(tmpRoot, 'tauri.codesign.override.json');
    if (opts.dryRun) {
      console.log(`[dry-run] write ${codesignOverride} (macOS signingIdentity=${appleSigningIdentity})`);
    } else {
      const payload = { bundle: { macOS: { signingIdentity: appleSigningIdentity, hardenedRuntime: true } } };
      fs.writeFileSync(codesignOverride, `${JSON.stringify(payload)}\n`, 'utf8');
    }
    configs.push('--config', codesignOverride);
  }

  const featureArgs = resolveTauriFeatureArgs({ environment });

  const baseTauriEnv = resolveBaseTauriEnv({ environment, tauriTarget, signingKeyPath, signingKeyPassword });

  // The candidate builder reaches this through `tauri:prepare:build`, but the
  // trusted finalizer deliberately uses `--bundle-only` on a fresh checkout.
  // Regenerate the same locked-Cargo evidence there before Tauri resolves its
  // bundle resources; do not rely on bytes from the earlier candidate job.
  if (bundleOnly) {
    const irohPackageRoot = path.join(repoRoot, 'packages', 'iroh-native');
    run(
      opts,
      process.execPath,
      [
        path.join(irohPackageRoot, 'scripts', 'generate-native-release-evidence.mjs'),
        '--package-root',
        irohPackageRoot,
        '--output-dir',
        path.join(irohPackageRoot, 'release-evidence'),
      ],
      { cwd: repoRoot, env: baseTauriEnv },
    );
  }

  // Preparation runs outside Tauri's beforeBuild hook for every candidate.
  if (preparedWeb) {
    runPreparationScript(['iroh:generate-release-evidence'], baseTauriEnv);
    runPreparationScript(['tauri:prepare:sidecar', '--borrowed-ui'], baseTauriEnv);
  } else if (!bundleOnly) {
    runPreparationScript(['tauri:prepare:build'], baseTauriEnv);
  }

  if (!bundleOnly && platform === 'linux' && shouldRunLinuxHsetupLddPreflight()) {
    const hsetupPath = path.join(repoRoot, 'apps', 'bootstrap', 'dist', 'bin', 'hsetup');
    try {
      console.log(`[pipeline] tauri linux preflight: file ${hsetupPath}`);
      const fileOut = runCapture(opts, 'file', [hsetupPath], { cwd: repoRoot });
      if (fileOut) process.stdout.write(fileOut);
      console.log(`[pipeline] tauri linux preflight: ldd ${hsetupPath}`);
      const lddOut = runCapture(opts, 'ldd', [hsetupPath], { cwd: repoRoot });
      if (lddOut) process.stdout.write(lddOut);
    } catch (error) {
      console.error('[pipeline] tauri linux preflight failed: hsetup ldd did not succeed.');
      throw error;
    }
  }

  const actool = !opts.dryRun && !noBundle
    ? createTauriActoolEnvironment({ env: { ...process.env, ...baseTauriEnv }, tempRoot: tmpRoot })
    : null;
  const tauriEnv = actool?.env ?? baseTauriEnv;
  const runPnpmTauri = (/** @type {string[]} */ args) => {
    if (!pnpm) throw new Error('Expected pnpm on a non-Windows host');
    const invocation = [...pnpm.args, 'exec', 'tauri', ...args];
    const build = { cwd: absUiDir, env: tauriEnv };
    if (platform === 'darwin' && bundleOnly && !opts.dryRun) {
      bundleMacosWithDmgRetry(opts, pnpm.command, invocation, { ...build, tmpRoot });
    } else {
      run(opts, pnpm.command, invocation, build);
    }
  };
  try {
    if (environment !== 'production') {
      const versionConfig = resolveTauriBuildVersionConfig(buildVersion, platform);
      const versionOverride = tempFile(tmpRoot, 'tauri.version.override.json');
      if (opts.dryRun) {
        console.log(`[dry-run] write ${versionOverride} (${JSON.stringify(versionConfig)})`);
      } else {
        fs.writeFileSync(versionOverride, `${JSON.stringify(versionConfig)}\n`, 'utf8');
      }

      const configPath = `src-tauri/${resolveTauriChannelConfigFile(environment)}`;

      if (platform === 'win32') {
        const tauri = resolveTauriCliInvocation(absUiDir);
        run(opts, tauri.cmd, [...tauri.args, bundleOnly ? 'bundle' : 'build', '-v', '--config', configPath, '--config', versionOverride, ...configs, ...featureArgs, ...targetArgs, ...(noBundle ? ['--no-bundle'] : [])], {
          cwd: absUiDir,
          env: tauriEnv,
        });
      } else {
        try {
          runPnpmTauri([bundleOnly ? 'bundle' : 'build', '-v', '--config', configPath, '--config', versionOverride,
            ...configs, ...featureArgs, ...targetArgs, ...(noBundle ? ['--no-bundle'] : [])]);
        } catch (error) {
          dumpLinuxAppImageDiagnostics({ repoRoot, absUiDir, environment });
          throw error;
        }
      }
      return;
    }

    if (platform === 'win32') {
      const tauri = resolveTauriCliInvocation(absUiDir);
      run(opts, tauri.cmd, [...tauri.args, bundleOnly ? 'bundle' : 'build', '-v', ...configs, ...featureArgs, ...targetArgs, ...(noBundle ? ['--no-bundle'] : [])], {
        cwd: absUiDir,
        env: tauriEnv,
      });
      return;
    }

    runPnpmTauri([bundleOnly ? 'bundle' : 'build', '-v', ...configs, ...featureArgs, ...targetArgs,
      ...(noBundle ? ['--no-bundle'] : [])]);
  } finally {
    actool?.cleanup();
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const selfPath = fileURLToPath(import.meta.url);
if (invokedPath && invokedPath === selfPath) {
  main();
}
