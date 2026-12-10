import { randomBytes, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";

import {
    decodeBase64,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    signMachineInstallationProof,
} from "@happier-dev/protocol";
import { buildPromptLibraryPhysicalKeyV1 } from "@happier-dev/protocol/prompts/library/promptLibraryRowsV1";
import { emptyPromptLibraryRecordV1 } from "@happier-dev/protocol/prompts/library/promptLibraryCatalogV1";
import { ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH } from "@happier-dev/protocol/account/settings/accountSettingsApiV2";
import { deriveAccountMlDsa65PublicKey } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { signMachineInstallationBindingV1 } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";
import {
    computeSessionSecretGrantRequestDigestV1,
    type SessionSecretGrantMachineBodyV1,
} from "@happier-dev/protocol/deployments/machineSessionSecretGrantV1";
import type { MachineSessionSecretGrantV1 } from "@happier-dev/protocol/deployments/machineSecretGrantV1";
import { deriveDiscussionFollowInputLocalIdV1 } from "@happier-dev/protocol/sessions/follow/sessionFollowTransportV1";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { createAppCloseTracker } from "@/app/api/testkit/appLifecycle";
import { registerAccountSettingsHistoryRoutes } from "@/app/api/routes/account/registerAccountSettingsHistoryRoutes";
import { createSavedSecretResourceInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { accessSessionSecretGrantsInTx } from "@/app/session/secretGrants/sessionSecretGrants";
import { readAutonomousExchangeSourceRoot } from "@/app/session/messages/readAutonomousExchangeSourceRoot";

const pqcState = vi.hoisted(() => ({ enabled: false }));
vi.mock("@happier-dev/protocol/crypto/pqcWriterActivation", () => ({ get pqcWriterActivationEnabled() { return pqcState.enabled; } }));

function extractReturningClause(sql: string): string {
    const match = sql.match(/\bRETURNING\b([\s\S]*)$/i);
    return match ? match[1]! : "";
}

const bytes = (content: unknown) => new TextEncoder().encode(JSON.stringify(content));

const { trackApp, closeTrackedApps } = createAppCloseTracker();

describe("W80-SERVER-ROUTES-SERVICES-P2: SQL batching & cost-contract suite (SQLite)", () => {
    let harness: LightSqliteHarness;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w80-srv-routes-p2-",
            initAuth: true,
            initEncrypt: true,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
            env: {
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "none",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterEach(async () => {
        pqcState.enabled = false;
        observedStatements.length = 0;
        await closeTrackedApps();
        harness.resetEnv();
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.discussionMessage.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.taskKeyEnvelope.deleteMany(),
            () => db.taskGrant.deleteMany(),
            () => db.machineSecretGrant.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.accountSettingsSnapshot.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    it("1. batches POST /v2/account/settings/history/mutate-batch into one transaction with single fence, KV, and snapshot reads", async () => {
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>();
        enableAuthentication(typed);
        registerAccountSettingsHistoryRoutes(typed);
        trackApp(typed);

        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain", settingsVersion: 20 },
            select: { id: true },
        });
        const token = await auth.createToken(account.id, undefined, {
            signIn: { none: "readiness" },
            kind: "account",
            authority: "present_user",
        });

        await db.userKVStore.create({
            data: {
                accountId: account.id,
                key: buildPromptLibraryPhysicalKeyV1("coding"),
                version: 4,
                value: bytes({ t: "plain", v: emptyPromptLibraryRecordV1("coding") }),
            },
        });
        await db.userKVStore.create({
            data: {
                accountId: account.id,
                key: buildPromptLibraryPhysicalKeyV1("folders"),
                version: 5,
                value: null,
            },
        });

        const makeOriginal = (i: number) => ({
            promptFoldersV1: { v: 1, folders: [{ id: `f-${i}`, name: `Folder ${i}` }] },
            promptStacksV1: { v: 1, surfaces: { coding: [], voice: [], profilesById: { private: [] } } },
            preferredLanguage: "en",
        });
        const makeNormalized = () => ({
            promptStacksV1: { v: 1, surfaces: { voice: [], profilesById: { private: [] } } },
            preferredLanguage: "en",
        });

        const snapshotCount = 12;
        for (let v = 1; v <= snapshotCount; v++) {
            await db.accountSettingsSnapshot.create({
                data: {
                    accountId: account.id,
                    version: v,
                    encryptionMode: "plain",
                    contentKind: "plain",
                    settingsDbValue: JSON.stringify({ t: "plain", v: makeOriginal(v) }),
                },
            });
        }

        const baseExpectations = {
            expectedSettingsVersion: 20,
            expectedProfileTransferRevision: "absent" as const,
            expectedEncryptionCurrentness: {
                mode: "plain" as const,
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
            },
        };

        // 1a. Normalize batch (10 applied + 1 not_found + 1 conflict on stale settingsVersion + 1 conflict on content mismatch)
        const normalizeMutations = [
            ...Array.from({ length: 10 }, (_, idx) => {
                const version = idx + 1;
                return {
                    version,
                    mutation: {
                        ...baseExpectations,
                        expectedContent: { t: "plain" as const, v: makeOriginal(version) },
                        operation: {
                            kind: "normalize" as const,
                            removedRoots: ["promptFoldersV1"],
                            transferredPromptLibraryKeys: ["coding" as const, "folders" as const],
                            content: { t: "plain" as const, v: makeNormalized() },
                        },
                    },
                };
            }),
            {
                version: 999,
                mutation: {
                    ...baseExpectations,
                    expectedContent: { t: "plain" as const, v: makeOriginal(1) },
                    operation: {
                        kind: "normalize" as const,
                        removedRoots: ["promptFoldersV1"],
                        transferredPromptLibraryKeys: ["coding" as const, "folders" as const],
                        content: { t: "plain" as const, v: makeNormalized() },
                    },
                },
            },
            {
                version: 11,
                mutation: {
                    ...baseExpectations,
                    expectedSettingsVersion: 19,
                    expectedContent: { t: "plain" as const, v: makeOriginal(11) },
                    operation: {
                        kind: "normalize" as const,
                        removedRoots: ["promptFoldersV1"],
                        transferredPromptLibraryKeys: ["coding" as const, "folders" as const],
                        content: { t: "plain" as const, v: makeNormalized() },
                    },
                },
            },
            {
                version: 12,
                mutation: {
                    ...baseExpectations,
                    expectedContent: { t: "plain" as const, v: makeOriginal(999) },
                    operation: {
                        kind: "normalize" as const,
                        removedRoots: ["promptFoldersV1"],
                        transferredPromptLibraryKeys: ["coding" as const, "folders" as const],
                        content: { t: "plain" as const, v: makeNormalized() },
                    },
                },
            },
        ];

        observedStatements.length = 0;
        const normalizeRes = await app.inject({
            method: "POST",
            url: ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH,
            headers: { authorization: `Bearer ${token}` },
            payload: { mutations: normalizeMutations },
        });
        expect(normalizeRes.statusCode, normalizeRes.body).toBe(200);
        const normalizeBody = normalizeRes.json() as { results: Array<{ version: number; status: string }> };
        expect(normalizeBody.results).toEqual([
            ...Array.from({ length: 10 }, (_, idx) => ({ version: idx + 1, status: "applied" })),
            { version: 999, status: "not_found" },
            { version: 11, status: "conflict" },
            { version: 12, status: "conflict" },
        ]);

        const normBegins = observedStatements.filter((s) => /^\s*BEGIN\b/i.test(s));
        const normKvSelects = observedStatements.filter((s) => /^\s*SELECT\b/i.test(s) && s.includes("UserKVStore"));
        const normSnapSelects = observedStatements.filter((s) => /^\s*SELECT\b/i.test(s) && s.includes("AccountSettingsSnapshot"));
        expect(normBegins).toHaveLength(1);
        expect(normKvSelects).toHaveLength(1);
        expect(normSnapSelects).toHaveLength(1);

        // 1b. Purge batch (all 12 snapshots purged in one tx with single batched DELETE)
        const purgeMutations = Array.from({ length: snapshotCount }, (_, idx) => ({
            version: idx + 1,
            mutation: {
                ...baseExpectations,
                operation: { kind: "purge" as const },
            },
        }));

        observedStatements.length = 0;
        const purgeRes = await app.inject({
            method: "POST",
            url: ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH,
            headers: { authorization: `Bearer ${token}` },
            payload: { mutations: purgeMutations },
        });
        expect(purgeRes.statusCode, purgeRes.body).toBe(200);
        const purgeBody = purgeRes.json() as { results: Array<{ version: number; status: string }> };
        expect(purgeBody.results).toEqual(
            Array.from({ length: snapshotCount }, (_, idx) => ({ version: idx + 1, status: "applied" })),
        );

        const purgeBegins = observedStatements.filter((s) => /^\s*BEGIN\b/i.test(s));
        const purgeSnapSelects = observedStatements.filter((s) => /^\s*SELECT\b/i.test(s) && s.includes("AccountSettingsSnapshot"));
        const purgeSnapDeletes = observedStatements.filter((s) => /^\s*DELETE\b/i.test(s) && s.includes("AccountSettingsSnapshot"));
        expect(purgeBegins).toHaveLength(1);
        expect(purgeSnapSelects).toHaveLength(1);
        expect(purgeSnapDeletes).toHaveLength(1);
        expect(await db.accountSettingsSnapshot.count({ where: { accountId: account.id } })).toBe(0);
    });

    it("2. batches MachineSecretGrant inserts in accessSessionSecretGrantsInTx and eliminates wide RETURNING on updates", async () => {
        pqcState.enabled = true;
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const keys = tweetnacl.sign.keyPair();
        const installationXWingSeed = randomBytes(32);
        const installationXWingPublicKey = (await createXWingDraft11Recipient(installationXWingSeed)).publicKey;
        const homeId = await getOrCreateServerIdentityId();
        const recoverySecret = randomBytes(32);
        const accountMlDsa65Pk = Buffer.from(
            await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)),
        ).toString("base64url");
        const installationBinding = await signMachineInstallationBindingV1({
            payload: {
                v: 1,
                homeId,
                accountId: account.id,
                machineId: "machine-w80-sg",
                installationId: "install-w80-sg",
                installationEd25519Pk: Buffer.from(keys.publicKey).toString("base64url"),
                installationXWingPk: Buffer.from(installationXWingPublicKey).toString("base64url"),
            },
            recoverySecret,
            accountMlDsa65Pk,
            randomBytes,
        });
        const machine = await db.machine.create({
            data: {
                id: "machine-w80-sg",
                accountId: account.id,
                accessClass: "restricted",
                metadata: encodePlainMachineStoredContent({
                    host: "machine-w80-sg",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/test",
                    happyHomeDir: "/home/test/.happier",
                }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
                installationId: "install-w80-sg",
                installationPublicKey: Buffer.from(keys.publicKey),
                installationBinding,
                installationXWingPublicKey: Buffer.from(installationXWingPublicKey),
            },
        });
        const session = await db.session.create({
            data: { accountId: account.id, tag: "session-w80-sg", encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        await db.accessKey.create({
            data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: "binding" },
        });

        const totalResources = 12;
        for (let i = 1; i <= totalResources; i++) {
            const res = await inTx((tx) => createSavedSecretResourceInTx(tx, {
                accountId: account.id,
                resourceId: `secret-${i}`,
                displayName: `Secret ${i}`,
                kind: "token",
                encryptionMode: "plain",
                storedContent: { t: "plain", v: { v: 1, name: `Secret ${i}`, kind: "token", value: `val-${i}` } },
            }));
            expect(res.ok).toBe(true);
        }

        const makeGrant = (i: number, sealedContent: string): MachineSessionSecretGrantV1 => ({
            v: 1,
            kind: "session",
            sessionId: session.id,
            machineId: machine.id,
            installationId: "install-w80-sg",
            credential: { kind: "savedSecret", resourceId: `secret-${i}`, resourceRevision: 1 },
            sealedContent,
        });

        // 2a. Fresh insert of 10 grants (plus duplicate of secret-1 to verify last-write-wins!)
        const initialGrants = [
            ...Array.from({ length: 10 }, (_, idx) => makeGrant(idx + 1, `sealed-v1-${idx + 1}`)),
            makeGrant(1, "sealed-v1-1-override"),
        ];

        observedStatements.length = 0;
        const setRes = await inTx((tx) => accessSessionSecretGrantsInTx(
            tx,
            { accountId: account.id, presentUserIssuer: true },
            {
                operation: "set",
                sessionId: session.id,
                machineId: machine.id,
                installationId: "install-w80-sg",
                grants: initialGrants,
            },
        ));
        expect(setRes).toMatchObject({ ok: true });

        const grantStatements = observedStatements.filter((s) => s.includes("MachineSecretGrant"));
        expect(grantStatements).toHaveLength(2); // 1 batched SELECT subjectKey + 1 batched createMany INSERT
        for (const stmt of grantStatements) {
            expect(extractReturningClause(stmt)).not.toContain("contentEnvelope");
        }

        // 2b. Mixed update (2 existing + 2 new) -> 1 SELECT + 1 createMany + 2 narrowed UPDATEs
        observedStatements.length = 0;
        const mixedRes = await inTx((tx) => accessSessionSecretGrantsInTx(
            tx,
            { accountId: account.id, presentUserIssuer: true },
            {
                operation: "set",
                sessionId: session.id,
                machineId: machine.id,
                installationId: "install-w80-sg",
                grants: [
                    makeGrant(1, "sealed-v2-1"),
                    makeGrant(2, "sealed-v2-2"),
                    makeGrant(11, "sealed-v1-11"),
                    makeGrant(12, "sealed-v1-12"),
                ],
            },
        ));
        expect(mixedRes).toMatchObject({ ok: true });

        const mixedStatements = observedStatements.filter((s) => s.includes("MachineSecretGrant"));
        expect(mixedStatements).toHaveLength(4);
        for (const stmt of mixedStatements) {
            expect(extractReturningClause(stmt)).not.toContain("contentEnvelope");
        }

        // Verify persisted state via installation-proved read
        const readBody: SessionSecretGrantMachineBodyV1 = {
            operation: "read",
            sessionId: session.id,
            machineId: machine.id,
            installationId: "install-w80-sg",
        };
        const readRes = await inTx((tx) => accessSessionSecretGrantsInTx(
            tx,
            { accountId: account.id, presentUserIssuer: false },
            {
                ...readBody,
                proof: signMachineInstallationProof({
                    payload: {
                        version: 1,
                        accountId: account.id,
                        machineId: machine.id,
                        installationId: "install-w80-sg",
                        sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(readBody) },
                    },
                    privateKey: keys.secretKey,
                }),
            },
        ));
        expect(readRes.ok).toBe(true);
        if (!readRes.ok) throw new Error("expected ok");
        expect(readRes.grants).toHaveLength(12);
        const byResource = new Map(
            readRes.grants.map((g) => [g.credential.kind === "savedSecret" ? g.credential.resourceId : "", g.sealedContent]),
        );
        expect(byResource.get("secret-1")).toBe("sealed-v2-1");
        expect(byResource.get("secret-2")).toBe("sealed-v2-2");
        expect(byResource.get("secret-3")).toBe("sealed-v1-3");
        expect(byResource.get("secret-11")).toBe("sealed-v1-11");
        expect(byResource.get("secret-12")).toBe("sealed-v1-12");
    });

    it("3. batches DiscussionMessage lookups in readAutonomousExchangeSourceRoot across multi-input Discussion batches", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: "session-w80-root", encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const discussion = await db.discussion.create({
            data: {
                id: `disc-w80-${randomUUID()}`,
                ownerAccountId: account.id,
                anchorV1: { v: 1, kind: "session", sessionId: session.id },
                encryptionMode: "plain",
                dataEncryptionKey: new Uint8Array([0]),
                creationLocalId: `create-${randomUUID()}`,
                creationEqualityEvidenceV1: {},
                titleContent: { t: "plain", v: { text: "W80 Discussion" } },
                lastMessageAt: new Date(),
            },
        });

        const messageCount = 8;
        const messages = [];
        for (let seq = 1; seq <= messageCount; seq++) {
            const msg = await db.discussionMessage.create({
                data: {
                    discussionId: discussion.id,
                    localId: `msg-local-${seq}`,
                    requestEqualityEvidenceV1: {},
                    seq,
                    authorAccountId: account.id,
                    content: { t: "plain", v: { text: `Question ${seq}` } },
                    producerV1: null,
                    addressingV1: { throughSeq: seq, participantSessionIds: [session.id] },
                },
            });
            messages.push(msg);
        }

        const multiInputs = messages.map((msg) => {
            const addressing = {
                discussionId: discussion.id,
                messageId: msg.id,
                throughSeq: msg.seq,
                participantSessionId: session.id,
            };
            return {
                localId: deriveDiscussionFollowInputLocalIdV1(addressing),
                acceptedTurnId: "turn-w80",
                targetExecutionRunId: null,
                turnStartWitnessId: null,
                inputAdmissionReceipt: {
                    v: 1,
                    issuer: "authenticatedMachine",
                    discussionAddressing: addressing,
                    admittedTarget: {
                        homeId: "home-1",
                        accountId: account.id,
                        sessionId: session.id,
                        machineId: "machine-1",
                        installationId: "install-1",
                    },
                },
                autonomousExchangeRootSessionId: null,
                autonomousExchangeRootLocalId: null,
            };
        });

        // 4a. Repeated identical question across 8 inputs -> resolves to single found root in 1 SELECT (not 8)
        const sameRootInputs = Array.from({ length: messageCount }, () => multiInputs[0]!);
        observedStatements.length = 0;
        const found = await inTx((tx) => readAutonomousExchangeSourceRoot({
            tx,
            sourceSessionId: session.id,
            actorAccountId: account.id,
            expectedTurnId: "turn-w80",
            sourceInputs: sameRootInputs,
        }));
        expect(found).toEqual({
            status: "found",
            root: { sessionId: session.id, localId: multiInputs[0]!.localId },
        });
        const sameRootSelects = observedStatements.filter((s) => /^\s*SELECT\b/i.test(s) && s.includes("DiscussionMessage"));
        expect(sameRootSelects).toHaveLength(1);

        // 4b. 8 distinct questions in one batch (disagreeing roots -> unavailable) -> must still issue only 1 SELECT
        observedStatements.length = 0;
        const distinctRes = await inTx((tx) => readAutonomousExchangeSourceRoot({
            tx,
            sourceSessionId: session.id,
            actorAccountId: account.id,
            expectedTurnId: "turn-w80",
            sourceInputs: multiInputs,
        }));
        expect(distinctRes).toEqual({ status: "unavailable" });
        const distinctSelects = observedStatements.filter((s) => /^\s*SELECT\b/i.test(s) && s.includes("DiscussionMessage"));
        expect(distinctSelects).toHaveLength(1);
    });
});
