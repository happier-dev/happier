import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { UsageAnalyticsQueryRequestSchema } from "@happier-dev/protocol/usage/usageAnalyticsContracts";

import { resolveTeamAuthenticationPolicyInTx } from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import { isEffectiveHomeAuthMethodActionEnabledInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { preflightDeleteIdentityProviderInstanceInTx } from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import { readAdmittedDeploymentReadScopeInTx } from "@/app/deployments/deploymentReadAuthorization";
import { listMachineCandidatesInTx } from "@/app/machines/machineAccess";
import { readAccountPlanInTx } from "@/app/plans/readAccountPlan";
import { seedCountedUsageEvents } from "@/app/usage/counted/usageCount.testkit";
import { settleUsageCount } from "@/app/usage/counted/usageCount";
import { captureUsageAnalyticsBatchInTx, projectUsageAnalyticsBatch } from "@/app/usage/query/readUsageAnalyticsBatch";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

async function measureMaxConcurrentTxOps<T>(run: () => Promise<T>): Promise<{ result: T; maxConcurrentTxOps: number }> {
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            if (req.transactionId !== undefined) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after: (req) => {
            if (req.transactionId !== undefined) {
                inFlightByTx.set(
                    req.transactionId,
                    Math.max(0, (inFlightByTx.get(req.transactionId) ?? 1) - 1),
                );
            }
        },
    });
    try {
        const result = await run();
        return { result, maxConcurrentTxOps };
    } finally {
        stop();
    }
}

