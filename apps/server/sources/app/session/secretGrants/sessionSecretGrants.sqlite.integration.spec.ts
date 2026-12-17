import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, signMachineInstallationProof } from "@happier-dev/protocol";
import {
    computeSessionSecretGrantRequestDigestV1,
    openMachineSessionSecretGrantV1,
    sealMachineSessionSecretGrantV1,
    SessionSecretGrantResultV1Schema,
    type SessionSecretGrantMachineBodyV1,
    type SessionSecretGrantRequestV1,
} from "@happier-dev/protocol/deployments/machineSessionSecretGrantV1";
import type { MachineSessionSecretGrantV1 } from "@happier-dev/protocol/deployments/machineSecretGrantV1";
import { deriveAccountMlDsa65PublicKey } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { signMachineInstallationBindingV1 } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";

import { createSavedSecretResourceInTx, updateSavedSecretResourceInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { mutateQualifiedConnectedServiceCredential } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { sessionRoutes } from "@/app/api/routes/session/sessionRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { machineSecretGrantStorageKey } from "@/app/deployments/environmentSecretGrantRepository";
import { setMachineAccessGrantInTx } from "@/app/machines/machineAccess";
import { revokeMachineInTx } from "@/app/machines/machineMutations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { transitionSessionArchiveStateInTx } from "@/app/session/archive/transitionSessionArchiveStateInTx";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import {
    accessSessionSecretGrantsInTx,
    listSessionRefreshImportsInTx,
    settleSessionRefreshImportInTx,
} from "./sessionSecretGrants";


