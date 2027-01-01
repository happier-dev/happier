import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol/storage/artifactStoredContent";
import { deriveArtifactStoredKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from "@happier-dev/protocol/crypto/accountMlDsa65WireSizes";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { retainArtifactBodyRevisionInTx } from "@/app/artifacts/artifactStorageService";
import { publishManagedRunWakeInTx } from "@/app/machines/managed/managedWake";
import { readEphemeralRunnerEndpointProjection } from "@/app/ephemeralRunner/endpointProjection";
import { declineEphemeralRunnerActivationByEndpoint } from "@/app/ephemeralRunner/endpointDecline";
import { claimEphemeralRunnerActivation } from "@/app/ephemeralRunner/activationClaim";
import { storeRunnerEndpointFacts } from "@/app/ephemeralRunner/activationFacts";
import { setMachineMaintenancePolicyInTx } from "@/app/machines/machineMaintenancePolicy";
import { changeDeliveryMute } from "@/app/session/follow/sessionDeliveryMuteService";
import { recordLiveActivityTargetFailure } from "@/app/activity/liveActivities/recordLiveActivityTargetDelivery";
import type { AccountChangePublication } from "@/app/changes/markAccountChanged";

function extractReturningClause(sql: string): string {
    const match = sql.match(/\bRETURNING\b([\s\S]*)$/i);
    return match ? match[1]! : "";
}

function extractSelectClause(sql: string): string {
    const match = sql.match(/^\s*SELECT\b([\s\S]*?)\bFROM\b/i);
    return match ? match[1]! : "";
}

describe("W74-NETWORK-WIRE-STORAGE-P3: Server fat-model DB wire & storage projection cost contracts", () => {
    let harness: LightSqliteHarness | undefined;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w74-wire-storage-",
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterEach(async () => {
        observedStatements.length = 0;
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.accountLiveActivityTarget.deleteMany(),
            () => db.ephemeralRunnerActivation.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.artifactRevision.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("omits ArtifactRevision body/provenance Bytes from RETURNING in retainArtifactBodyRevisionInTx", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const plain = (value: unknown) => new Uint8Array(Buffer.from(encodePlainArtifactStoredContent(value), "base64"));
        const bodyBytes = plain({ body: "B".repeat(64 * 1024) });
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                kind: deriveArtifactStoredKindV1({ kind: "markdown" }),
                header: plain({ title: "Large Artifact", kind: "markdown" }),
                body: bodyBytes,
                dataEncryptionKey: new Uint8Array(Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64")),
                headerVersion: 1,
                bodyVersion: 2,
            },
        });

        observedStatements.length = 0;
        await inTx((tx) => retainArtifactBodyRevisionInTx(tx, {
            artifactId: artifact.id,
            bodyVersion: 1,
            bodyWrittenBy: null,
            body: bodyBytes,
            provenance: new Uint8Array([1, 2, 3, 4]),
            createdAt: new Date(),
            pinnedBodyVersions: [1],
        }));

        const revInserts = observedStatements.filter((sql) =>
            /INSERT\s+INTO[\s\S]*?["`]ArtifactRevision["`]/i.test(sql),
        );
        expect(revInserts.length).toBeGreaterThanOrEqual(1);
        for (const sql of revInserts) {
            const ret = extractReturningClause(sql);
            expect(ret).not.toMatch(/\bbody\b/i);
            expect(ret).not.toMatch(/\bprovenance\b/i);
        }
    });

    it("narrows publishManagedRunWakeInTx AutomationRun SELECT to exclude fat Bytes/Json blobs", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = await db.automation.create({
            data: { accountId: owner.id, name: "Nightly", enabled: true, templateCiphertext: "{}" },
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                accountId: owner.id,
                state: "queued",
                triggerId: null,
                causeKind: "conversation",
                legacyManualIdempotencyKey: null,
                causeOccurredAt: new Date(),
                occurrenceKey: `occ-${randomUUID()}`,
                occurrenceEvidenceEqualityTag: null,
            triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                scheduledAt: new Date(),
                dueAt: new Date(),
                workflowCheckpointEnvelopeBytes: Buffer.alloc(16 * 1024, 1),
                resultEnvelopeBytes: Buffer.alloc(16 * 1024, 2),
                cloudMediaHandoffs: { items: ["a".repeat(8 * 1024)] },
            },
        });

        observedStatements.length = 0;
        await inTx((tx) => publishManagedRunWakeInTx(tx, {
            accountId: owner.id,
            runId: run.id,
            cursor: { resolveCursor: () => 1 } as AccountChangePublication,
        }));

        const runSelects = observedStatements.filter((sql) =>
            /SELECT\b[\s\S]*FROM\b[\s\S]*?["`]AutomationRun["`]/i.test(sql),
        );
        expect(runSelects.length).toBeGreaterThanOrEqual(1);
        const sel = extractSelectClause(runSelects[0]!);
        expect(sel).not.toMatch(/\bworkflowCheckpointEnvelopeBytes\b/i);
        expect(sel).not.toMatch(/\bresultEnvelopeBytes\b/i);
        expect(sel).not.toMatch(/\bdataViewResultCiphertext\b/i);
        expect(sel).not.toMatch(/\bcloudMediaHandoffs\b/i);
        expect(sel).not.toMatch(/\bcloudGrowthTarget\b/i);
    });

    it("narrows EphemeralRunnerActivation preflight SELECTs across endpointProjection, endpointDecline, activationClaim, and activationFacts", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const activationId = randomUUID();
        await db.ephemeralRunnerActivation.create({
            data: {
                id: activationId,
                homeServerIdentityId: "home-1",
                creatorAccountId: owner.id,
                sessionId: `sess-${randomUUID()}`,
                machineId: `mach-${randomUUID()}`,
                creatorTokenEpoch: 1,
                draftId: randomUUID(),
                workspacePolicy: "fresh",
                state: "claimed",
                activationSigningPublicKey: "pk",
                authoringCommitment: "commit",
                artifact: { largePayload: "x".repeat(16 * 1024) },
                endpointFactsRecipient: { mode: "plain" },
                endpointFacts: { facts: "y".repeat(16 * 1024) },
                sealedBootstrap: { sealed: "z".repeat(16 * 1024) },
                activationExpiresAt: new Date(Date.now() + 60_000),
            },
        });

        const fakeSig = Buffer.alloc(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, 1).toString("base64url");
        const fakeRequest = {
            payload: {
                v: 1,
                purpose: "happier.ephemeral-session-runner.endpoint-projection",
                activationId,
                sessionId: "s",
                machineId: "m",
                launchManifestCommitment: null,
                creatorTokenEpoch: 1,
            },
            installationSignature: fakeSig,
        };

        observedStatements.length = 0;
        await readEphemeralRunnerEndpointProjection({ activationId, request: fakeRequest });
        await declineEphemeralRunnerActivationByEndpoint({ activationId, request: fakeRequest });
        const projSelects = observedStatements.filter((sql) =>
            /SELECT\b[\s\S]*FROM\b[\s\S]*?["`]EphemeralRunnerActivation["`]/i.test(sql),
        );
        expect(projSelects.length).toBeGreaterThanOrEqual(2);
        for (const sql of projSelects) {
            const sel = extractSelectClause(sql);
            expect(sel).not.toMatch(/\bartifact\b/i);
            expect(sel).not.toMatch(/\bsealedBootstrap\b/i);
            expect(sel).not.toMatch(/\bendpointFacts\b/i);
            expect(sel).not.toMatch(/\breadiness\b/i);
            expect(sel).not.toMatch(/\bcredentialSelection\b/i);
        }

        observedStatements.length = 0;
        await claimEphemeralRunnerActivation({ activationId, claim: { invalid: true } }, { homeServerIdentityId: "home-other" });
        await storeRunnerEndpointFacts({ activationId, endpointFacts: { invalid: true } }, { homeServerIdentityId: "home-other" });
        const claimSelects = observedStatements.filter((sql) =>
            /SELECT\b[\s\S]*FROM\b[\s\S]*?["`]EphemeralRunnerActivation["`]/i.test(sql),
        );
        expect(claimSelects.length).toBeGreaterThanOrEqual(2);
        for (const sql of claimSelects) {
            const sel = extractSelectClause(sql);
            expect(sel).not.toMatch(/\bsealedBootstrap\b/i);
            expect(sel).not.toMatch(/\bendpointFacts\b/i);
            expect(sel).not.toMatch(/\breview\b/i);
            expect(sel).not.toMatch(/\bconsent\b/i);
            expect(sel).not.toMatch(/\breadiness\b/i);
        }
    });

    it("omits fat Bytes/Json columns from RETURNING on Machine, Account, Session, and AccountLiveActivityTarget discarded updates", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({
            data: {
                id: `mach-${randomUUID()}`,
                accountId: owner.id,
                metadata: JSON.stringify({ host: "box", pad: "m".repeat(4096) }),
                daemonState: JSON.stringify({ status: "running", pad: "d".repeat(4096) }),
            },
        });
        const session = await db.session.create({
            data: {
                tag: `tag-${randomUUID()}`,
                accountId: owner.id,
                metadata: JSON.stringify({ pad: "s".repeat(4096) }),
                agentState: JSON.stringify({ pad: "a".repeat(4096) }),
                encryptionMode: "plain",
            },
        });
        const target = await db.accountLiveActivityTarget.create({
            data: {
                accountId: owner.id,
                deviceId: "dev-1",
                serverId: "srv-1",
                sessionId: session.id,
                activityInstanceKey: `inst-${randomUUID()}`,
                activityId: `act-${randomUUID()}`,
                activityName: "session",
                targetIdentityHash: randomUUID(),
                transportMode: "direct_apns",
                tokenKind: "update",
                failureCount: 99,
            },
        });

        observedStatements.length = 0;
        const policyRes = await inTx((tx) => setMachineMaintenancePolicyInTx(tx, {
            actorAccountId: owner.id,
            machineId: machine.id,
            window: null,
            grants: { reboot: "ask", osUpdates: "ask", happierUpdates: "ask" },
        }));
        expect(policyRes.ok).toBe(true);

        const muteRes = await changeDeliveryMute({
            accountId: owner.id,
            receiver: { kind: "session", sessionId: session.id },
            scope: { kind: "sender_session", sessionId: "sender-1" },
            operation: "set",
            authentication: createPresentUserSessionAccessAuthentication(),
        });
        expect(muteRes.ok).toBe(true);

        const acctMuteRes = await changeDeliveryMute({
            accountId: owner.id,
            receiver: { kind: "account" },
            scope: { kind: "sender_session", sessionId: "sender-1" },
            operation: "set",
            authentication: createPresentUserSessionAccessAuthentication(),
        });
        expect(acctMuteRes.ok).toBe(true);

        await recordLiveActivityTargetFailure({
            target,
            now: new Date(),
            code: "transient",
            classification: { action: "transient_retry", reason: "retry" },
            diagnostics: { detail: "x" },
            env: { HAPPIER_LIVE_ACTIVITY_TARGET_TRANSIENT_FAILURE_BUDGET: "1" },
        });

        const machineUpdates = observedStatements.filter((sql) =>
            /UPDATE\b[\s\S]*?["`]Machine["`]/i.test(sql) && /maintenancePolicyV1/i.test(sql),
        );
        expect(machineUpdates.length).toBeGreaterThanOrEqual(1);
        for (const sql of machineUpdates) {
            const ret = extractReturningClause(sql);
            expect(ret).not.toMatch(/\bmetadata\b/i);
            expect(ret).not.toMatch(/\bdaemonState\b/i);
            expect(ret).not.toMatch(/\bdataEncryptionKey\b/i);
        }

        const sessionUpdates = observedStatements.filter((sql) =>
            /UPDATE\b[\s\S]*?["`]Session["`]/i.test(sql) && /deliveryMutes/i.test(sql),
        );
        expect(sessionUpdates.length).toBeGreaterThanOrEqual(1);
        for (const sql of sessionUpdates) {
            const ret = extractReturningClause(sql);
            expect(ret).not.toMatch(/\bmetadata\b/i);
            expect(ret).not.toMatch(/\bagentState\b/i);
            expect(ret).not.toMatch(/\bdataEncryptionKey\b/i);
        }

        const accountUpdates = observedStatements.filter((sql) =>
            /UPDATE\b[\s\S]*?["`]Account["`]/i.test(sql) && /deliveryMutes/i.test(sql),
        );
        expect(accountUpdates.length).toBeGreaterThanOrEqual(1);
        for (const sql of accountUpdates) {
            const ret = extractReturningClause(sql);
            expect(ret).not.toMatch(/\bcontentPublicKey\b/i);
            expect(ret).not.toMatch(/\bpqSigningPublicKey\b/i);
        }

        const targetEndedUpdates = observedStatements.filter((sql) =>
            /UPDATE\b[\s\S]*?["`]AccountLiveActivityTarget["`]/i.test(sql) && /\bSET\s+["`]endedAt["`]\s*=/i.test(sql),
        );
        expect(targetEndedUpdates.length).toBeGreaterThanOrEqual(1);
        for (const sql of targetEndedUpdates) {
            const ret = extractReturningClause(sql);
            expect(ret).not.toMatch(/\bdiagnostics\b/i);
            expect(ret).not.toMatch(/\bpushToken\b/i);
        }
    });
});
