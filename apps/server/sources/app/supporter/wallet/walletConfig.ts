export interface AppleWalletConfig {
    passTypeId: string;
    teamId: string;
    signerCert: string;
    signerKey: string;
    wwdrCert: string;
}

export interface GoogleWalletConfig {
    issuerId: string;
    serviceAccountEmail: string;
    privateKey: string;
}

function readPem(value: string | undefined): string | undefined {
    return value?.replaceAll("\\n", "\n").trim();
}

/** Both issuance and the plan response use the same credential completeness check. */
export function readWalletConfig(env: NodeJS.ProcessEnv): {
    apple: AppleWalletConfig | null;
    google: GoogleWalletConfig | null;
} {
    const passTypeId = env.APPLE_WALLET_PASS_TYPE_ID?.trim();
    const teamId = env.APPLE_WALLET_TEAM_ID?.trim();
    const signerCert = readPem(env.APPLE_WALLET_SIGNER_CERT_PEM);
    const signerKey = readPem(env.APPLE_WALLET_SIGNER_KEY_PEM);
    const wwdrCert = readPem(env.APPLE_WALLET_WWDR_CERT_PEM);
    const issuerId = env.GOOGLE_WALLET_ISSUER_ID?.trim();
    const serviceAccountEmail = env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL?.trim();
    const privateKey = readPem(env.GOOGLE_WALLET_PRIVATE_KEY_PEM);

    return {
        apple: passTypeId && teamId && signerCert && signerKey && wwdrCert
            ? { passTypeId, teamId, signerCert, signerKey, wwdrCert }
            : null,
        google: issuerId && serviceAccountEmail && privateKey ? { issuerId, serviceAccountEmail, privateKey } : null,
    };
}
