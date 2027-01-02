import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import type { ConnectedServiceId } from './connectedServiceBindings.js';

/** Stored identity is descriptive fallback, never execution or installation authority. */
export function humanizeConnectedServiceIdentity(localId: string): string {
  return localId.trim().replace(/[-_/]+/g, ' ').replace(/(^|\s)\p{L}/gu, value => value.toLocaleUpperCase());
}

/** Shared account-name evidence; hosts supply localized copy only when no name exists. */
export function resolveConnectedAccountPrimaryNameV1(input: Readonly<{
  serviceTitle: string; userLabel?: string | null; displayName?: string | null;
  email?: string | null; providerAccountId?: string | null; accountId?: string | null;
}>): Readonly<{ name: string | null; labelKind?: 'email' }> {
  const text = (value: string | null | undefined) => value?.trim() || null;
  const userLabel = text(input.userLabel);
  const email = text(input.email);
  const storedName = text(input.displayName);
  const displayName = storedName === text(input.providerAccountId) || storedName === text(input.accountId)
    || storedName === input.serviceTitle ? null : storedName;
  return { name: userLabel ?? displayName ?? email,
    ...(!userLabel && !displayName && email ? { labelKind: 'email' as const } : {}) };
}

/** The run that stands for hidden characters in a masked identity (the plain-text form of the blur). */
export const CONNECTED_ACCOUNT_IDENTITY_MASK = '•••';

/** Where a resolved account label came from; absent means a name. */
export type ConnectedAccountIdentityLabelKind = 'email' | 'accountId' | 'providerName';

export type ConnectedAccountIdentityInput = Readonly<{
    label?: string | null;
    labelKind?: ConnectedAccountIdentityLabelKind;
    email?: string | null;
    accountId?: string | null;
}>;

export type ConnectedAccountIdentityPresenter = (input: ConnectedAccountIdentityInput) => Readonly<{
    label: string | null;
    email: string | null;
    accountId: string | null;
}>;

/** An account id keeps its prefix and last two characters when long enough to tell accounts apart. */
export function abbreviateConnectedAccountId(value: string | null | undefined): string | null {
    const chars = Array.from(value?.trim() ?? '');
    if (chars.length === 0) return null;
    if (chars.length < 10) return `${chars.slice(0, 2).join('')}${CONNECTED_ACCOUNT_IDENTITY_MASK}`;
    return `${chars.slice(0, 5).join('')}${CONNECTED_ACCOUNT_IDENTITY_MASK}${chars.slice(-2).join('')}`;
}

/** The two phrases a host writes in its own language; the rule itself has no words. */
export type ConnectedAccountNameWordsV1 = Readonly<{
  /** An account without a name: "<Service> account". */
  account: (service: string) => string;
  /** The second and later ones: "<Service> account 2". */
  numbered: (service: string, number: number) => string;
}>;