describe("Wave-22 high-frequency plan, usage, deployment, machine, and auth interactive-tx serialization (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w22-plan-usage-auth-tx-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.usageEvent.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("serializes interactive-tx queries across plan, usage batch, deployment scope, machine candidates, and auth policy paths", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const sharer = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const team = await db.team.create({
            data: { name: "W22 Serial Team" },
        });
        const membership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
        });
        const group = await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Operators") },
        });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id },
        });

        const ownedMachine = await db.machine.create({
            data: { id: `m-owned-${randomUUID()}`, accountId: owner.id, metadata: "{}" },
        });
        const teamMachine = await db.machine.create({
            data: { id: `m-team-${randomUUID()}`, accountId: sharer.id, metadata: "{}" },
        });
        const groupMachine = await db.machine.create({
            data: { id: `m-group-${randomUUID()}`, accountId: sharer.id, metadata: "{}" },
        });
        await db.machineGrant.create({
            data: {
                machineId: teamMachine.id,
                principalKind: "team",
                teamId: team.id,
                accessLevel: "view",
                createdByAccountId: sharer.id,
            },
        });
        await db.machineGrant.create({
            data: {
                machineId: groupMachine.id,
                principalKind: "group",
                teamGroupId: group.id,
                accessLevel: "view",
                createdByAccountId: sharer.id,
            },
        });

        await seedCountedUsageEvents({
            data: {
                accountId: owner.id,
                observedAt: new Date(150),
                agentId: "codex",
                source: "runtime",
                scope: "turn_delta",
                inputTokens: 4,
                outputTokens: 3,
                totalTokens: 7,
            },
        });

        await settleUsageCount(owner.id);

        const provider = await db.identityProviderInstance.create({
            data: {
                id: `prov-${randomUUID()}`,
                ownerTeamId: null,
                kind: "workos_sso",
                displayName: "W22 WorkOS",
                enabled: true,
                config: { v: 1, kind: "workos_sso" },
            },
        });
        await db.accountIdentity.create({
            data: {
                accountId: owner.id,
                provider: provider.id,
                providerUserId: `sub-${randomUUID()}`,
            },
        });

        // 1. readAccountPlan.ts (3 waves: 4-way + 6-way + 4-way Promise.all -> 1)
        const plan = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readAccountPlanInTx(tx, {
                accountId: owner.id,
                env: {},
                bits: { plans: true, supporter: true, hostedVoice: false },
            }),
        ));
        expect(plan.result).not.toBeNull();
        expect(plan.result?.usage.pinnedSessions).toBe(0);
        expect(plan.result?.supporter.active).toBe(false);
        expect(plan.maxConcurrentTxOps).toBe(1);

        // 2. readUsageAnalyticsBatch.ts (eager priceCapture + 3-way Promise.all -> 1)
        const usageQuery = UsageAnalyticsQueryRequestSchema.parse({
            dateRange: { startMs: 100, endMs: 200 },
            includeMessageStats: true,
        });
        const usageCapture = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            captureUsageAnalyticsBatchInTx(tx, owner.id, [usageQuery]),
        ));
        const projectedUsage = await projectUsageAnalyticsBatch(usageCapture.result, [usageQuery], false);
        const [firstUsage] = projectedUsage.results;
        expect(firstUsage && "value" in firstUsage ? firstUsage.value.totals.tokens.total : null).toBe(7);
        expect(usageCapture.maxConcurrentTxOps).toBe(1);

        // 3. deploymentReadAuthorization.ts (2-way Promise.all in readAdmittedDeploymentReadScopeInTx -> 1)
        const readScope = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readAdmittedDeploymentReadScopeInTx(tx, {
                environmentId: "env-missing-w22",
                deploymentId: "dep-missing-w22",
            }),
        ));
        expect(readScope.result).toBeNull();
        expect(readScope.maxConcurrentTxOps).toBe(1);

        // 4. machineAccess.ts (4-way + 2-way Promise.all in listMachineCandidatesInTx -> 1)
        const candidates = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            listMachineCandidatesInTx(tx, owner.id),
        ));
        expect(new Set(candidates.result)).toEqual(new Set([ownedMachine.id, teamMachine.id, groupMachine.id]));
        expect(candidates.maxConcurrentTxOps).toBe(1);

        // 5. identityProviderInstanceLifecycle.ts (2-way Promise.all in removal blockers -> 1)
        const preflight = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            preflightDeleteIdentityProviderInstanceInTx(tx, {
                id: provider.id,
                owner: { kind: "home" },
                expectedRevision: provider.revision,
            }),
        ));
        expect(preflight.result.status).toBe("ready");
        if (preflight.result.status === "ready") {
            expect(preflight.result.identityCount).toBe(1);
            expect(preflight.result.connectionCount).toBe(0);
            expect(preflight.result.affectedAccountIds).toEqual([owner.id]);
        }
        expect(preflight.maxConcurrentTxOps).toBe(1);

        // 6. resolveTeamAuthenticationPolicy.ts (3-way Promise.all in captureTeamAuthenticationPolicyFactsBatchInTx -> 1)
        const teamPolicy = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            resolveTeamAuthenticationPolicyInTx(tx, {
                env: {},
                teamId: team.id,
                policy: {
                    v: 1,
                    mode: "restricted",
                    accepted: [
                        { kind: "home_method", methodId: provider.id },
                        { kind: "team_connection", connectionId: "conn-missing-w22" },
                    ],
                },
            }),
        ));
        expect(teamPolicy.result.resolution.status).toBe("restricted");
        if (teamPolicy.result.resolution.status === "restricted") {
            expect(teamPolicy.result.resolution.choices).toHaveLength(2);
        }
        expect(teamPolicy.maxConcurrentTxOps).toBe(1);

        // 7. effectiveHomeAuthMethods.ts (4-way Promise.all in isEffectiveHomeAuthMethodActionEnabledInTx -> 1)
        const authEnabled = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            isEffectiveHomeAuthMethodActionEnabledInTx(tx, {
                env: {},
                methodId: provider.id,
                actionId: "provision",
                admission: {
                    kind: "team_jit_identity",
                    teamId: team.id,
                    providerId: provider.id,
                    connectionId: "conn-missing-w22",
                    connectionRevision: 1,
                    admissionMode: "jit",
                    authAttemptId: "attempt-w22-0001",
                },
            }),
        ));
        expect(authEnabled.result).toBe(false);
        expect(authEnabled.maxConcurrentTxOps).toBe(1);
    });
});
