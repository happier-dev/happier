import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { SAVED_SECRET_VAULT_READ_PHASE_V1 } from '@happier-dev/protocol/plugins/contributions/secretSources';

import { storage } from '@/sync/domains/state/storageStore';
import { readProviderCatalogConnection } from '@/sync/store/settings/providerCatalogSnapshot';
import { t } from '@/text';

/** A shared connection as the start that uses it knows it; `sharedBy` is null when nobody can be named. */
export type SharedConnectionName = Readonly<{
    connectionName: string;
    sharedBy: string | null;
    /** The chosen model runs through the computer of the person who shares it. */
    brokered?: boolean;
}>;

/** A start whose shared connection's key can't be read right now. The command line's words are `describeUnreadableConnectionKeyV1`. */
export function describeSharedUnreadableKey({ connectionName, sharedBy }: SharedConnectionName): string {
    const owner = sharedBy?.trim();
    return owner ? t('settingsProviders.errors.keyUnreadableSharedNamed', { connection: connectionName, owner })
        : t('settingsProviders.errors.keyUnreadableShared', { connection: connectionName });
}

/** The same for the person's own connection; null for any other refusal, or a connection this device cannot name. */
export function describeOwnUnreadableKey(error: ProviderErrorV1): string | null {
    // A linked vault says its own reason.
    if (error.code !== 'provider_secret_unavailable' || !error.connectionId
        || error.failureCause?.phase === SAVED_SECRET_VAULT_READ_PHASE_V1) return null;
    const connection = readProviderCatalogConnection(storage.getState().settingsScope, error.connectionId)?.displayName.trim();
    return connection ? t('settingsProviders.errors.keyUnreadableOwn', { connection }) : null;
}
