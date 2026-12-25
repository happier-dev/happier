import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import type { ConnectedServiceCredentialKind } from '@happier-dev/protocol/connect/connectedServiceCredentialKind';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';

import type { ResolveManagedProviderPurposeBindingIntentSelection } from '@/providers/modelManagement/connectedAccountCatalog';

/**
 * The account a person picked as their model source, before their Session exists. It answers from the pick alone;
 * the account itself arrives as that Session's grant, and nothing of this Machine's Accounts is read.
 */
export function createSuppliedConnectedAccountSelection(input: Readonly<{
  connectedServices: ConnectedServiceBindingsV2 | null | undefined;
  credentialKind?: ConnectedServiceCredentialKind;
}>): ResolveManagedProviderPurposeBindingIntentSelection {
  return async ({ purpose, target }) => {
    const picked = target.kind === 'account'
      && input.connectedServices?.bindingsByServiceId[buildQualifiedPluginContributionKey(target.account.service)];
    if (target.kind !== 'account' || !picked || picked.source !== 'connected' || picked.selection !== 'profile'
      || picked.profileId !== target.account.accountId) throw new Error('supplied_connected_account_not_picked');
    return { binding: { purpose, target }, isCurrent: async () => true,
      resolved: { displayName: target.account.accountId, account: target.account, credentialKind: input.credentialKind } };
  };
}
