import { SERVER_CONFIG } from "@happier-dev/protocol/serverConfig/registry";
import { readServerConfig, type ServerConfigEnv } from "@happier-dev/protocol/serverConfig/serverConfigCodec";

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
export function readWalletConfig(env: ServerConfigEnv): {
    apple: AppleWalletConfig | null;
    google: GoogleWalletConfig | null;
} {
    const passTypeId = readServerConfig(env, SERVER_CONFIG.APPLE_WALLET_PASS_TYPE_ID);
    const teamId = readServerConfig(env, SERVER_CONFIG.APPLE_WALLET_TEAM_ID);
    const signerCert = readPem(readServerConfig(env, SERVER_CONFIG.APPLE_WALLET_SIGNER_CERT_PEM));
    const signerKey = readPem(readServerConfig(env, SERVER_CONFIG.APPLE_WALLET_SIGNER_KEY_PEM));
    const wwdrCert = readPem(readServerConfig(env, SERVER_CONFIG.APPLE_WALLET_WWDR_CERT_PEM));
    const issuerId = readServerConfig(env, SERVER_CONFIG.GOOGLE_WALLET_ISSUER_ID);
    const serviceAccountEmail = readServerConfig(env, SERVER_CONFIG.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL);
    const privateKey = readPem(readServerConfig(env, SERVER_CONFIG.GOOGLE_WALLET_PRIVATE_KEY_PEM));

    return {
        apple: passTypeId && teamId && signerCert && signerKey && wwdrCert
            ? { passTypeId, teamId, signerCert, signerKey, wwdrCert }
            : null,
        google: issuerId && serviceAccountEmail && privateKey ? { issuerId, serviceAccountEmail, privateKey } : null,
    };
}
