// This file exists so CommonJS consumers (notably Expo config evaluation on EAS)
// can resolve release-ring metadata without requiring a built `dist/` folder.
//
// Keep this module dependency-free and deterministic.

const RELEASE_RING_IDS = [
  'stable',
  'preview',
  'publicdev',
  'alpha',
  'internalpreview',
  'internaldev',
];

const PUBLIC_RELEASE_RING_IDS = ['stable', 'preview', 'publicdev', 'alpha'];

/** @typedef {'public' | 'internal'} ReleaseRingVisibility */
/** @typedef {'stable' | 'preview' | 'dev' | 'alpha'} PublicReleaseRingLabel */

/**
 * @typedef {Object} ReleaseRingCatalogEntry
 * @property {typeof RELEASE_RING_IDS[number]} id
 * @property {ReleaseRingVisibility} visibility
 * @property {PublicReleaseRingLabel} publicLabel
 * @property {'main' | 'preview' | 'dev' | 'v0.3'} sourceBranch
 * @property {'stable' | 'preview' | 'publicdev' | 'alpha' | null} manifestChannel
 * @property {'stable' | 'preview' | 'dev' | 'alpha' | null} rollingReleaseSuffix
 * @property {'production' | 'preview' | ''} embeddedPolicyEnv
 * @property {'production' | 'preview' | 'alpha' | 'development'} expoAppEnv
 * @property {'production' | 'preview' | 'dev' | 'alpha' | 'internalpreview' | 'internaldev'} expoUpdatesChannel
 * @property {'happier' | 'happier-preview' | 'happier-dev' | 'happier-alpha' | 'happier-internalpreview' | 'happier-internaldev'} appScheme
 * @property {string} [appBundleId]
 * @property {string} [defaultHomeDirName]
 * @property {boolean} [retired]
 * @property {boolean} supportsMobileStoreSubmit
 */

/** @type {Readonly<Record<typeof RELEASE_RING_IDS[number], ReleaseRingCatalogEntry>>} */
const releaseRingCatalog = Object.freeze({
  stable: {
    id: 'stable',
    visibility: 'public',
    publicLabel: 'stable',
    sourceBranch: 'main',
    manifestChannel: 'stable',
    rollingReleaseSuffix: 'stable',
    embeddedPolicyEnv: 'production',
    expoAppEnv: 'production',
    expoUpdatesChannel: 'production',
    appScheme: 'happier',
    supportsMobileStoreSubmit: true,
  },
  preview: {
    id: 'preview',
    retired: true,
    visibility: 'public',
    publicLabel: 'preview',
    sourceBranch: 'preview',
    manifestChannel: 'preview',
    rollingReleaseSuffix: 'preview',
    embeddedPolicyEnv: 'preview',
    expoAppEnv: 'preview',
    expoUpdatesChannel: 'preview',
    appScheme: 'happier-preview',
    supportsMobileStoreSubmit: true,
  },
  publicdev: {
    id: 'publicdev',
    visibility: 'public',
    publicLabel: 'dev',
    sourceBranch: 'dev',
    manifestChannel: 'publicdev',
    rollingReleaseSuffix: 'dev',
    embeddedPolicyEnv: 'preview',
    expoAppEnv: 'preview',
    expoUpdatesChannel: 'dev',
    appScheme: 'happier-dev',
    supportsMobileStoreSubmit: true,
  },
  alpha: {
    id: 'alpha',
    visibility: 'public',
    publicLabel: 'alpha',
    sourceBranch: 'v0.3',
    manifestChannel: 'alpha',
    rollingReleaseSuffix: 'alpha',
    embeddedPolicyEnv: 'preview',
    expoAppEnv: 'alpha',
    expoUpdatesChannel: 'alpha',
    appScheme: 'happier-alpha',
    appBundleId: 'dev.happier.app.alpha',
    defaultHomeDirName: '.happier-alpha',
    supportsMobileStoreSubmit: true,
  },
  internalpreview: {
    id: 'internalpreview',
    visibility: 'internal',
    publicLabel: 'preview',
    sourceBranch: 'dev',
    manifestChannel: null,
    rollingReleaseSuffix: null,
    embeddedPolicyEnv: 'preview',
    expoAppEnv: 'preview',
    expoUpdatesChannel: 'internalpreview',
    appScheme: 'happier-internalpreview',
    supportsMobileStoreSubmit: false,
  },
  internaldev: {
    id: 'internaldev',
    visibility: 'internal',
    publicLabel: 'dev',
    sourceBranch: 'dev',
    manifestChannel: null,
    rollingReleaseSuffix: null,
    embeddedPolicyEnv: '',
    expoAppEnv: 'development',
    expoUpdatesChannel: 'internaldev',
    appScheme: 'happier-internaldev',
    supportsMobileStoreSubmit: false,
  },
});

/**
 * @param {typeof RELEASE_RING_IDS[number]} id
 * @returns {ReleaseRingCatalogEntry}
 */
function getReleaseRingCatalogEntry(id) {
  const entry = releaseRingCatalog[id];
  if (!entry) {
    throw new Error(`Unknown release ring: ${String(id)}`);
  }
  return entry;
}

/**
 * @param {typeof RELEASE_RING_IDS[number]} id
 * @returns {{ message: string; replacementRingIds: readonly ['stable', 'publicdev'] } | null}
 */
function getReleaseRingRetirement(id) {
  if (!getReleaseRingCatalogEntry(id).retired) return null;
  return {
    message: 'The preview channel no longer receives updates. Switch to Stable (recommended) or Dev to keep getting updates.',
    replacementRingIds: ['stable', 'publicdev'],
  };
}

/**
 * @returns {readonly ReleaseRingCatalogEntry[]}
 */
