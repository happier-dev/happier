export type AccountEncryptionMigrationItem = Readonly<{
    kind: 'automation' | 'artifact' | 'prompt' | 'workflow' | 'document' | 'savedSecret' | 'connectedAccount'
        | 'discussion' | 'reviewComment' | 'workflowRun' | 'task' | 'sessionFolder' | 'sessionTag'
        | 'machinePreset' | 'machinePool' | 'apiToken' | 'privateTrigger';
    title?: string;
}>;

/**
 * Content that stays closed with every key at hand, and a `privateTrigger` that opens but can't be kept without encryption.
 * A failed or refused request keeps its own error.
 */
export class AccountEncryptionMigrationItemReadError extends Error {
    constructor(readonly item: AccountEncryptionMigrationItem, cause?: unknown) {
        super('Account encryption migration item could not be opened', { cause });
        this.name = 'AccountEncryptionMigrationItemReadError';
    }
}
