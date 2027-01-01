import * as bindingCrypto from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";

import {
    admitAccountContentKey,
    deriveAccountEncryptionCurrentnessFromRow,
    verifyAccountContentKeyBinding,
} from "./accountContentKeyAdmission";

function createBinding() {
    const signing = tweetnacl.sign.keyPair();
    const content = tweetnacl.box.keyPair();

    return {
        accountPublicKeyHex:
            Buffer.from(signing.publicKey).toString("hex"),
        contentPublicKey: new Uint8Array(content.publicKey),
        contentPublicKeySignature: new Uint8Array(
            bindingCrypto.signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey,
                contentPublicKey: content.publicKey,
            }),
        ),
    };
}

function createLowOrderBinding() {
    const signing = tweetnacl.sign.keyPair();
    const contentPublicKey = new Uint8Array(tweetnacl.box.publicKeyLength);
    // The canonical signer rejects this low-order key; raw signing exercises
    // admission of a correctly signed but unsafe persisted binding.
    const payload = Buffer.concat([
        Buffer.from("Happy content key v1\u0000", "utf8"),
        Buffer.from(contentPublicKey),
    ]);
    return {
        accountPublicKeyHex: Buffer.from(signing.publicKey).toString("hex"),
        contentPublicKey,
        contentPublicKeySignature: new Uint8Array(
            tweetnacl.sign.detached(payload, signing.secretKey),
        ),
    };
}

function createAccountClient(params: Readonly<{
    rows: ReadonlyArray<{
        publicKey: string;
        contentPublicKey: Uint8Array | null;
        contentPublicKeySig: Uint8Array | null;
        pqSigningPublicKey?: Uint8Array | null;
        xWingContentPublicKey?: Uint8Array | null;
    }>;
    updateCounts?: ReadonlyArray<number>;
}>) {
    const findUnique = vi.fn();
    for (const row of params.rows) {
        findUnique.mockResolvedValueOnce({ pqSigningPublicKey: null, xWingContentPublicKey: null, ...row });
    }
    const updateMany = vi.fn();
    for (const count of params.updateCounts ?? []) {
        updateMany.mockResolvedValueOnce({ count });
    }
    // Narrow deterministic Prisma Account-delegate boundary fixture.
    const client = {
        $queryRawUnsafe: vi.fn(async () => [{ id: "account-1" }]),
        $executeRawUnsafe: vi.fn(async () => 1),
        account: {
            findUnique,
            updateMany,
        },
    } as unknown as Parameters<typeof admitAccountContentKey>[0];
    return { client, findUnique, updateMany };
}

