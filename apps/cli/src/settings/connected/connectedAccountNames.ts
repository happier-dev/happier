import { connectedEntitySubjectKeyV1, projectConnectedPresentationLabelsV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import {
  presentConversationConnectedAccountNames,
  presentConversationConnectedAccountPoolName,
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

export { readConversationConnectedAccountLabel } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';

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
export async function loadConnectedAccountLabels(input: Parameters<typeof createCliConnectedMetadataStore>[0] & { readOnly?: true }): Promise<ConnectedAccountLabels> {
  try {
    const { presentation } = input.operationContext
      ? await (async () => {
        const store = (await import('./connectedMetadataStore')).createCliConnectedMetadataStore(input);
        return input.readOnly ? store.readAdmittedCatalog() : store.readCatalog();
      })()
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
  return presentConversationConnectedAccountPoolName({
    userLabel: labelsByKey?.[connectedEntitySubjectKeyV1({ kind: 'group', ...group.ref })],
    displayName: group.displayName,
    groupId: group.ref.groupId,
  });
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
    return presentConversationConnectedAccountNames(entries);
  }
  return input.labelsByKey ? presentConnectedAccountNamesV1(entries, WORDS)
    : new Map(entries.map(entry => [entry.key, presentConnectedAccountNameV1(entry, WORDS)]));
}
