import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';

export { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED };

/**
 * This device's own custody of Account E2EE material. Historical custody is
 * retained predecessor material (encrypted history on a plain Account), not
 * authority; only this device, never a Home, reclassifies active material.
 */
export type AccountE2eeCustody = 'active' | 'historical' | 'absent';

/** Locked and non-retryable until this device reclassifies its material. */
export class AccountModeDowngradeUnverifiedError extends Error {
    readonly code = ACCOUNT_MODE_DOWNGRADE_UNVERIFIED;
    readonly canTryAgain = false;
    readonly retryable = false;

    constructor(
        message = 'The Home reports this Account as unencrypted while this device holds its active encryption keys',
        readonly details?: Readonly<{ resourceKind: 'session' }>,
    ) {
        super(message);
        this.name = 'AccountModeDowngradeUnverifiedError';
    }
}

export function isAccountModeDowngradeUnverifiedError(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error
        && error.code === ACCOUNT_MODE_DOWNGRADE_UNVERIFIED;
}

/**
 * The one Account mode admission decision for every Home-reported mode. An
 * E2EE→plain transition carries no proof another device can verify, so a
 * reported `plain` is admitted only when this device's Account E2EE material
 * is historical or absent; never write plaintext on a Home's word alone.
 */
export function admitReportedAccountMode<Mode extends 'plain' | 'e2ee'>(input: Readonly<{
    reported: Mode;
    custody: AccountE2eeCustody;
}>): Mode {
    if (input.reported === 'plain' && input.custody === 'active') throw new AccountModeDowngradeUnverifiedError();
    return input.reported;
}

/** An ordinary item owned by this Account follows the Account's active encryption custody. */
export function admitOwnItemPlainMode(input: Readonly<{
    own: boolean;
    custody: AccountE2eeCustody;
}>): void {
    if (input.own) admitReportedAccountMode({ reported: 'plain', custody: input.custody });
}

/**
 * Persisted Session mode never transitions. A Home-reported `plain` is refused
 * when this device has admitted the Session as E2EE, or when the row itself
 * carries an E2EE data-key envelope or an authenticated owner record with
 * a key digest. A plain owner envelope is never evidence for this decision.
 */
export function admitReportedSessionMode<Mode extends 'plain' | 'e2ee'>(input: Readonly<{
    reported: Mode;
    dataEncryptionKey: unknown;
    admittedE2ee: boolean;
    /** Metadata opened from the sealed owner envelope for this exact Session. */
    openedOwnerRecord: Readonly<{
        sessionId: string;
        metadata: Pick<SessionOwnerMetadataV1, 'sessionId' | 'sessionKeyDigest'>;
    }> | null;
}>): Mode {
    const record = input.openedOwnerRecord;
    if (input.reported === 'plain' && (input.admittedE2ee
        || (typeof input.dataEncryptionKey === 'string' && input.dataEncryptionKey.length > 0)
        || (record && record.metadata.sessionKeyDigest !== undefined
            && (record.metadata.sessionId === undefined || record.metadata.sessionId === record.sessionId)))) {
        throw new AccountModeDowngradeUnverifiedError(
            'The Home reports this end-to-end encrypted Session as unencrypted', { resourceKind: 'session' },
        );
    }
    return input.reported;
}

/**
 * Own-Account Machine rows migrate with the Account, so a row the Home reports
 * plain carries a Home-reported Account mode and takes the same admission.
 * A foreign custodian's row keeps that custodian's resource mode.
 */
export function admitMachineRowPlainMode(input: Readonly<{
    access: unknown;
    viewerAccountId: string | undefined;
    custody: AccountE2eeCustody;
}>): void {
    if (input.access !== undefined && readMachineRowCustodianAccountId(input.access) !== input.viewerAccountId) return;
    admitReportedAccountMode({ reported: 'plain', custody: input.custody });
}

function readMachineRowCustodianAccountId(access: unknown): unknown {
    if (typeof access !== 'object' || access === null || !('custodian' in access)) return undefined;
    const custodian = access.custodian;
    return typeof custodian === 'object' && custodian !== null && 'accountId' in custodian ? custodian.accountId : undefined;
}
