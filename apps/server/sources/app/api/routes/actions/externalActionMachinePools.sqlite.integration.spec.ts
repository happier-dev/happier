import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol";
import { ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { ExternalActionHttpErrorSchema, parseExternalActionResponseEnvelopeV1 } from "@happier-dev/protocol/actions";
import { MachinePoolListOutputV1Schema, MachinePoolPrivateViewV1Schema } from "@happier-dev/protocol/machines/pools/v1";

import type { Fastify as AppFastify } from "@/app/api/types";
import { registerExternalActionRoutes } from "@/app/api/routes/actions/registerExternalActionRoutes";
import { registerMachinePoolRoutes } from "@/app/api/routes/machines/pools/registerMachinePoolRoutes";
import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import type { MachineDaemonPresenceSocketServer } from "@/app/machines/machineDaemonPresence";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { preparePlainAccountApiTokenLabel, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

function presenceOf(accountId: string, connectedMachineIds: readonly string[]): MachineDaemonPresenceSocketServer {
    return {
        in: () => ({
            fetchSockets: async () => connectedMachineIds.map((machineId) => ({
                data: { clientType: "machine-scoped", userId: accountId, machineId },
            })),
        }),
    };
}

function createTestApp(
    dispatch: ExternalActionDaemonDispatcher,
    io: MachineDaemonPresenceSocketServer,
): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    registerMachinePoolRoutes(typed, { io });
    registerExternalActionRoutes(typed, { dispatch });
    return typed;
}

describe("External Action Machine Pool Home-domain dispatch (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-external-action-machine-pools-",
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                HAPPIER_FEATURE_MACHINES_POOLS__ENABLED: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.machinePoolMember.deleteMany(),
            () => db.machinePool.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountApiToken.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("executes targetless Account-scoped machines.pools.get and machines.pools.list for a read-only PAT while enforcing cross-Account isolation and PAT action scope", async () => {
        const owner = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const foreign = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const machineId = randomUUID();
        await db.machine.create({
            data: { id: machineId, accountId: owner.id, metadata: "{}", active: true },
        });
        const poolId = randomUUID();
        await db.machinePool.create({
            data: {
                id: poolId,
                accountId: owner.id,
                name: storedPlainPrivateLabel("Build Workers"),
                members: {
                    create: [{ machineId, priorityTier: 0, enabled: true }],
                },
            },
        });

        const ownerReadPat = await auth.createApiToken({
            accountId: owner.id,
            tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, "Pools read PAT"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ["machines.pools.list", "machines.pools.get"] },
                targets: null,
            }),
        });
        const ownerListOnlyPat = await auth.createApiToken({
            accountId: owner.id,
            tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, "Pools list-only PAT"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ["machines.pools.list"] },
                targets: null,
            }),
        });
        const foreignReadPat = await auth.createApiToken({
            accountId: foreign.id,
            tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(foreign.id, "Foreign pools read PAT"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ["machines.pools.list", "machines.pools.get"] },
                targets: null,
            }),
        });

        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async () => ({
            kind: "placement_error",
            code: "target_required",
        }));
        const app = createTestApp(dispatch, presenceOf(owner.id, [machineId]));
        await app.ready();
        try {
            // 1. Account-targeted read-only PAT executes targetless machines.pools.get on Home directly.
            const getRes = await app.inject({
                method: "POST",
                url: "/v1/actions/machines.pools.get",
                headers: { authorization: `Bearer ${ownerReadPat.token}` },
                payload: { v: 1, requestId: "pool-get-owned", input: { poolId } },
            });
            expect(getRes.statusCode).toBe(200);
            const parsedGet = parseExternalActionResponseEnvelopeV1(getRes.json());
            expect(parsedGet).not.toBeNull();
            expect(parsedGet?.execution.ok).toBe(true);
            if (!parsedGet || !parsedGet.execution.ok) throw new Error("Expected owned pool get to succeed");
            const poolView = MachinePoolPrivateViewV1Schema.parse(parsedGet.execution.result);
            expect(poolView.pool.id).toBe(poolId);
            expect(poolView.pool.members).toEqual([
                { machineId, priorityTier: 0, enabled: true, state: "connected" },
            ]);
            expect(poolView.availability).toEqual({ state: "known", connectedCount: 1, enabledCount: 1 });

            // 2. Account-targeted read-only PAT executes targetless machines.pools.list on Home directly.
            const listRes = await app.inject({
                method: "POST",
                url: "/v1/actions/machines.pools.list",
                headers: { authorization: `Bearer ${ownerReadPat.token}` },
                payload: { v: 1, requestId: "pool-list-owned", input: {} },
            });
            expect(listRes.statusCode).toBe(200);
            const parsedList = parseExternalActionResponseEnvelopeV1(listRes.json());
            expect(parsedList?.execution.ok).toBe(true);
            if (!parsedList || !parsedList.execution.ok) throw new Error("Expected owned pool list to succeed");
            const listed = MachinePoolListOutputV1Schema.parse(parsedList.execution.result);
            expect(listed.pools.map((entry) => entry.pool.id)).toEqual([poolId]);

            // 3. Cross-Account PAT calling machines.pools.get on another Account's Pool fails closed with pool_not_found.
            const crossRes = await app.inject({
                method: "POST",
                url: "/v1/actions/machines.pools.get",
                headers: { authorization: `Bearer ${foreignReadPat.token}` },
                payload: { v: 1, requestId: "pool-get-foreign", input: { poolId } },
            });
            expect(crossRes.statusCode).toBe(200);
            const parsedCross = parseExternalActionResponseEnvelopeV1(crossRes.json());
            expect(parsedCross?.execution).toMatchObject({
                ok: false,
                errorCode: "pool_not_found",
            });

            // 4. PAT without machines.pools.get scope fails closed with credential_scope_denied.
            const deniedRes = await app.inject({
                method: "POST",
                url: "/v1/actions/machines.pools.get",
                headers: { authorization: `Bearer ${ownerListOnlyPat.token}` },
                payload: { v: 1, requestId: "pool-get-unscoped", input: { poolId } },
            });
            expect(deniedRes.statusCode).toBe(403);
            const parsedDenied = ExternalActionHttpErrorSchema.parse(deniedRes.json());
            expect(parsedDenied.error).toBe("credential_scope_denied");

            // 5. Direct HTTP call with PAT to /v1/machines/pools/get remains refused (no raw PAT bypass).
            const directRes = await app.inject({
                method: "POST",
                url: "/v1/machines/pools/get",
                headers: { authorization: `Bearer ${ownerReadPat.token}` },
                payload: { poolId },
            });
            expect(directRes.statusCode).toBe(403);
            expect(directRes.json()).toEqual({ error: "present_user_required" });

            // None of the Account-scoped Home-domain Pool calls should ever reach the daemon dispatcher.
            expect(dispatch).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });
});
