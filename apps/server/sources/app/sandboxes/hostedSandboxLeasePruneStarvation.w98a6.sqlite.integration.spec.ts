import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import type { RetentionPolicy } from "@/app/retention/config/retentionPolicyTypes";
import { runRetentionDryRun } from "@/app/retention/runtime/runRetentionDryRun";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import { pruneExpiredTerminalHostedSandboxLeases } from "@/app/sandboxes/sandboxLedger";

const HOSTED_SANDBOX_LEASE_RETENTION_CURSOR_KEY = "server.retention.hosted-sandbox-leases.cursor.v1";

function createKeepForeverPolicy(
    dryRun: boolean,
    batchSize = 5,
    maxCandidatesPerRulePerRun?: number,
): RetentionPolicy {
    return {
        enabled: false,
        intervalMs: 60_000,
        batchSize,
        dryRun,
        maxDeletesPerRulePerRun: 100,
        ...(maxCandidatesPerRulePerRun === undefined ? {} : { maxCandidatesPerRulePerRun }),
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

describe("W98A-6: HostedSandboxLease intrinsic expiry prune starvation regression", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w98a6-lease-prune-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
        });
    }, 180_000);

    afterEach(async () => {
        harness.resetEnv();
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.simpleCache.deleteMany(),
            () => db.hostedSandboxLease.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    async function seedStarvationFixture() {
        const now = new Date("2026-12-10T12:00:00.000Z");
        const createdAt = new Date("2026-12-09T06:00:00.000Z");
        // Tie-group 1: 6 older live-machine failed leases sharing the exact same expiresAt
        // so batchSize=4 and batchSize=5 both split right inside the timestamp tie!
        const tieTs1 = new Date("2026-12-09T08:00:00.000Z");
        // Tie-group 2: 4 live-machine failed leases + 1 eligible settled lease sharing expiresAt
        // (proving tie-break id > after.id reaches eligible rows at the same timestamp).
        const tieTs2 = new Date("2026-12-09T09:00:00.000Z");
        // Newer expired timestamp: 4 eligible settled leases, including an id lexicographically
        // smaller than all live-machine ids (proving expiresAt > after.expiresAt arm works).
        const newerExpiredTs = new Date("2026-12-09T10:00:00.000Z");
        // Unexpired / active timestamps
        const todayFutureTs = new Date("2026-12-10T15:00:00.000Z");

        const account = await db.account.create({ data: { publicKey: "pk_w98a6_starvation" } });

        const liveMachineIds: string[] = [];
        for (let i = 1; i <= 10; i++) {
            const id = `mm-w98a6-live-${String(i).padStart(2, "0")}`;
            liveMachineIds.push(id);
            await db.managedMachine.create({
                data: {
                    id,
                    homeId: "home-w98a6",
                    custodianAccountId: account.id,
                    admittedActionRequestId: `req-${id}`,
                    admittedInput: {},
                    launch: {},
                    retention: {},
                    desired: "stop",
                    desiredWhen: "now",
                    allocation: i % 2 === 0 ? "bound" : "provisioning",
                    archivedAt: null,
                    intentRevision: i,
                    wakeOnAcceptedMessage: false,
                },
            });
        }

        const archivedMachine1 = await db.managedMachine.create({
            data: {
                id: "mm-w98a6-archived-01",
                homeId: "home-w98a6",
                custodianAccountId: account.id,
                admittedActionRequestId: "req-archived-01",
                admittedInput: {},
                launch: {},
                retention: {},
                desired: "stop",
                desiredWhen: "now",
                allocation: "bound",
                archivedAt: newerExpiredTs,
                intentRevision: 11,
                wakeOnAcceptedMessage: false,
            },
        });
        const archivedMachine2 = await db.managedMachine.create({
            data: {
                id: "mm-w98a6-archived-02",
                homeId: "home-w98a6",
                custodianAccountId: account.id,
                admittedActionRequestId: "req-archived-02",
                admittedInput: {},
                launch: {},
                retention: {},
                desired: "stop",
                desiredWhen: "now",
                allocation: "bound",
                archivedAt: newerExpiredTs,
                intentRevision: 12,
                wakeOnAcceptedMessage: false,
            },
        });
        const confirmedAbsent1 = await db.managedMachine.create({
            data: {
                id: "mm-w98a6-absent-01",
                homeId: "home-w98a6",
                custodianAccountId: account.id,
                admittedActionRequestId: "req-absent-01",
                admittedInput: {},
                launch: {},
                retention: {},
                desired: "delete",
                desiredWhen: "now",
                allocation: "confirmed-absent",
                archivedAt: null,
                intentRevision: 13,
                wakeOnAcceptedMessage: false,
            },
        });
        const confirmedAbsent2 = await db.managedMachine.create({
            data: {
                id: "mm-w98a6-absent-02",
                homeId: "home-w98a6",
                custodianAccountId: account.id,
                admittedActionRequestId: "req-absent-02",
                admittedInput: {},
                launch: {},
                retention: {},
                desired: "delete",
                desiredWhen: "now",
                allocation: "confirmed-absent",
                archivedAt: null,
                intentRevision: 14,
                wakeOnAcceptedMessage: false,
            },
        });

        const liveLeaseIds: string[] = [];
        const leaseRows = [];

        // 10 older expired failed leases belonging to live ManagedMachines (must NEVER be deleted)
        for (let i = 1; i <= 10; i++) {
            const leaseId = `lease-live-${String(i).padStart(2, "0")}`;
            liveLeaseIds.push(leaseId);
            const ts = i <= 6 ? tieTs1 : tieTs2;
            leaseRows.push({
                id: leaseId,
                accountId: account.id,
                managedMachineId: liveMachineIds[i - 1]!,
                provider: "modal",
                resourceTier: "standard_2vcpu_4gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 0,
                startedAt: null,
                endedAt: ts,
                expiresAt: ts,
                fenceToken: `ft-live-${i}`,
                status: "failed",
                createdAt,
            });
        }

        // 5 eligible expired settled leases (archived, confirmed-absent, and missing machine rows)
        const eligibleLeaseIds = [
            "lease-zz-eligible-tie2",
            "00-lease-eligible-newer-01",
            "lease-eligible-newer-02",
            "lease-eligible-newer-03",
            "lease-eligible-newer-04",
        ];
        leaseRows.push(
            {
                id: "lease-zz-eligible-tie2",
                accountId: account.id,
                managedMachineId: archivedMachine1.id,
                provider: "modal",
                resourceTier: "standard_2vcpu_4gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 250,
                startedAt: createdAt,
                endedAt: tieTs2,
                expiresAt: tieTs2,
                fenceToken: "ft-elig-1",
                status: "settled",
                createdAt,
            },
            {
                id: "00-lease-eligible-newer-01",
                accountId: account.id,
                managedMachineId: confirmedAbsent1.id,
                provider: "modal",
                resourceTier: "standard_2vcpu_4gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 250,
                startedAt: createdAt,
                endedAt: newerExpiredTs,
                expiresAt: newerExpiredTs,
                fenceToken: "ft-elig-2",
                status: "settled",
                createdAt,
            },
            {
                id: "lease-eligible-newer-02",
                accountId: account.id,
                managedMachineId: archivedMachine2.id,
                provider: "modal",
                resourceTier: "standard_2vcpu_4gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 250,
                startedAt: createdAt,
                endedAt: newerExpiredTs,
                expiresAt: newerExpiredTs,
                fenceToken: "ft-elig-3",
                status: "settled",
                createdAt,
            },
            {
                id: "lease-eligible-newer-03",
                accountId: account.id,
                managedMachineId: confirmedAbsent2.id,
                provider: "modal",
                resourceTier: "standard_2vcpu_4gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 250,
                startedAt: createdAt,
                endedAt: newerExpiredTs,
                expiresAt: newerExpiredTs,
                fenceToken: "ft-elig-4",
                status: "settled",
                createdAt,
            },
            {
                id: "lease-eligible-newer-04",
                accountId: account.id,
                managedMachineId: "mm-w98a6-orphan-row-deleted",
                provider: "modal",
                resourceTier: "standard_2vcpu_4gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 250,
                startedAt: createdAt,
                endedAt: newerExpiredTs,
                expiresAt: newerExpiredTs,
                fenceToken: "ft-elig-5",
                status: "settled",
                createdAt,
            },
        );

        // 2 preserved non-eligible leases: 1 unexpired settled + 1 active running
        const preservedOtherIds = ["lease-keep-unexpired-settled", "lease-keep-active-running"];
        leaseRows.push(
            {
                id: "lease-keep-unexpired-settled",
                accountId: account.id,
                managedMachineId: "mm-w98a6-unexpired",
                provider: "modal",
                resourceTier: "standard_2vcpu_4gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 100,
                startedAt: createdAt,
                endedAt: todayFutureTs,
                expiresAt: todayFutureTs,
                fenceToken: "ft-keep-1",
                status: "settled",
                createdAt,
            },
            {
                id: "lease-keep-active-running",
                accountId: account.id,
                managedMachineId: "mm-w98a6-running",
                provider: "modal",
                resourceTier: "standard_2vcpu_4gb",
                reservedCredits: 1000,
                includedReservedCredits: 1000,
                settledCredits: 0,
                startedAt: createdAt,
                endedAt: null,
                expiresAt: tieTs1,
                fenceToken: "ft-keep-2",
                status: "running",
                createdAt,
            },
        );

        await db.hostedSandboxLease.createMany({ data: leaseRows });
        return { now, liveMachineIds, liveLeaseIds, eligibleLeaseIds, preservedOtherIds };
    }

    it("advances past a live-machine head larger than batchSize during runRetentionSweep and resets cleanly across sweeps", async () => {
        const { now, liveMachineIds, liveLeaseIds, eligibleLeaseIds, preservedOtherIds } = await seedStarvationFixture();

        const sweep = await runRetentionSweep({
            policy: createKeepForeverPolicy(false, 5),
            now,
        });

        const remainingAfterSweep1 = await db.hostedSandboxLease.findMany({
            select: { id: true },
            orderBy: { id: "asc" },
        });
        const remainingIds1 = remainingAfterSweep1.map((row) => row.id);

        console.info("W98A6_SWEEP_RESULT", JSON.stringify({
            deleted: sweep.byRule.hostedSandboxLeaseExpiry ?? 0,
            detail: sweep.details.hostedSandboxLeaseExpiry,
            remainingCount: remainingIds1.length,
        }));

        expect(sweep.byRule.hostedSandboxLeaseExpiry).toBe(5);
        expect(sweep.details.hostedSandboxLeaseExpiry).toMatchObject({
            deleted: 5,
            candidatesExamined: 15,
            stopReason: "exhausted",
        });
        expect(sweep.details.hostedSandboxLeaseExpiry!.batches).toBeGreaterThanOrEqual(3);

        for (const id of eligibleLeaseIds) {
            expect(remainingIds1).not.toContain(id);
        }
        expect(remainingIds1).toEqual([...liveLeaseIds, ...preservedOtherIds].sort());

        // Statelessness between sweeps: archiving the oldest live machine makes its lease eligible
        // on the next independent sweep (cursor must reset cleanly to the beginning).
        await db.managedMachine.update({
            where: { id: liveMachineIds[0]! },
            data: { archivedAt: now },
        });
        const sweep2 = await runRetentionSweep({
            policy: createKeepForeverPolicy(false, 5),
            now,
        });
        expect(sweep2.byRule.hostedSandboxLeaseExpiry).toBe(1);
        expect(await db.hostedSandboxLease.findUnique({ where: { id: liveLeaseIds[0]! } })).toBeNull();
        expect(await db.hostedSandboxLease.count()).toBe(11);
    });

    it("paginates directly through pruneExpiredTerminalHostedSandboxLeases across timestamp ties without skipping or starving", async () => {
        const { now, liveLeaseIds, eligibleLeaseIds, preservedOtherIds } = await seedStarvationFixture();

        let after: Readonly<{ expiresAt: Date; id: string }> | undefined;
        let totalDeleted = 0;
        let totalExamined = 0;
        const batches: Array<{ deleted: number; examined: number; hasMore: boolean; nextCursorId?: string }> = [];

        for (let guard = 0; guard < 10; guard++) {
            const page = await pruneExpiredTerminalHostedSandboxLeases({
                batchSize: 4,
                now,
                ...(after ? { after } : {}),
            });
            batches.push({
                deleted: page.deleted,
                examined: page.examined,
                hasMore: page.hasMore,
                nextCursorId: page.nextCursor?.id,
            });
            totalDeleted += page.deleted;
            totalExamined += page.examined;
            after = page.nextCursor;
            if (!page.hasMore) break;
        }

        console.info("W98A6_DIRECT_CURSOR_BATCHES", JSON.stringify({ totalDeleted, totalExamined, batches }));

        // Batch 1 hits only tieTs1 live-machine rows: deleted=0 MUST still report hasMore=true + nextCursor!
        expect(batches[0]).toMatchObject({
            deleted: 0,
            examined: 4,
            hasMore: true,
            nextCursorId: "lease-live-04",
        });
        expect(batches[1]).toMatchObject({
            deleted: 0,
            examined: 4,
            hasMore: true,
            nextCursorId: "lease-live-08",
        });
        expect(totalDeleted).toBe(5);
        expect(totalExamined).toBe(15);
        expect(batches[batches.length - 1]!.hasMore).toBe(false);

        const remaining = await db.hostedSandboxLease.findMany({
            select: { id: true },
            orderBy: { id: "asc" },
        });
        for (const id of eligibleLeaseIds) {
            expect(remaining.map((r) => r.id)).not.toContain(id);
        }
        expect(remaining.map((r) => r.id)).toEqual([...liveLeaseIds, ...preservedOtherIds].sort());
    });

    it("preserves dryRun semantics without deleting any HostedSandboxLease rows", async () => {
        const { now } = await seedStarvationFixture();

        const drySweep = await runRetentionSweep({
            policy: createKeepForeverPolicy(true, 5),
            now,
        });
        expect(drySweep.byRule.hostedSandboxLeaseExpiry).toBe(0);
        expect(await db.hostedSandboxLease.count()).toBe(17);

        const scheduledDrySweep = await runRetentionSweep({
            policy: createKeepForeverPolicy(true, 5),
            now,
            scheduled: true,
        });
        expect(scheduledDrySweep.byRule.hostedSandboxLeaseExpiry).toBe(0);
        expect(await db.hostedSandboxLease.count()).toBe(17);

        await expect(runRetentionDryRun({ env: {}, now })).resolves.toMatchObject({ status: "ok" });
        expect(await db.hostedSandboxLease.count()).toBe(17);
        expect(
            await db.simpleCache.findUnique({
                where: { key: HOSTED_SANDBOX_LEASE_RETENTION_CURSOR_KEY },
            }),
        ).toBeNull();
    });

    it("persists cursor across budget-limited scheduled sweeps, prunes all eligible leases, preserves live/active leases, and wraps to revisit newly eligible older rows", async () => {
        const { now, liveMachineIds, liveLeaseIds, eligibleLeaseIds, preservedOtherIds } = await seedStarvationFixture();
        const budgetPolicy = createKeepForeverPolicy(false, 5, 10);

        // Sweep 1: maxCandidatesPerRulePerRun=10 matches the exact 10 live-machine head rows.
        const sweep1 = await runRetentionSweep({
            policy: budgetPolicy,
            now,
            scheduled: true,
        });
        const cursorAfterSweep1 = await db.simpleCache.findUnique({
            where: { key: HOSTED_SANDBOX_LEASE_RETENTION_CURSOR_KEY },
            select: { value: true },
        });
        const remainingAfterSweep1 = await db.hostedSandboxLease.count();

        // Sweep 2: fresh runRetentionSweep call (fresh rule registry) must resume past the
        // 10 live-machine rows via the persisted SimpleCache cursor, prune all 5 eligible rows,
        // preserve all live/unexpired/running leases, and clear the cursor upon tail exhaustion.
        const sweep2 = await runRetentionSweep({
            policy: budgetPolicy,
            now,
            scheduled: true,
        });
        const cursorAfterSweep2 = await db.simpleCache.findUnique({
            where: { key: HOSTED_SANDBOX_LEASE_RETENTION_CURSOR_KEY },
            select: { value: true },
        });
        const remainingRowsAfterSweep2 = await db.hostedSandboxLease.findMany({
            select: { id: true },
            orderBy: { id: "asc" },
        });
        const remainingIdsAfterSweep2 = remainingRowsAfterSweep2.map((row) => row.id);

        console.info("W98A6_V2_BUDGET_SWEEPS", JSON.stringify({
            sweep1: {
                deleted: sweep1.byRule.hostedSandboxLeaseExpiry ?? 0,
                detail: sweep1.details.hostedSandboxLeaseExpiry,
                remainingCount: remainingAfterSweep1,
                persistedCursor: cursorAfterSweep1?.value ?? null,
            },
            sweep2: {
                deleted: sweep2.byRule.hostedSandboxLeaseExpiry ?? 0,
                detail: sweep2.details.hostedSandboxLeaseExpiry,
                remainingCount: remainingIdsAfterSweep2.length,
                persistedCursor: cursorAfterSweep2?.value ?? null,
            },
        }));

        expect(sweep1.byRule.hostedSandboxLeaseExpiry).toBe(0);
        expect(sweep1.details.hostedSandboxLeaseExpiry).toMatchObject({
            deleted: 0,
            candidatesExamined: 10,
            batches: 2,
            stopReason: "candidate_budget",
        });
        expect(remainingAfterSweep1).toBe(17);

        expect(sweep2.byRule.hostedSandboxLeaseExpiry).toBe(5);
        expect(sweep2.details.hostedSandboxLeaseExpiry).toMatchObject({
            deleted: 5,
            candidatesExamined: 5,
            stopReason: "exhausted",
        });

        expect(cursorAfterSweep1).not.toBeNull();
        expect(JSON.parse(cursorAfterSweep1!.value)).toEqual({
            v: 1,
            expiresAt: "2026-12-09T09:00:00.000Z",
            id: "lease-live-10",
        });
        expect(cursorAfterSweep2).not.toBeNull();
        expect(JSON.parse(cursorAfterSweep2!.value)).toEqual({
            v: 1,
            expiresAt: null,
            id: null,
        });

        for (const id of eligibleLeaseIds) {
            expect(remainingIdsAfterSweep2).not.toContain(id);
        }
        expect(remainingIdsAfterSweep2).toEqual([...liveLeaseIds, ...preservedOtherIds].sort());

        // Archive the oldest live ManagedMachine; Sweep 3 must wrap back to the start after
        // Sweep 2 cleared the cursor and prune the newly eligible older lease while preserving
        // the remaining 9 live-machine + unexpired + running leases.
        await db.managedMachine.update({
            where: { id: liveMachineIds[0]! },
            data: { archivedAt: now },
        });
        const sweep3 = await runRetentionSweep({
            policy: budgetPolicy,
            now,
            scheduled: true,
        });
        const remainingRowsAfterSweep3 = await db.hostedSandboxLease.findMany({
            select: { id: true },
            orderBy: { id: "asc" },
        });
        const remainingIdsAfterSweep3 = remainingRowsAfterSweep3.map((row) => row.id);

        console.info("W98A6_V2_WRAP_SWEEP3", JSON.stringify({
            deleted: sweep3.byRule.hostedSandboxLeaseExpiry ?? 0,
            detail: sweep3.details.hostedSandboxLeaseExpiry,
            remainingCount: remainingIdsAfterSweep3.length,
        }));

        expect(sweep3.byRule.hostedSandboxLeaseExpiry).toBe(1);
        expect(remainingIdsAfterSweep3).not.toContain(liveLeaseIds[0]!);
        expect(remainingIdsAfterSweep3).toEqual([...liveLeaseIds.slice(1), ...preservedOtherIds].sort());
    });

    it("fails closed when the persisted hostedSandboxLease cursor in SimpleCache is malformed", async () => {
        const { now } = await seedStarvationFixture();
        await db.simpleCache.create({
            data: {
                key: HOSTED_SANDBOX_LEASE_RETENTION_CURSOR_KEY,
                value: "{not-valid-json",
            },
        });

        const sweep = await runRetentionSweep({
            policy: createKeepForeverPolicy(false, 5),
            now,
            scheduled: true,
        });

        expect(sweep.byRule.hostedSandboxLeaseExpiry).toBe(0);
        expect(await db.hostedSandboxLease.count()).toBe(17);
    });

    it("uses HostedSandboxLease_status_expiresAt_idx for initial and cursor-resumed SQLite queries", async () => {
        const { now } = await seedStarvationFixture();
        const cutoff = new Date("2026-12-10T00:00:00.000Z");
        const cursorTs = new Date("2026-12-09T08:00:00.000Z");

        const initialPlan = await db.$queryRawUnsafe<Array<{ detail?: string }>>(
            `EXPLAIN QUERY PLAN
             SELECT id, expiresAt, managedMachineId
             FROM HostedSandboxLease
             WHERE status IN ('settled', 'failed')
               AND expiresAt <= ?
               AND createdAt < ?
               AND (endedAt IS NULL OR endedAt <= ?)
             ORDER BY expiresAt ASC, id ASC
             LIMIT 5`,
            cutoff.getTime(),
            cutoff.getTime(),
            cutoff.getTime(),
        );
        const resumedPlan = await db.$queryRawUnsafe<Array<{ detail?: string }>>(
            `EXPLAIN QUERY PLAN
             SELECT id, expiresAt, managedMachineId
             FROM HostedSandboxLease
             WHERE status IN ('settled', 'failed')
               AND expiresAt >= ?
               AND expiresAt <= ?
               AND createdAt < ?
               AND (endedAt IS NULL OR endedAt <= ?)
               AND (expiresAt > ? OR (expiresAt = ? AND id > ?))
             ORDER BY expiresAt ASC, id ASC
             LIMIT 5`,
            cursorTs.getTime(),
            cutoff.getTime(),
            cutoff.getTime(),
            cutoff.getTime(),
            cursorTs.getTime(),
            cursorTs.getTime(),
            "lease-live-04",
        );

        const initialDetails = initialPlan.map((row) => String(row.detail ?? "")).join(" | ");
        const resumedDetails = resumedPlan.map((row) => String(row.detail ?? "")).join(" | ");
        console.info("W98A6_SQLITE_EXPLAIN", JSON.stringify({ initialDetails, resumedDetails }));

        expect(initialDetails).toContain("HostedSandboxLease_status_expiresAt_idx");
        expect(resumedDetails).toContain("HostedSandboxLease_status_expiresAt_idx");
    });
});
