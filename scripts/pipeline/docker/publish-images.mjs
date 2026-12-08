// @ts-check

import { listRetiredReleaseChannelAliases } from '../release/lib/public-release-rings.mjs';

import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveHostedImages } from './hosted-images.mjs';
import { resolveOptionalDockerBuildArgs } from './resolve-build-args.mjs';
import { resolveDockerTagSpec } from './resolve-tag-spec.mjs';
import {
  resolveDockerReleaseArtifactInputs,
  dockerReleaseArtifactInputsToBuildArgs,
} from './resolve-release-artifact-build-args.mjs';
import { maybeTrackSentryRelease } from '../sentry/track-release.mjs';
import { runCommandWithEnv } from './runCommandWithEnv.mjs';

function fail(message) {
  console.error(message);
  process.exit(1);
}

const MULTIARCH_BUILDER_NAME = 'happier-multiarch';
const MULTIARCH_BUILDER_FALLBACK_NAME = 'happier-multiarch-docker-container';
const DEFAULT_BUILD_RETRIES = 2;
const DEFAULT_DOCKER_START_TIMEOUT_MS = 3 * 60_000;
const DEFAULT_DOCKER_START_POLL_INTERVAL_MS = 1_000;
// The build context is the candidate source (the working directory), but the trusted workflow-control checkout
// that runs this script owns the Dockerfiles, so a resumed release can build an older candidate with fixed recipes.
const CONTROL_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * @param {number} ms
 */
function sleepSync(ms) {
  const buf = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buf), 0, 0, ms);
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
 * @param {string} name
 * @param {number} defaultValue
 * @returns {number}
 */
function readPositiveIntegerEnv(name, defaultValue) {
  const raw = String(process.env[name] ?? '').trim();
  if (!raw) return defaultValue;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    fail(`${name} must be a positive integer (got: ${raw || '<empty>'})`);
  }
  return parsed;
}

/**
 * @param {string} raw
 * @returns {string[]}
 */
function splitCsvLower(raw) {
  const v = String(raw ?? '').trim();
  if (!v) return [];
  return v
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ dryRun?: boolean; stdio?: 'inherit' | 'pipe'; timeoutMs?: number }} [opts]
 */
function run(cmd, args, opts) {
  const dryRun = opts?.dryRun === true;
  const stdio = opts?.stdio ?? 'inherit';
  const timeoutMs = opts?.timeoutMs ?? 30 * 60_000;
  const printable = `${cmd} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`;
  if (dryRun) {
    console.log(`[dry-run] ${printable}`);
    return '';
  }

  return execFileSync(cmd, args, {
    env: process.env,
    encoding: 'utf8',
    stdio,
    timeout: timeoutMs,
  });
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv; stdio?: 'inherit' | 'pipe' }} [opts]
 */
function runWithEnv(cmd, args, opts) {
  const stdio = opts?.stdio ?? 'inherit';
  runCommandWithEnv({ cmd, args, env: opts?.env ?? process.env, stdio });
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function isTransientDockerBuildError(text) {
  const raw = String(text ?? '');
  return (
    /Cannot connect to the Docker daemon/i.test(raw) ||
    /error reading from server:\s*EOF/i.test(raw) ||
    /rpc error:\s*code\s*=\s*Unavailable/i.test(raw)
  );
}

/**
 * Stream a child process while capturing a tail of stderr for diagnostics.
 *
 * `docker buildx build` writes progress to stderr, so we stream both stdout and stderr to keep local runs readable.
 *
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ timeoutMs: number; maxStderrBytes?: number }} opts
 * @returns {Promise<{ exitCode: number; stderrTail: string }>}
 */
function runStreaming(cmd, args, opts) {
  const timeoutMs = opts.timeoutMs;
  const maxStderrBytes = opts.maxStderrBytes ?? 128 * 1024;

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    /** @type {string} */
    let stderrTail = '';
    /** @type {NodeJS.Timeout | undefined} */
    let timer;

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, timeoutMs);
    }

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.stdout.on('data', (chunk) => {
      try {
        process.stdout.write(chunk);
      } catch {
        // ignore
      }
    });

    child.stderr.on('data', (chunk) => {
      try {
        process.stderr.write(chunk);
      } catch {
        // ignore
      }
      try {
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        stderrTail = (stderrTail + text).slice(-maxStderrBytes);
      } catch {
        // ignore
      }
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ exitCode: typeof code === 'number' ? code : 1, stderrTail });
    });
  });
}

