import { afterAll, beforeAll, expect, it } from "vitest";

import { finalizeMtlsAuthenticationInTx } from "@/app/auth/providers/mtls/finalizeMtlsAuthentication";
import { linkIdentityInTx } from "@/app/auth/providers/accountIdentityLifecycle";
import { projectMtlsIdentity } from "@/app/auth/providers/mtls/mtlsIdentity";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { db, isPrismaErrorCode } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { readHomeConfigEnvAndPolicyInTx, readHomeConfigEnvInTx, readHomeSettingsInTx, setHomeSettings } from "./homeSettings";
import { mappingCertificateFormat, readMappingCertificateProfiles } from "./mtlsMappingEvidence.testkit";
import { checkMtlsMappingQueryPlan, seedUnrelatedIdentityRowsForMappingPlan } from "./mtlsMappingQueryPlan.testkit";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) throw new Error("Run with the disposable DB-contract harness");
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-mtls-mapping-", initAuth: true, initEncrypt: true });
});

afterAll(async () => await harness?.close());

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}

it.each(["sequential", "concurrent"] as const)("records the default mapping once across two %s certificate enrollments", async order => {
    const base = {
        HAPPIER_FEATURE_AUTH_MTLS__ENABLED: "1",
        HAPPIER_FEATURE_AUTH_MTLS__MODE: "forwarded",
        HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: "1",
        HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: "1",
        HAPPIER_SERVER_TRUST_PROXY: "127.0.0.1",
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
    };
    const emails = ["first@example.test", "next@example.test"];
    const bothReadSettings = deferred();
    let initialReads = 0;
    const enroll = (email: string) => inTx(async tx => {
        const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx, base);
        if (order === "concurrent" && ++initialReads <= 2) {
            if (initialReads === 2) bothReadSettings.resolve();
            await bothReadSettings.promise;
        }
        const identity = projectMtlsIdentity({
            email, upn: null, subject: null, fingerprint: null, issuer: null,
        }, readAuthMtlsFeatureEnv(env));
        if (!identity) throw new Error("expected a certificate identity");
        return await finalizeMtlsAuthenticationInTx(tx, { env, homeGovernancePolicy, identity, requestIp: "127.0.0.1" });
    }, { isolationLevel: "Serializable" }).catch(error => {
        bothReadSettings.resolve();
        throw error;
    });

    try {
        if (order === "concurrent") {
            const results = await Promise.allSettled(emails.map(enroll));
            for (const result of results) {
                if (result.status === "rejected") throw result.reason;
                expect(result.value).toHaveProperty("accountId");
            }
        } else {
            expect(await enroll(emails[0]!)).toHaveProperty("accountId");
            expect((await inTx(readHomeSettingsInTx)).revision).toBe(1);
            expect(await enroll(emails[1]!)).toHaveProperty("accountId");
        }
        expect(await inTx(readHomeSettingsInTx)).toMatchObject({ revision: 1, values: {
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: "san_email",
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT: "legacy_headers",
        } });
        expect(await db.accountIdentity.count({ where: { provider: "mtls", providerUserId: { in: emails } } })).toBe(2);
    } finally {
        await db.accountIdentity.deleteMany({ where: { provider: "mtls", providerUserId: { in: emails } } });
        await db.homeSettings.deleteMany();
    }
});

it("keeps the active resolution rule consistent with stored bindings during concurrent certificate enrollment", async () => {
    const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
    const first = await db.account.create({ data: { encryptionMode: "plain" } });
    const enrolling = await db.account.create({ data: { encryptionMode: "plain" } });
    const source = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
    const format = "HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT";
    const actor = { actorAccountId: owner.id };
    expect(await setHomeSettings({ ...actor, write: {
        expectedRevision: 0, values: { [source]: "san_email", [format]: mappingCertificateFormat },
    } })).toMatchObject({ status: "applied", projection: { revision: 1 } });

    const { original: firstProfile, replacement: enrollmentProfile } = readMappingCertificateProfiles();
    await inTx(async tx => {
        const env = await readHomeConfigEnvInTx(tx);
        const identity = projectMtlsIdentity(firstProfile, readAuthMtlsFeatureEnv(env));
        if (!identity) throw new Error("expected the first certificate identity under the saved rule");
        await linkIdentityInTx(tx, { accountId: first.id, provider: "mtls", ...identity, showOnProfile: false });
    });

    await seedUnrelatedIdentityRowsForMappingPlan();
    const provider = process.env.HAPPIER_DB_PROVIDER;
    if (provider !== "postgres" && provider !== "mysql") throw new Error("Expected an isolated hosted database");
    const write = { expectedRevision: 1, values: { [source]: "ad_sid" } };
    await checkMtlsMappingQueryPlan(provider, { ...actor, write }, 1);
    const preview = await setHomeSettings({ ...actor, write });
    if (preview.status !== "mtls_mapping_review" || !preview.review.confirmation) throw new Error("expected a confirmable proposal");
    const mtlsMappingConfirmation = preview.review.confirmation;

    const observed = deferred();
    const allowEnrollment = deferred();
    const enrollment = inTx(async tx => {
        const env = await readHomeConfigEnvInTx(tx);
        const identity = projectMtlsIdentity(enrollmentProfile, readAuthMtlsFeatureEnv(env));
        if (!identity) throw new Error("expected certificate identity under the admitted rule");
        observed.resolve();
        await allowEnrollment.promise;
        await linkIdentityInTx(tx, { accountId: enrolling.id, provider: "mtls", ...identity, showOnProfile: false });
        return "applied" as const;
    }, { isolationLevel: "Serializable" }).catch(error => {
        if (isPrismaErrorCode(error, "P2034")) return "revision_conflict" as const;
        throw error;
    });

    try {
        await Promise.race([observed.promise, enrollment.then(() => { throw new Error("enrollment ended before reading the active rule"); })]);
        const apply = setHomeSettings({ ...actor, write: { ...write, mtlsMappingConfirmation } });
        allowEnrollment.resolve();
        const [settings, linked] = await Promise.all([apply, enrollment]);
        expect(["applied", "revision_conflict"]).toContain(settings.status);
        expect(settings.status === "applied" || linked === "applied").toBe(true);

        const saved = await inTx(readHomeSettingsInTx);
        const isMigrated = saved.revision === 2;
        expect(saved.values[source]).toBe(isMigrated ? "ad_sid" : "san_email");
        const rows = await db.accountIdentity.findMany({ where: { provider: "mtls" }, orderBy: { providerUserId: "asc" } });
        const expected = [[first.id, isMigrated ? firstProfile.directorySid : firstProfile.email]];
        if (linked === "applied") expected.push([enrolling.id, isMigrated ? enrollmentProfile.directorySid : enrollmentProfile.email]);
        expect(rows.map(row => [row.accountId, row.providerUserId])).toEqual(expected);
    } finally {
        allowEnrollment.resolve();
        await Promise.allSettled([enrollment]);
    }
});