function listReleaseRingCatalogEntries() {
  return RELEASE_RING_IDS.map((id) => releaseRingCatalog[id]);
}

/**
 * @param {typeof RELEASE_RING_IDS[number]} id
 */
function isPublicReleaseRingId(id) {
  return getReleaseRingCatalogEntry(id).visibility === 'public';
}

/**
 * @param {typeof RELEASE_RING_IDS[number]} id
 * @returns {PublicReleaseRingLabel}
 */
function getReleaseRingPublicLabel(id) {
  return getReleaseRingCatalogEntry(id).publicLabel;
}

/** @type {Readonly<Record<string, typeof RELEASE_RING_IDS[number]>>} */
const releaseRingAliases = Object.freeze({
  stable: 'stable',
  production: 'stable',
  prod: 'stable',
  preview: 'preview',
  publicdev: 'publicdev',
  'public-dev': 'publicdev',
  public_dev: 'publicdev',
  dev: 'publicdev',
  alpha: 'alpha',
  internalpreview: 'internalpreview',
  'internal-preview': 'internalpreview',
  internal_preview: 'internalpreview',
  canary: 'internalpreview',
  internaldev: 'internaldev',
  'internal-dev': 'internaldev',
  internal_dev: 'internaldev',
  development: 'internaldev',
});

/**
 * @param {unknown} raw
 * @returns {typeof RELEASE_RING_IDS[number] | ''}
 */
function normalizeReleaseRingId(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  return releaseRingAliases[value] ?? '';
}

/**
 * @returns {readonly ReleaseRingCatalogEntry[]}
 */
function listPublicReleaseRingCatalogEntries() {
  return listReleaseRingCatalogEntries().filter((entry) => entry.visibility === 'public');
}

/**
 * @returns {readonly PublicReleaseRingLabel[]}
 */
function listPublicReleaseRingLabels() {
  return PUBLIC_RELEASE_RING_IDS.map((id) => releaseRingCatalog[id].publicLabel);
}

/**
 * @param {unknown} raw
 * @returns {typeof PUBLIC_RELEASE_RING_IDS[number] | ''}
 */
function normalizePublicReleaseRingId(raw) {
  const ringId = normalizeReleaseRingId(raw);
  if (!ringId || !isPublicReleaseRingId(ringId)) {
    return '';
  }
  return ringId;
}

/**
 * @param {PublicReleaseRingLabel} label
 * @returns {typeof PUBLIC_RELEASE_RING_IDS[number]}
 */
function resolvePublicReleaseRingIdForLabel(label) {
  if (label === 'preview') return 'preview';
  if (label === 'alpha') return 'alpha';
  if (label === 'dev') return 'publicdev';
  return 'stable';
}

/**
 * @param {typeof PUBLIC_RELEASE_RING_IDS[number]} id
 * @returns {PublicReleaseRingLabel}
 */
function resolvePublicReleaseRingLabelForId(id) {
  return getReleaseRingPublicLabel(id);
}

/**
 * @param {typeof RELEASE_RING_IDS[number]} id
 * @returns {typeof PUBLIC_RELEASE_RING_IDS[number]}
 */
function resolvePublicReleaseRingIdForAnyRingId(id) {
  const entry = getReleaseRingCatalogEntry(id);
  if (entry.visibility === 'public') {
    return entry.id;
  }
  return resolvePublicReleaseRingIdForLabel(entry.publicLabel);
}

/**
 * @param {unknown} raw
 * @returns {PublicReleaseRingLabel | ''}
 */
function normalizePublicReleaseRingLabel(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  if (value === 'stable' || value === 'production' || value === 'prod') return 'stable';
  if (value === 'preview' || value === 'next') return 'preview';
  if (value === 'alpha') return 'alpha';
  if (value === 'dev' || value === 'publicdev' || value === 'public-dev' || value === 'public_dev') return 'dev';
  return '';
}

/**
 * @param {typeof PUBLIC_RELEASE_RING_IDS[number]} id
 * @returns {'happier' | 'hprev' | 'hdev' | 'halpha'}
 */
function resolveCliInvokerNameForPublicRing(id) {
  if (id === 'preview') return 'hprev';
  if (id === 'publicdev') return 'hdev';
  if (id === 'alpha') return 'halpha';
  return 'happier';
}

/**
 * @param {unknown} raw
 * @returns {typeof PUBLIC_RELEASE_RING_IDS[number] | ''}
 */
function resolvePublicReleaseRingIdForCliInvokerName(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  if (value === 'hprev') return 'preview';
  if (value === 'hdev') return 'publicdev';
  if (value === 'halpha') return 'alpha';
  if (value === 'happier') return 'stable';
  return '';
}

function resolveNpmDistTagForChannel(channel) {
  if (channel === 'stable') return 'latest';
  if (channel === 'preview') return 'next';
  return getReleaseRingPublicLabel(channel);
}

module.exports = {
  RELEASE_RING_IDS,
  PUBLIC_RELEASE_RING_IDS,
  getReleaseRingCatalogEntry,
  getReleaseRingRetirement,
  listReleaseRingCatalogEntries,
  isPublicReleaseRingId,
  getReleaseRingPublicLabel,
  normalizeReleaseRingId,
  listPublicReleaseRingCatalogEntries,
  listPublicReleaseRingLabels,
  normalizePublicReleaseRingId,
  resolvePublicReleaseRingIdForLabel,
  resolvePublicReleaseRingLabelForId,
  resolvePublicReleaseRingIdForAnyRingId,
  normalizePublicReleaseRingLabel,
  resolveCliInvokerNameForPublicRing,
  resolvePublicReleaseRingIdForCliInvokerName,
  resolveNpmDistTagForChannel,
};
