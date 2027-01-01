import { createHash, createHmac } from "node:crypto";
import { deriveAccountMlDsa65PublicKey } from "@happier-dev/protocol/crypto/accountMlDsa65";
import tweetnacl from "tweetnacl";
import { describe, expect, it, vi } from "vitest";
import {
    ACCOUNT_DIRECTORY_SIGNING_DOMAIN,
    accountDirectorySigningKeyMetadata,
    canonicalHomeLoginAssertionBytes,
    mintHomeLoginAssertion,
    verifyHomeLoginAssertionSignature,
} from "./accountDirectorySigner";
import { createTestIssuerKey, signTestHomeLoginAssertion } from "./accountDirectorySigner.testkit";
import {
    ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS,
    ACCOUNT_DIRECTORY_ASSERTION_SIGNING_DOMAIN_V2,
    createHomeCredentialDestinationDigestV1,
    HomeLoginAssertionV1Schema,
    decodeBase64,
    encodeBase64,
} from "@happier-dev/protocol";

const CREDENTIAL_DESTINATION_DIGEST = createHomeCredentialDestinationDigestV1({
    v: 1,
    homeServerIdentityId: "srv_home",
    canonicalServerUrl: "https://home.test",
    revision: 1,
    endpoints: [{ kind: "https", url: "https://home.test" }],
});

// The server identity is a database-backed environment adapter; the signer's
// own derivation, signing, and validation logic runs for real below.
vi.mock("@/app/serverIdentity/serverIdentity", () => ({
    getOrCreateServerIdentityId: vi.fn(async () => "srv_spec_issuer"),
}));

