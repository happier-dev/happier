export class AccountEncryptionMaterialUnavailableError extends Error {
    readonly code = 'encryption-material-unavailable';

    constructor(message = 'Account encryption material is unavailable for token-only credentials') {
        super(message);
        this.name = 'AccountEncryptionMaterialUnavailableError';
    }
}

/** This sign-in has no key for the encrypted Account that owns it. */
export class AccountRecoverySignInRequiredError extends Error {
    readonly code = 'account_recovery_sign_in_required' as const;

    constructor() {
        super('Account encryption requires signing in again with recovery access');
        this.name = 'AccountRecoverySignInRequiredError';
    }
}
