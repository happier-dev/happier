import { readStoredHomeSettingsForStartup, setHomeSettings } from "@/app/home/settings/homeSettings";
import { clearRuntimeHomeBaseEnv, freezeRuntimeHomeBaseEnv, loadStartupHomeEnv } from "@/app/home/settings/startupHomeEnv";
import { db } from "@/storage/db";

/** Stage a real Home settings save while the disposable SQLite Home still runs the old gateway. */
export async function withPendingCertificateGatewayWithdrawal(accountId: string, run: () => Promise<void>): Promise<void> {
    const owner = await db.account.create({ data: { homeRole: "owner", publicKey: crypto.randomUUID() } });
    const deployment = {
        ...process.env,
        HAPPIER_SERVER_TRUST_PROXY: undefined,
        HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
        HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
        HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
    };
    const saveProxy = (expectedRevision: number, value: string) => setHomeSettings({
        actorAccountId: owner.id,
        write: { expectedRevision, values: { HAPPIER_SERVER_TRUST_PROXY: value } },
    });
    try {
        await loadStartupHomeEnv({ env: { ...deployment }, readStored: readStoredHomeSettingsForStartup, log: () => {} });
        const initial = await saveProxy(0, "127.0.0.1");
        if (initial.status !== "applied") throw new Error(`Gateway setup failed: ${initial.status}`);
        const startup = await loadStartupHomeEnv({ env: { ...deployment }, readStored: readStoredHomeSettingsForStartup, log: () => {} });
        freezeRuntimeHomeBaseEnv(startup.env);
        await db.accountIdentity.create({ data: {
            accountId, provider: "mtls", providerUserId: `${accountId}@example.test`, eligibilityStatus: "eligible",
        } });
        const saved = await saveProxy(1, "false");
        if (saved.status !== "applied") throw new Error(`Gateway withdrawal save failed: ${saved.status}`);
        await run();
    } finally {
        clearRuntimeHomeBaseEnv();
        await loadStartupHomeEnv({ env: {}, readStored: async () => ({ values: {}, secrets: {} }), log: () => {} });
        await db.accountIdentity.deleteMany({ where: { accountId, provider: "mtls" } });
        await db.homeSettings.deleteMany({ where: { id: "home" } });
        await db.account.delete({ where: { id: owner.id } });
    }
}
