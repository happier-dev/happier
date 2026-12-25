import { databaseRequestDataActions } from './accountRequestData.js';
import { databaseAccountStorageAccess } from './storageAccess.js';

/** The part of the plugin that the App runs in the person's Account, without a computer. */
export const DATABASE_ACCOUNT_DEFINITION = {
    id: 'happier.database',
    version: '0.0.0',
    displayName: { key: 'plugins.database.connect.defaultName', fallback: 'Database' },
    hostAccess: databaseAccountStorageAccess,
    actions: databaseRequestDataActions,
} as const;
