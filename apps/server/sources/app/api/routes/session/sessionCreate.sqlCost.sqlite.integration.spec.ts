import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import {
    sealEncryptedDataKeyEnvelopeV1,
    signAccountContentKeyBindingV1,
    V2SessionByIdResponseSchema,
} from "@happier-dev/protocol";
import {
    buildManagedSessionBirthProofPayloadV1,
    MANAGED_SESSION_BIRTH_HEADER_V1,
} from "@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1";
import { SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1 } from "@happier-dev/protocol/sessions/creation/sessionBirthLaunchWitnessV1";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { registerSessionCreateOrLoadRoute } from "./registerSessionCreateOrLoadRoute";

const PLAIN_OWNER_METADATA = { t: "plain", v: { v: 1 } } as const;
const ENCRYPTED_OWNER_METADATA = {
    t: "encrypted",
    c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==",
} as const;

function createSessionDataKeyEnvelope(recipientPublicKey?: Uint8Array): string {
    return Buffer.from(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session', suite: 'legacy',
        dataKey: tweetnacl.randomBytes(32),
        recipientPublicKey: recipientPublicKey ?? tweetnacl.box.keyPair().publicKey,
        randomBytes: (length) => tweetnacl.randomBytes(length),
    })).toString("base64");
}

function countTableVerb(
    fingerprints: readonly Readonly<{ verb: string; table: string | null; count: number; callSite: string | null }>[] | undefined,
    verb: string,
    table: string,
): number {
    return (fingerprints ?? [])
        .filter((entry) => entry.verb === verb && entry.table === table)
        .reduce((sum, entry) => sum + entry.count, 0);
}

