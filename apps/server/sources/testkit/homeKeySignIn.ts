import {
    createKeyChallengeProofSigningInputV3,
    HomeSignInKeyChallengeIssueResponseSchema,
    type HomeSignInKeyChallengeIssueResponse,
} from "@happier-dev/protocol/auth/keyChallenge";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";

type HomeKeySignInParams = Readonly<{
    signing: tweetnacl.SignKeyPair;
    purpose?: "account" | "account_directory";
    credentialKind?: "terminal";
    expectedAccountId?: string;
    requireExistingAccount?: true;
    contentPublicKey?: Uint8Array;
    contentPublicKeySig?: Uint8Array;
}>;

const encode = (bytes: Uint8Array) => privacyKit.encodeBase64(new Uint8Array(bytes));

/** The body a client sends once it signed this Home's challenge with its Ed25519 Account key. */
export function signHomeKeyChallenge(challenge: HomeSignInKeyChallengeIssueResponse, params: HomeKeySignInParams) {
    const proofSuite = "ed25519";
    const purpose = params.purpose ?? "account";
    const binding = {
        ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
        ...(params.requireExistingAccount ? { requireExistingAccount: true as const } : {}),
    };
    return {
        proofSuite,
        challengeId: challenge.challengeId,
        publicKey: encode(params.signing.publicKey),
        signature: encode(tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
            proofSuite, purpose, credentialKind: params.credentialKind ?? purpose, locator: params.signing.publicKey,
            challenge: { ...challenge, ...binding },
        }), params.signing.secretKey)),
        ...binding,
        ...(params.credentialKind ? { credentialKind: params.credentialKind } : {}),
        ...(params.contentPublicKey ? { contentPublicKey: encode(params.contentPublicKey) } : {}),
        ...(params.contentPublicKeySig ? { contentPublicKeySig: encode(params.contentPublicKeySig) } : {}),
    };
}

/** Takes a fresh challenge from this Home and signs it. The result is good for one sign-in. */
export async function createHomeKeySignIn(app: Readonly<{
    inject(options: { method: "POST"; url: string; payload: object }): Promise<{ statusCode: number; body: string; json(): unknown }>;
}>, params: HomeKeySignInParams) {
    const issued = await app.inject({
        method: "POST",
        url: params.purpose === "account_directory" ? "/v1/auth/account-directory/challenge" : "/v1/auth/challenge",
        payload: params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {},
    });
    if (issued.statusCode !== 200) throw new Error(`Key challenge failed (${issued.statusCode}): ${issued.body}`);
    return signHomeKeyChallenge(HomeSignInKeyChallengeIssueResponseSchema.parse(issued.json()), params);
}
