import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import { MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/machines/managed/managedMachinePresetV1";

import {
    hasAdmittedAdditionalAutomationAssignmentInTx,
    listDaemonAssignments,
} from "@/app/automations/automationAssignmentService";
import { resolveCurrentMachineRecipientAccountIdsInTx } from "@/app/machines/machineAccess";
import { invalidatePresetsInTx } from "@/app/machines/managed/machinePresetService";
import { readManagedMachinePublicationAudienceInTx } from "@/app/machines/managed/managedRows";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

type CapturedRequest = Readonly<{
    model?: string;
    action: string;
    rawSql?: string;
    transactionId?: string;
}>;

async function measureSqliteRequests<T>(run: () => Promise<T>): Promise<{
    result: T;
    requests: CapturedRequest[];
    maxConcurrentTxOps: number;
}> {
    const requests: CapturedRequest[] = [];
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            requests.push({
                model: req.model,
                action: req.action,
                rawSql: req.rawSql,
                transactionId: req.transactionId,
            });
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
        return { result, requests, maxConcurrentTxOps };
    } finally {
        stop();
    }
}

async function createPlainAccount(name: string) {
    return db.account.create({
        data: {
            publicKey: `pk-${randomUUID()}`,
            encryptionMode: "plain",
            name,
        },
    });
}

