// @ts-check

import { execFileSync } from 'node:child_process';

import { resolveGitHubRepoSlug } from '../../github/resolve-github-repo-slug.mjs';
import { normalizePublicReleaseChannel, resolveRollingReleaseTagSuffix, resolveNpmDistTagForChannel } from './public-release-rings.mjs';
import { fileURLToPath } from 'node:url';
import { readPublishablePlugins } from '../../../plugins/publishable.mjs';
import { pluginReleaseComponent } from '../component-registry.mjs';

export const ALPHA_ROLLING_VERSION_PATTERN = /^0\.3\.0-alpha\.[1-9]\d*$/u;
const ALPHA_BASE_VERSION = '0.3.0';

const PRODUCT_SOURCES = Object.freeze({
  cli: Object.freeze({
    githubTagPrefix: 'cli-v',
    npmPackage: '@happier-dev/cli',
  }),
  hstack: Object.freeze({
    githubTagPrefix: 'stack-v',
    npmPackage: '@happier-dev/stack',
  }),
  stack: Object.freeze({
    githubTagPrefix: 'stack-v',
    npmPackage: '@happier-dev/stack',
  }),
  server: Object.freeze({
    githubTagPrefix: 'server-v',
    npmPackage: '@happier-dev/relay-server',
  }),
  runner: Object.freeze({
    githubTagPrefix: 'runner-v',
    npmPackage: '',
  }),
  support: Object.freeze({
    githubTagPrefix: 'support-v',
    npmPackage: '@happier-dev/support',
  }),
  'ui-web': Object.freeze({
    githubTagPrefix: 'ui-web-v',
    npmPackage: '',
  }),
  plugin_sdk: Object.freeze({
    githubTagPrefix: 'plugin-sdk-v',
    npmPackages: ['@happier-dev/plugin-sdk', '@happier-dev/plugin-ui'],
  }),
  sdk: Object.freeze({
    githubTagPrefix: 'sdk-v',
    npmPackage: '@happier-dev/sdk',
  }),
  channels_protocol: Object.freeze({
    githubTagPrefix: 'channels-protocol-v',
    npmPackage: '@happier-dev/channels-protocol',
  }),
});

/** @param {{ npmPackage?: string; npmPackages?: string[] }} product */
function getNpmPackages(product) {
  if (Array.isArray(product.npmPackages)) return product.npmPackages.filter(Boolean);
  return product.npmPackage ? [product.npmPackage] : [];
}

/**
 * @param {string} version
 */
export function normalizeRollingBaseVersion(version) {
  const match = String(version ?? '')
    .trim()
    .match(/^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:$|[-+])/);
  if (!match) {
    throw new Error(`Invalid version: ${version}`);
  }
  return match[1];
}

/**
 * Validates a previously allocated exact version without consulting mutable
 * publication state or allocating a replacement.
 *
 * @param {{
 *   productId: string;
 *   channel: import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId;
 *   baseVersion: string;
 *   version: string;
 *   repoRoot?: string;
 * }} opts
 */
export function validateExactRollingPublishVersion(opts) {
  const baseVersion = opts.channel === 'alpha' ? ALPHA_BASE_VERSION : normalizeRollingBaseVersion(opts.baseVersion);
  const explicitVersion = String(opts.version ?? '').trim();
  if (opts.channel === 'stable') {
    if (explicitVersion !== baseVersion) {
      throw new Error(
        `[release] --version must match ${baseVersion} for ${opts.productId} stable releases (got: ${explicitVersion})`,
      );
    }
    return explicitVersion;
  }
  const product = getProductSource(opts.productId, opts.repoRoot);
  const channelSuffix = resolveRollingReleaseTagSuffix(opts.channel);
  const explicitBuild = parseRollingVersionBuild(explicitVersion, {
    baseVersion,
    channelSuffix,
    githubTagPrefix: product.githubTagPrefix,
  });
  if (!explicitBuild || (opts.channel === 'alpha' && explicitBuild.attempt !== null)) {
    throw new Error(
      `[release] --version must match ${baseVersion}-${channelSuffix}.<number> for ${opts.productId} ${channelSuffix} releases (got: ${explicitVersion})`,
    );
  }
  return explicitBuild.version;
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => String(entry ?? '').trim()).filter(Boolean);
}

