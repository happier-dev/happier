import tweetnacl from "tweetnacl";

const ACCOUNT_KEY_PROOF_CHALLENGE_BYTES = 32;

/**
 * Proves that the caller holds an Account's signing key.
 *
 * Every released client signs exactly 32 random bytes. The same key also signs longer, labelled messages that
 * other people can read (the content key binding), and those must never count as a proof.
 */
export function verifyAccountKeyProof(params: Readonly<{
    challenge: Uint8Array;
    signature: Uint8Array;
    publicKey: Uint8Array;
}>): boolean {
    if (params.challenge.length !== ACCOUNT_KEY_PROOF_CHALLENGE_BYTES) return false;
    return tweetnacl.sign.detached.verify(params.challenge, params.signature, params.publicKey);
}