async function createPublishedPlainMachine(accountId: string, machineId = `machine-${randomUUID()}`) {
    const installationId = randomUUID();
    await db.machine.create({
        data: {
            id: machineId,
            accountId,
            installationId,
            metadata: encodePlainMachineStoredContent({
                host: "test-host",
                platform: "linux",
                happyCliVersion: "0.3.0",
                homeDir: "/home/test",
                happyHomeDir: "/home/test/.happier",
            }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        },
    });
    return { machineId, installationId };
}

describe("Wave-18 automation assignments & publication audience SQL cost and parity (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w18-auto-audience-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: "srv_w18_auto_audience",
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.managedMachinePreset.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.machineKeyEnvelope.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("F2a: listDaemonAssignments batches frozen automation representatives in O(1) SQL with exact ordering and eligibility parity", async () => {
        const account = await createPlainAccount("Frozen Owner");
        const { machineId } = await createPublishedPlainMachine(account.id);
        const { machineId: otherMachineId } = await createPublishedPlainMachine(account.id);

        const seedFrozenAutomations = async (count: number) => {
            const expectedTopByAutomationId = new Map<string, { runId: string; priority: number; nextClaimAt: Date }>();
            for (let i = 0; i < count; i += 1) {
                const baseMs = Date.UTC(2026, 11, 20, 12, i, 0);
                const automation = await db.automation.create({
                    data: {
                        accountId: account.id,
                        name: `Frozen Automation ${i}`,
                        enabled: false,
                        templateCiphertext: "{}",
                        maxConcurrentRuns: i === 0 ? 1 : null,
                    },
                });
                const dueEarly = new Date(baseMs + 10_000);
                const dueMid = new Date(baseMs + 20_000);
                const dueLate = new Date(baseMs + 30_000);
                const leaseExpiry = new Date(baseMs + 5_000);

                if (i === 0) {
                    // Automation 0 is capped (maxConcurrentRuns=1) by a running leased run:
                    // the queued run is ineligible due to rule cap, so the leased running run must win.
                    const leasedRun = await db.automationRun.create({
                        data: {
                            id: `run-f-${count}-${i}-leased`,
                            accountId: account.id,
                            automationId: automation.id,
                            originKind: "automation",
                            causeKind: "manual",
                            causeOccurredAt: new Date(baseMs),
                            scheduledAt: new Date(baseMs),
                            executionInputEnvelope: "{}",
                            state: "running",
                            dueAt: dueLate,
                            leaseExpiresAt: leaseExpiry,
                            updatedAt: new Date(baseMs + 1_000),
                            assignments: {
                                create: { machineId, priority: 1 },
                            },
                        },
                    });
                    await db.automationRun.create({
                        data: {
                            id: `run-f-${count}-${i}-capped-queued`,
                            accountId: account.id,
                            automationId: automation.id,
                            originKind: "automation",
                            causeKind: "manual",
                            causeOccurredAt: new Date(baseMs),
                            scheduledAt: new Date(baseMs),
                            state: "queued",
                            dueAt: dueEarly,
                            updatedAt: new Date(baseMs + 9_000),
                            assignments: {
                                create: { machineId, priority: 99 },
                            },
                        },
                    });
                    expectedTopByAutomationId.set(automation.id, {
                        runId: leasedRun.id,
                        priority: 1,
                        nextClaimAt: leaseExpiry,
                    });
                    continue;
                }

                // Terminal run with huge priority must be excluded.
                await db.automationRun.create({
                    data: {
                        id: `run-f-${count}-${i}-terminal`,
                        accountId: account.id,
                        automationId: automation.id,
                        originKind: "automation",
                        causeKind: "manual",
                        causeOccurredAt: new Date(baseMs),
                        scheduledAt: new Date(baseMs),
                        state: "succeeded",
                        dueAt: dueEarly,
                        updatedAt: new Date(baseMs + 50_000),
                        assignments: {
                            create: { machineId, priority: 100 },
                        },
                    },
                });

                // Run assigned only to another machine must be excluded.
                await db.automationRun.create({
                    data: {
                        id: `run-f-${count}-${i}-other-machine`,
                        accountId: account.id,
                        automationId: automation.id,
                        originKind: "automation",
                        causeKind: "manual",
                        causeOccurredAt: new Date(baseMs),
                        scheduledAt: new Date(baseMs),
                        state: "queued",
                        dueAt: dueEarly,
                        updatedAt: new Date(baseMs + 40_000),
                        assignments: {
                            create: { machineId: otherMachineId, priority: 50 },
                        },
                    },
                });

                // Lower priority queued run (has earliest dueAt -> contributes to nextClaimAt, NOT representative).
                await db.automationRun.create({
                    data: {
                        id: `run-f-${count}-${i}-low-prio`,
                        accountId: account.id,
                        automationId: automation.id,
                        originKind: "automation",
                        causeKind: "manual",
                        causeOccurredAt: new Date(baseMs),
                        scheduledAt: new Date(baseMs),
                        state: "queued",
                        dueAt: dueEarly,
                        updatedAt: new Date(baseMs + 30_000),
                        assignments: {
                            create: { machineId, priority: 2 },
                        },
                    },
                });

                // Two equal top-priority runs with identical updatedAt: lexicographically smaller runId ASC must win!
                const tieUpdatedAt = new Date(baseMs + 25_000);
                const topPriority = 5 + (i % 3);
                const winner = await db.automationRun.create({
                    data: {
                        id: `run-f-${count}-${String(i).padStart(2, "0")}-a-winner`,
                        accountId: account.id,
                        automationId: automation.id,
                        originKind: "automation",
                        causeKind: "manual",
                        causeOccurredAt: new Date(baseMs),
                        scheduledAt: new Date(baseMs),
                        state: "queued",
                        dueAt: dueLate,
                        updatedAt: tieUpdatedAt,
                        assignments: {
                            create: { machineId, priority: topPriority },
                        },
                    },
                });
                await db.automationRun.create({
                    data: {
                        id: `run-f-${count}-${String(i).padStart(2, "0")}-b-loser`,
                        accountId: account.id,
                        automationId: automation.id,
                        originKind: "automation",
                        causeKind: "manual",
                        causeOccurredAt: new Date(baseMs),
                        scheduledAt: new Date(baseMs),
                        state: "queued",
                        dueAt: dueMid,
                        updatedAt: tieUpdatedAt,
                        assignments: {
                            create: { machineId, priority: topPriority },
                        },
                    },
                });
                // Equal top-priority run with earlier updatedAt must lose to tieUpdatedAt.
                await db.automationRun.create({
                    data: {
                        id: `run-f-${count}-${String(i).padStart(2, "0")}-0-older`,
                        accountId: account.id,
                        automationId: automation.id,
                        originKind: "automation",
                        causeKind: "manual",
                        causeOccurredAt: new Date(baseMs),
                        scheduledAt: new Date(baseMs),
                        state: "queued",
                        dueAt: dueMid,
                        updatedAt: new Date(baseMs + 15_000),
                        assignments: {
                            create: { machineId, priority: topPriority },
                        },
                    },
                });

                expectedTopByAutomationId.set(automation.id, {
                    runId: winner.id,
                    priority: topPriority,
                    nextClaimAt: dueEarly,
                });
            }
            return expectedTopByAutomationId;
        };

        // Size 1: F = 2 frozen automations
        const expectedSmall = await seedFrozenAutomations(2);
        const small = await measureSqliteRequests(() => listDaemonAssignments({
            accountId: account.id,
            machineId,
            recipeFeaturePolicy: { workflowsEnabled: true },
        }));
        expect(small.result).toHaveLength(2);
        for (const row of small.result) {
            const expected = expectedSmall.get(row.automation.id);
            expect(expected).toBeDefined();
            expect(row.id).toBe(expected!.runId);
            expect(row.priority).toBe(expected!.priority);
            expect(row.nextClaimAt).toEqual(expected!.nextClaimAt);
        }

        // Clear automation rows and seed F = 10 frozen automations
        await db.automationRunAssignment.deleteMany();
        await db.automationRun.deleteMany();
        await db.automation.deleteMany();

        const expectedLarge = await seedFrozenAutomations(10);
        const large = await measureSqliteRequests(() => listDaemonAssignments({
            accountId: account.id,
            machineId,
            recipeFeaturePolicy: { workflowsEnabled: true },
        }));
        expect(large.result).toHaveLength(10);
        for (const row of large.result) {
            const expected = expectedLarge.get(row.automation.id);
            expect(expected).toBeDefined();
            expect(row.id).toBe(expected!.runId);
            expect(row.priority).toBe(expected!.priority);
            expect(row.nextClaimAt).toEqual(expected!.nextClaimAt);
        }

        // Cost invariant: O(1) SQL across F=2 vs F=10, zero per-automation AutomationRunAssignment.findFirst loop.
        const smallFindFirst = small.requests.filter(
            (r) => r.model === "AutomationRunAssignment" && r.action === "findFirst",
        ).length;
        const largeFindFirst = large.requests.filter(
            (r) => r.model === "AutomationRunAssignment" && r.action === "findFirst",
        ).length;
        expect(smallFindFirst).toBe(0);
        expect(largeFindFirst).toBe(0);
        expect(large.requests.length - small.requests.length).toBe(0);
    });

    it("F2b: hasAdmittedAdditionalAutomationAssignmentInTx evaluates K foreign owners in O(1) SQL with 1 Machine read and maxConcurrentTxOps === 1", async () => {
        const installedAccount = await createPlainAccount("Installed Custodian");
        const { machineId, installationId } = await createPublishedPlainMachine(installedAccount.id);

        const seedForeignOwners = async (count: number, mode: "ungranted" | "pq_granted") => {
            const ownerIds: string[] = [];
            for (let i = 0; i < count; i += 1) {
                const owner = mode === "pq_granted"
                    ? await db.account.create({
                        data: {
                            publicKey: `pk-pq-${randomUUID()}`,
                            encryptionMode: "e2ee",
                            pqSigningPublicKey: new Uint8Array([1, 2, 3, 4]),
                            name: `PQ Foreign Owner ${i}`,
                        },
                    })
                    : await createPlainAccount(`Foreign Owner ${i}`);
                ownerIds.push(owner.id);

                if (mode === "pq_granted") {
                    await db.machineGrant.create({
                        data: {
                            machineId,
                            principalKind: "account",
                            accountId: owner.id,
                            accessLevel: "view",
                            createdByAccountId: installedAccount.id,
                        },
                    });
                }

                await db.automation.create({
                    data: {
                        accountId: owner.id,
                        name: `Foreign Scheduled ${i}`,
                        enabled: true,
                        templateCiphertext: "{}",
                        assignments: {
                            create: { machineId, enabled: true, priority: 0 },
                        },
                        triggers: {
                            create: {
                                kind: "schedule",
                                enabled: true,
                                scheduleKind: "interval",
                                everyMs: 60_000,
                                nextRunAt: new Date(Date.UTC(2026, 11, 22, 0, 0, 0)),
                            },
                        },
                    },
                });
            }
            return ownerIds;
        };

        // Case 1: K=2 vs K=10 ungranted foreign owners (all fail access check -> returns false)
        await seedForeignOwners(2, "ungranted");
        const ungrantedSmall = await measureSqliteRequests(() =>
            inTx((tx) => hasAdmittedAdditionalAutomationAssignmentInTx(tx, {
                machineId,
                machineInstallationId: installationId,
                installedAccountId: installedAccount.id,
            })),
        );
        expect(ungrantedSmall.result).toBe(false);
        expect(ungrantedSmall.maxConcurrentTxOps).toBe(1);
        expect(ungrantedSmall.requests.filter((r) => r.model === "Machine").length).toBe(1);

        await db.automationTrigger.deleteMany();
        await db.automationAssignment.deleteMany();
        await db.automation.deleteMany();

        await seedForeignOwners(10, "ungranted");
        const ungrantedLarge = await measureSqliteRequests(() =>
            inTx((tx) => hasAdmittedAdditionalAutomationAssignmentInTx(tx, {
                machineId,
                machineInstallationId: installationId,
                installedAccountId: installedAccount.id,
            })),
        );
        expect(ungrantedLarge.result).toBe(false);
        expect(ungrantedLarge.maxConcurrentTxOps).toBe(1);
        expect(ungrantedLarge.requests.filter((r) => r.model === "Machine").length).toBe(1);
        expect(ungrantedLarge.requests.length - ungrantedSmall.requests.length).toBe(0);

        // Case 2: K=2 vs K=10 granted PQ-E2EE foreign owners (an encrypted Account's schedule runs on a computer shared with it since 441e762c353 -> true in O(1) SQL)
        await db.automationTrigger.deleteMany();
        await db.automationAssignment.deleteMany();
        await db.automation.deleteMany();
        await db.machineGrant.deleteMany();

        await seedForeignOwners(2, "pq_granted");
        const pqSmall = await measureSqliteRequests(() =>
            inTx((tx) => hasAdmittedAdditionalAutomationAssignmentInTx(tx, {
                machineId,
                machineInstallationId: installationId,
                installedAccountId: installedAccount.id,
            })),
        );
        expect(pqSmall.result).toBe(true);
        expect(pqSmall.maxConcurrentTxOps).toBe(1);

        await db.automationTrigger.deleteMany();
        await db.automationAssignment.deleteMany();
        await db.automation.deleteMany();
        await db.machineGrant.deleteMany();

        await seedForeignOwners(10, "pq_granted");
        const pqLarge = await measureSqliteRequests(() =>
            inTx((tx) => hasAdmittedAdditionalAutomationAssignmentInTx(tx, {
                machineId,
                machineInstallationId: installationId,
                installedAccountId: installedAccount.id,
            })),
        );
        expect(pqLarge.result).toBe(true);
        expect(pqLarge.maxConcurrentTxOps).toBe(1);
        expect(pqLarge.requests.filter((r) => r.model === "Machine").length)
            .toBe(pqSmall.requests.filter((r) => r.model === "Machine").length);
        expect(pqLarge.requests.length - pqSmall.requests.length).toBe(0);

        // Case 3: Adding one admitted plain foreign owner flips result to true with maxConcurrentTxOps === 1
        const admittedOwner = await createPlainAccount("Admitted Plain Foreign Owner");
        await db.machineGrant.create({
            data: {
                machineId,
                principalKind: "account",
                accountId: admittedOwner.id,
                accessLevel: "view",
                createdByAccountId: installedAccount.id,
            },
        });
        await db.automation.create({
            data: {
                accountId: admittedOwner.id,
                name: "Admitted Foreign Scheduled",
                enabled: true,
                templateCiphertext: "{}",
                assignments: {
                    create: { machineId, enabled: true, priority: 0 },
                },
                triggers: {
                    create: {
                        kind: "schedule",
                        enabled: true,
                        scheduleKind: "interval",
                        everyMs: 60_000,
                        nextRunAt: new Date(Date.UTC(2026, 11, 22, 0, 0, 0)),
                    },
                },
            },
        });
        const admittedRun = await measureSqliteRequests(() =>
            inTx((tx) => hasAdmittedAdditionalAutomationAssignmentInTx(tx, {
                machineId,
                machineInstallationId: installationId,
                installedAccountId: installedAccount.id,
            })),
        );
        expect(admittedRun.result).toBe(true);
        expect(admittedRun.maxConcurrentTxOps).toBe(1);
        expect(admittedRun.requests.filter((r) => r.model === "Machine").length)
            .toBe(pqSmall.requests.filter((r) => r.model === "Machine").length);
    });

    it("F4: invalidatePresetsInTx batches T team audiences in O(1) SQL with maxConcurrentTxOps === 1 and exact deduplicated invalidation parity", async () => {
        const sharedActiveMember = await createPlainAccount("Shared Active Member");
        const suspendedAccount = await db.account.create({
            data: {
                publicKey: `pk-susp-${randomUUID()}`,
                encryptionMode: "plain",
                status: "suspended",
                name: "Suspended Account",
            },
        });
        const personalOwner = await createPlainAccount("Personal Preset Owner");

        const seedTeams = async (count: number) => {
            const presetRows: Array<{ teamId: string | null; custodianAccountId: string | null }> = [
                { teamId: null, custodianAccountId: personalOwner.id },
            ];
            const expectedAccountIds = new Set<string>([personalOwner.id, sharedActiveMember.id]);
            for (let i = 0; i < count; i += 1) {
                const team = await db.team.create({ data: { name: `Preset Team ${count}-${i}` } });
                const uniqueActive = await createPlainAccount(`Team ${count}-${i} Active Member`);
                const suspendedMember = await createPlainAccount(`Team ${count}-${i} Suspended Member`);
                expectedAccountIds.add(uniqueActive.id);

                await db.teamMembership.createMany({
                    data: [
                        { teamId: team.id, accountId: sharedActiveMember.id, role: "owner", status: "active" },
                        { teamId: team.id, accountId: uniqueActive.id, role: "member", status: "active" },
                        { teamId: team.id, accountId: suspendedMember.id, role: "member", status: "suspended" },
                        { teamId: team.id, accountId: suspendedAccount.id, role: "member", status: "active" },
                    ],
                });
                presetRows.push({ teamId: team.id, custodianAccountId: null });
            }
            return { presetRows, expectedAccountIds };
        };

        // T = 2 teams
        const smallSeed = await seedTeams(2);
        const small = await measureSqliteRequests(() =>
            inTx((tx) => invalidatePresetsInTx(tx, smallSeed.presetRows)),
        );
        expect(small.maxConcurrentTxOps).toBe(1);
        const smallTeamSelects = small.requests.filter((r) => r.model === "TeamMembership").length;
        expect(smallTeamSelects).toBe(1);
        const smallChanges = await db.accountChange.findMany({
            where: { kind: "account", entityId: MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            select: { accountId: true },
        });
        expect(new Set(smallChanges.map((row) => row.accountId))).toEqual(smallSeed.expectedAccountIds);

        await db.accountChange.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();

        // T = 8 teams
        const largeSeed = await seedTeams(8);
        const large = await measureSqliteRequests(() =>
            inTx((tx) => invalidatePresetsInTx(tx, largeSeed.presetRows)),
        );
        expect(large.maxConcurrentTxOps).toBe(1);
        const largeTeamSelects = large.requests.filter((r) => r.model === "TeamMembership").length;
        expect(largeTeamSelects).toBe(1);
        expect(large.requests.length - small.requests.length).toBe(0);
        const largeChanges = await db.accountChange.findMany({
            where: { kind: "account", entityId: MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 },
            select: { accountId: true },
        });
        expect(new Set(largeChanges.map((row) => row.accountId))).toEqual(largeSeed.expectedAccountIds);
    });

    it("F4: readManagedMachinePublicationAudienceInTx batches M machine audiences in O(1) SQL with maxConcurrentTxOps === 1 and exact scalar parity", async () => {
        const homeId = "srv_w18_auto_audience";
        const creator = await createPlainAccount("Managed Creator");
        const custodian = await createPlainAccount("Managed Custodian");
        const sharedRecipient = await createPlainAccount("Shared Machine Recipient");

        const { machineId: controllerMachineId } = await createPublishedPlainMachine(custodian.id);
        const { machineId: enrolledMachineId } = await createPublishedPlainMachine(custodian.id);
        const managed = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: custodian.id,
                controllerMachineId,
                controllerInstallationId: "inst-w18-controller",
                enrolledMachineId,
                admittedActionRequestId: `req-${randomUUID()}`,
                admittedInput: { enrollmentAccountId: creator.id },
                launch: {},
                retention: {},
                wakeOnAcceptedMessage: false,
            },
        });

        const seedAdditionalMachines = async (count: number) => {
            const machineIds: string[] = [];
            for (let i = 0; i < count; i += 1) {
                const owner = await createPlainAccount(`Extra Machine Owner ${count}-${i}`);
                const recipient = await createPlainAccount(`Extra Machine Recipient ${count}-${i}`);
                const { machineId } = await createPublishedPlainMachine(owner.id);
                await db.machineGrant.createMany({
                    data: [
                        {
                            machineId,
                            principalKind: "account",
                            accountId: recipient.id,
                            accessLevel: "view",
                            createdByAccountId: owner.id,
                        },
                        {
                            machineId,
                            principalKind: "account",
                            accountId: sharedRecipient.id,
                            accessLevel: "admin",
                            createdByAccountId: owner.id,
                        },
                    ],
                });
                machineIds.push(machineId);
            }
            return machineIds;
        };

        // M = 2 additional machines
        const smallMachineIds = await seedAdditionalMachines(2);
        const small = await measureSqliteRequests(() =>
            inTx((tx) => readManagedMachinePublicationAudienceInTx(
                tx,
                { homeId, managedId: managed.id },
                smallMachineIds,
            )),
        );
        expect(small.maxConcurrentTxOps).toBe(1);

        // Parity check against scalar resolveCurrentMachineRecipientAccountIdsInTx
        const expectedSmall = new Set<string>([creator.id]);
        for (const id of [controllerMachineId, enrolledMachineId, ...smallMachineIds]) {
            const scalarAudience = await inTx((tx) => resolveCurrentMachineRecipientAccountIdsInTx(tx, id));
            for (const accountId of scalarAudience) expectedSmall.add(accountId);
        }
        expect(new Set(small.result)).toEqual(expectedSmall);
        expect(small.result.length).toBe(expectedSmall.size);

        // M = 8 additional machines
        const largeMachineIds = await seedAdditionalMachines(8);
        const large = await measureSqliteRequests(() =>
            inTx((tx) => readManagedMachinePublicationAudienceInTx(
                tx,
                { homeId, managedId: managed.id },
                largeMachineIds,
            )),
        );
        expect(large.maxConcurrentTxOps).toBe(1);
        expect(large.requests.length - small.requests.length).toBe(0);

        const expectedLarge = new Set<string>([creator.id]);
        for (const id of [controllerMachineId, enrolledMachineId, ...largeMachineIds]) {
            const scalarAudience = await inTx((tx) => resolveCurrentMachineRecipientAccountIdsInTx(tx, id));
            for (const accountId of scalarAudience) expectedLarge.add(accountId);
        }
        expect(new Set(large.result)).toEqual(expectedLarge);
        expect(large.result.length).toBe(expectedLarge.size);
    });
});