/**
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function normalizeNpmDistTags(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(/** @type {Record<string, unknown>} */ (value))
      .map(([tag, version]) => [tag.trim(), String(version ?? '').trim()])
      .filter(([tag, version]) => tag && version),
  );
}

/**
 * @param {string} text
 */
function parsePublishedVersionsJson(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  /** @type {unknown} */
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') return { github: {}, npm: {}, npmDistTags: {} };
  const record = /** @type {{ github?: Record<string, unknown>; npm?: Record<string, unknown>; npmDistTags?: Record<string, unknown> }} */ (parsed);
  return {
    github: record.github && typeof record.github === 'object' ? record.github : {},
    npm: record.npm && typeof record.npm === 'object' ? record.npm : {},
    npmDistTags: record.npmDistTags && typeof record.npmDistTags === 'object' ? record.npmDistTags : {},
  };
}

/**
 * @param {Record<string, unknown>} valuesByKey
 * @param {string[]} keys
 */
function collectFromFixtureSection(valuesByKey, keys) {
  /** @type {string[]} */
  const versions = [];
  for (const key of keys) {
    versions.push(...normalizeStringList(valuesByKey[key]));
  }
  return versions;
}

/**
 * @param {{ run: number; attempt: number | null }} left
 * @param {{ run: number; attempt: number | null }} right
 */
function compareBuildOrder(left, right) {
  if (left.run !== right.run) return left.run - right.run;
  return (left.attempt ?? 0) - (right.attempt ?? 0);
}

/**
 * @param {Array<{ run: number; attempt: number | null; version: string; surface: 'github' | 'npm' }>} builds
 */
function latestBuild(builds) {
  const sorted = [...builds].sort(compareBuildOrder);
  return sorted.at(-1) ?? null;
}

/** @param {{ run: number; attempt: number | null }} left @param {{ run: number; attempt: number | null }} right */
function sameBuild(left, right) {
  return compareBuildOrder(left, right) === 0;
}

/**
 * A lockstep npm product is complete only when every package has the same
 * immutable rolling build and every final dist-tag points to that build. The
 * allocator owns this fact so the pair publisher can retry its idempotent tag
 * repair instead of minting a new version after a partial activation.
 *
 * @param {{ npmPackage?: string; npmPackages?: string[] }} product
 * @param {Array<{ run: number; attempt: number | null; version: string; surface: 'github' | 'npm'; target?: string }>} builds
 * @param {{ run: number; attempt: number | null }} candidate
 * @param {'github' | 'npm' | 'all'} publishSurface
 * @param {{ npmDistTagsByPackage: Map<string, Record<string, string>>; finalNpmDistTag: string }} completion
 */
