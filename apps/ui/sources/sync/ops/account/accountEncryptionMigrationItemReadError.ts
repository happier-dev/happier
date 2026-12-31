export type AccountEncryptionMigrationItem = Readonly<{
    kind: 'automation' | 'artifact' | 'prompt' | 'workflow' | 'document' | 'savedSecret' | 'connectedAccount'
        | 'discussion' | 'reviewComment' | 'workflowRun' | 'task' | 'sessionFolder' | 'sessionTag'
        | 'machinePreset' | 'machinePool' | 'apiToken';
    title?: string;
}>;

/** Only for content that stays closed with every key at hand. A failed or refused request keeps its own error. */
export class AccountEncryptionMigrationItemReadError extends Error {
    constructor(readonly item: AccountEncryptionMigrationItem, cause?: unknown) {
        super('Account encryption migration item could not be opened', { cause });
        this.name = 'AccountEncryptionMigrationItemReadError';
    }
}
