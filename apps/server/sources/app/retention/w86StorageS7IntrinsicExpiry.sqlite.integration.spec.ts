import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { consumeLoginKeyChallengeV2, issueKeyChallengeV2, readKeyChallengeV2ForLogin } from "@/app/auth/keyChallengeV2";
import { runRetentionDryRun } from "@/app/retention/runtime/runRetentionDryRun";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import type { RetentionPolicy } from "@/app/retention/config/retentionPolicyTypes";

function createKeepForeverPolicy(dryRun: boolean): RetentionPolicy {
    return {
        enabled: false,
        intervalMs: 60_000,
        batchSize: 50,
        dryRun,
        maxDeletesPerRulePerRun: 500,
        domains: {
            sessions: { mode: "keep_forever" },
            sessionSidechainMessages: { mode: "keep_forever" },
            toolOutputs: { mode: "keep_forever" },
            accountChanges: { mode: "keep_forever" },
            usageEvents: { mode: "keep_forever" },
            providerAccountUsageHistory: { mode: "keep_forever" },
            voiceSessionLeases: { mode: "keep_forever" },
            userFeedItems: { mode: "keep_forever" },
            publicShareAccessLogs: { mode: "keep_forever" },
            terminalAuthRequests: { mode: "keep_forever" },
            accountAuthRequests: { mode: "keep_forever" },
            authPairingSessions: { mode: "keep_forever" },
            repeatKeys: { mode: "keep_forever" },
            globalLocks: { mode: "keep_forever" },
            automationRuns: { mode: "keep_forever" },
            automationRunEvents: { mode: "keep_forever" },
            homeAdministrationEvents: { mode: "keep_forever" },
            reviews: { mode: "keep_forever" },
        },
    };
}