export function isBuildCompleteForPublishSurface(product, builds, candidate, publishSurface, completion) {
  const matches = (surface, target) => builds.some((build) => (
    build.surface === surface
    && (target === undefined || build.target === target)
    && sameBuild(build, candidate)
  ));
  if (publishSurface === 'npm') {
    const npmPackages = getNpmPackages(product);
    const immutableComplete = npmPackages.length > 1
      ? npmPackages.every((npmPackage) => matches('npm', npmPackage))
      : matches('npm');
    if (!immutableComplete || npmPackages.length <= 1) return immutableComplete;
    return npmPackages.every(
      (npmPackage) => completion.npmDistTagsByPackage.get(npmPackage)?.[completion.finalNpmDistTag] === candidate.version,
    );
  }
  if (publishSurface === 'github') return matches('github');
  return matches('github') || matches('npm');
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 */
function resolveRollingNpmDistTag(channel) {
  if (channel === 'stable') throw new Error(`[release] channel ${channel} has no rolling npm dist-tag`);
  return resolveNpmDistTagForChannel(channel);
}

/**
 * @param {string} version
 * @param {string} prefix
 */
function stripKnownPrefix(version, prefix) {
  return version.startsWith(prefix) ? version.slice(prefix.length) : version;
}

/**
 * @param {string} value
 */
function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {string} version
 * @param {{ baseVersion: string; channelSuffix: string; githubTagPrefix: string }}
 */
function parseRollingVersionBuild(version, { baseVersion, channelSuffix, githubTagPrefix }) {
  const candidate = stripKnownPrefix(String(version ?? '').trim(), githubTagPrefix);
  const pattern = new RegExp(
    `^${escapeRegex(baseVersion)}-${escapeRegex(channelSuffix)}\\.([1-9]\\d*)(?:\\.([1-9]\\d*))?$`,
  );
  const match = candidate.match(pattern);
  if (!match) return null;
  const run = Number(match[1]);
  const attempt = match[2] == null ? null : Number(match[2]);
  if (!Number.isSafeInteger(run) || run < 1) return null;
  if (attempt != null && (!Number.isSafeInteger(attempt) || attempt < 1)) return null;
  return { run, attempt, version: candidate };
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd: string; env: Record<string, string | undefined>; timeout?: number }} opts
 */
function tryExecLines(cmd, args, opts) {
  try {
    const out = execFileSync(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: opts.timeout ?? 15_000,
    });
    return {
      ok: true,
      values: out
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    };
  } catch {
    return { ok: false, values: [] };
  }
}

/** @param {unknown} error */
function isNpmNotFoundError(error) {
  const failure = /** @type {{ status?: unknown; stdout?: unknown; stderr?: unknown }} */ (error);
  const output = `${String(failure.stdout ?? '')}\n${String(failure.stderr ?? '')}`;
  return failure.status === 1 && /\bnpm (?:ERR!|error) code E404\b/iu.test(output);
}

/**
 * @param {string} npmPackage
 * @param {{ cwd: string; env: Record<string, string | undefined> }} opts
 */
function collectNpmVersions(npmPackage, opts) {
  try {
    const out = execFileSync('npm', ['view', npmPackage, 'versions', '--json'], {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
    }).trim();
    /** @type {unknown} */
    const parsed = out ? JSON.parse(out) : [];
    if (Array.isArray(parsed)) {
      return { ok: true, values: parsed.map((version) => String(version ?? '').trim()).filter(Boolean) };
    }
    if (typeof parsed === 'string' && parsed.trim()) {
      return { ok: true, values: [parsed.trim()] };
    }
    return { ok: true, values: [] };
  } catch (error) {
    if (isNpmNotFoundError(error)) {
      return { ok: true, values: [] };
    }
    return { ok: false, values: [] };
  }
}

/**
 * @param {string} npmPackage
 * @param {{ cwd: string; env: Record<string, string | undefined> }} opts
 */
function collectNpmDistTags(npmPackage, opts) {
  try {
    const out = execFileSync('npm', ['view', npmPackage, 'dist-tags', '--json'], {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
    }).trim();
    /** @type {unknown} */
    const parsed = JSON.parse(out);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, values: {} };
    }
    return { ok: true, values: normalizeNpmDistTags(parsed) };
  } catch (error) {
    if (isNpmNotFoundError(error)) return { ok: true, values: {} };
    return { ok: false, values: {} };
  }
}

/**
 * @param {{ repoRoot: string; env: Record<string, string | undefined>; githubTagPrefix: string }} opts
 */