/**
 * Run `docker buildx build ...` with a small retry budget for transient Docker Desktop / BuildKit failures.
 *
 * This is especially important on macOS where Docker Desktop occasionally restarts the engine during long multi-arch builds.
 *
 * @param {{
 *   dockerArgs: string[];
 *   dryRun: boolean;
 *   retries?: number;
 *   onRetry?: (attempt: number, errorText: string) => void;
 * }} opts
 */
async function runDockerBuildxBuildWithRetry(opts) {
  const retries = Number.isFinite(opts.retries) ? opts.retries : DEFAULT_BUILD_RETRIES;
  const attempts = Math.max(1, retries);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (opts.dryRun) {
      run('docker', opts.dockerArgs, { dryRun: true });
      return;
    }

    const { exitCode, stderrTail } = await runStreaming('docker', opts.dockerArgs, {
      timeoutMs: 60 * 60_000,
    });
    if (exitCode === 0) return;

    const transient = isTransientDockerBuildError(stderrTail);
    if (transient && attempt < attempts) {
      opts.onRetry?.(attempt, stderrTail);
      continue;
    }

    const printable = `docker ${opts.dockerArgs.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`;
    const hint = transient ? ' (transient error)' : '';
    throw new Error(`[pipeline] docker buildx build failed${hint}: ${printable}`);
  }
}

/**
 * @param {{ dryRun: boolean }} opts
 */
