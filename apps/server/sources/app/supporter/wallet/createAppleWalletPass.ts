import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";

import { log } from "@/utils/logging/log";

import { appleWalletIcons } from "./appleWalletIcons";
import type { WalletCard } from "./readWalletCard";
import type { AppleWalletConfig } from "./walletConfig";

const run = promisify(execFile);

export class AppleWalletOpenSslUnavailableError extends Error {
    constructor() {
        super("OpenSSL is unavailable for Apple Wallet signing");
    }
}

async function signManifest(manifest: Buffer, config: AppleWalletConfig): Promise<Buffer> {
    const cwd = await mkdtemp(join(tmpdir(), "happier-pkpass-"));
    try {
        // Keep the key out of argv and use a private, per-request directory.
        await writeFile(join(cwd, "manifest.json"), manifest);
        await writeFile(join(cwd, "signer.pem"), config.signerCert);
        await writeFile(join(cwd, "key.pem"), config.signerKey, { mode: 0o600 });
        await writeFile(join(cwd, "wwdr.pem"), config.wwdrCert);
        try {
            const { stdout } = await run("openssl", [
                "cms", "-sign", "-binary", "-nosmimecap", "-outform", "DER", "-md", "sha256",
                "-in", "manifest.json", "-signer", "signer.pem", "-inkey", "key.pem", "-passin", "pass:",
                "-certfile", "wwdr.pem",
            ], { cwd, encoding: "buffer", windowsHide: true });
            return stdout;
        } catch (error) {
            // OpenSSL diagnostics and spawn metadata can contain operator-supplied values.
            if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new AppleWalletOpenSslUnavailableError();
            throw new Error("Apple Wallet manifest signing failed");
        }
    } finally {
        await rm(cwd, { recursive: true, force: true }).catch(() => {
            log({ module: "api", level: "warn" }, "Apple Wallet signing directory cleanup failed");
        });
    }
}

export async function createAppleWalletPass(card: WalletCard, config: AppleWalletConfig): Promise<Buffer> {
    const pass = {
        formatVersion: 1,
        passTypeIdentifier: config.passTypeId,
        teamIdentifier: config.teamId,
        organizationName: "Happier",
        serialNumber: `${card.kind}-${card.number}`,
        description: card.title,
        logoText: "Happier",
        backgroundColor: "rgb(17, 17, 17)",
        foregroundColor: "rgb(255, 255, 255)",
        labelColor: "rgb(200, 155, 60)",
        generic: {
            headerFields: [{ key: "card", value: card.title }],
            primaryFields: [{ key: "holder", value: card.holderName }],
            secondaryFields: card.since ? [{ key: "since", label: "SINCE", value: card.since }] : [],
        },
        barcodes: [{ format: "PKBarcodeFormatQR", message: card.qrUrl, messageEncoding: "utf-8" }],
    };
    const files = { "pass.json": Buffer.from(JSON.stringify(pass)), ...appleWalletIcons };
    const manifest = Buffer.from(JSON.stringify(Object.fromEntries(
        Object.entries(files).map(([name, bytes]) => [name, createHash("sha1").update(bytes).digest("hex")]),
    )));
    const signature = await signManifest(manifest, config);
    const zip = new ZipWriter(new Uint8ArrayWriter());
    for (const [name, bytes] of Object.entries({ ...files, "manifest.json": manifest, signature })) {
        await zip.add(name, new Uint8ArrayReader(bytes), { level: 0, useWebWorkers: false });
    }
    return Buffer.from(await zip.close());
}
