// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { parseArgs } from 'node:util';

import { stageRepoForDagger } from './stage-repo-for-dagger.mjs';
import { rewriteEasLocalBuildArtifactPath } from './rewrite-eas-local-build-artifact-path.mjs';
import { verifyAndroidPageSize } from './verify-android-page-size.mjs';
import { resolveDaggerSecretArg } from './resolve-dagger-secret-arg.mjs';
import { assertDockerCanRunLinuxAmd64 } from '../docker/assert-docker-can-run-linux-amd64.mjs';
import { createEasLocalBuildEnv } from './eas-local-build-env.mjs';
import { withoutSourceRunnerPublicKey } from '../release/lib/source-runner-trust-root.mjs';
import { ensureStagedGitRepo } from '../git/ensure-staged-git-repo.mjs';
import { shouldStageRepoForEasLocalBuild } from './should-stage-eas-local-build-repo.mjs';
import { withEasGitCaseSensitiveEnv } from './eas-git-case-sensitive-env.mjs';
import { resolveEasBuildProfileEnv } from './resolve-eas-build-profile-env.mjs';
import { generateProjectFingerprintHash } from './project-fingerprint.mjs';
import { readReleasedNativeFingerprint } from './released-native-fingerprint.mjs';
import {
  parseEasBuildFromCommandOutput,
  parseEasBuildListFromCommandOutput,
  parseEasBuildsFromCommandOutput,
} from './parse-json-from-command-output.mjs';
import { normalizeInteractiveOverride, resolveExpoInteractivity } from './resolve-expo-interactivity.mjs';
import {
  createNativeBuildLogRedactor,
  formatNativeBuildCommand,
} from './native-build-log-redaction.mjs';
import {
  normalizeMobileReleaseEnvironment,
  normalizeMobileReleaseProfile,
  resolveMobileBuildNodeEnvironment,
  resolveMobileRuntimeVersion,
  readMobileManifestRuntimeVersion,
  usesMobileFingerprintRuntime,
} from './mobile-release-environments.mjs';

function fail(message) {
  console.error(message);
  process.exit(1);
}

/**
 * @param {string} profile
 * @returns {string}
 */
function resolveNodeEnvironmentForProfile(profile) {
  const raw = String(profile ?? '').trim();
  if (!raw) return '';

  // Prefer parsing via the canonical mobile release profile/env normalizers so:
  // - public labels like "dev" map to internal ids like "publicdev"
  // - "-apk" / "-store" suffixes are handled consistently
  const normalizedProfile = normalizeMobileReleaseProfile(raw) || raw;
  const withoutSuffix = normalizedProfile.replace(/-(apk|store)$/, '');
  const environment =
    normalizeMobileReleaseEnvironment(withoutSuffix) ||
    normalizeMobileReleaseEnvironment(normalizedProfile);
  if (!environment) return '';

  return resolveMobileBuildNodeEnvironment(environment);
}

/**
 * @param {Record<string, string | undefined>} base
 * @returns {Record<string, string>}
 */
function withUtf8LocaleDefaults(base) {
  const env = { ...base };
  // CocoaPods and some Ruby tooling can crash when locale is unset (ASCII-8BIT).
  // Default to a UTF-8 locale when not explicitly configured.
  if (!env.LANG) env.LANG = 'en_US.UTF-8';
  if (!env.LC_ALL) env.LC_ALL = env.LANG;
  return env;
}

/**
 * @param {string} cmd
 * @param {Record<string, string>} env
 * @returns {boolean}
 */