describe("accountContentKeyAdmission", () => {
    it("verifies each distinct recipient binding only on the first read", () => {
        const rows = Array.from({ length: 24 }, () => {
            const binding = createBinding();
            return {
                encryptionMode: "e2ee",
                publicKey: binding.accountPublicKeyHex,
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySig: binding.contentPublicKeySignature,
            };
        });
        // Every real V1 verifier call for these valid bindings invokes Ed25519 once.
        const verify = vi.spyOn(bindingCrypto, "verifyAccountContentKeyBindingV1");
        try {
            const counts = [];
            const milliseconds = [];
            for (let read = 0; read < 2; read += 1) {
                const start = performance.now();
                for (const row of rows) {
                    expect(deriveAccountEncryptionCurrentnessFromRow(structuredClone(row)).status).toBe("ready");
                }
                counts.push(verify.mock.calls.length);
                milliseconds.push(performance.now() - start);
            }
            console.info("recipient-binding-verification-counts", { counts, milliseconds });
            expect(deriveAccountEncryptionCurrentnessFromRow({
                ...rows[0]!,
                encryptionMode: "unknown",
            })).toEqual({ status: "inconsistent", reason: "invalid_encryption_mode" });
            const plain = deriveAccountEncryptionCurrentnessFromRow({ ...rows[0]!, encryptionMode: "plain" });
            expect(plain.status === "ready" && plain.currentness.encryptionMode).toBe("plain");
            expect(counts).toEqual([rows.length, rows.length]);
        } finally {
            verify.mockRestore();
        }
    });

    it("caches at least 200 concurrent active account bindings without LRU thrashing while still rejecting tampered signatures", () => {
        const rows = Array.from({ length: 200 }, () => {
            const binding = createBinding();
            return {
                encryptionMode: "e2ee",
                publicKey: binding.accountPublicKeyHex,
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySig: binding.contentPublicKeySignature,
            };
        });
        const verify = vi.spyOn(bindingCrypto, "verifyAccountContentKeyBindingV1");
        try {
            const counts: number[] = [];
            for (let pass = 0; pass < 3; pass += 1) {
                for (const row of rows) {
                    expect(deriveAccountEncryptionCurrentnessFromRow(row).status).toBe("ready");
                }
                counts.push(verify.mock.calls.length);
            }
            expect(counts).toEqual([200, 200, 200]);

            // Tampered signature must never hit the positive cache and must fail closed every time.
            const tamperedSig = new Uint8Array(rows[0]!.contentPublicKeySig);
            tamperedSig[0] ^= 0xff;
            for (let attempt = 0; attempt < 3; attempt += 1) {
                expect(deriveAccountEncryptionCurrentnessFromRow({
                    ...rows[0]!,
                    contentPublicKeySig: tamperedSig,
                })).toEqual({ status: "inconsistent", reason: "invalid_content_key_binding" });
            }
            expect(verify.mock.calls.length).toBe(203);
        } finally {
            verify.mockRestore();
        }
    });

    it("does not lend verification to changed or mutated anchor, key, signature or returned bytes", () => {
        const binding = createBinding();
        const params = {
            accountSigningPublicKey: new Uint8Array(Buffer.from(binding.accountPublicKeyHex, "hex")),
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySignature: binding.contentPublicKeySignature,
        };
        for (const field of ["accountSigningPublicKey", "contentPublicKey", "contentPublicKeySignature"] as const) {
            expect(verifyAccountContentKeyBinding(params)).not.toBeNull();
            const changed = new Uint8Array(params[field]);
            changed[0] ^= 1;
            expect(verifyAccountContentKeyBinding({ ...params, [field]: changed })).toBeNull();
            for (let index = 0; index < params[field].length; index += 1) {
                params[field][index] ^= 1;
                expect(verifyAccountContentKeyBinding(params), `${field} byte ${index}`).toBeNull();
                params[field][index] ^= 1;
            }
        }
        const verified = verifyAccountContentKeyBinding(params);
        expect(verified).not.toBeNull();
        verified?.contentPublicKey.fill(0);
        verified?.contentPublicKeySignature.fill(0);
        const again = verifyAccountContentKeyBinding(params);
        expect(again?.contentPublicKey).toEqual(binding.contentPublicKey);
        expect(again?.contentPublicKeySignature).toEqual(binding.contentPublicKeySignature);
        expect(verifyAccountContentKeyBinding({
            ...params,
            contentPublicKeySignature: new Uint8Array(0),
        })).toBeNull();
    });

    it("rejects a correctly signed low-order content key before persistence", async () => {
        const binding = createLowOrderBinding();
        const client = createAccountClient({
            rows: [{
                publicKey: binding.accountPublicKeyHex,
                contentPublicKey: null,
                contentPublicKeySig: null,
            }],
        });

        await expect(admitAccountContentKey(client.client, {
            accountId: "account-1",
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySignature: binding.contentPublicKeySignature,
        })).resolves.toEqual({ status: "invalid_binding" });
        expect(client.updateMany).not.toHaveBeenCalled();
        expect(deriveAccountEncryptionCurrentnessFromRow({
            encryptionMode: "e2ee",
            publicKey: binding.accountPublicKeyHex,
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySig: binding.contentPublicKeySignature,
        })).toEqual({
            status: "inconsistent",
            reason: "invalid_content_key_binding",
        });
    });

    it("refuses an exact key whose stored non-null signature is invalid", async () => {
        const binding = createBinding();
        const client = createAccountClient({
            rows: [{
                publicKey: binding.accountPublicKeyHex,
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySig: new Uint8Array(
                    tweetnacl.sign.signatureLength,
                ),
            }],
        });

        const result = await admitAccountContentKey(
            client.client,
            {
                accountId: "account-1",
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySignature:
                    binding.contentPublicKeySignature,
            },
        );

        expect(result).toEqual({ status: "invalid_binding" });
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("refuses an invalid non-null signature observed after losing null initialization", async () => {
        const binding = createBinding();
        const client = createAccountClient({
            rows: [
                {
                    publicKey: binding.accountPublicKeyHex,
                    contentPublicKey: null,
                    contentPublicKeySig: null,
                },
                {
                    publicKey: binding.accountPublicKeyHex,
                    contentPublicKey: null,
                    contentPublicKeySig: null,
                },
                {
                    publicKey: binding.accountPublicKeyHex,
                    contentPublicKey: binding.contentPublicKey,
                    contentPublicKeySig: new Uint8Array(
                        tweetnacl.sign.signatureLength,
                    ),
                },
            ],
            updateCounts: [0],
        });

        const result = await admitAccountContentKey(
            client.client,
            {
                accountId: "account-1",
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySignature:
                    binding.contentPublicKeySignature,
            },
        );

        expect(result).toEqual({ status: "invalid_binding" });
        expect(client.findUnique).toHaveBeenCalledTimes(3);
    });

    it("refuses request-driven legacy binding repair after enrollment wins the Account fence", async () => {
        const binding = createBinding();
        const account = {
            publicKey: binding.accountPublicKeyHex,
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySig: null,
        };
        const client = createAccountClient({
            rows: [
                account,
                { ...account, pqSigningPublicKey: new Uint8Array(1952), xWingContentPublicKey: new Uint8Array(1216) },
                { ...account, contentPublicKeySig: binding.contentPublicKeySignature },
            ],
            updateCounts: [0],
        });

        await expect(admitAccountContentKey(client.client, {
            accountId: "account-1",
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySignature: binding.contentPublicKeySignature,
        })).resolves.toEqual({ status: "invalid_binding" });
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("uses the stored binding during an enrolled Account rejoin", async () => {
        const binding = createBinding();
        const account = {
            publicKey: binding.accountPublicKeyHex,
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySig: binding.contentPublicKeySignature,
            pqSigningPublicKey: new Uint8Array(1952),
            xWingContentPublicKey: new Uint8Array(1216),
        };
        const client = createAccountClient({ rows: [account, account] });
        const requested = {
            accountId: "account-1",
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySignature: new Uint8Array(tweetnacl.sign.signatureLength),
        };
        await expect(admitAccountContentKey(client.client, requested)).resolves.toMatchObject({
            status: "unchanged", binding: { contentPublicKeySignature: binding.contentPublicKeySignature },
        });
        await expect(admitAccountContentKey(client.client, { ...requested, contentPublicKey: createBinding().contentPublicKey }))
            .resolves.toEqual({ status: "key_mismatch" });
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("still admits the first content key of an Account that has only its signing key", async () => {
        const binding = createBinding();
        const account = { publicKey: binding.accountPublicKeyHex, contentPublicKey: null, contentPublicKeySig: null,
            pqSigningPublicKey: new Uint8Array(1952) };
        const client = createAccountClient({ rows: [account, account,
            // Another sign-in stored the same key first.
            { ...account, contentPublicKey: binding.contentPublicKey, contentPublicKeySig: binding.contentPublicKeySignature }],
            updateCounts: [0] });
        await expect(admitAccountContentKey(client.client, {
            accountId: "account-1",
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySignature: binding.contentPublicKeySignature,
        })).resolves.toMatchObject({ status: "unchanged" });
    });

    it("reports an e2ee Account missing its signing key as inconsistent", () => {
        const binding = createBinding();

        expect(deriveAccountEncryptionCurrentnessFromRow({
            encryptionMode: "e2ee",
            publicKey: null,
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySig: binding.contentPublicKeySignature,
        })).toEqual({
            status: "inconsistent",
            reason: "missing_or_invalid_signing_key",
        });
    });

    it("reports an e2ee Account missing its content-key binding as inconsistent", () => {
        const binding = createBinding();

        expect(deriveAccountEncryptionCurrentnessFromRow({
            encryptionMode: "e2ee",
            publicKey: binding.accountPublicKeyHex,
            contentPublicKey: null,
            contentPublicKeySig: null,
        })).toEqual({
            status: "inconsistent",
            reason: "missing_content_key_binding",
        });
    });

    it("reports an e2ee Account with an invalid content-key binding as inconsistent", () => {
        const binding = createBinding();

        expect(deriveAccountEncryptionCurrentnessFromRow({
            encryptionMode: "e2ee",
            publicKey: binding.accountPublicKeyHex,
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySig: new Uint8Array(tweetnacl.sign.signatureLength),
        })).toEqual({
            status: "inconsistent",
            reason: "invalid_content_key_binding",
        });
    });

    it("preserves normal plain and valid e2ee currentness", () => {
        const binding = createBinding();

        expect(deriveAccountEncryptionCurrentnessFromRow({
            encryptionMode: "plain",
            publicKey: null,
            contentPublicKey: null,
            contentPublicKeySig: null,
        })).toEqual({
            status: "ready",
            currentness: {
                encryptionMode: "plain",
                contentPublicKey: null,
                contentPublicKeySignature: null,
                contentPublicKeyFingerprint: null,
            },
        });
        expect(deriveAccountEncryptionCurrentnessFromRow({
            encryptionMode: "e2ee",
            publicKey: binding.accountPublicKeyHex,
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySig: binding.contentPublicKeySignature,
        })).toEqual({
            status: "ready",
            currentness: {
                encryptionMode: "e2ee",
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySignature: binding.contentPublicKeySignature,
                contentPublicKeyFingerprint: expect.any(String),
            },
        });
    });
});
