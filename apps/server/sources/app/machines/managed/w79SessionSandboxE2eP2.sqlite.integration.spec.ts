import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { createFreshBoundLayout1SessionInTx } from "@/app/session/create/createFreshBoundLayout1Session";
import { prepareLayout1SessionCreate, type PreparedLayout1SessionCreate } from "@/app/session/create/prepareLayout1SessionCreate";
import { readLayout1SessionCreatePublicationAudienceInTx } from "@/app/session/create/sessionCreationPublicationAudience";
import {
    recordSandboxCreditEntryInTx,
    reserveHostedSandboxLease,
} from "@/app/sandboxes/sandboxLedger";
import {
    admitHostedPresetSandbox,
    enrollHostedPresetSandboxInTx,
    findAndClaimStoppedHostedPresetMachineInTx,
    issueHostedPresetControllerJobCapabilityInTx,
} from "./hostedPresetController";
import { storeOpaquePresetLaunch } from "./managedRows";

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });

describe("W79 Server session create & cloud sandbox birth/reuse SQL cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${"w".repeat(32)}`;
    const providerRates = { fly: 0.1, daytona: 0.35, e2b: 0.4 };

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w79-session-sandbox-",
            initAuth: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CLOUD_SANDBOX_POOL_ENABLED: "true" },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(async () => {
        await db.hostedSandboxLease.deleteMany();
        await db.sandboxCreditEntry.deleteMany();
        await db.managedMachine.deleteMany();
        await db.managedMachinePreset.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
    });

    function makePreparedPlainSession(accountId: string, tag: string): PreparedLayout1SessionCreate {
        const result = prepareLayout1SessionCreate({
            accountId,
            tag,
            metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: { t: "plain", v: { v: 1 } },
            agentState: null,
            dataEncryptionKey: null,
            requestedEncryptionMode: "plain",
            requestedStorageState: undefined,
            organizationPlacement: undefined,
            accountEncryptionMode: "plain",
            storagePolicy: "optional",
            defaultAccountMode: "plain",
        });
        if (!result.ok) {
            throw new Error(`Invalid Session creation fixture: ${JSON.stringify(result.rejection)}`);
        }
        return result.prepared;
    }

    it("createFreshBoundLayout1SessionInTx checks reserved id and tag conflict in 1 Session SELECT (not 2)", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const sessionId = `sess_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const prepared = makePreparedPlainSession(account.id, `tag-${randomUUID()}`);

        const preInsertSessionFinds: string[] = [];
        let inserted = false;
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === "Session" && req.action === "createOne") {
                    inserted = true;
                } else if (!inserted && req.model === "Session" && req.action.startsWith("find")) {
                    preInsertSessionFinds.push(req.action);
                }
            },
        });
        try {
            const outcome = await inTx((tx) => createFreshBoundLayout1SessionInTx(tx, {
                prepared,
                sessionId,
                authentication,
            }));
            expect(outcome.kind).toBe("created");
            if (outcome.kind === "created") {
                expect(outcome.session.id).toBe(sessionId);
            }
        } finally {
            stop();
        }
        // Single combined OR findMany instead of 2 serial findUnique queries (id + accountId_tag).
        expect(preInsertSessionFinds).toHaveLength(1);

        // Precedence check: same id AND different tag -> session-id-taken; new id AND same tag -> session-tag-taken.
        const idTaken = await inTx((tx) => createFreshBoundLayout1SessionInTx(tx, {
            prepared: makePreparedPlainSession(account.id, `other-tag-${randomUUID()}`),
            sessionId,
            authentication,
        }));
        expect(idTaken).toEqual({ kind: "rejected", rejection: { reason: "session-id-taken" } });

        const tagTaken = await inTx((tx) => createFreshBoundLayout1SessionInTx(tx, {
            prepared,
            sessionId: `sess_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
            authentication,
        }));
        expect(tagTaken).toEqual({ kind: "rejected", rejection: { reason: "session-tag-taken" } });

        // Both id AND tag match existing row -> session-id-taken takes precedence.
        const bothTaken = await inTx((tx) => createFreshBoundLayout1SessionInTx(tx, {
            prepared,
            sessionId,
            authentication,
        }));
        expect(bothTaken).toEqual({ kind: "rejected", rejection: { reason: "session-id-taken" } });
    });

    it("findAndClaimStoppedHostedPresetMachineInTx reads HostedSandboxLease once across N eligible stopped sandboxes (not N times)", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetId = `preset-${randomUUID()}`;
        const now = new Date("2026-04-01T00:00:00.000Z");

        await inTx((tx) => recordSandboxCreditEntryInTx(tx, {
            key: randomUUID(),
            accountId: account.id,
            kind: "included",
            credits: 5000,
            createdAt: now,
        }));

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
                funding: { kind: "happierCredits" as const, meter: "awakeSeconds" as const },
            },
        };
        await db.managedMachinePreset.create({
            data: {
                id: presetId,
                name: "Fly Cloud Preset",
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

        const managedIds: string[] = [];
        for (let i = 0; i < 5; i += 1) {
            const guestMachineId = `guest-${i}-${randomUUID()}`;
            const managedId = `managed-${i}-${randomUUID()}`;
            managedIds.push(managedId);
            await db.machine.create({
                data: {
                    id: guestMachineId,
                    accountId: account.id,
                    installationId: `inst-${i}-${randomUUID()}`,
                    active: false,
                    metadata: "{}",
                },
            });
            await db.managedMachine.create({
                data: {
                    id: managedId,
                    homeId,
                    custodianAccountId: account.id,
                    presetId,
                    presetRevision: 1,
                    presetConfigurationRevision: 0,
                    controllerMachineId: null,
                    controllerInstallationId: null,
                    enrolledMachineId: guestMachineId,
                    admittedActionRequestId: `prev-run-${i}-${randomUUID()}`,
                    admittedInput: { enrollmentAccountId: account.id },
                    launch: storeOpaquePresetLaunch({
                        contentEncryptionMode: "plain",
                        content: plainPresetContent,
                        recipients: [],
                    }) as any,
                    retention: { kind: "until-delete" },
                    wakeOnAcceptedMessage: true,
                    allocation: "bound",
                    creationState: "active",
                    desired: "stop",
                    intentRevision: 1,
                    updatedAt: new Date(now.getTime() + i * 1000),
                },
            });
        }

        // Reserve billed lease for the 5th (last) candidate so the loop walks all 5 stopped candidates.
        const targetManagedId = managedIds[4]!;
        const lease = await reserveHostedSandboxLease({
            funding: { kind: "happierCredits", meter: "awakeSeconds" },
            accountId: account.id,
            managedMachineId: targetManagedId,
            provider: "fly",
            resourceTier: "large_4vcpu_8gb",
            now,
            maxLeaseSeconds: 3600,
            globalDailyLimitUsd: 10,
            providerRates,
        });

        const leaseFinds: string[] = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === "HostedSandboxLease" && req.action.startsWith("find")) {
                    leaseFinds.push(req.action);
                }
            },
        });
        try {
            const claimed = await inTx((tx) => findAndClaimStoppedHostedPresetMachineInTx(tx, {
                homeId,
                requesterAccountId: account.id,
                presetId,
                runId: `run-${randomUUID()}`,
                fundedLease: { leaseId: lease.id, fenceToken: lease.fenceToken },
                now,
            }));
            expect(claimed).not.toBeNull();
            expect(claimed?.managedId).toBe(targetManagedId);
        } finally {
            stop();
        }
        // Must read HostedSandboxLease ONCE before the loop, not 5 times inside the candidate loop.
        expect(leaseFinds).toHaveLength(1);
    });

    it("enrollHostedPresetSandboxInTx avoids redundant ManagedMachine findUniqueOrThrow after updateMany", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetId = `preset-enroll-${randomUUID()}`;
        const runId = `run-enroll-${randomUUID()}`;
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
                nativeResource: { machineId: "fly-vm-1" },
                installationPublicKey: randomBytes(32),
            }));
            expect(enrolled.managedId).toBe(admitted.machine.id);
            expect(enrolled.enrolledMachineId).toBeTruthy();
        } finally {
            stop();
        }
        // Initial findUnique = 1 (not 2 with redundant findUniqueOrThrow after updateMany); total ManagedMachine finds drops 8 -> 7 -> 2.
        expect(managedFinds.filter((a) => a === "findUnique" || a === "findUniqueOrThrow")).toHaveLength(1);
        expect(managedFinds).toHaveLength(2);
    });

    it("readLayout1SessionCreatePublicationAudienceInTx skips wake queries when initialTriggers is empty and returns exact audience", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineQueries: string[] = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === "Machine" && req.action.startsWith("find")) {
                    machineQueries.push(req.action);
                }
            },
        });
        try {
            const audience = await inTx((tx) => readLayout1SessionCreatePublicationAudienceInTx(tx, {
                accountId: account.id,
                tag: `audience-tag-${randomUUID()}`,
                initialTriggers: [],
            }));
            expect(audience.accountIds).toContain(account.id);
            expect(audience.incumbentSessionId).toBeNull();
        } finally {
            stop();
        }
        expect(machineQueries).toHaveLength(0);
    });
});
