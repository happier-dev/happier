import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createScopedWorkProofsV1 } from '@happier-dev/protocol/crypto/accountKeyProofCreationV1';
import { sessionConnectedAccountPickProofRequestV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { randomBytes } from "node:crypto";
import { endSignInWithoutFullMachineAccess } from '@/app/machines/machineAccessCustody';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import {
    computeSessionSecretGrantRequestDigestV1,
    openMachineSessionSecretGrantV1,
    RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER,
    sealMachineSessionSecretGrantV1,
    SessionLentAccountsResponseV1Schema,
    SessionSecretGrantResultV1Schema,
    type SessionSecretGrantMachineBodyV1,
    type SessionSecretGrantRequestV1,
} from "@happier-dev/protocol/deployments/machineSessionSecretGrantV1";
import { AUTHORITY_CEILING_HEADER_V1 } from "@happier-dev/protocol/actions/invocationAuthority";
import { AUTH_TOKEN_KIND_AUTHORITIES } from "@happier-dev/protocol/auth/authToken";
import type { MachineSessionSecretGrantV1 } from "@happier-dev/protocol/deployments/machineSecretGrantV1";
import { deriveAccountMlDsa65PublicKey } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { signMachineInstallationBindingV1 } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";

import { createSavedSecretResourceInTx, updateSavedSecretResourceInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { clearQualifiedConnectedAccountsForAccountInTx, deleteQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredential, mutateQualifiedConnectedServiceCredentialHealth, readQualifiedConnectedAccountSourceIdentitiesInTx } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { sessionRoutes } from "@/app/api/routes/session/sessionRoutes";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { getMachineInstallationSocketRoom } from "@/app/api/socketRooms";
import { machineSecretGrantStorageKey } from "@/app/deployments/environmentSecretGrantRepository";
import { endAccountSignIn } from '@/app/auth/endAccountSignIn';
import { captureMachineAccessImpactsInTx, applyMachineAccessImpactsInTx } from '@/app/machines/machineAccessEffects';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { deriveRestrictedSpawnSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { registerExternalActionRoutes } from "@/app/api/routes/actions/registerExternalActionRoutes";
import { currentAccountStoredContentCompatibilityHeaders } from "@/app/api/testkit/accountStoredContentCompatibility";
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { ensureOtherComputerSignInInTx, revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { removeMachineAccessGrantInTx, setMachineAccessGrantInTx } from "@/app/machines/machineAccess";
import { revokeMachineInTx } from "@/app/machines/machineMutations";
import { setAccountStatusInTx } from "@/app/home/governance/accountLifecycle";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { enqueuePendingMessage, listPendingMessages } from "@/app/session/pending/pendingMessageService";
import { eventRouter } from "@/app/events/eventRouter";
import { mutateProjectAccountRows } from "@/app/projects/projectAccountRowService";
import { transitionSessionArchiveStateInTx } from "@/app/session/archive/transitionSessionArchiveStateInTx";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { encodeSessionTeamCredentialSlotKeyV1, type SessionTeamCredentialSlotV1 } from "@happier-dev/protocol/teams";
import { readCurrentTeamCredentialRecipientMaterialInTx } from "@/app/teams/credentials/recipientMaterial";
import { createTeamDirectActionMaterialFixture } from "@/app/teams/credentials/directActionMaterial.testkit";
import { setEligibleMachineAccessGrantInTx } from "@/testkit/machineAccessGrant.testkit";

import {
    accessSessionSecretGrantsInTx,
    deleteLeftMachineSessionSecretGrantsInTx,
    readSessionLentAccountsInTx,
    readSessionProjectSelectionInTx,
} from "./sessionSecretGrants";


describe("Session-scoped Machine secret grants (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-secret-grants-", initAuth: true, initEncrypt: true,
            env: { HAPPIER_SQL_TELEMETRY: "1", HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1" },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.machineSecretGrant.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function fixture(shared = false, machineId = "machine-r", resourceId = "resource-1") {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
        const custodian = shared
            ? await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } }) : account;
        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: machineId, accountId: custodian.id,
            metadata: encodePlainMachineStoredContent({ host: "machine-r", platform: "linux", happyCliVersion: "test",
                homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
            installationId: "installation-r", installationMlDsa65PublicKey: Buffer.from(keys.publicKey) } });
        const resource = await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: account.id, resourceId, displayName: "Token", kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Token", kind: "token", value: "selected-session-test-value" } },
        }));
        expect(resource).toEqual({ ok: true, value: { resourceId, revision: 1 } });
        const sessionFor = (tag: string) => db.session.create({
            data: { accountId: account.id, tag, encryptionMode: "plain", metadata: "{}" }, select: { id: true } });
        const [sessionA, sessionB] = [await sessionFor("session-a"), await sessionFor("session-b")];
        const target = (sessionId: string) => ({ sessionId, machineId: machine.id, installationId: "installation-r" });
        const admit = (sessionId: string) => db.accessKey.create({ data: {
            accountId: account.id, machineId: machine.id, sessionId, data: "session-machine-binding",
        } });
        await Promise.all([admit(sessionA.id), admit(sessionB.id)]);
        const savedSecretGrant = (sessionId: string): MachineSessionSecretGrantV1 => ({ v: 1, kind: "session",
            ...target(sessionId), credential: { kind: "savedSecret", resourceId, resourceRevision: 1 },
            sealedContent: `sealed-secret-${sessionId}` });
        const connectedGrant = (sessionId: string, sealedContent = `sealed-oauth-${sessionId}`): MachineSessionSecretGrantV1 => ({
            v: 1, kind: "session", ...target(sessionId), sealedContent,
            credential: { kind: "connectedService", service: { pluginId: "example.oauth", localId: "mail" }, accountId: "acct-1" } });
        const signed = <T extends SessionSecretGrantMachineBodyV1>(body: T) => ({ ...body, proof: signMachineInstallationProof({
            payload: { version: 1, accountId: custodian.id, machineId: machine.id, installationId: "installation-r",
                sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } },
            privateKey: keys.secretKey }) });
        const access = (request: Parameters<typeof accessSessionSecretGrantsInTx>[2]) =>
            inTx(tx => accessSessionSecretGrantsInTx(tx, { accountId: account.id, presentUserIssuer: false,
                ...(shared ? { installedReaderAccountId: custodian.id } : {}) }, request));
        const connectAccount = async (connectedAccountId = "acct-1", mode: "plain" | "e2ee" = "plain") => expect((await mutateQualifiedConnectedServiceCredential({ accountId: account.id,
            ref: connectedGrant(sessionA.id).credential.kind === "connectedService"
                ? { service: { pluginId: "example.oauth", localId: "mail" }, accountId: connectedAccountId } : never(),
            expectedCredentialRevision: null, authenticationModeId: "token",
            content: mode === "e2ee" ? { t: "encrypted", c: "opaque-connected-credential" } : { t: "plain", v: { token: "member-token" } },
            metadata: { displayName: "Mail", scopes: [], providerIdentity: { accountId: "provider-member" } } })).status).toBe("written");
        return { account, custodian, machine, sessionA, sessionB, target, savedSecretGrant, connectedGrant, signed, access, connectAccount };
    }

    function never(): never {
        throw new Error("unreachable");
    }

    async function shareMachine(f: Awaited<ReturnType<typeof fixture>>, accessClass: "full" | "restricted", publishRestriction = false) {
        for (const [fromUserId, toUserId] of [[f.custodian.id, f.account.id], [f.account.id, f.custodian.id]]) {
            await db.userRelationship.upsert({ where: { fromUserId_toUserId: { fromUserId, toUserId } },
                create: { fromUserId, toUserId, status: "friend" }, update: {} });
        }
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: f.custodian.id, machineId: f.machine.id,
            principal: { kind: "account", accountId: f.account.id }, level: "view", accessClass: "full",
        }))).toMatchObject({ kind: "saved" });
        // The fixture supplies the grant row; exercise the same before/after owner as the access route.
        if (accessClass === "restricted" && publishRestriction) await inTx(async tx => {
            const impacts = await captureMachineAccessImpactsInTx(tx, { machineIds: [f.machine.id], accountIds: [f.account.id] });
            await tx.machineGrant.updateMany({ where: { machineId: f.machine.id, accountId: f.account.id }, data: { accessClass } });
            await applyMachineAccessImpactsInTx(tx, { impacts: impacts.values() });
        });
        else if (accessClass === "restricted") await db.machineGrant.updateMany({
            where: { machineId: f.machine.id, accountId: f.account.id }, data: { accessClass },
        });
    }

    async function addOwnMachine(f: Awaited<ReturnType<typeof fixture>>, machineId: string) {
        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: machineId, accountId: f.account.id,
            metadata: encodePlainMachineStoredContent({ host: machineId, platform: "linux", happyCliVersion: "test",
                homeDir: "/home/own", happyHomeDir: "/home/own/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1, installationId: `${machineId}-installation`, installationMlDsa65PublicKey: Buffer.from(keys.publicKey) } });
        await db.accessKey.create({ data: { accountId: f.account.id, machineId: machine.id, sessionId: f.sessionA.id,
            data: "own-session-machine-binding" } });
        return machine;
    }

    async function addForeignMachine(f: Awaited<ReturnType<typeof fixture>>, machineId: string) {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const keys = installationKeyPairFixture();
        const xwing = await createXWingDraft11Recipient(randomBytes(32));
        const machine = await db.machine.create({ data: { id: machineId, accountId: custodian.id,
            metadata: encodePlainMachineStoredContent({ host: machineId, platform: "linux", happyCliVersion: "test",
                homeDir: "/home/foreign", happyHomeDir: "/home/foreign/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1, installationId: `${machineId}-installation`, installationMlDsa65PublicKey: Buffer.from(keys.publicKey),
            installationXWingPublicKey: Buffer.from(xwing.publicKey) } });
        await db.userRelationship.createMany({ data: [
            { fromUserId: custodian.id, toUserId: f.account.id, status: "friend" },
            { fromUserId: f.account.id, toUserId: custodian.id, status: "friend" },
        ] });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: "account", accountId: f.account.id }, level: "view", accessClass: "full",
        }))).toMatchObject({ kind: "saved" });
        await db.accessKey.create({ data: { accountId: f.account.id, machineId: machine.id, sessionId: f.sessionA.id,
            data: "foreign-session-machine-binding" } });
        return { machine, custodian };
    }

    async function pairInstallation(f: Awaited<ReturnType<typeof fixture>>, installationXWingSeed: Uint8Array = randomBytes(32)) {
        const installationXWingPublicKey = (await createXWingDraft11Recipient(installationXWingSeed)).publicKey;
        const homeId = await getOrCreateServerIdentityId();
        const recoverySecret = randomBytes(32);
        const accountMlDsa65Pk = Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)))
            .toString("base64url");
        const installationBinding = await signMachineInstallationBindingV1({
            payload: { v: 1, homeId, accountId: f.custodian.id, machineId: f.machine.id, installationId: "installation-r",
                installationMlDsa65Pk: Buffer.from(f.machine.installationMlDsa65PublicKey!).toString("base64url"),
                installationXWingPk: Buffer.from(installationXWingPublicKey).toString("base64url") },
            recoverySecret, accountMlDsa65Pk, randomBytes,
        });
        await db.machine.update({ where: { id: f.machine.id }, data: {
            installationBinding, installationXWingPublicKey: Buffer.from(installationXWingPublicKey) } });
        return { homeId, accountId: f.account.id };
    }

    async function seedGrant(grant: MachineSessionSecretGrantV1) {
        const savedSecret = grant.credential.kind === "savedSecret" ? grant.credential : null;
        const service = grant.credential.kind === "connectedService" ? grant.credential : null;
        await db.machineSecretGrant.create({ data: {
            subjectKey: machineSecretGrantStorageKey(grant), kind: "session", sessionId: grant.sessionId,
            machineId: grant.machineId, installationId: grant.installationId, contentEnvelope: grant.sealedContent,
            resourceId: savedSecret?.resourceId, resourceRevision: savedSecret?.resourceRevision,
            providerPluginId: service?.service.pluginId, providerLocalId: service?.service.localId,
            connectedAccountId: service?.accountId,
        } });
    }

    it.each(["owned", "shared"] as const)("issues a selected resource to the admitted %s Restricted installation", async (placement) => {
        const f = await fixture(placement === "shared");
        const target = f.target(f.sessionA.id);
        const installationXWingSeed = randomBytes(32);
        const installationXWingPublicKey = (await createXWingDraft11Recipient(installationXWingSeed)).publicKey;
        const issuer = await pairInstallation(f, installationXWingSeed);
        await db.machine.update({ where: { id: target.machineId }, data: { accessClass: "restricted" } });
        if (placement === "shared") {
            await db.userRelationship.createMany({ data: [
                { fromUserId: f.custodian.id, toUserId: f.account.id, status: "friend" },
                { fromUserId: f.account.id, toUserId: f.custodian.id, status: "friend" },
            ] });
            expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: f.custodian.id, machineId: target.machineId,
                principal: { kind: "account", accountId: f.account.id }, level: "view",
            }))).toMatchObject({ kind: "saved", readiness: "ready" });
        }
        const sealSavedSecret = (resourceRevision: number) => sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer, installationXWingPublicKey, randomBytes,
            subject: { v: 1, kind: "session", ...target,
                credential: { kind: "savedSecret", resourceId: "resource-1", resourceRevision } },
            content: { kind: "savedSecret", value: "selected-session-test-value" },
        });
        const grant = await sealSavedSecret(1);
        const presentUser = await auth.createToken(f.account.id, undefined, { kind: "account", authority: "present_user", signIn: "new" });
        const automation = await auth.createToken(f.account.id, undefined, { kind: "terminal", authority: "account_automation", signIn: "new" });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const send = (payload: SessionSecretGrantRequestV1, token = presentUser) => app.inject({
                method: "POST", url: `/v1/sessions/${payload.sessionId}/machine-secret-grants`,
                headers: { authorization: `Bearer ${token}` }, payload,
            });
            const issue: SessionSecretGrantRequestV1 = { operation: "set", ...target, grants: [grant] };
            const { result: issued, summary } = await captureSqlTelemetry(() => send(issue));
            if (!summary) throw new Error("Expected SQL telemetry for Session resource publication");
            console.info("Session start resource publication SQL", { placement, requests: 1, statements: summary.sqlCount });
            expect(issued.statusCode, issued.body).toBe(200);
            expect(SessionSecretGrantResultV1Schema.parse(issued.json())).toEqual({ ok: true, grants: [grant] });
            expect((await send(issue, automation)).statusCode).toBe(403);
            expect((await send({ ...issue, grants: [await sealSavedSecret(2)] })).statusCode).toBe(400);
            if (placement === "shared") {
                // A sign-in goes to another person's Machine only with the signed start that names it.
                await f.connectAccount();
                const connected = await sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer, installationXWingPublicKey, randomBytes,
                    subject: { v: 1, kind: "session", ...target, credential: f.connectedGrant(target.sessionId).credential },
                    content: { kind: "connectedService", authenticationModeId: "token", credentialRevision: `csr_${"a".repeat(22)}`,
                        payload: { v: 1, values: { token: "member-token" } } } });
                const refused = await send({ ...issue, grants: [connected] });
                expect(refused.json()).toEqual({ ok: false, error: "grant_invalid" });
                expect(await db.machineSecretGrant.count({ where: { ...target, connectedAccountId: { not: null } } })).toBe(0);
                expect((await send(f.signed({ operation: "read", ...target }))).statusCode).toBe(403);
                await db.machineGrant.deleteMany({ where: { machineId: target.machineId, accountId: f.account.id } });
                expect((await send(issue)).statusCode).toBe(403);
                return;
            }
            const read = await send(f.signed({ operation: "read", ...target }));
            expect(read.statusCode, read.body).toBe(200);
            const decoded = SessionSecretGrantResultV1Schema.parse(read.json());
            expect(decoded).toEqual({ ok: true, grants: [grant] });
            if (!decoded.ok || !decoded.grants[0]) throw new Error("Expected the admitted Session grant");
            expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...target, grant: decoded.grants[0], installationXWingSeed }))
                .toEqual({ kind: "savedSecret", value: "selected-session-test-value" });
            const other = await send(f.signed({ operation: "read", ...f.target(f.sessionB.id) }));
            expect(other.json()).toEqual({ ok: true, grants: [] });
        }, { authentication: "real" });
    });

    it("gives another person's Machine the sign-ins picked for its Session, with Restricted access too", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        const target = f.target(f.sessionA.id);
        const saved = f.savedSecretGrant(f.sessionA.id);
        const connected = f.connectedGrant(f.sessionA.id);
        await seedGrant(saved);
        await seedGrant(connected);
        const read = (sessionId = target.sessionId) => f.access(f.signed({ operation: "read", ...f.target(sessionId) }));
        const picked = { ok: true, grants: expect.arrayContaining([saved, connected]) };
        expect(await read()).toEqual(picked);
        await shareMachine(f, "restricted");
        expect(await read()).toEqual(picked);
        await db.machine.update({ where: { id: f.machine.id }, data: { accessClass: "restricted" } });
        expect(await read()).toEqual(picked);
        // The person's other Session there picked nothing.
        expect(await read(f.sessionB.id)).toEqual({ ok: true, grants: [] });
    });

    it("returns no project choice when the Session has an own and a foreign current computer", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await pairInstallation(f);
        await addOwnMachine(f, "machine-own-current");
        expect(await inTx(tx => readSessionProjectSelectionInTx(tx, { accountId: f.account.id, sessionId: f.sessionA.id }))).toBeNull();
    });

    it("returns no project choice when two foreign computers are current", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await pairInstallation(f);
        await addForeignMachine(f, "machine-foreign-current");
        expect(await inTx(tx => readSessionProjectSelectionInTx(tx, { accountId: f.account.id, sessionId: f.sessionA.id }))).toBeNull();
    });

    it("returns no project choice when the only foreign computer has lost access", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await pairInstallation(f);
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: f.custodian.id, machineId: f.machine.id,
            principal: { kind: "account", accountId: f.account.id } }))).toMatchObject({ kind: "removed" });
        expect(await inTx(tx => readSessionProjectSelectionInTx(tx, { accountId: f.account.id, sessionId: f.sessionA.id }))).toBeNull();
    });

    it("keeps a stored Session placement authoritative", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        const { homeId } = await pairInstallation(f);
        const target = { homeId, accountId: f.account.id, sessionId: f.sessionA.id, machineId: f.machine.id, installationId: "installation-r" };
        await db.session.update({ where: { id: f.sessionA.id }, data: { runtimeMachineTarget: target } });
        await addForeignMachine(f, "machine-foreign-earlier");
        expect(await inTx(tx => readSessionProjectSelectionInTx(tx, { accountId: f.account.id, sessionId: f.sessionA.id }))).toMatchObject({
            machineId: f.machine.id, installationId: "installation-r", custodianAccountId: f.custodian.id,
        });
    });

    it.each(["plain", "e2ee"] as const)("keeps the sole foreign project choice for a %s Account", async encryptionMode => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await pairInstallation(f);
        await db.account.update({ where: { id: f.account.id }, data: {
            encryptionMode, ...(encryptionMode === "e2ee" ? createSignedAccountContentBinding() : {}),
        } });
        await db.session.update({ where: { id: f.sessionA.id }, data: { encryptionMode } });
        expect(await inTx(tx => readSessionProjectSelectionInTx(tx, { accountId: f.account.id, sessionId: f.sessionA.id }))).toMatchObject({
            machineId: f.machine.id, custodianAccountId: f.custodian.id, hasProject: false, workspaceRef: null,
        });
    });

    it("refuses issuance without an authenticated Session-start issuer", async () => {
        const f = await fixture();
        const target = f.target(f.sessionA.id);
        expect(await f.access({ operation: "set", ...target, grants: [f.savedSecretGrant(f.sessionA.id)] }))
            .toEqual({ ok: false, error: "machine_unavailable" });
        expect(await db.machineSecretGrant.count({ where: target })).toBe(0);

        const existing = f.savedSecretGrant(f.sessionA.id);
        await seedGrant(existing);
        expect(await f.access({ operation: "set", ...target, grants: [{ ...existing, sealedContent: "replacement" }] }))
            .toEqual({ ok: false, error: "machine_unavailable" });
        expect(await db.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(existing) },
            select: { contentEnvelope: true } })).toEqual({ contentEnvelope: existing.sealedContent });
    });

    it("delivers each Session only its own grants on the admitted installation", async () => {
        const f = await fixture();
        await seedGrant(f.savedSecretGrant(f.sessionA.id));
        await seedGrant(f.connectedGrant(f.sessionA.id));
        await seedGrant(f.savedSecretGrant(f.sessionB.id));

        const readA = await f.access(f.signed({ operation: "read", ...f.target(f.sessionA.id) }));
        expect(readA.ok && readA.grants.map(grant => grant.sealedContent).sort())
            .toEqual([`sealed-oauth-${f.sessionA.id}`, `sealed-secret-${f.sessionA.id}`]);
        const readB = await f.access(f.signed({ operation: "read", ...f.target(f.sessionB.id) }));
        expect(readB.ok && readB.grants.map(grant => grant.sealedContent)).toEqual([`sealed-secret-${f.sessionB.id}`]);

        // A foreign proof or an installation mismatch cannot open the grant.
        const forged = f.signed({ operation: "read", ...f.target(f.sessionA.id) });
        expect(await f.access({ ...forged, sessionId: f.sessionB.id })).toEqual({ ok: false, error: "machine_unavailable" });
        expect(await f.access(f.signed({ operation: "read", ...f.target(f.sessionA.id), installationId: "replaced" })))
            .toEqual({ ok: false, error: "machine_unavailable" });
    });

    it("retires the old Session grant when its Saved Secret revision advances", async () => {
        const f = await fixture();
        const target = f.target(f.sessionA.id);
        const savedGrant = f.savedSecretGrant(f.sessionA.id);
        const connectedGrant = f.connectedGrant(f.sessionA.id);
        await seedGrant(savedGrant);
        await seedGrant(connectedGrant);
        const read = () => f.access(f.signed({ operation: "read", ...target }));
        expect(await read()).toEqual({ ok: true, grants: expect.arrayContaining([savedGrant, connectedGrant]) });

        const rotation = await inTx(tx => updateSavedSecretResourceInTx(tx, {
            accountId: f.account.id, resourceId: "resource-1", expectedRevision: 1, displayName: "Token",
            kind: "token", storedContent: { t: "plain", v: { v: 1, name: "Token", kind: "token", value: "rotated" } },
        }));
        expect(rotation).toEqual({ ok: true, value: { resourceId: "resource-1", revision: 2 } });
        expect(await read()).toEqual({ ok: true, grants: [connectedGrant] });
    });

    it("lets only the Session's owner bring a Saved Secret again that changed since the start", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await pairInstallation(f);
        const target = f.target(f.sessionA.id);
        const held = f.savedSecretGrant(f.sessionA.id);
        const at = (resourceRevision: number, resourceId = "resource-1"): MachineSessionSecretGrantV1 => ({ ...held,
            credential: { kind: "savedSecret", resourceId, resourceRevision }, sealedContent: `sealed-secret-${resourceRevision}` });
        const content = { displayName: "Token", kind: "token" as const,
            storedContent: { t: "plain" as const, v: { v: 1 as const, name: "Token", kind: "token" as const, value: "rotated" } } };
        const rotate = (expectedRevision: number) => inTx(tx => updateSavedSecretResourceInTx(tx, {
            accountId: f.account.id, resourceId: "resource-1", expectedRevision, ...content }));
        const lent = async (sessionId = target.sessionId) =>
            (await inTx(tx => readSessionLentAccountsInTx(tx, { accountId: f.account.id, sessionId })))?.subjects;
        const renew = (grants: MachineSessionSecretGrantV1[], accountId = f.account.id, presentUserIssuer = true) => inTx(tx =>
            accessSessionSecretGrantsInTx(tx, { accountId, presentUserIssuer }, { operation: "set", ...target, grants }));
        const read = () => f.access(f.signed({ operation: "read", ...target }));
        const refused = { ok: false, error: "machine_unavailable" };
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, { accountId: f.account.id, resourceId: "resource-2",
            encryptionMode: "plain", ...content }))).toMatchObject({ ok: true });

        // An unchanged one stays with the start that brought it.
        await seedGrant(held);
        expect(await lent()).toBeUndefined();
        expect(await renew([held])).toEqual(refused);

        await rotate(1);
        await rotate(2);
        expect(await db.machineSecretGrant.findMany({ where: { sessionId: target.sessionId }, select: { contentEnvelope: true } })).toEqual([{ contentEnvelope: "" }]);
        expect(await read()).toEqual({ ok: true, grants: [] });
        const { sealedContent: _sealed, ...subject } = held;
        expect(await lent()).toEqual([subject]);
        expect(await lent(f.sessionB.id)).toBeUndefined();

        await db.machineGrant.deleteMany({ where: { machineId: target.machineId, accountId: f.account.id } });
        expect(await lent()).toBeUndefined();
        expect(await read()).toEqual(refused);
        expect(await renew([at(3)])).toEqual(refused);
        await shareMachine(f, "full");
        expect(await lent()).toEqual([subject]);

        expect(await renew([at(3)], f.custodian.id)).toEqual({ ok: false, error: "session_unavailable" });
        expect(await renew([at(3)], f.account.id, false)).toEqual(refused);
        // Another of the person's secrets needs a signed start.
        expect(await renew([at(1, "resource-2")])).toEqual(refused);
        expect(await renew([at(3), at(1, "resource-2")])).toEqual(refused);
        expect(await renew([at(3), { ...held, credential: { kind: "requesterSignIn" } }]))
            .toEqual({ ok: false, error: "grant_invalid" });
        expect(await renew([at(2)])).toEqual({ ok: false, error: "grant_invalid" });
        expect(await renew([at(3)])).toEqual({ ok: true, grants: [at(3)] });
        expect(await read()).toEqual({ ok: true, grants: [at(3)] });
        expect(await lent()).toBeUndefined();

        await rotate(3);
        expect(await lent()).toEqual([{ ...subject, credential: at(3).credential }]);
        await inTx(tx => deleteLeftMachineSessionSecretGrantsInTx(tx, { sessionId: target.sessionId, machineId: "machine-next" }));
        expect(await lent()).toBeUndefined();
    });

    it("lets only the Session's owner renew a sign-in this Session already has", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await f.connectAccount();
        await pairInstallation(f);
        const target = f.target(f.sessionA.id);
        const held = f.connectedGrant(f.sessionA.id);
        const renewed = { ...held, sealedContent: "sealed-oauth-renewed" };
        const otherSessionGrant = f.connectedGrant(f.sessionB.id);
        const stored = async () => (await db.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(held) } }))?.contentEnvelope;
        const publications: Array<{ room: string | string[]; payload: unknown; committed: Promise<string | undefined> }> = [];
        eventRouter.setIo({ to: room => ({
            emit: (event, payload) => {
                if (event === "ephemeral" && typeof payload === "object" && payload !== null
                    && "type" in payload && payload.type === "machine-session-birth-published") {
                    publications.push({ room, payload, committed: stored() });
                }
            },
            disconnectSockets: () => {},
        }) });
        onTestFinished(() => eventRouter.clearIo());
        const token = (accountId: string, kind: "account" | "terminal") =>
            auth.createToken(accountId, undefined, { kind, authority: AUTH_TOKEN_KIND_AUTHORITIES[kind], signIn: "new" });
        const owner = await token(f.account.id, "account");
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const renew = async (grants: MachineSessionSecretGrantV1[], bearer = owner) => {
                const response = await app.inject({ method: "POST", url: `/v1/sessions/${target.sessionId}/machine-secret-grants`,
                    headers: { authorization: `Bearer ${bearer}` }, payload: { operation: "set", ...target, grants } });
                return SessionSecretGrantResultV1Schema.parse(response.json());
            };
            const refused = { ok: false, error: "machine_unavailable" };
            // Nothing to renew yet: only the signed start gives a Session its first sign-in.
            expect(await renew([renewed])).toEqual(refused);
            await seedGrant(held);
            await seedGrant(otherSessionGrant);
            const apiToken = await auth.createApiToken({ accountId: f.account.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(f.account.id, "Automation") });
            const byApiToken = await app.inject({ method: "POST", url: `/v1/sessions/${target.sessionId}/machine-secret-grants`,
                headers: { authorization: `Bearer ${apiToken.token}` }, payload: { operation: "set", ...target, grants: [renewed] } });
            expect(byApiToken.statusCode, byApiToken.body).toBe(403);
            expect(await renew([renewed], await token(f.account.id, "terminal"))).toEqual(refused);
            expect(await renew([renewed], await token(f.custodian.id, "account")))
                .toEqual({ ok: false, error: "session_unavailable" });
            // Another account, and anything beside the held one, needs a signed start.
            const another = { ...renewed, credential: { ...f.connectedGrant(f.sessionA.id).credential, accountId: "acct-2" } } as MachineSessionSecretGrantV1;
            expect(await renew([another])).toEqual(refused);
            expect(await renew([renewed, f.savedSecretGrant(f.sessionA.id)])).toEqual(refused);
            // A Team account is never renewed: it needs the signed start each time.
            const teamAccount = { ...renewed, credential: { kind: "teamCredential", teamId: "team-2", resourceId: "team-account-2",
                resourceRevision: 1 } } as MachineSessionSecretGrantV1;
            expect(await renew([teamAccount])).toEqual(refused);
            expect(await renew([renewed, teamAccount])).toEqual(refused);
            expect(await stored()).toBe(held.sealedContent);

            expect(publications).toHaveLength(0);
            expect(await renew([renewed])).toEqual({ ok: true, grants: [renewed] });
            expect(await stored()).toBe(renewed.sealedContent);
            expect(publications).toMatchObject([{
                room: getMachineInstallationSocketRoom(f.custodian.id, target.machineId, target.installationId),
                payload: { type: "machine-session-birth-published", sessionId: target.sessionId },
            }]);
            expect(await publications[0]?.committed).toBe(renewed.sealedContent);
            expect(await f.access(f.signed({ operation: "read", ...target }))).toEqual({ ok: true, grants: [renewed] });
            expect(await f.access(f.signed({ operation: "read", ...f.target(f.sessionB.id) })))
                .toEqual({ ok: true, grants: [otherSessionGrant] });
            expect(await renew([renewed])).toEqual({ ok: true, grants: [renewed] });
            expect(publications).toHaveLength(1);

            // Restricted access renews what the Session has, and still adds nothing. Without access nothing is renewed.
            await shareMachine(f, "restricted");
            expect(await renew([held])).toEqual({ ok: true, grants: [held] });
            expect(await renew([another])).toEqual(refused);
            await db.machine.update({ where: { id: target.machineId }, data: { accessClass: "restricted" } });
            expect(await renew([held, teamAccount])).toEqual({ ok: false, error: "grant_invalid" });
            await db.machineGrant.deleteMany({ where: { machineId: target.machineId, accountId: f.account.id } });
            expect(await renew([renewed])).toEqual(refused);
            expect(await stored()).toBe(held.sealedContent);
        }, { authentication: "real" });
    });

    it("stops handing the installation a guest's sealed account after the guest disconnects it", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await f.connectAccount();
        await pairInstallation(f);
        const target = f.target(f.sessionA.id);
        const grant = f.connectedGrant(f.sessionA.id);
        const secret = f.savedSecretGrant(f.sessionA.id);
        await seedGrant(grant);
        await seedGrant(secret);
        const read = () => f.access(f.signed({ operation: "read", ...target }));
        expect(await read()).toMatchObject({ ok: true, grants: expect.arrayContaining([grant, secret]) });

        const ref = { service: { pluginId: "example.oauth", localId: "mail" }, accountId: "acct-1" };
        const [source] = await inTx(tx => readQualifiedConnectedAccountSourceIdentitiesInTx(tx, [{ accountId: f.account.id, ref }]));
        expect(await deleteQualifiedConnectedServiceCredential({ accountId: f.account.id, ref,
            expectedCredentialRevision: source!.credentialRevision, cleanupGroupReferences: false })).toEqual({ status: "deleted" });
        expect(await read()).toEqual({ ok: true, grants: [secret] });
        const { sealedContent: _old, ...subject } = grant;
        expect(await inTx(tx => readSessionLentAccountsInTx(tx, { accountId: f.account.id, sessionId: target.sessionId })))
            .toMatchObject({ subjects: [subject] });

        await f.connectAccount();
        const renewed = { ...grant, sealedContent: "sealed-after-reconnect" };
        const token = await auth.createToken(f.account.id, undefined, {
            kind: "account", authority: AUTH_TOKEN_KIND_AUTHORITIES.account, signIn: "new",
        });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const response = await app.inject({ method: "POST", url: `/v1/sessions/${target.sessionId}/machine-secret-grants`,
                headers: { authorization: `Bearer ${token}` }, payload: { operation: "set", ...target, grants: [renewed] } });
            expect(SessionSecretGrantResultV1Schema.parse(response.json())).toEqual({ ok: true, grants: [renewed] });
        }, { authentication: "real" });
        expect(await read()).toEqual({ ok: true, grants: expect.arrayContaining([renewed, secret]) });
    });

    it("withdraws all of the owner's Session loans when clearing Connected Accounts", async () => {
        const owner = await fixture();
        const other = await fixture(false, "machine-other", "resource-other");
        await owner.connectAccount();
        await owner.connectAccount("acct-2");
        await other.connectAccount();
        for (const f of [owner, other]) {
            await pairInstallation(f);
            await db.machine.update({ where: { id: f.machine.id }, data: { accessClass: "restricted" } });
        }

        const first = owner.connectedGrant(owner.sessionA.id);
        const second = owner.connectedGrant(owner.sessionB.id);
        if (second.credential.kind !== "connectedService") throw new Error("Missing Connected Account grant");
        const secondLoan = { ...second, credential: { ...second.credential, accountId: "acct-2" } };
        const otherLoan = other.connectedGrant(other.sessionA.id);
        const saved = owner.savedSecretGrant(owner.sessionA.id);
        const publish = (f: typeof owner, grants: MachineSessionSecretGrantV1[]) =>
            inTx(tx => accessSessionSecretGrantsInTx(tx, { accountId: f.account.id, presentUserIssuer: true },
                { operation: "set", ...f.target(grants[0]!.sessionId), grants }));
        const read = (f: typeof owner, sessionId: string) => f.access(f.signed({ operation: "read", ...f.target(sessionId) }));
        expect(await publish(owner, [first, saved])).toEqual({ ok: true, grants: [first, saved] });
        expect(await publish(owner, [secondLoan])).toEqual({ ok: true, grants: [secondLoan] });
        expect(await publish(other, [otherLoan])).toEqual({ ok: true, grants: [otherLoan] });
        expect(await read(owner, first.sessionId)).toEqual({ ok: true, grants: expect.arrayContaining([first, saved]) });
        expect(await read(owner, secondLoan.sessionId)).toEqual({ ok: true, grants: [secondLoan] });
        expect(await read(other, otherLoan.sessionId)).toEqual({ ok: true, grants: [otherLoan] });

        const { result: cleared, summary } = await captureSqlTelemetry(() =>
            inTx(tx => clearQualifiedConnectedAccountsForAccountInTx(tx, { accountId: owner.account.id })),
        );
        expect(cleared.deletedCredentialCount).toBe(2);
        const loanUpdates = summary?.sqlFingerprints
            ?.filter(fp => fp.verb === "UPDATE" && fp.table === "MachineSecretGrant")
            .reduce((count, fp) => count + fp.count, 0);
        expect.soft(loanUpdates).toBe(1);
        expect.soft(await read(owner, first.sessionId)).toEqual({ ok: true, grants: [saved] });
        expect.soft(await read(owner, secondLoan.sessionId)).toEqual({ ok: true, grants: [] });
        expect(await read(other, otherLoan.sessionId)).toEqual({ ok: true, grants: [otherLoan] });
    });

    it("takes a sign-in that is being refreshed, and says when it must be made again", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await f.connectAccount();
        await pairInstallation(f);
        const grant = f.connectedGrant(f.sessionA.id);
        await seedGrant(grant);
        const ref = { service: { pluginId: "example.oauth", localId: "mail" }, accountId: "acct-1" };
        const setAt = async (status: "refreshing" | "refresh_failed_retryable" | "needs_reauth") => {
            const [source] = await inTx(tx => readQualifiedConnectedAccountSourceIdentitiesInTx(tx, [{ accountId: f.account.id, ref }]));
            expect(await mutateQualifiedConnectedServiceCredentialHealth({ accountId: f.account.id, ref,
                expectedCredentialRevision: source!.credentialRevision, expectedConfigurationRevision: source!.configurationRevision,
                health: { v: 1, status, reconnectRequired: status === "needs_reauth" } })).toMatchObject({ status: "written" });
            return await inTx(tx => accessSessionSecretGrantsInTx(tx, { accountId: f.account.id, presentUserIssuer: true },
                { operation: "set", ...f.target(f.sessionA.id), grants: [grant] }));
        };
        expect(await setAt("refreshing")).toEqual({ ok: true, grants: [grant] });
        expect(await setAt("refresh_failed_retryable")).toEqual({ ok: true, grants: [grant] });
        expect(await setAt("needs_reauth"))
            .toEqual({ ok: false, error: "grant_invalid", reason: "connected_service_credential_reconnect_required" });
    });

    it("leaves an optional account that can't be used out of a plain guest's start, and refuses the same account when it is required", async () => {
        const f = await fixture(true);
        await shareMachine(f, "restricted");
        const { homeId } = await pairInstallation(f);
        await db.machine.update({ where: { id: f.machine.id }, data: { active: true, lastActiveAt: new Date(), operationProtocolCapabilities: {
            requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
        await f.connectAccount("acct-1");
        await f.connectAccount("acct-2");
        const service = { pluginId: "example.oauth", localId: "mail" };
        const ref = { service, accountId: "acct-2" };
        const [source] = await inTx(tx => readQualifiedConnectedAccountSourceIdentitiesInTx(tx, [{ accountId: f.account.id, ref }]));
        expect(await mutateQualifiedConnectedServiceCredentialHealth({ accountId: f.account.id, ref,
            expectedCredentialRevision: source!.credentialRevision, expectedConfigurationRevision: source!.configurationRevision,
            health: { v: 1, status: "needs_reauth", reconnectRequired: true } })).toMatchObject({ status: "written" });
        const token = await auth.createToken(f.account.id, undefined, { kind: "account", authority: "present_user", signIn: "new" });
        await withAuthenticatedTestApp(app => {
            sessionRoutes(app);
            registerExternalActionRoutes(app, { dispatch: async () => { throw new Error("The Home carries out no start here"); } });
        }, async app => {
            const signed = await app.inject({ method: "POST", url: "/v1/actions/session.spawn_new/execution-authorization",
                headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: f.machine.id, envelope: { v: 1, requestId: "guest-start", target: { kind: "machine", machineId: f.machine.id },
                    input: { directory: { kind: "path", path: "/workspace" },
                        agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } } } } });
            expect(signed.statusCode, signed.body).toBe(200);
            const start = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: signed.json().token, binding: signed.json().binding });
            expect(start.binding).toMatchObject({ accountEncryptionMode: "plain", restrictedTarget: true, custodianAccountId: f.custodian.id });
            const target = f.target(f.sessionA.id);
            await db.session.update({ where: { id: target.sessionId }, data: { tag: deriveRestrictedSpawnSessionCreationTagV1(start.binding),
                runtimeMachineTarget: { ...target, homeId, accountId: f.account.id } } });
            const usable = f.connectedGrant(target.sessionId);
            const signedOut = { ...usable, credential: { kind: "connectedService" as const, ...ref }, sealedContent: "sealed-signed-out" };
            const publish = async (optionalConnectedAccounts?: readonly (typeof ref)[], proof: string | undefined = start.token) => (await app.inject({
                method: "POST", url: `/v1/sessions/${target.sessionId}/machine-secret-grants`,
                headers: { authorization: `Bearer ${token}`, ...(proof ? { [RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER]: proof } : {}) },
                payload: { operation: "set", ...target, grants: [usable, signedOut],
                    ...(optionalConnectedAccounts ? { optionalConnectedAccounts } : {}) } })).json();
            expect(await publish()).toEqual({ ok: false, error: "grant_invalid", reason: "connected_service_credential_reconnect_required" });
            expect(await publish([ref], "")).toEqual({ ok: false, error: "machine_unavailable" });
            expect(await db.machineSecretGrant.count({ where: { sessionId: target.sessionId } })).toBe(0);
            expect(await publish([ref])).toEqual({ ok: true, grants: [usable] });
            expect(await f.access(f.signed({ operation: "read", ...target }))).toEqual({ ok: true, grants: [usable] });
        }, { authentication: "real" });
    });

    it.each(["another terminal sign-in", "the original terminal at automation authority"] as const)(
        "refuses a plain Session grant publication from %s", async publisher => {
            const f = await fixture(true);
            await shareMachine(f, "restricted");
            const { homeId } = await pairInstallation(f);
            await db.machine.update({
                where: { id: f.machine.id },
                data: { active: true, lastActiveAt: new Date(), operationProtocolCapabilities: {
                    requesterExecutionIsolation: { protocolVersions: [1] },
                    externalActionExecutionAuthorization: { protocolVersions: [1] },
                } },
            });
            await f.connectAccount("acct-1");
            const signIn = () => auth.createToken(f.account.id, undefined, {
                kind: "terminal", authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal, signIn: "new", signInMethod: "key_challenge",
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
            const startToken = await signIn();
            const anotherTerminal = publisher === "another terminal sign-in";
            const publisherToken = anotherTerminal ? await signIn() : startToken;
            await withAuthenticatedTestApp(app => {
                sessionRoutes(app);
                registerExternalActionRoutes(app, { dispatch: async () => { throw new Error("The Home carries out no start here"); } });
            }, async app => {
                const signed = await app.inject({
                    method: "POST", url: "/v1/actions/session.spawn_new/execution-authorization",
                    headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${startToken}` },
                    payload: {
                        v: 1, machineId: f.machine.id,
                        envelope: {
                            v: 1, requestId: "terminal-start", target: { kind: "machine", machineId: f.machine.id },
                            input: { directory: { kind: "path", path: "/workspace" },
                                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } },
                        },
                    },
                });
                expect(signed.statusCode, signed.body).toBe(200);
                const start = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: signed.json().token, binding: signed.json().binding });
                expect(start.binding).toMatchObject({ accountEncryptionMode: "plain", restrictedTarget: true, custodianAccountId: f.custodian.id });
                const target = f.target(f.sessionA.id);
                await db.session.update({
                    where: { id: target.sessionId },
                    data: { tag: deriveRestrictedSpawnSessionCreationTagV1(start.binding),
                        runtimeMachineTarget: { ...target, homeId, accountId: f.account.id } },
                });
                const grant = f.connectedGrant(target.sessionId);
                const publish = (token: string, lowerAuthority = false) => app.inject({
                    method: "POST", url: `/v1/sessions/${target.sessionId}/machine-secret-grants`,
                    headers: {
                        authorization: `Bearer ${token}`,
                        [RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER]: start.token,
                        ...(lowerAuthority ? { [AUTHORITY_CEILING_HEADER_V1]: "account_automation" } : {}),
                    },
                    payload: { operation: "set", ...target, grants: [grant] },
                });

                const refused = await publish(publisherToken, !anotherTerminal);
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toEqual({ ok: false, error: "machine_unavailable" });
                expect(await db.machineSecretGrant.count({ where: { sessionId: target.sessionId } })).toBe(0);
                const accepted = await publish(startToken);
                expect(accepted.statusCode, accepted.body).toBe(200);
                expect(accepted.json()).toEqual({ ok: true, grants: [grant] });
            }, { authentication: "real" });
        },
    );

    it("tells only the Session's owner which sign-ins their Session has and where to seal them again", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await f.connectAccount();
        await pairInstallation(f);
        const target = f.target(f.sessionA.id);
        const lent = (accountId = f.account.id) => inTx(tx => readSessionLentAccountsInTx(tx, { accountId, sessionId: target.sessionId }));
        expect(await lent()).toBeNull();

        const held = f.connectedGrant(f.sessionA.id);
        await seedGrant(held);
        await seedGrant(f.savedSecretGrant(f.sessionA.id));
        const { sealedContent: _sealed, ...subject } = held;
        const answer = await lent();
        expect(answer).toEqual({ subjects: [subject], custodianAccountId: f.custodian.id,
            homeId: await getOrCreateServerIdentityId(), installation: expect.objectContaining({ installationId: target.installationId,
                accessClass: "full", installationXWingPublicKey: expect.any(String), installationBinding: expect.anything() }) });
        expect(await lent(f.custodian.id)).toBeNull();
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const get = async (accountId: string, kind: "account" | "terminal") => app.inject({ method: "GET",
                url: `/v1/sessions/${target.sessionId}/machine-secret-grants/lent`, headers: { authorization: `Bearer ${
                    await auth.createToken(accountId, undefined, { kind, authority: AUTH_TOKEN_KIND_AUTHORITIES[kind], signIn: "new" })}` } });
            expect((await get(f.account.id, "account")).json()).toEqual({ lent: answer });
            expect((await get(f.custodian.id, "account")).json()).toEqual({ lent: null });
            expect((await get(f.account.id, "terminal")).statusCode).toBe(403);

            const encrypted = await createEnrolledE2eeFixtureAccount();
            await db.machine.update({ where: { id: target.machineId }, data: { accountId: encrypted.id } });
            const fromEncryptedOwner = await get(f.account.id, "account");
            expect(fromEncryptedOwner.statusCode).toBe(200);
            expect(SessionLentAccountsResponseV1Schema.parse(fromEncryptedOwner.json()).lent).toMatchObject({
                custodianAccountId: encrypted.id, installation: { custodianRecipient: expect.anything() } });
            await db.machine.update({ where: { id: target.machineId }, data: { accountId: f.custodian.id } });
        }, { authentication: "real" });

        await shareMachine(f, "restricted");
        expect(await lent()).toEqual(answer);
        await db.machineGrant.deleteMany({ where: { machineId: target.machineId, accountId: f.account.id } });
        expect(await lent()).toBeNull();
    });

    it("lets only the Session's owner renew the Project its start brought, and only where one came along", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        await pairInstallation(f);
        const target = f.target(f.sessionA.id);
        const brought = (kind: "startProject" | "startEnvironment", sealedContent: string): MachineSessionSecretGrantV1 =>
            ({ v: 1, kind: "session", ...target, credential: { kind }, sealedContent });
        const project = brought("startProject", "sealed-project");
        const environment = brought("startEnvironment", "sealed-environment");
        const renewed = { ...project, sealedContent: "sealed-project-renewed" };
        const lent = (accountId = f.account.id) => inTx(tx => readSessionLentAccountsInTx(tx, { accountId, sessionId: target.sessionId }));
        const renew = (grants: MachineSessionSecretGrantV1[], accountId = f.account.id, presentUserIssuer = true) => inTx(tx =>
            accessSessionSecretGrantsInTx(tx, { accountId, presentUserIssuer }, { operation: "set", ...target, grants }));
        const refused = { ok: false, error: "machine_unavailable" };
        await seedGrant(environment);
        expect(await lent()).toBeNull();
        expect(await renew([renewed])).toEqual(refused);

        await seedGrant(project);
        const { sealedContent: _sealed, ...subject } = project;
        expect((await lent())?.subjects).toEqual([subject]);
        expect(await lent(f.custodian.id)).toBeNull();
        expect(await renew([renewed], f.custodian.id)).toEqual({ ok: false, error: "session_unavailable" });
        expect(await renew([renewed], f.account.id, false)).toEqual(refused);
        // Typed values stay as the start brought them.
        expect(await renew([renewed, environment])).toEqual(refused);
        expect(await renew([renewed])).toEqual({ ok: true, grants: [renewed] });
        // The computer reads the new one whole, beside what else the start brought.
        expect(await f.access(f.signed({ operation: "read", ...target }))).toEqual({ ok: true, grants: expect.arrayContaining([environment, renewed]) });

        await inTx(tx => deleteLeftMachineSessionSecretGrantsInTx(tx, { sessionId: target.sessionId, machineId: "machine-next" }));
        expect(await lent()).toBeNull();
        expect(await renew([renewed])).toEqual(refused);
    });

    it.each(["plain", "e2ee"] as const)("lends the guest’s second chosen account in a %s Session", async encryptionMode => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        const { homeId } = await pairInstallation(f);
        const target = f.target(f.sessionA.id);
        await db.account.update({ where: { id: f.account.id }, data: {
            encryptionMode, ...(encryptionMode === "e2ee" ? createSignedAccountContentBinding() : {}),
        } });
        await db.session.update({ where: { id: target.sessionId }, data: {
            encryptionMode, runtimeMachineTarget: { ...target, homeId, accountId: f.account.id },
        } });
        await f.connectAccount("acct-1", encryptionMode);
        await f.connectAccount("acct-2", encryptionMode);
        const first = f.connectedGrant(target.sessionId);
        await seedGrant(first);
        const grant = { ...first, credential: {
            kind: "connectedService" as const, service: { pluginId: "example.oauth", localId: "mail" }, accountId: "acct-2",
        }, sealedContent: "sealed-chosen-connection" };
        const workKey = randomBytes(32);
        const prove = (value: typeof grant) => ({ ...value, scopedWorkProofs: createScopedWorkProofsV1(
            sessionConnectedAccountPickProofRequestV1(homeId, f.account.id, value), [workKey]) });
        const second = encryptionMode === "e2ee" ? prove(grant) : grant;
        const person = (accountId: string) => auth.createToken(accountId, undefined, { kind: "account", authority: "present_user", signIn: "new" });
        const [requester, custodian] = await Promise.all([person(f.account.id), person(f.custodian.id)]);
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const publish = (token: string, grants: MachineSessionSecretGrantV1[], additional: boolean) => app.inject({
                method: "POST", url: `/v1/sessions/${target.sessionId}/machine-secret-grants`,
                headers: { authorization: `Bearer ${token}` }, payload: {
                    operation: "set", ...target, grants, ...(additional && { connectedAccountPick: true }),
                },
            });
            const baseline = await captureSqlTelemetry(() => publish(requester, [grant], false));
            expect(baseline.result.json()).toEqual({ ok: false, error: "machine_unavailable" });
            const picked = await captureSqlTelemetry(() => publish(requester, [second], true));
            expect(picked.result.json(), picked.result.body).toEqual({ ok: true, grants: [second] });
            if (!baseline.summary || !picked.summary) throw new Error("Expected SQL telemetry for both connected account requests");
            console.info("Session connected account pick SQL", { before: baseline.summary.sqlCount, after: picked.summary.sqlCount });
            expect((await publish(custodian, [second], true)).json()).toEqual({ ok: false, error: "session_unavailable" });
            expect((await publish(requester, [{ ...second, installationId: "other-installation" }], true)).json())
                .toEqual({ ok: false, error: "grant_invalid" });
            expect((await publish(requester, [second], true)).json()).toEqual({ ok: true, grants: [second] });
            const wrongModeGrant = encryptionMode === "e2ee" ? grant : prove(grant);
            expect((await publish(requester, [wrongModeGrant], true)).json()).toEqual({ ok: false, error: "grant_invalid" });
            if (encryptionMode === "e2ee") {
                await db.session.update({ where: { id: target.sessionId }, data: { encryptionMode: "plain" } });
                expect((await publish(requester, [grant], true)).json()).toEqual({ ok: false, error: "grant_invalid" });
                await db.session.update({ where: { id: target.sessionId }, data: { encryptionMode } });
            }
            const read = () => f.access(f.signed({ operation: "read", ...target }));
            const lent = () => inTx(tx => readSessionLentAccountsInTx(tx, { accountId: f.account.id, sessionId: target.sessionId }));
            expect(await read()).toEqual({ ok: true, grants: expect.arrayContaining([first, second]) });
            expect(await lent()).toMatchObject({ subjects: expect.arrayContaining([expect.objectContaining({ credential: second.credential })]) });
            if (encryptionMode === "e2ee") expect(await lent()).toMatchObject({ connectedAccountPicks: [second] });
            else expect((await lent())?.connectedAccountPicks).toBeUndefined();

            const replacement = { ...grant, sealedContent: "sealed-renewed-connection" };
            const renewed = encryptionMode === "e2ee" ? prove(replacement) : replacement;
            expect((await publish(requester, [renewed], false)).json()).toEqual({ ok: true, grants: [renewed] });
            expect(await read()).toEqual({ ok: true, grants: expect.arrayContaining([first, renewed]) });
            expect(await db.machineSecretGrant.count({ where: { sessionId: target.sessionId } })).toBe(2);

            const { service, accountId } = grant.credential;
            const ref = { service, accountId };
            const [source] = await inTx(tx => readQualifiedConnectedAccountSourceIdentitiesInTx(tx, [{ accountId: f.account.id, ref }]));
            expect(await deleteQualifiedConnectedServiceCredential({ accountId: f.account.id, ref,
                expectedCredentialRevision: source!.credentialRevision, cleanupGroupReferences: false })).toEqual({ status: "deleted" });
            expect(await read()).toEqual({ ok: true, grants: [first] });
            expect((await lent())?.connectedAccountPicks).toBeUndefined();

            await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: target.sessionId, wasArchived: false, archivedAt: new Date() }));
            expect(await db.machineSecretGrant.count({ where: { sessionId: target.sessionId } })).toBe(0);
            expect(await lent()).toBeNull();
        }, { authentication: "real" });
    });

    it.each(["current Full guest", "another guest", "withdrawn", "Restricted"] as const)(
        "only accepts a pick for the current Full guest without committed placement (%s)", async access => {
            const f = await fixture(true);
            await shareMachine(f, "full");
            await pairInstallation(f);
            await f.connectAccount();
            const target = f.target(f.sessionA.id);
            const grant = f.connectedGrant(target.sessionId);
            const url = `/v1/sessions/${target.sessionId}/machine-secret-grants`;
            let accountId = f.account.id;
            if (access === "another guest") {
                const other = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
                await shareMachine({ ...f, account: other }, "full");
                accountId = other.id;
            } else if (access === "withdrawn") {
                expect(await inTx(tx => removeMachineAccessGrantInTx(tx, {
                    actorAccountId: f.custodian.id, machineId: target.machineId,
                    principal: { kind: "account", accountId },
                }))).toMatchObject({ kind: "removed", effectiveAccess: "none" });
            } else if (access === "Restricted") {
                await shareMachine(f, "restricted");
            }
            const token = await auth.createToken(accountId, undefined, { kind: "account", authority: "present_user", signIn: "new" });
            const headers = { authorization: `Bearer ${token}` };
            await withAuthenticatedTestApp(sessionRoutes, async app => {
                const current = access === "current Full guest";
                const discovery = await app.inject({ method: "GET", url: `${url}/lent?project=1`, headers });
                expect(discovery.statusCode).toBe(200);
                const restricted = access === "Restricted";
                expect(discovery.json().projectSelection).toEqual(current || restricted ? expect.objectContaining({
                    machineId: target.machineId, installationId: target.installationId, custodianAccountId: f.custodian.id,
                    ...(restricted ? { accessRestricted: true } : {}),
                }) : null);
                const picked = await app.inject({ method: "POST", url, headers, payload: {
                    operation: "set", ...target, grants: [grant], connectedAccountPick: true,
                } });
                expect(picked.statusCode, picked.body).toBe(current ? 200 : access === "another guest" ? 404 : 403);
                expect(picked.json()).toEqual(current ? { ok: true, grants: [grant] }
                    : { ok: false, error: access === "another guest" ? "session_unavailable" : "machine_unavailable" });
            }, { authentication: "real" });
            expect(await db.machineSecretGrant.count({ where: { sessionId: target.sessionId } })).toBe(access === "current Full guest" ? 1 : 0);
        });

    it("lends one currently usable guest Project to its attached installation after Session start", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        const { homeId } = await pairInstallation(f);
        const target = f.target(f.sessionA.id);
        const placement = { ...target, homeId, accountId: f.account.id };
        const setPlacement = (runtimeMachineTarget: typeof placement) =>
            db.session.update({ where: { id: target.sessionId }, data: { runtimeMachineTarget } });
        await setPlacement(placement);

        const workspaceRef = { kind: "workspace-ref", serverId: "profile-for-home", id: `guest-project-${"x".repeat(185)}` } as const;
        const otherProject = { ...workspaceRef, id: "custodian-project" };
        const graphKey = { kind: "relationship-graph" } as const;
        const mutate = (accountId: string, key: typeof workspaceRef | typeof otherProject, machineId: string,
            expectedRevision: number | "absent", graphRevision: number | "absent", remove = false) => mutateProjectAccountRows({
            accountId, request: { topologyChange: true, expectedRefs: [], mutations: [
                { key: graphKey, expectedRevision: graphRevision, content: { t: "plain", v: { key: graphKey, value: { relationships: [] } } } },
                { key, expectedRevision, content: remove ? null : { t: "plain", v: {
                    key, value: { id: key.id, serverId: key.serverId, machineId, rootPath: "/project", createdAtMs: 1 },
                } } },
            ] },
        });
        expect(await mutate(f.account.id, workspaceRef, target.machineId, "absent", "absent")).toMatchObject({ status: "updated" });
        expect(await mutate(f.custodian.id, otherProject, target.machineId, "absent", "absent")).toMatchObject({ status: "updated" });

        const read = () => f.access(f.signed({ operation: "read", ...target }));
        expect(await read()).toEqual({ ok: true, grants: [] });
        expect(await inTx(tx => readSessionProjectSelectionInTx(tx, { accountId: f.account.id, sessionId: target.sessionId })))
            .toMatchObject({ machineId: target.machineId, installationId: target.installationId, hasProject: false, workspaceRef: null });
        const credential = { kind: "startProject", workspaceRef } as const;
        const grant: MachineSessionSecretGrantV1 = { v: 1, kind: "session", ...target, credential, sealedContent: "sealed-guest-project" };
        const firstSelection: Extract<SessionSecretGrantRequestV1, { operation: "set" }> = {
            operation: "set", ...target, project: workspaceRef, grants: [grant],
        };
        const select = (request: Extract<SessionSecretGrantRequestV1, { operation: "set" }>, presentUserIssuer = true) => inTx(tx =>
            accessSessionSecretGrantsInTx(tx, { accountId: f.account.id, presentUserIssuer, ...(!presentUserIssuer ? {
                machineSignInId: "machine-sign-in", restrictedSpawnPublicationProof: "birth-proof",
            } : {}) }, request));
        expect(await select(firstSelection)).toEqual({ ok: true, grants: [grant] });

        const wrongProjectGrant = { ...grant, credential: { ...credential, workspaceRef: otherProject } };
        expect(await select({ ...firstSelection, project: otherProject, grants: [wrongProjectGrant] }))
            .toEqual({ ok: false, error: "grant_invalid" });
        expect(await select({ ...firstSelection, grants: [wrongProjectGrant] })).toEqual({ ok: false, error: "grant_invalid" });
        expect(await select(firstSelection, false)).toEqual({ ok: false, error: "machine_unavailable" });
        const fromBirth = { ...grant, credential: { kind: "startProject" as const }, sealedContent: "old-folder" };
        const renewFolderProject = () => select({ operation: "set", ...target, grants: [fromBirth] });
        expect(await renewFolderProject()).toEqual({ ok: true, grants: [] });
        expect(await read()).toEqual({ ok: true, grants: [grant] });
        expect(await f.access(f.signed({ operation: "read", ...f.target(f.sessionB.id) }))).toEqual({ ok: true, grants: [] });
        // A stopped Session keeps its Machine, so its guest chooses a Project there too.
        await db.session.update({ where: { id: target.sessionId }, data: { active: false } });
        const reselected = { ...grant, sealedContent: "sealed-after-stop" };
        expect(await select({ ...firstSelection, grants: [reselected] })).toEqual({ ok: true, grants: [reselected] });
        expect(await read()).toEqual({ ok: true, grants: [reselected] });
        await db.session.update({ where: { id: target.sessionId }, data: { active: true } });

        const accountToken = await auth.createToken(f.account.id, undefined, { kind: "account", authority: "present_user", signIn: "new" });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const url = `/v1/sessions/${target.sessionId}/machine-secret-grants`;
            const headers = { authorization: `Bearer ${accountToken}` };
            const selected = await app.inject({ method: "GET", url: `${url}/lent?project=1`, headers });
            expect(selected.statusCode, selected.body).toBe(200);
            expect(SessionLentAccountsResponseV1Schema.parse(selected.json())).toMatchObject({
                lent: null, projectSelection: { machineId: target.machineId, installationId: target.installationId, homeId, custodianAccountId: f.custodian.id, workspaceRef, hasProject: true,
                    installation: { installationId: target.installationId } },
            });
            expect((await app.inject({ method: "GET", url: `${url}/lent`, headers })).json()).toEqual({ lent: null });
            const removed = await app.inject({ method: "POST", url, headers, payload: { operation: "set", ...target, project: null, grants: [] } });
            expect(removed.statusCode, removed.body).toBe(200);
            expect(SessionSecretGrantResultV1Schema.parse(removed.json())).toEqual({ ok: true, grants: [] });
            expect((await app.inject({ method: "GET", url: `${url}/lent?project=1`, headers })).json()).toMatchObject({
                projectSelection: { workspaceRef: null, hasProject: false },
            });
        }, { authentication: "real" });
        expect(await read()).toEqual({ ok: true, grants: [] });

        await setPlacement({ ...placement, installationId: "retired-installation" });
        expect(await select(firstSelection)).toEqual({ ok: false, error: "machine_unavailable" });
        await setPlacement(placement);
        expect(await select(firstSelection)).toEqual({ ok: true, grants: [grant] });
        expect(await mutate(f.account.id, workspaceRef, target.machineId, 0, 0, true)).toMatchObject({ status: "updated" });
        const storedContent = () => db.machineSecretGrant.findMany({ where: target, select: { contentEnvelope: true } });
        expect(await storedContent()).toEqual([{ contentEnvelope: "" }]);
        expect(await read()).toEqual({ ok: true, grants: [] });
        expect(await select(firstSelection)).toEqual({ ok: false, error: "grant_invalid" });
        expect(await mutate(f.account.id, workspaceRef, "another-machine", 1, 1)).toMatchObject({ status: "updated" });
        expect(await select(firstSelection)).toEqual({ ok: false, error: "grant_invalid" });
        expect(await mutate(f.account.id, workspaceRef, target.machineId, 2, 2)).toMatchObject({ status: "updated" });
        expect(await read()).toEqual({ ok: true, grants: [] });
        expect(await select(firstSelection)).toEqual({ ok: true, grants: [grant] });

        // Restricted Use still permits the Project, but loss of Use retires its ciphertext.
        await shareMachine(f, "restricted", true);
        expect(await read()).toEqual({ ok: true, grants: [grant] });
        expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: f.custodian.id, machineId: target.machineId,
            principal: { kind: "account", accountId: f.account.id } }))).toEqual({ kind: "removed", effectiveAccess: "none" });
        expect(await storedContent()).toEqual([{ contentEnvelope: "" }]);
        expect(await read()).toEqual({ ok: false, error: "machine_unavailable" });
        await shareMachine(f, "full");
        expect(await read()).toEqual({ ok: true, grants: [] });
        expect(await renewFolderProject()).toEqual({ ok: true, grants: [] });
        expect(await read()).toEqual({ ok: true, grants: [] });
    });

    it("retires the guest's selected Projects when their Home Account is suspended", async () => {
        const f = await fixture(true);
        await db.account.update({ where: { id: f.custodian.id }, data: { homeRole: "owner" } });
        await shareMachine(f, "full");
        const { homeId } = await pairInstallation(f);
        const workspaceRef = { kind: "workspace-ref", serverId: "home-profile", id: "guest-project" } as const;
        const graphKey = { kind: "relationship-graph" } as const;
        expect(await mutateProjectAccountRows({ accountId: f.account.id, request: {
            topologyChange: true, expectedRefs: [], mutations: [
                { key: graphKey, expectedRevision: "absent", content: { t: "plain", v: { key: graphKey, value: { relationships: [] } } } },
                { key: workspaceRef, expectedRevision: "absent", content: { t: "plain", v: { key: workspaceRef, value: {
                    id: workspaceRef.id, serverId: workspaceRef.serverId, machineId: f.machine.id, rootPath: "/project", createdAtMs: 1,
                } } } },
            ],
        } })).toMatchObject({ status: "updated" });

        const targets = [f.target(f.sessionA.id), f.target(f.sessionB.id)];
        const select = (target: typeof targets[number]) => inTx(tx => accessSessionSecretGrantsInTx(tx,
            { accountId: f.account.id, presentUserIssuer: true }, { operation: "set", ...target, project: workspaceRef, grants: [
                { v: 1, kind: "session", ...target, credential: { kind: "startProject", workspaceRef }, sealedContent: "sealed-project" },
            ] }));
        for (const target of targets) {
            await db.session.update({ where: { id: target.sessionId }, data: {
                runtimeMachineTarget: { ...target, homeId, accountId: f.account.id },
            } });
            expect(await select(target)).toMatchObject({ ok: true });
        }
        const savedSecret = f.savedSecretGrant(f.sessionA.id);
        await seedGrant(savedSecret);
        const transition = (status: "active" | "suspended") => inTx(tx => setAccountStatusInTx(tx, {
            actorAccountId: f.custodian.id, targetAccountId: f.account.id, authority: "home_administration", status,
        }));

        const { result: suspended, summary } = await captureSqlTelemetry(() => transition("suspended"));
        expect(suspended).toEqual({ status: "applied" });
        expect(await db.machineSecretGrant.count({ where: { sessionId: { in: targets.map(target => target.sessionId) },
            name: null, contentEnvelope: "" } })).toBe(targets.length);
        expect(summary?.sqlFingerprints
            ?.filter(fp => fp.verb === "UPDATE" && fp.table === "MachineSecretGrant")
            .reduce((count, fp) => count + fp.count, 0)).toBe(1);
        expect(await transition("active")).toEqual({ status: "applied" });
        for (const target of targets) {
            expect(await inTx(tx => readSessionProjectSelectionInTx(tx, { accountId: f.account.id, sessionId: target.sessionId })))
                .toMatchObject({ hasProject: false, workspaceRef: null });
        }
        expect(await f.access(f.signed({ operation: "read", ...f.target(f.sessionA.id) })))
            .toEqual({ ok: true, grants: [savedSecret] });
        expect(await select(targets[0])).toMatchObject({ ok: true });
    });

    it("lets the person bring the sign-in again that their encrypted Session began with, and only there with Full access", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        const { homeId } = await pairInstallation(f);
        const target = f.target(f.sessionA.id);
        const signInId = await inTx(tx => ensureOtherComputerSignInInTx(tx, f.account.id, target.machineId));
        await db.accountSignIn.update({ where: { id: signInId }, data: { createdAt: new Date(1) } });
        const place = { homeId, accountId: f.account.id, ...target };
        const { tokenEpoch } = await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: "e2ee" } });
        await db.session.update({ where: { id: target.sessionId }, data: { encryptionMode: "e2ee", runtimeMachineTarget: place } });
        const brought: MachineSessionSecretGrantV1 = { v: 1, kind: "session", ...target, credential: { kind: "requesterSignIn" }, sealedContent: "sealed-sign-in" };
        const lent = async (accountId = f.account.id) => (await inTx(tx => readSessionLentAccountsInTx(tx, { accountId, sessionId: target.sessionId })))?.subjects;
        const bring = (grants = [brought], accountId = f.account.id, presentUserIssuer = true, requesterSignInId?: string) => inTx(tx =>
            accessSessionSecretGrantsInTx(tx, { accountId, presentUserIssuer, requesterSignInIssuerEpoch: tokenEpoch }, { operation: "set", ...target, grants,
                ...(requesterSignInId ? { requesterSignInId } : {}) }));
        const read = () => f.access(f.signed({ operation: "read", ...target }));
        // The one from the start is still there.
        expect(await lent()).toBeUndefined();
        expect(await bring()).toMatchObject({ ok: false });

        await shareMachine(f, "restricted");
        expect(await inTx(tx => revokeAccountSignInInTx(tx, f.account.id, signInId))).toBe(true);
        expect(await lent()).toBeUndefined();
        expect(await bring()).toMatchObject({ ok: false });

        await shareMachine(f, "full");
        const { sealedContent: _sealed, ...subject } = brought;
        expect(await lent()).toEqual([subject]);
        expect(await lent(f.custodian.id)).toBeUndefined();
        expect(await bring([brought], f.custodian.id)).toMatchObject({ ok: false });
        // Neither an Agent nor a program brings it, and nothing travels beside it that the Session never had.
        expect(await bring([brought], f.account.id, false)).toMatchObject({ ok: false });
        expect(await bring([brought, f.savedSecretGrant(target.sessionId)])).toMatchObject({ ok: false });
        // Where the Session ran before, and a Session that isn't encrypted, get none.
        await db.session.update({ where: { id: target.sessionId }, data: { runtimeMachineTarget: { ...place, installationId: "installation-next" } } });
        expect(await bring()).toMatchObject({ ok: false });
        await db.session.update({ where: { id: target.sessionId }, data: { runtimeMachineTarget: place, encryptionMode: "plain" } });
        expect(await lent()).toBeUndefined();
        expect(await bring()).toMatchObject({ ok: false });
        await db.session.update({ where: { id: target.sessionId }, data: { encryptionMode: "e2ee" } });
        expect(await read()).toEqual({ ok: true, grants: [] });

        await db.machine.update({ where: { id: target.machineId }, data: {
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] },
                sessionInputAdmission: { protocolVersions: [1, 2] } },
        } });
        const localId = "waiting-for-renewal";
        const pending = await enqueuePendingMessage({
            actorUserId: f.account.id, authentication: createPresentUserSessionAccessAuthentication(),
            sessionId: target.sessionId, localId, targetMachineId: target.machineId, resumeWhenAvailable: true,
            requestedAction: { v: 1, kind: "send_now" }, content: { t: "encrypted", c: "opaque-message" },
            messageRole: "user",
        });
        expect(pending).toMatchObject({ ok: true, pendingCount: 1, activationTarget: {
            requestId: localId, machinePublication: { target: place },
        } });
        const currentSignInId = await inTx(tx => ensureOtherComputerSignInInTx(tx, f.account.id, target.machineId));
        await db.machine.create({ data: { id: "another-machine", accountId: f.custodian.id,
            installationId: "another-installation", metadata: "" } });
        const otherMachineSignIn = await inTx(tx => ensureOtherComputerSignInInTx(tx, f.account.id, "another-machine"));
        const otherAccountSignIn = await inTx(tx => ensureOtherComputerSignInInTx(tx, f.custodian.id, target.machineId));
        expect(await bring()).toMatchObject({ ok: false, error: "grant_invalid" });
        expect(await bring([brought], f.account.id, true, signInId)).toMatchObject({ ok: false, error: "grant_invalid" });
        expect(await bring([brought], f.account.id, true, otherAccountSignIn)).toMatchObject({ ok: false, error: "grant_invalid" });
        expect(await bring([brought], f.account.id, true, otherMachineSignIn)).toMatchObject({ ok: false, error: "grant_invalid" });
        const publish = vi.spyOn(eventRouter, "emitEphemeral");
        try {
            expect(await bring([brought], f.account.id, true, currentSignInId)).toEqual({ ok: true, grants: [brought] });
            await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({
                userId: f.custodian.id,
                payload: { type: "pending-activation-requested", target: place, requestId: localId,
                    requestedAt: expect.any(Number), pendingVersion: 1 },
                recipientFilter: { type: "machine-only", machineId: target.machineId },
            }));
        } finally {
            publish.mockRestore();
        }
        expect(await read()).toEqual({ ok: true, grants: [brought] });
        expect(await lent()).toBeUndefined();
        // After a reinstall, lowering access keeps the Restricted Session sign-in.
        await db.machine.update({ where: { id: target.machineId }, data: { installationId: "installation-next" } });
        await shareMachine(f, "restricted", true);
        expect(await endSignInWithoutFullMachineAccess({ machineId: target.machineId, subjectAccountId: f.account.id })).toBe(true);
        expect(await db.accountSignIn.findUnique({ where: { id: currentSignInId }, select: { kind: true } }))
            .toEqual({ kind: "restricted_session" });
        await db.machine.update({ where: { id: target.machineId }, data: { installationId: target.installationId } });
        expect(await read()).toEqual({ ok: true, grants: [] });
        expect(await db.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(brought) } })).toBeNull();

        await shareMachine(f, "full");
        const { listWaitingRequesterSignInRenewalsInTx } = await import('./sessionSecretGrants');
        const waitingSignIns = (accountId = f.account.id) => inTx(tx => listWaitingRequesterSignInRenewalsInTx(tx, accountId));
        const renewals = await waitingSignIns();
        expect(renewals).toMatchObject([{ sessionId: target.sessionId, restoredAt: expect.any(Number) }]);
        expect(await waitingSignIns(f.custodian.id)).toEqual([]);
        const renewedSignInId = await inTx(tx => ensureOtherComputerSignInInTx(tx, f.account.id, target.machineId));
        expect(await bring([brought], f.account.id, true, renewedSignInId)).toEqual({ ok: true, grants: [brought] });
        expect(await read()).toEqual({ ok: true, grants: [brought] });
        expect(await endAccountSignIn(f.account.id, async () => renewedSignInId)).toBe(true);
        expect(await read()).toEqual({ ok: true, grants: [] });
        expect(await waitingSignIns()).toEqual([]);
        const result = await listPendingMessages({ actorUserId: f.account.id, sessionId: target.sessionId,
            authentication: createPresentUserSessionAccessAuthentication() });
        expect(result).toMatchObject({ ok: true, pending: [expect.objectContaining({ localId,
            activationHoldReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 })] });
    });

    it("refuses a correctly signed read after the Session placement is removed", async () => {
        const f = await fixture();
        const target = f.target(f.sessionA.id);
        const grant = f.connectedGrant(f.sessionA.id);
        await seedGrant(grant);
        await db.accessKey.deleteMany({ where: { accountId: f.account.id, machineId: target.machineId, sessionId: target.sessionId } });

        expect(await f.access(f.signed({ operation: "read", ...target })))
            .toEqual({ ok: false, error: "machine_unavailable" });
    });

    it("deletes a Session's grants when it is archived or deleted and a Machine's when it is revoked", async () => {
        const f = await fixture();
        await seedGrant(f.savedSecretGrant(f.sessionA.id));
        await seedGrant(f.savedSecretGrant(f.sessionB.id));
        await db.machineSecretGrant.create({ data: { subjectKey: "environment-grant", kind: "connectorToken",
            machineId: f.machine.id, installationId: "installation-r", providerLocalId: "tunnel", connectorId: "c", contentEnvelope: "e" } });

        await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: f.sessionA.id, wasArchived: false, archivedAt: new Date() }));
        expect(await db.machineSecretGrant.count({ where: { sessionId: f.sessionA.id } })).toBe(0);
        expect(await db.machineSecretGrant.count({ where: { sessionId: f.sessionB.id } })).toBe(1);

        await seedGrant(f.connectedGrant(f.sessionB.id));
        await inTx(tx => revokeMachineInTx(tx, { accountId: f.account.id, machineId: f.machine.id }));
        expect(await db.machineSecretGrant.count({ where: { kind: "session" } })).toBe(0);
        // Deployment uses of the same carrier keep their own lifecycle.
        expect(await db.machineSecretGrant.count({ where: { subjectKey: "environment-grant" } })).toBe(1);

        const sessionC = await db.session.create({ data: { accountId: f.account.id, tag: "session-c", encryptionMode: "plain",
            metadata: "{}" }, select: { id: true } });
        await db.machine.update({ where: { id: f.machine.id }, data: { revokedAt: null, active: true } });
        await seedGrant(f.savedSecretGrant(sessionC.id));
        await db.session.delete({ where: { id: sessionC.id } });
        expect(await db.machineSecretGrant.count({ where: { kind: "session" } })).toBe(0);
    });
});

describe("Session Team credential grants on a Machine (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-session-team-grants-", initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "server_sealed" } });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    /** A member's Session that picked the Team's direct resource: on their own Restricted installation, or
     *  on the Full Machine of the Team's owner or of a friend outside the Team. */
    async function teamFixture(machineOwner: "member" | "teamOwner" | "outsider" = "member", deliveryMode: "direct" | "brokered" = "direct", pool = false) {
        const team = await createTeamDirectActionMaterialFixture({ deliveryMode, pool });
        const member = team.recipient;
        const reader = machineOwner === "member" ? member : machineOwner === "teamOwner" ? team.custodian
            : await db.account.create({ data: { encryptionMode: "plain" } });
        const keys = installationKeyPairFixture();
        const installationXWingPublicKey = (await createXWingDraft11Recipient(randomBytes(32))).publicKey;
        const machine = await db.machine.create({ data: { id: `machine-${crypto.randomUUID()}`, accountId: reader.id,
            metadata: encodePlainMachineStoredContent({ host: "machine-t", platform: "linux", happyCliVersion: "test",
                homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
            installationId: "installation-t", installationMlDsa65PublicKey: Buffer.from(keys.publicKey) } });
        const recoverySecret = randomBytes(32);
        const installationBinding = await signMachineInstallationBindingV1({
            payload: { v: 1, homeId: await getOrCreateServerIdentityId(), accountId: reader.id, machineId: machine.id,
                installationId: "installation-t", installationMlDsa65Pk: Buffer.from(keys.publicKey).toString("base64url"),
                installationXWingPk: Buffer.from(installationXWingPublicKey).toString("base64url") },
            recoverySecret, randomBytes,
            accountMlDsa65Pk: Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret))).toString("base64url"),
        });
        await db.machine.update({ where: { id: machine.id }, data: {
            accessClass: reader.id === member.id ? "restricted" : "full", installationBinding,
            installationXWingPublicKey: Buffer.from(installationXWingPublicKey) } });
        if (reader.id !== member.id) {
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: reader.id, machineId: machine.id,
                principal: { kind: "account", accountId: member.id }, level: "view", accessClass: "full" }))).toMatchObject({ kind: "saved" });
        }
        const session = await db.session.create({ data: { accountId: member.id, tag: `team-${crypto.randomUUID()}`,
            encryptionMode: "plain", metadata: "{}" }, select: { id: true } });
        await db.accessKey.create({ data: { accountId: member.id, machineId: machine.id, sessionId: session.id,
            data: "session-machine-binding" } });
        const slot = { kind: "connected_service_purpose" as const, purpose: team.purpose };
        /** Read-only cases: a row as stored, including a brokered one that `pick` never writes. */
        const insertPick = (deliveryMode: "direct" | "brokered") => db.sessionTeamCredentialBinding.create({ data: {
            sessionId: session.id, slotKind: `${slot.kind}:${deliveryMode}`,
            slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1(slot)),
            resourceId: team.resource.id, resourceRevision: team.resource.revision } });
        const target = { sessionId: session.id, machineId: machine.id, installationId: "installation-t" };
        const grant: MachineSessionSecretGrantV1 = { v: 1, kind: "session", ...target, sealedContent: "sealed-team-material",
            credential: { kind: "teamCredential", teamId: team.team.id, resourceId: team.resource.id,
                resourceRevision: team.resource.revision } };
        const { sealedContent: _sealed, ...subject } = grant;
        const signed = <T extends SessionSecretGrantMachineBodyV1>(body: T) => ({ ...body, proof: signMachineInstallationProof({
            payload: { version: 1, accountId: reader.id, machineId: machine.id, installationId: "installation-t",
                sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } },
            privateKey: keys.secretKey }) });
        const read = () => inTx(tx => accessSessionSecretGrantsInTx(tx, { accountId: member.id, presentUserIssuer: false,
            ...(reader.id !== member.id ? { installedReaderAccountId: reader.id } : {}) }, signed({ operation: "read", ...target })));
        const set = (issued = grant) => inTx(tx => accessSessionSecretGrantsInTx(tx, { accountId: member.id, presentUserIssuer: true },
            { operation: "set", ...target, grants: [issued] }));
        const sealTeamGrant = async (disclosedMember: typeof team.sourceAccount) => {
            const material = await inTx(tx => readCurrentTeamCredentialRecipientMaterialInTx(tx, {
                teamId: team.team.id, resourceId: team.resource.id, recipientAccountId: member.id, slot, disclosedMember,
                consumer: { kind: "session", sessionId: session.id },
                sessionAuthentication: team.input.sessionAuthentication, authentication: team.input.authentication,
            }));
            if (!material.ok || material.stored.t !== "plain") throw new Error("Expected current plain Team material");
            return sealMachineSessionSecretGrantV1({ subject, installationXWingPublicKey, randomBytes, sessionCipher: null,
                issuer: { homeId: await getOrCreateServerIdentityId(), accountId: member.id },
                content: { kind: "teamCredential", payload: material.stored.v } });
        };
        /** The member's own signed request records the pick through the Session binding owner. */
        const pick = (deliveryMode: "direct" | "brokered" = "direct", pickedSlot: SessionTeamCredentialSlotV1 = slot) => inTx(tx => accessSessionSecretGrantsInTx(tx, {
            accountId: member.id, presentUserIssuer: true,
            authentication: { env: process.env, authority: "present_user", authenticationEvidence: [] } },
            { operation: "pick", ...target, teamCredentialBindings: [{ v: 1, slot: pickedSlot, resourceId: team.resource.id,
                expectedResourceRevision: team.resource.revision, deliveryMode, teamId: team.team.id }] }));
        const seed = () => db.machineSecretGrant.create({ data: { subjectKey: machineSecretGrantStorageKey(grant), kind: "session",
            ...target, teamId: team.team.id, teamCredentialResourceId: team.resource.id,
            resourceRevision: team.resource.revision, contentEnvelope: grant.sealedContent } });
        return { team, member, reader, session, target, grant, subject, pick, insertPick, seed, read, set, sealTeamGrant };
    }

    it("releases a stored Team grant only while the member's direct pick is still current, with the owner's reason", async () => {
        const f = await teamFixture();
        expect(await f.pick()).toEqual({ ok: true, grants: [] });
        await f.seed();
        expect(await f.read()).toEqual({ ok: true, grants: [f.grant] });

        // A revision bump deletes no grant row; the Machine's next read is refused with the cause.
        await db.teamCredentialResource.update({ where: { id: f.team.resource.id }, data: { revision: { increment: 1 } } });
        expect(await f.read()).toEqual({ ok: true, grants: [], withheld: [{ subject: f.subject, reason: "resource_changed" }] });
        await db.teamCredentialResource.update({ where: { id: f.team.resource.id }, data: { revision: f.team.resource.revision } });

        // A member who left the Team after the start gets nothing on the next read.
        await db.teamMembership.delete({ where: { id: f.team.membership.id } });
        expect(await f.read()).toEqual({ ok: true, grants: [], withheld: [{ subject: f.subject, reason: "access_removed" }] });
    });

    it("keeps giving the same Team pool copy after its source account is renewed", async () => {
        const f = await teamFixture("member", "direct", true);
        const { primary } = f.team;
        expect(await f.pick()).toEqual({ ok: true, grants: [] });
        const original = await f.sealTeamGrant(primary.ref);
        expect(await f.set(original)).toEqual({ ok: true, grants: [original] });

        const renewed = await f.team.renewPrimary();
        expect(renewed.incarnation).toBe(primary.incarnation);
        expect(renewed.credentialRevision).not.toBe(primary.credentialRevision);

        expect(await f.read()).toEqual({ ok: true, grants: [original] });
    });

    it.each(["disconnected", "removed from the pool"] as const)("withholds a Team pool copy when its source is %s and accepts a fresh copy from the remaining member", async (change) => {
        const f = await teamFixture("member", "direct", true);
        const { primary, backup } = f.team;
        if (!backup) throw new Error("Expected a second pool member");
        expect(await f.pick()).toEqual({ ok: true, grants: [] });
        const original = await f.sealTeamGrant(primary.ref);
        expect(await f.set(original)).toEqual({ ok: true, grants: [original] });
        expect(await f.read()).toEqual({ ok: true, grants: [original] });

        if (change === "disconnected") {
            expect(await f.team.disconnectPrimary()).toEqual({ status: "deleted" });
        } else {
            expect(await f.team.removePrimaryFromPool()).toMatchObject({ status: "written" });
            const [source] = await inTx(tx => readQualifiedConnectedAccountSourceIdentitiesInTx(tx, [
                { accountId: f.team.custodian.id, ref: primary.ref },
            ]));
            expect(source).toMatchObject({ credentialRevision: primary.credentialRevision });
        }
        const replacement = await f.sealTeamGrant(backup.ref);
        expect(await f.read()).toEqual({ ok: true, grants: [], withheld: [{ subject: f.subject, reason: "source_replaced_or_missing" }] });
        expect(await f.set(original)).toEqual({ ok: false, error: "grant_invalid", reason: "source_replaced_or_missing" });
        expect(await f.set(replacement)).toEqual({ ok: true, grants: [replacement] });
        expect(await f.read()).toEqual({ ok: true, grants: [replacement] });
    });

    it("releases a member's Team grant to a Machine whose owner is outside the Team", async () => {
        const f = await teamFixture("outsider");
        await f.insertPick("direct");
        await f.seed();
        expect(await db.teamMembership.count({ where: { teamId: f.team.team.id, accountId: f.reader.id } })).toBe(0);
        expect(await f.read()).toEqual({ ok: true, grants: [f.grant] });

        // The Team's own rule decided when the start picked it; Restricted access takes nothing back.
        await db.machine.update({ where: { id: f.target.machineId }, data: { accessClass: "restricted" } });
        expect(await f.read()).toEqual({ ok: true, grants: [f.grant] });
    });

    it("withholds a removed member's Team grant even when the Machine's owner is still in the Team", async () => {
        const f = await teamFixture("teamOwner");
        await f.insertPick("direct");
        await f.seed();
        expect(await f.read()).toEqual({ ok: true, grants: [f.grant] });

        await db.teamMembership.delete({ where: { id: f.team.membership.id } });
        expect(await db.teamMembership.count({ where: { teamId: f.team.team.id, accountId: f.reader.id } })).toBe(1);
        expect(await f.read()).toEqual({ ok: true, grants: [], withheld: [{ subject: f.subject, reason: "access_removed" }] });
    });

    it("withholds a Team grant whose Session pick is brokered", async () => {
        const f = await teamFixture();
        await f.insertPick("brokered");
        await f.seed();
        expect(await f.read()).toEqual({ ok: true, grants: [], withheld: [{ subject: f.subject, reason: "binding_missing" }] });
    });

    it("records the member's direct pick through their own request and sets a Team grant only against it", async () => {
        const unpicked = await teamFixture();
        expect(await unpicked.set()).toEqual({ ok: false, error: "grant_invalid", reason: "binding_missing" });
        // Brokered Team credentials stay with the broker: no row, so no grant.
        expect(await unpicked.pick("brokered")).toEqual({ ok: false, error: "grant_invalid" });
        expect(await db.sessionTeamCredentialBinding.count({ where: { sessionId: unpicked.session.id } })).toBe(0);
        expect(await db.machineSecretGrant.count({ where: unpicked.target })).toBe(0);

        // A Team model is recorded either way: a direct one takes its grant, a brokered one is reached with the member's sign-in.
        const model = await teamFixture();
        expect(await model.pick("direct", { kind: "provider_model" })).toEqual({ ok: true, grants: [] });
        expect(await model.set()).toEqual({ ok: true, grants: [model.grant] });
        const brokeredModel = await teamFixture("member", "brokered");
        expect(await brokeredModel.pick("brokered", { kind: "provider_model" })).toEqual({ ok: true, grants: [] });
        expect(await db.sessionTeamCredentialBinding.findMany({ where: { sessionId: brokeredModel.session.id }, select: { slotKind: true } }))
            .toEqual([{ slotKind: "provider_model:brokered" }]);

        const removed = await teamFixture();
        expect(await removed.pick()).toEqual({ ok: true, grants: [] });
        await db.teamMembership.delete({ where: { id: removed.team.membership.id } });
        expect(await removed.set()).toEqual({ ok: false, error: "grant_invalid", reason: "access_removed" });
        expect(await db.machineSecretGrant.count({ where: removed.target })).toBe(0);
        const gone = await teamFixture();
        await db.teamMembership.delete({ where: { id: gone.team.membership.id } });
        expect(await gone.pick()).toEqual({ ok: false, error: "grant_invalid", reason: "access_removed" });
        expect(await db.sessionTeamCredentialBinding.count({ where: { sessionId: gone.session.id } })).toBe(0);

        const f = await teamFixture();
        expect(await f.pick()).toEqual({ ok: true, grants: [] });
        expect(await db.sessionTeamCredentialBinding.findMany({ where: { sessionId: f.session.id },
            select: { slotKind: true, resourceId: true, resourceRevision: true } }))
            .toEqual([{ slotKind: "connected_service_purpose:direct", resourceId: f.team.resource.id, resourceRevision: f.team.resource.revision }]);
        expect(await f.set()).toEqual({ ok: true, grants: [f.grant] });
        expect(await db.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(f.grant) },
            select: { resourceId: true, teamId: true, teamCredentialResourceId: true, resourceRevision: true } }))
            .toEqual({ resourceId: null, teamId: f.team.team.id, teamCredentialResourceId: f.team.resource.id,
                resourceRevision: f.team.resource.revision });
        expect(await f.read()).toEqual({ ok: true, grants: [f.grant] });
    });
});
