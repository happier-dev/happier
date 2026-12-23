/** The columns `isAccountPqUnenrolledRow` decides from; a projection that uses it selects these. */
export const accountPqUnenrolledFields = {
    pqSigningPublicKey: true, xWingContentPublicKey: true,
    pqEnrollmentIncumbentSignature: true, pqEnrollmentPossessionSignature: true,
    pqEnrollmentPredecessorInstallations: true, pqRecoveryRotationProofV1: true,
} as const;

/**
 * The Account has recorded no PQ enrollment at all, so no other Account can seal a resource key to it
 * yet. A column the caller did not select (`undefined`) is unknown, never unenrolled.
 */
export function isAccountPqUnenrolledRow(account: Readonly<Partial<Record<keyof typeof accountPqUnenrolledFields, unknown>>>): boolean {
    return (Object.keys(accountPqUnenrolledFields) as (keyof typeof accountPqUnenrolledFields)[])
        .every(key => account[key] === null);
}
