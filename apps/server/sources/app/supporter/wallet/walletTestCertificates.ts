import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { AppleWalletConfig } from "./walletConfig";

export function createWalletTestCertificates(directory: string): {
    config: AppleWalletConfig;
    openssl: (args: string[]) => Buffer;
} {
    const openssl = (args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: ["ignore", "pipe", "pipe"] });
    openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=Wallet Test CA", "-keyout", "ca-key.pem", "-out", "ca.pem"]);
    openssl(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=Wallet Test Signer", "-keyout", "signer-key.pem", "-out", "signer.csr"]);
    openssl(["x509", "-req", "-in", "signer.csr", "-CA", "ca.pem", "-CAkey", "ca-key.pem", "-CAcreateserial", "-days", "1", "-out", "signer.pem"]);

    const pem = (name: string) => readFileSync(join(directory, name), "utf8");
    return {
        config: {
            passTypeId: "pass.dev.happier.test",
            teamId: "TEAM",
            signerCert: pem("signer.pem"),
            signerKey: pem("signer-key.pem"),
            wwdrCert: pem("ca.pem"),
        },
        openssl,
    };
}
