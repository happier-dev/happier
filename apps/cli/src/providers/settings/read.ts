export { createProviderCatalogAdmissionError } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { ProviderSettingsReadResultV1 } from '@happier-dev/protocol';
import { createProviderCatalogAdmissionError, readSelectedProviderConnectionCatalogV1, type SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { ProviderConnectionsCatalogSnapshotV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { composeProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

export type { ProviderSettingsReadResultV1 } from '@happier-dev/protocol';

/** Adapt the selected connection, with the keys sent for it, to the Provider resolver. It never replaces Account Settings. */
export function readProviderProjectionSnapshot(
  operation: SavedSecretOperationContextV1,
): ActiveAccountSettingsSnapshot | null {
  const selected = operation.selectedProviderConnection;
  if (!selected) return operation.readSnapshot();
  return projectSelectedProviderSnapshot(selected, {
    ownerAccountId: readAccountIdFromToken(operation.credentials.token) ?? '',
    scopeKey: runWithServerHttpBaseUrl(operation.serverHttpBaseUrl,
      () => resolveAccountSettingsScopeKey(operation.credentials)),
    withoutAccountSignIn: operation.accountMaterialWithheld === true,
  });
}

/** One selected connection as the only Account state its operation or Session can read. */
export function projectSelectedProviderSnapshot(selected: SelectedProviderConnectionV1,
  { scopeKey, ownerAccountId, withoutAccountSignIn }: Readonly<{ scopeKey: string; ownerAccountId: string; withoutAccountSignIn: boolean }>): ActiveAccountSettingsSnapshot {
  return {
    source: 'none',
    scopeKey,
    settings: accountSettingsParse({}),
    settingsVersion: 0,
    loadedAtMs: 0,
    settingsSecretsReadKeys: [],
    providerConnectionsCatalog: readSelectedProviderConnectionCatalogV1(selected),
    // A connection comes with the consent for all Machines only on its person's own one.
    ...(selected.catalog.accountGrants.length > 0 ? {} : { requiresMachineGrant: withoutAccountSignIn ? 'without_account_sign_in' as const : true as const }),
    ...(selected.credentials ? {
      savedSecretCatalogState: 'ready' as const,
      savedSecretResources: selected.credentials.flatMap(({ ref, value }) => {
        const parsed = parseSavedSecretRefV1(ref);
        if (parsed.kind !== 'shared_resource') return [];
        const { resourceId } = parsed;
        return [{ resourceId, ownerAccountId, displayName: null, kind: 'apiKey' as const, encryptionMode: 'plain' as const,
          revision: 1, materialStatus: 'ready' as const, suppliedWithRequest: true as const,
          storedContent: { t: 'plain' as const, v: { v: 1 as const, name: resourceId, kind: 'apiKey' as const, value } } }];
      }),
    } : {}),
  };
}

/** The admitted catalog is the only Provider authority; preferences retain default intent. */
export function readProviderSettingsForCli(
  snapshot: Pick<ActiveAccountSettingsSnapshot, 'settings' | 'providerConnectionsCatalog' | 'rawSettings'>,
  options?: Readonly<{ purpose: 'display' }>,
): ProviderSettingsReadResultV1 {
  const catalog = snapshot.providerConnectionsCatalog;
  if (!catalog || catalog.status !== 'ready' && !(catalog.status === 'partial' && options?.purpose === 'display')) {
    throw Object.assign(new Error('Provider catalog authority is unavailable'), createProviderCatalogAdmissionError(catalog));
  }
  return {
    settings: composeProviderSettingsV1(catalog.catalog, snapshot.settings.providerDefaultModelSelectionsByAgentTargetKeyV1),
    diagnostics: catalog.status === 'partial' ? catalog.diagnostics : [],
  };
}
