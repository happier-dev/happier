import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol";
import { ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { ExternalActionHttpErrorSchema, parseExternalActionResponseEnvelopeV1 } from "@happier-dev/protocol/actions";
import { MachinePoolListOutputV1Schema, MachinePoolPrivateViewV1Schema } from "@happier-dev/protocol/machines/pools/v1";

import type { Fastify as AppFastify } from "@/app/api/types";
import { executeAdmittedHomeDomainAction } from "@/app/api/routes/actions/executeAdmittedHomeDomainAction";
import { registerExternalActionRoutes } from "@/app/api/routes/actions/registerExternalActionRoutes";
import { registerMachinePoolRoutes } from "@/app/api/routes/machines/pools/registerMachinePoolRoutes";
import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import type { MachineDaemonPresenceSocketServer } from "@/app/machines/machineDaemonPresence";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { plainPrivateLabel, preparePlainAccountApiTokenLabel, storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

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
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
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

    it("keeps live finite worker selection with the caller, refuses service placement and allows Session placement", async () => {
        const owner = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: "{}", active: true } });
        const poolId = randomUUID();
        await db.machinePool.create({ data: {
            id: poolId, accountId: owner.id, name: storedPlainPrivateLabel("Build Workers"),
            members: { create: [{ machineId, priorityTier: 0, enabled: true }] },
        } });
        const pat = await auth.createApiToken({
            accountId: owner.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, "Pool resolve PAT"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ["machines.pools.resolve"] }, targets: null,
            }),
        });
        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async () => ({ kind: "placement_error", code: "target_required" }));
        const app = createTestApp(dispatch, presenceOf(owner.id, [machineId]));
        try {
            for (const purpose of ["finite", "service-start"] as const) {
                const response = await app.inject({
                    method: "POST", url: "/v1/actions/machines.pools.resolve",
                    headers: { authorization: `Bearer ${pat.token}` },
                    payload: { v: 1, requestId: purpose, input: { poolId, requestKey: purpose, purpose,
                        workspace: { serverId: "home", refId: "checkout" } } },
                });
                expect(response.statusCode).toBe(200);
                const execution = parseExternalActionResponseEnvelopeV1(response.json())?.execution;
                if (purpose === "finite") {
                    expect(execution).toMatchObject({
                        ok: true, result: { kind: "unavailable", poolId, reason: "no_available_machine" },
                    });
                } else {
                    expect(execution).toMatchObject({ ok: false, errorCode: "unsupported_action" });
                }
            }
            const response = await app.inject({
                method: "POST", url: "/v1/actions/machines.pools.resolve",
                headers: { authorization: `Bearer ${pat.token}` },
                payload: { v: 1, requestId: "session", input: { poolId, requestKey: "session", purpose: "session" } },
            });
            expect(response.statusCode).toBe(200);
            expect(parseExternalActionResponseEnvelopeV1(response.json())?.execution).toMatchObject({
                ok: true, result: { kind: "resolved", poolId, machineId },
            });
            expect(dispatch).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it("supports admitted Home-domain PAT create (sealed plain label), custodian-only delete, and cross-Team / non-member PAT get isolation", async () => {
        const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const teammate = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Build Team" } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: custodian.id, role: "admin" },
                { teamId: team.id, accountId: teammate.id, role: "member" },
            ],
        });
        const machineId = randomUUID();
        await db.machine.create({
            data: { id: machineId, accountId: custodian.id, metadata: "{}", active: true },
        });

        const makePoolPat = async (accountId: string, label: string, ids: readonly string[]) => (
            auth.createApiToken({
                accountId,
                tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(accountId, label),
                grant: ApiTokenGrantV1Schema.parse({
                    ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [...ids] },
                    targets: null,
                }),
            })
        );
        const custodianPat = await makePoolPat(custodian.id, "Custodian pool manage PAT", [
            "machines.pools.create",
            "machines.pools.get",
            "machines.pools.delete",
        ]);
        const teammatePat = await makePoolPat(teammate.id, "Teammate pool PAT", [
            "machines.pools.get",
            "machines.pools.delete",
        ]);
        const outsiderPat = await makePoolPat(outsider.id, "Outsider pool PAT", [
            "machines.pools.get",
        ]);

        const dispatch = vi.fn<ExternalActionDaemonDispatcher>(async () => ({
            kind: "placement_error",
            code: "target_required",
        }));
        const app = createTestApp(dispatch, presenceOf(custodian.id, [machineId]));
        // Test-only harness invoking the real admitted Home-domain dispatcher with a verified PAT request.
        app.post<{ Body: { actionId: "machines.pools.create" | "machines.pools.delete"; input: unknown } }>(
            "/__test/admitted-home-pool",
            {
                preHandler: [app.authenticate],
                config: { allowApiToken: true, allowScopedApiToken: true },
            },
            async (request, reply) => {
                const res = await executeAdmittedHomeDomainAction(
                    app,
                    request,
                    request.body.actionId,
                    request.body.input,
                );
                return reply.send(res);
            },
        );
        await app.ready();
        try {
            const poolId = randomUUID();

            // 1. Unsealed plaintext label is refused at Home HTTP binding.
            const unsealedCreate = await app.inject({
                method: "POST",
                url: "/__test/admitted-home-pool",
                headers: { authorization: `Bearer ${custodianPat.token}` },
                payload: {
                    actionId: "machines.pools.create",
                    input: {
                        poolId,
                        name: "Unsealed Pool Name",
                        audience: { kind: "team", teamId: team.id },
                        members: [{ machineId, priorityTier: 0, enabled: true }],
                    },
                },
            });
            expect(unsealedCreate.statusCode).toBe(200);
            expect(unsealedCreate.json()).toMatchObject({ ok: false, errorCode: "invalid_parameters" });

            // 2. Sealed plain label succeeds via admitted Home-domain create.
            const sealedCreate = await app.inject({
                method: "POST",
                url: "/__test/admitted-home-pool",
                headers: { authorization: `Bearer ${custodianPat.token}` },
                payload: {
                    actionId: "machines.pools.create",
                    input: {
                        poolId,
                        name: plainPrivateLabel("Team Builders"),
                        audience: { kind: "team", teamId: team.id },
                        members: [{ machineId, priorityTier: 0, enabled: true }],
                    },
                },
            });
            expect(sealedCreate.statusCode).toBe(200);
            expect(sealedCreate.json()).toMatchObject({
                ok: true,
                result: { pool: { id: poolId, revision: 0 } },
            });

            // 3. Team member PAT reads the Team-shared Pool via /v1/actions/machines.pools.get.
            const teammateGet = await app.inject({
                method: "POST",
                url: "/v1/actions/machines.pools.get",
                headers: { authorization: `Bearer ${teammatePat.token}` },
                payload: { v: 1, requestId: "team-member-get", input: { poolId } },
            });
            expect(teammateGet.statusCode).toBe(200);
            expect(parseExternalActionResponseEnvelopeV1(teammateGet.json())?.execution).toMatchObject({
                ok: true,
                result: { pool: { id: poolId } },
            });

            // 4. Cross-Team / non-member PAT fails closed with pool_not_found.
            const outsiderGet = await app.inject({
                method: "POST",
                url: "/v1/actions/machines.pools.get",
                headers: { authorization: `Bearer ${outsiderPat.token}` },
                payload: { v: 1, requestId: "outsider-get", input: { poolId } },
            });
            expect(outsiderGet.statusCode).toBe(200);
            expect(parseExternalActionResponseEnvelopeV1(outsiderGet.json())?.execution).toMatchObject({
                ok: false,
                errorCode: "pool_not_found",
            });

            // 5. Non-custodian Team member PAT cannot delete the Pool (custodian-only).
            const teammateDelete = await app.inject({
                method: "POST",
                url: "/__test/admitted-home-pool",
                headers: { authorization: `Bearer ${teammatePat.token}` },
                payload: {
                    actionId: "machines.pools.delete",
                    input: { poolId, expectedRevision: 0 },
                },
            });
            expect(teammateDelete.statusCode).toBe(200);
            expect(teammateDelete.json()).toMatchObject({ ok: false, errorCode: "pool_not_found" });

            // 6. Custodian PAT deletes the Pool cleanly.
            const custodianDelete = await app.inject({
                method: "POST",
                url: "/__test/admitted-home-pool",
                headers: { authorization: `Bearer ${custodianPat.token}` },
                payload: {
                    actionId: "machines.pools.delete",
                    input: { poolId, expectedRevision: 0 },
                },
            });
            expect(custodianDelete.statusCode).toBe(200);
            expect(custodianDelete.json()).toMatchObject({
                ok: true,
                result: { poolId, deleted: true },
            });

            expect(dispatch).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });
});
