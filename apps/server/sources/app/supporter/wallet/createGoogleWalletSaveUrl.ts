import { createHash, createPrivateKey, createSign } from "node:crypto";

import { encodeBase64 } from "privacy-kit";

import type { WalletCard } from "./readWalletCard";
import type { GoogleWalletConfig } from "./walletConfig";

function jwtSegment(value: object): string {
    return encodeBase64(Buffer.from(JSON.stringify(value)), "base64url");
}

function localized(value: string) {
    return { defaultValue: { language: "en-US", value } };
}

export function createGoogleWalletSaveUrl(card: WalletCard, config: GoogleWalletConfig, accountId: string): string {
    const classId = `${config.issuerId}.happier_membership`;
    // Google reuses saved objects by ID. A transferred number must get a new object for its new holder.
    const objectSuffix = createHash("sha256").update(JSON.stringify([accountId, card.kind, card.number])).digest("hex");
    const header = jwtSegment({ alg: "RS256", typ: "JWT" });
    const claims = jwtSegment({
        iss: config.serviceAccountEmail,
        aud: "google",
        typ: "savetowallet",
        iat: Math.floor(Date.now() / 1000),
        origins: ["https://happier.dev"],
        payload: {
            genericClasses: [{ id: classId }],
            genericObjects: [{
                id: `${config.issuerId}.happier_${objectSuffix}`,
                classId,
                state: "ACTIVE",
                cardTitle: localized("Happier"),
                header: localized(card.title),
                subheader: localized(card.holderName),
                hexBackgroundColor: "#111111",
                textModulesData: card.since ? [{ id: "since", header: "SINCE", body: card.since }] : [],
                barcode: { type: "QR_CODE", value: card.qrUrl },
            }],
        },
    });
    const key = createPrivateKey(config.privateKey);
    if (key.asymmetricKeyType !== "rsa") throw new Error("Google Wallet requires an RSA private key");
    const input = `${header}.${claims}`;
    const signature = createSign("RSA-SHA256").update(input).sign(key);
    return `https://pay.google.com/gp/v/save/${input}.${encodeBase64(signature, "base64url")}`;
}
