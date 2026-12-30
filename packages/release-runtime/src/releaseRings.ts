export const RELEASE_RING_IDS = [
  'stable',
  'preview',
  'publicdev',
  'alpha',
  'internalpreview',
  'internaldev',
] as const;

export type ReleaseRingId = (typeof RELEASE_RING_IDS)[number];
export const PUBLIC_RELEASE_RING_IDS = ['stable', 'preview', 'publicdev', 'alpha'] as const;
export type PublicReleaseRingId = (typeof PUBLIC_RELEASE_RING_IDS)[number];
export type ReleaseRingVisibility = 'public' | 'internal';
export type PublicReleaseRingLabel = 'stable' | 'preview' | 'dev' | 'alpha';

export interface ReleaseRingCatalogEntry {
  id: ReleaseRingId;
  visibility: ReleaseRingVisibility;
  publicLabel: PublicReleaseRingLabel;
  sourceBranch: 'main' | 'preview' | 'dev' | 'v0.3';
  manifestChannel: 'stable' | 'preview' | 'publicdev' | 'alpha' | null;
  rollingReleaseSuffix: 'stable' | 'preview' | 'dev' | 'alpha' | null;
  embeddedPolicyEnv: 'production' | 'preview' | '';
  expoAppEnv: 'production' | 'preview' | 'alpha' | 'development';
  expoUpdatesChannel: 'production' | 'preview' | 'dev' | 'alpha' | 'internalpreview' | 'internaldev';
  appScheme: 'happier' | 'happier-preview' | 'happier-dev' | 'happier-alpha' | 'happier-internalpreview' | 'happier-internaldev';
  appBundleId?: string;
  defaultHomeDirName?: string;
  supportsMobileStoreSubmit: boolean;
  retired?: boolean;
}

const releaseRingCatalog = {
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
} as const satisfies Record<ReleaseRingId, ReleaseRingCatalogEntry>;

export function getReleaseRingCatalogEntry(id: ReleaseRingId): ReleaseRingCatalogEntry {
  const entry = releaseRingCatalog[id];
  if (!entry) {
    throw new Error(`Unknown release ring: ${String(id)}`);
  }
  return entry;
}

export interface ReleaseRingRetirement {
  message: string;
  replacementRingIds: readonly ['stable', 'publicdev'];
}

export function getReleaseRingRetirement(id: ReleaseRingId): ReleaseRingRetirement | null {
  if (!getReleaseRingCatalogEntry(id).retired) return null;
  return {
    message: 'The preview channel no longer receives updates. Switch to Stable (recommended) or Dev to keep getting updates.',
    replacementRingIds: ['stable', 'publicdev'],
  };
}

export function listReleaseRingCatalogEntries(): readonly ReleaseRingCatalogEntry[] {
  return RELEASE_RING_IDS.map((id) => releaseRingCatalog[id]);
}

export function isPublicReleaseRingId(id: ReleaseRingId): boolean {
  return getReleaseRingCatalogEntry(id).visibility === 'public';
}

export function getReleaseRingPublicLabel<Id extends ReleaseRingId>(id: Id): (typeof releaseRingCatalog)[Id]['publicLabel'];
export function getReleaseRingPublicLabel(id: ReleaseRingId): PublicReleaseRingLabel {
  return getReleaseRingCatalogEntry(id).publicLabel;
}

const releaseRingAliases: Readonly<Record<string, ReleaseRingId>> = {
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
};

export function normalizeReleaseRingId(raw: unknown): ReleaseRingId | '' {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  return releaseRingAliases[value] ?? '';
}

export function listPublicReleaseRingCatalogEntries(): readonly ReleaseRingCatalogEntry[] {
  return listReleaseRingCatalogEntries().filter((entry) => entry.visibility === 'public');
}

export function listPublicReleaseRingLabels(): readonly PublicReleaseRingLabel[] {
  return PUBLIC_RELEASE_RING_IDS.map((id) => releaseRingCatalog[id].publicLabel);
}

export function normalizePublicReleaseRingId(raw: unknown): PublicReleaseRingId | '' {
  const ringId = normalizeReleaseRingId(raw);
  if (!ringId || !isPublicReleaseRingId(ringId)) {
    return '';
  }
  return ringId as PublicReleaseRingId;
}

export function resolvePublicReleaseRingIdForLabel(label: PublicReleaseRingLabel): PublicReleaseRingId {
  if (label === 'preview') return 'preview';
  if (label === 'alpha') return 'alpha';
  if (label === 'dev') return 'publicdev';
  return 'stable';
}

export function resolvePublicReleaseRingLabelForId(id: PublicReleaseRingId): PublicReleaseRingLabel {
  return getReleaseRingPublicLabel(id);
}

export function resolvePublicReleaseRingIdForAnyRingId(id: ReleaseRingId): PublicReleaseRingId {
  const entry = getReleaseRingCatalogEntry(id);
  if (entry.visibility === 'public') {
    return entry.id as PublicReleaseRingId;
  }
  return resolvePublicReleaseRingIdForLabel(entry.publicLabel);
}

export function normalizePublicReleaseRingLabel(raw: unknown): PublicReleaseRingLabel | '' {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  if (value === 'stable' || value === 'production' || value === 'prod') return 'stable';
  if (value === 'preview' || value === 'next') return 'preview';
  if (value === 'alpha') return 'alpha';
  if (value === 'dev' || value === 'publicdev' || value === 'public-dev' || value === 'public_dev') return 'dev';
  return '';
}

export function resolveCliInvokerNameForPublicRing(id: PublicReleaseRingId): 'happier' | 'hprev' | 'hdev' | 'halpha' {
  if (id === 'preview') return 'hprev';
  if (id === 'publicdev') return 'hdev';
  if (id === 'alpha') return 'halpha';
  return 'happier';
}

export function resolveNpmDistTagForChannel(channel: PublicReleaseRingId): 'latest' | 'next' | 'dev' | 'alpha' {
  if (channel === 'stable') return 'latest';
  if (channel === 'preview') return 'next';
  return getReleaseRingPublicLabel(channel);
}

export function resolvePublicReleaseRingIdForCliInvokerName(raw: unknown): PublicReleaseRingId | '' {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  if (value === 'hprev') return 'preview';
  if (value === 'hdev') return 'publicdev';
  if (value === 'halpha') return 'alpha';
  if (value === 'happier') return 'stable';
  return '';
}
