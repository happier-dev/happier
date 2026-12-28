import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { createAppleWalletPass } from "./createAppleWalletPass";
import { createGoogleWalletSaveUrl } from "./createGoogleWalletSaveUrl";
import type { WalletCard } from "./readWalletCard";
import { createWalletTestCertificates, readWalletTestZip } from "./walletTestCertificates";

const card: WalletCard = {
    kind: "supporter",
    number: "0001",
    title: "SUPPORTER NO. 0001",
    holderName: "Ada Lovelace",
    since: "2026-11-29",
    qrUrl: "https://happier.dev/s/0001",
};

it("packages a generic Apple pass with PNG icons and a detached signature over the exact manifest", async () => {
    const directory = await mkdtemp(join(tmpdir(), "happier-wallet-cms-"));
    try {
        const { config, openssl } = createWalletTestCertificates(directory);
        const files = await readWalletTestZip(await createAppleWalletPass(card, config));
        expect(Object.keys(files).sort()).toEqual(["icon.png", "icon@2x.png", "manifest.json", "pass.json", "signature"]);

        for (const name of ["icon.png", "icon@2x.png"]) {
            expect(Buffer.from(files[name]!.subarray(0, 8)).toString("hex")).toBe("89504e470d0a1a0a");
        }
        expect(JSON.parse(Buffer.from(files["pass.json"]!).toString())).toMatchObject({
            formatVersion: 1, passTypeIdentifier: config.passTypeId, teamIdentifier: config.teamId,
            organizationName: "Happier", serialNumber: "supporter-0001", description: card.title,
            backgroundColor: "rgb(17, 17, 17)", labelColor: "rgb(200, 155, 60)",
            generic: {
                headerFields: [{ value: card.title }],
                primaryFields: [{ value: card.holderName }],
                secondaryFields: [{ label: "SINCE", value: card.since }],
            },
            barcodes: [{ format: "PKBarcodeFormatQR", message: card.qrUrl }],
        });

        const manifest = Buffer.from(files["manifest.json"]!);
        expect(JSON.parse(manifest.toString())).toEqual(Object.fromEntries(
            ["icon.png", "icon@2x.png", "pass.json"].map((name) => [name, createHash("sha1").update(files[name]!).digest("hex")]),
        ));

        await writeFile(join(directory, "manifest.json"), manifest);
        await writeFile(join(directory, "signature.der"), files.signature!);
        const verified = openssl(["cms", "-verify", "-binary", "-inform", "DER", "-in", "signature.der",
            "-content", "manifest.json", "-CAfile", "ca.pem", "-purpose", "any"]);
        expect(verified).toEqual(manifest);
        const cms = openssl(["cms", "-cmsout", "-print", "-inform", "DER", "-in", "signature.der"]).toString();
        expect(/eContent:\s*<ABSENT>/.test(cms)).toBe(true);
        expect(/subject:\s*CN\s*=\s*Wallet Test CA/.test(cms)).toBe(true);
        expect(cms.includes("signingTime")).toBe(true);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

it("signs the Google Wallet Save JWT and defines a generic object and its class", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const serviceAccountEmail = "wallet@happier.example";
    const saveUrl = createGoogleWalletSaveUrl(card, {
        issuerId: "123456",
        serviceAccountEmail,
        privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    }, "account-1");
    const prefix = "https://pay.google.com/gp/v/save/";
    expect(saveUrl.startsWith(prefix)).toBe(true);
    const [header, claims, signature] = saveUrl.slice(prefix.length).split(".") as [string, string, string];
    // A compact JWT has three base64url parts without padding.
    for (const segment of [header, claims, signature]) expect(segment).toMatch(/^[\w-]+$/);
    const decode = (segment: string) => JSON.parse(Buffer.from(segment, "base64url").toString());
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    expect(decode(claims)).toMatchObject({
        iss: serviceAccountEmail, aud: "google", typ: "savetowallet", iat: expect.any(Number), origins: ["https://happier.dev"],
        payload: {
            genericClasses: [{ id: "123456.happier_membership" }],
            genericObjects: [{
                id: expect.stringMatching(/^123456\.happier_[\da-f]+$/), classId: "123456.happier_membership", state: "ACTIVE",
                cardTitle: { defaultValue: { value: "Happier" } },
                header: { defaultValue: { value: card.title } },
                subheader: { defaultValue: { value: card.holderName } },
                textModulesData: [{ id: "since", header: "SINCE", body: card.since }],
                barcode: { type: "QR_CODE", value: card.qrUrl },
            }],
        },
    });
});
