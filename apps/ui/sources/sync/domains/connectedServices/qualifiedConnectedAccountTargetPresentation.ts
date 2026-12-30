import type { ConnectedAccountPurposeTargetEligibilityReason } from './connectedAccountPurposeTargetEligibility';
import type {
  PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import type {
  QualifiedConnectedAccountPurposeBindingTargetV1} from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type {
  QualifiedConnectedAccountRef,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { TeamCredentialResourceCatalogEntryV1, TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';
import { deliveryModeLabel } from '@/sync/domains/teams/teamCredentialDeliveryPresentation';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';

import { t } from '@/text';
import { resourceSharerLabel } from '@/sync/domains/teams/teamCredentialSharerPresentation';
import type { ConnectedAccountUiNegotiation } from './resolveConnectedAccountUiNegotiation';
import type { ConnectedAccountIdentityLabelKind, ConnectedAccountIdentityPresenter } from './maskAccountEmail';
import { humanizeConnectedServiceIdentity } from './connectedServiceIdentityLabel';

import {
  presentConnectedAccountNamesV1,
  presentConnectedAccountNameV1,
  resolveQualifiedConnectedAccountLabel,
  type ConnectedAccountNameEntry,
  type ConnectedAccountNamePresentation,
  type ConnectedAccountNameWordsV1,
} from './connectedServiceProfilePreferences';

export { formatConnectedAccountNameInline } from './connectedServiceProfilePreferences';
export type { ConnectedAccountNameEntry, ConnectedAccountNamePresentation } from './connectedServiceProfilePreferences';

/** The non-secret account facts a qualified-target surface may present. */
export type QualifiedConnectedAccountPresentationAccount = Readonly<{
  ref: QualifiedConnectedAccountRef;
  /** The credential's health as the Account published it; read through `parseDisplayableCredentialHealthStatus`. */
  status?: string | null;
  displayName?: string | null;
  providerIdentity?: Readonly<{
    email?: string | null;
    accountId?: string | null;
  }> | null;
}>;

/** The non-secret group facts a qualified-target surface may present. */
export type QualifiedConnectedAccountPresentationGroup = Readonly<{
  ref: Readonly<{
    service: PluginContributionIdentityV1;
    groupId: string;
  }>;
  displayName?: string | null;
  /** Its accounts; a pool is summarized by the ones it rotates and the one in use. */
  members?: ReadonlyArray<Readonly<{ enabled: boolean }>>;
  activeConnectedAccountId?: string | null;
}>;

export type QualifiedConnectedAccountTargetPresentation = Readonly<{
  /** The human-facing name; never a canonical account or pool id. */
  primaryLabel: string;
  /** The primary label names the service because no account name is available. */
  serviceFallback?: true;
  /** Identity fallback provenance for privacy; absent for names and service/state labels. */
  primaryLabelKind?: ConnectedAccountIdentityLabelKind;
  /** The number that ends an account's `primaryLabel`, when only a number tells it from another. */
  nameNumber?: number;
  /** Account identity beside its name, without repeating the service or primary label. */
  identityLabel?: string;
  /** Supplemental, non-secret facts that distinguish targets with the same name. */
  secondaryLabel?: string;
  /** A pool's own state ("2 accounts · using Work"); absent for accounts and empty pools. */
  summaryLabel?: string;
  /** The recorded account or pool is not on this Home's list (any more, or not yet read). */
  targetMissing?: true;
  /** The canonical passive eligibility owner's repair guidance, when supplied. */
  unavailableReason?: string;
  /** Why it cannot serve: only `targetMissing` is a wrong value; the rest are repairs the user can make. */
  unavailableReasonCode?: ConnectedAccountPurposeTargetEligibilityReason;
  /**
   * De-duplicated target identity for assistive technology. It carries the same
   * recognisable facts a sighted user reads, never a canonical id: an assistive
   * reader must not be the only surface that speaks an opaque internal handle.
   */
  accessibilityLabel: string;
}>;

function nonEmptyText(value: string | null | undefined): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized || null;
}

/** A personal group label is separate from the group's shared definition name. */
export function resolveQualifiedConnectedAccountGroupLabel(input: Readonly<{
  group: QualifiedConnectedAccountPresentationGroup['ref'];
  labelsByKey: Readonly<Record<string, string | undefined>>;
}>): string | null {
  return nonEmptyText(input.labelsByKey[connectedEntitySubjectKeyV1({ kind: 'group', ...input.group })]);
}

function uniqueNonEmpty(parts: ReadonlyArray<string | null>): string[] {
  const unique: string[] = [];
  for (const part of parts) {
    if (!part || unique.includes(part)) continue;
    unique.push(part);
  }
  return unique;
}

function sameService(
  left: PluginContributionIdentityV1,
  right: PluginContributionIdentityV1,
): boolean {
  return left.pluginId === right.pluginId && left.localId === right.localId;
}

function createPresentation(input: Readonly<{
  serviceTitle: string;
  primaryLabel: string;
  serviceFallback?: boolean;
  primaryLabelKind?: ConnectedAccountIdentityLabelKind;
  nameNumber?: number;
  identityLabel?: string | null;
  secondaryParts: ReadonlyArray<string | null>;
  summaryLabel?: string | null;
}>): QualifiedConnectedAccountTargetPresentation {
  const secondaryParts = uniqueNonEmpty(input.secondaryParts)
    .filter((part) => part !== input.primaryLabel);
  const accessibilityParts = uniqueNonEmpty([
    input.serviceTitle,
    input.primaryLabel,
    ...secondaryParts,
  ]);
  const secondaryLabel = secondaryParts.join(' · ');
  return {
    primaryLabel: input.primaryLabel,
    ...(input.serviceFallback ? { serviceFallback: true as const } : {}),
    ...(input.primaryLabelKind ? { primaryLabelKind: input.primaryLabelKind } : {}),
    ...(input.nameNumber === undefined ? {} : { nameNumber: input.nameNumber }),
    ...(input.identityLabel ? { identityLabel: input.identityLabel } : {}),
    ...(secondaryLabel ? { secondaryLabel } : {}),
    ...(input.summaryLabel ? { summaryLabel: input.summaryLabel } : {}),
    accessibilityLabel: accessibilityParts.join(' · '),
  };
}

/** The App's words for the shared naming rule. */
const NAME_WORDS: ConnectedAccountNameWordsV1 = {
  account: service => t('connectedServicesCollection.accountLabel', { service }),
  numbered: (service, number) => t('connectedServicesCollection.accountLabelNumbered', { service, number }),
};

/** One account's name: the shared rule (`presentConnectedAccountNameV1`) in the App's language. */
export function presentConnectedAccountName(input: Parameters<typeof presentConnectedAccountNameV1>[0]): ConnectedAccountNamePresentation {
  return presentConnectedAccountNameV1(input, NAME_WORDS);
}

/** The names of a list shown together: the shared rule (`presentConnectedAccountNamesV1`) in the App's language. */
export function presentConnectedAccountNames(entries: readonly ConnectedAccountNameEntry[]): ReadonlyMap<string, ConnectedAccountNamePresentation> {
  return presentConnectedAccountNamesV1(entries, NAME_WORDS);
}

/**
 * Present a target owned by Qualified Connected Accounts. The caller supplies
 * the daemon-projected author title for its service; this owner only combines
 * that title with user labels and non-secret account/group identities.
 *
 * The canonical `accountId`/`groupId` are deliberately absent from every field
 * this returns. They are routing and mutation identity — list keys, test ids,
 * navigation params and request payloads — and a user cannot recognise a target
 * by one, so presenting one is noise on a visible row and an opaque handle in a
 * screen reader. Distinguishing facts come from the provider side instead: the
 * user label, then the provider display name and email, then the service's
 * account label. A provider id is only a short secondary hint.
 */
function serviceIndexKey(service: PluginContributionIdentityV1): string {
  return `${service.pluginId}\u0000${service.localId}`;
}

function accountIndexKey(service: PluginContributionIdentityV1, accountId: string): string {
  return `${service.pluginId}\u0000${service.localId}\u0000${accountId}`;
}

function groupIndexKey(service: PluginContributionIdentityV1, groupId: string): string {
  return `${service.pluginId}\u0000${service.localId}\u0000${groupId}`;
}

type IndexedTargetPresentationContext = Readonly<{
  accountByKey: ReadonlyMap<string, QualifiedConnectedAccountPresentationAccount>;
  accountsByService: ReadonlyMap<string, readonly QualifiedConnectedAccountPresentationAccount[]>;
  groupByKey: ReadonlyMap<string, QualifiedConnectedAccountPresentationGroup>;
  namesCache: Map<string, ReadonlyMap<string, ConnectedAccountNamePresentation>>;
}>;

function createIndexedTargetPresentationContext(
  accounts: readonly QualifiedConnectedAccountPresentationAccount[],
  groups: readonly QualifiedConnectedAccountPresentationGroup[],
): IndexedTargetPresentationContext {
  const accountByKey = new Map<string, QualifiedConnectedAccountPresentationAccount>();
  const accountsByService = new Map<string, QualifiedConnectedAccountPresentationAccount[]>();
  for (const account of accounts) {
    const aKey = accountIndexKey(account.ref.service, account.ref.accountId);
    if (!accountByKey.has(aKey)) accountByKey.set(aKey, account);
    const sKey = serviceIndexKey(account.ref.service);
    let list = accountsByService.get(sKey);
    if (!list) {
      list = [];
      accountsByService.set(sKey, list);
    }
    list.push(account);
  }
  const groupByKey = new Map<string, QualifiedConnectedAccountPresentationGroup>();
  for (const group of groups) {
    const gKey = groupIndexKey(group.ref.service, group.ref.groupId);
    if (!groupByKey.has(gKey)) groupByKey.set(gKey, group);
  }
  return {
    accountByKey,
    accountsByService,
    groupByKey,
    namesCache: new Map(),
  };
}

function presentQualifiedConnectedAccountTargetWithIndex(
  input: Parameters<typeof presentQualifiedConnectedAccountTarget>[0],
  index?: IndexedTargetPresentationContext,
): QualifiedConnectedAccountTargetPresentation {
  const target = input.target;
  const serviceSecondary = (title: string) => input.serviceNamedBySurface ? null : title;
  const service = target.kind === 'account' ? target.account.service : target.service;
  const serviceTitle = nonEmptyText(input.serviceTitle)
    ?? (humanizeConnectedServiceIdentity(service.localId) || t('connectedServices.fallbackName'));
  const missingTargetLabel = input.sourceNegotiation === 'indeterminate'
    ? t('common.loading')
    : input.sourceNegotiation === 'legacy'
      ? t('connectedServices.purposeTargets.legacyUnavailable')
      : t('common.unavailable');
  if (target.kind === 'account') {
    const accountRef = target.account;
    const account = index
      ? index.accountByKey.get(accountIndexKey(accountRef.service, accountRef.accountId))
      : input.accounts.find((candidate) => (
        sameService(candidate.ref.service, accountRef.service)
        && candidate.ref.accountId === accountRef.accountId
      ));
    if (!account) {
      return { ...createPresentation({
        serviceTitle,
        primaryLabel: missingTargetLabel,
        secondaryParts: [],
      }), targetMissing: true };
    }
    const sKey = serviceIndexKey(accountRef.service);
    const cacheKey = `${sKey}\u0000${serviceTitle}`;
    let namesByAccountId = index && !input.accountLabelsByAccountId
      ? index.namesCache.get(cacheKey)
      : undefined;
    if (!namesByAccountId) {
      const serviceAccounts = index
        ? (index.accountsByService.get(sKey) ?? [])
        : input.accounts.filter((candidate) => sameService(candidate.ref.service, accountRef.service));
      namesByAccountId = presentConnectedAccountNames(serviceAccounts.map((candidate) => ({
        key: candidate.ref.accountId,
        serviceTitle,
        userLabel: nonEmptyText(input.accountLabelsByAccountId?.[candidate.ref.accountId])
          ?? resolveQualifiedConnectedAccountLabel({
            labelsByKey: input.labelsByKey,
            service: candidate.ref.service,
            accountId: candidate.ref.accountId,
          }),
        providerDisplayName: candidate.displayName ?? null,
        email: candidate.providerIdentity?.email ?? null,
        providerAccountId: candidate.providerIdentity?.accountId ?? null,
        accountId: candidate.ref.accountId,
        presentIdentity: input.presentIdentity,
      })));
      if (index && !input.accountLabelsByAccountId) {
        index.namesCache.set(cacheKey, namesByAccountId);
      }
    }
    const name = namesByAccountId.get(accountRef.accountId)!;
    return createPresentation({
      serviceTitle,
      primaryLabel: name.primaryLabel,
      serviceFallback: name.serviceFallback,
      primaryLabelKind: name.primaryLabelKind,
      nameNumber: name.nameNumber,
      identityLabel: name.identityLabel,
      // The second line is what a person recognises (the email); a masked provider id is never shown there. It stays
      // the identity hint where a list must tell same-named accounts apart (`identityLabel`). Same names keep what tells
      // them apart on that line, where truncating the name never cuts it: the identity hint, or the number (R7 #10).
      secondaryParts: [
        name.serviceFallback ? null : serviceSecondary(serviceTitle),
        name.email,
        name.numbered ? t('connectedServicesCollection.accountNumbered', { number: name.numbered.number })
          : name.inlineLabel && name.identityLabel !== name.email ? name.identityLabel : null,
      ],
    });
  }

  const groupTarget = target;
  const group = index
    ? index.groupByKey.get(groupIndexKey(groupTarget.service, groupTarget.groupId))
    : input.groups.find((candidate) => (
      sameService(candidate.ref.service, groupTarget.service)
      && candidate.ref.groupId === groupTarget.groupId
    ));
  if (!group) {
    return { ...createPresentation({
      serviceTitle,
      primaryLabel: missingTargetLabel,
      secondaryParts: [],
    }), targetMissing: true };
  }
  const displayName = nonEmptyText(group.displayName);
  const primaryLabel = resolveQualifiedConnectedAccountGroupLabel({ group: group.ref, labelsByKey: input.labelsByKey })
    ?? displayName ?? serviceTitle;
  const rotating = (group.members ?? []).filter((member) => member.enabled).length;
  const active = group.activeConnectedAccountId
    ? (index
      ? index.accountByKey.get(accountIndexKey(group.ref.service, group.activeConnectedAccountId))
      : input.accounts.find((candidate) => (
        sameService(candidate.ref.service, group.ref.service)
        && candidate.ref.accountId === group.activeConnectedAccountId
      ))) ?? null
    : null;
  const accountsLabel = rotating > 0 ? t('connectedServices.purposeTargets.poolAccounts', { count: rotating }) : null;
  const summaryLabel = accountsLabel && active
    ? t('connectedServices.purposeTargets.poolAccountsInUse', {
      accounts: accountsLabel,
      account: presentQualifiedConnectedAccountTargetWithIndex(
        { ...input, target: { kind: 'account', account: active.ref } },
        index,
      ).primaryLabel,
    })
    : accountsLabel;
  return createPresentation({
    serviceTitle,
    primaryLabel,
    secondaryParts: [
      primaryLabel === serviceTitle ? null : serviceSecondary(serviceTitle),
      summaryLabel,
    ],
    summaryLabel,
  });
}

export function presentQualifiedConnectedAccountTarget(input: Readonly<{
  target: QualifiedConnectedAccountPurposeBindingTargetV1;
  accounts: readonly QualifiedConnectedAccountPresentationAccount[];
  groups: readonly QualifiedConnectedAccountPresentationGroup[];
  labelsByKey: Readonly<Record<string, string | undefined>>;
  /** Personal labels resolved for this service's full account list by its preferences projection. */
  accountLabelsByAccountId?: Readonly<Record<string, string | null | undefined>>;
  serviceTitle: string | null | undefined;
  /** Negotiated source state used only when the exact structured target is absent. */
  sourceNegotiation?: ConnectedAccountUiNegotiation;
  /** The consuming device's identity privacy policy, applied before visible and assistive text. */
  presentIdentity?: ConnectedAccountIdentityPresenter;
  /**
   * The surface already names the service (a one-service chooser whose menu section is the service): the second
   * line keeps only what tells targets apart (an email, a pool's state), never the service again (R4 N3).
   * Assistive text still names it.
   */
  serviceNamedBySurface?: boolean;
}>): QualifiedConnectedAccountTargetPresentation {
  return presentQualifiedConnectedAccountTargetWithIndex(input);
}

/**
 * Batch-present multiple qualified targets over one shared Account/Group inventory
 * in O(A log A + T) instead of O(T * A log A), computing per-service name disambiguation once.
 */
export function presentQualifiedConnectedAccountTargets(input: Readonly<{
  targets: ReadonlyArray<Readonly<{
    key: string;
    target: QualifiedConnectedAccountPurposeBindingTargetV1;
    serviceTitle?: string | null;
  }>>;
  accounts: readonly QualifiedConnectedAccountPresentationAccount[];
  groups: readonly QualifiedConnectedAccountPresentationGroup[];
  labelsByKey: Readonly<Record<string, string | undefined>>;
  sourceNegotiation?: ConnectedAccountUiNegotiation;
  presentIdentity?: ConnectedAccountIdentityPresenter;
  serviceNamedBySurface?: boolean;
}>): Readonly<Record<string, QualifiedConnectedAccountTargetPresentation>> {
  if (input.targets.length === 0) return {};
  const index = createIndexedTargetPresentationContext(input.accounts, input.groups);
  const result: Record<string, QualifiedConnectedAccountTargetPresentation> = {};
  for (const item of input.targets) {
    result[item.key] = presentQualifiedConnectedAccountTargetWithIndex({
      target: item.target,
      serviceTitle: item.serviceTitle,
      accounts: input.accounts,
      groups: input.groups,
      labelsByKey: input.labelsByKey,
      sourceNegotiation: input.sourceNegotiation,
      presentIdentity: input.presentIdentity,
      serviceNamedBySurface: input.serviceNamedBySurface,
    }, index);
  }
  return result;
}

/**
 * Present a Team resource purpose default (lane 10 child 09 §10.4): the
 * resource name, its Team and delivery mode, all from the viewer's entitled
 * Team catalog. A resource the catalog no longer offers presents as
 * unavailable; no source Account or Pool fact is ever shown.
 */
export function presentConnectedAccountPurposeTeamResource(input: Readonly<{
  teamResource: Readonly<{
    teamId: string | null;
    selection: Readonly<{ resourceId: string; deliveryMode: TeamCredentialRouteV1 }>;
  }>;
  teamResources: readonly TeamCredentialResourceCatalogEntryV1[];
  teamResourceDisplayNames?: Readonly<Record<string, string | null>>;
  teamNameById?: Readonly<Record<string, string>>;
  serviceTitle: string | null | undefined;
}>): QualifiedConnectedAccountTargetPresentation {
  const serviceTitle = nonEmptyText(input.serviceTitle)
    ?? t('connectedServices.fallbackName');
  const resource = input.teamResources.find((candidate) => (
    candidate.id === input.teamResource.selection.resourceId && candidate.teamId === input.teamResource.teamId
  ));
  if (!resource) {
    return createPresentation({
      serviceTitle,
      primaryLabel: t('common.unavailable'),
      secondaryParts: [],
    });
  }
  return createPresentation({
    serviceTitle,
    primaryLabel: nonEmptyText(input.teamResourceDisplayNames?.[resource.id]) ?? serviceTitle,
    secondaryParts: [
      resource.teamId === null ? resourceSharerLabel(resource) : nonEmptyText(input.teamNameById?.[resource.teamId]),
      deliveryModeLabel(input.teamResource.selection.deliveryMode),
      serviceTitle,
    ],
  });
}
