import * as React from 'react';

import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import {
  useProjectedConnectedServicesRegistry,
  useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import {
  selectConnectedMetadataLabels,
  useConnectedMetadataCatalog,
} from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { presentQualifiedConnectedAccountTarget } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useProfile } from '@/sync/store/hooks';
import { t } from '@/text';

const NO_GROUPS = Object.freeze([]);
const NO_ACCOUNTS: readonly QualifiedConnectedAccountProfileV4[] = Object.freeze([]);

/**
 * One connected account's name as its purpose picker shows it (the person's own label, else the provider's name, under
 * the device's identity privacy), so a surface that names the account outside the picker (Deploy an app's Where footer)
 * names it the same way (DESIGN-REVIEW-WIZARD-1130 D4: one account, one name).
 */
export function useConnectedAccountTargetLabel(
  account: QualifiedConnectedAccountProfileV4 | null,
): string | null {
  const accounts = React.useMemo(() => (account ? [account] : NO_ACCOUNTS), [account]);
  return useConnectedAccountTargetLabels(accounts)[0] ?? null;
}

/** Several connected accounts' names, each as its purpose picker names it (Deploy an app's Where rows). */
export function useConnectedAccountTargetLabels(
  accounts: readonly (QualifiedConnectedAccountProfileV4 | null)[],
  context?: Readonly<{ scope: ServerAccountScope | null; accounts: readonly QualifiedConnectedAccountProfileV4[] }>,
): readonly (string | null)[] {
  const registry = useProjectedConnectedServicesRegistry();
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const labelsByKey = useConnectedMetadataCatalog(
    context?.scope,
    selectConnectedMetadataLabels,
    { enabled: accounts.some((account) => account !== null) },
  );
  const { present } = useConnectedAccountIdentityPrivacy();
  // An account without a name is numbered among all of the Account's accounts for its service.
  const focusedAccounts = useProfile((profile) => context ? NO_ACCOUNTS : profile.connectedAccountsV4 ?? NO_ACCOUNTS,
    context ? [] : ['connectedAccountsV4']);
  const listed = context?.accounts ?? focusedAccounts;
  return React.useMemo(() => accounts.map((account) => {
    if (!account) return null;
    const serviceTitle = resolveQualifiedConnectedServiceRegistryDisplayName(
      registry,
      account.ref.service,
      t,
      localizePluginText,
    );
    return presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: account.ref },
      accounts: [...listed, account],
      groups: NO_GROUPS,
      labelsByKey,
      serviceTitle,
      presentIdentity: present,
    }).primaryLabel;
  }), [accounts, listed, registry, localizePluginText, labelsByKey, present]);
}
