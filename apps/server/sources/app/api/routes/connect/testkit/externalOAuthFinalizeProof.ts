import { createExternalOAuthFinalizeContinuationV1 } from "@happier-dev/protocol/auth/externalOAuth";
import { createKeyChallengeProofSigningInputV3 } from "@happier-dev/protocol/auth/keyChallenge";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";

import { issueKeyChallengeV2 } from "@/app/auth/keyChallengeV2";

/** Signs a Home challenge for exactly this OAuth finalize, as the App does. Each result is good for one submit. */
export async function signExternalOAuthFinalize(input: Readonly<{
    providerId: string;
    pending: string;
    signingKeyPair: tweetnacl.SignKeyPair;
    credentialKind?: "account" | "account_directory";
    username?: string;
    reset?: true;
    resetConfirmation?: "preview" | number;
}>) {
    const { providerId, pending, signingKeyPair, credentialKind = "account", username, reset, resetConfirmation } = input;
    const operation = createExternalOAuthFinalizeContinuationV1({
        providerId, pending, ...(username === undefined ? {} : { username }), ...(reset ? { reset } : {}),
        ...(resetConfirmation === undefined ? {} : { resetConfirmation }),
    });
    const challenge = await issueKeyChallengeV2({ purpose: "account", continuation: operation,
        env: process.env });
    if (!challenge) throw new Error("OAuth finalization challenge unavailable");
    const proofSuite = "ed25519" as const;
    const signingInput = createKeyChallengeProofSigningInputV3({
        proofSuite, purpose: operation.kind, credentialKind,
        locator: signingKeyPair.publicKey, challenge, continuation: operation.digest,
    });
    return {
        publicKey: privacyKit.encodeBase64(new Uint8Array(signingKeyPair.publicKey)),
        challengeId: challenge.challengeId,
        proofSuite,
        signature: privacyKit.encodeBase64(new Uint8Array(tweetnacl.sign.detached(signingInput, signingKeyPair.secretKey))),
    };
}
