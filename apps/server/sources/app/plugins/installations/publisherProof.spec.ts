import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash } from "node:crypto";
import { setImmediate as turn } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";

import {
    createPluginInstallationManifestPublisherSigningInputV1,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    PluginManifestV2Schema,
    stringifyPluginInstallationManifestCanonicalJsonV1,
} from "@happier-dev/protocol";
import { computePluginManifestDigestV2 } from "@happier-dev/protocol/plugins/manifest/digest";

const machineFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/storage/db", () => ({
    db: {
        machine: {
            findFirst: machineFindFirst,
        },
    },
}));

import {
    PluginInstallationPublisherProofError,
    verifyPluginInstallationPublisherBodyBinding,
    verifyPluginInstallationPublisherHeader,
    verifyPluginInstallationPublisherHeaderBeforeBody,
} from "./publisherProof";

const ACCOUNT_ID = "account-1";
const MACHINE_ID = "machine-1";
const INSTALLATION_ID = "installation-1";
const PATH = "/v1/automations/events/admit";

function createSignedPublisherHeader(params: Readonly<{
    keyPair: tweetnacl.SignKeyPair;
    body: unknown;
    method?: "GET" | "POST";
    path?: string;
}>): string {
    const proof = {
        v: 1 as const,
        alg: "ml-dsa-65-machine-installation-v1" as const,
        machineId: MACHINE_ID,
        installationId: INSTALLATION_ID,
        issuedAt: Date.now(),
        nonce: "publisher-proof-nonce-1",
        method: params.method ?? "POST",
        path: params.path ?? PATH,
        bodySha256Base64Url: createHash("sha256")
            .update(stringifyPluginInstallationManifestCanonicalJsonV1(params.body))
            .digest("base64url"),
        signatureBase64Url: "",
    };
    const signature = signMachineInstallationMessage(
        createPluginInstallationManifestPublisherSigningInputV1({
            proof: {
                v: proof.v,
                alg: proof.alg,
                machineId: proof.machineId,
                installationId: proof.installationId,
                issuedAt: proof.issuedAt,
                nonce: proof.nonce,
                method: proof.method,
                path: proof.path,
                bodySha256Base64Url: proof.bodySha256Base64Url,
            },
        }),
        params.keyPair.secretKey,
    );
    return Buffer.from(JSON.stringify({
        proof: {
            ...proof,
            signatureBase64Url: Buffer.from(signature).toString("base64url"),
        },
    }), "utf8").toString("base64url");
}

function trustPublisher(keyPair: tweetnacl.SignKeyPair): void {
    machineFindFirst.mockResolvedValue({
        installationId: INSTALLATION_ID,
        installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
        replacedByMachineId: null,
        revokedAt: null,
    });
}

