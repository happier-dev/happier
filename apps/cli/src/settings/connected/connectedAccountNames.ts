import { connectedEntitySubjectKeyV1, projectConnectedPresentationLabelsV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import {
  abbreviateConnectedAccountId,
  humanizeConnectedServiceIdentity,
  presentConnectedAccountNamesV1,
  presentConnectedAccountNameV1,
  resolveQualifiedConnectedAccountLabel,
  type ConnectedAccountNamePresentation,
  type ConnectedAccountNameWordsV1,
} from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import type { AccountProfileResponse } from '@happier-dev/protocol';

import type { createCliConnectedMetadataStore } from './connectedMetadataStore';

/** The person's own account names by subject key; `null` when they could not be read. */
export type ConnectedAccountLabels = Readonly<Record<string, string>> | null;

const WORDS: ConnectedAccountNameWordsV1 = {
  account: service => `${service} account`,
  numbered: (service, number) => `${service} account ${number}`,
};

/**
 * One read of the person's own names: a requester's through its own context, else the installed Account's. Names only
 * help reading, so a failed read is `null` and never fails the question that asked.
 */
export async function loadConnectedAccountLabels(input: Parameters<typeof createCliConnectedMetadataStore>[0]): Promise<ConnectedAccountLabels> {
  try {
    const { presentation } = input.operationContext
      ? await (await import('./connectedMetadataStore')).createCliConnectedMetadataStore(input).readCatalog()
      : await (await import('./hydrateConnectedMetadataCatalog')).refreshActiveConnectedMetadataCatalog(input);
    return presentation.status === 'ready' || presentation.status === 'partial' ? projectConnectedPresentationLabelsV1(presentation) : null;
  } catch {
    return null;
  }
}

export function nameConnectedAccountPool(
  group: AccountProfileResponse['connectedAccountGroupsV4'][number],
  labelsByKey: ConnectedAccountLabels,
): string | null {
  return readConversationConnectedAccountLabel(labelsByKey?.[connectedEntitySubjectKeyV1({ kind: 'group', ...group.ref })])
    ?? readConversationConnectedAccountLabel(group.displayName)
    ?? readConversationConnectedAccountLabel(group.ref.groupId);
}

export function readConversationConnectedAccountLabel(value: string | null | undefined): string | null {
  const label = value?.trim();
  return label && !/[^\s@]+@[^\s@]+/u.test(label) ? label : null;
}

/**
 * The names the App shows, keyed by `connectedEntitySubjectKeyV1`. Pass every account of a service, signed-out ones
 * included: a number is the account's place among the unnamed ones. Without the own names that place is unknown, so
 * the accounts stay without a number instead of getting another account's.
 */
export function nameConnectedAccounts(input: Readonly<{
  accounts: readonly QualifiedConnectedAccountProfileV4[];
  audience?: 'conversation';
  labelsByKey: ConnectedAccountLabels;
  resolveServiceTitle: (service: PluginContributionIdentityV1) => string | undefined;
}>): ReadonlyMap<string, ConnectedAccountNamePresentation> {
  const entries = input.accounts.map(({ ref, displayName, providerIdentity }) => ({
    key: connectedEntitySubjectKeyV1({ kind: 'account', account: ref }),
    serviceTitle: input.resolveServiceTitle(ref.service) || humanizeConnectedServiceIdentity(ref.service.localId),
    userLabel: input.labelsByKey ? resolveQualifiedConnectedAccountLabel({
      labelsByKey: input.labelsByKey, service: ref.service, accountId: ref.accountId,
    }) : null,
    providerDisplayName: displayName,
    email: providerIdentity?.email,
    providerAccountId: providerIdentity?.accountId,
    accountId: ref.accountId,
  }));
  if (input.audience === 'conversation') {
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
  return input.labelsByKey ? presentConnectedAccountNamesV1(entries, WORDS)
    : new Map(entries.map(entry => [entry.key, presentConnectedAccountNameV1(entry, WORDS)]));
}
