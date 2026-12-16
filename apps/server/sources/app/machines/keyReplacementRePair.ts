import { isAccountClassicalSealRetired } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { computeContentPublicKeyFingerprint, matchesMachineInstallationIdentity, type VerifiedMachineInstallationIdentity } from "./installationProof";

/**
 * Approving an existing Machine again after the person replaced the Account's recovery key.
 *
 * The replacement deleted every sign-in and retired the content key the Machine row still names. An explicit
 * re-pair qualifies only when the same installation proves the key stored on the row, its installation binding
 * verified under the Account's current signing key, and it names the Account's current content key. Returns that
 * content-key fingerprint, which registration may then store over the retired one and which lets the re-pair pass
 * over the deleted sign-in; returns null otherwise, leaving both checks as strict as ordinary registration.
 */
export function readKeyReplacementRePairFingerprint(input: Readonly<{
    account: Readonly<{
        encryptionMode: string | null;
        pqRecoveryRotationProofV1: unknown;
        legacySignInsRevoked: boolean;
        xWingContentPublicKey: Uint8Array | null;
    }>;
    machine: Readonly<{ installationId: string | null; installationPublicKey: Uint8Array | null }>;
    rePairInstallation: VerifiedMachineInstallationIdentity | undefined;
}>): string | null {
    const { account, machine, rePairInstallation: identity } = input;
    if (!identity?.installationBinding || !matchesMachineInstallationIdentity(machine, identity)) return null;
    if (!isAccountClassicalSealRetired(account) || !account.legacySignInsRevoked || !account.xWingContentPublicKey) return null;
    const current = computeContentPublicKeyFingerprint(account.xWingContentPublicKey);
    return identity.contentPublicKeyFingerprint === current ? current : null;
}
