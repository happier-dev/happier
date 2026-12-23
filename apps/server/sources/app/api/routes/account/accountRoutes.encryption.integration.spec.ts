import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import {
    computeAccountEncryptionMigrateKeyFingerprintV1,
    sealAccountScopedBlobCiphertext,
    type AutomationDefinitionCreateRequest,
} from "@happier-dev/protocol";

import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import {
    AccountPqEnrollmentMutationResponseV1Schema,
    computeAccountPqEnrollmentPredecessorInstallationId,
    createFirstAccountPqEnrollmentFromRecoverySecretV1,
    createAccountPqEnrollmentSigningInput,
    createAccountPqPossessionSigningInput,
    verifyAccountPqEnrollmentV1,
} from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { openXWingBoxV1, sealXWingBoxV1 } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { eventRouter } from "@/app/events/eventRouter";
import { UpdateContainerSchema } from "@happier-dev/protocol/updates";
import { AccountEncryptionCurrentnessResponseSchema } from "@happier-dev/protocol/account/encryptionMode";
import { publishAccountEncryptionCurrentnessToSocket } from '@/app/encryption/accountEncryptionCurrentness';
import { admitAccountContentKey } from "@/app/encryption/accountContentKeyAdmission";
import {
    readAccountPqRecipientEnrollmentInTx,
    readAccountSealRecipientInTx,
    readClassicalRecipientForEnvelopeWriteInTx,
} from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import type { AccountPqEnrollmentMutationRequestV1 } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { registerConnectedServiceCredentialRoutesV2 } from "../connect/connectedServicesV2/registerConnectedServiceCredentialRoutesV2";
import { registerConnectedServiceCredentialRoutesV3 } from "../connect/connectedServicesV3/registerConnectedServiceCredentialRoutesV3";
import { registerAutomationV3Routes } from "../automations/registerAutomationV3Routes";
import {
    createUsageSnapshot,
} from "../connect/providerAccountUsageTestkit";
import {
    writeProviderAccountUsageRecord,
} from "../connect/providerAccountUsage/recordStorage";
import { accountRoutes } from "./accountRoutes";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import {
    PLUGIN_ACCOUNT_STORAGE_KEY_PREFIX,
    PLUGIN_DECLARATIVE_SETTINGS_KEY_PREFIX,
} from "@/app/kv/accountScopedKv";

// Select the deployment's source control. The route and its transaction remain real.

