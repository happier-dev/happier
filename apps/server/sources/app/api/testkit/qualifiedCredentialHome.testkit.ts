import { db } from "@/storage/db";
import { createAccountTokenForTests, createLightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { registerQualifiedConnectedAccountCredentialRoutesV4 } from "../routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4";
import { createAuthenticatedTestApp } from "./sqliteFastify";

export async function startQualifiedCredentialHome() {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: "account-home-health-parity-",
        initAuth: true,
        initEncrypt: true,
        env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "none",
        },
    });
    const home = createAuthenticatedTestApp({ authentication: "real" });
    const close = async () => {
        try {
            await home.close();
        } finally {
            await harness.close();
        }
    };
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user" });
        registerQualifiedConnectedAccountCredentialRoutesV4(home);
        const origin = await home.listen({ host: "127.0.0.1", port: 0 });
        return { origin, token, close };
    } catch (error) {
        await close();
        throw error;
    }
}
