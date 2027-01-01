import { isAccountClassicalSealRetired } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { computeContentPublicKeyFingerprint, matchesMachineInstallationIdentity, type VerifiedMachineInstallationIdentity } from "./installationProof";

/**
 * Approving an existing Machine again after the person replaced the Account's recovery key.
 *
 * The replacement deleted every sign-in and retired the content key the Machine row still names. An explicit
 * re-pair qualifies only when the same installation proves the key stored on the row, its installation binding
 * verified under the Account's current signing key, and it names the Account's current content key. Returns that
 * content-key fingerprint, which registration may then store over the retired one; returns null otherwise.
 */
export function readKeyReplacementRePairFingerprint(input: Readonly<{
    account: Readonly<{
        encryptionMode: string | null;
        pqRecoveryRotationProofV1: unknown;
        legacySignInsRevoked: boolean;
        xWingContentPublicKey: Uint8Array | null;
    }>;
    machine: Readonly<{ installationId: string | null; installationPublicKey: Uint8Array | null; installationMlDsa65PublicKey: Uint8Array | null }>;
    rePairInstallation: VerifiedMachineInstallationIdentity | undefined;
}>): string | null {
    const { account, machine, rePairInstallation: identity } = input;
    if (!identity?.installationBinding || !matchesMachineInstallationIdentity(machine, identity)) return null;
    if (!isAccountClassicalSealRetired(account) || !account.legacySignInsRevoked || !account.xWingContentPublicKey) return null;
    const current = computeContentPublicKeyFingerprint(account.xWingContentPublicKey);
    return identity.contentPublicKeyFingerprint === current ? current : null;
}

/**
 * Whether a re-pair may move past a sign-in the Machine row names but the Home no longer records. After Sign out
 * everywhere no such sign-in works any more. After a key replacement the re-pair must also be the one approved for it.
 */
export function canRePairPastEndedSignIn(
    account: Parameters<typeof readKeyReplacementRePairFingerprint>[0]['account'],
    keyReplacementRePairFingerprint: string | null,
): boolean {
    return account.legacySignInsRevoked && (!isAccountClassicalSealRetired(account) || keyReplacementRePairFingerprint !== null);
}