describe("Account Directory Home login assertion signer", () => {
    it("verifies the canonical domain-separated assertion and rejects a changed audience", async () => {
        const issuer = createTestIssuerKey(7);
        const unsigned = {
            v: 1 as const,
            purpose: "happier.home-login" as const,
            issuerServerIdentityId: "srv_account",
            issuerSubjectId: "account-1",
            audienceHomeServerIdentityId: "srv_home",
            credentialDestinationDigestBase64Url: CREDENTIAL_DESTINATION_DIGEST,
            clientBoxPublicKeyBase64: encodeBase64(new Uint8Array(32).fill(1)),
            issuedAtMs: 1_700_000_000_000,
            expiresAtMs: 1_700_000_180_000,
            keyId: "a".repeat(64),
        };
        const assertion = await signTestHomeLoginAssertion(unsigned, issuer.seed);
        expect(await verifyHomeLoginAssertionSignature(assertion, issuer.publicKey, unsigned.issuedAtMs + 1)).toBe("ok");
        expect(await verifyHomeLoginAssertionSignature({ ...assertion, audienceHomeServerIdentityId: "srv_other" }, issuer.publicKey, unsigned.issuedAtMs + 1)).toBe("invalid");
        expect(await verifyHomeLoginAssertionSignature({
            ...assertion,
            credentialDestinationDigestBase64Url: "A".repeat(43),
        }, issuer.publicKey, unsigned.issuedAtMs + 1)).toBe("invalid");
    });

    it("fails closed for expired assertions and malformed signatures", async () => {
        const issuer = createTestIssuerKey(8);
        const unsigned = {
            v: 1 as const,
            purpose: "happier.home-login" as const,
            issuerServerIdentityId: "srv_account",
            issuerSubjectId: "account-1",
            audienceHomeServerIdentityId: "srv_home",
            credentialDestinationDigestBase64Url: CREDENTIAL_DESTINATION_DIGEST,
            clientBoxPublicKeyBase64: encodeBase64(new Uint8Array(32).fill(1)),
            issuedAtMs: 1_700_000_000_000,
            expiresAtMs: 1_700_000_180_000,
            keyId: "b".repeat(64),
        };
        const assertion = await signTestHomeLoginAssertion(unsigned, issuer.seed);
        expect(await verifyHomeLoginAssertionSignature(
            assertion,
            issuer.publicKey,
            unsigned.expiresAtMs + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS,
        )).toBe("expired");
        expect(await verifyHomeLoginAssertionSignature({ ...assertion, signatureBase64Url: "bad" }, issuer.publicKey, unsigned.issuedAtMs + 1)).toBe("invalid");
    });

    it("publishes the ML-DSA-65 key of the master secret and keeps it across auth keyring changes", async () => {
        const env = { HANDY_MASTER_SECRET: "  existing-master-secret  ", HAPPIER_SERVER_AUTH_KEYRING: "" };
        const first = accountDirectorySigningKeyMetadata(env);
        const seed = createHmac("sha512", `${ACCOUNT_DIRECTORY_SIGNING_DOMAIN} Master Seed`)
            .update("existing-master-secret", "utf8").digest().subarray(0, 32);
        const publicKey = await deriveAccountMlDsa65PublicKey(new Uint8Array(seed));
        expect(decodeBase64(first.publicKeyBase64Url, "base64url")).toEqual(publicKey);
        expect(first.keyId).toBe(createHash("sha256").update(publicKey).digest("hex"));

        env.HAPPIER_SERVER_AUTH_KEYRING = JSON.stringify({ active: { id: "current", secret: "another-auth-secret" } });
        expect(accountDirectorySigningKeyMetadata(env)).toEqual(first);
        env.HANDY_MASTER_SECRET = "rotated-master-secret";
        expect(accountDirectorySigningKeyMetadata(env).keyId).not.toBe(first.keyId);
        env.HANDY_MASTER_SECRET = "   ";
        expect(() => accountDirectorySigningKeyMetadata(env)).toThrow("HANDY_MASTER_SECRET is required");
    });

    it("sources the signing domain from the canonical protocol constant", () => {
        expect(ACCOUNT_DIRECTORY_SIGNING_DOMAIN).toBe(ACCOUNT_DIRECTORY_ASSERTION_SIGNING_DOMAIN_V2);
        expect(ACCOUNT_DIRECTORY_SIGNING_DOMAIN).toBe("happier.account-directory.home-login.v2");
    });

    it("distinguishes future-assertion clock skew from actual expiry", async () => {
        const issuer = createTestIssuerKey(9);
        const base = {
            v: 1 as const,
            purpose: "happier.home-login" as const,
            issuerServerIdentityId: "srv_account",
            issuerSubjectId: "account-1",
            audienceHomeServerIdentityId: "srv_home",
            credentialDestinationDigestBase64Url: CREDENTIAL_DESTINATION_DIGEST,
            clientBoxPublicKeyBase64: encodeBase64(new Uint8Array(32).fill(1)),
            issuedAtMs: 1_700_000_000_000,
            expiresAtMs: 1_700_000_180_000,
            keyId: "c".repeat(64),
        };
        const signAt = (issuedAtMs: number) => signTestHomeLoginAssertion({ ...base, issuedAtMs }, issuer.seed);
        const now = 1_700_000_000_000;
        expect(await verifyHomeLoginAssertionSignature(
            await signAt(now + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS - 1_000),
            issuer.publicKey,
            now,
        )).toBe("ok");
        // A future-issued assertion beyond the allowed skew is a clock-skew
        // condition, not an expiry, and must surface as its own typed result.
        expect(await verifyHomeLoginAssertionSignature(
            await signAt(now + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS + 1_000),
            issuer.publicKey,
            now,
        )).toBe("clock_skew");
        // Actual expiry keeps its own typed result at the same skew boundary.
        expect(await verifyHomeLoginAssertionSignature(
            await signAt(base.issuedAtMs),
            issuer.publicKey,
            base.expiresAtMs + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS,
        )).toBe("expired");
    });

    it("fails closed with the typed invalid result for assertions violating strict schema facts", async () => {
        const issuer = createTestIssuerKey(10);
        const unsigned = {
            v: 1 as const,
            purpose: "happier.home-login" as const,
            issuerServerIdentityId: "srv_account",
            issuerSubjectId: "account-1",
            audienceHomeServerIdentityId: "srv_home",
            credentialDestinationDigestBase64Url: CREDENTIAL_DESTINATION_DIGEST,
            clientBoxPublicKeyBase64: encodeBase64(new Uint8Array(32).fill(1)),
            issuedAtMs: 1_700_000_000_000,
            expiresAtMs: 1_700_000_180_000,
            keyId: "d".repeat(64),
        };
        const assertion = await signTestHomeLoginAssertion(unsigned, issuer.seed);
        const wrongVersion = { ...assertion, v: 2 } as unknown as typeof assertion;
        const wrongPurpose = { ...assertion, purpose: "happier.other-purpose" } as unknown as typeof assertion;
        expect(await verifyHomeLoginAssertionSignature(wrongVersion, issuer.publicKey, unsigned.issuedAtMs + 1)).toBe("invalid");
        expect(await verifyHomeLoginAssertionSignature(wrongPurpose, issuer.publicKey, unsigned.issuedAtMs + 1)).toBe("invalid");
    });

    it("refuses a statement signed with the former Ed25519 key, whatever its length", async () => {
        const env = { HANDY_MASTER_SECRET: "signer-spec-master-secret" };
        const nowMs = 1_700_000_500_000;
        const assertion = await mintHomeLoginAssertion({
            issuerSubjectId: "account-42", audienceHomeServerIdentityId: "srv_home",
            credentialDestinationDigestBase64Url: CREDENTIAL_DESTINATION_DIGEST,
            clientBoxPublicKeyBase64: encodeBase64(new Uint8Array(32).fill(2)), nowMs, env,
        });
        const former = tweetnacl.sign.keyPair();
        const { signatureBase64Url: _signature, ...unsigned } = assertion;
        const signature = tweetnacl.sign.detached(canonicalHomeLoginAssertionBytes(unsigned), former.secretKey);
        const padded = new Uint8Array(3309);
        padded.set(signature);
        for (const forged of [signature, padded]) {
            const statement = { ...unsigned, signatureBase64Url: encodeBase64(forged, "base64url") };
            expect(await verifyHomeLoginAssertionSignature(statement, former.publicKey, nowMs + 1)).toBe("invalid");
            expect(await verifyHomeLoginAssertionSignature(
                statement, decodeBase64(accountDirectorySigningKeyMetadata(env).publicKeyBase64Url, "base64url"), nowMs + 1,
            )).toBe("invalid");
        }
    });

    it("mints a strictly validated short-lived assertion bound to the derived signing key", async () => {
        const env = { HANDY_MASTER_SECRET: "signer-spec-master-secret" };
        const nowMs = 1_700_000_500_000;
        const publishedKey = (from: NodeJS.ProcessEnv) => decodeBase64(accountDirectorySigningKeyMetadata(from).publicKeyBase64Url, "base64url");
        const assertion = await mintHomeLoginAssertion({
            issuerSubjectId: "account-42",
            audienceHomeServerIdentityId: "srv_home",
            credentialDestinationDigestBase64Url: CREDENTIAL_DESTINATION_DIGEST,
            clientBoxPublicKeyBase64: encodeBase64(new Uint8Array(32).fill(2)),
            nowMs,
            env,
        });
        expect(HomeLoginAssertionV1Schema.parse(assertion)).toEqual(assertion);
        expect(assertion.issuerServerIdentityId).toBe("srv_spec_issuer");
        expect(assertion.issuerSubjectId).toBe("account-42");
        expect(assertion.audienceHomeServerIdentityId).toBe("srv_home");
        expect(assertion.expiresAtMs - assertion.issuedAtMs).toBeGreaterThanOrEqual(120_000);
        expect(assertion.expiresAtMs - assertion.issuedAtMs).toBeLessThanOrEqual(300_000);
        expect(assertion.keyId).toBe(accountDirectorySigningKeyMetadata(env).keyId);
        expect(assertion.signatureBase64Url).not.toMatch(/[+/=]/);
        expect(await verifyHomeLoginAssertionSignature(assertion, publishedKey(env), nowMs + 1_000)).toBe("ok");
        expect(await verifyHomeLoginAssertionSignature({ ...assertion, issuerSubjectId: "account-43" }, publishedKey(env), nowMs + 1_000)).toBe("invalid");
        expect(await verifyHomeLoginAssertionSignature(
            assertion,
            publishedKey({ HANDY_MASTER_SECRET: "unrelated-secret" }),
            nowMs + 1_000,
        )).toBe("invalid");
    });
});
