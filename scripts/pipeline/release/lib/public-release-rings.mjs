// @ts-check

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Keep this module dependency-free so it can run in GitHub Actions before `pnpm install`.
// We load the canonical release ring catalog from the checked-in CJS entrypoint.
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const releaseRings = require(path.resolve(here, '..', '..', '..', '..', 'packages', 'release-runtime', 'releaseRings.cjs'));

/** @type {(id: any) => any} */
const getReleaseRingCatalogEntry = releaseRings.getReleaseRingCatalogEntry;
/** @type {() => readonly any[]} */
const listPublicReleaseRingLabels = releaseRings.listPublicReleaseRingLabels;
/** @type {(raw: any) => any} */
const normalizePublicReleaseRingId = releaseRings.normalizePublicReleaseRingId;

/**
 * @param {unknown} raw
 * @returns {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId | ''}
 */
export function normalizePublicReleaseChannel(raw) {
  return normalizePublicReleaseRingId(raw);
}

/**
 * @param {{ stableAlias?: 'stable' | 'production'; preferredOrder?: readonly import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingLabel[] }} [opts]
 */
export function listPublicReleaseChannelInputLabels(opts = {}) {
  const stableAlias = opts.stableAlias ?? 'stable';
  const preferredOrder = opts.preferredOrder ?? listPublicReleaseRingLabels();
  const labels = new Set(
    listPublicReleaseRingLabels().map((label) => (label === 'stable' ? stableAlias : label))
  );
  return [...new Set([...preferredOrder, ...listPublicReleaseRingLabels()])]
    .map((label) => (label === 'stable' ? stableAlias : label))
    .filter((label) => labels.has(label));
}

/**
 * @param {{ stableAlias?: 'stable' | 'production'; preferredOrder?: readonly import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingLabel[] }} [opts]
 */
export function formatPublicReleaseChannelChoices(opts = {}) {
  return listPublicReleaseChannelInputLabels(opts).join('|');
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 */
export function getPublicReleaseRingEntry(channel) {
  return getReleaseRingCatalogEntry(channel);
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 * @param {{ stableAlias?: 'stable' | 'production' }} [opts]
 */
export function formatPublicReleaseChannel(channel, opts = {}) {
  const stableAlias = opts.stableAlias ?? 'stable';
  const label = getPublicReleaseRingEntry(channel).publicLabel;
  return label === 'stable' ? stableAlias : label;
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 */
export function resolveRollingReleaseTagSuffix(channel) {
  const ring = getPublicReleaseRingEntry(channel);
  if (!ring.rollingReleaseSuffix) {
    throw new Error(`[release] channel ${channel} does not publish a rolling tag`);
  }
  return ring.rollingReleaseSuffix;
}

/** @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel */
export function resolveNpmDistTagForChannel(channel) {
  return releaseRings.resolveNpmDistTagForChannel(channel);
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 */
export function resolveRollingReleaseLabel(channel) {
  const label = getPublicReleaseRingEntry(channel).publicLabel;
  return label.slice(0, 1).toUpperCase() + label.slice(1);
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 */
export function resolveRollingPrerelease(channel) {
  return channel === 'stable' ? 'false' : 'true';
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 * @param {string} [requestedSourceRef]
 */
export function resolvePublicReleaseSourceRef(channel, requestedSourceRef = 'auto') {
  const requested = String(requestedSourceRef ?? '').trim();
  if (requested && requested !== 'auto') return requested;
  return getPublicReleaseRingEntry(channel).sourceBranch;
}

/**
 * The alpha is released from its channel branch, or from a candidate branch cut from it: that keeps
 * one commit still for its proof while the channel branch moves on.
 * @param {string} branch
 */
export function isAlphaSourceBranch(branch) {
  return branch === resolvePublicReleaseSourceRef('alpha') || /^candidate\/[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/u.test(branch);
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 */
export function resolveEmbeddedPolicyForChannel(channel) {
  const embeddedPolicy = getPublicReleaseRingEntry(channel).embeddedPolicyEnv;
  return embeddedPolicy || 'preview';
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 */
export function resolveExpoAppEnvironmentForChannel(channel) {
  const expoAppEnv = getPublicReleaseRingEntry(channel).expoAppEnv;
  return expoAppEnv === 'development' ? 'preview' : expoAppEnv;
}

/**
 * Expo env for any web UI bundle built for a release channel (published ui-web or the
 * server runtime's embedded ui-web/current). Without it app.config.js falls back to the
 * internal development variant. An explicitly set APP_ENV/EXPO_UPDATES_CHANNEL wins.
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveUiWebBuildEnvForChannel(channel, env = process.env) {
  return {
    APP_ENV: env.APP_ENV ?? resolveExpoAppEnvironmentForChannel(channel),
    EXPO_UPDATES_CHANNEL: env.EXPO_UPDATES_CHANNEL ?? getPublicReleaseRingEntry(channel).expoUpdatesChannel,
  };
}

function parseOptionalPositiveInt(value) {
  const raw = String(value ?? '').trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor(parsed));
}

/**
 * @param {import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId} channel
 */
export function resolveRollingVersionSuffix(channel) {
  if (channel === 'stable') return '';
  const base = resolveRollingReleaseTagSuffix(channel);
  const runNumber = parseOptionalPositiveInt(process.env.GITHUB_RUN_NUMBER);
  const run = runNumber ?? Math.floor(Date.now() / 1000);
  return `${base}.${run}`;
}

/** Refuse retired publication targets without changing installed-channel identity normalization.
 * @param {import('@happier-dev/release-runtime/releaseRings').ReleaseRingId} channel
 */
export function assertReleaseRingActive(channel) {
  const retirement = releaseRings.getReleaseRingRetirement(channel);
  if (retirement) throw new Error(retirement.message);
}

/** @param {string} channel */
export function listRetiredReleaseChannelAliases(channel) {
  const ringId = normalizePublicReleaseChannel(channel);
  return releaseRings.listPublicReleaseRingCatalogEntries()
    .filter((entry) => releaseRings.getReleaseRingRetirement(entry.id)?.replacementRingIds[0] === ringId)
    .map((entry) => entry.publicLabel);
}
