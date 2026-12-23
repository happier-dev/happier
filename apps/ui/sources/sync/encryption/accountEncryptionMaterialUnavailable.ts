export class AccountEncryptionMaterialUnavailableError extends Error {
    readonly code = 'encryption-material-unavailable';

    constructor(message = 'Account encryption material is unavailable for token-only credentials') {
        super(message);
        this.name = 'AccountEncryptionMaterialUnavailableError';
    }
}

/** Another tab added the Account's first key and this one is still on its earlier sign-in, to keep unsaved text. */
export class AccountKeyAddedInAnotherTabError extends Error {
    readonly code = 'account_key_added_in_another_tab' as const;

    constructor() {
        super('Another tab turned on Account encryption and this tab has not loaded its key');
        this.name = 'AccountKeyAddedInAnotherTabError';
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