describe("W86-P03-S7: Operational intrinsic-expiry sweeps (zero-schema)", () => {
    let harness: LightSqliteHarness;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w86-s7-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
        });
    }, 180_000);

    afterEach(async () => {
        observedStatements.length = 0;
        harness.resetEnv();
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.sessionSubagentCustodyReceipt.deleteMany(),
            () => db.keyChallengeV2.deleteMany(),
            () => db.hostedSandboxLease.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it("keeps expired lifecycle records during Home and scheduled dry runs", async () => {
        const now = new Date("2026-12-10T12:00:00.000Z");
        const id = "kc-dry-run";
        await db.keyChallengeV2.create({
            data: {
                id,
                nonce: "nonce-dry-run",
                issuedAt: new Date("2026-12-10T10:00:00.000Z"),
                expiresAt: new Date("2026-12-10T11:00:00.000Z"),
                audienceOrigin: "https://w86-test.happier.dev",
            },
        });

        await expect(runRetentionDryRun({ env: {}, now })).resolves.toMatchObject({ status: "ok" });
        expect(await db.keyChallengeV2.count({ where: { id } })).toBe(1);

        await runRetentionSweep({ policy: createKeepForeverPolicy(true), now, scheduled: true });
        expect(await db.keyChallengeV2.count({ where: { id } })).toBe(1);
    });

    it("1. sweeps expired SessionSubagentCustodyReceipt rows while preserving live receipts", async () => {
        const now = new Date("2026-12-10T12:00:00.000Z");
        const expiredAt = new Date("2026-12-10T11:00:00.000Z");
        const liveAt = new Date("2026-12-10T18:00:00.000Z");

        const account = await db.account.create({ data: { publicKey: "pk_w86_custody_1" } });
        const session = await db.session.create({
            data: {
                id: "w86-sess-custody-1",
                tag: "w86-sess-custody-1",
                accountId: account.id,
                metadata: "{}",
                metadataVersion: 1,
                active: false,
            },
        });

        for (let i = 0; i < 3; i += 1) {
            await db.sessionSubagentCustodyReceipt.create({
                data: {
                    accountId: account.id,
                    sessionId: session.id,
                    pluginId: "claude",
                    contributionId: "agent",
                    sourceCustodyKind: "bundled",
                    sourceCustodyId: "v1",
                    custodyKey: `ck-${i}`,
                    operationId: `op-exp-${i}`,
                    requestDigest: "d".repeat(64),
                    resultSubagentId: `sub-${i}`,
                    resultStatus: "completed",
                    resultRevision: 1,
                    resultUpdatedAt: expiredAt,
                    expiresAt: expiredAt,
                },
            });
        }
        await db.sessionSubagentCustodyReceipt.create({
            data: {
                accountId: account.id,
                sessionId: session.id,
                pluginId: "claude",
                contributionId: "agent",
                sourceCustodyKind: "bundled",
                sourceCustodyId: "v1",
                custodyKey: "ck-live",
                operationId: "op-live",
                requestDigest: "e".repeat(64),
                resultSubagentId: "sub-live",
                resultStatus: "running",
                resultRevision: 0,
                resultUpdatedAt: now,
                expiresAt: liveAt,
            },
        });

        const sweep = await runRetentionSweep({ policy: createKeepForeverPolicy(false), now });
        const remaining = await db.sessionSubagentCustodyReceipt.findMany({
            select: { operationId: true },
            orderBy: { operationId: "asc" },
        });
        console.info("W86_S7_CUSTODY_RECEIPT", JSON.stringify({
            deletedByRule: sweep.byRule.sessionSubagentCustodyReceiptExpiry ?? 0,
            remainingIds: remaining.map((r) => r.operationId),
        }));
        expect(sweep.byRule.sessionSubagentCustodyReceiptExpiry).toBe(3);
        expect(remaining.map((r) => r.operationId)).toEqual(["op-live"]);
    });

    it("2. removes synchronous KeyChallengeV2 DELETE from issueKeyChallengeV2 and sweeps expired challenges asynchronously", async () => {
        const now = new Date();
        const expiredAt = new Date(now.getTime() - 60_000);
        const liveAt = new Date(now.getTime() + 300_000);
        const env: NodeJS.ProcessEnv = {
            ...process.env,
            HAPPIER_PUBLIC_SERVER_URL: "https://w86-test.happier.dev",
        };

        for (let i = 0; i < 3; i += 1) {
            await db.keyChallengeV2.create({
                data: {
                    id: `kc-exp-${i}`,
                    nonce: `nonce-exp-${i}`,
                    issuedAt: new Date(expiredAt.getTime() - 300_000),
                    expiresAt: expiredAt,
                    audienceOrigin: "https://w86-test.happier.dev",
                },
            });
        }
        await db.keyChallengeV2.create({
            data: {
                id: "kc-live-1",
                nonce: "nonce-live-1",
                issuedAt: now,
                expiresAt: liveAt,
                audienceOrigin: "https://w86-test.happier.dev",
            },
        });

        observedStatements.length = 0;
        const issued = await issueKeyChallengeV2({ purpose: "account", env });
        expect(issued).not.toBeNull();
        const syncChallengeDeletes = observedStatements.filter(
            (s) => /^\s*DELETE\s+FROM\b/i.test(s) && /KeyChallengeV2/i.test(s),
        ).length;

        // Expired challenge must still be rejected by reader BEFORE the async sweep runs.
        const expiredRead = await readKeyChallengeV2ForLogin({ challengeId: "kc-exp-0", purpose: "account", env });
        expect(expiredRead).toBeNull();
        // Newly issued live challenge remains readable and consumable once.
        const liveRead = await readKeyChallengeV2ForLogin({ challengeId: issued!.challengeId, purpose: "account", env });
        expect(liveRead?.id).toBe(issued!.challengeId);
        expect(await consumeLoginKeyChallengeV2(db, issued!.challengeId)).toBe(true);
        expect(await consumeLoginKeyChallengeV2(db, issued!.challengeId)).toBe(false);

        const sweep = await runRetentionSweep({ policy: createKeepForeverPolicy(false), now });
        const remaining = await db.keyChallengeV2.findMany({
            select: { id: true },
            orderBy: { id: "asc" },
        });
        console.info("W86_S7_KEY_CHALLENGE_V2", JSON.stringify({
            syncChallengeDeletes,
            deletedByRule: sweep.byRule.keyChallengeV2Expiry ?? 0,
            remainingCount: remaining.length,
        }));
        expect(syncChallengeDeletes).toBe(0);
        expect(sweep.byRule.keyChallengeV2Expiry).toBe(3);
        expect(remaining.map((r) => r.id)).toContain("kc-live-1");
        expect(remaining.map((r) => r.id)).toContain(issued!.challengeId);
        expect(remaining).toHaveLength(2);
    });

    it("3. sweeps expired terminal HostedSandboxLease rows from prior UTC days while preserving today, active, hibernated, and live-machine leases", async () => {
        const now = new Date("2026-12-10T12:00:00.000Z");
        const yesterdayStart = new Date("2026-12-09T08:00:00.000Z");
        const yesterdayEnd = new Date("2026-12-09T09:00:00.000Z");
        const todayEarly = new Date("2026-12-10T01:00:00.000Z");

        const account = await db.account.create({ data: { publicKey: "pk_w86_lease_1" } });

        // Live active ManagedMachine (bound, not archived) -> lease MUST be preserved
        const liveMachine = await db.managedMachine.create({
            data: {
                id: "mm-w86-live",
                homeId: "home-w86",
                custodianAccountId: account.id,
                admittedActionRequestId: "req-live",
                admittedInput: {},
                launch: {},
                retention: {},
                desired: "stop",
                desiredWhen: "now",
                allocation: "bound",
                intentRevision: 1,
                wakeOnAcceptedMessage: false,
            },
        });
        // Retired ManagedMachine (confirmed-absent) -> expired terminal lease MUST be deleted
        const absentMachine = await db.managedMachine.create({
            data: {
                id: "mm-w86-absent",
                homeId: "home-w86",
                custodianAccountId: account.id,
                admittedActionRequestId: "req-absent",
                admittedInput: {},
                launch: {},
                retention: {},
                desired: "delete",
                desiredWhen: "now",
                allocation: "confirmed-absent",
                intentRevision: 2,
                wakeOnAcceptedMessage: false,
            },
        });

        await db.hostedSandboxLease.createMany({
            data: [
                {
                    id: "lease-del-settled-orphan",
                    accountId: account.id,
                    managedMachineId: "mm-w86-deleted-row",
                    provider: "modal",
                    resourceTier: "standard_2vcpu_4gb",
                    reservedCredits: 1000,
                    includedReservedCredits: 1000,
                    settledCredits: 500,
                    startedAt: yesterdayStart,
                    endedAt: yesterdayEnd,
                    expiresAt: yesterdayEnd,
                    fenceToken: "ft-1",
                    status: "settled",
                    createdAt: yesterdayStart,
                },
                {
                    id: "lease-del-failed-absent",
                    accountId: account.id,
                    managedMachineId: absentMachine.id,
                    provider: "modal",
                    resourceTier: "standard_2vcpu_4gb",
                    reservedCredits: 1000,
                    includedReservedCredits: 1000,
                    settledCredits: 0,
                    startedAt: null,
                    endedAt: yesterdayEnd,
                    expiresAt: yesterdayEnd,
                    fenceToken: "ft-2",
                    status: "failed",
                    createdAt: yesterdayStart,
                },
                {
                    id: "lease-keep-settled-today",
                    accountId: account.id,
                    managedMachineId: "mm-w86-settled-today",
                    provider: "modal",
                    resourceTier: "standard_2vcpu_4gb",
                    reservedCredits: 1000,
                    includedReservedCredits: 1000,
                    settledCredits: 500,
                    startedAt: yesterdayStart,
                    endedAt: todayEarly,
                    expiresAt: yesterdayEnd,
                    fenceToken: "ft-3",
                    status: "settled",
                    createdAt: yesterdayStart,
                },
                {
                    id: "lease-keep-live-machine",
                    accountId: account.id,
                    managedMachineId: liveMachine.id,
                    provider: "modal",
                    resourceTier: "standard_2vcpu_4gb",
                    reservedCredits: 1000,
                    includedReservedCredits: 1000,
                    settledCredits: 500,
                    startedAt: yesterdayStart,
                    endedAt: yesterdayEnd,
                    expiresAt: yesterdayEnd,
                    fenceToken: "ft-4",
                    status: "settled",
                    createdAt: yesterdayStart,
                },
                {
                    id: "lease-keep-running",
                    accountId: account.id,
                    managedMachineId: "mm-w86-running",
                    provider: "modal",
                    resourceTier: "standard_2vcpu_4gb",
                    reservedCredits: 1000,
                    includedReservedCredits: 1000,
                    settledCredits: 0,
                    startedAt: yesterdayStart,
                    endedAt: null,
                    expiresAt: yesterdayEnd,
                    fenceToken: "ft-5",
                    status: "running",
                    createdAt: yesterdayStart,
                },
                {
                    id: "lease-keep-hibernated",
                    accountId: account.id,
                    managedMachineId: "mm-w86-hibernated",
                    provider: "modal",
                    resourceTier: "standard_2vcpu_4gb",
                    reservedCredits: 1000,
                    includedReservedCredits: 1000,
                    settledCredits: 300,
                    startedAt: yesterdayStart,
                    hibernatedAt: yesterdayEnd,
                    endedAt: yesterdayEnd,
                    expiresAt: yesterdayEnd,
                    fenceToken: "ft-6",
                    status: "hibernated",
                    createdAt: yesterdayStart,
                },
            ],
        });

        const sweep = await runRetentionSweep({ policy: createKeepForeverPolicy(false), now });
        const remaining = await db.hostedSandboxLease.findMany({
            select: { id: true },
            orderBy: { id: "asc" },
        });
        console.info("W86_S7_HOSTED_SANDBOX_LEASE", JSON.stringify({
            deletedByRule: sweep.byRule.hostedSandboxLeaseExpiry ?? 0,
            remainingIds: remaining.map((r) => r.id),
        }));
        expect(sweep.byRule.hostedSandboxLeaseExpiry).toBe(2);
        expect(remaining.map((r) => r.id)).toEqual([
            "lease-keep-hibernated",
            "lease-keep-live-machine",
            "lease-keep-running",
            "lease-keep-settled-today",
        ]);
    });
});
