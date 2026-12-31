export type AccountEncryptionMigrationItem = Readonly<{
    kind: 'automation' | 'artifact' | 'prompt' | 'workflow' | 'document' | 'savedSecret' | 'connectedAccount';
    title?: string;
}>;

export class AccountEncryptionMigrationItemReadError extends Error {
    constructor(readonly item: AccountEncryptionMigrationItem, cause?: unknown) {
        super('Account encryption migration item could not be opened', { cause });
        this.name = 'AccountEncryptionMigrationItemReadError';
    }
}
