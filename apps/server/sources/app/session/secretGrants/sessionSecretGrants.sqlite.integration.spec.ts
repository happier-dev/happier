import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, signMachineInstallationProof } from "@happier-dev/protocol";
import {
    computeSessionSecretGrantRequestDigestV1,
    type SessionSecretGrantMachineBodyV1,
} from "@happier-dev/protocol/deployments/machineSessionSecretGrantV1";
import type { MachineSessionSecretGrantV1 } from "@happier-dev/protocol/deployments/machineSecretGrantV1";

import { machineSecretGrantStorageKey } from "@/app/deployments/environmentSecretGrantRepository";
import { revokeMachineInTx } from "@/app/machines/machineMutations";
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
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-session-secret-grants-", initAuth: false });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.machineSecretGrant.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function fixture() {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
        const keys = tweetnacl.sign.keyPair();
        const machine = await db.machine.create({ data: { id: "machine-r", accountId: account.id,
            metadata: encodePlainMachineStoredContent({ host: "machine-r" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: "installation-r", installationPublicKey: Buffer.from(keys.publicKey) } });
        await db.savedSecretResource.create({ data: { id: "resource-1", ownerAccountId: account.id, displayName: "Token",
            kind: "secret", encryptionMode: "plain", storedContent: "{}" } });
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
            payload: { version: 1, accountId: account.id, machineId: machine.id, installationId: "installation-r",
                sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } },
            privateKey: keys.secretKey }) });
        const access = (request: Parameters<typeof accessSessionSecretGrantsInTx>[2]) =>
            inTx(tx => accessSessionSecretGrantsInTx(tx, account.id, request));
        return { account, machine, sessionA, sessionB, target, savedSecretGrant, connectedGrant, signed, access };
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

    it("refuses issuance until an authenticated Session-start issuer is available", async () => {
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
