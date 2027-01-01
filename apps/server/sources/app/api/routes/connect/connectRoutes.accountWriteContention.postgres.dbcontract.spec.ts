import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db, initDbPostgres } from "@/storage/db";
import { waitForBlockedBy } from "@/storage/dbcontract/waitForBlockedBy";
import { inAccountWriteTx } from "@/storage/inAccountWriteTx";
import type { Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import type { Fastify } from "../../types";
import { connectRoutes } from "./connectRoutes";
import { mutateConnectedServiceCredentialInTx } from "./credentials/mutation";
import {
    closeProviderAccountUsageTrackedApps,
    createProviderAccountUsageTestApp,
    createUsageSnapshot,
    createV3ProviderAccountUsagePayload,
} from "./providerAccountUsageTestkit";

const serviceId = "openai-codex";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("connected-service account write ordering", () => {
    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL for DB contract test");
        initDbPostgres();
        await db.$connect();
    });
    beforeEach(() => {
        vi.stubEnv("HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED", "true");
        vi.stubEnv("HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED", "true");
        vi.stubEnv("HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_FALLBACK__ENABLED", "true");
        vi.stubEnv("HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED", "true");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE", "plain");
    });
    afterEach(async () => {
        vi.unstubAllEnvs();
        await closeProviderAccountUsageTrackedApps();
    });
    afterAll(async () => { await db.$disconnect(); });

    async function setup() {
        const { id: accountId } = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const app: Fastify = createProviderAccountUsageTestApp();
        connectRoutes(app);
        await app.ready();
        return { accountId, app, headers: { "x-test-user-id": accountId } };
    }

    async function finishPrecedingWrite<T>(
        accountId: string,
        write: (tx: Tx) => Promise<void>,
        request: () => Promise<T>,
    ): Promise<T> {
        let pending: Promise<T> | undefined;
        try {
            await inAccountWriteTx(accountId, async (tx) => {
                await write(tx);
                pending = request();
                void pending.catch(() => {});
                await waitForBlockedBy(tx);
            });
        } catch (error) {
            await pending?.catch(() => {});
            throw error;
        }
        if (!pending) throw new Error("The contending request did not start");
        return await pending;
    }

    it("rejects a linked observation for the credential identity replaced while it waits", async () => {
        const { accountId, app, headers } = await setup();
        const observedAt = Date.now() - 1_000;
        const previousSnapshot = createUsageSnapshot({ fetchedAt: observedAt });
        const oldIdentity = previousSnapshot.recordKey.accountSubjectId;
        await db.serviceAccountToken.create({
            data: {
                accountId,
                vendor: serviceId,
                profileId: "work",
                token: Buffer.from("old-token"),
                metadata: { kind: "oauth", providerAccountId: oldIdentity },
            },
        });
        const url = `/v3/connect/provider-account-usage/${previousSnapshot.recordId}`;
        const earlier = await app.inject({
            method: "POST",
            url,
            headers,
            payload: createV3ProviderAccountUsagePayload({ snapshot: previousSnapshot }),
        });
        expect(earlier.statusCode, earlier.body).toBe(200);

        const snapshot = createUsageSnapshot({ fetchedAt: observedAt + 1 });
        const response = await finishPrecedingWrite(accountId, async (tx) => {
            // A lock on the existing observation lets PostgreSQL expose the old publisher's
            // snapshot before the new credential commits, without mutating that observation.
            await tx.$queryRaw`
                SELECT "id" FROM "ProviderAccountUsageRecord"
                WHERE "accountId" = ${accountId} AND "recordId" = ${snapshot.recordId}
                FOR NO KEY UPDATE
            `;
            const providerAccountId = "acct_replacement";
            await expect(mutateConnectedServiceCredentialInTx(tx, {
                accountId,
                serviceId,
                profileId: "work",
                token: Buffer.from("new-token"),
                metadata: { v: 3, storage: "plain_json_v1", kind: "oauth", providerEmail: null, providerAccountId },
                expiresAt: null,
                storageMode: "plain",
                incomingIdentity: { providerAccountId },
                allowProviderIdentityChange: true,
            })).resolves.toMatchObject({ status: "written" });
        }, () => app.inject({
            method: "POST",
            url,
            headers,
            payload: {
                ...createV3ProviderAccountUsagePayload({ snapshot }),
                source: { serviceId, profileId: "work", bindingKind: "profile" },
            },
        }));

        expect(response.statusCode, response.body).toBe(400);
        expect(response.json()).toMatchObject({ reason: "connected_service_usage_source_incompatible" });
        expect(await db.connectedServiceUsageSource.count({ where: { accountId } })).toBe(0);
    });

    it("honors a member cooldown committed while a pool patch waits on the Account", async () => {
        const { accountId, app, headers } = await setup();
        const groupId = "team";
        const groupUrl = `/v3/connect/${serviceId}/groups`;
        for (const profileId of ["work", "backup"]) {
            await db.serviceAccountToken.create({
                data: { accountId, vendor: serviceId, profileId, token: Buffer.from(profileId) },
            });
        }
        const created = await app.inject({
            method: "POST",
            url: groupUrl,
            headers,
            payload: { groupId, members: [{ profileId: "work" }, { profileId: "backup" }], activeProfileId: "backup" },
        });
        expect(created.statusCode, created.body).toBe(200);

        const resetAtMs = Date.now() + 60_000;
        const groupKey = { accountId, vendor: serviceId, groupId };
        const response = await finishPrecedingWrite(accountId, async (tx) => {
            await tx.connectedServiceAuthGroupMember.update({
                where: { accountId_vendor_groupId_profileId: { ...groupKey, profileId: "work" } },
                data: { stateJson: JSON.stringify({ quotaExhaustedUntilMs: resetAtMs }) },
            });
            await tx.connectedServiceAuthGroup.update({
                where: { accountId_vendor_groupId: groupKey },
                data: { runtimeStateRevision: { increment: 1 } },
            });
        }, () => app.inject({
            method: "PATCH",
            url: `${groupUrl}/${groupId}`,
            headers,
            payload: { activeProfileId: "work", expectedGeneration: 0 },
        }));

        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: "connect_group_profile_runtime_cooldown", resetAtMs });
        expect(await db.connectedServiceAuthGroup.findUniqueOrThrow({
            where: { accountId_vendor_groupId: groupKey },
        })).toMatchObject({ activeProfileId: "backup", generation: 0, runtimeStateRevision: 1 });
    });

    it("returns not found when another pool delete commits first", async () => {
        const { accountId, app, headers } = await setup();
        const groupId = "team";
        const groupKey = { accountId, vendor: serviceId, groupId };
        await db.connectedServiceAuthGroup.create({
            data: { ...groupKey, policyJson: "{}" },
        });

        const response = await finishPrecedingWrite(accountId, async (tx) => {
            await tx.connectedServiceAuthGroup.delete({ where: { accountId_vendor_groupId: groupKey } });
        }, () => app.inject({ method: "DELETE", url: `/v3/connect/${serviceId}/groups/${groupId}`, headers }));

        expect(response.statusCode, response.body).toBe(404);
        expect(response.json()).toEqual({ error: "connect_group_not_found" });
    });
});
