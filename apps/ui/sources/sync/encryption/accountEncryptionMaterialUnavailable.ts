export class AccountEncryptionMaterialUnavailableError extends Error {
    readonly code = 'encryption-material-unavailable';

    constructor(message = 'Account encryption material is unavailable for token-only credentials') {
        super(message);
        this.name = 'AccountEncryptionMaterialUnavailableError';
    }
}
