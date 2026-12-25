import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { describeUnreadableConnectionKeyV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { SAVED_SECRET_VAULT_READ_PHASE_V1 } from '@happier-dev/protocol/plugins/contributions/secretSources';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

/** Names the person's own connection whose key could not be read; undefined when this process does not know its name. */
export function describeOwnUnreadableKey(refusal: ProviderErrorV1): string | undefined {
  // A linked vault says its own reason.
  if (refusal.code !== 'provider_secret_unavailable' || refusal.failureCause?.phase === SAVED_SECRET_VAULT_READ_PHASE_V1) return undefined;
  const catalog = getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog;
  const name = catalog?.status === 'ready'
    ? catalog.catalog.connections.find(({ id }) => id === refusal.connectionId)?.displayName : undefined;
  return name?.trim() ? describeUnreadableConnectionKeyV1({ name }) : undefined;
}
