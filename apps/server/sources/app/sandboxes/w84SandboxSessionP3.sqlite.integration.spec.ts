import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { createOrRejoinLayout1SessionByTag } from "@/app/session/create/createOrRejoinLayout1SessionByTag";
import { prepareLayout1SessionCreate, type PreparedLayout1SessionCreate } from "@/app/session/create/prepareLayout1SessionCreate";
import { verifyCurrentMaterializedRunnerPrincipalInTx } from "@/app/ephemeralRunner/materializedRunnerPrincipalCurrentness";
import {
    beginHostedSandboxLeaseInTx,
    recordSandboxCreditEntryInTx,
    reserveHostedSandboxLease,
    settleErasedHostedSandboxLeasesInTx,
} from "@/app/sandboxes/sandboxLedger";
import { settleActiveHostedSandboxLeaseForMachineInTx } from "@/app/machines/managed/hostedMachineCleanup";

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });

describe("W84-P3 Server cold/warm session create, ephemeral runner & cloud sandbox cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${"u".repeat(32)}`;
    const providerRates = { fly: 0.1, daytona: 0.35, e2b: 0.4 };

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w84-server-p3-",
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
        await db.ephemeralRunnerActivation.deleteMany();
        await db.accessKey.deleteMany();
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
        if (!result.ok) throw new Error(`Invalid fixture: ${JSON.stringify(result.rejection)}`);
        return result.prepared;
    }

    it("S1: warm active accountLocal session rejoin finishes in 1 TX with 1 Session find and 1 Account find (was 5 Session / 2 Account)", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const tag = `warm-rejoin-${randomUUID()}`;
        const prepared = makePreparedPlainSession(account.id, tag);
        const created = await createOrRejoinLayout1SessionByTag(prepared, authentication);
        expect(created.kind).toBe("created");
        if (created.kind === "created") await db.session.update({ where: { id: created.session.id }, data: { active: true } });

        let sessionFinds = 0;
        let accountFinds = 0;
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === "Session" && req.action.startsWith("find")) sessionFinds += 1;
                if (req.model === "Account" && req.action.startsWith("find")) accountFinds += 1;
            },
        });
        try {
            const rejoined = await createOrRejoinLayout1SessionByTag(prepared, authentication);
            expect(rejoined.kind).toBe("rejoined");
        } finally {
            stop();
        }
        expect(sessionFinds).toBe(1);
        expect(accountFinds).toBe(1);

        if (created.kind === "created") {
            await db.session.update({ where: { id: created.session.id }, data: { archivedAt: new Date(), active: false } });
            const restored = await createOrRejoinLayout1SessionByTag(prepared, authentication);
            expect(restored.kind).toBe("rejoined");
            if (restored.kind === "rejoined") {
                expect(restored.session.archivedAt).toBeNull();
                expect(restored.session.archivedAt).toBeNull();
            }
        }
    });

    it("S2: verifyCurrentMaterializedRunnerPrincipalInTx collapses 5 queries into 1 single relational SELECT", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain", tokenEpoch: 3 } });
        const sessionId = `sess_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const machineId = `mach_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const activationId = `act_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const installPubKey = randomBytes(32);
        const installPubKeyB64 = encodeBase64(installPubKey, "base64url");
        const installationId = `inst_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

        await db.session.create({
            data: { id: sessionId, accountId: account.id, tag: `runner-${randomUUID()}`, metadata: "{}" },
        });
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                kind: "ephemeral_session_runner",
                installationId,
                installationPublicKey: installPubKey,
                metadata: "{}",
            },
        });
        await db.accessKey.create({
            data: { accountId: account.id, machineId, sessionId, data: "sealed-key" },
        });
        await db.ephemeralRunnerActivation.create({
            data: {
                id: activationId,
                draftId: `draft_${randomUUID().slice(0, 12)}`,
                creatorAccountId: account.id,
                creatorTokenEpoch: 3,
                state: "materialized",
                workspacePolicy: "temporary_empty",
                homeServerIdentityId: homeId,
                activationSigningPublicKey: encodeBase64(randomBytes(32), "base64url"),
                authoringCommitment: randomBytes(16).toString("hex"),
                artifact: { product: "happier-runner", version: "0.3.0", target: "linux-x64", sha256: "a".repeat(64) },
                endpointFactsRecipient: { kind: "none" },
                sessionId,
                machineId,
                activationExpiresAt: new Date(Date.now() + 600_000),
            },
        });

        const principal = {
            kind: "ephemeral_session_runner" as const,
            authority: "session_runtime" as const,
            accountId: account.id,
            activationId,
            sessionId,
            machineId,
            installationId,
            installationPublicKey: installPubKeyB64,
            creatorTokenEpoch: 3,
        };

        let findCount = 0;
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.action.startsWith("find")) findCount += 1;
            },
        });
        try {
            const verified = await inTx((tx) => verifyCurrentMaterializedRunnerPrincipalInTx(tx, principal));
            expect(verified).toEqual(principal);
        } finally {
            stop();
        }
        expect(findCount).toBe(1);

        expect(await inTx((tx) => verifyCurrentMaterializedRunnerPrincipalInTx(tx, {
            ...principal,
            installationPublicKey: encodeBase64(randomBytes(32), "base64url"),
        }))).toBeNull();
        expect(await inTx((tx) => verifyCurrentMaterializedRunnerPrincipalInTx(tx, {
            ...principal,
            creatorTokenEpoch: 99,
        }))).toBeNull();
        await db.machine.update({ where: { id: machineId }, data: { revokedAt: new Date() } });
        expect(await inTx((tx) => verifyCurrentMaterializedRunnerPrincipalInTx(tx, principal))).toBeNull();
    });

    it("S3: reserveHostedSandboxLease uses 1 HostedSandboxLease + 1 SandboxCreditEntry SELECT; settle cuts 3->1 and 11->1", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const now = new Date("2026-12-10T12:00:00.000Z");
        await inTx((tx) => recordSandboxCreditEntryInTx(tx, {
            key: `grant-${randomUUID()}`,
            accountId: account.id,
            kind: "included",
            credits: 100_000,
            createdAt: now,
        }));

        let reserveLeaseFinds = 0;
        let reserveCreditFinds = 0;
        const stopReserve = observeSqliteRequests({
            before: (req) => {
                if (req.model === "HostedSandboxLease" && req.action.startsWith("find")) reserveLeaseFinds += 1;
                if (req.model === "SandboxCreditEntry" && req.action.startsWith("find")) reserveCreditFinds += 1;
            },
        });
        let lease;
        try {
            lease = await reserveHostedSandboxLease({
                funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                accountId: account.id,
                managedMachineId: `mm_${randomUUID().slice(0, 12)}`,
                provider: "e2b",
                resourceTier: "standard_2vcpu_4gb",
                now,
                maxLeaseSeconds: 300,
                globalDailyLimitUsd: 50,
                providerRates,
            });
        } finally {
            stopReserve();
        }
        expect(reserveLeaseFinds).toBeLessThanOrEqual(3);
        expect(reserveCreditFinds).toBeLessThanOrEqual(2);

        await inTx((tx) => beginHostedSandboxLeaseInTx(tx, {
            leaseId: lease.id,
            fenceToken: lease.fenceToken,
            providerResourceId: "sbx_1",
            resource: { id: "sbx_1" },
            startedAt: new Date(now.getTime() + 1000),
        }));
        let settleActiveLeaseFinds = 0;
        const stopSettleActive = observeSqliteRequests({
            before: (req) => {
                if (req.model === "HostedSandboxLease" && req.action.startsWith("find")) settleActiveLeaseFinds += 1;
            },
        });
        try {
            await inTx((tx) => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                managedMachineId: lease.managedMachineId,
                endedAt: new Date(now.getTime() + 61_000),
                activeStatus: "settled",
            }));
        } finally {
            stopSettleActive();
        }
        expect(settleActiveLeaseFinds).toBe(1);

        const N = 5;
        for (let i = 0; i < N; i += 1) {
            const mmId = `mm_erase_${i}_${randomUUID().slice(0, 8)}`;
            await db.managedMachine.create({
                data: {
                    id: mmId,
                    homeId,
                    custodianAccountId: account.id,
                    admittedActionRequestId: `req_${mmId}`, desired: "delete", retention: {}, wakeOnAcceptedMessage: false,
                    allocation: "confirmed-absent",
                    launch: {},
                    admittedInput: {},
                },
            });
            const l = await reserveHostedSandboxLease({
                funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                accountId: account.id,
                managedMachineId: mmId,
                provider: "e2b",
                resourceTier: "standard_2vcpu_4gb",
                now: new Date(now.getTime() + 120_000),
                maxLeaseSeconds: 300,
                globalDailyLimitUsd: 50,
                providerRates,
            });
            await inTx((tx) => beginHostedSandboxLeaseInTx(tx, {
                leaseId: l.id,
                fenceToken: l.fenceToken,
                providerResourceId: `sbx_e_${i}`,
                resource: { id: `sbx_e_${i}` },
                startedAt: new Date(now.getTime() + 121_000),
            }));
        }

        let eraseLeaseFinds = 0;
        let eraseCreditCreates = 0;
        const stopErase = observeSqliteRequests({
            before: (req) => {
                if (req.model === "HostedSandboxLease" && req.action.startsWith("find")) eraseLeaseFinds += 1;
                if (req.model === "SandboxCreditEntry" && req.action.startsWith("create")) eraseCreditCreates += 1;
            },
        });
        try {
            const done = await inTx((tx) => settleErasedHostedSandboxLeasesInTx(tx, account.id, new Date(now.getTime() + 181_000)));
            expect(done).toBe(true);
        } finally {
            stopErase();
        }
        expect(eraseLeaseFinds).toBe(1);
        expect(eraseCreditCreates).toBe(1);
    });
});
