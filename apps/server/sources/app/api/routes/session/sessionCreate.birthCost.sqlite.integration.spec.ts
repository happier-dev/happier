import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import {
    sealEncryptedDataKeyEnvelopeV1,
    signAccountContentKeyBindingV1,
    V2SessionByIdResponseSchema,
} from "@happier-dev/protocol";
import { SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1 } from "@happier-dev/protocol/sessions/creation/sessionBirthLaunchWitnessV1";

import { db } from "@/storage/db";
import { eventRouter } from "@/app/events/eventRouter";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { registerSessionCreateOrLoadRoute } from "./registerSessionCreateOrLoadRoute";

const PLAIN_OWNER_METADATA = { t: "plain", v: { v: 1 } } as const;
const ENCRYPTED_OWNER_METADATA = {
    t: "encrypted",
    c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==",
} as const;

function createSessionDataKeyEnvelope(): string {
    return Buffer.from(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey: tweetnacl.randomBytes(32),
        recipientPublicKey: tweetnacl.box.keyPair().publicKey,
        randomBytes: (length) => tweetnacl.randomBytes(length),
    })).toString("base64");
}

describe("POST /v1/sessions fresh birth query cost contract (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-birth-cost-",
            initAuth: false,
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await harness.resetDbTables([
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
        return db.account.create({
            data: {
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                encryptionMode: "e2ee",
                contentPublicKey: Buffer.from(content.publicKey),
                contentPublicKeySig: Buffer.from(contentPublicKeySig),
            },
            select: { id: true },
        });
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

    it.each([null, "project-anchor"])("inserts the E2EE Project classification %s and preserves it on rejoin", async projectKey => {
        const account = await createE2eeAccount();
        await withAuthenticatedTestApp(registerSessionCreateOrLoadRoute, async app => {
            const birth = (classification: string) => app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "x-test-user-id": account.id,
                    "x-happier-account-stored-content-protocol": "4",
                    "x-happier-session-birth-project": classification,
                    [SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1]: "1",
                },
                payload: {
                    tag: "birth-project-placement",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: "encrypted-shared-meta" },
                    ownerMetadata: ENCRYPTED_OWNER_METADATA,
                    agentState: null,
                    dataEncryptionKey: createSessionDataKeyEnvelope(),
                    encryptionMode: "e2ee",
                },
            });
            const fresh = await birth(JSON.stringify(projectKey));
            expect(fresh.statusCode, fresh.body).toBe(200);
            const { session } = V2SessionByIdResponseSchema.parse(fresh.json());
            const storedPlacement = { projectKey, projectKeyNone: projectKey === null, metadataVersion: 0 };
            expect(await db.session.findUnique({ where: { id: session.id } })).toMatchObject(storedPlacement);
            const rejoined = await birth(JSON.stringify("other-project"));
            expect(rejoined.statusCode, rejoined.body).toBe(200);
            expect(rejoined.json()).toMatchObject({ created: false, session: { id: session.id } });
            expect(await db.session.findUnique({ where: { id: session.id } })).toMatchObject(storedPlacement);
        });
    });

    it("skips post-insert findUniqueOrThrow and empty-birth inReadSnapshot queries on fresh E2EE birth, while preserving rejoin reads", async () => {
        const account = await createE2eeAccount();
        const ownerEnvelope = createSessionDataKeyEnvelope();
        const rejoinEnvelope = createSessionDataKeyEnvelope();

        await withAuthenticatedTestApp(registerSessionCreateOrLoadRoute, async (app) => {
            const counts = {
                sessionFindUniqueOrThrow: 0,
                sessionFollowEdgeFindMany: 0,
                sessionPendingMessageFindMany: 0,
                sessionTeamCredentialBindingFindMany: 0,
            };
            const stop = observeSqliteRequests({
                before: (request) => {
                    if (request.model === "Session" && request.action === "findUniqueOrThrow") counts.sessionFindUniqueOrThrow++;
                    if (request.model === "SessionFollowEdge" && request.action === "findMany") counts.sessionFollowEdgeFindMany++;
                    if (request.model === "SessionPendingMessage" && request.action === "findMany") counts.sessionPendingMessageFindMany++;
                    if (request.model === "SessionTeamCredentialBinding" && request.action === "findMany") counts.sessionTeamCredentialBindingFindMany++;
                },
            });

            try {
                // 1. Fresh E2EE birth with launchWitness requested (no manager, no teamCredentialBindings)
                const freshResponse = await app.inject({
                    method: "POST",
                    url: "/v1/sessions",
                    headers: {
                        "x-test-user-id": account.id,
                        "x-happier-account-stored-content-protocol": "4",
                        [SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1]: "1",
                    },
                    payload: {
                        tag: "fresh-e2ee-birth-cost",
                        metadataLayoutVersion: 1,
                        sharedMetadata: { ciphertext: "encrypted-shared-meta" },
                        ownerMetadata: ENCRYPTED_OWNER_METADATA,
                        agentState: null,
                        dataEncryptionKey: ownerEnvelope,
                        encryptionMode: "e2ee",
                    },
                });
                expect(freshResponse.statusCode, freshResponse.body).toBe(200);
                const freshBody = V2SessionByIdResponseSchema.parse(freshResponse.json());
                expect(freshBody.created).toBe(true);
                expect(freshBody.session.dataEncryptionKey).toBe(ownerEnvelope);
                expect(freshBody.launchWitness).toMatchObject({
                    v: 1,
                    accountEncryptionMode: "e2ee",
                    acceptedTeamCredentialBinding: null,
                    pendingExecutionRunIds: [],
                });
                expect(counts).toEqual({
                    // 0 in-tx reads inside publishSessionCreationInTx (newborn projection built in-memory); 0 post-insert re-reads.
                    sessionFindUniqueOrThrow: 0,
                    sessionFollowEdgeFindMany: 0,
                    sessionPendingMessageFindMany: 0,
                    sessionTeamCredentialBindingFindMany: 0,
                });

                // 2. Tag rejoin must still read the stored winner's owner envelope and manager relation
                counts.sessionFindUniqueOrThrow = 0;
                counts.sessionFollowEdgeFindMany = 0;
                counts.sessionPendingMessageFindMany = 0;
                counts.sessionTeamCredentialBindingFindMany = 0;

                const rejoinResponse = await app.inject({
                    method: "POST",
                    url: "/v1/sessions",
                    headers: {
                        "x-test-user-id": account.id,
                        "x-happier-account-stored-content-protocol": "4",
                    },
                    payload: {
                        tag: "fresh-e2ee-birth-cost",
                        metadataLayoutVersion: 1,
                        sharedMetadata: { ciphertext: "other-shared-meta" },
                        ownerMetadata: ENCRYPTED_OWNER_METADATA,
                        agentState: null,
                        dataEncryptionKey: rejoinEnvelope,
                        encryptionMode: "e2ee",
                    },
                });
                expect(rejoinResponse.statusCode, rejoinResponse.body).toBe(200);
                const rejoinBody = V2SessionByIdResponseSchema.parse(rejoinResponse.json());
                expect(rejoinBody.created).toBe(false);
                expect(rejoinBody.session.id).toBe(freshBody.session.id);
                expect(rejoinBody.session.dataEncryptionKey).toBe(ownerEnvelope);
                expect(counts).toEqual({
                    sessionFindUniqueOrThrow: 1,
                    // 1 in rejoin publication admission + 1 in projectSessionManagerForRowsInTx
                    sessionFollowEdgeFindMany: 2,
                    sessionPendingMessageFindMany: 0,
                    sessionTeamCredentialBindingFindMany: 0,
                });
            } finally {
                stop();
            }
        });
    });

    it.each([0, 1] as const)("publishes the owner frame without a Session reload for layout %d", async layout => {
        const account = await createE2eeAccount();
        const dataEncryptionKey = createSessionDataKeyEnvelope();
        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        await withAuthenticatedTestApp(registerSessionCreateOrLoadRoute, async app => {
            let sessionReloads = 0;
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === "Session" && request.action === "findUniqueOrThrow") sessionReloads += 1;
            } });
            try {
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/sessions",
                    headers: { "x-test-user-id": account.id, "x-happier-account-stored-content-protocol": "4" },
                    payload: {
                        tag: `owner-frame-${layout}`,
                        ...(layout === 0
                            ? { metadata: "encrypted-legacy-meta" }
                            : { metadataLayoutVersion: 1, sharedMetadata: { ciphertext: "encrypted-shared-meta" }, ownerMetadata: ENCRYPTED_OWNER_METADATA }),
                        agentState: null,
                        dataEncryptionKey,
                        encryptionMode: "e2ee",
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                const body = V2SessionByIdResponseSchema.parse(response.json());
                expect(body.created).toBe(true);
                expect(sessionReloads).toBe(0);
                expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({
                    userId: account.id,
                    payload: expect.objectContaining({ body: expect.objectContaining({ t: "new-session", id: body.session.id, dataEncryptionKey }) }),
                }));
            } finally {
                stop();
            }
        });
    });

    it("skips post-insert findUniqueOrThrow and inReadSnapshot on fresh plain birth without launchWitness", async () => {
        const account = await createPlainAccount();

        await withAuthenticatedTestApp(registerSessionCreateOrLoadRoute, async (app) => {
            const counts = {
                sessionFindUniqueOrThrow: 0,
                sessionFollowEdgeFindMany: 0,
            };
            const stop = observeSqliteRequests({
                before: (request) => {
                    if (request.model === "Session" && request.action === "findUniqueOrThrow") counts.sessionFindUniqueOrThrow++;
                    if (request.model === "SessionFollowEdge" && request.action === "findMany") counts.sessionFollowEdgeFindMany++;
                },
            });

            try {
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/sessions",
                    headers: {
                        "x-test-user-id": account.id,
                        "x-happier-account-stored-content-protocol": "4",
                    },
                    payload: {
                        tag: "fresh-plain-birth-cost",
                        metadataLayoutVersion: 1,
                        sharedMetadata: { ciphertext: JSON.stringify({ v: 1, projectSourceId: "source-from-checkout" }) },
                        ownerMetadata: PLAIN_OWNER_METADATA,
                        agentState: null,
                        dataEncryptionKey: null,
                        encryptionMode: "plain",
                    },
                });
                expect(response.statusCode, response.body).toBe(200);
                const body = V2SessionByIdResponseSchema.parse(response.json());
                expect(body.created).toBe(true);
                expect(body.session.dataEncryptionKey).toBeNull();
                expect(JSON.parse(body.session.metadata)).toEqual({ v: 1, projectSourceId: "source-from-checkout" });
                expect(counts).toEqual({
                    // 0 in-tx reads inside publishSessionCreationInTx (newborn projection built in-memory); 0 post-insert re-reads.
                    sessionFindUniqueOrThrow: 0,
                    sessionFollowEdgeFindMany: 0,
                });
            } finally {
                stop();
            }
        });
    });
});
