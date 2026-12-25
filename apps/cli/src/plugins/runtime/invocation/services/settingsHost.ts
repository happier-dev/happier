import type { PluginSettingsContributionV2 } from '@happier-dev/protocol';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import type { PluginStorePaths } from '@/plugins/store/paths';
import { createRequesterSettingsUnavailableError } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountPluginSettingsRecordStorage } from '../../context/accountPluginSettingsRecordStorage';
import { createPluginStorageOwner } from '../../context/storage';
import { createStablePluginEventsBroker, type StablePluginEventsBroker } from './events';
import {
    createAccountSettingsBackedSettingsRecordStore,
    createPluginStorageBackedSettingsRecordStore,
    createRoutedPluginSettingsRecordStore,
    createStablePluginSettingsHost,
    type PluginAccountSettingsRecordAdapter,
} from './settings';
import type { PluginInvocationServicesSeed } from './types';

/** Another person's own Account Settings; a refusal where this computer can't read them. */
function readRequesterSettingsAdapter(seed: PluginInvocationServicesSeed, installedAccountId: string | undefined): PluginAccountSettingsRecordAdapter | null {
    const requester = seed.requesterAccount;
    if (seed.requesterSavedSecretCustodyWithheld || requester?.settingsWithheld) {
        return { bindOperation: async () => { throw createRequesterSettingsUnavailableError('requester_account_settings'); } };
    }
    if (!requester || readAccountIdFromToken(requester.credentials.token) === installedAccountId) return null;
    return createRequesterPluginSettingsSource({ signal: seed.signal, isCurrent: () => requester.isCurrent(seed.signal),
        bootstrap: { credentials: requester.credentials, serverHttpBaseUrl: requester.serverHttpBaseUrl, savedSecretOperationContext: requester } }).recordAdapter;
}

/** One Settings composition for ordinary and operation-specific declarations. */
export function createProductionPluginSettingsHostFactory(params: Readonly<{
    accountScoped: boolean;
    accountSettingsRecordAdapter?: PluginAccountSettingsRecordAdapter;
    /** The Account this daemon runs as; its own work keeps its own record owner. */
    installedAccountId?: string;
    storagePaths?: PluginStorePaths;
    broker: StablePluginEventsBroker;
    onPluginSettingsUnavailable?(input: Readonly<{ pluginId: string; error: unknown }>): void;
}>) {
    // A scoped invocation may use only its captured producer. Ordinary daemon
    // invocations retain the active-Account persistence owner.
    const accountSettingsRecordAdapter = params.accountSettingsRecordAdapter
        ?? (params.accountScoped ? null : createAccountPluginSettingsRecordStorage());
    const { storagePaths } = params;
    return (declarations: readonly Readonly<{
        pluginId: string;
        contribution: PluginSettingsContributionV2;
    }>[]) => createStablePluginSettingsHost({
        declarations: declarations.filter(entry => accountSettingsRecordAdapter !== null || entry.contribution.scope !== 'account'),
        ...(params.onPluginSettingsUnavailable ? { onPluginSettingsUnavailable: params.onPluginSettingsUnavailable } : {}),
        recordStore: createRoutedPluginSettingsRecordStore([
            ...(storagePaths ? [createPluginStorageBackedSettingsRecordStore({
                storageForPlugin(pluginId) {
                    return createPluginStorageOwner({ pluginId, paths: storagePaths }).daemon;
                },
            })] : []),
            ...(accountSettingsRecordAdapter ? [createAccountSettingsBackedSettingsRecordStore(accountSettingsRecordAdapter)] : []),
        ]),
        broker: params.broker,
        resolveRequesterOwner(seed) {
            const adapter = readRequesterSettingsAdapter(seed, params.installedAccountId);
            // Their values are not announced to the executing Account's plugins, nor the other way round.
            return adapter && { recordStore: createAccountSettingsBackedSettingsRecordStore(adapter), broker: createStablePluginEventsBroker() };
        },
    });
}
