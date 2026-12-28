import type { AccountEncryptionMigratePluginRecords } from '@happier-dev/protocol/account/encryptionMigrate';

import type { Tx } from '@/storage/inTx';

import {
    buildPluginAccountStoragePhysicalKey,
    buildPluginDeclarativeSettingsPhysicalKey,
    classifyAccountScopedKvKey,
    PLUGIN_ACCOUNT_STORAGE_KEY_PREFIX,
    PLUGIN_DECLARATIVE_SETTINGS_KEY_PREFIX,
} from './accountScopedKv';
import { markPluginAccountStorageChanged, pluginAccountStorageDomain } from './pluginAccountStorage';
import { markPluginDeclarativeSettingsChanged, pluginDeclarativeSettingsDomain } from './pluginDeclarativeSettingsStorage';
import {
    listReservedAccountScopedKvRowsInTx,
    matchReservedAccountScopedKvRowsAccountMigrationPostStateInTx,
    migrateReservedAccountScopedKvRowsForAccountModeInTx,
    type ReservedAccountScopedKvRowDomain,
} from './reservedAccountScopedKvRow';

function settingsPluginId(physicalKey: string): string | null {
    const key = classifyAccountScopedKvKey(physicalKey);
    return key.kind === 'pluginDeclarativeSettings' ? key.pluginId : null;
}

function storagePluginId(physicalKey: string): string | null {
    const key = classifyAccountScopedKvKey(physicalKey);
    return key.kind === 'pluginAccountStorage' ? key.pluginId : null;
}

async function readPluginRows<TEnvelope>(
    tx: Tx,
    accountId: string,
    physicalPrefix: string,
    domain: ReservedAccountScopedKvRowDomain<TEnvelope>,
    readPluginId: (physicalKey: string) => string | null,
) {
    const inventory = await listReservedAccountScopedKvRowsInTx(tx, { accountId, physicalPrefix, domain });
    if (inventory.status !== 'listed' || !inventory.complete) return null;
    const items: { pluginId: string; revision: number; envelope: TEnvelope }[] = [];
    for (const { physicalKey, revision, envelope } of inventory.rows) {
        const pluginId = readPluginId(physicalKey);
        if (pluginId === null) return null;
        if (envelope !== null) items.push({ pluginId, revision, envelope });
    }
    return items;
}

export async function readPluginAccountEncryptionMigrationInventoryInTx(
    tx: Tx,
    accountId: string,
): Promise<AccountEncryptionMigratePluginRecords | null> {
    const settings = await readPluginRows(tx, accountId, PLUGIN_DECLARATIVE_SETTINGS_KEY_PREFIX, pluginDeclarativeSettingsDomain, settingsPluginId);
    if (!settings) return null;
    const storage = await readPluginRows(tx, accountId, PLUGIN_ACCOUNT_STORAGE_KEY_PREFIX, pluginAccountStorageDomain, storagePluginId);
    return storage ? { settings, storage } : null;
}

type PluginMigrationInput = Readonly<{
    accountId: string;
    toMode: 'plain' | 'e2ee';
    records?: AccountEncryptionMigratePluginRecords;
}>;

function settingsMigration({ accountId, toMode, records }: PluginMigrationInput) {
    return {
        accountId,
        toMode,
        physicalPrefix: PLUGIN_DECLARATIVE_SETTINGS_KEY_PREFIX,
        domain: pluginDeclarativeSettingsDomain,
        items: (records?.settings ?? []).map(({ pluginId, ...row }) => ({
            ...row,
            physicalKey: buildPluginDeclarativeSettingsPhysicalKey(pluginId),
        })),
        isPhysicalKey: (key: string) => settingsPluginId(key) !== null,
        markChanged: ({ tx, physicalKey, revision }: { tx: Tx; physicalKey: string; revision: number }) =>
            markPluginDeclarativeSettingsChanged(tx, accountId, settingsPluginId(physicalKey)!, revision),
    };
}

function storageMigration({ accountId, toMode, records }: PluginMigrationInput) {
    return {
        accountId,
        toMode,
        physicalPrefix: PLUGIN_ACCOUNT_STORAGE_KEY_PREFIX,
        domain: pluginAccountStorageDomain,
        items: (records?.storage ?? []).map(({ pluginId, ...row }) => ({
            ...row,
            physicalKey: buildPluginAccountStoragePhysicalKey(pluginId),
        })),
        isPhysicalKey: (key: string) => storagePluginId(key) !== null,
        markChanged: ({ tx, physicalKey }: { tx: Tx; physicalKey: string }) =>
            markPluginAccountStorageChanged(tx, accountId, storagePluginId(physicalKey)!),
    };
}

export async function migratePluginAccountRecordsForAccountModeInTx(tx: Tx, input: PluginMigrationInput) {
    const settings = await migrateReservedAccountScopedKvRowsForAccountModeInTx(tx, settingsMigration(input));
    if (settings.status !== 'applied') return settings.status;
    const storage = await migrateReservedAccountScopedKvRowsForAccountModeInTx(tx, storageMigration(input));
    return storage.status;
}

export async function matchPluginAccountRecordsAccountMigrationPostStateInTx(tx: Tx, input: PluginMigrationInput) {
    const settings = await matchReservedAccountScopedKvRowsAccountMigrationPostStateInTx(tx, settingsMigration(input));
    if (settings.status !== 'matched') return false;
    const storage = await matchReservedAccountScopedKvRowsAccountMigrationPostStateInTx(tx, storageMigration(input));
    return storage.status === 'matched';
}
