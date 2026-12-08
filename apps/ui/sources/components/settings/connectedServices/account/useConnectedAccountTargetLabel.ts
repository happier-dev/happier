import * as React from 'react';

import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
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
import { t } from '@/text';

const NO_GROUPS = Object.freeze([]);

/**
 * One connected account's name as its purpose picker shows it (the person's own label, else the provider's name, under
 * the device's identity privacy), so a surface that names the account outside the picker (Deploy an app's Where footer)
 * names it the same way (DESIGN-REVIEW-WIZARD-1130 D4: one account, one name).
 */
export function useConnectedAccountTargetLabel(
  account: QualifiedConnectedAccountProfileV4 | null,
): string | null {
  const registry = useProjectedConnectedServicesRegistry();
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const labelsByKey = useConnectedMetadataCatalog(
    undefined,
    selectConnectedMetadataLabels,
    { enabled: account !== null },
  );
  const { present } = useConnectedAccountIdentityPrivacy();
  const ref: QualifiedConnectedAccountRef | null = account?.ref ?? null;
  return React.useMemo(() => {
    if (!account || !ref) return null;
    const serviceTitle = resolveQualifiedConnectedServiceRegistryDisplayName(
      registry,
      ref.service,
      t,
      localizePluginText,
    );
    return presentQualifiedConnectedAccountTarget({
      target: { kind: 'account', account: ref },
      accounts: [account],
      groups: NO_GROUPS,
      labelsByKey,
      serviceTitle,
      presentIdentity: present,
    }).primaryLabel;
  }, [account, ref, registry, localizePluginText, labelsByKey, present]);
}