describe("Session-scoped Machine secret grants (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-session-secret-grants-", initAuth: true, initEncrypt: true });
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

    async function fixture(shared = false) {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
        const custodian = shared
            ? await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } }) : account;
        const keys = tweetnacl.sign.keyPair();
        const machine = await db.machine.create({ data: { id: "machine-r", accountId: custodian.id,
            metadata: encodePlainMachineStoredContent({ host: "machine-r", platform: "linux", happyCliVersion: "test",
                homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
            installationId: "installation-r", installationPublicKey: Buffer.from(keys.publicKey) } });
        const resource = await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: account.id, resourceId: "resource-1", displayName: "Token", kind: "token",
            encryptionMode: "plain",
            storedContent: { t: "plain", v: { v: 1, name: "Token", kind: "token", value: "selected-session-test-value" } },
        }));
        expect(resource).toEqual({ ok: true, value: { resourceId: "resource-1", revision: 1 } });
        const sessionFor = (tag: string) => db.session.create({
            data: { accountId: account.id, tag, encryptionMode: "plain", metadata: "{}" }, select: { id: true } });
        const [sessionA, sessionB] = [await sessionFor("session-a"), await sessionFor("session-b")];
        const target = (sessionId: string) => ({ sessionId, machineId: machine.id, installationId: "installation-r" });
        const admit = (sessionId: string) => db.accessKey.create({ data: {
            accountId: account.id, machineId: machine.id, sessionId, data: "session-machine-binding",
        } });
        await Promise.all([admit(sessionA.id), admit(sessionB.id)]);
        const savedSecretGrant = (sessionId: string): MachineSessionSecretGrantV1 => ({ v: 1, kind: "session",
            ...target(sessionId), credential: { kind: "savedSecret", resourceId: "resource-1", resourceRevision: 1 },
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
        const connectAccount = async () => expect((await mutateQualifiedConnectedServiceCredential({ accountId: account.id,
            ref: connectedGrant(sessionA.id).credential.kind === "connectedService"
                ? { service: { pluginId: "example.oauth", localId: "mail" }, accountId: "acct-1" } : never(),
            expectedCredentialRevision: null, authenticationModeId: "token", content: { t: "plain", v: { token: "member-token" } },
            metadata: { displayName: "Mail", scopes: [], providerIdentity: { accountId: "provider-member" } } })).status).toBe("written");
        return { account, custodian, machine, sessionA, sessionB, target, savedSecretGrant, connectedGrant, signed, access, connectAccount };
    }

    function never(): never {
        throw new Error("unreachable");
    }

    async function shareMachine(f: Awaited<ReturnType<typeof fixture>>, accessClass: "full" | "restricted") {
        for (const [fromUserId, toUserId] of [[f.custodian.id, f.account.id], [f.account.id, f.custodian.id]]) {
            await db.userRelationship.upsert({ where: { fromUserId_toUserId: { fromUserId, toUserId } },
                create: { fromUserId, toUserId, status: "friend" }, update: {} });
        }
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: f.custodian.id, machineId: f.machine.id,
            principal: { kind: "account", accountId: f.account.id }, level: "view", accessClass,
        }))).toMatchObject({ kind: "saved" });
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
        const issuer = { homeId: await getOrCreateServerIdentityId(), accountId: f.account.id };
        const recoverySecret = randomBytes(32);
        const accountMlDsa65Pk = Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)))
            .toString("base64url");
        const installationBinding = await signMachineInstallationBindingV1({
            payload: { v: 1, homeId: issuer.homeId, accountId: f.custodian.id, machineId: target.machineId, installationId: target.installationId,
                installationEd25519Pk: Buffer.from(f.machine.installationPublicKey!).toString("base64url"),
                installationXWingPk: Buffer.from(installationXWingPublicKey).toString("base64url") },
            recoverySecret, accountMlDsa65Pk, randomBytes,
        });
        await db.machine.update({ where: { id: target.machineId }, data: {
            accessClass: "restricted", installationBinding, installationXWingPublicKey: Buffer.from(installationXWingPublicKey),
        } });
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
        const sealSavedSecret = (resourceRevision: number) => sealMachineSessionSecretGrantV1({ issuer, installationXWingPublicKey, randomBytes,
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
            const issued = await send(issue);
            expect(issued.statusCode, issued.body).toBe(200);
            expect(SessionSecretGrantResultV1Schema.parse(issued.json())).toEqual({ ok: true, grants: [grant] });
            expect((await send(issue, automation)).statusCode).toBe(403);
            expect((await send({ ...issue, grants: [await sealSavedSecret(2)] })).statusCode).toBe(400);
            if (placement === "shared") {
                // Restricted: none of the person's sign-ins go to another person's Machine, only what a Saved Secret holds.
                await f.connectAccount();
                const connected = await sealMachineSessionSecretGrantV1({ issuer, installationXWingPublicKey, randomBytes,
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
            expect(await openMachineSessionSecretGrantV1({ issuer, ...target, grant: decoded.grants[0], installationXWingSeed }))
                .toEqual({ kind: "savedSecret", value: "selected-session-test-value" });
            const other = await send(f.signed({ operation: "read", ...f.target(f.sessionB.id) }));
            expect(other.json()).toEqual({ ok: true, grants: [] });
        }, { authentication: "real" });
    });

    it("stops giving a teammate's Machine the person's sign-ins once either side is Restricted", async () => {
        const f = await fixture(true);
        await shareMachine(f, "full");
        const target = f.target(f.sessionA.id);
        const saved = f.savedSecretGrant(f.sessionA.id);
        const connected = f.connectedGrant(f.sessionA.id);
        await seedGrant(saved);
        await seedGrant(connected);
        const read = () => f.access(f.signed({ operation: "read", ...target }));
        const refresh = () => f.access(f.signed({ operation: "refresh", ...target,
            grant: f.connectedGrant(f.sessionA.id, "sealed-oauth-refreshed"), accountRefreshEnvelope: "account-envelope" }));
        expect(await read()).toEqual({ ok: true, grants: expect.arrayContaining([saved, connected]) });

        // The sharer lowers the person's grant mid-Session.
        await shareMachine(f, "restricted");
        expect(await read()).toEqual({ ok: true, grants: [saved] });
        expect(await refresh()).toEqual({ ok: false, error: "machine_unavailable" });
        expect(await db.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(connected) },
            select: { contentEnvelope: true, accountRefreshEnvelope: true } }))
            .toEqual({ contentEnvelope: connected.sealedContent, accountRefreshEnvelope: null });

        // The Machine's owner makes the Machine itself Restricted.
        await shareMachine(f, "full");
        expect(await read()).toEqual({ ok: true, grants: expect.arrayContaining([saved, connected]) });
        await db.machine.update({ where: { id: f.machine.id }, data: { accessClass: "restricted" } });
        expect(await read()).toEqual({ ok: true, grants: [saved] });
        expect(await refresh()).toEqual({ ok: false, error: "machine_unavailable" });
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

    it("lets the Machine replace its own refreshed grant and hands the Account copy to the trusted importer", async () => {
        const f = await fixture();
        await seedGrant(f.savedSecretGrant(f.sessionA.id));
        await seedGrant(f.connectedGrant(f.sessionA.id));
        const refreshed = f.connectedGrant(f.sessionA.id, "sealed-oauth-refreshed");
        expect(await f.access(f.signed({ operation: "refresh", ...f.target(f.sessionA.id), grant: refreshed,
            accountRefreshEnvelope: "account-envelope-1" }))).toMatchObject({ ok: true });
        const read = await f.access(f.signed({ operation: "read", ...f.target(f.sessionA.id) }));
        expect(read.ok && read.grants.map(grant => grant.sealedContent)).toContain("sealed-oauth-refreshed");

        // Refresh applies only to an existing connected-service grant of this exact Session.
        expect(await f.access(f.signed({ operation: "refresh", ...f.target(f.sessionB.id),
            grant: f.connectedGrant(f.sessionB.id), accountRefreshEnvelope: "x" }))).toEqual({ ok: false, error: "grant_missing" });
        expect(await f.access(f.signed({ operation: "refresh", ...f.target(f.sessionA.id),
            grant: f.savedSecretGrant(f.sessionA.id), accountRefreshEnvelope: "x" }))).toEqual({ ok: false, error: "grant_invalid" });

        const imports = await inTx(tx => listSessionRefreshImportsInTx(tx, f.account.id));
        expect(imports).toEqual([{ subject: expect.objectContaining({ sessionId: f.sessionA.id }), accountRefreshEnvelope: "account-envelope-1" }]);
        // Settlement is a compare-and-clear: a newer refresh is never dropped by an older import.
        expect(await inTx(tx => settleSessionRefreshImportInTx(tx, f.account.id, { ...imports[0]!, accountRefreshEnvelope: "stale" })))
            .toBe(false);
        expect(await inTx(tx => settleSessionRefreshImportInTx(tx, f.account.id, imports[0]!))).toBe(true);
        expect(await inTx(tx => listSessionRefreshImportsInTx(tx, f.account.id))).toEqual([]);
    });

    it("refuses a correctly signed read and refresh after the Session placement is removed", async () => {
        const f = await fixture();
        const target = f.target(f.sessionA.id);
        const grant = f.connectedGrant(f.sessionA.id);
        await seedGrant(grant);
        await db.accessKey.deleteMany({ where: { accountId: f.account.id, machineId: target.machineId, sessionId: target.sessionId } });

        expect(await f.access(f.signed({ operation: "read", ...target })))
            .toEqual({ ok: false, error: "machine_unavailable" });
        expect(await f.access(f.signed({ operation: "refresh", ...target, grant: { ...grant, sealedContent: "replacement" },
            accountRefreshEnvelope: "write-back" }))).toEqual({ ok: false, error: "machine_unavailable" });
        expect(await db.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(grant) },
            select: { contentEnvelope: true, accountRefreshEnvelope: true } }))
            .toEqual({ contentEnvelope: grant.sealedContent, accountRefreshEnvelope: null });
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
