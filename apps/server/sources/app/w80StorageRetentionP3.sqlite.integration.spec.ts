import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { createUsageEventRetentionRule } from "@/app/retention/rules/usageEventRetentionRule";
import { evaluateTeamCredentialUsageCountersInTx } from "@/app/teams/credentials/teamCredentialUsageCounters";
import { nativeUsageCoverageKind } from "@/app/usage/nativeUsageSourceCoverage";
import { usageAccountingProjectionKey } from "@/app/usage/query/usageAccountingProjectionKey";
import { eventRouter } from "@/app/events/eventRouter";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { decodeBase64 } from "privacy-kit";
import {
    admitHostedPresetSandbox,
    enrollHostedPresetSandboxInTx,
    issueHostedPresetControllerJobCapabilityInTx,
} from "@/app/machines/managed/hostedPresetController";
import {
    invalidateManagedMachineInTx,
    storeOpaquePresetLaunch,
} from "@/app/machines/managed/managedRows";

describe("W80 P03 Storage Retention & invalidateManagedMachinesInTx SQL cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${"8".repeat(32)}`;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w80-storage-p3-",
            initAuth: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(async () => {
        await db.usageAccountingProjection.deleteMany();
        await db.usageEvent.deleteMany();
        await db.teamCredentialUsageLimit.deleteMany();
        await db.teamCredentialResource.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.hostedSandboxLease.deleteMany();
        await db.sandboxCreditEntry.deleteMany();
        await db.managedMachine.deleteMany();
        await db.managedMachinePreset.deleteMany();
        await db.accountChange.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
    });

    it("1. usageEventRetentionRule prunes expired UsageAccountingProjection rows aligned with usageEvents cutoff while keeping active/overlapping buckets and rebuilding on miss", async () => {
        const custodian = await db.account.create({ data: { publicKey: `pk-custodian-${randomUUID()}`, encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: `pk-member-${randomUUID()}`, encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "W80 Team" } });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: "Shared Key",
                sourceBindingJson: "{}",
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "team_context_required",
                allMembersDeliveryMode: "brokered",
            },
        });
        const createdAt = new Date("2026-09-01T00:00:00.000Z");
        const dayLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "resource",
                subjectId: "",
                period: "day",
                metric: "total_tokens",
                maximum: "10000",
                createdAt,
            },
        });
        const monthLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "resource",
                subjectId: "",
                period: "month",
                metric: "total_tokens",
                maximum: "50000",
                createdAt,
            },
        });

        // Materialize projections for an expired day (2026-09-05 -> validUntilMs 2026-09-06T00:00Z)
        // and an active/recent day (2026-09-07 -> validUntilMs 2026-09-08T00:00Z) plus month (validUntilMs 2026-10-01T00:00Z).
        const limits = [dayLimit, monthLimit];
        await inTx((tx) => evaluateTeamCredentialUsageCountersInTx(tx, {
            resourceId: resource.id,
            custodianAccountId: custodian.id,
            actorAccountId: member.id,
            limits,
            currentGroupIds: [],
            now: new Date("2026-09-05T12:00:00.000Z"),
        }));
        await inTx((tx) => evaluateTeamCredentialUsageCountersInTx(tx, {
            resourceId: resource.id,
            custodianAccountId: custodian.id,
            actorAccountId: member.id,
            limits,
            currentGroupIds: [],
            now: new Date("2026-09-07T12:00:00.000Z"),
        }));

        // Also seed two point-in-time projections (validUntilMs = null): one before cutoff, one after cutoff.
        const oldPointKey = usageAccountingProjectionKey(["point", custodian.id, "old"]);
        const recentPointKey = usageAccountingProjectionKey(["point", custodian.id, "recent"]);
        await db.usageAccountingProjection.createMany({
            data: [
                {
                    // How far a computer's source was read: current however old it is.
                    recordKey: "native-coverage",
                    accountId: custodian.id,
                    kind: nativeUsageCoverageKind,
                    observedAtMs: BigInt(Date.parse("2026-09-05T10:00:00.000Z")),
                    validFromMs: 1n,
                    validUntilMs: null,
                    payload: "complete",
                },
                {
                    recordKey: oldPointKey,
                    accountId: custodian.id,
                    kind: "point",
                    observedAtMs: BigInt(Date.parse("2026-09-05T10:00:00.000Z")),
                    validFromMs: BigInt(Date.parse("2026-09-05T10:00:00.000Z")),
                    validUntilMs: null,
                    payload: "{}",
                },
                {
                    recordKey: recentPointKey,
                    accountId: custodian.id,
                    kind: "point",
                    observedAtMs: BigInt(Date.parse("2026-09-08T00:00:00.000Z")),
                    validFromMs: BigInt(Date.parse("2026-09-08T00:00:00.000Z")),
                    validUntilMs: null,
                    payload: "{}",
                },
            ],
        });

        // Total projections: 3 teamSpend (day 09-05, day 09-07, month 09) + 2 point + 1 native coverage = 6.
        expect(await db.usageAccountingProjection.count({ where: { accountId: custodian.id } })).toBe(6);

        const basePolicy = readRetentionPolicyFromEnv({});
        const sweepNow = new Date("2026-09-08T13:00:00.000Z"); // days: 1 -> cutoff = 2026-09-07T13:00:00.000Z

        // keep_forever must not delete any UsageAccountingProjection rows.
        const keepForever = await createUsageEventRetentionRule().run({
            policy: { ...basePolicy, enabled: true, domains: { ...basePolicy.domains, usageEvents: { mode: "keep_forever" } } },
            now: sweepNow, batchSize: 100, maxDeletesPerRulePerRun: 100, dryRun: false,
        });
        expect(keepForever.deleted).toBe(0);
        expect(await db.usageAccountingProjection.count({ where: { accountId: custodian.id } })).toBe(6);

        // dryRun must report expired projections (day 09-05 + oldPoint = 2) across paginated passes without deleting.
        const previewRule = createUsageEventRetentionRule();
        const dry1 = await previewRule.run({
            policy: { ...basePolicy, enabled: true, domains: { ...basePolicy.domains, usageEvents: { mode: "delete_older_than", days: 1 } } },
            now: sweepNow, batchSize: 1, maxDeletesPerRulePerRun: 1, dryRun: true,
        });
        const dry2 = await previewRule.run({
            policy: { ...basePolicy, enabled: true, domains: { ...basePolicy.domains, usageEvents: { mode: "delete_older_than", days: 1 } } },
            now: sweepNow, batchSize: 1, maxDeletesPerRulePerRun: 1, dryRun: true,
        });
        expect(dry1.deleted).toBe(1);
        expect(dry1.hasMore).toBe(true);
        expect(dry2.deleted).toBe(1);
        expect(await db.usageAccountingProjection.count({ where: { accountId: custodian.id } })).toBe(6);

        // Enforcing sweep with 0 UsageEvent rows must still prune the 2 expired UsageAccountingProjection rows
        // and preserve the 4 current rows (day 09-07, month 09, recentPoint, native coverage).
        const enforced = await createUsageEventRetentionRule().run({
            policy: { ...basePolicy, enabled: true, domains: { ...basePolicy.domains, usageEvents: { mode: "delete_older_than", days: 1 } } },
            now: sweepNow, batchSize: 100, maxDeletesPerRulePerRun: 100, dryRun: false,
        });
        expect(enforced.deleted).toBe(2);
        const remaining = await db.usageAccountingProjection.findMany({
            where: { accountId: custodian.id },
            select: { recordKey: true, validUntilMs: true },
        });
        expect(remaining).toHaveLength(4);
        expect(remaining.map((r) => r.recordKey)).toContain("native-coverage");
        expect(remaining.map((r) => r.recordKey)).toContain(recentPointKey);
        expect(remaining.map((r) => r.recordKey)).not.toContain(oldPointKey);

        // Rebuilding the pruned 2026-09-05 day counter on demand succeeds cleanly from retained UsageEvent rows.
        const rebuilt = await inTx((tx) => evaluateTeamCredentialUsageCountersInTx(tx, {
            resourceId: resource.id,
            custodianAccountId: custodian.id,
            actorAccountId: member.id,
            limits: [dayLimit],
            currentGroupIds: [],
            now: new Date("2026-09-05T12:00:00.000Z"),
        }));
        expect(rebuilt).toMatchObject({ ok: true, applied: [{ limitId: dayLimit.id, recorded: 0 }] });
    });

    it("2. enrollHostedPresetSandboxInTx drops ManagedMachine SELECTs from 7 -> 2 via invalidateManagedMachinesInTx (controllerMachineId === null)", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetId = `preset-w80-${randomUUID()}`;
        const runId = `run-w80-${randomUUID()}`;
        const plainPresetContent = {
            t: "plain" as const,
            v: {
                v: 1 as const,
                name: "Fly Preset",
                launch: {
                    name: "Fly",
                    provider: { pluginId: "happier.machine.fly", localId: "fly" },
                    schemaVersion: 1,
                    choices: { region: "iad" },
                },
                hostedProviderSecretRef: { resourceId: randomUUID(), resourceRevision: 1 },
                funding: { kind: "customerProviderAccount" as const },
            },
        };
        await db.managedMachinePreset.create({
            data: {
                id: presetId,
                name: "Fly Enroll Preset",
                homeId,
                custodian: { connect: { id: account.id } },
                revision: 1,
                configurationRevision: 0,
                launch: storeOpaquePresetLaunch({
                    contentEncryptionMode: "plain",
                    content: plainPresetContent,
                    recipients: [],
                }) as any,
                retentionOverride: { kind: "until-delete" },
                wakeOnAcceptedMessage: true,
            },
        });

        const job = await inTx((tx) => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            requestId: runId,
            presetId,
        }));
        const admitted = await admitHostedPresetSandbox({ job });

        const managedFinds: string[] = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === "ManagedMachine" && req.action.startsWith("find")) {
                    managedFinds.push(req.action);
                }
            },
        });
        try {
            const enrolled = await inTx((tx) => enrollHostedPresetSandboxInTx(tx, {
                job,
                managedId: admitted.machine.id,
                nativeResource: { machineId: "fly-vm-w80" },
                installationMlDsa65PublicKey: randomBytes(32),
            }));
            expect(enrolled.managedId).toBe(admitted.machine.id);
            expect(enrolled.enrolledMachineId).toBeTruthy();
        } finally {
            stop();
        }
        // 1 initial findUnique in enrollHostedPresetSandboxInTx + 1 findMany in invalidateManagedMachinesInTx (0 devcontainer child SELECTs, 0 repeat fence SELECTs).
        expect(managedFinds).toHaveLength(2);
        const policyChanges = await db.accountChange.findMany({
            where: { accountId: account.id, kind: "account", entityId: admitted.machine.id },
        });
        expect(policyChanges).toHaveLength(1);
    });

    it("3. invalidateManagedMachinesInTx preserves identical devcontainer child & controller replacement semantics while cutting ManagedMachine SELECTs from 6 -> 1", async () => {
        const activeHomeId = await getOrCreateServerIdentityId(process.env);
        expect(activeHomeId).toBe(homeId);
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const controller1 = await db.machine.create({
            data: { id: `ctrl-1-${randomUUID()}`, accountId: account.id, installationId: `inst-c1-${randomUUID()}`, active: true, metadata: "{}" },
        });
        const controller2 = await db.machine.create({
            data: { id: `ctrl-2-${randomUUID()}`, accountId: account.id, installationId: `inst-c2-${randomUUID()}`, active: true, metadata: "{}" },
        });
        const guest = await db.machine.create({
            data: {
                id: `guest-${randomUUID()}`,
                accountId: account.id,
                installationId: `inst-g-${randomUUID()}`,
                active: true,
                metadata: encodePlainMachineStoredContent({ host: "guest", platform: "linux" }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
            },
        });
        const devcontainerResource = {
            contributionRef: { pluginId: "happier.machine.devcontainer", localId: "devcontainer" },
            schemaVersion: 1,
            value: { containerId: "dc-w80" },
            devcontainerObservation: {
                nativeResourceId: "dc-w80",
                user: "vscode",
                workspaceFolder: "/workspaces/app",
                storage: { kind: "child", childPath: "/workspaces/app" },
            },
        };
        const created = await db.managedMachine.create({
            data: {
                id: `managed-dc-${randomUUID()}`,
                homeId,
                custodianAccountId: account.id,
                controllerMachineId: controller1.id,
                controllerInstallationId: controller1.installationId,
                admittedActionRequestId: `req-dc-${randomUUID()}`,
                admittedInput: { enrollmentAccountId: account.id },
                launch: {},
                retention: { kind: "until-delete" },
                wakeOnAcceptedMessage: true,
                allocation: "bound",
                creationState: "active",
                resource: devcontainerResource as any,
                enrolledMachineId: null,
            },
        });

        // Case A: enrollment transitions null -> guest.id on a devcontainer (controllerMachineId !== null).
        const emitted: unknown[] = [];
        const emitSpy = vi.spyOn(eventRouter, "emitUpdate").mockImplementation((event: unknown) => {
            emitted.push(event);
        });
        try {
            const managedFindsA: string[] = [];
            const stopA = observeSqliteRequests({
                before: (req) => {
                    if (req.model === "ManagedMachine" && req.action.startsWith("find")) {
                        managedFindsA.push(req.action);
                    }
                },
            });
            try {
                await inTx(async (tx) => {
                    await tx.managedMachine.update({
                        where: { id: created.id },
                        data: { enrolledMachineId: guest.id },
                    });
                    await invalidateManagedMachineInTx(tx, created);
                });
            } finally {
                stopA();
            }
            // Only 1 ManagedMachine SELECT inside invalidateManagedMachineInTx (down from 6), and devcontainerChild is emitted.
            expect(managedFindsA).toHaveLength(1);
            const childEmit = emitted.find((e: any) => e?.payload?.body?.t === "update-machine" && e?.payload?.body?.machineId === guest.id) as any;
            expect(childEmit?.payload?.body?.devcontainerChild).toMatchObject({
                relation: { managedMachineId: created.id, managedMachineKind: "devcontainer", parentMachineId: controller1.id },
                observation: { nativeResourceId: "dc-w80", workspaceFolder: "/workspaces/app" },
            });

            // Case B: revoked guest Machine must resolve devcontainerChild to null (isCurrentMachineManagedEnrollment check preserved).
            emitted.length = 0;
            const beforeRevoke = await db.managedMachine.findUniqueOrThrow({ where: { id: created.id } });
            await db.machine.update({ where: { id: guest.id }, data: { revokedAt: new Date() } });
            await inTx(async (tx) => {
                await invalidateManagedMachineInTx(tx, beforeRevoke);
            });
            const revokeEmit = emitted.find((e: any) => e?.payload?.body?.t === "update-machine" && e?.payload?.body?.machineId === guest.id) as any;
            expect(revokeEmit?.payload?.body?.devcontainerChild).toBeNull();

            // Case C: controller replacement emits machine-key AccountChange for the former controller.
            const beforeReplace = await db.managedMachine.findUniqueOrThrow({ where: { id: created.id } });
            await db.accountChange.deleteMany({ where: { accountId: account.id } });
            await inTx(async (tx) => {
                await tx.managedMachine.update({
                    where: { id: created.id },
                    data: { controllerMachineId: controller2.id, controllerInstallationId: controller2.installationId },
                });
                await invalidateManagedMachineInTx(tx, beforeReplace);
            });
            const formerControllerChange = await db.accountChange.findFirst({
                where: { accountId: account.id, kind: "machine", entityId: controller1.id },
            });
            expect(formerControllerChange).not.toBeNull();
        } finally {
            emitSpy.mockRestore();
        }
    });
});
