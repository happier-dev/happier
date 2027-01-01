import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import {
    computeAccountEncryptionMigrateKeyFingerprintV1,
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
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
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
import { endAccountSignIn } from "@/app/auth/endAccountSignIn";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import type { AccountPqEnrollmentMutationRequestV1 } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import {
    createUsageSnapshot,
} from "../connect/providerAccountUsageTestkit";
import {
    writeProviderAccountUsageRecord,
} from "../connect/providerAccountUsage/recordStorage";
import { accountRoutes } from "./accountRoutes";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";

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
        harness.resetEnv();
    });

    afterEach(async () => {
        eventRouter.clearIo();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.userKVStore.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.providerAccountUsageRecord.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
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

    it.each(["empty", "keyless-offline-machine", "stopped-cloud-machine", "signed-out-computer", "signed-out-beside-offline-reader"] as const)(
        "admits the Account binding once and returns the retained Plain proof for reader set %s",
        async readerSet => {
            const incumbent = tweetnacl.sign.keyPair();
            const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair().publicKey);
            const publicKey = Buffer.from(incumbent.publicKey).toString("hex");
            const account = await db.account.create({ data: {
                publicKey, encryptionMode: "e2ee", contentPublicKey,
                contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: incumbent.secretKey, contentPublicKey }),
            } });
            const offline = readerSet === "keyless-offline-machine" || readerSet === "signed-out-beside-offline-reader"
                ? { id: `offline-${account.id}`, publicKey: readerSet === "keyless-offline-machine" ? null : tweetnacl.sign.keyPair().publicKey }
                : null;
            const expectedCohort = offline?.publicKey
                ? [computeAccountPqEnrollmentPredecessorInstallationId(offline.id, offline.publicKey)] : [];
            if (readerSet === "signed-out-computer" || readerSet === "signed-out-beside-offline-reader") {
                // Signing a computer out clears its binding, which must not make it look like one from before the upgrade.
                const signIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: "terminal" } });
                await db.machine.create({ data: { id: `signed-out-${account.id}`, accountId: account.id, signInId: signIn.id,
                    metadata: "opaque-metadata", active: false } });
                expect(await endAccountSignIn(account.id, async () => signIn.id)).toBe(true);
            }
            if (offline) {
                await db.machine.create({ data: {
                    id: offline.id,
                    accountId: account.id,
                    metadata: "opaque-predecessor-metadata",
                    active: false,
                    installationKeyIsPredecessor: true,
                    ...(offline.publicKey ? { installationId: `installation-${offline.id}`, installationPublicKey: new Uint8Array(offline.publicKey) } : {}),
                } });
            }
            if (readerSet === "stopped-cloud-machine") {
                // A stopped Cloud Machine is never a predecessor and never holds up the Account's switch.
                await db.machine.create({ data: {
                    id: `cloud-${account.id}`, accountId: account.id, metadata: "opaque-predecessor-metadata", active: false,
                    installationKeyIsPredecessor: true, installationId: `cloud-installation-${account.id}`,
                    installationPublicKey: new Uint8Array(installationKeyPairFixture().ed25519PublicKey),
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
                    ed25519Pk: encodeBase64(incumbent.publicKey, "base64url"), predecessorInstallations: expectedCohort });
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
                expect(switched).toEqual(offline?.publicKey ? null : expect.any(Date));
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
                    signingKeyEnrollmentRequired: true,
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

    it("rejects a mode PATCH and preserves Account mode and Cloud sign-in consent", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "none",
        });
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true, encryptionMode: true, encryptionModeUpdatedAt: true },
        });
        const resourceId = "cloud-consent-fixture";
        const copy = await db.savedSecretResource.create({
            data: {
                id: resourceId,
                ownerAccountId: account.id,
                displayName: "Cloud sign-in",
                kind: "token",
                encryptionMode: "plain",
                storedContent: encodeSensitiveContentForAtRestStorage({
                    contentMode: "plain",
                    keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
                    content: {
                        t: "plain",
                        v: {
                            v: 3,
                            name: "Cloud sign-in",
                            kind: "token",
                            source: {
                                kind: "qualified-connected-account",
                                ref: { service: { pluginId: "happier.agent.cursor", localId: "cursor-account" }, accountId: "cloud-fixture" },
                            },
                            hostedWorkerConsents: [{ service: "always_on", purpose: "cloud_session" }],
                            cloudSessionCredential: { credentialRevision: "csr_test_cloud_key_revision", values: { apiKey: "fixture-value" } },
                        },
                    },
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                }),
            },
        });

        await withAuthenticatedTestApp(accountRoutes, async (app) => {
            const response = await app.inject({
                method: "PATCH",
                url: "/v1/account/encryption",
                headers: { "x-test-user-id": account.id },
                payload: { mode: "plain" },
            });
            expect(response.statusCode).toBe(400);
        });

        expect(await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { id: true, encryptionMode: true, encryptionModeUpdatedAt: true },
        })).toEqual(account);
        expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toEqual(copy);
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
            const headers = { "x-test-user-id": account.id };
            const snapshot = await app.inject({ method: "GET", url: "/v1/account/encryption/currentness", headers });
            expect(snapshot.statusCode, snapshot.body).toBe(200);
            const currentness = AccountEncryptionCurrentnessResponseSchema.parse(snapshot.json());
            const mutation = await app.inject({
                method: "POST", url: "/v1/account/encryption/migrate", headers,
                payload: {
                    toMode: "plain",
                    expectedAccountVersion: currentness.version,
                    expectedSigningKeyFingerprint: currentness.signingKeyFingerprint,
                    expectedContentKeyFingerprint: currentness.contentKeyFingerprint,
                    expectedSettingsVersion: currentness.settingsVersion,
                    settingsContent: null,
                    connectedServices: { action: "assert_empty" },
                    automations: { action: "assert_empty" },
                    machines: { action: "assert_empty" },
                    todos: { action: "assert_empty" },
                    artifacts: { action: "assert_empty" },
                    sessions: { action: "assert_empty" },
                    reviewComments: { action: "assert_empty" },
                    sessionOrganization: { action: "assert_empty" },
                    pets: { action: "assert_empty" },
                },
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

    it("wakes waiting devices when a Plain Account first saves its encryption-off confirmation", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const delivered: Array<{ room: string | string[]; payload: unknown }> = [];
        eventRouter.setIo({ to: room => ({
            emit: (_event, payload) => { delivered.push({ room, payload }); },
            disconnectSockets: () => {},
        }) });
        await withAuthenticatedTestApp((app) => accountRoutes(app), async (app) => {
            const url = "/v1/account/encryption/currentness";
            const headers = { "x-test-user-id": account.id };
            const initial = await app.inject({ method: "GET", url, headers });
            expect(initial.statusCode, initial.body).toBe(200);
            const { version } = AccountEncryptionCurrentnessResponseSchema.parse(initial.json());
            const encryptionOffStatement = "retained-encryption-off-confirmation";
            const save = await app.inject({ method: "PUT", url, headers, payload: { encryptionOffStatement } });
            expect(save.statusCode, save.body).toBe(204);

            const current = await app.inject({ method: "GET", url, headers });
            expect(current.statusCode, current.body).toBe(200);
            expect(current.json()).toMatchObject({ encryptionOffStatement });
            const wakes = delivered.flatMap(({ room, payload }) => {
                const { body } = UpdateContainerSchema.parse(payload);
                return body.t === "update-account" && body.encryptionCurrentness
                    ? [{ room, currentness: body.encryptionCurrentness }]
                    : [];
            });
            expect(wakes.map(wake => wake.room)).toEqual([
                `user-scoped:${account.id}`, `user-machines:${account.id}`,
            ]);
            for (const { currentness } of wakes) {
                expect(currentness.mode).toBe("plain");
                expect(currentness.version).toBeGreaterThan(version);
                expect(currentness.version).toBe(current.json().version);
            }

            delivered.length = 0;
            const repeat = await app.inject({ method: "PUT", url, headers, payload: { encryptionOffStatement } });
            expect(repeat.statusCode, repeat.body).toBe(204);
            expect(delivered).toEqual([]);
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

    it("clears orphaned source-mode usage during Account conversion", async () => {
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
                const headers = { "x-test-user-id": account.id };
                const snapshotResponse = await app.inject({ method: "GET", url: "/v1/account/encryption/currentness", headers });
                expect(snapshotResponse.statusCode, snapshotResponse.body).toBe(200);
                const currentness = AccountEncryptionCurrentnessResponseSchema.parse(snapshotResponse.json());
                const response = await app.inject({
                    method: "POST", url: "/v1/account/encryption/migrate", headers,
                    payload: {
                        toMode: "plain",
                        expectedAccountVersion: currentness.version,
                        expectedSigningKeyFingerprint: currentness.signingKeyFingerprint,
                        expectedContentKeyFingerprint: currentness.contentKeyFingerprint,
                        expectedSettingsVersion: currentness.settingsVersion,
                        settingsContent: null,
                        connectedServices: { action: "clear" },
                        automations: { action: "assert_empty" },
                        machines: { action: "assert_empty" },
                        todos: { action: "assert_empty" },
                        artifacts: { action: "assert_empty" },
                        sessions: { action: "assert_empty" },
                        reviewComments: { action: "assert_empty" },
                        sessionOrganization: { action: "assert_empty" },
                        pets: { action: "assert_empty" },
                    },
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
});
