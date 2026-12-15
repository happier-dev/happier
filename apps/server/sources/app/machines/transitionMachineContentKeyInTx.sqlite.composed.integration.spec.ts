import { decodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';
import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { sealEncryptedDataKeyEnvelopeV1, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent, decodePlainMachineStoredContent, computeContentPublicKeyFingerprint, signMachineInstallationProof } from "@happier-dev/protocol";
import predecessor from "../../../../cli/src/api/machine/machineLegacyContent.predecessor.fixture.json";
import plainPredecessor from "../../../../cli/src/api/machine/machinePlainContent.current02.fixture.json";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { randomBytes } from "node:crypto";
import { encryptWithDataKey, decryptWithDataKey } from "../../../../cli/src/api/encryption";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { eventRouter } from "@/app/events/eventRouter";

import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { inTx } from "@/storage/inTx";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { computeMachineContentRootRequestIdV1, createMachineContentRootDirectAcknowledgementInputV1,
    signMachineContentRootRequestV1, type MachineContentRootUpgradeSlotV1 } from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";

async function readyContentRoot(accountId: string, machineId: string, installationId: string,
    installation: tweetnacl.SignKeyPair, currentRecipient: Awaited<ReturnType<typeof createRotatedE2eeAccount>>['currentRecipient']) {
    const homeId = await getOrCreateServerIdentityId();
    const encode = (value: Uint8Array) => Buffer.from(value).toString('base64url');
        const request = { v: 1 as const, homeId, accountId, machineId, installationId, signInId: null,
            installationEd25519Pk: encode(installation.publicKey), xwingPk: encode(currentRecipient.publicKey) };
        const acknowledgement = { v: 1 as const, requestId: computeMachineContentRootRequestIdV1(request),
            accountXWingPk: encode(currentRecipient.publicKey), source: "local-recovery" as const };
        const ready = { phase: "ready", request: { op: "request", request,
            installationSignature: signMachineContentRootRequestV1(request, installation.secretKey) }, acknowledgement,
            installationSignature: encode(tweetnacl.sign.detached(createMachineContentRootDirectAcknowledgementInputV1(acknowledgement),
                installation.secretKey)) } satisfies MachineContentRootUpgradeSlotV1;
    return ready;
}

const writer = vi.hoisted(() => ({ active: false }));

describe("Machine content key transition (real route and SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-machine-key-transition-", initAuth: false });
    }, 120_000);
    afterEach(async () => { writer.active = false; vi.restoreAllMocks(); await db.machine.deleteMany(); await db.account.deleteMany(); });
    afterAll(async () => { if (harness) await harness.close(); });

    it("commits the complete basis once, identifies post-state on replay and leaves all content untouched on a stale envelope", async () => {
        const { accountId, retiredContent, currentRecipient } = await createRotatedE2eeAccount();
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
        const installation = tweetnacl.sign.keyPair();
        const installationId = randomUUID();
        const target = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId);
        if (!target) throw new Error('Expected the current owner recipient');
        const oldKey = randomBytes(32);
        const nextKey = randomBytes(32);
        const content = { host: "old-host", displayName: "User edit", finitePolicyV1: { accepting: false, runAtMost: 2 } };
        const daemonState = { status: "running", pid: 42 };
        const seal = (key: Uint8Array) => sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key, recipientPublicKey: retiredContent.publicKey, randomBytes });
        const encode = (value: unknown, key: Uint8Array) => Buffer.from(encryptWithDataKey(value, key)).toString("base64");
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId, installationPublicKey: installation.publicKey, metadata: encode(content, oldKey), metadataVersion: 2,
            daemonState: encode(daemonState, oldKey), daemonStateVersion: 3, dataEncryptionKey: seal(oldKey),
        } });
        await db.machine.update({ where: { id: machine.id }, data: {
            contentRootUpgradeV1: await readyContentRoot(accountId, machine.id, installationId, installation, currentRecipient),
        } });
        const proposal = await sealAccountRecipientDataKey({ purpose: 'machine', dataKey: nextKey,
            recipient: { kind: 'other', recipient: target.recipient }, randomBytes });
        const expected = { dataEncryptionKey: Buffer.from(machine.dataEncryptionKey!).toString("base64"), metadataVersion: 2, daemonStateVersion: 3 };
        const next = { dataEncryptionKey: proposal.encryptedDataKey, metadata: encode(content, nextKey), daemonState: encode(daemonState, nextKey) };
        // Observe the real producer at its socket transport boundary; owner/serialization logic stays real.
        const published = vi.spyOn(eventRouter, "emitUpdate");
        await withAuthenticatedTestApp(machinesRoutes, async (app) => {
            const send = (body: unknown, userId = account.id) => app.inject({ method: "POST", url: `/v1/machines/${machine.id}/content-key/transition`, headers: { "x-test-user-id": userId }, payload: { ...body as Record<string, unknown>, recipientContentPublicKeyFingerprint: proposal.recipientContentPublicKeyFingerprint } });
            const foreign = await db.account.create({ data: { encryptionMode: "plain" } });
            expect((await send({ machineId: machine.id, expected, next }, foreign.id)).json()).toEqual({ kind: "refused", code: "forbidden" });
            const committed = await send({ machineId: machine.id, expected, next });
            expect(committed.statusCode).toBe(200);
            expect(committed.json()).toMatchObject({ kind: "committed", machine: { ...next, metadataVersion: 3, daemonStateVersion: 4 } });
            const stored = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
            const decoded = decodeMachineStoredContent(stored);
            expect(decryptWithDataKey(Buffer.from(decoded.metadata, "base64"), nextKey)).toEqual(content);
            expect(decryptWithDataKey(Buffer.from(decoded.daemonState!, "base64"), nextKey)).toEqual(daemonState);
            expect(published.mock.calls.map(([event]) => event.payload.body).filter((body) => body.t === "update-machine")).toEqual([
                expect.objectContaining({ machineId: machine.id, dataEncryptionKey: next.dataEncryptionKey,
                    keyBasis: { dataEncryptionKey: next.dataEncryptionKey, metadataVersion: 3, daemonStateVersion: 4 },
                    metadata: { value: next.metadata, version: 3 }, daemonState: { value: next.daemonState, version: 4 } }),
            ]);
            // Lost acknowledgement recovery observes exact ciphertext and revisions, without re-publishing the proposal.
            const current = await app.inject({ method: "GET", url: `/v1/machines/${machine.id}`, headers: { "x-test-user-id": account.id } });
            expect(current.json().machine).toMatchObject({ ...next, metadataVersion: 3, daemonStateVersion: 4 });
            const stale = await send({ machineId: machine.id, expected: { ...expected, metadataVersion: 3, daemonStateVersion: 4 }, next: { ...next, metadata: "stale" } });
            expect(stale.json()).toEqual({ kind: "conflict", current: { dataEncryptionKey: next.dataEncryptionKey, metadataVersion: 3, daemonStateVersion: 4 } });
            const replay = await send({ machineId: machine.id, expected, next });
            expect(replay.json().kind).toBe("conflict");
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toEqual(stored);
            expect((await send({ machineId: "another-id", expected, next })).statusCode).toBe(400);
        });
    });

    it("commits an admitted protected proposal only for the current recipient after installation acknowledgement", async () => {
        writer.active = true;
        const { accountId, retiredContent, currentRecipient } = await createRotatedE2eeAccount();
        const homeId = await getOrCreateServerIdentityId();
        const installation = tweetnacl.sign.keyPair();
        const machineId = randomUUID();
        const installationId = randomUUID();
        const key = randomBytes(32);
        const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
        const oldEnvelope = sealEncryptedDataKeyEnvelopeV1({ purpose: "machine", suite: "legacy", dataKey: key,
            recipientPublicKey: retiredContent.publicKey, randomBytes });
        const dataEncryptionKey = Buffer.from(oldEnvelope).toString("base64");
        const metadata = Buffer.from(encryptWithDataKey({ host: "machine" }, key)).toString("base64");
        const machine = await db.machine.create({ data: { id: machineId, accountId, metadata,
            dataEncryptionKey: Buffer.from(oldEnvelope), installationId, installationPublicKey: installation.publicKey } });
        const ready = await readyContentRoot(accountId, machineId, installationId, installation, currentRecipient);
        const path = `/v1/machines/${machineId}/content-key/transition`;
        const headers = { "x-test-user-id": accountId };
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const snapshot = await app.inject({ method: "GET", url: path, headers });
            expect(snapshot.statusCode, snapshot.body).toBe(200);
            const recipient = await resolveVerifiedResourceRecipientV1({ ...snapshot.json().accountRecipient, homeId, accountId });
            if (!recipient) throw new Error("Expected Home's independently qualified current recipient");
            const sealed = await sealAccountRecipientDataKey({ purpose: "machine", dataKey: key, recipient: { kind: "other", recipient }, randomBytes });
            const send = (envelope: string, fingerprint?: string) => app.inject({ method: "POST", url: path, headers, payload: {
                machineId, expected: { dataEncryptionKey, metadataVersion: machine.metadataVersion, daemonStateVersion: machine.daemonStateVersion },
                next: { dataEncryptionKey: envelope, metadata, daemonState: null },
                ...(fingerprint ? { recipientContentPublicKeyFingerprint: fingerprint } : {}),
            } });
            const refusal = { kind: "refused", code: "encryption_material_unavailable" };
            const envelope = sealed.encryptedDataKey;
            expect((await send(envelope, recipient.bindingFingerprint)).json()).toEqual(refusal);
            await db.machine.update({ where: { id: machineId }, data: { contentRootUpgradeV1: ready } });
            expect((await send(envelope, computeContentPublicKeyFingerprint(randomBytes(32)))).json()).toEqual(refusal);
            expect((await send(dataEncryptionKey)).json()).toEqual(refusal);
            expect((await db.machine.findUniqueOrThrow({ where: { id: machineId } })).metadataVersion).toBe(machine.metadataVersion);
            expect((await send(envelope, recipient.bindingFingerprint)).json()).toMatchObject({ kind: "committed", machine: { dataEncryptionKey: envelope } });
        });
    });

    it("reads actual current 0.2 plain Machine carriers without a database mode column or key migration", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const source = plainPredecessor.machine;
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, metadata: source.metadata,
            metadataVersion: source.metadataVersion, daemonState: source.daemonState,
            daemonStateVersion: source.daemonStateVersion,
            dataEncryptionKey: Buffer.from(source.dataEncryptionKey, "base64"),
        } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: "GET", url: `/v1/machines/${machine.id}`,
                headers: { "x-test-user-id": account.id,
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } });
            expect(response.statusCode).toBe(200);
            expect(response.json().machine).toMatchObject({ storageMode: "plain", metadata: source.metadata,
                daemonState: source.daemonState, dataEncryptionKey: source.dataEncryptionKey,
                access: { resourceMode: "plain", accessState: "ready" },
                keyBasis: { dataEncryptionKey: source.dataEncryptionKey,
                    metadataVersion: source.metadataVersion, daemonStateVersion: source.daemonStateVersion } });
            expect(decodePlainMachineStoredContent(response.json().machine.metadata)).toEqual(plainPredecessor.metadata);
            expect(decodePlainMachineStoredContent(response.json().machine.daemonState)).toEqual(plainPredecessor.daemonState);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toEqual(machine);
        });
    });

    it("recovers an already-plain Account's predecessor Machine through its own exact snapshot and whole-content CAS", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const foreign = await db.account.create({ data: { encryptionMode: "plain" } });
        const fixture = predecessor.rows.find(row => row.credentialKind === "dataKey")!;
        const installation = tweetnacl.sign.keyPair();
        const installationId = randomUUID();
        const contentPublicKeyFingerprint = computeContentPublicKeyFingerprint(randomBytes(32));
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, metadata: fixture.machine.metadata,
            metadataVersion: 4, daemonState: fixture.machine.daemonState, daemonStateVersion: 3,
            dataEncryptionKey: Buffer.from(fixture.machine.dataEncryptionKey!, "base64"),
            contentPublicKeyFingerprint, installationId, installationPublicKey: new Uint8Array(installation.publicKey),
        } });
        const expected = { dataEncryptionKey: fixture.machine.dataEncryptionKey, metadataVersion: 4, daemonStateVersion: 3 };
        const next = { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            metadata: encodePlainMachineStoredContent(predecessor.openedMetadata),
            daemonState: encodePlainMachineStoredContent(predecessor.openedDaemonState) };
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const path = `/v1/machines/${machine.id}/content-key/transition`;
            const snapshot = await app.inject({ method: "GET", url: path, headers: { "x-test-user-id": account.id } });
            expect(snapshot.statusCode).toBe(200);
            expect(snapshot.json().machine).toMatchObject({ metadata: machine.metadata, daemonState: machine.daemonState,
                dataEncryptionKey: expected.dataEncryptionKey, keyBasis: expected, storageMode: "e2ee" });
            expect((await app.inject({ method: "GET", url: path, headers: { "x-test-user-id": foreign.id } })).statusCode).toBe(404);
            const send = (body: unknown) => app.inject({ method: "POST", url: path,
                headers: { "x-test-user-id": account.id }, payload: body });
            const stale = await send({ machineId: machine.id, expected: { ...expected, dataEncryptionKey: null }, next });
            expect(stale.json()).toEqual({ kind: "conflict", current: expected });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toEqual(machine);
            const wrong = await send({ machineId: machine.id, expected, next: { ...next, daemonState: machine.daemonState } });
            expect(wrong.json()).toEqual({ kind: "refused", code: "machine_storage_mode_mismatch" });
            const committed = await send({ machineId: machine.id, expected, next });
            expect(committed.json()).toMatchObject({ kind: "committed", machine: { ...next, storageMode: "plain",
                metadataVersion: 5, daemonStateVersion: 4, contentPublicKeyFingerprint: null } });
            const stored = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
            expect(decodePlainMachineStoredContent(stored.metadata)).toEqual(predecessor.openedMetadata);
            expect(decodePlainMachineStoredContent(stored.daemonState!)).toEqual(predecessor.openedDaemonState);
            expect((await send({ machineId: machine.id, expected, next })).json()).toMatchObject({ kind: "conflict" });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toEqual(stored);
            const repeated = await app.inject({ method: "POST", url: "/v1/machines", headers: {
                "x-test-user-id": account.id,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            }, payload: {
                id: machine.id, ...next, installationId,
                installationPublicKey: Buffer.from(installation.publicKey).toString("base64url"),
                contentPublicKeyFingerprint,
                installationProof: signMachineInstallationProof({
                    payload: { version: 1, installationId, machineId: machine.id, accountId: account.id, contentPublicKeyFingerprint },
                    privateKey: installation.secretKey,
                }),
            } });
            expect(repeated.statusCode, repeated.body).toBe(200);
            expect(repeated.json().machine).toMatchObject({ contentPublicKeyFingerprint: null, installationId });
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toEqual(stored);
        });
    });

    it.each(["plain", "e2ee"] as const)("stores the content-key pin only for %s Machine content after verifying the complete signed proof", async (mode) => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: mode } });
        const installation = tweetnacl.sign.keyPair();
        const installationId = randomUUID();
        const machineId = randomUUID();
        const contentPublicKeyFingerprint = computeContentPublicKeyFingerprint(randomBytes(32));
        const proposal = {
            id: machineId, installationId,
            metadata: mode === "plain" ? encodePlainMachineStoredContent({ host: "plain" }) : "encrypted-metadata",
            dataEncryptionKey: mode === "plain" ? MACHINE_PLAIN_DATA_KEY_MARKER : null,
            installationPublicKey: Buffer.from(installation.publicKey).toString("base64url"),
            contentPublicKeyFingerprint,
            installationProof: signMachineInstallationProof({
                payload: { version: 1, installationId, machineId, accountId: account.id, contentPublicKeyFingerprint },
                privateKey: installation.secretKey,
            }),
        };
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const register = (payload: unknown) => app.inject({ method: "POST", url: "/v1/machines", headers: {
                "x-test-user-id": account.id,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            }, payload });
            const forged = await register({ ...proposal, contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(randomBytes(32)) });
            expect(forged.statusCode).toBe(400);
            expect(forged.json()).toMatchObject({ reason: "installation_proof_invalid" });
            expect(await db.machine.count({ where: { id: machineId } })).toBe(0);
            const created = await register(proposal);
            expect(created.statusCode, created.body).toBe(200);
            const expectedFingerprint = mode === "plain" ? null : contentPublicKeyFingerprint;
            expect(created.json().machine).toMatchObject({ contentPublicKeyFingerprint: expectedFingerprint, installationId });
            const stored = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
            expect(stored.contentPublicKeyFingerprint).toBe(expectedFingerprint);
            expect(stored.installationPublicKey).toEqual(installation.publicKey);
            if (mode === "e2ee") {
                await db.machine.update({ where: { id: machineId }, data: { contentPublicKeyFingerprint: null } });
                const repeated = await register(proposal);
                expect(repeated.statusCode, repeated.body).toBe(200);
                expect((await db.machine.findUniqueOrThrow({ where: { id: machineId } })).contentPublicKeyFingerprint).toBe(contentPublicKeyFingerprint);
            }
        });
    });

    it("clears an obsolete plain pin after verifying a different valid historical signed fingerprint", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const installation = tweetnacl.sign.keyPair();
        const installationId = randomUUID();
        const incomingFingerprint = computeContentPublicKeyFingerprint(randomBytes(32));
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, metadata: encodePlainMachineStoredContent({ host: "plain" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
            installationId, installationPublicKey: new Uint8Array(installation.publicKey),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(randomBytes(32)),
        } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: "POST", url: "/v1/machines", headers: {
                "x-test-user-id": account.id,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            }, payload: {
                id: machine.id, metadata: machine.metadata, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                installationId, installationPublicKey: Buffer.from(installation.publicKey).toString("base64url"),
                contentPublicKeyFingerprint: incomingFingerprint,
                installationProof: signMachineInstallationProof({
                    payload: { version: 1, installationId, machineId: machine.id, accountId: account.id,
                        contentPublicKeyFingerprint: incomingFingerprint },
                    privateKey: installation.secretKey,
                }),
            } });
            expect(response.statusCode, response.body).toBe(200);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toMatchObject({
                contentPublicKeyFingerprint: null, installationId, installationPublicKey: installation.publicKey,
                metadata: machine.metadata, metadataVersion: machine.metadataVersion,
            });
        });
    });

    it("advances the null-state basis and refuses malformed material without any content write", async () => {
        const { accountId, currentRecipient } = await createRotatedE2eeAccount();
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
        const installation = tweetnacl.sign.keyPair();
        const installationId = randomUUID();
        const target = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId);
        if (!target) throw new Error('Expected the current owner recipient');
        const key = randomBytes(32);
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId, installationPublicKey: installation.publicKey,
            metadata: Buffer.from(encryptWithDataKey({ host: "host" }, key)).toString("base64"),
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: null,
        } });
        await db.machine.update({ where: { id: machine.id }, data: {
            contentRootUpgradeV1: await readyContentRoot(accountId, machine.id, installationId, installation, currentRecipient),
        } });
        const proposal = await sealAccountRecipientDataKey({ purpose: 'machine', dataKey: key,
            recipient: { kind: 'other', recipient: target.recipient }, randomBytes });
        const expected = { dataEncryptionKey: null, metadataVersion: 0, daemonStateVersion: 0 };
        const next = { dataEncryptionKey: proposal.encryptedDataKey, metadata: machine.metadata, daemonState: null };
        const malformedEnvelope = Buffer.from(next.dataEncryptionKey, "base64");
        malformedEnvelope[0] = 255;
        const beforeMalformed = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
        await withAuthenticatedTestApp(machinesRoutes, async (app) => {
            const send = (value: typeof next, dataEncryptionKey: string | null = null) => app.inject({ method: "POST", url: `/v1/machines/${machine.id}/content-key/transition`, headers: { "x-test-user-id": account.id }, payload: { recipientContentPublicKeyFingerprint: proposal.recipientContentPublicKeyFingerprint, machineId: machine.id, expected: { ...expected, dataEncryptionKey }, next: value } });
            const malformed = await send({ ...next, dataEncryptionKey: malformedEnvelope.toString('base64') });
            expect([malformed.statusCode, malformed.json()]).toEqual([400, { error: 'invalid-params' }]);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toEqual(beforeMalformed);
            await db.machine.update({ where: { id: machine.id }, data: { dataEncryptionKey: malformedEnvelope } });
            const malformedBasis = await send(next, malformedEnvelope.toString('base64'));
            expect([malformedBasis.statusCode, malformedBasis.json()]).toEqual([200,
                { kind: 'refused', code: 'encryption_material_unavailable' }]);
            expect((await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).metadataVersion).toBe(0);
            await db.machine.update({ where: { id: machine.id }, data: { dataEncryptionKey: null } });
            expect((await send(next)).json()).toMatchObject({ kind: "committed", machine: { daemonState: null, metadataVersion: 1, daemonStateVersion: 1,
                keyBasis: { dataEncryptionKey: next.dataEncryptionKey, metadataVersion: 1, daemonStateVersion: 1 } } });
        });
    });
});
