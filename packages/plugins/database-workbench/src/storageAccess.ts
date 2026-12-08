export const DATABASE_ACCOUNT_STORAGE_ACCESS_ID = 'database-account-storage';

export const databaseAccountStorageAccess = {
    required: [{ id: DATABASE_ACCOUNT_STORAGE_ACCESS_ID, capability: 'storage.account',
        reason: 'Read and keep database connections and saved query revisions with the admitted Account.', scope: { enabled: true },
    }],
} as const;