function dockerPreflight(opts) {
  const startupTimeoutMs = readPositiveIntegerEnv(
    'HAPPIER_PIPELINE_DOCKER_START_TIMEOUT_MS',
    DEFAULT_DOCKER_START_TIMEOUT_MS,
  );
  const pollIntervalMs = readPositiveIntegerEnv(
    'HAPPIER_PIPELINE_DOCKER_START_POLL_INTERVAL_MS',
    DEFAULT_DOCKER_START_POLL_INTERVAL_MS,
  );
  console.log('[pipeline] docker preflight: docker info');
  try {
    run('docker', ['info'], { dryRun: opts.dryRun, stdio: 'pipe', timeoutMs: 10_000 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!opts.dryRun && process.platform === 'darwin') {
      console.warn('[pipeline] docker preflight: attempting to start Docker Desktop (macOS)');
      try {
        run('open', ['-a', 'Docker'], { dryRun: false, stdio: 'inherit', timeoutMs: 60_000 });
      } catch (openErr) {
        const openMsg = openErr instanceof Error ? openErr.message : String(openErr);
        console.warn(`[pipeline] docker preflight: failed to start Docker Desktop via open: ${openMsg}`);
      }

      const deadlineMs = Date.now() + startupTimeoutMs;
      while (Date.now() < deadlineMs) {
        try {
          run('docker', ['info'], { dryRun: false, stdio: 'pipe', timeoutMs: 10_000 });
          console.warn('[pipeline] docker preflight: Docker is up');
          return;
        } catch {
          sleepSync(pollIntervalMs);
        }
      }
    }
    fail(
      [
        '[pipeline] docker preflight failed: Docker daemon is not responding.',
        'Fix: restart Docker Desktop (and if it still fails, use Docker Desktop → Troubleshoot → Clean / Purge data).',
        `Error: ${msg}`,
      ].join('\n'),
    );
  }
}

/**
 * @param {{ dryRun: boolean }} opts
 */
function dockerLogin(opts) {
  const username = String(process.env.DOCKERHUB_USERNAME ?? '').trim();
  const token = String(process.env.DOCKERHUB_TOKEN ?? '').trim();
  if (opts.dryRun) {
    const printable = `docker login docker.io --username ${username || '$DOCKERHUB_USERNAME'} --password-stdin`;
    console.log(`[dry-run] ${printable}`);
    return;
  }

  if (!username) {
    fail('[pipeline] missing DOCKERHUB_USERNAME (required to push Docker images)');
  }
  if (!token) {
    fail('[pipeline] missing DOCKERHUB_TOKEN (required to push Docker images)');
  }

  console.log('[pipeline] docker login: docker.io');
  try {
    execFileSync('docker', ['login', '--username', username, '--password-stdin'], {
      env: process.env,
      input: `${token}\n`,
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 60_000,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    fail(
      [
        '[pipeline] docker login failed.',
        'Fix: verify DOCKERHUB_USERNAME/DOCKERHUB_TOKEN (token needs write access to the target repos).',
        `Error: ${msg}`,
      ].join('\n'),
    );
  }
}

/**
 * @returns {boolean}
 */
function isGithubActions() {
  return String(process.env.GITHUB_ACTIONS ?? '')
    .trim()
    .toLowerCase() === 'true';
}

/**
 * @param {string[]} args
 * @returns {string}
 */
function tryGh(args) {
  try {
    const out = execFileSync('gh', args, {
      env: process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10_000,
    });
    return String(out ?? '').trim();
  } catch {
    return '';
  }
}

/**
 * @param {{ dryRun: boolean }} opts
 */
function dockerLoginGhcr(opts) {
  const registry = String(process.env.GHCR_REGISTRY ?? 'ghcr.io').trim() || 'ghcr.io';
  const localMode = !isGithubActions();

  let username = String(process.env.GHCR_USERNAME ?? process.env.GITHUB_ACTOR ?? '').trim();
  // Prefer an explicit GHCR token/PAT. GHCR_PAT is supported for convenience since "PAT" is the common naming.
  let token = String(process.env.GHCR_TOKEN ?? process.env.GHCR_PAT ?? process.env.GITHUB_TOKEN ?? '').trim();

  if (!opts.dryRun && localMode) {
    if (!token) token = tryGh(['auth', 'token']);
    if (!username) username = tryGh(['api', 'user', '-q', '.login']);
  }

  if (opts.dryRun) {
    const printable = `docker login ${registry} --username ${username || '$GHCR_USERNAME'} --password-stdin`;
    console.log(`[dry-run] ${printable}`);
    return;
  }

  if (!username) {
    fail(
      [
        '[pipeline] missing GHCR_USERNAME (required to push GHCR images).',
        'Fix: set GHCR_USERNAME, or authenticate with GitHub CLI locally via `gh auth login`.',
      ].join('\n'),
    );
  }
  if (!token) {
    fail(
      [
        '[pipeline] missing GHCR_TOKEN (required to push GHCR images).',
        'Fix: set GHCR_TOKEN (or GHCR_PAT), or authenticate with GitHub CLI locally via `gh auth login`.',
      ].join('\n'),
    );
  }

  console.log(`[pipeline] docker login: ${registry}`);
  try {
    execFileSync('docker', ['login', registry, '--username', username, '--password-stdin'], {
      env: process.env,
      input: `${token}\n`,
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 60_000,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    fail(
      [
        `[pipeline] docker login failed for ${registry}.`,
        'Fix: verify GHCR_USERNAME/GHCR_TOKEN (token needs packages:write on the repo or org).',
        `Error: ${msg}`,
      ].join('\n'),
    );
  }
}

/**
 * @param {unknown} raw
 * @returns {Set<'dockerhub' | 'ghcr'>}
 */
function resolveRegistries(raw) {
  const fromEnv = String(process.env.PIPELINE_DOCKER_REGISTRIES ?? '').trim();
  const v = String(raw ?? '').trim() || fromEnv || 'dockerhub';
  const tokens = splitCsvLower(v);
  if (tokens.length === 0) return new Set(['dockerhub']);

  /** @type {Set<'dockerhub' | 'ghcr'>} */
  const out = new Set();
  for (const t of tokens) {
    if (t === 'dockerhub') {
      out.add('dockerhub');
      continue;
    }
    if (t === 'ghcr') {
      out.add('ghcr');
      continue;
    }
    fail(`Unsupported docker registry token: ${t} (supported: dockerhub,ghcr)`);
  }
  return out;
}

/**
 * @param {string} builderName
 * @param {{ dryRun: boolean }} opts
 * @returns {{ ok: boolean; output: string }}
 */
function tryInspectBuilder(builderName, opts) {
  if (opts.dryRun) {
    console.log(`[dry-run] docker buildx inspect ${builderName}`);
    return { ok: true, output: '' };
  }
  try {
    const out = run('docker', ['buildx', 'inspect', builderName], { dryRun: false, stdio: 'pipe' });
    return { ok: true, output: String(out ?? '') };
  } catch {
    return { ok: false, output: '' };
  }
}

/**
 * @param {string} inspectOutput
 * @returns {string}
 */
function parseBuildxDriver(inspectOutput) {
  const m = String(inspectOutput ?? '').match(/^\s*Driver:\s*([^\s]+)\s*$/m);
  return m ? String(m[1] ?? '').trim() : '';
}

/**
 * @template T
 * @param {readonly T[]} items
 * @returns {T[]}
 */
function uniq(items) {
  return Array.from(new Set(items));
}

/**
 * Ensures a docker-container buildx builder exists for multi-platform builds.
 *
 * We avoid mutating global Docker config by using `--builder <name>` on each build rather than `buildx use`.
 *
 * @param {{ dryRun: boolean }} opts
 * @returns {string} builder name to use
 */
function ensureMultiarchBuilder(opts) {
  const primary = tryInspectBuilder(MULTIARCH_BUILDER_NAME, opts);
  if (primary.ok) {
    const driver = parseBuildxDriver(primary.output);
    if (!driver || driver === 'docker-container') return MULTIARCH_BUILDER_NAME;
    // If the existing builder name points at the `docker` driver, it can't do multi-platform builds.
    // Create a dedicated docker-container builder under a stable fallback name.
  }

  // If the primary name doesn't exist OR is not docker-container, create a docker-container builder.
  const fallback = MULTIARCH_BUILDER_FALLBACK_NAME;
  const existingFallback = tryInspectBuilder(fallback, opts);
  if (!existingFallback.ok) {
    run(
      'docker',
      ['buildx', 'create', '--name', fallback, '--driver', 'docker-container'],
      { dryRun: opts.dryRun },
    );
  }
  return fallback;
}

async function main() {
  const { values } = parseArgs({
    options: {
      channel: { type: 'string' },
      registries: { type: 'string', default: '' },
      'source-ref': { type: 'string', default: '' },
      sha: { type: 'string', default: '' },
      'push-latest': { type: 'string', default: 'true' },
      'build-relay': { type: 'string', default: 'true' },
      // Workflow publication opts in explicitly. Keep direct/local invocations
      // backward-compatible unless they select the new image.
      'build-iroh-relay': { type: 'string', default: 'false' },
      'build-sqlite-helper': { type: 'string', default: 'false' },
      'build-voice-bridge': { type: 'string', default: 'false' },
      'build-dev-box': { type: 'string', default: 'true' },
      // Consumers of the generic hosted images: api/worker share relay-server; ui uses webapp.
      'hosted-services': { type: 'string', default: '' },
      'dry-run': { type: 'boolean', default: false },
      // Build every selected image for both platforms without registry login, push or release tracking.
      'no-push': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const channel = String(values.channel ?? '').trim();
  if (!channel) fail('--channel is required');

  const registries = resolveRegistries(values.registries);
  const { channelTag, floatTag, policyEnv } = resolveDockerTagSpec(channel);

  const pushLatest = parseBool(values['push-latest'], '--push-latest');
  let buildRelay = parseBool(values['build-relay'], '--build-relay');
  const buildIrohRelay = parseBool(values['build-iroh-relay'], '--build-iroh-relay');
  const buildSqliteHelper = parseBool(values['build-sqlite-helper'], '--build-sqlite-helper');
  const buildVoiceBridge = parseBool(values['build-voice-bridge'], '--build-voice-bridge');
  const buildDevBox = parseBool(values['build-dev-box'], '--build-dev-box');
  const dryRun = values['dry-run'] === true;
  const noPush = values['no-push'] === true;
  const sourceRef = String(values['source-ref'] ?? '').trim();

  const shaRaw = String(values.sha ?? '').trim();
  const sha = shaRaw || run('git', ['rev-parse', 'HEAD'], { dryRun: false, stdio: 'pipe' }).trim();
  const shortSha = sha.slice(0, 12);

  const ghcrNamespaceRaw = String(process.env.GHCR_NAMESPACE ?? 'ghcr.io/happier-dev').trim();
  const ghcrNamespace = ghcrNamespaceRaw.endsWith('/') ? ghcrNamespaceRaw.slice(0, -1) : ghcrNamespaceRaw;
  const hostedImages = resolveHostedImages({
    selected: values['hosted-services'], channel, sha, repoRoot: process.cwd(), namespace: ghcrNamespace,
  });
  const hostedRelay = hostedImages.find(({ service }) => service === 'relay-server');
  const hostedServer = Boolean(hostedRelay);
  buildRelay ||= hostedServer;
  if (hostedImages.length && !registries.has('ghcr')) fail('Hosted images require the ghcr registry');

  /** @type {Partial<Record<'dockerhub' | 'ghcr', Readonly<{ relayBase: string; irohRelayBase: string; sqliteHelperBase: string; voiceBridgeBase: string; devBase: string }>>>} */
  const basesByRegistry = {};
  if (registries.has('dockerhub')) {
    basesByRegistry.dockerhub = {
      relayBase: 'happierdev/relay-server',
      irohRelayBase: 'happierdev/iroh-relay',
      sqliteHelperBase: 'happierdev/sqlite-helper',
      voiceBridgeBase: 'happierdev/voice-realtime-bridge',
      devBase: 'happierdev/dev-box',
    };
  }
  if (registries.has('ghcr')) {
    basesByRegistry.ghcr = {
      relayBase: `${ghcrNamespace}/relay-server`,
      irohRelayBase: `${ghcrNamespace}/iroh-relay`,
      sqliteHelperBase: `${ghcrNamespace}/sqlite-helper`,
      voiceBridgeBase: `${ghcrNamespace}/voice-realtime-bridge`,
      devBase: `${ghcrNamespace}/dev-box`,
    };
  }

  dockerPreflight({ dryRun });
  if (!noPush && registries.has('dockerhub')) dockerLogin({ dryRun });
  if (!noPush && registries.has('ghcr')) dockerLoginGhcr({ dryRun });

  const builder = ensureMultiarchBuilder({ dryRun });

  /**
   * @param {string} base
   * @returns {string[]}
   */
  const buildTagsForBase = (base) => {
    const tags = [`${base}:${channelTag}`, `${base}:${channelTag}-${shortSha}`, ...listRetiredReleaseChannelAliases(channelTag).map((alias) => `${base}:${alias}`)];
    if (pushLatest) tags.push(`${base}:${floatTag}`);
    return uniq(tags);
  };

  /** @type {ReadonlyArray<Readonly<{ registry: 'dockerhub' | 'ghcr'; tags: string[]; base: string }>>} */
  const relayTagSets = uniq(
    /** @type {Array<Readonly<{ registry: 'dockerhub' | 'ghcr'; tags: string[]; base: string }>>} */ ([
      basesByRegistry.dockerhub
        ? { registry: 'dockerhub', base: basesByRegistry.dockerhub.relayBase, tags: buildTagsForBase(basesByRegistry.dockerhub.relayBase) }
        : null,
      basesByRegistry.ghcr
        ? { registry: 'ghcr', base: basesByRegistry.ghcr.relayBase, tags: buildTagsForBase(basesByRegistry.ghcr.relayBase) }
        : null,
    ]).filter(Boolean),
  );

  /** @type {ReadonlyArray<Readonly<{ registry: 'dockerhub' | 'ghcr'; tags: string[]; base: string }>>} */
  const devBoxTagSets = uniq(
    /** @type {Array<Readonly<{ registry: 'dockerhub' | 'ghcr'; tags: string[]; base: string }>>} */ ([
      basesByRegistry.dockerhub
        ? { registry: 'dockerhub', base: basesByRegistry.dockerhub.devBase, tags: buildTagsForBase(basesByRegistry.dockerhub.devBase) }
        : null,
      basesByRegistry.ghcr
        ? { registry: 'ghcr', base: basesByRegistry.ghcr.devBase, tags: buildTagsForBase(basesByRegistry.ghcr.devBase) }
        : null,
    ]).filter(Boolean),
  );

  /** @type {ReadonlyArray<Readonly<{ registry: 'dockerhub' | 'ghcr'; tags: string[]; base: string }>>} */
  const irohRelayTagSets = uniq(
    /** @type {Array<Readonly<{ registry: 'dockerhub' | 'ghcr'; tags: string[]; base: string }>>} */ ([
      basesByRegistry.dockerhub
        ? { registry: 'dockerhub', base: basesByRegistry.dockerhub.irohRelayBase, tags: buildTagsForBase(basesByRegistry.dockerhub.irohRelayBase) }
        : null,
      basesByRegistry.ghcr
        ? { registry: 'ghcr', base: basesByRegistry.ghcr.irohRelayBase, tags: buildTagsForBase(basesByRegistry.ghcr.irohRelayBase) }
        : null,
    ]).filter(Boolean),
  );

  const sqliteHelperTagSets = Object.values(basesByRegistry).map((bases) => ({
    base: bases.sqliteHelperBase,
    tags: buildTagsForBase(bases.sqliteHelperBase),
  }));

  /**
   * @param {readonly string[]} tags
   * @param {{ target: string; file: string; context?: string; cacheScope: string; extraArgs?: string[]; verifyPublishedIndex?: boolean; publishedBase?: string; captureDigest?: boolean }} params
   * @returns {Promise<string | null>} the pushed digest when captureDigest is set and the build really pushed
   */
  const runBuildxForTags = async (tags, params) => {
    if (tags.length === 0) return null;
    const captureDigest = params.captureDigest === true && !dryRun && !noPush;
    const verifyPublishedIndex = params.verifyPublishedIndex === true && !noPush;
    const metadataDirectory = verifyPublishedIndex || captureDigest
      ? mkdtempSync(join(String(process.env.RUNNER_TEMP ?? tmpdir()), 'happier-buildx-'))
      : null;
    const metadataFile = metadataDirectory ? join(metadataDirectory, 'metadata.json') : null;
    const args = [
      'buildx',
      'build',
      '--file',
      join(CONTROL_ROOT, params.file),
      ...(params.target ? ['--target', params.target] : []),
      '--builder',
      builder,
      '--platform',
      'linux/amd64,linux/arm64',
      ...(noPush ? ['--output', 'type=cacheonly'] : ['--push']),
      ...(metadataFile ? ['--metadata-file', metadataFile] : []),
      ...(useGhaCache ? ['--cache-from', `type=gha,scope=${params.cacheScope}`] : []),
      ...(useGhaCache ? ['--cache-to', `type=gha,mode=max,scope=${params.cacheScope}`] : []),
      ...(params.extraArgs ?? []),
      '--label',
      `org.opencontainers.image.revision=${sha}`,
      ...tags.flatMap((t) => ['--tag', t]),
      params.context ?? '.',
    ];

    try {
      await runDockerBuildxBuildWithRetry({
        dockerArgs: args,
        dryRun,
        onRetry: (attempt, errorText) => {
          console.warn(`[pipeline] docker buildx build failed (attempt ${attempt}/${DEFAULT_BUILD_RETRIES}), retrying...`);
          if (errorText) {
            const firstLine = String(errorText).split('\n').find(Boolean);
            if (firstLine) console.warn(`[pipeline] transient error: ${firstLine}`);
          }
          dockerPreflight({ dryRun: false });
        },
      });
      if (metadataFile && params.publishedBase) {
        const digest = dryRun
          ? `sha256:${'0'.repeat(64)}`
          : String(JSON.parse(readFileSync(metadataFile, 'utf8'))['containerimage.digest'] ?? '');
        if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) {
          throw new Error(`[pipeline] buildx did not report an immutable pushed digest for ${params.publishedBase}`);
        }
        const exactReference = `${params.publishedBase}@${digest}`;
        const raw = run('docker', ['buildx', 'imagetools', 'inspect', '--raw', exactReference], {
          dryRun,
          stdio: 'pipe',
        });
        if (dryRun) {
          console.log('[dry-run] require linux/amd64 and linux/arm64 entries with immutable digests');
        } else {
          const index = JSON.parse(raw);
          const manifests = Array.isArray(index.manifests) ? index.manifests : [];
          for (const architecture of ['amd64', 'arm64']) {
            const platformManifest = manifests.find(
              (manifest) => manifest?.platform?.os === 'linux' && manifest?.platform?.architecture === architecture,
            );
            if (!platformManifest) {
              throw new Error(`[pipeline] ${exactReference} is missing linux/${architecture}`);
            }
            const platformDigest = String(platformManifest.digest ?? '');
            if (!/^sha256:[0-9a-f]{64}$/u.test(platformDigest)) {
              throw new Error(`[pipeline] ${exactReference} contains linux/${architecture} without an immutable digest`);
            }
          }
        }
        console.log(dryRun
          ? `[dry-run] would verify pushed image index: ${exactReference}`
          : `[pipeline] verified pushed image index: ${exactReference}`);
      }
      if (!captureDigest || !metadataFile) return null;
      const digest = JSON.parse(readFileSync(metadataFile, 'utf8'))['containerimage.digest'];
      if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
        throw new Error('[pipeline] buildx did not report the pushed image digest');
      }
      return digest;
    } finally {
      if (metadataDirectory) rmSync(metadataDirectory, { recursive: true, force: true });
    }
  }

  const useGhaCache = String(process.env.GITHUB_ACTIONS ?? '').toLowerCase() === 'true';
  const releaseArtifactInputs = buildRelay || buildDevBox
    ? await resolveDockerReleaseArtifactInputs({
      channel,
      repoRoot: process.cwd(),
      dryRun,
      sourceRef,
      expectedServerSourceSha: hostedServer ? sha : undefined,
      env: process.env,
      includeRelay: buildRelay,
      includeDevBox: buildDevBox,
    })
    : null;

  if (buildRelay) {
    const defaultSentryRelease = String(process.env.SENTRY_RELEASE ?? '').trim() || sha;
    const optionalBuildArgs = resolveOptionalDockerBuildArgs(process.env, { defaultSentryRelease });
    const extraArgs = [
      '--build-arg',
      `HAPPIER_EMBEDDED_POLICY_ENV=${policyEnv}`,
      ...dockerReleaseArtifactInputsToBuildArgs(releaseArtifactInputs, 'relay'),
      ...optionalBuildArgs,
    ];

    for (const tagSet of relayTagSets) {
      // The public relay image is the hosted API/worker image: one build, plus its exact hosted tag.
      const digest = await runBuildxForTags(uniq([
        ...tagSet.tags,
        ...(hostedRelay ? [`${tagSet.base}:${hostedRelay.image.split(':').at(-1)}`] : []),
      ]), {
        target: 'relay-server',
        file: 'Dockerfile',
        cacheScope: 'relay-server',
        extraArgs,
        captureDigest: Boolean(hostedRelay) && tagSet.registry === 'ghcr',
      });
      if (digest && hostedRelay) hostedRelay.image += `@${digest}`;
    }

    if (!noPush) try {
      const tracked = maybeTrackSentryRelease({
        repoRoot: process.cwd(),
        env: process.env,
        release: defaultSentryRelease,
        channel,
        dryRun,
        run: (cmd, cmdArgs, opts) => runWithEnv(cmd, cmdArgs, opts),
      });
      if (tracked.status === 'tracked') {
        console.log(`[pipeline] sentry release tracking complete: ${defaultSentryRelease}`);
      } else if (tracked.status === 'skipped') {
        console.log(`[pipeline] sentry release tracking skipped: ${tracked.reason ?? 'disabled'}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[pipeline] sentry release tracking failed (ignored): ${msg}`);
    }
  }

  if (buildIrohRelay) {
    run(process.execPath, ['packages/iroh-native/scripts/verify-iroh-lock-parity.mjs'], {
      dryRun: false,
      stdio: 'inherit',
    });
    for (const tagSet of irohRelayTagSets) {
      await runBuildxForTags(tagSet.tags, {
        target: '',
        file: 'deploy/iroh-relay/Dockerfile',
        context: 'deploy/iroh-relay',
        cacheScope: 'iroh-relay',
        extraArgs: ['--sbom=true', '--provenance=true'],
        verifyPublishedIndex: true,
        publishedBase: tagSet.base,
      });
    }
  }

  if (buildSqliteHelper) {
    for (const tagSet of sqliteHelperTagSets) {
      await runBuildxForTags(tagSet.tags, {
        target: '',
        file: 'deploy/sqlite-helper/Dockerfile',
        context: 'deploy/sqlite-helper',
        cacheScope: 'sqlite-helper',
        extraArgs: ['--sbom=true', '--provenance=true'],
        verifyPublishedIndex: true,
        publishedBase: tagSet.base,
      });
    }
  }

  if (buildVoiceBridge) {
    for (const { voiceBridgeBase } of Object.values(basesByRegistry)) {
      await runBuildxForTags(buildTagsForBase(voiceBridgeBase), {
        target: '',
        file: 'deploy/voice-realtime-bridge/Dockerfile',
        cacheScope: 'voice-realtime-bridge',
        extraArgs: ['--sbom=true', '--provenance=true'],
        verifyPublishedIndex: true,
        publishedBase: voiceBridgeBase,
      });
    }
  }

  if (buildDevBox) {
    const extraArgs = dockerReleaseArtifactInputsToBuildArgs(releaseArtifactInputs, 'dev-box');
    for (const tagSet of devBoxTagSets) {
      await runBuildxForTags(tagSet.tags, {
        target: '',
        file: 'docker/dev-box/Dockerfile',
        cacheScope: 'dev-box',
        extraArgs,
      });
    }
  }

  const buildHostedChannelTags = (base) => [
    `${base}:${channelTag}`,
    ...listRetiredReleaseChannelAliases(channelTag).map((alias) => `${base}:${alias}`),
    ...(channel === 'alpha' ? [`${base}:${channelTag}-${shortSha}`] : []),
    ...(pushLatest ? [`${base}:${floatTag}`] : []),
  ];
  for (const hosted of hostedImages) {
    if (hosted.service === 'relay-server') continue;
    const base = `${ghcrNamespace}/${hosted.service}`;
    const exactTag = hosted.image.split(':').at(-1);
    const tags = uniq([
      hosted.image,
      ...buildHostedChannelTags(base),
      ...(registries.has('dockerhub')
        ? [`happierdev/${hosted.service}:${exactTag}`, ...buildHostedChannelTags(`happierdev/${hosted.service}`)]
        : []),
    ]);
    const digest = await runBuildxForTags(tags, {
      target: hosted.target,
      file: 'Dockerfile',
      cacheScope: hosted.target,
      captureDigest: true,
      extraArgs: ['--build-arg', `HAPPIER_EMBEDDED_POLICY_ENV=${policyEnv}`,
        ...(hosted.target === 'webapp' ? ['--build-arg', `EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL=${channel}`] : []),
        ...resolveOptionalDockerBuildArgs(process.env, { defaultSentryRelease: sha })],
    });
    if (digest) hosted.image += `@${digest}`;
  }
  if (process.env.GITHUB_OUTPUT) {
    const imagesByService = Object.fromEntries(hostedImages.flatMap(({ consumers, image }) => consumers.map((service) => [service, image])));
    appendFileSync(process.env.GITHUB_OUTPUT, `hosted_images=${JSON.stringify(imagesByService)}\n`);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  fail(msg);
});