describe("POST /v1/sessions birth SQL cost breakdown & optimization contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-create-sqlcost-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
        // A running Server knows its identity since startup.
        await getOrCreateServerIdentityId();
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_SQL_TELEMETRY: "1",
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.sessionTagAssignment.deleteMany(),
            () => db.sessionFolderAssignment.deleteMany(),
            () => db.sessionOrganizationTag.deleteMany(),
            () => db.sessionOrganizationFolder.deleteMany(),
            () => db.sessionDataKeyEnvelope.deleteMany(),
            () => db.sessionGrant.deleteMany({ where: { principalKind: "account" } }),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function createE2eeAccount() {
        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey,
            contentPublicKey: content.publicKey,
        });
        const row = await db.account.create({
            data: {
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                encryptionMode: "e2ee",
                contentPublicKey: Buffer.from(content.publicKey),
                contentPublicKeySig: Buffer.from(contentPublicKeySig),
            },
            select: { id: true },
        });
        return { id: row.id, contentPublicKey: content.publicKey };
    }

    async function createPlainAccount() {
        return db.account.create({
            data: {
                publicKey: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString("hex"),
                encryptionMode: "plain",
            },
            select: { id: true },
        });
    }

    it("commits an owned Machine binding on signed E2EE birth without reading the newborn Session or owned grants", async () => {
        const account = await createE2eeAccount();
        const keys = installationKeyPairFixture();
        const machineId = randomUUID();
        const installationId = randomUUID();
        await db.machine.create({ data: {
            id: machineId,
            accountId: account.id,
            installationId,
            installationMlDsa65PublicKey: Buffer.from(keys.publicKey),
            metadata: ENCRYPTED_OWNER_METADATA.c,
            dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                purpose: "machine",
                suite: "legacy",
                dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: account.contentPublicKey,
                randomBytes: (length) => tweetnacl.randomBytes(length),
            })),
        } });
        const ownerEnvelope = createSessionDataKeyEnvelope(account.contentPublicKey);
        const body = {
            tag: "sqlcost-signed-e2ee-birth",
            metadataLayoutVersion: 1,
            sharedMetadata: { ciphertext: "encrypted-shared-meta" },
            ownerMetadata: ENCRYPTED_OWNER_METADATA,
            agentState: null,
            dataEncryptionKey: ownerEnvelope,
            encryptionMode: "e2ee",
        } as const;
        const proof = signMachineInstallationProof({
            privateKey: keys.secretKey,
            payload: buildManagedSessionBirthProofPayloadV1({ accountId: account.id, machineId, installationId, body }),
        });
        await inReadSnapshot((tx) => tx.account.findUniqueOrThrow({ where: { id: account.id }, select: { id: true } }));

        await withAuthenticatedTestApp(registerSessionCreateOrLoadRoute, async (app) => {
            const post = (signed = true) => app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    "x-happier-account-stored-content-protocol": "4",
                    ...(signed ? { [MANAGED_SESSION_BIRTH_HEADER_V1]: JSON.stringify({ machineId, proof }) } : {}),
                },
                payload: signed ? body : { ...body, tag: "sqlcost-unsigned-e2ee-birth" },
            });
            const control = await captureSqlTelemetry(() => post(false));
            expect(control.result.statusCode, control.result.body).toBe(200);
            expect(V2SessionByIdResponseSchema.parse(control.result.json()).created).toBe(true);
            const birth = await captureSqlTelemetry(post);
            expect(birth.result.statusCode, birth.result.body).toBe(200);
            const created = V2SessionByIdResponseSchema.parse(birth.result.json());
            expect(created.created).toBe(true);
            expect(created.session.dataEncryptionKey).toBe(ownerEnvelope);
            expect(birth.result.json()).toMatchObject({ machineAccessBindingCommittedFor: machineId });
            const binding = { accountId: account.id, machineId, sessionId: created.session.id };
            const readBinding = () => db.accessKey.findUniqueOrThrow({
                where: { accountId_machineId_sessionId: binding },
                select: { data: true, dataVersion: true },
            });
            const accessKey = await readBinding();
            expect(accessKey.dataVersion).toBe(1);

            const rejoin = await post();
            expect(rejoin.statusCode, rejoin.body).toBe(200);
            expect(V2SessionByIdResponseSchema.parse(rejoin.json())).toMatchObject({
                created: false, session: { id: created.session.id, dataEncryptionKey: ownerEnvelope },
            });
            expect(rejoin.json()).not.toHaveProperty("machineAccessBindingCommittedFor");
            expect(await readBinding()).toEqual(accessKey);
            expect(await db.accessKey.count({ where: { accountId: account.id, machineId } })).toBe(1);

            console.info("SESSION_CREATE_SIGNED_E2EE_SQL", JSON.stringify(birth.summary));
            const fingerprints = birth.summary?.sqlFingerprints;
            const controlSessionReads = countTableVerb(control.summary?.sqlFingerprints, "SELECT", "Session");
            expect(countTableVerb(fingerprints, "INSERT", "AccessKey")).toBe(1);
            expect(controlSessionReads).toBeGreaterThan(0);
            expect.soft(countTableVerb(fingerprints, "SELECT", "Session")).toBe(controlSessionReads);
            expect.soft(countTableVerb(fingerprints, "SELECT", "MachineGrant")).toBe(0);
        });
    });

    it("keeps fresh private plain & E2EE POST /v1/sessions free of post-insert Session re-reads and redundant audience scans", async () => {
        const plainAccount = await createPlainAccount();
        const e2eeAccount = await createE2eeAccount();
        const folder = await db.sessionOrganizationFolder.create({
            data: {
                accountId: plainAccount.id,
                folderKey: "folder-cost",
                folderHash: "folder-cost-hash",
            },
            select: { id: true },
        });
        // Warm reader pool so connection setup pragmas are excluded.
        await inReadSnapshot((tx) => tx.account.findUniqueOrThrow({ where: { id: plainAccount.id }, select: { id: true } }));

        await withAuthenticatedTestApp(registerSessionCreateOrLoadRoute, async (app) => {
            const plainBirth = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": plainAccount.id,
                    "x-happier-account-stored-content-protocol": "4",
                },
                payload: {
                    tag: "sqlcost-plain-bare",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                    ownerMetadata: PLAIN_OWNER_METADATA,
                    agentState: null,
                    dataEncryptionKey: null,
                    encryptionMode: "plain",
                },
            }));
            expect(plainBirth.result.statusCode, plainBirth.result.body).toBe(200);
            console.info("SESSION_CREATE_PLAIN_BARE_SQL", JSON.stringify(plainBirth.summary));

            const plainPlacement = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": plainAccount.id,
                    "x-happier-account-stored-content-protocol": "4",
                },
                payload: {
                    tag: "sqlcost-plain-placement",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                    ownerMetadata: PLAIN_OWNER_METADATA,
                    agentState: JSON.stringify({}),
                    dataEncryptionKey: null,
                    encryptionMode: "plain",
                    organizationPlacement: { folderId: folder.id, tagIds: [] },
                },
            }));
            expect(plainPlacement.result.statusCode, plainPlacement.result.body).toBe(200);
            console.info("SESSION_CREATE_PLAIN_PLACEMENT_SQL", JSON.stringify(plainPlacement.summary));

            const ownerEnvelope = createSessionDataKeyEnvelope(e2eeAccount.contentPublicKey);
            const e2eeBirth = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": e2eeAccount.id,
                    "x-happier-account-stored-content-protocol": "4",
                    [SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1]: "1",
                },
                payload: {
                    tag: "sqlcost-e2ee-bare",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: "encrypted-shared-meta" },
                    ownerMetadata: ENCRYPTED_OWNER_METADATA,
                    agentState: null,
                    dataEncryptionKey: ownerEnvelope,
                    encryptionMode: "e2ee",
                },
            }));
            expect(e2eeBirth.result.statusCode, e2eeBirth.result.body).toBe(200);
            const parsedE2ee = V2SessionByIdResponseSchema.parse(e2eeBirth.result.json());
            expect(parsedE2ee.created).toBe(true);
            expect(parsedE2ee.session.dataEncryptionKey).toBe(ownerEnvelope);
            console.info("SESSION_CREATE_E2EE_BARE_SQL", JSON.stringify(e2eeBirth.summary));

            // Cost contracts (RED before optimization -> GREEN after):
            // 1. Fresh private birth must NOT open a pre-birth inReadSnapshot audience census TX at
            //    createOrRejoinLayout1SessionByTag.ts (txCount drops 3 -> 2 on SQLite and 2 -> 1 on PG17,
            //    zero fingerprints from sessionCreationPublicationAudience, and SELECT Session <= 2).
            expect(e2eeBirth.summary?.txCount).toBeLessThanOrEqual(2);
            expect(plainPlacement.summary?.txCount).toBeLessThanOrEqual(2);
            expect(countTableVerb(plainBirth.summary?.sqlFingerprints, "SELECT", "Session")).toBeLessThanOrEqual(2);
            expect(countTableVerb(e2eeBirth.summary?.sqlFingerprints, "SELECT", "Session")).toBeLessThanOrEqual(2);
            expect((e2eeBirth.summary?.sqlFingerprints ?? []).filter((entry) => entry.callSite?.includes("sessionCreationPublicationAudience"))).toEqual([]);
            // 2. Fresh private birth must not query empty newborn relations (SessionMessage, AccountSessionFollow,
            //    SessionPin, SessionAttentionStanding, SessionShare, SessionGrant, SessionDataKeyEnvelope).
            for (const table of [
                "SessionMessage",
                "AccountSessionFollow",
                "SessionPin",
                "SessionAttentionStanding",
                "SessionShare",
                "SessionGrant",
                "SessionDataKeyEnvelope",
            ]) {
                expect(countTableVerb(plainBirth.summary?.sqlFingerprints, "SELECT", table), `plain SELECT ${table}`).toBe(0);
                expect(countTableVerb(e2eeBirth.summary?.sqlFingerprints, "SELECT", table), `e2ee SELECT ${table}`).toBe(0);
            }
            // 3. Total physical SQL count drops with the eliminated pre-birth audience snapshot (zero N+1 flags).
            expect(plainPlacement.summary?.sqlCount).toBeLessThanOrEqual(28);
            expect(plainPlacement.summary?.n1).toEqual([]);
            expect(plainBirth.summary?.sqlCount).toBeLessThanOrEqual(21);
            // An encrypted birth also reads which keys the owner enrolled (a89ce8d8397).
            expect(e2eeBirth.summary?.sqlCount).toBeLessThanOrEqual(23);

            // 4. Duplicate-tag rejoin on the same private Account still succeeds and returns the existing Session.
            const plainRejoin = await app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": plainAccount.id,
                    "x-happier-account-stored-content-protocol": "4",
                },
                payload: {
                    tag: "sqlcost-plain-bare",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                    ownerMetadata: PLAIN_OWNER_METADATA,
                    agentState: null,
                    dataEncryptionKey: null,
                    encryptionMode: "plain",
                },
            });
            expect(plainRejoin.statusCode, plainRejoin.body).toBe(200);
            expect(V2SessionByIdResponseSchema.parse(plainRejoin.json()).created).toBe(false);
        });
    });
});
