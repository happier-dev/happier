import { afterAll, beforeAll, expect, it } from "vitest";

import { linkIdentityInTx } from "@/app/auth/providers/accountIdentityLifecycle";
import { projectMtlsIdentity } from "@/app/auth/providers/mtls/mtlsIdentity";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { db, isPrismaErrorCode } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { readHomeConfigEnvInTx, readHomeSettingsInTx, setHomeSettings } from "./homeSettings";
import { checkMtlsMappingQueryPlan, seedUnrelatedIdentityRowsForMappingPlan } from "./mtlsMappingQueryPlan.testkit";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) throw new Error("Run with the disposable DB-contract harness");
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-mtls-mapping-", initEncrypt: true });
});

afterAll(async () => await harness?.close());

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}

it("keeps the active resolution rule consistent with stored bindings during concurrent certificate enrollment", async () => {
    const owner = await db.account.create({ data: { homeRole: "owner", encryptionMode: "plain" } });
    const first = await db.account.create({ data: { encryptionMode: "plain" } });
    const enrolling = await db.account.create({ data: { encryptionMode: "plain" } });
    const source = "HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE";
    const format = "HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FORMAT";
    const actor = { actorAccountId: owner.id };
    expect(await setHomeSettings({ ...actor, write: {
        expectedRevision: 0, values: { [source]: "san_email", [format]: "rfc9440_client_cert" },
    } })).toMatchObject({ status: "applied", projection: { revision: 1 } });

    const profile = (name: string, rid: number) => ({
        evidence: "verified_leaf_v1" as const,
        email: `${name}@example.test`,
        issuer: "CN=Example CA",
        directorySid: `S-1-5-21-10-20-30-${rid}`,
        fingerprint: null,
        subject: null,
        upn: null,
    });
    const firstProfile = profile("alice", 1100);
    const enrollmentProfile = profile("bob", 1101);
    await inTx(tx => linkIdentityInTx(tx, {
        accountId: first.id, provider: "mtls",
        providerUserId: firstProfile.email, providerLogin: firstProfile.email, profile: firstProfile, showOnProfile: false,
    }));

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
