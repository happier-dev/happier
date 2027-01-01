import { createHash, randomBytes } from "node:crypto";
import { signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveMlDsa65PublicKeySync } from "@happier-dev/protocol/crypto/accountMlDsa65Sync";
import type { HomeLoginAssertionV1 } from "@happier-dev/protocol/auth/accountDirectory";
import { canonicalHomeLoginAssertionBytes } from "./accountDirectorySigner";

/** Another Account Service's signing key, as a linked Home pins it. */
export function createTestIssuerKey(seedByte?: number) {
    const seed = seedByte === undefined ? new Uint8Array(randomBytes(32)) : new Uint8Array(32).fill(seedByte);
    const publicKey = new Uint8Array(deriveMlDsa65PublicKeySync(seed));
    return { seed, publicKey, keyId: createHash("sha256").update(publicKey).digest("hex") };
}

export async function signTestHomeLoginAssertion<T extends Omit<HomeLoginAssertionV1, "signatureBase64Url">>(
    unsigned: T,
    seed: Uint8Array,
): Promise<T & Pick<HomeLoginAssertionV1, "signatureBase64Url">> {
    const signature = await signAccountMlDsa65(canonicalHomeLoginAssertionBytes(unsigned), seed, randomBytes);
    return { ...unsigned, signatureBase64Url: Buffer.from(signature).toString("base64url") };
}