function nonEmptyText(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

export type ConnectedAccountNamePresentation = Readonly<{
  /** The name people read: the user's label, the provider display name or email, else "<Service> account". */
  primaryLabel: string;
  primaryLabelKind?: ConnectedAccountIdentityLabelKind;
  /** The account has neither a name nor an email: `primaryLabel` already names its service. */
  serviceFallback: boolean;
  /** Identity beside the name: its email when that is not the name, else a short provider id hint. */
  identityLabel: string | null;
  /** Distinguishes matching names where a compact consumer has no secondary identity line. */
  inlineLabel?: string;
  /**
   * Names that nothing else tells apart are numbered ("Name 2"): the shared name and the number, for a consumer that
   * gives the number its own line so truncating the name never cuts it.
   */
  numbered?: Readonly<{ label: string; number: number }>;
  /** The number that ends `primaryLabel`, an unnamed account's included, for a surface whose title may be cut before it. */
  nameNumber?: number;
  /** The email as the privacy policy shows it. */
  email: string | null;
}>;

/** Single-line consumers retain the same presented identity that rows show beside the name. */
export function formatConnectedAccountNameInline(name: Pick<ConnectedAccountNamePresentation, 'primaryLabel' | 'identityLabel'>): string {
  return [...new Set([name.primaryLabel, name.identityLabel].filter(Boolean))].join(' · ');
}

/**
 * The one connected-account naming rule. The canonical `accountId` is routing identity and is never
 * presented: a stored display name that is that id (or the provider id, or the service title, as earlier
 * producers wrote) reads as no name, and an account with neither name nor email reads as its service's
 * account. A provider id is only a short secondary hint.
 */
export function presentConnectedAccountNameV1(input: Readonly<{
  serviceTitle: string;
  userLabel?: string | null;
  providerDisplayName?: string | null;
  email?: string | null;
  providerAccountId?: string | null;
  accountId?: string | null;
  presentIdentity?: ConnectedAccountIdentityPresenter;
}>, words: ConnectedAccountNameWordsV1): ConnectedAccountNamePresentation {
  const serviceTitle = input.serviceTitle;
  const email = nonEmptyText(input.email);
  const providerAccountId = nonEmptyText(input.providerAccountId);
  const name = resolveConnectedAccountPrimaryNameV1({
    ...input, displayName: input.providerDisplayName,
  });
  const isProviderName = nonEmptyText(input.providerDisplayName) !== null
    && !nonEmptyText(input.userLabel) && !!name.name && !name.labelKind;
  const fallbackLabel = words.account(serviceTitle);
  const primaryLabel = name.name ?? fallbackLabel;
  const primaryLabelKind = name.labelKind;
  const shown = input.presentIdentity?.({ label: primaryLabel, labelKind: isProviderName ? 'providerName' : primaryLabelKind, email, accountId: providerAccountId })
    ?? { label: primaryLabel, email, accountId: providerAccountId };
  const shownPrimaryLabel = shown.label ?? fallbackLabel;
  const identityLabel = shown.email && shown.email !== shownPrimaryLabel
    ? shown.email
    : shownPrimaryLabel === fallbackLabel ? abbreviateConnectedAccountId(shown.accountId) : null;
  return {
    primaryLabel: shownPrimaryLabel,
    ...(primaryLabelKind ? { primaryLabelKind } : {}),
    serviceFallback: shownPrimaryLabel === fallbackLabel,
    identityLabel,
    email: shown.email,
  };
}

export function readConversationConnectedAccountLabel(value: string | null | undefined): string | null {
  const label = value?.trim();
  return label && !/[^\s@]+@[^\s@]+/u.test(label) ? label : null;
}

export function presentConversationConnectedAccountPoolName(input: Readonly<{
  userLabel?: string | null;
  displayName?: string | null;
  groupId: string;
}>): string | null {
  return readConversationConnectedAccountLabel(input.userLabel)
    ?? readConversationConnectedAccountLabel(input.displayName)
    ?? readConversationConnectedAccountLabel(input.groupId);
}

export function presentConversationConnectedAccountNames(
  entries: readonly Pick<ConnectedAccountNameEntry, 'key' | 'serviceTitle' | 'accountId' | 'userLabel'>[],
): ReadonlyMap<string, ConnectedAccountNamePresentation> {
  const labels = entries.map(({ userLabel }) => readConversationConnectedAccountLabel(userLabel));
  const labelCounts = new Map<string, number>();
  for (const label of labels) {
    if (label) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  return new Map(entries.map(({ key, serviceTitle, accountId }, index) => {
    const label = labels[index];
    const shortId = abbreviateConnectedAccountId(accountId);
    const hasSharedName = label && (labelCounts.get(label) ?? 0) > 1;
    let primaryLabel = label ?? [serviceTitle, shortId].filter(Boolean).join(' ');
    if (hasSharedName && shortId) primaryLabel = `${label} · ${shortId}`;
    return [key, { primaryLabel, serviceFallback: !label, identityLabel: null, email: null }];
  }));
}

export type ConnectedAccountNameEntry = Parameters<typeof presentConnectedAccountNameV1>[0] & Readonly<{
  /** The account's stable list key (service and account). */
  key: string;
}>;

/**
 * The naming rule over a list shown together, for the App, the command line and an Agent's choices alike: accounts of one service that would all read as that
 * service's account are told apart by number ("Claude account", "Claude account 2"). Matching human
 * names keep their distinct, privacy-presented identity in the secondary line, or use a number when that identity also matches.
 * Numbers follow the given order. Pass every account of the service in the Account's own list order (oldest first), never a
 * filtered or re-sorted list: then one account has one number everywhere, and adding another never renames it. Never an id.
 */
export function presentConnectedAccountNamesV1(
  entries: readonly ConnectedAccountNameEntry[],
  words: ConnectedAccountNameWordsV1,
): ReadonlyMap<string, ConnectedAccountNamePresentation> {
  const names = new Map<string, ConnectedAccountNamePresentation>();
  const fallbacksByService = new Map<string, string[]>();
  for (const entry of entries) {
    if (names.has(entry.key)) continue;
    const name = presentConnectedAccountNameV1(entry, words);
    names.set(entry.key, name);
    if (!name.serviceFallback) continue;
    const keys = fallbacksByService.get(entry.serviceTitle) ?? [];
    keys.push(entry.key);
    fallbacksByService.set(entry.serviceTitle, keys);
  }
  for (const [service, keys] of fallbacksByService) {
    if (keys.length < 2) continue;
    keys.forEach((key, index) => {
      if (index === 0) return;
      const name = names.get(key)!;
      names.set(key, { ...name, primaryLabel: words.numbered(service, index + 1), nameNumber: index + 1 });
    });
  }
  const keysByName = new Map<string, string[]>();
  for (const [key, name] of names) {
    const keys = keysByName.get(name.primaryLabel) ?? [];
    keys.push(key);
    keysByName.set(name.primaryLabel, keys);
  }
  for (const keys of keysByName.values()) {
    if (keys.length < 2) continue;
    const identityCounts = new Map<string, number>();
    for (const key of keys) {
      const identity = names.get(key)!.identityLabel;
      if (identity) identityCounts.set(identity, (identityCounts.get(identity) ?? 0) + 1);
    }
    const indistinguishable: string[] = [];
    for (const key of keys) {
      const name = names.get(key)!;
      if (name.identityLabel && identityCounts.get(name.identityLabel) === 1) {
        names.set(key, { ...name, inlineLabel: formatConnectedAccountNameInline(name) });
        continue;
      } else {
        indistinguishable.push(key);
      }
    }
    if (indistinguishable.length < 2) continue;
    indistinguishable.forEach((key, index) => {
      const name = names.get(key)!;
      names.set(key, { ...name, primaryLabel: [name.primaryLabel, index + 1].join(' '), numbered: { label: name.primaryLabel, number: index + 1 }, nameNumber: index + 1 });
    });
  }
  return names;
}

export function connectedServiceProfileKey(params: Readonly<{ serviceId: string; profileId: string }>): string {
  const serviceId = encodeURIComponent(String(params.serviceId).trim());
  const profileId = encodeURIComponent(String(params.profileId).trim());
  return `${serviceId}/${profileId}`;
}

export function qualifiedConnectedAccountPreferenceServiceKey(
  service: PluginContributionIdentityV1,
): string {
  return buildQualifiedPluginContributionKey(service);
}

function qualifiedConnectedAccountPreferenceServiceKeys(params: Readonly<{
  service: PluginContributionIdentityV1;
  legacyServiceId: ConnectedServiceId | null;
}>): readonly string[] {
  const qualifiedKey = qualifiedConnectedAccountPreferenceServiceKey(params.service);
  return params.legacyServiceId
    ? [qualifiedKey, params.legacyServiceId]
    : [qualifiedKey];
}

export function resolveQualifiedConnectedAccountLabel(params: Readonly<{
  labelsByKey: Readonly<Record<string, string | undefined>>;
  service: PluginContributionIdentityV1;
  accountId: string;
}>): string | null {
  const value = params.labelsByKey[connectedServiceProfileKey({
    serviceId: qualifiedConnectedAccountPreferenceServiceKey(params.service),
    profileId: params.accountId,
  })];
  if (typeof value !== 'string') return null;
  return value.trim() || null;
}

export function resolveQualifiedConnectedAccountDefaultId(params: Readonly<{
  service: PluginContributionIdentityV1;
  legacyServiceId: ConnectedServiceId | null;
  connectedAccountIds: readonly string[];
  defaultAccountByServiceKey: Readonly<Record<string, string | undefined>>;
}>): string | null {
  const fallback = params.connectedAccountIds[0] ?? null;
  if (!fallback) return null;
  for (const serviceKey of qualifiedConnectedAccountPreferenceServiceKeys(params)) {
    const candidate = params.defaultAccountByServiceKey[serviceKey]?.trim();
    if (candidate && params.connectedAccountIds.includes(candidate)) {
      return candidate;
    }
  }
  return fallback;
}

/** One per-account preference: the qualified key first, then its released built-in alias. */
export function resolveQualifiedConnectedAccountProfilePreference<T>(params: Readonly<{
  valuesByKey: Readonly<Record<string, T | undefined>>;
  service: PluginContributionIdentityV1;
  legacyServiceId: ConnectedServiceId | null;
  accountId: string;
}>): T | undefined {
  for (const serviceId of qualifiedConnectedAccountPreferenceServiceKeys(params)) {
    const value = params.valuesByKey[connectedServiceProfileKey({ serviceId, profileId: params.accountId })]
      ?? params.valuesByKey[connectedServiceProfileLegacyKey({ serviceId, profileId: params.accountId })];
    if (value !== undefined) return value;
  }
  return undefined;
}

/** Writes only the qualified key and drops the account's aliases; `null` removes the preference. */
export function updateQualifiedConnectedAccountProfilePreference<T>(params: Readonly<{
  valuesByKey: Readonly<Record<string, T | undefined>>;
  service: PluginContributionIdentityV1;
  legacyServiceId: ConnectedServiceId | null;
  accountId: string;
  value: T | null;
}>): Record<string, T> {
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(params.valuesByKey)) {
    if (value !== undefined) next[key] = value;
  }
  for (const serviceId of qualifiedConnectedAccountPreferenceServiceKeys(params)) {
    delete next[connectedServiceProfileKey({ serviceId, profileId: params.accountId })];
    delete next[connectedServiceProfileLegacyKey({ serviceId, profileId: params.accountId })];
  }
  if (params.value !== null) {
    next[connectedServiceProfileKey({
      serviceId: qualifiedConnectedAccountPreferenceServiceKey(params.service),
      profileId: params.accountId,
    })] = params.value;
  }
  return next;
}

export function updateQualifiedConnectedAccountDefaultId(params: Readonly<{
  service: PluginContributionIdentityV1;
  legacyServiceId: ConnectedServiceId | null;
  accountId: string | null;
  defaultAccountByServiceKey: Readonly<Record<string, string | undefined>>;
}>): Record<string, string> {
  const next = copyDefinedStringRecord(params.defaultAccountByServiceKey);
  for (const serviceKey of qualifiedConnectedAccountPreferenceServiceKeys(params)) {
    delete next[serviceKey];
  }
  if (params.accountId) {
    next[qualifiedConnectedAccountPreferenceServiceKey(params.service)] =
      params.accountId;
  }
  return next;
}

function connectedServiceProfileLegacyKey(params: Readonly<{ serviceId: string; profileId: string }>): string {
  return `${String(params.serviceId).trim()}/${String(params.profileId).trim()}`;
}


function copyDefinedStringRecord(input: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

export function resolveConnectedServiceProfileLabel(params: Readonly<{
  labelsByKey: Readonly<Record<string, string | undefined>>;
  serviceId: string;
  profileId: string;
}>): string | null {
  const key = connectedServiceProfileKey({ serviceId: params.serviceId, profileId: params.profileId });
  const raw = params.labelsByKey[key];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function resolveConnectedServiceDefaultProfileId(params: Readonly<{
  serviceId: string;
  connectedProfileIds: ReadonlyArray<string>;
  defaultProfileByServiceId: Readonly<Record<string, string | undefined>>;
}>): string | null {
  const fallback = params.connectedProfileIds[0] ?? null;
  if (!fallback) return null;
  const preferredRaw = params.defaultProfileByServiceId[String(params.serviceId).trim()];
  const preferred = typeof preferredRaw === 'string' ? preferredRaw.trim() : '';
  if (!preferred) return fallback;
  return params.connectedProfileIds.includes(preferred) ? preferred : fallback;
}
