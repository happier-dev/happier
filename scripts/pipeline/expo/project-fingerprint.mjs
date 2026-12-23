// @ts-check
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCanonicalFingerprintFromExpoFingerprint } from './canonical-fingerprint.mjs';
import { resolveEasBuildProfileEnv } from './resolve-eas-build-profile-env.mjs';
import { parseExpoFingerprintFromCommandOutput } from './parse-json-from-command-output.mjs';

/**
 * Native builds and OTA preparation use the installed Expo fingerprint implementation,
 * without EAS server environment acquisition. Profile inputs win in both paths.
 * @param {{ uiDir: string; platform: string; profile: string; env: Record<string, string>; packageManager?: 'pnpm' | 'yarn'; purpose?: 'runtime' | 'native-comparison'; capture: (cmd: string, args: string[], extra: { cwd: string; env: Record<string, string> }) => string | Promise<string> }} input
 */
export async function generateProjectFingerprintHash({ uiDir, platform, profile, env, capture, purpose = 'runtime', packageManager = 'pnpm' }) {
  /** @type {Record<string, string>} */
  const fingerprintEnv = {
    ...env,
    ...resolveEasBuildProfileEnv({ easJsonPath: path.join(uiDir, 'eas.json'), profileId: profile }),
    EXPO_TOKEN: '',
    EXPO_NO_DOTENV: '1',
  };
  delete fingerprintEnv.HAPPIER_EXPO_RUNTIME_VERSION;
  delete fingerprintEnv.EXPO_UPDATES_FINGERPRINT_OVERRIDE;
  const fingerprintArgs = packageManager === 'pnpm' ? ['exec', 'fingerprint'] : ['--silent', 'fingerprint'];
  const raw = await capture(packageManager, [...fingerprintArgs, 'fingerprint:generate', '--platform', platform], { cwd: uiDir, env: fingerprintEnv });
  if (!raw.trim()) return '';
  const fingerprint = parseExpoFingerprintFromCommandOutput(raw, `Expo fingerprint (${platform})`);
  if (purpose === 'native-comparison') {
    // Expo 0.15+ labels the entire app-config require graph expoConfigPlugins.
    // Resolved config, external assets, autolinking and native outputs remain inputs.
    fingerprint.sources = fingerprint.sources.filter((source) => !(
      source.type === 'file' && source.reasons?.length &&
      source.reasons.every((reason) => reason === 'expoConfigPlugins')
    ));
  }
  return createCanonicalFingerprintFromExpoFingerprint(fingerprint, { includeBareNativeDirs: purpose === 'native-comparison' }).hash;
}

/**
 * Read the source's native runtime without loading candidate App modules into
 * release control or inheriting its publishing environment.
 * @param {string} uiDir
 * @param {{ historical?: boolean }} [options]
 */