function collectGitHubVersions(opts) {
  /** @type {string[]} */
  const values = [];
  let ok = false;

  const repo = resolveGitHubRepoSlug({ repoRoot: opts.repoRoot, env: opts.env });
  if (repo) {
    const fromGh = tryExecLines(
      'gh',
      ['release', 'list', '--repo', repo, '--limit', '1000', '--json', 'tagName', '--jq', '.[].tagName'],
      { cwd: opts.repoRoot, env: opts.env, timeout: 20_000 },
    );
    if (fromGh.ok) {
      ok = true;
      values.push(...fromGh.values);
    }
  }

  const fromRemoteTags = tryExecLines(
    'git',
    ['ls-remote', '--tags', 'origin', `refs/tags/${opts.githubTagPrefix}*`],
    { cwd: opts.repoRoot, env: opts.env, timeout: 20_000 },
  );
  if (fromRemoteTags.ok) {
    ok = true;
    values.push(
      ...fromRemoteTags.values
        .map((line) => line.match(/refs\/tags\/(.+?)(?:\^\{\})?$/)?.[1] ?? '')
        .filter(Boolean),
    );
  }

  if (ok) {
    return { ok: true, values: [...new Set(values)] };
  }

  return tryExecLines('git', ['tag', '--list', `${opts.githubTagPrefix}*`], {
    cwd: opts.repoRoot,
    env: opts.env,
    timeout: 10_000,
  });
}

/**
 * GitHub Releases, rather than bare tags, are the recoverable immutable asset source.
 * Drafts are excluded because rolling recovery may consume only published immutable bytes.
 * @param {{ repoRoot: string; env: Record<string, string | undefined> }} opts
 */
function collectGitHubReleaseVersions(opts) {
  const repo = resolveGitHubRepoSlug({ repoRoot: opts.repoRoot, env: opts.env });
  if (!repo) return { ok: false, values: [] };
  return tryExecLines(
    'gh',
    [
      'release', 'list',
      '--repo', repo,
      '--limit', '1000',
      '--json', 'tagName,isDraft',
      '--jq', '.[] | select(.isDraft == false) | .tagName',
    ],
    { cwd: opts.repoRoot, env: opts.env, timeout: 20_000 },
  );
}

/**
 * @param {string} productId
 * @param {string} [repoRoot]
 */
function getProductSource(productId, repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))) {
  if (productId.startsWith('plugin:')) {
    const plugin = readPublishablePlugins(repoRoot).find(({ id }) => `plugin:${id}` === productId);
    if (!plugin) throw new Error(`Unknown rolling release product: ${productId}`);
    return { githubTagPrefix: pluginReleaseComponent(plugin.id).baselineTagPrefix, npmPackage: plugin.packageName };
  }
  const product = PRODUCT_SOURCES[/** @type {keyof typeof PRODUCT_SOURCES} */ (productId)];
  if (!product) {
    throw new Error(`Unknown rolling release product: ${productId}`);
  }
  return product;
}

/**
 * @param {{
 *   repoRoot: string;
 *   productId: string;
 *   channel: import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId;
 *   baseVersion: string;
 *   explicitVersion?: string;
 *   publishSurface?: 'github' | 'npm' | 'all';
 *   allowExistingExactVersion?: boolean;
 *   env?: Record<string, string | undefined>;
 *   dryRun?: boolean;
 * }} opts
 */
