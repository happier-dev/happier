import { randomUUID } from "node:crypto";

import { HAPPIER_CLOUD_PLANS_CATALOG_V1, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import {
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from "@happier-dev/protocol/machines/machineStoredContent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { admitAutomationRunTx } from "@/app/automations/automationRunAdmissionService";
import {
    createMachineWithInstallationIdentityInTx,
    MachineRegistrationLimitError,
} from "@/app/machines/machineMutations";
import {
    admitAutomationConcurrentRunInTx,
    admitConcurrentInteractiveRunInTx,
    admitRegisteredPersistentMachineInTx,
} from "@/app/plans/accountPlanEntitlement";
import { getPlanQuotaSnapshot } from "@/app/plans/planQuotaSnapshot";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { applySessionTurnMutation } from "@/app/session/sessionWriteService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const DAY_MS = 86_400_000;

describe("Live production wiring of hosted plan caps (machines, interactive runs, concurrent automations)", () => {
    let harness: LightSqliteHarness;
    const savedPlansConfig = process.env.HAPPIER_PLANS__CONFIG;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-hosted-cap-wiring-" });
    }, 120_000);

    beforeEach(async () => {
        await harness.resetDbTables([
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.sessionTurnMutationReceipt.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
    });

    afterEach(() => {
        if (savedPlansConfig === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
        else process.env.HAPPIER_PLANS__CONFIG = savedPlansConfig;
    });

    afterAll(async () => {
        await harness.close();
    });

    it("shares the Cloud Team machine allowance across seated members at registration", async () => {
        process.env.HAPPIER_PLANS__CONFIG = 'cloud';
        const [first, second, personalPro] = await Promise.all([
            db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain', plan: 'pro' } }),
        ]);
        const team = await db.team.create({ data: { name: 'Cloud machine quota', paidSeats: 3 } });
        await db.teamMembership.createMany({ data: [first, second, personalPro].map(account => ({
            accountId: account.id, teamId: team.id, status: 'active', role: 'member',
        })) });
        const perSeat = HAPPIER_CLOUD_PLANS_CATALOG_V1.team.registeredPersistentMachinesPerSeat;
        const limit = team.paidSeats * perSeat;
        const machines = [
            ...Array.from({ length: limit - perSeat + 1 }, () => first.id),
            ...Array.from({ length: perSeat - 2 }, () => second.id),
            personalPro.id,
        ];
        await db.machine.createMany({ data: machines.map(accountId => ({
            id: randomUUID(), accountId, kind: 'persistent', metadata: encodePlainMachineStoredContent({ host: 'seeded' }),
        })) });
        const register = (accountId: string) => inTx(tx => createMachineWithInstallationIdentityInTx(tx, {
            accountId, machineId: randomUUID(), kind: 'persistent',
            metadata: encodePlainMachineStoredContent({ host: 'new' }),
            daemonState: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            installationIdentity: null, contentPublicKeyFingerprint: null, replacementReason: 'test',
        }));

        const results = await Promise.allSettled([register(first.id), register(second.id)]);
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
        expect(results.filter(result => result.status === "rejected")).toMatchObject([
            { reason: { code: 'registered_persistent_machines_limit', limit, current: limit } },
        ]);
        expect(await db.machine.count({ where: { accountId: { in: [first.id, second.id] } } })).toBe(limit);
        expect((await getPlanQuotaSnapshot({ accountId: second.id, env: process.env }))?.live?.connectedMachines).toBe(limit);
        expect((await getPlanQuotaSnapshot({ accountId: personalPro.id, env: process.env }))?.live?.connectedMachines).toBe(1);
        expect((await register(personalPro.id)).machine.accountId).toBe(personalPro.id);
    });

    it("enforces registeredPersistentMachinesMax at createMachineWithInstallationIdentityInTx for Free (15) and Pro (50) while allowing ephemeral_session_runner", async () => {
        const now = new Date();
        const freeAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain", plan: null },
            select: { id: true },
        });
        const proAccount = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                encryptionMode: "plain",
                plan: "pro",
                planSource: "polar",
                planEndsAt: new Date(now.getTime() + 15 * DAY_MS),
            },
            select: { id: true },
        });

        // Seed 14 persistent machines on Free; 15th succeeds, 16th fails with MachineRegistrationLimitError
        await db.machine.createMany({
            data: Array.from({ length: 14 }, (_, i) => ({
                id: `free-m-${i}`,
                accountId: freeAccount.id,
                kind: "persistent",
                metadata: JSON.stringify({ t: "plain", v: { host: `h-${i}` } }),
            })),
        });
        const fifteenth = await inTx((tx) =>
            createMachineWithInstallationIdentityInTx(tx, {
                accountId: freeAccount.id,
                machineId: "free-m-14",
                kind: "persistent",
                metadata: encodePlainMachineStoredContent({ host: "h-14" }),
                daemonState: null,
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                installationIdentity: null,
                contentPublicKeyFingerprint: null,
                replacementReason: "test",
            }),
        );
        expect(fifteenth.machine.id).toBe("free-m-14");

        await expect(
            inTx((tx) =>
                createMachineWithInstallationIdentityInTx(tx, {
                    accountId: freeAccount.id,
                    machineId: "free-m-15",
                    kind: "persistent",
                    metadata: encodePlainMachineStoredContent({ host: "h-15" }),
                    daemonState: null,
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                    installationIdentity: null,
                    contentPublicKeyFingerprint: null,
                    replacementReason: "test",
                }),
            ),
        ).rejects.toMatchObject({
            name: "MachineRegistrationLimitError",
            code: "registered_persistent_machines_limit",
            statusCode: 403,
            limit: 15,
            current: 15,
        } satisfies Partial<MachineRegistrationLimitError>);

        // Ephemeral one-off runner is NEVER blocked by registeredPersistentMachinesMax
        const runner = await inTx((tx) =>
            createMachineWithInstallationIdentityInTx(tx, {
                accountId: freeAccount.id,
                machineId: "free-runner-1",
                kind: "ephemeral_session_runner",
                metadata: encodePlainMachineStoredContent({ host: "runner" }),
                daemonState: null,
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                installationIdentity: null,
                contentPublicKeyFingerprint: null,
                replacementReason: "test",
            }),
        );
        expect(runner.machine.kind).toBe("ephemeral_session_runner");

        // Pro allows 50 persistent machines: 49 -> 50th succeeds, 51st fails with limit=50
        await db.machine.createMany({
            data: Array.from({ length: 49 }, (_, i) => ({
                id: `pro-m-${i}`,
                accountId: proAccount.id,
                kind: "persistent",
                metadata: encodePlainMachineStoredContent({ host: `p-${i}` }),
            })),
        });
        const fiftieth = await inTx((tx) =>
            createMachineWithInstallationIdentityInTx(tx, {
                accountId: proAccount.id,
                machineId: "pro-m-49",
                kind: "persistent",
                metadata: encodePlainMachineStoredContent({ host: "p-49" }),
                daemonState: null,
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                installationIdentity: null,
                contentPublicKeyFingerprint: null,
                replacementReason: "test",
            }),
        );
        expect(fiftieth.machine.id).toBe("pro-m-49");

        await expect(
            inTx((tx) =>
                createMachineWithInstallationIdentityInTx(tx, {
                    accountId: proAccount.id,
                    machineId: "pro-m-50",
                    kind: "persistent",
                    metadata: encodePlainMachineStoredContent({ host: "p-50" }),
                    daemonState: null,
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                    installationIdentity: null,
                    contentPublicKeyFingerprint: null,
                    replacementReason: "test",
                }),
            ),
        ).rejects.toMatchObject({
            name: "MachineRegistrationLimitError",
            code: "registered_persistent_machines_limit",
            statusCode: 403,
            limit: 50,
            current: 50,
        });
    });

    it("enforces concurrentInteractiveRuns at applySessionTurnMutation for Free (30) and Pro (250), excluding subagents and mid-stream updates", async () => {
        const authentication = createPresentUserSessionAccessAuthentication();
        const now = new Date();
        const freeAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain", plan: null },
            select: { id: true },
        });
        const proAccount = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                encryptionMode: "plain",
                plan: "pro",
                planSource: "polar",
                planEndsAt: new Date(now.getTime() + 15 * DAY_MS),
            },
            select: { id: true },
        });
        const freeSession = await db.session.create({
            data: { accountId: freeAccount.id, tag: `s-free-${randomUUID().slice(0, 6)}`, metadata: "{}" },
            select: { id: true },
        });
        const refusedSession = await db.session.create({
            data: { accountId: freeAccount.id, tag: `s-refused-${randomUUID().slice(0, 6)}`, metadata: "{}" },
            select: { id: true },
        });
        const proSession = await db.session.create({
            data: { accountId: proAccount.id, tag: `s-pro-${randomUUID().slice(0, 6)}`, metadata: "{}" },
            select: { id: true },
        });

        // Seed 29 top-level in_progress turns on Free
        await db.sessionTurn.createMany({
            data: Array.from({ length: 29 }, (_, i) => ({
                sessionId: freeSession.id,
                turnId: `free-t-${i}`,
                status: "in_progress",
                workDepth: 0,
                startedAt: BigInt(now.getTime() + i),
                updatedAt: BigInt(now.getTime() + i),
            })),
        });

        // 30th top-level turn succeeds
        const thirtieth = await applySessionTurnMutation({
            actorUserId: freeAccount.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: freeSession.id,
                turnId: "free-t-29",
                mutationId: `m-${randomUUID()}`,
                observedAt: now.getTime() + 100,
                action: "begin",
                workDepth: 0,
            },
        });
        expect(thirtieth.ok).toBe(true);

        // 31st top-level turn is refused with concurrent_interactive_runs_limit (limit: 30, current: 30)
        const refusedFree = await applySessionTurnMutation({
            actorUserId: freeAccount.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: refusedSession.id,
                turnId: "free-t-30",
                mutationId: `m-${randomUUID()}`,
                observedAt: now.getTime() + 200,
                action: "begin",
                workDepth: 0,
            },
        });
        expect(refusedFree).toEqual({
            ok: false,
            error: "invalid-params",
            code: "concurrent_interactive_runs_limit",
            limit: 30,
            current: 30,
        });
        expect(await db.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId: refusedSession.id, turnId: "free-t-30" } } })).toBeNull();

        // The rejected native turn still needs a terminal issue for Session status and upgrade UI.
        const refusedTurnFailure = await applySessionTurnMutation({
            actorUserId: freeAccount.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: refusedSession.id,
                turnId: "free-t-30",
                mutationId: `m-${randomUUID()}`,
                observedAt: now.getTime() + 201,
                action: "fail",
                issue: {
                    v: 1, scope: "primary_session", status: "failed", source: "usage_limit",
                    code: "usage_limit", occurredAt: now.getTime() + 201,
                    failureCause: { phase: "turn_start", failureReason: "usage_limit",
                        code: "concurrent_interactive_runs_limit", retryable: false },
                },
            },
        });
        expect(refusedTurnFailure.ok).toBe(true);
        expect(await db.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId: refusedSession.id, turnId: "free-t-30" } } }))
            .toMatchObject({ status: "failed" });
        const failedSession = await db.session.findUnique({ where: { id: refusedSession.id },
            select: { latestTurnStatus: true, lastRuntimeIssue: true } });
        expect(failedSession?.latestTurnStatus).toBe("failed");
        expect(JSON.parse(failedSession?.lastRuntimeIssue ?? "null")).toMatchObject({
            source: "usage_limit", failureCause: { code: "concurrent_interactive_runs_limit" },
        });

        // Subagent (workDepth: 1) is NOT blocked even at the 30-run cap
        const subagent = await applySessionTurnMutation({
            actorUserId: freeAccount.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: freeSession.id,
                turnId: "free-sub-1",
                mutationId: `m-${randomUUID()}`,
                observedAt: now.getTime() + 250,
                action: "begin",
                workDepth: 1,
            },
        });
        expect(subagent.ok).toBe(true);

        // Existing turn completion (mid-stream / terminal) is NEVER dropped at the cap
        const completed = await applySessionTurnMutation({
            actorUserId: freeAccount.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: freeSession.id,
                turnId: "free-t-29",
                mutationId: `m-${randomUUID()}`,
                observedAt: now.getTime() + 300,
                action: "complete",
            },
        });
        expect(completed.ok).toBe(true);

        // Pro allows 250 top-level in_progress turns: 249 -> 250th succeeds, 251st refused
        await db.sessionTurn.createMany({
            data: Array.from({ length: 249 }, (_, i) => ({
                sessionId: proSession.id,
                turnId: `pro-t-${i}`,
                status: "in_progress",
                workDepth: 0,
                startedAt: BigInt(now.getTime() + i),
                updatedAt: BigInt(now.getTime() + i),
            })),
        });
        const twoFiftieth = await applySessionTurnMutation({
            actorUserId: proAccount.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: proSession.id,
                turnId: "pro-t-249",
                mutationId: `m-${randomUUID()}`,
                observedAt: now.getTime() + 400,
                action: "begin",
                workDepth: 0,
            },
        });
        expect(twoFiftieth.ok).toBe(true);

        const refusedPro = await applySessionTurnMutation({
            actorUserId: proAccount.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: proSession.id,
                turnId: "pro-t-250",
                mutationId: `m-${randomUUID()}`,
                observedAt: now.getTime() + 500,
                action: "begin",
                workDepth: 0,
            },
        });
        expect(refusedPro).toEqual({
            ok: false,
            error: "invalid-params",
            code: "concurrent_interactive_runs_limit",
            limit: 250,
            current: 250,
        });
    });

    it("enforces automationConcurrentRuns at admitAutomationRunTx across Free (3), Plus (10), and Pro (25)", async () => {
        const now = new Date();
        for (const { plan, cap } of [
            { plan: null, cap: 3 },
            { plan: "plus", cap: 10 },
            { plan: "pro", cap: 25 },
        ] as const) {
            const account = await db.account.create({
                data: {
                    publicKey: `pk-${randomUUID()}`,
                    encryptionMode: "plain",
                    plan,
                    ...(plan ? { planSource: "polar", planEndsAt: new Date(now.getTime() + 15 * DAY_MS) } : {}),
                },
                select: { id: true },
            });
            const machine = await db.machine.create({
                data: {
                    id: `m-${randomUUID().slice(0, 8)}`,
                    accountId: account.id,
                    kind: "persistent",
                    metadata: "{}",
                },
                select: { id: true },
            });
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `Auto ${plan ?? "free"}`,
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: JSON.stringify({
                        kind: "happier_automation_template_plain_v1",
                        payload: { prompt: "ping" },
                    }),
                    templateVersion: 1,
                    assignments: {
                        create: { machineId: machine.id, enabled: true, priority: 0 },
                    },
                },
                select: { id: true },
            });

            // Admit cap runs through the real production owner; all cap succeed
            for (let i = 0; i < cap; i++) {
                const admitted = await inTx((tx) =>
                    admitAutomationRunTx({
                        tx,
                        accountId: account.id,
                        automationId: automation.id,
                        now,
                        cause: { kind: "manual", invokedAt: now.getTime() },
                        manualIdempotencyKey: `allow-${plan ?? "free"}-${i}-${randomUUID()}`,
                    }),
                );
                expect(admitted.kind).toBe("admitted");
            }

            // (cap + 1)-th run is refused with concurrentRunLimitReached
            const refused = await inTx((tx) =>
                admitAutomationRunTx({
                    tx,
                    accountId: account.id,
                    automationId: automation.id,
                    now,
                    cause: { kind: "manual", invokedAt: now.getTime() },
                    manualIdempotencyKey: `refuse-${plan ?? "free"}-${randomUUID()}`,
                }),
            );
            expect(refused).toEqual({ kind: "ineligible", reason: "concurrentRunLimitReached" });
        }

        // Malformed HAPPIER_PLANS__CONFIG returns planConfigUnavailable (never masked as concurrentRunLimitReached)
        const brokenAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain", plan: null },
            select: { id: true },
        });
        const brokenMachine = await db.machine.create({
            data: { id: `m-b-${randomUUID().slice(0, 6)}`, accountId: brokenAccount.id, kind: "persistent", metadata: "{}" },
            select: { id: true },
        });
        const brokenAutomation = await db.automation.create({
            data: {
                accountId: brokenAccount.id,
                name: "Auto broken config",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: JSON.stringify({ kind: "happier_automation_template_plain_v1", payload: { prompt: "ping" } }),
                templateVersion: 1,
                assignments: { create: { machineId: brokenMachine.id, enabled: true, priority: 0 } },
            },
            select: { id: true },
        });
        process.env.HAPPIER_PLANS__CONFIG = "{broken";
        const misconfigured = await inTx((tx) =>
            admitAutomationRunTx({
                tx,
                accountId: brokenAccount.id,
                automationId: brokenAutomation.id,
                now,
                cause: { kind: "manual", invokedAt: now.getTime() },
                manualIdempotencyKey: `broken-${randomUUID()}`,
            }),
        );
        expect(misconfigured).toEqual({ kind: "ineligible", reason: "planConfigUnavailable" });
    });

    it("honors operator rollout mode (off -> shadow -> warn -> enforce) on machine and concurrent-run caps", async () => {
        const now = new Date();
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain", plan: null },
            select: { id: true },
        });
        const baseEnv: NodeJS.ProcessEnv = {
            HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
        };
        // The allowance sees the 15 existing Machines and the staged registration.
        await db.machine.createMany({
            data: Array.from({ length: 16 }, (_, i) => ({
                id: `rollout-m-${i}`,
                accountId: account.id,
                kind: "persistent",
                metadata: "{}",
            })),
        });

        const offRes = await inTx((tx) =>
            admitRegisteredPersistentMachineInTx(tx, {
                accountId: account.id,
                registeredSlotDelta: 1,
                env: { ...baseEnv, HAPPIER_PLANS__CAPACITY_ROLLOUT_MODE: "off" },
                now,
            }),
        );
        expect(offRes).toEqual({ ok: true, allowance: { kind: "unlimited" } });

        const shadowRes = await inTx((tx) =>
            admitRegisteredPersistentMachineInTx(tx, {
                accountId: account.id,
                registeredSlotDelta: 1,
                env: { ...baseEnv, HAPPIER_PLANS__CAPACITY_ROLLOUT_MODE: "shadow" },
                now,
            }),
        );
        expect(shadowRes).toMatchObject({ ok: true, rolloutShadowExceeded: true });

        const warnRes = await inTx((tx) =>
            admitRegisteredPersistentMachineInTx(tx, {
                accountId: account.id,
                registeredSlotDelta: 1,
                env: { ...baseEnv, HAPPIER_PLANS__CAPACITY_ROLLOUT_MODE: "warn" },
                now,
            }),
        );
        expect(warnRes).toMatchObject({
            ok: true,
            rolloutWarning: { error: "registered_persistent_machines_limit", limit: 15, current: 15 },
        });

        const enforceRes = await inTx((tx) =>
            admitRegisteredPersistentMachineInTx(tx, {
                accountId: account.id,
                registeredSlotDelta: 1,
                env: { ...baseEnv, HAPPIER_PLANS__CAPACITY_ROLLOUT_MODE: "enforce" },
                now,
            }),
        );
        expect(enforceRes).toEqual({
            ok: false,
            error: "registered_persistent_machines_limit",
            limit: 15,
            current: 15,
        });

        // Also verify shadow/warn on concurrentInteractiveRuns and automationConcurrentRuns
        const session = await db.session.create({
            data: { accountId: account.id, tag: `s-ro-${randomUUID().slice(0, 6)}`, metadata: "{}" },
            select: { id: true },
        });
        await db.sessionTurn.createMany({
            data: Array.from({ length: 30 }, (_, i) => ({
                sessionId: session.id,
                turnId: `ro-t-${i}`,
                status: "in_progress",
                workDepth: 0,
                startedAt: BigInt(now.getTime() + i),
                updatedAt: BigInt(now.getTime() + i),
            })),
        });
        expect(
            await inTx((tx) =>
                admitConcurrentInteractiveRunInTx(tx, {
                    accountId: account.id,
                    env: { ...baseEnv, HAPPIER_PLANS__INTERACTIVE_RUNS_ROLLOUT_MODE: "warn" },
                    now,
                }),
            ),
        ).toMatchObject({
            ok: true,
            rolloutWarning: { error: "concurrent_interactive_runs_limit", limit: 30, current: 30 },
        });
        expect(
            await inTx((tx) =>
                admitAutomationConcurrentRunInTx(tx, account.id, { ...baseEnv, HAPPIER_PLANS__AUTOMATION_RUNS_ROLLOUT_MODE: "off" }, now),
            ),
        ).toEqual({ ok: true, allowance: { kind: "unlimited" } });
    });
});