describe("plugin installation publisher proof", () => {
    beforeEach(() => {
        machineFindFirst.mockReset();
    });

    it("establishes current publisher authority before parsing, then rejects a different canonical body", async () => {
        const body = { caller: "publisher", value: 1 };
        const keyPair = installationKeyPairFixture();
        trustPublisher(keyPair);

        const preBodyProof = await verifyPluginInstallationPublisherHeaderBeforeBody({
            accountId: ACCOUNT_ID,
            request: {
                method: "POST",
                headers: {
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                        keyPair,
                        body,
                    }),
                },
            },
            path: PATH,
            required: true,
        });

        expect(preBodyProof).toEqual(expect.objectContaining({
            publisher: {
                machineId: MACHINE_ID,
                installationId: INSTALLATION_ID,
            },
        }));
        expect(machineFindFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                accountId: ACCOUNT_ID,
                id: MACHINE_ID,
            },
        }));
        if (!preBodyProof) throw new Error("expected a verified publisher proof");

        expect(() => verifyPluginInstallationPublisherBodyBinding({
            proof: preBodyProof,
            body: { caller: "publisher", value: 2 },
        })).toThrow(PluginInstallationPublisherProofError);
        expect(verifyPluginInstallationPublisherBodyBinding({
            proof: preBodyProof,
            body,
        })).toEqual({
            machineId: MACHINE_ID,
            installationId: INSTALLATION_ID,
        });
    });

    it("yields while binding a batch and preserves the exact signed body", async () => {
        const original = { claims: [{ version: 1, manifest: { z: true, a: "🌱" } }, { nested: [null, 1, false] }] };
        const keyPair = installationKeyPairFixture();
        trustPublisher(keyPair);
        const headers = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({ keyPair, body: original }),
        };
        const verify = (body: unknown) => verifyPluginInstallationPublisherHeader({
            accountId: ACCOUNT_ID,
            request: { method: "POST", headers, body },
            path: PATH,
            required: true,
            cooperativeBodyBinding: true,
        });

        let settled = false;
        const verification = verify({
            claims: [{ manifest: { a: "🌱", z: true }, version: 1 }, original.claims[1]],
        }).finally(() => { settled = true; });
        await turn();
        expect(settled).toBe(false);
        await expect(verification).resolves.toEqual({ machineId: MACHINE_ID, installationId: INSTALLATION_ID });
        await expect(verify({ claims: [...original.claims].reverse() })).rejects.toMatchObject({ code: "invalid" });
        await expect(verify({ ...original, other: true })).rejects.toMatchObject({ code: "invalid" });
    });

    it("only reuses the signed exact claim digest when it matches the admitted manifest", async () => {
        const keyPair = installationKeyPairFixture();
        trustPublisher(keyPair);
        const path = "/v1/plugins/availability/collection-writers/claim";
        const manifest = { contributes: { actions: [{ id: "first" }, { id: "second" }] }, id: "com.acme.tools" };
        const body = { manifest, prepare: true };
        const header = createSignedPublisherHeader({ keyPair, body, path });
        const verify = (claim: unknown) => verifyPluginInstallationPublisherHeader({
            accountId: ACCOUNT_ID,
            request: { method: "POST", headers: { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: header }, body: claim },
            path,
            required: true,
            cooperativeBodyBinding: "decoded-collection-claims",
        });

        const expected = `sha256:${createHash("sha256").update(stringifyPluginInstallationManifestCanonicalJsonV1(manifest)).digest("hex")}`;
        const publisher = await verify(body);
        expect(publisher?.readClaimManifestDigest?.(manifest, structuredClone(manifest))).toBe(expected);
        const reverified = await verify(body);
        expect(reverified?.readClaimManifestDigest?.(manifest, { ...manifest, id: "com.acme.changed" })).toBeUndefined();
        await expect(verify({ ...body, manifest: { ...manifest, id: "com.acme.changed" } })).rejects.toMatchObject({ code: "invalid" });
    });

    it("rejects a signature from a different publisher during the pre-body phase", async () => {
        const trustedKeyPair = installationKeyPairFixture();
        trustPublisher(trustedKeyPair);

        await expect(verifyPluginInstallationPublisherHeaderBeforeBody({
            accountId: ACCOUNT_ID,
            request: {
                method: "POST",
                headers: {
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                        keyPair: installationKeyPairFixture(),
                        body: { value: "does-not-matter-before-body-binding" },
                    }),
                },
            },
            path: PATH,
            required: true,
        })).rejects.toMatchObject({ code: "invalid" });
    });

    it("refuses the publisher whose Machine holds no ML-DSA-65 key", async () => {
        const keyPair = installationKeyPairFixture();
        machineFindFirst.mockResolvedValue({
            installationId: INSTALLATION_ID, installationMlDsa65PublicKey: null, replacedByMachineId: null, revokedAt: null,
        });

        await expect(verifyPluginInstallationPublisherHeaderBeforeBody({
            accountId: ACCOUNT_ID,
            request: { method: "POST", headers: {
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({ keyPair, body: {} }),
            } },
            path: PATH,
            required: true,
        })).rejects.toBeInstanceOf(PluginInstallationPublisherProofError);
    });

    it("preserves the one-call verifier for existing consumers by composing the two proof phases", async () => {
        const body = { value: "signed" };
        const keyPair = installationKeyPairFixture();
        trustPublisher(keyPair);
        const headers = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                keyPair,
                body,
            }),
        };

        await expect(verifyPluginInstallationPublisherHeader({
            accountId: ACCOUNT_ID,
            request: { method: "POST", headers, body },
            path: PATH,
            required: true,
        })).resolves.toEqual({
            machineId: MACHINE_ID,
            installationId: INSTALLATION_ID,
        });
        await expect(verifyPluginInstallationPublisherHeader({
            accountId: ACCOUNT_ID,
            request: { method: "POST", headers, body: { value: "tampered" } },
            path: PATH,
            required: true,
        })).rejects.toMatchObject({ code: "invalid" });
    });

    it("verifies an exact bodyless GET publisher proof", async () => {
        const path = "/v3/automations/worker/assignments";
        const keyPair = installationKeyPairFixture();
        trustPublisher(keyPair);
        const headers = {
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                keyPair,
                body: null,
                method: "GET",
                path,
            }),
        };

        await expect(verifyPluginInstallationPublisherHeader({
            accountId: ACCOUNT_ID,
            request: { method: "GET", headers },
            path,
            required: true,
        })).resolves.toEqual({
            machineId: MACHINE_ID,
            installationId: INSTALLATION_ID,
        });
    });

    it("reuses the signed body hash as the stored manifest digest for both modelPacks spellings", async () => {
        const path = "/v1/plugins/availability/collection-writers/claim-batch";
        const keyPair = installationKeyPairFixture();
        trustPublisher(keyPair);
        // A daemon sends its admitted manifest, which spells every contribution family.
        const wireManifest = JSON.parse(JSON.stringify(PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: "happier.machine.vercel",
            version: "0.3.0",
            displayName: "Vercel",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            contributes: { modelPacks: [] },
        })));
        const { modelPacks, ...families } = wireManifest.contributes;
        const legacyWireManifest = { ...wireManifest, contributes: { ...families, voiceModelPacks: modelPacks } };
        const verify = async (body: unknown) => verifyPluginInstallationPublisherHeader({
            accountId: ACCOUNT_ID,
            request: {
                method: "POST",
                headers: {
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                        keyPair,
                        body,
                        path,
                    }),
                },
                body,
            },
            path,
            cooperativeBodyBinding: "decoded-collection-claims",
        });

        const expected = computePluginManifestDigestV2(PluginManifestV2Schema.parse(wireManifest));
        const publisher = await verify({ claims: [{ manifest: wireManifest }] });
        expect(publisher?.readClaimManifestDigest?.(wireManifest, PluginManifestV2Schema.parse(wireManifest))).toBe(expected);

        const legacyPublisher = await verify({ claims: [{ manifest: legacyWireManifest }] });
        expect(legacyPublisher?.readClaimManifestDigest?.(legacyWireManifest, PluginManifestV2Schema.parse(wireManifest))).toBe(expected);
    });
});
