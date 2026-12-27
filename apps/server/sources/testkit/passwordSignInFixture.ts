import { createHash } from "node:crypto";
import { encodePasswordCredentialFieldV1, PASSWORD_ENVELOPE_WRITER_PROFILE_V1, type PasswordSignInKeyMaterialV1 } from "@happier-dev/protocol/auth/accountPasswordCredential";

// Home-only route tests start at the client-derived key boundary.
export function passwordSignInFixtureBytes(label: string): Uint8Array {
    return createHash("sha256").update(label).digest();
}

export function passwordSignInFixture(label: string): PasswordSignInKeyMaterialV1 {
    return {
        kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" },
        authKey: encodePasswordCredentialFieldV1(passwordSignInFixtureBytes(label)),
    };
}
