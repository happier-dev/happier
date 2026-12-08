import type { AccountEncryptionCurrentnessErrorResponse } from '@happier-dev/protocol/account/encryptionMode';

import { HappyError } from '@/utils/errors/errors';

/**
 * Readiness on a rejected currentness read is not authority to migrate Account data.
 * Kept free of the reader's runtime imports so the Account-storage classifier can recognise it.
 */
export class AccountEncryptionCurrentnessReadinessError extends HappyError {
    readonly recipientEnvelopeReadiness: AccountEncryptionCurrentnessErrorResponse['recipientEnvelopeReadiness'];

    constructor(readiness: AccountEncryptionCurrentnessErrorResponse['recipientEnvelopeReadiness']) {
        super('Account encryption currentness requires recovery', false, {
            status: 400,
            kind: 'config',
            code: 'account-encryption-currentness-unavailable',
        });
        Object.setPrototypeOf(this, AccountEncryptionCurrentnessReadinessError.prototype);
        this.recipientEnvelopeReadiness = readiness;
    }
}