export async function resolveRollingPublishVersion(opts) {
  const env = opts.env ?? process.env;
  const baseVersion = opts.channel === 'alpha' ? ALPHA_BASE_VERSION : normalizeRollingBaseVersion(opts.baseVersion);
  if (opts.channel === 'stable') {
    const explicitStableVersion = String(opts.explicitVersion ?? '').trim();
    return {
      version: explicitStableVersion || String(opts.baseVersion).trim(),
      source: 'stable',
      previousVersion: null,
    };
  }

  const product = getProductSource(opts.productId, opts.repoRoot);
  const channelSuffix = resolveRollingReleaseTagSuffix(opts.channel);
  const explicitVersion = String(opts.explicitVersion ?? '').trim();
  const publishSurface = opts.publishSurface ?? 'all';

  /** @type {Array<{ version: string; surface: 'github' | 'npm'; target?: string }>} */
  const publishedVersions = [];
  /** @type {string[]} */
  const sourceLabels = [];
  let sourceAvailable = false;
  const npmPackages = getNpmPackages(product);
  const npmAvailability = new Map();
  const npmDistTagsByPackage = new Map();
  const finalNpmDistTag = publishSurface === 'npm' && npmPackages.length > 1
    ? resolveRollingNpmDistTag(opts.channel)
    : '';

  const fixture = parsePublishedVersionsJson(env.HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON);
  if (fixture) {
    sourceAvailable = true;
    sourceLabels.push('fixture');
    for (const version of collectFromFixtureSection(fixture.github, [
      opts.productId,
      product.githubTagPrefix,
      product.githubTagPrefix.replace(/-v$/, ''),
    ])) {
      publishedVersions.push({ version, surface: 'github' });
    }
    for (const npmPackage of npmPackages) {
      // A supplied fixture is an authoritative complete view for every listed
      // target, including an explicitly empty package-version list.
      npmAvailability.set(npmPackage, true);
      npmDistTagsByPackage.set(npmPackage, normalizeNpmDistTags(fixture.npmDistTags[npmPackage]));
      for (const version of collectFromFixtureSection(fixture.npm, [npmPackage])) {
        publishedVersions.push({ version, surface: 'npm', target: npmPackage });
      }
    }
  } else {
    const github = collectGitHubVersions({
      repoRoot: opts.repoRoot,
      env,
      githubTagPrefix: product.githubTagPrefix,
    });
    if (github.ok) {
      sourceAvailable = true;
      sourceLabels.push('github');
      for (const version of github.values) {
        publishedVersions.push({ version, surface: 'github' });
      }
    }

    for (const npmPackage of npmPackages) {
      const npm = collectNpmVersions(npmPackage, { cwd: opts.repoRoot, env });
      const distTags = npm.ok && finalNpmDistTag
        ? collectNpmDistTags(npmPackage, { cwd: opts.repoRoot, env })
        : { ok: true, values: {} };
      npmAvailability.set(npmPackage, npm.ok && distTags.ok);
      if (npm.ok) {
        sourceAvailable = true;
        sourceLabels.push('npm');
        for (const version of npm.values) {
          publishedVersions.push({ version, surface: 'npm', target: npmPackage });
        }
      }
      if (distTags.ok) npmDistTagsByPackage.set(npmPackage, distTags.values);
    }
  }

  const builds = publishedVersions
    .map((entry) => {
      const build = parseRollingVersionBuild(entry.version, {
        baseVersion,
        channelSuffix,
        githubTagPrefix: product.githubTagPrefix,
      });
      if (!build || (opts.channel === 'alpha' && build.attempt !== null)) return null;
      return { ...build, surface: entry.surface, ...(entry.target ? { target: entry.target } : {}) };
    })
    .filter(Boolean);
  const previous = latestBuild(builds);
  const previousForSurface = publishSurface === 'all' ? previous : latestBuild(builds.filter((build) => build.surface === publishSurface));

  if (explicitVersion) {
    validateExactRollingPublishVersion({
      repoRoot: opts.repoRoot,
      productId: opts.productId,
      channel: opts.channel,
      baseVersion,
      version: explicitVersion,
    });
    const explicitBuild = parseRollingVersionBuild(explicitVersion, {
      baseVersion,
      channelSuffix,
      githubTagPrefix: product.githubTagPrefix,
    });
    if (!explicitBuild) {
      throw new Error('[release] exact rolling version validation returned an inconsistent result');
    }
    const comparisonBuild = previousForSurface ?? previous;
    const isOlderThanOverall = previous && compareBuildOrder(explicitBuild, previous) < 0;
    const isAlreadyPublishedForTarget = isBuildCompleteForPublishSurface(
      product,
      builds,
      explicitBuild,
      publishSurface,
      { npmDistTagsByPackage, finalNpmDistTag },
    );
    const isBehindTarget = comparisonBuild && compareBuildOrder(explicitBuild, comparisonBuild) < 0;
    if (isOlderThanOverall || isBehindTarget || (isAlreadyPublishedForTarget && !opts.allowExistingExactVersion)) {
      throw new Error(
        `[release] refusing to publish ${explicitVersion}; latest published ${opts.productId} ${channelSuffix} version is ${previous.version}`,
      );
    }
    return {
      version: explicitBuild.version,
      source: sourceLabels.join('+') || 'explicit',
      previousVersion: previous?.version ?? null,
    };
  }

  if (!sourceAvailable) {
    throw new Error(
      [
        `[release] unable to inspect published ${opts.productId} ${channelSuffix} versions.`,
        'Install/authenticate gh or ensure npm is reachable, or pass --version from a previously allocated release version.',
      ].join('\n'),
    );
  }

  if (
    publishSurface === 'npm'
    && npmPackages.length > 1
    && !npmPackages.every((npmPackage) => npmAvailability.get(npmPackage) === true)
  ) {
    throw new Error(
      `[release] unable to inspect every npm package in the ${opts.productId} lockstep publication set.`,
    );
  }

  if (
    publishSurface !== 'all'
    && previous
    && (
      !isBuildCompleteForPublishSurface(
        product,
        builds,
        previous,
        publishSurface,
        { npmDistTagsByPackage, finalNpmDistTag },
      )
      || !previousForSurface
      || compareBuildOrder(previousForSurface, previous) < 0
    )
  ) {
    return {
      version: previous.version,
      source: `${sourceLabels.join('+') || 'published'}:${publishSurface}:catch-up`,
      previousVersion: previousForSurface?.version ?? null,
    };
  }

  const nextRun = previous ? previous.run + 1 : 1;
  return {
    version: `${baseVersion}-${channelSuffix}.${nextRun}`,
    source: sourceLabels.join('+') || 'published',
    previousVersion: previous?.version ?? null,
  };
}

