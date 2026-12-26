import { sha256 } from '@noble/hashes/sha2.js';
import {
    createAccountRecoveryRotationPossessionSigningInputV1,
    verifyAccountRecoveryRotationBindingV1,
} from '../auth/accountRecoveryRotation.js';
import {
    createAccountPqEnrollmentSigningInput,
    verifyAccountPqEnrollmentV1,
    type AccountPqEnrollmentBindingV1,
    type AccountPqEnrollmentV1,
} from './accountPqEnrollment.js';

import {
    AccountPqCurrentBindingProofSchema,
    type AccountPqCurrentBinding,
    type AccountPqCurrentBindingProof,
} from './accountPqCurrentBindingSchema.js';

export * from './accountPqCurrentBindingSchema.js';

/** The immutable predecessor cohort applies only to original enrollment. */
export function isInitialAccountPqBindingProof(proof: AccountPqCurrentBindingProof): proof is AccountPqEnrollmentV1 {
    return proof.binding.v === 1;
}

export function createAccountPqCurrentBindingSigningInput(binding: AccountPqCurrentBinding): Uint8Array {
    return binding.v === 1
        ? createAccountPqEnrollmentSigningInput(binding)
        : createAccountRecoveryRotationPossessionSigningInputV1(binding);
}

/** What a restricted sign-in answer pins: the Account keys its computer accepts from Home. */
export function computeAccountPqBindingDigest(binding: AccountPqCurrentBinding): Uint8Array {
    return sha256(createAccountPqCurrentBindingSigningInput(binding));
}

/** Verify the current proof at the already admitted Home, Account and stable locator. */
export async function verifyAccountPqCurrentBinding(
    input: unknown,
    expected: Readonly<Pick<AccountPqEnrollmentBindingV1, 'homeId' | 'accountId' | 'ed25519Pk'>>,
): Promise<AccountPqCurrentBindingProof | null> {
    const current = AccountPqCurrentBindingProofSchema.safeParse(input);
    if (!current.success) return null;
    return current.data.binding.v === 1
        ? verifyAccountPqEnrollmentV1(current.data, expected)
        : verifyAccountRecoveryRotationBindingV1(current.data, expected);
}