function commandExists(cmd, env) {
  try {
    execFileSync('bash', ['-lc', `command -v ${JSON.stringify(cmd)} >/dev/null 2>&1`], {
      env,
      stdio: 'ignore',
      timeout: 10_000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * EAS runs `npx expo config` before it installs dependencies in the local build working dir,
 * and custom config plugins often require workspace dependencies to be present.
 *
 * When staging outside the working tree, we symlink the real monorepo `node_modules` so
 * expo config evaluation can resolve dependencies without doing a full install into the stage.
 *
 * @param {{ repoRoot: string; stagedRepoDir: string; dryRun: boolean }} opts
 */
function maybeLinkNodeModulesIntoStage({ repoRoot, stagedRepoDir, dryRun }) {
  const links = [
    { src: path.join(repoRoot, 'node_modules'), dest: path.join(stagedRepoDir, 'node_modules') },
    {
      src: path.join(repoRoot, 'apps', 'ui', 'node_modules'),
      dest: path.join(stagedRepoDir, 'apps', 'ui', 'node_modules'),
    },
  ];

  for (const link of links) {
    if (fs.existsSync(link.dest)) continue;
    if (!fs.existsSync(link.src)) {
      fail(`[pipeline] Missing node_modules at ${link.src}. Run 'pnpm install' before running EAS local builds.`);
    }
    if (dryRun) {
      console.log(`[dry-run] ln -s ${link.src} ${link.dest}`);
      continue;
    }
    fs.mkdirSync(path.dirname(link.dest), { recursive: true });
    fs.symlinkSync(link.src, link.dest, 'dir');
  }
}

/**
 * @param {string} outputPath
 * @param {unknown} value
 */
function writeJson(outputPath, value) {
  if (!outputPath) return;
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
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
 * @param {{ dryRun: boolean }} opts
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string; env?: Record<string, string>; stdio?: 'inherit' | 'pipe'; timeoutMs?: number }} [extra]
 * @returns {string}
 */
function run(opts, cmd, args, extra) {
  const cwd = extra?.cwd ? path.resolve(extra.cwd) : process.cwd();
  const printable = formatNativeBuildCommand(cmd, args);
  if (opts.dryRun) {
    console.log(`[dry-run] (cwd: ${cwd}) ${printable}`);
    return '';
  }

  return execFileSync(cmd, args, {
    cwd,
    env: { ...process.env, ...(extra?.env ?? {}) },
    encoding: 'utf8',
    stdio: extra?.stdio ?? 'inherit',
    // Android local builds (especially inside Dagger) can exceed an hour on real projects.
    timeout: extra?.timeoutMs ?? 4 * 60 * 60_000,
  });
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function stringifyExecFailure(error) {
  if (!error || typeof error !== 'object') return String(error ?? '');
  const candidate = /** @type {{ message?: unknown; stdout?: unknown; stderr?: unknown }} */ (error);
  return [candidate.message, candidate.stdout, candidate.stderr]
    .map((value) => String(value ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * EAS local builds can occasionally finish successfully, write the requested artifact,
 * and then fail during best-effort temporary `.git` cleanup in the local build plugin.
 * We still validate the artifact immediately after this hook, so only demote the specific
 * staged-repo cleanup signature when the output file already exists.
 *
 * @param {{ error: unknown; artifactPath: string }} input
 */
function isIgnorableEasLocalCleanupFailure({ error, artifactPath }) {
  const details = stringifyExecFailure(error);
  return (
    /ENOTEMPTY: directory not empty, rmdir ['"].*\/\.git['"]/.test(details) &&
    String(artifactPath ?? '').trim().length > 0
  );
}

/**
 * @param {{ dryRun: boolean }} opts
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string; env?: Record<string, string>; timeoutMs?: number; heartbeatLabel?: string }} [extra]
 * @returns {Promise<string>}
 */
function runCaptureWithHeartbeat(opts, cmd, args, extra) {
  const cwd = extra?.cwd ? path.resolve(extra.cwd) : process.cwd();
  const printable = formatNativeBuildCommand(cmd, args);
  if (opts.dryRun) {
    console.log(`[dry-run] (cwd: ${cwd}) ${printable}`);
    return Promise.resolve('');
  }

  const env = { ...process.env, ...(extra?.env ?? {}) };
  const timeoutMs = extra?.timeoutMs ?? 4 * 60 * 60_000;
  const rawHeartbeatMs = Number.parseInt(String(process.env.HAPPIER_PIPELINE_HEARTBEAT_MS ?? ''), 10);
  const heartbeatMs = Number.isFinite(rawHeartbeatMs) && rawHeartbeatMs > 0 ? rawHeartbeatMs : 20_000;
  const heartbeatLabel = String(extra?.heartbeatLabel ?? `${cmd} process`);
  const echoOutput = extra?.echoOutput !== false;

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const startedAt = Date.now();
    let lastOutputAt = Date.now();
    let stdout = '';
    let stderr = '';
    const stdoutRedactor = createNativeBuildLogRedactor();
    const stderrRedactor = createNativeBuildLogRedactor();

    /**
     * @param {'stdout' | 'stderr'} stream
     * @param {string} text
     */
    const recordOutput = (stream, text) => {
      if (!text) return;
      if (stream === 'stdout') {
        stdout += text;
        if (echoOutput) process.stdout.write(text);
        return;
      }

      stderr += text;
      if (echoOutput) process.stderr.write(text);
    };

    const timeoutId = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${printable}`));
    }, timeoutMs);

    const heartbeatId = setInterval(() => {
      const elapsedSeconds = Math.floor((Date.now() - startedAt) / 1000);
      const idleSeconds = Math.floor((Date.now() - lastOutputAt) / 1000);
      console.log(`[pipeline] waiting on ${heartbeatLabel} (${elapsedSeconds}s elapsed, ${idleSeconds}s since last output)`);
    }, heartbeatMs);

    child.stdout.on('data', (chunk) => {
      const text = stdoutRedactor.push(chunk);
      lastOutputAt = Date.now();
      recordOutput('stdout', text);
    });

    child.stderr.on('data', (chunk) => {
      const text = stderrRedactor.push(chunk);
      lastOutputAt = Date.now();
      recordOutput('stderr', text);
    });

    child.on('error', (error) => {
      clearTimeout(timeoutId);
      clearInterval(heartbeatId);
      reject(error);
    });

    child.on('close', (code, signal) => {
      clearTimeout(timeoutId);
      clearInterval(heartbeatId);
      recordOutput('stdout', stdoutRedactor.flush());
      recordOutput('stderr', stderrRedactor.flush());
      if (code === 0) {
        resolve(stdout);
        return;
      }

      const commandError = new Error(
        signal
          ? `Command failed with signal ${signal}: ${printable}`
          : `Command failed with exit code ${code}: ${printable}`,
      );
      // @ts-expect-error - attaching debug fields to improve failure diagnosis.
      commandError.stdout = stdout;
      // @ts-expect-error - attaching debug fields to improve failure diagnosis.
      commandError.stderr = stderr;
      reject(commandError);
    });
  });
}

/**
 * @param {unknown} value
 * @returns {any[]}
 */
function normalizeBuilds(value) {
  return Array.isArray(value) ? value : [value];
}

/**
 * @param {any} build
 * @returns {string}
 */
function getBuildId(build) {
  const id = build?.id ?? build?.buildId ?? null;
  return id ? String(id) : '';
}

/**
 * @param {any} build
 * @returns {string | null}
 */
function getBuildDetailsUrl(build) {
  return (
    build?.buildDetailsPageUrl ||
    build?.buildDetailsUrl ||
    build?.detailsUrl ||
    build?.url ||
    null
  );
}

/**
 * @param {any} build
 * @returns {number | null}
 */
function getBuildCreatedAtMs(build) {
  const raw = String(build?.createdAt ?? build?.created ?? build?.updatedAt ?? '').trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * @param {any} build
 * @returns {string}
 */
function getBuildFingerprintHash(build) {
  const a = build?.fingerprint?.hash;
  const b = build?.fingerprintHash;
  const c = build?.runtimeVersion; // runtimeVersion policy=fingerprint often matches, but prefer explicit fingerprint hash.
  return String(a ?? b ?? c ?? '').trim();
}

/**
 * @param {{ repoRoot: string; opts: { dryRun: boolean } }} params
 * @returns {string}
 */
function resolveGitCommitHash({ repoRoot, opts }) {
  const sha = String(process.env.GITHUB_SHA ?? '').trim();
  if (sha) return sha;
  if (opts.dryRun) return 'DRY_RUN_SHA';
  return run(opts, 'git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    stdio: 'pipe',
    timeoutMs: 10_000,
  }).trim();
}

/**
 * @param {{
 *   opts: { dryRun: boolean };
 *   uiDir: string;
 *   easCliVersion: string;
 *   platform: string;
 *   profile: string;
 *   gitCommitHash: string;
 * }} params
 * @returns {any[]}
 */
function fetchCloudBuildList({ opts, uiDir, easCliVersion, platform, profile, gitCommitHash }) {
  const listJson = run(
    opts,
    'npx',
    [
      '--yes',
      `eas-cli@${easCliVersion}`,
      'build:list',
      '--platform',
      platform,
      '--build-profile',
      profile,
      ...(gitCommitHash ? ['--git-commit-hash', gitCommitHash] : []),
      '--limit',
      '20',
      '--json',
      '--non-interactive',
    ],
    { cwd: uiDir, env: withEasGitCaseSensitiveEnv(process.env), stdio: 'pipe', timeoutMs: 5 * 60_000 },
  ).trim();
  return normalizeBuilds(parseEasBuildListFromCommandOutput(listJson, 'eas build:list'));
}

/**
 * @param {{
 *   opts: { dryRun: boolean };
 *   uiDir: string;
 *   easCliVersion: string;
 *   platform: string;
 *   profile: string;
 *   env: Record<string, string>;
 * }} params
 * @returns {{ id: string; fingerprintHash: string } | null}
 */
function fetchLatestFinishedCloudBuildFingerprint({ opts, uiDir, easCliVersion, platform, profile, env }) {
  const listJson = run(
    opts,
    'npx',
    [
      '--yes',
      `eas-cli@${easCliVersion}`,
      'build:list',
      '--platform',
      platform,
      '--build-profile',
      profile,
      '--status',
      'finished',
      '--limit',
      '10',
      '--json',
      '--non-interactive',
    ],
    { cwd: uiDir, env, stdio: 'pipe', timeoutMs: 5 * 60_000 },
  ).trim();

  const builds = normalizeBuilds(parseEasBuildListFromCommandOutput(listJson, 'eas build:list --status finished'))
    .filter((b) => b && typeof b === 'object')
    .sort((a, b) => (getBuildCreatedAtMs(b) ?? 0) - (getBuildCreatedAtMs(a) ?? 0));
  if (builds.length === 0) return null;

  const latest = builds[0];
  const id = getBuildId(latest);
  const fingerprintHash = getBuildFingerprintHash(latest);
  return { id, fingerprintHash };
}

/**
 * @param {{
 *   opts: { dryRun: boolean };
 *   uiDir: string;
 *   easCliVersion: string;
 *   platform: string;
 *   profile: string;
 *   fingerprintHash: string;
 *   env: Record<string, string>;
 * }} params
 * @returns {{ id: string; status: string } | null}
 */
function fetchLatestCloudBuildForFingerprint({ opts, uiDir, easCliVersion, platform, profile, fingerprintHash, env }) {
  const hash = String(fingerprintHash ?? '').trim();
  if (!hash) return null;

  const listJson = run(
    opts,
    'npx',
    [
      '--yes',
      `eas-cli@${easCliVersion}`,
      'build:list',
      '--platform',
      platform,
      '--build-profile',
      profile,
      '--fingerprint-hash',
      hash,
      '--limit',
      '10',
      '--json',
      '--non-interactive',
    ],
    { cwd: uiDir, env, stdio: 'pipe', timeoutMs: 5 * 60_000 },
  ).trim();

  const builds = normalizeBuilds(parseEasBuildListFromCommandOutput(listJson, 'eas build:list --fingerprint-hash'))
    .filter((b) => b && typeof b === 'object')
    .sort((a, b) => (getBuildCreatedAtMs(b) ?? 0) - (getBuildCreatedAtMs(a) ?? 0));
  if (builds.length === 0) return null;

  const latest = builds[0];
  const id = getBuildId(latest);
  const status = String(latest?.status ?? '').trim();
  return id ? { id, status } : null;
}

/**
 * @param {{
 *   opts: { dryRun: boolean };
 *   uiDir: string;
 *   platform: string;
 *   profile: string;
 *   env: Record<string, string>;
 * }} params
 * @returns {Promise<string>}
 */
async function generateCurrentProjectFingerprintHash({ opts, uiDir, platform, profile, env }) {
  return generateProjectFingerprintHash({
    uiDir, platform, profile, env,
    capture: (command, args, extra) => runCaptureWithHeartbeat(opts, command, args, {
      ...extra, heartbeatLabel: `Expo fingerprint (${platform})`, echoOutput: false,
    }),
  });
}

/**
 * @param {{
 *   builds: any[];
 *   platform: string;
 *   scheduledAfterMs: number;
 * }} params
 * @returns {any[]}
 */
function selectScheduledCloudBuilds({ builds, platform, scheduledAfterMs }) {
  const requestedPlatforms = platform === 'all' ? ['ios', 'android'] : [platform];
  const selected = [];
  for (const requestedPlatform of requestedPlatforms) {
    const matching = builds
      .filter((build) => String(build?.platform ?? '').toLowerCase() === requestedPlatform)
      .sort((a, b) => (getBuildCreatedAtMs(b) ?? 0) - (getBuildCreatedAtMs(a) ?? 0));
    if (matching.length === 0) {
      fail(`Unable to resolve the scheduled ${requestedPlatform} cloud build from EAS build:list output.`);
    }
    const recent = matching.filter((build) => {
      const createdAtMs = getBuildCreatedAtMs(build);
      return createdAtMs !== null && createdAtMs >= scheduledAfterMs - 60_000;
    });
    const chosen = recent[0] ?? null;
    if (!chosen) {
      fail(`Unable to resolve the scheduled ${requestedPlatform} cloud build from EAS build:list output.`);
    }
    selected.push(chosen);
  }
  return selected;
}

/**
 * @param {{
 *   opts: { dryRun: boolean };
 *   uiDir: string;
 *   easCliVersion: string;
 *   buildId: string;
 * }} params
 * @returns {any}
 */
function fetchBuildViewJson({ opts, uiDir, easCliVersion, buildId }) {
  const viewJson = run(
    opts,
    'npx',
    ['--yes', `eas-cli@${easCliVersion}`, 'build:view', String(buildId), '--json'],
    { cwd: uiDir, env: withEasGitCaseSensitiveEnv(process.env), stdio: 'pipe', timeoutMs: 5 * 60_000 },
  ).trim();
  const viewParsed = parseEasBuildFromCommandOutput(viewJson, `eas build:view ${buildId}`);
  return Array.isArray(viewParsed) ? viewParsed[0] : viewParsed;
}

/**
 * @param {any[]} builds
 */
function logCreatedBuilds(builds) {
  console.log('EAS builds created by this run:');
  for (const build of builds) {
    const id = getBuildId(build) || null;
    const status = build?.status ?? null;
    const detailsUrl = getBuildDetailsUrl(build);
    console.log(`- ${String(build?.platform ?? 'unknown')}: ${String(status ?? 'unknown')}${id ? ` (${id})` : ''}${detailsUrl ? ` ${detailsUrl}` : ''}`);
  }
}

/**
 * @param {{
 *   opts: { dryRun: boolean };
 *   uiDir: string;
 *   easCliVersion: string;
 *   builds: any[];
 *   preloadedViews?: Map<string, any>;
 * }} params
 */
function dumpBuildViews({ opts, uiDir, easCliVersion, builds, preloadedViews = new Map() }) {
  const ids = builds.map((build) => getBuildId(build)).filter(Boolean);
  for (const id of ids) {
    console.log(`::group::eas build:view ${id}`);
    const build = preloadedViews.get(id) ?? fetchBuildViewJson({ opts, uiDir, easCliVersion, buildId: id });
    const error =
      build?.error?.message ||
      build?.error?.errors?.[0]?.message ||
      (typeof build?.error === 'string' ? build.error : null) ||
      null;
    const out = {
      id: build?.id ?? null,
      platform: build?.platform ?? null,
      status: build?.status ?? null,
      detailsUrl: build?.buildDetailsPageUrl || build?.buildDetailsUrl || build?.detailsUrl || null,
      error,
      logs: build?.logs?.url || build?.logUrl || null,
      artifacts: build?.artifacts ?? null,
    };
    console.log(JSON.stringify(out, null, 2));
    console.log('');
    console.log('eas build:view (human output):');
    run(opts, 'npx', ['--yes', `eas-cli@${easCliVersion}`, 'build:view', String(id)], {
      cwd: uiDir,
      env: withEasGitCaseSensitiveEnv(process.env),
      timeoutMs: 5 * 60_000,
    });
    console.log('::endgroup::');
  }
}

/**
 * EAS keeps version allocation in eas.json. A rehearsal uses a disposable
 * checkout and switches only the selected build to local versioning.
 * @param {string} uiDir
 * @param {string} profile
 */
function useLocalRehearsalVersion(uiDir, profile) {
  const easPath = path.join(uiDir, 'eas.json');
  const original = fs.readFileSync(easPath, 'utf8');
  const config = JSON.parse(original);
  config.cli.appVersionSource = 'local';
  config.build[profile].autoIncrement = false;
  config.build[profile].ios = { ...config.build[profile].ios, autoIncrement: false };
  const rehearsalConfig = `${JSON.stringify(config, null, 2)}\n`;
  const temporary = `${easPath}.${process.pid}.tmp`;
  /** @param {string} content */
  const write = (content) => {
    fs.writeFileSync(temporary, content, { flag: 'wx' });
    try {
      fs.renameSync(temporary, easPath);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  };
  write(rehearsalConfig);
  return () => {
    if (fs.readFileSync(easPath, 'utf8') !== rehearsalConfig) {
      throw new Error('eas.json changed during rehearsal');
    }
    write(original);
  };
}

async function main() {
  const repoRoot = path.resolve(process.cwd());
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      profile: { type: 'string' },
      out: { type: 'string' },
      'build-mode': { type: 'string', default: 'cloud' },
      'local-runtime': { type: 'string', default: 'host' },
      'artifact-out': { type: 'string', default: '' },
      interactive: { type: 'string', default: 'auto' },
      'eas-cli-version': { type: 'string', default: '' },
      'dump-view': { type: 'string', default: 'true' },
      'fingerprint-mode': { type: 'string', default: 'always' },
      wait: { type: 'string', default: 'true' },
      rehearsal: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const platform = String(values.platform ?? '').trim();
  const profile = String(values.profile ?? '').trim();
  const outPath = String(values.out ?? '').trim();
  if (!platform) fail('--platform is required');
  if (!profile) fail('--profile is required');
  if (!outPath) fail('--out is required');
  if (platform !== 'ios' && platform !== 'android' && platform !== 'all') {
    fail(`--platform must be 'ios', 'android', or 'all' (got: ${platform})`);
  }

  const dryRun = values['dry-run'] === true;
  const opts = { dryRun };

  const buildModeRaw = String(values['build-mode'] ?? '').trim().toLowerCase() || 'cloud';
  if (buildModeRaw !== 'cloud' && buildModeRaw !== 'local') {
    fail(`--build-mode must be 'cloud' or 'local' (got: ${values['build-mode']})`);
  }
  const buildMode = /** @type {'cloud' | 'local'} */ (buildModeRaw);

  const localRuntimeRaw = String(values['local-runtime'] ?? '').trim().toLowerCase() || 'host';
  if (localRuntimeRaw !== 'host' && localRuntimeRaw !== 'dagger') {
    fail(`--local-runtime must be 'host' or 'dagger' (got: ${values['local-runtime']})`);
  }
  const localRuntime = /** @type {'host' | 'dagger'} */ (localRuntimeRaw);

  const rehearsal = values.rehearsal === true;
  if (rehearsal && (platform !== 'ios' || buildMode !== 'local' || localRuntime !== 'host')) {
    fail('--rehearsal requires a host-local iOS build');
  }

  let interactiveOverride = 'auto';
  try {
    interactiveOverride = normalizeInteractiveOverride(values.interactive);
  } catch (error) {
    fail(/** @type {Error} */ (error).message);
  }

  const interactivity =
    localRuntime === 'dagger'
      ? resolveExpoInteractivity({ interactiveOverride, defaultMode: 'non-interactive' })
      : resolveExpoInteractivity({ interactiveOverride });
  const { isCi, nonInteractive, source } = interactivity;
  if (localRuntime === 'dagger' && source === 'arg-force-interactive') {
    fail("Interactive Expo local builds are not supported with --local-runtime dagger. Use --local-runtime host or --interactive false.");
  }
  const expoToken = String(process.env.EXPO_TOKEN ?? '').trim();
  // Expo token is required for non-interactive cloud builds (CI/default) and for dagger-powered local builds.
  // Interactive cloud builds can rely on the operator's local EAS auth (contract tests stub `npx eas`).
  if ((localRuntime === 'dagger' || (buildMode === 'cloud' && nonInteractive)) && !expoToken) {
    fail('EXPO_TOKEN is required for Expo native builds.');
  }

  const dumpView = parseBool(values['dump-view'], '--dump-view');
  const waitForBuild = parseBool(values.wait, '--wait');
  const easCliVersion =
    String(values['eas-cli-version'] ?? '').trim() || String(process.env.EAS_CLI_VERSION ?? '').trim() || '18.0.1';

  const fingerprintModeRaw = String(values['fingerprint-mode'] ?? '').trim().toLowerCase() || 'always';
  if (fingerprintModeRaw !== 'always' && fingerprintModeRaw !== 'if-changed') {
    fail(`--fingerprint-mode must be 'always' or 'if-changed' (got: ${values['fingerprint-mode']})`);
  }
  /** @type {'always' | 'if-changed'} */
  const fingerprintMode = fingerprintModeRaw;
  if (buildMode === 'cloud' && fingerprintMode === 'if-changed' && !nonInteractive) {
    fail(
      [
        "Fingerprint-gated cloud builds require non-interactive mode (so we can call 'eas fingerprint:generate' / 'eas build:list' with --json).",
        "Fix: pass '--interactive false' (or run in CI) and ensure EXPO_TOKEN is set.",
      ].join('\n'),
    );
  }

  // Some Expo config/plugins assume NODE_ENV is always set and fail hard when it's missing.
  // Ensure it's set for both cloud and local builds when the operator hasn't explicitly set it.
  const resolvedNodeEnv = resolveNodeEnvironmentForProfile(profile);
  if (resolvedNodeEnv && !String(process.env.NODE_ENV ?? '').trim()) {
    process.env.NODE_ENV = resolvedNodeEnv;
  }

  console.log(
    `[pipeline] expo native build: mode=${buildMode}${buildMode === 'local' ? ` runtime=${localRuntime}` : ''} platform=${platform} profile=${profile}`,
  );

  const uiDir = path.join(repoRoot, 'apps', 'ui');
  const manifestRuntimeVersion = readMobileManifestRuntimeVersion(path.join(uiDir, 'package.json'));
  const easJsonPath = path.join(uiDir, 'eas.json');
  const easProfileEnv = resolveEasBuildProfileEnv({ easJsonPath, profileId: profile });
  const profileAppEnv = String(easProfileEnv.APP_ENV ?? '').trim();
  if (profileAppEnv) {
    console.log(`[pipeline] expo native build: profile APP_ENV=${profileAppEnv}`);
  }
  const artifactOut = String(values['artifact-out'] ?? '').trim();
  const expoWebModalEnv = { EXPO_UNSTABLE_WEB_MODAL: '1' };
  // The EAS worker profile carries whitespace because its JSON schema rejects
  // empty strings. Local child processes use the release builder's empty value.
  const easCommandEnv = withEasGitCaseSensitiveEnv(withoutSourceRunnerPublicKey({
    ...process.env,
    ...easProfileEnv,
    ...expoWebModalEnv,
  }));
  if (!usesMobileFingerprintRuntime(profileAppEnv)) {
    easCommandEnv.HAPPIER_EXPO_RUNTIME_VERSION = resolveMobileRuntimeVersion(profileAppEnv, '', { env: easCommandEnv, manifestRuntimeVersion });
    easCommandEnv.EXPO_UPDATES_FINGERPRINT_OVERRIDE = '';
  }

  if (buildMode === 'local') {
    if (platform === 'all') {
      fail("--platform 'all' is not supported in --build-mode local (build per-platform instead).");
    }
    if (!artifactOut) {
      fail('--artifact-out is required when --build-mode local');
    }

    let admittedFingerprintHash = '';
    if (fingerprintMode === 'if-changed') {
      admittedFingerprintHash = await generateCurrentProjectFingerprintHash({ opts, uiDir, platform, profile, env: easCommandEnv });
      const environment = normalizeMobileReleaseEnvironment(profileAppEnv);
      const previous = !dryRun && environment ? readReleasedNativeFingerprint({
        environment, platform, profile,
        capture: (command, args) => run(opts, command, args, {
          cwd: repoRoot, env: { ...process.env, GH_REPO: process.env.GH_REPO || process.env.GITHUB_REPOSITORY || '' }, stdio: 'pipe',
        }),
      }) : null;
      const runtimeVersion = resolveMobileRuntimeVersion(profileAppEnv, admittedFingerprintHash, { env: easCommandEnv, manifestRuntimeVersion });
      const changed = !previous || previous.fingerprintHash !== admittedFingerprintHash || previous.runtimeVersion !== runtimeVersion;
      console.log(`[pipeline] expo native fingerprint: platform=${platform} profile=${profile} current=${admittedFingerprintHash} previous=${previous?.fingerprintHash ?? '<none>'} changed=${changed}`);
      if (!changed) {
        writeJson(outPath, { mode: 'local', platform, profile, fingerprintMode, skipped: true,
          reason: 'fingerprint unchanged (no native build needed)', fingerprintHash: admittedFingerprintHash, runtimeVersion });
        return;
      }
    }

	    if (localRuntime === 'dagger') {
	      if (platform !== 'android') {
	        fail("--local-runtime dagger is currently supported only for --platform android.");
	      }
        const daggerContainerPlatform = String(process.env.HAPPIER_EXPO_ANDROID_DAGGER_CONTAINER_PLATFORM ?? '').trim();
	      if (!dryRun && daggerContainerPlatform.includes('amd64')) {
	        assertDockerCanRunLinuxAmd64();
	      }

	      const outAbs = path.resolve(repoRoot, outPath);
	      const artifactAbs = path.resolve(repoRoot, artifactOut);
      const outJsonName = path.basename(outAbs);
      const artifactName = path.basename(artifactAbs);
      if (!outJsonName || outJsonName === '.' || outJsonName === '..') fail(`Invalid --out path: ${outAbs}`);
      if (!artifactName || artifactName === '.' || artifactName === '..') fail(`Invalid --artifact-out path: ${artifactAbs}`);
      const exportDirAbs = path.dirname(artifactAbs);
      const exportedOutJsonAbs = path.join(exportDirAbs, outJsonName);

      const expoAppSlug = String(process.env.EXPO_APP_SLUG ?? '').trim();
	      const expoAppScheme = String(process.env.EXPO_APP_SCHEME ?? '').trim();
	      const expoAppName = String(process.env.EXPO_APP_NAME ?? '').trim();
	      const expoAppBundleId = String(process.env.EXPO_APP_BUNDLE_ID ?? '').trim();
	      const sentryAuthToken = String(process.env.SENTRY_AUTH_TOKEN ?? '').trim();

	      const staged = dryRun ? null : stageRepoForDagger({ repoRoot });
	      const daggerRepoArg = dryRun ? '.' : staged?.stagedRepoDir;

	      try {
	        if (!dryRun) {
	          fs.mkdirSync(exportDirAbs, { recursive: true });
	        }

          // Dagger secret args use `env://NAME` indirections. Ensure the dagger CLI process
          // environment contains the referenced vars so they don't resolve as Missing.
          const daggerEnv = { ...process.env, ...expoWebModalEnv, EXPO_TOKEN: expoToken };
          if (sentryAuthToken) daggerEnv.SENTRY_AUTH_TOKEN = sentryAuthToken;

	        run(
	          opts,
	          'dagger',
	          [
	            '--progress',
            'plain',
            '-m',
            './dagger',
            'call',
            '-o',
            exportDirAbs,
            'expo-android-local-build',
            '--repo',
            String(daggerRepoArg),
            '--profile',
            profile,
            '--artifact-name',
            artifactName,
            '--out-json-name',
	            outJsonName,
	            '--expo-token',
	            resolveDaggerSecretArg('EXPO_TOKEN'),
	            ...(sentryAuthToken
	              ? ['--sentry-auth-token', resolveDaggerSecretArg('SENTRY_AUTH_TOKEN')]
	              : []),
	            '--eas-cli-version',
	            easCliVersion,
	            ...(daggerContainerPlatform ? ['--container-platform', daggerContainerPlatform] : []),
	            ...(expoAppSlug ? ['--expo-app-slug', expoAppSlug] : []),
            ...(expoAppScheme ? ['--expo-app-scheme', expoAppScheme] : []),
            ...(expoAppName ? ['--expo-app-name', expoAppName] : []),
	            ...(expoAppBundleId ? ['--expo-app-bundle-id', expoAppBundleId] : []),
	          ],
	          { cwd: repoRoot, stdio: 'inherit', env: daggerEnv },
	        );
	      } finally {
	        if (staged) {
	          staged.cleanup();
	        }
	      }

	      if (!dryRun) {
	        if (!fs.existsSync(artifactAbs)) fail(`Missing build artifact at: ${artifactAbs}`);
        if (platform === 'android' && artifactAbs.endsWith('.aab')) verifyAndroidPageSize({ aabPath: artifactAbs });
	        if (!fs.existsSync(exportedOutJsonAbs)) {
	          // The module always exports metadata next to the artifact, then we copy it into place.
	          fail(`Missing build metadata json at: ${exportedOutJsonAbs}`);
	        }

	        // The metadata JSON produced inside the container points at container-local paths (e.g. `/tmp/...`).
	        // Rewrite it to reference the exported host artifact path so follow-up steps can read it.
	        const exportedJson = fs.readFileSync(exportedOutJsonAbs, 'utf8');
	        const rewritten = rewriteEasLocalBuildArtifactPath({ rawJson: exportedJson, artifactPath: artifactAbs });
	        fs.mkdirSync(path.dirname(outAbs), { recursive: true });
	        fs.writeFileSync(outAbs, rewritten, 'utf8');
	        if (exportedOutJsonAbs !== outAbs) {
	          try {
	            fs.rmSync(exportedOutJsonAbs, { force: true });
	          } catch {
	            // best-effort cleanup only
	          }
	        }

	        if (!fs.existsSync(outAbs)) fail(`Missing build metadata json at: ${outAbs}`);
	        // Ensure JSON is parseable.
        JSON.parse(fs.readFileSync(outAbs, 'utf8'));
      }
      return;
    }

    const absOut = path.resolve(repoRoot, artifactOut);
    if (!dryRun) fs.mkdirSync(path.dirname(absOut), { recursive: true });

    const baseEnv = /** @type {Record<string, string>} */ (withoutSourceRunnerPublicKey({
      ...process.env,
      ...easProfileEnv,
      ...expoWebModalEnv,
      ...(rehearsal && { EXPO_NO_CAPABILITY_SYNC: '1', SENTRY_DISABLE_AUTO_UPLOAD: 'true' }),
    }));
    const buildEnvBase = withUtf8LocaleDefaults(baseEnv);
    const buildEnv = createEasLocalBuildEnv({ baseEnv: buildEnvBase, platform });
    // Refuse missing local tools before project fingerprinting starts external work.
    if (platform === 'ios' && !dryRun) {
      if (!commandExists('fastlane', buildEnv)) {
        fail(
          [
            'fastlane is required for local iOS builds (EAS local build uses fastlane under the hood).',
            'Install it once:',
            '  brew install fastlane',
            'Or ensure `fastlane` is available on PATH.',
          ].join('\n'),
        );
      }
      if (!commandExists('pod', buildEnv)) {
        fail(
          [
            'cocoapods is required for local iOS builds (pod install).',
            'Install it once:',
            '  brew install cocoapods',
            'Or ensure `pod` is available on PATH.',
          ].join('\n'),
        );
      }
    }

    const canonicalFingerprintHash = admittedFingerprintHash || await generateCurrentProjectFingerprintHash({
      opts,
      uiDir,
      platform,
      profile,
      env: easCommandEnv,
    });
    buildEnv.EXPO_UPDATES_FINGERPRINT_OVERRIDE = usesMobileFingerprintRuntime(profileAppEnv) ? canonicalFingerprintHash : '';
    buildEnv.HAPPIER_EXPO_RUNTIME_VERSION = resolveMobileRuntimeVersion(profileAppEnv, canonicalFingerprintHash, { env: buildEnv, manifestRuntimeVersion });
    if (platform === 'ios') {
      // CocoaPods on macOS can crash when locale is `C`/`C.UTF-8` even if the terminal locale is set.
      // Force a known UTF-8 locale for the local build subprocess tree.
      buildEnv.LANG = 'en_US.UTF-8';
      buildEnv.LC_ALL = 'en_US.UTF-8';
    }

    const reactNativeAndroidArtifactBuilder = path.join(uiDir, 'scripts', 'buildReactNativeAndroidArtifact.mjs');
    if (platform === 'android' && fs.existsSync(reactNativeAndroidArtifactBuilder)) {
      run(opts, process.execPath, [reactNativeAndroidArtifactBuilder, '--prepare'], {
        cwd: uiDir, env: buildEnv, stdio: 'inherit',
      });
    }

    const stageForEas = shouldStageRepoForEasLocalBuild({ env: baseEnv, dryRun });
    // Stage the repo for EAS local builds so:
    // - autoIncrement/build-number changes don't touch the real working tree
    // - git ignorecase/casing and dirty-tree checks don't block local iteration
    // - local-only files like `.env*` don't leak into build contexts
    //
    // When running inside Dagger, the mounted repo is already ephemeral and staging can explode
    // Dagger's engine cache (millions of inodes under /tmp). Prefer building in-place.
    const staged = stageForEas ? stageRepoForDagger({ repoRoot }) : null;
    const effectiveRepoDir = staged?.stagedRepoDir ?? repoRoot;
    const effectiveUiDir = path.join(effectiveRepoDir, 'apps', 'ui');
    let restoreConfig;
    let buildFailed = false;

    try {
      if (rehearsal && !dryRun) restoreConfig = useLocalRehearsalVersion(effectiveUiDir, profile);
      // Do not symlink the real repo's node_modules into the staged context.
      // Our app uses `runtimeVersion: { policy: "fingerprint" }`, so a preexisting node_modules tree can
      // skew the computed fingerprint before EAS local build performs its own dependency install.
      // That drift fails the build with "Runtime version mismatch" in the CONFIGURE_EXPO_UPDATES step.
      ensureStagedGitRepo({ repoDir: effectiveRepoDir, env: buildEnv, dryRun });
      const localArgs = [
        '--yes',
        `eas-cli@${easCliVersion}`,
        'build',
        '--platform',
        platform,
        '--profile',
        profile,
        '--local',
        '--output',
        absOut,
        ...(nonInteractive || rehearsal ? ['--non-interactive'] : []),
        ...(rehearsal ? ['--freeze-credentials'] : []),
      ];
      for (let attempt = 0; ; attempt += 1) {
        try {
          await runCaptureWithHeartbeat(
            opts,
            'npx',
            localArgs,
            {
              cwd: effectiveUiDir,
              env: withEasGitCaseSensitiveEnv(buildEnv),
              heartbeatLabel: `eas local ${platform} build`,
            },
          );
          break;
        } catch (error) {
          // Retry only the observed Gradle dependency-fetch refusal, at its build owner.
          if (
            platform === 'android' &&
            attempt === 0 &&
            /Could not GET 'https:\/\/repo\.maven\.apache\.org\/maven2\/[^'\r\n]+'\. Received status code 429 from server: Too Many Requests/.test(stringifyExecFailure(error))
          ) {
            console.warn('[pipeline] retrying local Android build once after Maven Central GET returned HTTP 429 (Too Many Requests)');
            continue;
          }
          if (!isIgnorableEasLocalCleanupFailure({ error, artifactPath: absOut })) {
            throw error;
          }
          console.warn('[pipeline] ignoring EAS local cleanup failure after successful artifact write');
          break;
        }
      }
    } catch (error) {
      buildFailed = true;
      throw error;
    } finally {
      try {
        if (staged) staged.cleanup();
        else restoreConfig?.();
      } catch (error) {
        if (!buildFailed) throw error;
        console.warn('[pipeline] EAS build cleanup failed:', error);
      }
    }

    if (!dryRun) {
      if (!fs.existsSync(absOut)) {
        fail(`Missing EAS local build output at: ${absOut}`);
      }
      if (platform === 'android' && absOut.endsWith('.aab')) verifyAndroidPageSize({ aabPath: absOut });
    }

    writeJson(outPath, {
      mode: 'local',
      platform,
      profile,
      artifactPath: absOut,
      fingerprintHash: canonicalFingerprintHash,
      runtimeVersion: buildEnv.HAPPIER_EXPO_RUNTIME_VERSION,
    });

    return;
  }

  console.log(
    '[pipeline] expo native build (cloud): waiting for EAS to schedule builds (output is quiet until build IDs are returned; this can take several minutes on large uploads).',
  );
  /** @type {any[]} */
  let builds = [];
  /** @type {Map<string, any>} */
  const preloadedViews = new Map();

  if (nonInteractive) {
    /** @type {('android' | 'ios')[]} */
    const requestedPlatforms = platform === 'all' ? ['android', 'ios'] : [/** @type {'android' | 'ios'} */ (platform)];
    /** @type {('android' | 'ios')[]} */
    let platformsToBuild = requestedPlatforms;
    /** @type {Map<'android' | 'ios', string>} */
    const admittedFingerprints = new Map();

    if (fingerprintMode === 'if-changed') {
      /** @type {('android' | 'ios')[]} */
      const needed = [];

      for (const p of requestedPlatforms) {
        const currentHash = await generateCurrentProjectFingerprintHash({
          opts,
          uiDir,
          platform: p,
          profile,
          env: easCommandEnv,
        });
        const existing = fetchLatestCloudBuildForFingerprint({
          opts,
          uiDir,
          easCliVersion,
          platform: p,
          profile,
          fingerprintHash: currentHash,
          env: easCommandEnv,
        });
        const existingStatus = String(existing?.status ?? '').trim();
        const existingOk = Boolean(existing?.id) && existingStatus && existingStatus !== 'ERRORED' && existingStatus !== 'CANCELED';
        if (existingOk) {
          console.log(
            `[pipeline] expo native fingerprint: platform=${p} current=${currentHash || '<missing>'} existingBuild=${existing?.id || '<missing>'} status=${existingStatus} changed=false`,
          );
          continue;
        }

        const previous = fetchLatestFinishedCloudBuildFingerprint({
          opts,
          uiDir,
          easCliVersion,
          platform: p,
          profile,
          env: easCommandEnv,
        });

        const previousHash = String(previous?.fingerprintHash ?? '').trim();
        const changed = !currentHash || !previousHash ? true : currentHash !== previousHash;
        console.log(
          `[pipeline] expo native fingerprint: platform=${p} current=${currentHash || '<missing>'} latest=${previousHash || '<missing>'} changed=${changed}`,
        );
        if (changed) {
          needed.push(p);
          admittedFingerprints.set(p, currentHash);
        }
      }

      platformsToBuild = needed;
      if (platformsToBuild.length === 0) {
        if (dryRun) return;
        writeJson(outPath, {
          mode: 'cloud',
          platform,
          profile,
          fingerprintMode,
          skipped: true,
          reason: 'fingerprint unchanged (no native build needed)',
        });
        return;
      }
    }

    /** @type {any[]} */
    const scheduled = [];
    for (const p of platformsToBuild) {
      let platformBuildEnv = easCommandEnv;
      if (usesMobileFingerprintRuntime(profileAppEnv)) {
        const fingerprint = admittedFingerprints.get(p) ?? await generateCurrentProjectFingerprintHash({
          opts, uiDir, platform: p, profile, env: easCommandEnv,
        });
        platformBuildEnv = {
          ...easCommandEnv,
          HAPPIER_EXPO_RUNTIME_VERSION: resolveMobileRuntimeVersion(profileAppEnv, fingerprint, { env: easCommandEnv, manifestRuntimeVersion }),
          EXPO_UPDATES_FINGERPRINT_OVERRIDE: fingerprint,
        };
      }
      const easJson = (
        await runCaptureWithHeartbeat(
          opts,
          'npx',
          [
            '--yes',
            `eas-cli@${easCliVersion}`,
            'build',
            '--platform',
            p,
            '--profile',
            profile,
            ...(waitForBuild ? ['--wait'] : ['--no-wait']),
            '--non-interactive',
            '--json',
          ],
          { cwd: uiDir, env: platformBuildEnv, heartbeatLabel: `Expo cloud build scheduling (${p})` },
        )
      ).trim();

      if (dryRun) return;

      scheduled.push(...normalizeBuilds(parseEasBuildsFromCommandOutput(easJson, 'eas build')));
    }

    builds = scheduled;
    if (!dryRun) {
      // Contract: cloud builds always write an array (even for single-platform invocations)
      // so downstream tooling can treat the file uniformly.
      writeJson(outPath, builds);
    }
  } else {
    const scheduledAfterMs = Date.now();
    run(
      opts,
      'npx',
      [
        '--yes',
        `eas-cli@${easCliVersion}`,
        'build',
        '--platform',
        platform,
        '--profile',
        profile,
        ...(waitForBuild ? ['--wait'] : ['--no-wait']),
      ],
      { cwd: uiDir, env: easCommandEnv, stdio: 'inherit' },
    );
    console.log('[pipeline] expo native build (cloud): resolving scheduled build metadata from EAS build:list/build:view');
    const gitCommitHash = resolveGitCommitHash({ repoRoot, opts });
    if (dryRun) {
      run(
        opts,
        'npx',
        [
          '--yes',
          `eas-cli@${easCliVersion}`,
          'build:list',
          '--platform',
          platform,
          '--build-profile',
          profile,
          ...(gitCommitHash ? ['--git-commit-hash', gitCommitHash] : []),
          '--limit',
          '20',
          '--json',
          '--non-interactive',
        ],
        { cwd: uiDir, env: easCommandEnv, stdio: 'pipe', timeoutMs: 5 * 60_000 },
      );
      run(
        opts,
        'npx',
        ['--yes', `eas-cli@${easCliVersion}`, 'build:view', 'DRY_RUN_BUILD_ID', '--json'],
        { cwd: uiDir, env: easCommandEnv, stdio: 'pipe', timeoutMs: 5 * 60_000 },
      );
      return;
    }
    const buildList = fetchCloudBuildList({ opts, uiDir, easCliVersion, platform, profile, gitCommitHash });
    const scheduledBuilds = selectScheduledCloudBuilds({ builds: buildList, platform, scheduledAfterMs });
    builds = scheduledBuilds.map((build) => {
      const buildId = getBuildId(build);
      if (!buildId) fail('Resolved EAS build is missing an id.');
      const resolved = fetchBuildViewJson({ opts, uiDir, easCliVersion, buildId });
      preloadedViews.set(buildId, resolved);
      return resolved;
    });
    if (!dryRun) {
      // Contract: cloud builds always write an array (even for single-platform invocations)
      // so downstream tooling can treat the file uniformly.
      writeJson(outPath, builds);
    }
  }

  if (!dryRun) {
    logCreatedBuilds(builds);
    if (dumpView) {
      dumpBuildViews({ opts, uiDir, easCliVersion, builds, preloadedViews });
    }
  }
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