function parseRecoveryVersion(version, { channelSuffix, githubTagPrefix, stable }) {
  const candidate = stripKnownPrefix(String(version ?? '').trim(), githubTagPrefix);
  const match = stable
    ? candidate.match(/^((?:0|[1-9]\d*))\.((?:0|[1-9]\d*))\.((?:0|[1-9]\d*))$/)
    : candidate.match(
      new RegExp(
        `^((?:0|[1-9]\\d*))\\.((?:0|[1-9]\\d*))\\.((?:0|[1-9]\\d*))`
        + `-${escapeRegex(channelSuffix)}\\.([1-9]\\d*)(?:\\.([1-9]\\d*))?$`,
      ),
    );
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const run = stable ? 0 : Number(match[4]);
  const attempt = stable || match[5] == null ? 0 : Number(match[5]);
  if (![major, minor, patch, run, attempt].every((value) => Number.isSafeInteger(value) && value >= 0)) return null;
  if (!stable && run < 1) return null;
  if (!stable && match[5] != null && attempt < 1) return null;
  return { version: candidate, major, minor, patch, run, attempt };
}

function compareRecoveryVersions(left, right) {
  for (const field of ['major', 'minor', 'patch', 'run', 'attempt']) {
    if (left[field] !== right[field]) return left[field] - right[field];
  }
  return 0;
}

/**
 * Validate an exact rolling retry from published immutable GitHub Release metadata.
 * This owner is independent of the mutable control-checkout package version.
 */