export function readMobileStoreRuntimeVersion(uiDir, { historical = false } = {}) {
  const reader = fileURLToPath(new URL('./read-native-store-runtime.mjs', import.meta.url));
  return execFileSync(process.execPath, [reader, ...(historical ? ['--historical'] : [])], {
    cwd: uiDir, env: {}, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Native compatibility is compared once from the comparison-only Expo fingerprints.
 * @param {{ baseFingerprint: string; currentFingerprint: string; baseRuntimeVersion: string; currentRuntimeVersion: string }} input
 */
export function compareMobileNativeRuntime({ baseFingerprint, currentFingerprint, baseRuntimeVersion, currentRuntimeVersion }) {
  if (!baseFingerprint || !currentFingerprint || !baseRuntimeVersion || !currentRuntimeVersion) {
    throw new Error('Native runtime comparison requires both fingerprints and fixed runtimes');
  }
  const nativeChanged = baseFingerprint !== currentFingerprint;
  const runtimeBumped = baseRuntimeVersion !== currentRuntimeVersion;
  if (nativeChanged && !runtimeBumped) {
    throw Object.assign(new Error('NATIVE_RUNTIME_BUMP_REQUIRED: Native fingerprint changed without a happierExpoRuntimeVersion bump'), { code: 'NATIVE_RUNTIME_BUMP_REQUIRED' });
  }
  return { nativeChanged, runtimeBumped, storeBuildRequired: nativeChanged || runtimeBumped };
}

/**
 * Compare exact candidate source against each platform's completed store-build source.
 * Dependency trees are installed independently; the trusted control normalization applies
 * to every source, including historical Yarn releases. No EAS environment is acquired.
 * @param {{ repositoryRoot: string; head: string; baselines: Record<'android' | 'ios', { sourceSha: string; runId: string }>; capture?: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => string | Promise<string> }} input
 */
export async function compareMobileNativeRuntimeRefs({ repositoryRoot, head, baselines, capture = captureNativeCommand }) {
  const git = (...args) => execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const currentSourceSha = git('rev-parse', '--verify', '--end-of-options', `${head}^{commit}`);
  const platformSources = Object.entries(baselines).map(([platform, baseline]) => ({
    platform, baseSourceSha: git('rev-parse', '--verify', '--end-of-options', `${baseline.sourceSha}^{commit}`),
  }));
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'happier-native-comparison-'));
  const controlNormalization = await fs.readFile(new URL('../../../apps/ui/fingerprint.config.js', import.meta.url));
  const env = { ...process.env, EXPO_TOKEN: '', SENTRY_AUTH_TOKEN: '', REDISMS_DISABLE_POSTINSTALL: '1' };
  const sources = new Map();
  try {
    for (const sha of new Set([currentSourceSha, ...platformSources.map(({ baseSourceSha }) => baseSourceSha)])) {
      const directory = path.join(temporary, sha);
      const archive = path.join(temporary, `${sha}.tar`);
      await fs.mkdir(directory);
      git('archive', '--format=tar', `--output=${archive}`, sha);
      execFileSync('tar', ['-xf', archive, '-C', directory], { stdio: ['ignore', 'pipe', 'pipe'] });
      const packageManager = existsSync(path.join(directory, 'pnpm-lock.yaml')) ? 'pnpm' : 'yarn';
      if (packageManager === 'pnpm') {
        await capture(process.execPath, ['scripts/ci/setup-pnpm.mjs'], { cwd: directory, env });
        await capture('pnpm', ['install', '--frozen-lockfile', '--prod=false', '--prefer-offline'], { cwd: directory, env });
      } else {
        await capture('corepack', ['enable', 'yarn'], { cwd: directory, env });
        await capture('bash', ['scripts/ci/yarn-install-with-retry.sh', '--frozen-lockfile', '--ignore-engines', '--production=false', '--network-timeout', '600000', '--prefer-offline', '--non-interactive'], { cwd: directory, env: { ...env, YARN_INSTALL_LOG_PATH: path.join(temporary, `${sha}-install.log`) } });
      }
      const uiDir = path.join(directory, 'apps/ui');
      await fs.writeFile(path.join(uiDir, 'fingerprint.config.js'), controlNormalization);
      const runtimeVersion = readMobileStoreRuntimeVersion(uiDir, { historical: sha !== currentSourceSha });
      sources.set(sha, { uiDir, packageManager, runtimeVersion, fingerprints: new Map() });
    }
    const fingerprint = async (sha, platform) => {
      const source = sources.get(sha);
      if (!source.fingerprints.has(platform)) {
        source.fingerprints.set(platform, await generateProjectFingerprintHash({
          uiDir: source.uiDir, platform, profile: 'production', purpose: 'native-comparison', packageManager: source.packageManager,
          env: { ...env, APP_ENV: 'production', NODE_ENV: 'production' }, capture,
        }));
      }
      return source.fingerprints.get(platform);
    };
    const platforms = [];
    for (const { platform, baseSourceSha } of platformSources) {
      const baseFingerprint = await fingerprint(baseSourceSha, platform);
      const currentFingerprint = await fingerprint(currentSourceSha, platform);
      const baseRuntimeVersion = sources.get(baseSourceSha).runtimeVersion;
      const currentRuntimeVersion = sources.get(currentSourceSha).runtimeVersion;
      const comparison = compareMobileNativeRuntime({ baseFingerprint, currentFingerprint, baseRuntimeVersion, currentRuntimeVersion });
      platforms.push({ platform, baseSourceSha, currentSourceSha, baseFingerprint, currentFingerprint, baseRuntimeVersion, currentRuntimeVersion, ...comparison });
    }
    return { platforms, storeBuildRequired: platforms.some(({ storeBuildRequired }) => storeBuildRequired) };
  } finally {
    try { await fs.rm(temporary, { recursive: true, force: true }); }
    catch (error) { console.error('[pipeline] native comparison temporary-source cleanup failed:', error); }
  }
}

/** @param {string} command @param {string[]} args @param {{ cwd: string; env: NodeJS.ProcessEnv }} options */
function captureNativeCommand(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('close', (status, signal) => {
      if (status === 0) resolve(output);
      else reject(Object.assign(new Error(`Native comparison command failed: ${command} (status=${status}, signal=${signal})`), { status, signal }));
    });
  });
}