function deferred(): Readonly<{ promise: Promise<void>; resolve: () => void }> {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function installEmptyCredentialCountBarrier(accountId: string): Readonly<{
    countObserved: Promise<void>;
    release: () => void;
    restore: () => void;
}> {
    const countObserved = deferred();
    const releaseCount = deferred();
    let paused = false;

    const pauseAfterTargetCount = async <T>(args: unknown, result: T): Promise<T> => {
        const where = (args as { where?: { accountId?: string } } | undefined)?.where;
        if (!paused && where?.accountId === accountId && result === 0) {
            paused = true;
            countObserved.resolve();
            await releaseCount.promise;
        }
        return result;
    };

    // This test-only scheduler wraps the real Prisma boundary so the route still performs real DB work.
    const mutableDb = db as any;
    const directDelegate = mutableDb.serviceAccountToken;
    const originalDirectCount = directDelegate.count;
    const originalTransaction = mutableDb.$transaction;

    directDelegate.count = async (args: unknown) => {
        return await pauseAfterTargetCount(args, await originalDirectCount.call(directDelegate, args));
    };
    mutableDb.$transaction = async (operation: unknown, options: unknown) => {
        if (typeof operation !== "function") {
            return await originalTransaction.call(mutableDb, operation, options);
        }
        return await originalTransaction.call(mutableDb, async (tx: any) => {
            const transactionDelegate = tx.serviceAccountToken;
            const originalTransactionCount = transactionDelegate.count.bind(transactionDelegate);
            const wrappedDelegate = new Proxy(transactionDelegate, {
                get(target, property, receiver) {
                    if (property === "count") {
                        return async (args: unknown) => {
                            return await pauseAfterTargetCount(args, await originalTransactionCount(args));
                        };
                    }
                    return Reflect.get(target, property, receiver);
                },
            });
            const wrappedTx = new Proxy(tx, {
                get(target, property, receiver) {
                    if (property === "serviceAccountToken") return wrappedDelegate;
                    return Reflect.get(target, property, receiver);
                },
            });
            return await operation(wrappedTx);
        }, options);
    };

    return {
        countObserved: countObserved.promise,
        release: releaseCount.resolve,
        restore: () => {
            releaseCount.resolve();
            directDelegate.count = originalDirectCount;
            mutableDb.$transaction = originalTransaction;
        },
    };
}

function installAccountModeReadBarrier(accountId: string): Readonly<{
    modeObserved: Promise<void>;
    release: () => void;
    restore: () => void;
}> {
    const modeObserved = deferred();
    const releaseRead = deferred();
    let paused = false;
    const mutableDb = db as any;
    const accountDelegate = mutableDb.account;
    const originalFindUnique = accountDelegate.findUnique;

    accountDelegate.findUnique = async (args: unknown) => {
        const result = await originalFindUnique.call(accountDelegate, args);
        const query = args as { where?: { id?: string }; select?: { encryptionMode?: boolean } } | undefined;
        if (!paused && query?.where?.id === accountId && query.select?.encryptionMode === true) {
            paused = true;
            modeObserved.resolve();
            await releaseRead.promise;
        }
        return result;
    };

    return {
        modeObserved: modeObserved.promise,
        release: releaseRead.resolve,
        restore: () => {
            releaseRead.resolve();
            accountDelegate.findUnique = originalFindUnique;
        },
    };
}

function installReviewCommentInventoryFailure(): Readonly<{
    restore: () => void;
}> {
    // Test-only fault injection wraps the genuine Prisma boundary; production logic remains real.
    const mutableDb = db as any;
    const originalTransaction = mutableDb.$transaction;

    mutableDb.$transaction = async (operation: unknown, options: unknown) => {
        if (typeof operation !== "function") {
            return await originalTransaction.call(mutableDb, operation, options);
        }
        return await originalTransaction.call(mutableDb, async (tx: any) => {
            const originalQueryRaw = tx.$queryRaw.bind(tx);
            const wrappedTx = new Proxy(tx, {
                get(target, property, receiver) {
                    if (property === "$queryRaw") {
                        return async (query: unknown) => {
                            const sql = (
                                query as {
                                    strings?: readonly string[];
                                }
                            ).strings?.join(" ") ?? "";
                            if (sql.includes("FROM review_comments")) {
                                throw new Error(
                                    "review-comment-storage-unavailable",
                                );
                            }
                            return await originalQueryRaw(query);
                        };
                    }
                    return Reflect.get(target, property, receiver);
                },
            });
            return await operation(wrappedTx);
        }, options);
    };

    return {
        restore: () => {
            mutableDb.$transaction = originalTransaction;
        },
    };
}

describe("accountRoutes (encryption mode integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-encryption-",
            initAuth: false,
            env: { HAPPIER_SQLITE_CONNECTION_LIMIT: "2" },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        vi.resetModules();
        harness.resetEnv();
    });

    afterEach(async () => {
        eventRouter.clearIo();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpointOperation.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookCredential.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.accountPetAsset.deleteMany(),
            () => db.accountPetPackage.deleteMany(),
            () => db.reviewCommentEvent.deleteMany(),
            () => db.reviewComment.deleteMany(),
            () => db.sessionOrganizationFolder.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.pluginCollectionRow.deleteMany({
                where: { pluginId: "acme.patch-transition-blocker" },
            }),
            () => db.pluginCollectionContract.deleteMany({
                where: { pluginId: "acme.patch-transition-blocker" },
            }),
            () => db.userKVStore.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("GET /v1/account/encryption returns account encryption mode", async () => {
        const binding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: {
                ...binding,
                encryptionMode: "e2ee",
                encryptionModeUpdatedAt: new Date("2026-02-17T10:00:00.000Z"),
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "GET",
                    url: "/v1/account/encryption",
                    headers: { "x-test-user-id": account.id },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual({ mode: "e2ee", updatedAt: 1771322400000 });
            },
        );
    });

    it("GET /v1/account/encryption advertises Secret Key recovery only for a valid E2EE signing anchor with both content-key fields absent", async () => {
        const binding = createSignedAccountContentBinding();
        const partialBinding = createSignedAccountContentBinding();
        const [repairable, partiallyBound] = await Promise.all([
            db.account.create({
                data: {
                    publicKey: binding.publicKey,
                    encryptionMode: "e2ee",
                    contentPublicKey: null,
                    contentPublicKeySig: null,
                },
                select: { id: true },
            }),
            db.account.create({
                data: {
                    publicKey: partialBinding.publicKey,
                    encryptionMode: "e2ee",
                    contentPublicKey: partialBinding.contentPublicKey,
                    contentPublicKeySig: null,
                },
                select: { id: true },
            }),
        ]);

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const recoveryResponse = await app.inject({
                    method: "GET",
                    url: "/v1/account/encryption",
                    headers: { "x-test-user-id": repairable.id },
                });
                expect(recoveryResponse.statusCode).toBe(400);
                expect(recoveryResponse.json()).toEqual({
                    error: "account-encryption-recovery-required",
                });

                const currentnessResponse = await app.inject({
                    method: "GET",
                    url: "/v1/account/encryption/currentness",
                    headers: { "x-test-user-id": repairable.id },
                });
                expect(currentnessResponse.statusCode).toBe(400);
                expect(currentnessResponse.json()).toEqual({
                    error: "migration-required",
                    recipientEnvelopeReadiness: {
                        status: "unavailable",
                        reason: "encryption_setup_required",
                    },
                });

                const partialResponse = await app.inject({
                    method: "GET",
                    url: "/v1/account/encryption",
                    headers: { "x-test-user-id": partiallyBound.id },
                });
                expect(partialResponse.statusCode).toBe(400);
                expect(partialResponse.json()).toEqual({
                    error: "migration-required",
                });
            },
        );
    });

    it("GET Account encryption endpoints reject inconsistent E2EE binding before disclosure", async () => {
        const account = await db.account.create({
            data: {
                publicKey: null,
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                for (const url of [
                    "/v1/account/encryption",
                    "/v1/account/encryption/currentness",
                ]) {
                    const response = await app.inject({
                        method: "GET",
                        url,
                        headers: {
                            "x-test-user-id": account.id,
                        },
                    });

                    expect(response.statusCode).toBe(400);
                    expect(response.json()).toEqual({
                        error: "migration-required",
                        ...(url.endsWith("/currentness") ? {
                            recipientEnvelopeReadiness: {
                                status: "unavailable",
                                reason: "encryption_inconsistent",
                            },
                        } : {}),
                    });
                }
            },
        );
    });

    it("holds both enrollment operations before coordinated writer activation", async () => {
        const { publicKey, contentPublicKey, contentPublicKeySig } = createSignedAccountContentBinding();
        const account = await db.account.create({ data: {
            publicKey, encryptionMode: "e2ee", contentPublicKey, contentPublicKeySig,
        } });

        try {
            await withAuthenticatedTestApp((app) => accountRoutes(app as any), async (app) => {
                const payloads: AccountPqEnrollmentMutationRequestV1[] = [
                    { operation: "prepare_pq_enrollment" },
                    { operation: "enroll_pq", mlDsa65Pk: encodeBase64(new Uint8Array(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES), "base64url"),
                        xWingDraft11Pk: encodeBase64(new Uint8Array(XWING_DRAFT11_PUBLIC_KEY_BYTES), "base64url"),
                        incumbentSignature: encodeBase64(new Uint8Array(64), "base64url"),
                        possessionSignature: encodeBase64(new Uint8Array(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES), "base64url") },
                ];
                for (const payload of payloads) {
                    const response = await app.inject({
                        method: "PATCH", url: "/v1/account/encryption",
                        headers: { "x-test-user-id": account.id }, payload,
                    });
                    expect(response.statusCode, response.body).toBe(404);
                    expect(response.json()).toEqual({ error: "not_found" });
                }
            });
        } finally {

        }
        expect(await db.account.findUniqueOrThrow({
            where: { id: account.id }, select: { pqSigningPublicKey: true },
        })).toEqual({ pqSigningPublicKey: null });
    });

    it("prepares enrollment for the authenticated E2EE Account without changing its keys", async () => {
        const { publicKey, contentPublicKey, contentPublicKeySig } = createSignedAccountContentBinding();
        const account = await db.account.create({ data: {
            publicKey, encryptionMode: "e2ee", contentPublicKey, contentPublicKeySig,
        } });
        const homeId = await getOrCreateServerIdentityId();
        await withAuthenticatedTestApp((app) => accountRoutes(app as any), async (app) => {
            const response = await app.inject({
                method: "PATCH", url: "/v1/account/encryption",
                headers: { "x-test-user-id": account.id },
                payload: { operation: "prepare_pq_enrollment" },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
                status: "ready", homeId, accountId: account.id,
                ed25519Pk: encodeBase64(Buffer.from(publicKey, "hex"), "base64url"),
                predecessorInstallations: [],
            });
            expect(await db.account.findUniqueOrThrow({
                where: { id: account.id }, select: { pqSigningPublicKey: true },
            })).toEqual({ pqSigningPublicKey: null });
        });
    });

    it("prepares an unenrolled Plain Account with retained keys but never enrolls it outside a mode conversion", async () => {
        const incumbent = tweetnacl.sign.keyPair();
        const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
        const account = await db.account.create({ data: {
            publicKey: Buffer.from(incumbent.publicKey).toString("hex"), encryptionMode: "plain", contentPublicKey,
            contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: incumbent.secretKey, contentPublicKey }),
        } });
        const homeId = await getOrCreateServerIdentityId();
        await withAuthenticatedTestApp(accountRoutes, async app => {
            const prepare = await app.inject({ method: "PATCH", url: "/v1/account/encryption",
                headers: { "x-test-user-id": account.id }, payload: { operation: "prepare_pq_enrollment" } });
            expect(prepare.statusCode, prepare.body).toBe(200);
            expect(prepare.json()).toMatchObject({ status: "ready", homeId, accountId: account.id,
                ed25519Pk: encodeBase64(incumbent.publicKey, "base64url"), predecessorInstallations: [] });
            const enroll = await app.inject({ method: "PATCH", url: "/v1/account/encryption",
                headers: { "x-test-user-id": account.id }, payload: {
                    operation: "enroll_pq", mlDsa65Pk: encodeBase64(new Uint8Array(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES), "base64url"),
                    xWingDraft11Pk: encodeBase64(new Uint8Array(XWING_DRAFT11_PUBLIC_KEY_BYTES), "base64url"),
                    incumbentSignature: encodeBase64(new Uint8Array(64), "base64url"),
                    possessionSignature: encodeBase64(new Uint8Array(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES), "base64url") } });
            expect(enroll.statusCode, enroll.body).toBe(409);
            expect(enroll.json()).toEqual({ error: "account_pq_enrollment_conflict" });
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
        });
    });

    it.each(["empty", "unbound-offline-reader", "stopped-cloud-machine"] as const)(
        "admits the Account binding once and returns the retained Plain proof for reader set %s",
        async readerSet => {
            const incumbent = tweetnacl.sign.keyPair();
            const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
            const publicKey = Buffer.from(incumbent.publicKey).toString("hex");
            const account = await db.account.create({ data: {
                publicKey, encryptionMode: "e2ee", contentPublicKey,
                contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: incumbent.secretKey, contentPublicKey }),
            } });
            if (readerSet === "unbound-offline-reader") {
                await db.machine.create({ data: {
                    id: `unbound-${account.id}`,
                    accountId: account.id,
                    metadata: "opaque-predecessor-metadata",
                    active: false,
                    installationKeyIsPredecessor: true,
                } });
            }
            if (readerSet === "stopped-cloud-machine") {
                // A stopped Cloud Machine is never a predecessor and never holds up the Account's switch.
                await db.machine.create({ data: {
                    id: `cloud-${account.id}`, accountId: account.id, metadata: "opaque-predecessor-metadata", active: false,
                    installationKeyIsPredecessor: true, installationId: `cloud-installation-${account.id}`,
                    installationPublicKey: new Uint8Array(tweetnacl.sign.keyPair().publicKey),
                } });
                await db.managedMachine.create({ data: { homeId: await getOrCreateServerIdentityId(), custodianAccountId: account.id,
                    enrolledMachineId: `cloud-${account.id}`, admittedActionRequestId: `cloud-request-${account.id}`, admittedInput: {},
                    allocation: "bound", desired: "stop", wakeOnAcceptedMessage: false, retention: { kind: "until-delete" },
                    launch: { provider: { pluginId: "fixture.compute", localId: "compute" }, schemaVersion: 1, name: "Stopped", choices: {} } } });
            }
            const seed = new Uint8Array(32).fill(91);
            const mlDsa65Pk = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), "base64url");
            const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(92));
            const xWingDraft11Pk = encodeBase64(recipient.publicKey, "base64url");
            await getOrCreateServerIdentityId();
            await withAuthenticatedTestApp((app) => accountRoutes(app as any), async (app) => {
                const requestEnrollment = (payload: AccountPqEnrollmentMutationRequestV1) => app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: { "x-test-user-id": account.id },
                    payload,
                });
                const submit = async (payload: AccountPqEnrollmentMutationRequestV1) => {
                    const response = await requestEnrollment(payload);
                    expect(response.statusCode, response.body).toBe(200);
                    return AccountPqEnrollmentMutationResponseV1Schema.parse(response.json());
                };
                const prepare = await submit({ operation: "prepare_pq_enrollment" });
                expect(prepare).toMatchObject({ status: "ready", accountId: account.id,
                    ed25519Pk: encodeBase64(incumbent.publicKey, "base64url"), predecessorInstallations: [] });
                if (prepare.status !== "ready") throw new Error("Expected enrollment preparation");
                const { homeId, accountId, ed25519Pk, predecessorInstallations } = prepare;
                const binding = { homeId, accountId, ed25519Pk, predecessorInstallations, v: 1 as const, mlDsa65Pk, xWingDraft11Pk };
                const signEnrollment = async (signedBinding: typeof binding) => ({
                    operation: "enroll_pq" as const, mlDsa65Pk, xWingDraft11Pk,
                    incumbentSignature: encodeBase64(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(signedBinding), incumbent.secretKey), "base64url"),
                    possessionSignature: encodeBase64(await signAccountMlDsa65(createAccountPqPossessionSigningInput(signedBinding), seed, randomBytes), "base64url"),
                });
                const payload = await signEnrollment(binding);
                const altered = new Uint8Array(XWING_DRAFT11_PUBLIC_KEY_BYTES).fill(2);
                const changedCohort = await signEnrollment({
                    ...binding,
                    predecessorInstallations: [computeAccountPqEnrollmentPredecessorInstallationId("retired-machine", incumbent.publicKey)],
                });
                const differentHome = await signEnrollment({ ...binding, homeId: "srv_other_home" });
                for (const invalid of [changedCohort, differentHome, { ...payload, xWingDraft11Pk: encodeBase64(altered, "base64url") }]) {
                    const refused = await requestEnrollment(invalid);
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toEqual({ error: "account_pq_enrollment_conflict" });
                }
                const admitted = await submit(payload);
                expect(admitted).toMatchObject({ status: "enrolled", enrollment: { binding } });
                const readSwitch = async () => (await db.account.findUniqueOrThrow({
                    where: { id: account.id }, select: { accountScopedWriteV2At: true },
                })).accountScopedWriteV2At;
                const switched = await readSwitch();
                expect(switched).toEqual(readerSet === "unbound-offline-reader" ? null : expect.any(Date));
                const replayed = await inTx(async tx => {
                    await acquireAccountSessionOwnerMetadataFenceInTx(tx, account.id, "exclusive");
                    return completeAccountContentRootUpgradeInTx(tx, account.id);
                });
                expect(replayed).toBe(false);
                expect(await readSwitch()).toEqual(switched);
                expect(await submit(payload)).toEqual(admitted);
                expect(await submit({ operation: "prepare_pq_enrollment" })).toEqual(admitted);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { publicKey: true } })).toEqual({ publicKey });

                const readRecipient = () => inTx(tx => readAccountPqRecipientEnrollmentInTx(tx, account.id));
                const stageAuthorization = await app.inject({
                    method: "POST",
                    url: "/v1/account/encryption/migrate/transition/authorize",
                    headers: { "x-test-user-id": accountId },
                    payload: {
                        transitionId: "00000000-0000-4000-8000-000000000001",
                        authorization: { kind: "present_user_confirmation" },
                    },
                });
                expect(stageAuthorization.statusCode, stageAuthorization.body).toBe(400);
                expect(stageAuthorization.json()).toEqual({ error: "migration_too_large" });
                expect(await db.accountEncryptionTransition.count({ where: { accountId } })).toBe(0);
                const ready = await readRecipient();
                const checked = await verifyAccountPqEnrollmentV1(ready, { homeId, accountId, ed25519Pk });
                expect(checked).not.toBeNull();
                if (!checked) throw new Error("Expected an independently verified recipient binding");
                expect(await verifyAccountPqEnrollmentV1(ready, {
                    homeId, accountId, ed25519Pk: encodeBase64(tweetnacl.sign.keyPair().publicKey, "base64url"),
                })).toBeNull();
                const kem = await loadXWingDraft11();
                const context = new TextEncoder().encode(accountId);
                const plaintext = new Uint8Array(32).fill(93);
                const envelope = await sealXWingBoxV1({
                    plaintext, recipientPublicKey: decodeBase64(checked.binding.xWingDraft11Pk, "base64url"),
                    purpose: "daemon-root", context, kem, randomBytes: tweetnacl.randomBytes,
                });
                expect(await openXWingBoxV1({ envelope, recipient, purpose: "daemon-root", context, kem })).toEqual(plaintext);

                const plain = await db.account.update({ where: { id: accountId }, data: { encryptionMode: "plain" } });
                expect(await readRecipient()).toBeNull();
                expect(await submit({ operation: "prepare_pq_enrollment" })).toEqual(admitted);
                const enrollWhilePlain = await requestEnrollment(payload);
                expect(enrollWhilePlain.statusCode, enrollWhilePlain.body).toBe(409);
                expect(await db.account.findUniqueOrThrow({ where: { id: accountId } })).toEqual(plain);
            });
        },
    );

    it.each(["unenrolled", "partial", "malformed", "contradicting", "missing recipient", "invalid cohort",
        "no surviving attestations", "substituted cohort", "rotation history only", "initial proof with retained history",
        "initial proof with retained history and JSON-null rotation"] as const)(
        "readmits only matching Account recipient custody from a %s enrollment",
        async layout => {
            const hasRetainedHistory = layout === "rotation history only" || layout === "initial proof with retained history"
                || layout === "initial proof with retained history and JSON-null rotation";
            const recoverySecret = new Uint8Array(32).fill(60);
            const incumbent = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
            const contentPublicKey = Uint8Array.from(tweetnacl.box.keyPair().publicKey);
            const account = await db.account.create({ data: {
                publicKey: Buffer.from(incumbent.publicKey).toString("hex"),
                encryptionMode: "e2ee", contentPublicKey,
                contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: incumbent.secretKey, contentPublicKey }),
            } });
            const homeId = await getOrCreateServerIdentityId();
            const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId, accountId: account.id, recoverySecret, randomBytes,
            });
            const { binding, incumbentSignature, possessionSignature } = proof;
            const body = { operation: "enroll_pq" as const, mlDsa65Pk: binding.mlDsa65Pk,
                xWingDraft11Pk: binding.xWingDraft11Pk, incumbentSignature, possessionSignature };
            const otherRecipient = layout === "contradicting" ? await createXWingDraft11Recipient(new Uint8Array(32).fill(61)) : null;
            otherRecipient?.secretKey.fill(0);
            if (hasRetainedHistory) {
                await db.account.update({ where: { id: account.id }, data: {
                    pqRecoveryHistoryCapsule: new Uint8Array(1),
                    ...(layout === "initial proof with retained history and JSON-null rotation"
                        ? { pqRecoveryRotationProofV1: getActivePrismaRuntime().JsonNull } : {}),
                } });
            }
            if (layout !== "unenrolled" && layout !== "rotation history only") {
                await db.account.update({ where: { id: account.id }, data: {
                    pqSigningPublicKey: decodeBase64(binding.mlDsa65Pk, "base64url"),
                    xWingContentPublicKey: layout === "missing recipient"
                        ? null : Uint8Array.from(otherRecipient?.publicKey ?? decodeBase64(binding.xWingDraft11Pk, "base64url")),
                    pqEnrollmentIncumbentSignature: layout === "partial" || layout === "no surviving attestations"
                        ? null : decodeBase64(incumbentSignature, "base64url"),
                    pqEnrollmentPossessionSignature: layout === "malformed" || layout === "no surviving attestations"
                        ? new Uint8Array(1) : decodeBase64(possessionSignature, "base64url"),
                    pqEnrollmentPredecessorInstallations: layout === "invalid cohort" ? ["not-a-predecessor-id"]
                        : layout === "substituted cohort" ? [encodeBase64(new Uint8Array(32).fill(17), "base64url")] : [],
                } });
            }
            await withAuthenticatedTestApp(app => accountRoutes(app as any), async app => {
                const headers = { "x-test-user-id": account.id };
                const readSeal = () => app.inject({ method: "GET",
                    url: "/v1/account/encryption/currentness?recipient=seal", headers });
                const mutate = (payload: AccountPqEnrollmentMutationRequestV1) => app.inject({
                    method: "PATCH", url: "/v1/account/encryption", headers, payload,
                });
                const before = await readSeal();
                expect(before.statusCode, before.body).toBe(200);
                expect(before.json()).toMatchObject({ recipientEnvelopeReadiness: { status: "unavailable" } });
                expect(before.json()).not.toHaveProperty("signedXWingRecipient");
                const prepared = await mutate({ operation: "prepare_pq_enrollment" });
                if (layout === "contradicting" || layout === "missing recipient" || layout === "invalid cohort"
                    || layout === "no surviving attestations" || layout === "substituted cohort"
                    || hasRetainedHistory) {
                    for (const refused of [prepared, await mutate(body)]) {
                        expect(refused.statusCode, refused.body).toBe(409);
                        expect(refused.json()).toEqual({ error: "recipient_key_unavailable", reason: "encryption_inconsistent" });
                    }
                    expect((await readSeal()).json()).toEqual(before.json());
                    if (otherRecipient) {
                        const row = await db.account.findUniqueOrThrow({ where: { id: account.id } });
                        expect(row.xWingContentPublicKey).toEqual(otherRecipient.publicKey);
                    }
                    return;
                }
                expect(before.json()).toMatchObject({ recipientEnvelopeReadiness: {
                    reason: layout === "unenrolled" ? "encryption_setup_required" : "encryption_inconsistent",
                } });
                expect(prepared.statusCode, prepared.body).toBe(200);
                expect(prepared.json()).toMatchObject({ status: "ready", accountId: account.id, predecessorInstallations: [] });
                const written = await mutate(body);
                expect(written.statusCode, written.body).toBe(200);
                expect((await readSeal()).json()).toMatchObject({ signedXWingRecipient: proof });
            });
            if (hasRetainedHistory) {
                expect(await inTx(tx => readAccountSealRecipientInTx(tx, account.id))).toEqual({
                    kind: "unavailable", reason: "encryption_inconsistent",
                });
                expect(await inTx(tx => readClassicalRecipientForEnvelopeWriteInTx(tx, account.id))).toBeNull();
            }
        },
    );

    it("GET /v1/account/encryption/currentness returns the Account sequence and retained key fingerprints", async () => {
        const binding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: {
                publicKey: binding.publicKey,
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySig:
                    binding.contentPublicKeySig,
                encryptionMode: "plain",
                encryptionModeUpdatedAt:
                    new Date("2026-02-17T10:00:00.000Z"),
                seq: 7,
                settingsVersion: 11,
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "GET",
                    url:
                        "/v1/account/encryption/currentness",
                    headers: {
                        "x-test-user-id": account.id,
                    },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual({
                    mode: "plain",
                    version: 7,
                    settingsVersion: 11,
                    signingKeyFingerprint:
                        computeAccountEncryptionMigrateKeyFingerprintV1(
                            new Uint8Array(
                                Buffer.from(
                                    binding.publicKey,
                                    "hex",
                                ),
                            ),
                        ),
                    contentKeyFingerprint:
                        computeAccountEncryptionMigrateKeyFingerprintV1(
                            binding.contentPublicKey,
                        ),
                    updatedAt: 1771322400000,
                    recipientEnvelopeReadiness: {
                        status: "unavailable",
                        reason: "plain_account",
                    },
                });
            },
        );
    });

    it("GET /v1/account/encryption/currentness projects recipient readiness without disclosing binding material", async () => {
        const binding = createSignedAccountContentBinding();
        const tamperedSignature = new Uint8Array(binding.contentPublicKeySig);
        tamperedSignature[0] ^= 0xff;
        const lowOrderSigning = tweetnacl.sign.keyPair();
        const lowOrderKey = new Uint8Array(32);
        // Reproduce malformed persisted binding bytes: the current Protocol signer
        // intentionally refuses this low-order key before signing it.
        const lowOrderMessage = new Uint8Array([
            ...new TextEncoder().encode("Happy content key v1"), 0, ...lowOrderKey,
        ]);
        const rows = [
            { name: "keyless Plain", mode: "plain", publicKey: null, key: null, signature: null, reason: "plain_account" },
            // A complete classical binding without PQ enrollment cannot receive keys from another Account yet.
            { name: "complete E2EE", mode: "e2ee", publicKey: binding.publicKey, key: binding.contentPublicKey, signature: binding.contentPublicKeySig, reason: "encryption_setup_required" },
            { name: "missing signature", mode: "e2ee", publicKey: binding.publicKey, key: binding.contentPublicKey, signature: null, reason: "encryption_inconsistent" },
            { name: "missing content key", mode: "e2ee", publicKey: binding.publicKey, key: null, signature: binding.contentPublicKeySig, reason: "encryption_inconsistent" },
            { name: "invalid signature", mode: "e2ee", publicKey: binding.publicKey, key: binding.contentPublicKey, signature: tamperedSignature, reason: "encryption_inconsistent" },
            { name: "signed low-order key", mode: "e2ee", publicKey: Buffer.from(lowOrderSigning.publicKey).toString("hex"), key: lowOrderKey, signature: new Uint8Array(tweetnacl.sign.detached(lowOrderMessage, lowOrderSigning.secretKey)), reason: "encryption_inconsistent" },
        ] as const;

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                for (const row of rows) {
                    // Reuse the same signing anchor sequentially; Account public keys are unique.
                    const account = await db.account.create({
                        data: {
                            encryptionMode: row.mode,
                            publicKey: row.publicKey,
                            contentPublicKey: row.key,
                            contentPublicKeySig: row.signature,
                        },
                        select: { id: true },
                    });
                    const response = await app.inject({
                        method: "GET",
                        url: "/v1/account/encryption/currentness",
                        headers: { "x-test-user-id": account.id },
                    });
                    expect(response.statusCode, row.name).toBe(row.reason === "encryption_inconsistent" ? 400 : 200);
                    const body = response.json();
                    expect(body.recipientEnvelopeReadiness, row.name).toEqual({ status: "unavailable", reason: row.reason });
                    if (response.statusCode === 400) {
                        expect(body, row.name).toEqual({
                            error: "migration-required",
                            recipientEnvelopeReadiness: { status: "unavailable", reason: row.reason },
                        });
                    }
                    if (row.name === "complete E2EE") expect(body).toHaveProperty("accountScopedWriteV2At", null);
                    expect(body).not.toHaveProperty("binding");
                    expect(body).not.toHaveProperty("contentPublicKey");
                    expect(body).not.toHaveProperty("contentPublicKeySig");
                    await db.account.delete({ where: { id: account.id } });
                }
            },
        );
    });

    it("PATCH /v1/account/encryption returns 404 when account opt-out is disabled", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "0",
        });

        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: { mode: "plain" },
                });

                expect(res.statusCode).toBe(404);
                expect(res.json()).toEqual({ error: "not_found" });
            },
        );

        const stored = await db.account.findUnique({
            where: { id: account.id },
            select: { encryptionMode: true },
        });
        expect(stored?.encryptionMode).toBe("e2ee");
    });

    it("PATCH /v1/account/encryption updates the account mode when account opt-out is enabled", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
                encryptionModeUpdatedAt: new Date("2026-02-17T10:00:00.000Z"),
            },
            select: { id: true, seq: true },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: { mode: "plain" },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toMatchObject({ mode: "plain", updatedAt: expect.any(Number) });
            },
        );

        const stored = await db.account.findUnique({
            where: { id: account.id },
            select: {
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                seq: true,
            },
        });
        expect(stored?.encryptionMode).toBe("plain");
        expect(stored?.encryptionModeUpdatedAt?.getTime()).toBeGreaterThan(1771322400000);
        expect(stored?.seq).toBe(account.seq + 1);
        await expect(db.accountChange.findUnique({
            where: {
                accountId_kind_entityId: {
                    accountId: account.id,
                    kind: "account",
                    entityId: "self",
                },
            },
            select: { cursor: true },
        })).resolves.toEqual({ cursor: account.seq + 1 });
    });

    it("sends the subscribed socket the same key-free currentness as HTTP", async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' },
            select: { id: true },
        });
        const delivered: unknown[] = [];
        await publishAccountEncryptionCurrentnessToSocket(account.id, {
            connected: true,
            emit: (_event, payload) => { delivered.push(payload); },
        });
        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const current = await app.inject({ method: 'GET', url: '/v1/account/encryption/currentness',
                headers: { 'x-test-user-id': account.id } });
            expect(current.statusCode).toBe(200);
            expect(delivered).toHaveLength(1);
            const update = UpdateContainerSchema.parse(delivered[0]);
            expect(update.body).toMatchObject({ t: 'update-account', id: account.id,
                encryptionCurrentness: current.json() });
            expect(update.body).not.toHaveProperty('contentPublicKey');
        });
    });

    it("pushes committed encryption currentness to the exact Account user and machine channels", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        const delivered: Array<{ room: string | string[]; payload: unknown }> = [];
        // Socket.IO is the transport boundary; production routing and database writes remain real.
        eventRouter.setIo({ to: (room) => ({
            emit: (_event, payload) => { delivered.push({ room, payload }); },
            disconnectSockets: () => {},
        }) });
        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const mutation = await app.inject({
                method: "PATCH", url: "/v1/account/encryption",
                headers: { "content-type": "application/json", "x-test-user-id": account.id },
                payload: { mode: "plain" },
            });
            expect(mutation.statusCode, mutation.body).toBe(200);
            const current = await app.inject({
                method: "GET", url: "/v1/account/encryption/currentness",
                headers: { "x-test-user-id": account.id },
            });
            const updates = delivered.flatMap(({ room, payload }) => {
                const update = UpdateContainerSchema.parse(payload);
                return update.body.t === "update-account" && "encryptionCurrentness" in update.body
                    ? [{ room, body: update.body }]
                    : [];
            });
            expect(updates.map(({ room }) => room)).toEqual([
                `user-scoped:${account.id}`, `user-machines:${account.id}`,
            ]);
            for (const update of updates) {
                expect(update.body.id).toBe(account.id);
                expect(AccountEncryptionCurrentnessResponseSchema.parse(update.body.encryptionCurrentness))
                    .toEqual(current.json());
                expect(update.body).not.toHaveProperty("publicKey");
                expect(update.body).not.toHaveProperty("contentPublicKey");
                expect(update.body).not.toHaveProperty("contentPublicKeySig");
            }
        });
    });

    it("publishes repaired signing-bound content currentness only after successful commit", async () => {
        const binding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: { publicKey: binding.publicKey, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const delivered: unknown[] = [];
        eventRouter.setIo({ to: () => ({
            emit: (_event, payload) => { delivered.push(payload); },
            disconnectSockets: () => {},
        }) });
        const repair = async (rollback: boolean) => inTx(async (tx) => {
            const result = await admitAccountContentKey(tx, {
                accountId: account.id,
                contentPublicKey: binding.contentPublicKey,
                contentPublicKeySignature: binding.contentPublicKeySig,
            });
            expect(result.status).toBe("initialized");
            expect(delivered).toEqual([]);
            if (rollback) throw new Error("intentional test rollback");
        });
        await expect(repair(true)).rejects.toThrow("intentional test rollback");
        expect(delivered).toEqual([]);
        await repair(false);
        const updates = delivered.map((payload) => UpdateContainerSchema.parse(payload));
        expect(updates).toHaveLength(2);
        for (const update of updates) {
            expect(update.body.t).toBe("update-account");
            if (update.body.t !== "update-account") throw new Error("unexpected update");
            expect(AccountEncryptionCurrentnessResponseSchema.parse(update.body.encryptionCurrentness))
                // The repaired classical binding is current; without PQ enrollment the Account is not yet a recipient.
                .toMatchObject({ mode: "e2ee", recipientEnvelopeReadiness: { status: "unavailable", reason: "encryption_setup_required" } });
        }
    });

    it("PATCH /v1/account/encryption clears orphaned source-mode usage through the Connected Services owner", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        const snapshot = createUsageSnapshot({
            fetchedAt: Date.now(),
        });
        await writeProviderAccountUsageRecord({
            accountId: account.id,
            recordId: snapshot.recordId,
            recordKey: snapshot.recordKey,
            payloadMode: "sealed_account_scoped_v1",
            sealedPayload: {
                format: "account_scoped_v1",
                ciphertext: "sealed-orphan-usage",
            },
            status: "ok",
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
        });
        await expect(db.serviceAccountToken.count({
            where: { accountId: account.id },
        })).resolves.toBe(0);

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const response = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: { mode: "plain" },
                });

                expect(response.statusCode, response.body).toBe(200);
            },
        );

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { encryptionMode: true },
        })).resolves.toEqual({ encryptionMode: "plain" });
        await expect(db.providerAccountUsageRecord.count({
            where: { accountId: account.id },
        })).resolves.toBe(0);
    });

    it("PATCH /v1/account/encryption preserves the internal response for a missing account", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: { "content-type": "application/json", "x-test-user-id": "missing-account" },
                    payload: { mode: "plain" },
                });

                expect(res.statusCode).toBe(500);
                expect(res.json()).toEqual({ error: "internal" });
            },
        );
    });

    it("PATCH /v1/account/encryption refuses proofless e2ee before inspecting stored content-key material", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const binding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: {
                ...binding,
                contentPublicKeySig: new Uint8Array(
                    binding.contentPublicKeySig.byteLength,
                ),
                encryptionMode: "plain",
            },
            select: { id: true, updatedAt: true },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const response = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: { mode: "e2ee" },
                });

                expect(response.statusCode).toBe(400);
                expect(response.json()).toEqual({
                    error: "migration-required",
                });
            },
        );

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                encryptionMode: true,
                updatedAt: true,
            },
        })).resolves.toEqual({
            encryptionMode: "plain",
            updatedAt: account.updatedAt,
        });
    });

    it("PATCH /v1/account/encryption refuses plain-to-e2ee without a fresh possession proof", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const binding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: {
                ...binding,
                encryptionMode: "plain",
            },
            select: {
                id: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
            },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const response = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: { mode: "e2ee" },
                });

                expect(response.statusCode).toBe(400);
                expect(response.json()).toEqual({
                    error: "migration-required",
                });
            },
        );

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
            },
        })).resolves.toEqual({
            encryptionMode: "plain",
            encryptionModeUpdatedAt:
                account.encryptionModeUpdatedAt,
            updatedAt: account.updatedAt,
        });
    });

    it("PATCH /v1/account/encryption rejects mode flips that require migration", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
                encryptionModeUpdatedAt: new Date("2026-02-17T10:00:00.000Z"),
                settings: "cipher",
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: { mode: "plain" },
                });

                expect(res.statusCode).toBe(400);
                expect(res.json()).toEqual({ error: "migration-required" });
            },
        );

        const stored = await db.account.findUnique({
            where: { id: account.id },
            select: { encryptionMode: true, settings: true },
        });
        expect(stored?.encryptionMode).toBe("e2ee");
        expect(stored?.settings).toBe("cipher");
    });

    it.each([
        "machine",
        "todo",
        "artifact",
    ] as const)("PATCH /v1/account/encryption refuses a non-empty %s inventory before Account mutation", async (domain) => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const encryptionModeUpdatedAt =
            new Date("2026-02-17T10:00:00.000Z");
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
                encryptionModeUpdatedAt,
            },
            select: {
                id: true,
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
            },
        });
        if (domain === "machine") {
            await db.machine.create({
                data: {
                    id: "machine-account-encryption-migration-required",
                    accountId: account.id,
                    metadata: "machine-bytes-before",
                    metadataVersion: 7,
                    daemonState: "daemon-bytes-before",
                    daemonStateVersion: 8,
                    dataEncryptionKey: new Uint8Array([1, 2, 3]),
                },
            });
        } else if (domain === "todo") {
            await db.userKVStore.create({
                data: {
                    accountId: account.id,
                    key: "todo.index",
                    value: new Uint8Array([4, 5, 6]),
                    version: 9,
                },
            });
        } else {
            await db.artifact.create({
                data: {
                    id: "00000000-0000-4000-8000-000000000007",
                    accountId: account.id,
                    header: new Uint8Array([7, 8]),
                    headerVersion: 10,
                    body: new Uint8Array([9, 10]),
                    bodyVersion: 11,
                    dataEncryptionKey: new Uint8Array([11, 12]),
                },
            });
        }

        const domainBefore =
            domain === "machine"
                ? await db.machine.findUniqueOrThrow({
                    where: {
                        id:
                            "machine-account-encryption-migration-required",
                    },
                })
                : domain === "todo"
                    ? await db.userKVStore.findUniqueOrThrow({
                        where: {
                            accountId_key: {
                                accountId: account.id,
                                key: "todo.index",
                            },
                        },
                    })
                    : await db.artifact.findUniqueOrThrow({
                        where: {
                            id:
                                "00000000-0000-4000-8000-000000000007",
                        },
                    });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const response = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: { mode: "plain" },
                });

                expect(response.statusCode).toBe(400);
                expect(response.json()).toEqual({
                    error: "migration-required",
                });
            },
        );

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
            },
        })).resolves.toEqual({
            encryptionMode: account.encryptionMode,
            encryptionModeUpdatedAt: account.encryptionModeUpdatedAt,
            updatedAt: account.updatedAt,
        });
        const domainAfter =
            domain === "machine"
                ? await db.machine.findUniqueOrThrow({
                    where: {
                        id:
                            "machine-account-encryption-migration-required",
                    },
                })
                : domain === "todo"
                    ? await db.userKVStore.findUniqueOrThrow({
                        where: {
                            accountId_key: {
                                accountId: account.id,
                                key: "todo.index",
                            },
                        },
                    })
                    : await db.artifact.findUniqueOrThrow({
                        where: {
                            id:
                                "00000000-0000-4000-8000-000000000007",
                        },
                    });
        expect(domainAfter).toEqual(domainBefore);
    });

    it.each([
        {
            domain: "Authoring memory",
            populate: async (accountId: string) => {
                await db.userKVStore.create({ data: {
                    accountId, key: "@happier/account/authoring-memory/v1/lastUsedProfile",
                    value: new TextEncoder().encode(JSON.stringify({ t: "encrypted", c: sealAccountScopedBlobCiphertext({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        kind: "authoring_memory", material: { type: "legacy", secret: new Uint8Array(32).fill(31) },
                        payload: { key: "lastUsedProfile", value: "profile-a" },
                        randomBytes: (length) => new Uint8Array(length),
                    }) })),
                } });
            },
        },
        {
            domain: "Plugin Account KV",
            populate: async (accountId: string) => {
                await db.userKVStore.create({
                    data: {
                        accountId,
                        key:
                            `${PLUGIN_ACCOUNT_STORAGE_KEY_PREFIX}acme.patch-transition-blocker`,
                        value: new TextEncoder().encode(
                            "mode-bound-plugin-account-data",
                        ),
                    },
                });
            },
        },
        {
            domain: "Plugin Collection",
            populate: async (accountId: string) => {
                const pluginId = "acme.patch-transition-blocker";
                const collectionId = "private-items";
                const contract = await db.pluginCollectionContract.create({
                    data: {
                        pluginId,
                        collectionId,
                        schemaVersion: 1,
                        contractDigest: "a".repeat(43),
                        normalizedSchema: {},
                        indexes: [],
                        relations: [],
                        privacyProjection: {},
                    },
                    select: {
                        id: true,
                        contractDigest: true,
                    },
                });
                await db.pluginCollectionRow.create({
                    data: {
                        accountId,
                        pluginId,
                        collectionId,
                        rowId: "private-row",
                        schemaVersion: 1,
                        revision: 1,
                        contractId: contract.id,
                        contractDigest: contract.contractDigest,
                        contentEnvelope: {
                            t: "encrypted",
                            c: "mode-bound-plugin-collection",
                        },
                    },
                });
            },
        },
        {
            domain: "Plugin Declarative Settings",
            populate: async (accountId: string) => {
                await db.userKVStore.create({
                    data: {
                        accountId,
                        key:
                            `${PLUGIN_DECLARATIVE_SETTINGS_KEY_PREFIX}acme.patch-transition-blocker`,
                        value: new TextEncoder().encode(
                            "mode-bound-plugin-declarative-settings",
                        ),
                    },
                });
            },
        },
        {
            domain: "Account Settings History",
            populate: async (accountId: string) => {
                await db.accountSettingsSnapshot.create({
                    data: {
                        accountId,
                        version: 1,
                        settingsDbValue: "retained-settings-history",
                        encryptionMode: "e2ee",
                        contentKind: "encrypted",
                    },
                });
            },
        },
        {
            domain: "Review Comments",
            populate: async (accountId: string) => {
                await db.reviewComment.create({
                    data: {
                        id: "review-comment-patch-transition-blocker",
                        accountId,
                        projectId: "project-patch-transition-blocker",
                        threadId: "thread-patch-transition-blocker",
                        state: "open",
                        flagsJson: "{}",
                        anchorJson: JSON.stringify({
                            kind: "file",
                            filePath: "src/example.ts",
                        }),
                        anchorFilePath: "src/example.ts",
                        snapshotEnvelopeJson: JSON.stringify({
                            t: "encrypted",
                            c: "snapshot-source",
                        }),
                        bodyEnvelopeJson: JSON.stringify({
                            t: "encrypted",
                            c: "body-source",
                        }),
                        bodyVersion: 1,
                        authorJson: JSON.stringify({
                            kind: "user",
                            userId: "user-patch-transition-blocker",
                        }),
                        editsJson: "[]",
                        dispositionsJson: "{}",
                        transitionsJson: "[]",
                        serverRevision: 1,
                        createdAt: 1n,
                        updatedAt: 1n,
                    },
                });
            },
        },
        {
            domain: "Session Organization",
            populate: async (accountId: string) => {
                await db.sessionOrganizationFolder.create({
                    data: {
                        id: "folder-patch-transition-blocker",
                        accountId,
                        folderKey: "folder-patch-transition-blocker",
                        folderHash: "folder-patch-transition-blocker-hash",
                        displayDbValue: JSON.stringify({
                            t: "encrypted",
                            c: "folder-source",
                        }),
                    },
                });
            },
        },
        {
            domain: "Account Pets",
            populate: async (accountId: string) => {
                await db.accountPetPackage.create({
                    data: {
                        id: "pet-patch-transition-blocker",
                        accountId,
                        packageFormat: "codexAtlasV1",
                        contentMode: "plain",
                        manifest: { id: "pet-patch-transition-blocker" },
                        digest: "sha256:pet-patch-transition-blocker",
                        sizeBytes: 1,
                        origin: { kind: "manualImport" },
                    },
                });
            },
        },
        {
            domain: "Plugin Webhooks",
            populate: async (accountId: string) => {
                const route = await db.pluginWebhookRoute.create({
                    data: {
                        id: "route-patch-transition-blocker",
                        opaqueRouteId: "opaque-patch-transition-blocker",
                        verifierKind: "github_hmac_sha256_v1",
                        routingKind: "accountEndpoint",
                    },
                });
                const endpoint = await db.pluginWebhookEndpoint.create({
                    data: {
                        id: "endpoint-patch-transition-blocker",
                        accountId,
                        routeId: route.id,
                        routingKind: "accountEndpoint",
                    },
                });
                await db.pluginWebhookDelivery.create({
                    data: {
                        id: "delivery-patch-transition-blocker",
                        endpointId: endpoint.id,
                        accountId,
                        routeId: route.id,
                        deliveryIdentityDigest:
                            "a".repeat(64),
                        verifierKind: "github_hmac_sha256_v1",
                        targetMachineId: "machine-patch-transition-blocker",
                        targetMachineInstallationId:
                            "installation-patch-transition-blocker",
                        targetMaterializationId:
                            "materialization-patch-transition-blocker",
                        targetPluginId: "acme.github",
                        targetPluginVersion: "1.0.0",
                        endpointRevision: endpoint.revision,
                        endpointWebhookContributionId: "github-events",
                        endpointHandlerActionId: "handle-webhook",
                        endpointSourceInstanceId:
                            "source-patch-transition-blocker",
                        payloadKind: "plain",
                        payload: { t: "plain", v: { marker: "payload-bearing" } },
                        payloadBytes: 1n,
                        wireVersion: 1,
                        payloadVersion: 1,
                        state: "dead_letter",
                        nextAttemptAt: new Date("2026-08-10T00:00:00.000Z"),
                        metadataDeleteAt:
                            new Date("2026-11-10T00:00:00.000Z"),
                        receivedAt: new Date("2026-08-10T00:00:00.000Z"),
                    },
                });
            },
        },
    ])("PATCH /v1/account/encryption refuses non-empty $domain through the canonical transition owner", async ({
        populate,
    }) => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const encryptionModeUpdatedAt =
            new Date("2026-02-17T10:00:00.000Z");
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
                encryptionModeUpdatedAt,
            },
            select: {
                id: true,
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
                seq: true,
            },
        });
        await populate(account.id);

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const response = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: { mode: "plain" },
                });

                expect(response.statusCode).toBe(400);
                expect(response.json()).toEqual({
                    error: "migration-required",
                });
            },
        );

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
                seq: true,
            },
        })).resolves.toEqual({
            encryptionMode: account.encryptionMode,
            encryptionModeUpdatedAt: account.encryptionModeUpdatedAt,
            updatedAt: account.updatedAt,
            seq: account.seq,
        });
    });

    it("PATCH /v1/account/encryption preserves an empty Settings history row without treating it as content", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
                settings: null,
                settingsVersion: 0,
            },
            select: { id: true },
        });
        const history = await db.accountSettingsSnapshot.create({
            data: {
                accountId: account.id,
                version: 0,
                settingsDbValue: null,
                encryptionMode: "e2ee",
                contentKind: "empty",
            },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const response = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: { mode: "plain" },
                });

                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({
                    mode: "plain",
                });
            },
        );

        await expect(db.accountSettingsSnapshot.findUniqueOrThrow({
            where: { id: history.id },
        })).resolves.toEqual(history);
    });

    it("PATCH /v1/account/encryption preserves an unexpected Review Comment storage failure", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: {
                id: true,
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
                seq: true,
            },
        });
        const failure = installReviewCommentInventoryFailure();

        try {
            await withAuthenticatedTestApp(
                (app) => accountRoutes(app as any),
                async (app) => {
                    const response = await app.inject({
                        method: "PATCH",
                        url: "/v1/account/encryption",
                        headers: {
                            "content-type": "application/json",
                            "x-test-user-id": account.id,
                        },
                        payload: { mode: "plain" },
                    });

                    expect(response.statusCode).toBe(500);
                    expect(response.json()).toEqual({ error: "internal" });
                },
            );
        } finally {
            failure.restore();
        }

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
                seq: true,
            },
        })).resolves.toEqual({
            encryptionMode: account.encryptionMode,
            encryptionModeUpdatedAt: account.encryptionModeUpdatedAt,
            updatedAt: account.updatedAt,
            seq: account.seq,
        });
    });

    it("PATCH /v1/account/encryption refuses an archived owner-metadata Session with zero Account mutation", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const encryptionModeUpdatedAt = new Date("2026-02-17T10:00:00.000Z");
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
                encryptionModeUpdatedAt,
            },
            select: { id: true, updatedAt: true },
        });
        await db.session.create({
            data: {
                accountId: account.id,
                tag: "archived-owner-metadata",
                metadata: "legacy-session-metadata",
                metadataLayoutVersion: 1,
                ownerMetadata: "owner-only-ciphertext",
                archivedAt: new Date("2026-02-18T10:00:00.000Z"),
            },
        });

        await withAuthenticatedTestApp(
            (app) => accountRoutes(app as any),
            async (app) => {
                const response = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                    },
                    payload: { mode: "plain" },
                });

                expect(response.statusCode).toBe(400);
                expect(response.json()).toEqual({
                    error: "metadata_privacy_upgrade_required",
                });
            },
        );

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: {
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
            },
        })).resolves.toEqual({
            encryptionMode: "e2ee",
            encryptionModeUpdatedAt,
            updatedAt: account.updatedAt,
        });
    });

    it("serializes a mode PATCH against a first V2 credential write", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            (app) => {
                accountRoutes(app as any);
                registerConnectedServiceCredentialRoutesV2(app as any, { credentialMaxLen: 1024 });
            },
            async (app) => {
                const barrier = installEmptyCredentialCountBarrier(account.id);
                try {
                    const modePatch = app.inject({
                        method: "PATCH",
                        url: "/v1/account/encryption",
                        headers: { "content-type": "application/json", "x-test-user-id": account.id },
                        payload: { mode: "plain" },
                    });
                    await barrier.countObserved;

                    const credentialWritePromise = app.inject({
                        method: "POST",
                        url: "/v2/connect/openai-codex/profiles/work/credential",
                        headers: { "content-type": "application/json", "x-test-user-id": account.id },
                        payload: {
                            sealed: { format: "account_scoped_v1", ciphertext: "c2VhbGVk" },
                            metadata: { kind: "oauth", providerEmail: "race@example.com" },
                        },
                    });
                    await Promise.race([
                        credentialWritePromise.then(() => undefined),
                        new Promise<void>((resolve) => setTimeout(resolve, 1_000)),
                    ]);

                    barrier.release();
                    const [credentialWrite, modeResult] = await Promise.all([credentialWritePromise, modePatch]);
                    expect([credentialWrite.statusCode, modeResult.statusCode].sort()).toEqual([200, 400]);
                    if (credentialWrite.statusCode === 400) {
                        expect(credentialWrite.json()).toEqual({ error: "connect_credential_invalid" });
                    } else {
                        expect(modeResult.json()).toEqual({ error: "migration-required" });
                    }
                } finally {
                    barrier.restore();
                }
            },
        );

        const storedAccount = await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { encryptionMode: true },
        });
        const storedCredential = await db.serviceAccountToken.findUnique({
            where: {
                accountId_vendor_profileId: {
                    accountId: account.id,
                    vendor: "openai-codex",
                    profileId: "work",
                },
            },
            select: { metadata: true },
        });
        if (storedAccount.encryptionMode === "plain") {
            expect(storedCredential).toBeNull();
        } else {
            expect(storedCredential?.metadata).toMatchObject({ v: 2, format: "account_scoped_v1" });
        }
    });

    it("keeps a concurrent plain automation create valid when the proofless e2ee PATCH is refused", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const contentBinding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: {
                ...contentBinding,
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const automationInput = {
            automationId: "plain-snapshot-race",
            name: "Plain snapshot race",
            enabled: false,
            executionRecipe: {
                v: 2,
                templateVersion: 1,
                workflow: {
                    t: "plain",
                    v: {
                        workspace: { directory: "/repo" },
                        executionTarget: { kind: "session" },
                        inlineDefinition: {
                            version: 1,
                            inputs: [],
                            defaults: {
                                agentTarget: {
                                    kind: "agent",
                                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                                },
                            },
                            blocks: [{
                                kind: "step",
                                id: "work",
                                document: { text: "must not survive an e2ee flip", references: [], attachments: [] },
                                input: [],
                                result: { kind: "text" },
                            }],
                        },
                    },
                },
                triggerEvidence: null,
            },
            triggers: [],
            assignments: [],
        } satisfies AutomationDefinitionCreateRequest;

        await withAuthenticatedTestApp(
            (app) => {
                accountRoutes(app as any);
                registerAutomationV3Routes(app);
            },
            async (app) => {
                const barrier = installAccountModeReadBarrier(account.id);
                try {
                    const automationCreate = app.inject({
                        method: "POST",
                        url: "/v3/automations",
                        headers: { "content-type": "application/json", "x-test-user-id": account.id },
                        payload: automationInput,
                    });
                    await barrier.modeObserved;

                    const modePatch = await app.inject({
                        method: "PATCH",
                        url: "/v1/account/encryption",
                        headers: { "content-type": "application/json", "x-test-user-id": account.id },
                        payload: { mode: "e2ee" },
                    });
                    expect(modePatch.statusCode).toBe(400);
                    expect(modePatch.json()).toEqual({
                        error: "migration-required",
                    });

                    barrier.release();
                    const automationResult = await automationCreate;
                    expect(automationResult.statusCode).toBe(200);
                } finally {
                    barrier.restore();
                }
            },
        );

        await expect(db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { encryptionMode: true },
        })).resolves.toEqual({ encryptionMode: "plain" });
        await expect(db.automation.count({ where: { accountId: account.id } })).resolves.toBe(1);
    });

    it("rejects a mode PATCH after a first V3 credential write wins", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "none",
        });

        const account = await db.account.create({
            data: { publicKey: "pk-account-encryption-v3-winner", encryptionMode: "plain" },
            select: { id: true },
        });
        const now = Date.now();

        await withAuthenticatedTestApp(
            (app) => {
                accountRoutes(app as any);
                registerConnectedServiceCredentialRoutesV3(app as any);
            },
            async (app) => {
                const credentialWrite = await app.inject({
                    method: "POST",
                    url: "/v3/connect/openai-codex/profiles/work/credential",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        expectedCredentialRevision: null,
                        content: {
                            t: "plain",
                            v: {
                                v: 1,
                                serviceId: "openai-codex",
                                profileId: "work",
                                kind: "token",
                                createdAt: now,
                                updatedAt: now,
                                expiresAt: null,
                                oauth: null,
                                token: {
                                    token: "plain-token",
                                    providerAccountId: null,
                                    providerEmail: "v3-race@example.com",
                                    raw: null,
                                },
                            },
                        },
                    },
                });
                expect(
                    credentialWrite.statusCode,
                    credentialWrite.body,
                ).toBe(200);
                const credentialRead = await app.inject({
                    method: "GET",
                    url: "/v3/connect/openai-codex/profiles/work/credential",
                    headers: { "x-test-user-id": account.id },
                });
                expect(
                    credentialRead.statusCode,
                    credentialRead.body,
                ).toBe(200);
                expect(credentialRead.json()).toMatchObject({
                    content: {
                        t: "plain",
                        v: {
                            serviceId: "openai-codex",
                            profileId: "work",
                            kind: "token",
                        },
                    },
                });

                const modePatch = await app.inject({
                    method: "PATCH",
                    url: "/v1/account/encryption",
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: { mode: "e2ee" },
                });
                expect(modePatch.statusCode).toBe(400);
                expect(modePatch.json()).toEqual({ error: "migration-required" });
            },
        );

        const storedAccount = await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { encryptionMode: true },
        });
        const storedCredential = await db.serviceAccountToken.findUniqueOrThrow({
            where: {
                accountId_vendor_profileId: {
                    accountId: account.id,
                    vendor: "openai-codex",
                    profileId: "work",
                },
            },
            select: { metadata: true },
        });
        expect(storedAccount.encryptionMode).toBe("plain");
        expect(storedCredential.metadata).toMatchObject({
            v: 4,
            storage: "stored_envelope_v1",
        });
    });
});