export async function resolveRollingRecoveryVersion(opts) {
  const env = opts.env ?? process.env;
  const product = getProductSource(opts.productId);
  const stable = opts.channel === 'stable';
  const channelSuffix = stable ? 'stable' : resolveRollingReleaseTagSuffix(opts.channel);
  const requested = parseRecoveryVersion(opts.explicitVersion, {
    channelSuffix,
    githubTagPrefix: product.githubTagPrefix,
    stable,
  });
  if (!requested || (opts.channel === 'alpha' && !ALPHA_ROLLING_VERSION_PATTERN.test(requested.version))) {
    throw new Error(
      `[release] recovery version ${String(opts.explicitVersion ?? '').trim() || '<empty>'}`
      + ` does not match ${opts.productId} ${channelSuffix} immutable release identity`,
    );
  }

  const fixture = parsePublishedVersionsJson(env.HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON);
  const releases = fixture
    ? {
        ok: true,
        values: collectFromFixtureSection(fixture.github, [
          opts.productId,
          product.githubTagPrefix,
          product.githubTagPrefix.replace(/-v$/, ''),
        ]),
      }
    : collectGitHubReleaseVersions({ repoRoot: opts.repoRoot, env });
  if (!releases.ok) {
    throw new Error(`[release] unable to inspect published immutable GitHub Releases for ${opts.productId} ${channelSuffix}`);
  }

  const recoverable = releases.values
    .filter((version) => String(version ?? '').trim().startsWith(product.githubTagPrefix))
    .map((version) => parseRecoveryVersion(version, {
      channelSuffix,
      githubTagPrefix: product.githubTagPrefix,
      stable,
    }))
    .filter((version) => version && (opts.channel !== 'alpha' || ALPHA_ROLLING_VERSION_PATTERN.test(version.version)))
    .sort(compareRecoveryVersions);
  const exact = recoverable.find((entry) => entry.version === requested.version);
  const immutableTag = `${product.githubTagPrefix}${requested.version}`;
  if (!exact) throw new Error(`[release] immutable GitHub Release ${immutableTag} was not found`);
  const latest = recoverable.at(-1);
  if (!latest || compareRecoveryVersions(requested, latest) !== 0) {
    throw new Error(
      `[release] refusing to recover ${immutableTag}; latest recoverable ${opts.productId}`
      + ` ${channelSuffix} release is ${product.githubTagPrefix}${latest?.version ?? '<none>'}`,
    );
  }
  return { version: requested.version, source: 'github-release', previousVersion: latest.version };
}

/** @type {readonly ('cli' | 'stack' | 'server' | 'runner' | 'ui-web')[]} */
export const CANDIDATE_VERSION_PRODUCTS = ['cli', 'stack', 'server', 'runner', 'ui-web'];

/**
 * @param {{
 *   channel: string;
 *   versions: Partial<Record<'cli' | 'stack' | 'server' | 'runner' | 'ui-web', string>>;
 * }} input
 */
export function validateCandidateVersions(input) {
  const requestedChannel = String(input.channel ?? '');
  if (!['dev', 'preview', 'production', 'stable', 'alpha'].includes(requestedChannel)) {
    throw new Error(`[release] unsupported candidate verification channel: ${requestedChannel || '<empty>'}`);
  }
  const channel = normalizePublicReleaseChannel(requestedChannel);
  if (!channel) {
    throw new Error(`[release] unsupported candidate verification channel: ${requestedChannel}`);
  }
  /** @type {Record<'cli' | 'stack' | 'server' | 'runner' | 'ui-web', string>} */
  const versions = { cli: '', stack: '', server: '', runner: '', 'ui-web': '' };
  for (const productId of CANDIDATE_VERSION_PRODUCTS) {
    const version = String(input.versions[productId] ?? '');
    if (!version) continue;
    if (version.trim() !== version) {
      throw new Error(`[release] Invalid version: ${version}`);
    }
    const baseVersion = normalizeRollingBaseVersion(version);
    versions[productId] = validateExactRollingPublishVersion({
      productId,
      channel,
      baseVersion,
      version,
    });
  }
  return { channel, versions };
}
