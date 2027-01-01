import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from "node:crypto";

import type { Socket } from "socket.io";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
    MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1,
    sealEncryptedDataKeyEnvelopeV1,
    openEncryptedDataKeyEnvelopeV1,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from "@happier-dev/protocol";
import tweetnacl from "tweetnacl";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { createReadyMachineContentRootSlot, createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { auth } from "@/app/auth/auth";
import { eventRouter } from "@/app/events/connectionEventRouter";
import type { ClientConnection } from "@/app/events/eventPayloadTypes";
import { setAccountStatusInTx } from "@/app/home/governance/accountLifecycle";
import { db, getActivePrismaRuntime } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { decodeMachineStoredContent } from "@/storage/sessionMachineStoredContent";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { encodeBase64, decodeBase64 } from "privacy-kit";
import { sealSessionDataKeyBundleV0, openSessionDataKeyBundleV0 } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import * as machineAccess from "@/app/machines/machineAccess";
import { setEligibleMachineAccessGrantInTx } from "@/testkit/machineAccessGrant.testkit";
import { evaluateAccountStoredContentSocketCompatibility, writeAccountStoredContentCompatibilityForSocket } from "@/app/clientCompatibility/accountStoredContentCompatibility";

import { createFakeSocket, getSocketHandler } from "../testkit/socketHarness";
import { machineUpdateHandler } from "./machineUpdateHandler";
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from "./machineSocketInstallationProof";
import { withAuthenticatedTestApp } from "../testkit/sqliteFastify";
import { currentAccountStoredContentCompatibilityHeaders } from "../testkit/accountStoredContentCompatibility";
import { machinesRoutes } from "../routes/machines/machinesRoutes";
import { MachinePublishedRowV1Schema } from "@happier-dev/protocol/machines/machineContentKeyTransitionV1";
import { MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1, MachineSessionTerminalCaptureResponseV1Schema, MachineSessionTerminalFinalizeResponseV1Schema } from "@happier-dev/protocol/sessions/control/machineSessionTerminalV1";
import { SESSION_SERVER_START_INGRESS_EVENT_V1, SessionServerStartIngressRequestV1Schema, SessionServerStartIngressResponseV1Schema } from "@happier-dev/protocol/sessions/creation/sessionServerStartV1";
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineResponseV1Schema } from "@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { SESSION_PENDING_RESET_START_RELEASE_EVENT_V1, PendingResetStartReleaseRequestV1Schema, PendingResetStartReleaseResponseV1Schema } from "@happier-dev/protocol/sessions/pending/pendingRequestedActionV1";

const HANDLER_OPTIONS = {
    operationSocketBatchLimits: {
        ok: true as const,
        limits: { maxItems: 200, maxSerializedBytes: 524_288 },
    },
};

const PUBLISHED_METADATA = {
    host: "policy-host", platform: "linux", happyCliVersion: "0.3.0",
    homeDir: "/home/policy", happyHomeDir: "/home/policy/.happier",
};
const establishedConnections: ClientConnection[] = [];

async function createEstablishedMachineFixture(label: string) {
    const installationId = randomUUID();
    const content = tweetnacl.box.keyPair();
    const account = await db.account.create({
        data: createSignedAccountContentBinding(content.publicKey),
        select: { id: true },
    });
    const machine = await db.machine.create({
        data: {
            id: `machine-${label}-${randomUUID()}`,
            accountId: account.id,
            metadata: "metadata-0",
            daemonState: "daemon-state-0",
            installationId,
        },
        select: { id: true },
    });
    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });

    // The socket is already admitted: the handshake token it presented at
    // connect is the only credential an established socket carries.
    const transport = createFakeSocket({ data: {
            clientType: "machine-scoped", machineId: machine.id,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: installationId,
        } });
    const socket = Object.assign(transport,
        { handshake: { auth: { token } }, disconnect: vi.fn(() => { transport.connected = false; }) });
    const connection: ClientConnection = { userId: account.id, connectionType: 'machine-scoped', machineId: machine.id,
        socket: socket as unknown as Socket };
    eventRouter.addConnection(account.id, connection);
    establishedConnections.push(connection);
    machineUpdateHandler(account.id, socket as unknown as Socket, HANDLER_OPTIONS);

    return { accountId: account.id, machineId: machine.id, socket, content };
}

type Fixture = Awaited<ReturnType<typeof createEstablishedMachineFixture>>;

async function attestInstallation(fixture: Fixture) {
    const installationId = randomUUID();
    await db.machine.update({ where: { id: fixture.machineId }, data: { installationId } });
    // This harness begins after the socket handshake has verified the installation proof.
    fixture.socket.data![VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY] = installationId;
}

async function emit(fixture: Fixture, event: string, payload: unknown) {
    const callback = vi.fn();
    await getSocketHandler(fixture.socket, event)(payload, callback);
    return callback;
}

async function createSharedMetadataFixture() {
    const owner = await createEstablishedMachineFixture("shared-custodian");
    const manager = await createEstablishedMachineFixture("shared-manager");
    const dataKey = tweetnacl.randomBytes(32);
    const ownerEnvelope = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'machine',
        suite: 'legacy',
        dataKey, recipientPublicKey: owner.content.publicKey, randomBytes: tweetnacl.randomBytes,
    }));
    const originalMetadata = encodeBase64(await sealSessionDataKeyBundleV0({ finitePolicyV1: { accepting: false, runAtMost: null } }, dataKey));
    await db.machine.update({ where: { id: owner.machineId }, data: {
        dataEncryptionKey: ownerEnvelope, metadata: originalMetadata,
        daemonState: encodeBase64(await sealSessionDataKeyBundleV0({ status: "offline" }, dataKey)), active: false,
    } });
    const grant = (level: "view" | "admin") => inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: owner.accountId, machineId: owner.machineId,
        principal: { kind: "account", accountId: manager.accountId }, level,
    }));
    expect(await grant("admin")).toMatchObject({ kind: "saved", readiness: "key_pending" });
    const census = await inTx(tx => machineAccess.readMachineRecipientCensusInTx(tx, {
        actorAccountId: owner.accountId, machineId: owner.machineId,
    }));
    if ("kind" in census) throw new Error(census.code);
    // A key for another person is accepted only when it is sealed to that person's current signed key.
    const { currentRecipient } = await createRotatedE2eeAccount({ existingAccountId: manager.accountId });
    const signed = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [manager.accountId]))).get(manager.accountId);
    if (!signed) throw new Error("Expected the manager's signed current recipient");
    const recipientKeyEnvelope = await sealAccountRecipientDataKey({
        purpose: 'machine', dataKey, recipient: { kind: 'other', recipient: signed.recipient }, randomBytes: tweetnacl.randomBytes,
    });
    const recipientEnvelope = recipientKeyEnvelope.encryptedDataKey;
    expect(await inTx(tx => machineAccess.commitMachineRecipientKeyEnvelopesInTx(tx, {
        actorAccountId: owner.accountId, machineId: owner.machineId,
        expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!,
        expectedCallerDataEncryptionKey: census.callerDataEncryptionKey!,
        expectedMetadataVersion: census.content.metadataVersion,
        expectedDaemonStateVersion: census.content.daemonStateVersion,
        recipientKeyEnvelopes: [recipientKeyEnvelope],
    }))).toMatchObject({ appliedRecipientAccountIds: [manager.accountId] });
    const openedKey = openEncryptedDataKeyEnvelopeV1({
        envelope: decodeBase64(recipientEnvelope), purpose: 'machine', recipient: currentRecipient, kem: await loadXWingDraft11(),
    });
    expect(openedKey).toEqual(dataKey);
    manager.socket.data!.clientType = "user-scoped";
    const metadata = encodeBase64(await sealSessionDataKeyBundleV0({ finitePolicyV1: { accepting: true, runAtMost: null } }, openedKey!));
    let expectedDataEncryptionKey = encodeBase64(ownerEnvelope);
    await withAuthenticatedTestApp(machinesRoutes, async app => {
        const response = await app.inject({ method: "GET", url: `/v1/machines/${owner.machineId}`, headers: { "x-test-user-id": manager.accountId } });
        expect(response.statusCode).toBe(200);
        const published = MachinePublishedRowV1Schema.parse(response.json().machine);
        expect(published.dataEncryptionKey).toBe(recipientEnvelope);
        expect(published.keyBasis).toEqual({ dataEncryptionKey: encodeBase64(ownerEnvelope), metadataVersion: 0, daemonStateVersion: 0 });
        if (!published.keyBasis || published.keyBasis.dataEncryptionKey === null) throw new Error("Missing canonical Machine key basis");
        expectedDataEncryptionKey = published.keyBasis.dataEncryptionKey;
    });
    return { owner, manager, grant, dataKey, originalMetadata, metadata, recipientEnvelope,
        request: { machineId: owner.machineId, metadata, expectedVersion: 0, expectedDataEncryptionKey } };
}

async function suspend(fixture: Fixture) {
    const eviction = vi.spyOn(eventRouter, "disconnectAccountSockets");
    const applied = await inTx(async (tx) => await setAccountStatusInTx(tx, {
        actorAccountId: fixture.accountId,
        targetAccountId: fixture.accountId,
        status: "suspended",
        authority: "account_erasure",
    }));
    expect(applied).toEqual({ status: "applied" });
    expect(eviction).toHaveBeenCalledWith(fixture.accountId);
    expect(fixture.socket.connected).toBe(false);
}

describe("Machine authority mutations on an established socket", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-machine-update-currentness-",
            // A Machine mutation must not need a second pool connection while its transaction is open.
            sqliteConnectionLimit: 1,
            initAuth: true,
            env: {
                HANDY_MASTER_SECRET: "machine-update-currentness-secret",
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
            },
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        for (const connection of establishedConnections.splice(0)) eventRouter.removeConnection(connection.userId, connection);
        harness.resetEnv({
            HANDY_MASTER_SECRET: "machine-update-currentness-secret",
            AUTH_REQUIRED_LOGIN_PROVIDERS: "",
        });
        await db.teamCredentialExternalApiKey.deleteMany();
        await db.team.deleteMany();
        await db.accessKey.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it.each([
        { event: MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, request: { v: 1, sessionId: "retained-session" },
            response: { v: 1, status: "rejected", sessionId: "retained-session", reason: "internal_error" } },
        { event: SESSION_SERVER_START_INGRESS_EVENT_V1, request: SessionServerStartIngressRequestV1Schema.parse({
            v: 1, kind: "session.serverStart.ingress", runId: "retained-run", attempt: 1,
            requestEnvelope: { t: "encrypted", c: "opaque-request" },
        }),
            response: { v: 1, kind: "result", result: { type: "pending", retryWithSameCreationKey: true, outcome: "unknown" } } },
        { event: SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, request: {
            v: 1, sessionId: "retained-session", targetMachineId: "target-machine", localId: "retained-input",
            content: { t: "plain", v: { role: "user", content: { type: "text", text: "retained input" } } },
            requestedAction: { v: 1, kind: "enqueue" },
        }, response: { v: 1, result: { status: "outcomeUnknown", localId: "retained-input",
            code: "session_input_admission_acknowledgement_lost" } } },
    ])("settles $event when the real Machine admission query loses its database connection", async ({ event, request, response }) => {
        const fixture = await createEstablishedMachineFixture("unavailable-storage");
        // Inject only the Prisma transport failure; registration, request parsing,
        // Machine admission and the acknowledgement path use their real owners.
        // Prisma exposes virtual delegate properties: spy restoration deletes
        // the method. Restore its actual query explicitly at this boundary.
        const machine = db.machine;
        const query = machine.findFirst;
        machine.findFirst = () => { throw Object.assign(new Error("database connection unavailable"), { code: "P2024" }); };
        const callback = vi.fn();
        try {
            await expect(getSocketHandler(fixture.socket, event)(request, callback)).resolves.toBeUndefined();
        } finally {
            machine.findFirst = query;
        }
        expect(callback.mock.calls).toEqual([[response]]);
        if (event === MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1) {
            expect(MachineSessionTerminalCaptureResponseV1Schema.parse(callback.mock.calls[0][0])).toEqual(response);
        } else if (event === SESSION_SERVER_START_INGRESS_EVENT_V1) {
            expect(SessionServerStartIngressResponseV1Schema.parse(callback.mock.calls[0][0])).toEqual(response);
        } else {
            expect(SessionPendingEnqueueByMachineResponseV1Schema.parse(callback.mock.calls[0][0])).toEqual(response);
        }
    });

    it("settles reset release when the real credential currentness query loses storage", async () => {
        const fixture = await createEstablishedMachineFixture("reset-release-storage");
        const request = PendingResetStartReleaseRequestV1Schema.parse({
            v: 1, sessionId: "retained-session", localId: "retained-input",
            reset: { source: { bindingKind: "account", ref: {
                service: { pluginId: "happier.agent.codex", localId: "openai" }, accountId: "profile",
            } }, recordId: "paug_v1_abcdefgh", meterId: "weekly",
            witness: { id: "accepted-history-entry", observedAtMs: 1000 } },
        });
        // Fault the external query on SQLite's canonical read-only connection;
        // token verification and socket credential admission remain real.
        const account = await inReadSnapshot(async reader => reader.account);
        const query = account.findUnique;
        account.findUnique = () => { throw Object.assign(new Error("database connection unavailable"), { code: "P2024" }); };
        const callback = vi.fn();
        try {
            await expect(getSocketHandler(fixture.socket, SESSION_PENDING_RESET_START_RELEASE_EVENT_V1)(request, callback)).resolves.toBeUndefined();
        } finally {
            account.findUnique = query;
        }
        expect(callback.mock.calls).toEqual([[{ v: 1, ok: false, reason: "internal_error" }]]);
        expect(PendingResetStartReleaseResponseV1Schema.parse(callback.mock.calls[0][0]))
            .toEqual({ v: 1, ok: false, reason: "internal_error" });
        expect(await db.sessionPendingMessage.count()).toBe(0);
    });

    it("captures the retained Session through registered presence wiring and refuses missing wiring", async () => {
        const fixture = await createEstablishedMachineFixture("terminal-capture");
        const fence = new Date("2026-10-18T09:30:00Z");
        const session = await db.session.create({ data: {
            accountId: fixture.accountId, tag: randomUUID(), metadata: "{}", active: true, lastActiveAt: fence,
        } });
        await db.accessKey.create({ data: {
            accountId: fixture.accountId, machineId: fixture.machineId, sessionId: session.id, data: "encrypted",
        } });
        const request = { v: 1, sessionId: session.id };
        expect(await emit(fixture, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, request))
            .toHaveBeenCalledWith({ v: 1, status: "rejected", sessionId: session.id, reason: "unsupported" });
        machineUpdateHandler(fixture.accountId, fixture.socket as unknown as Socket, {
            ...HANDLER_OPTIONS, sessionPublisherPresence: createSessionPublisherPresence(),
        });
        const callback = await emit(fixture, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, request);
        expect(MachineSessionTerminalCaptureResponseV1Schema.parse(callback.mock.calls[0][0])).toEqual({
            v: 1, status: "captured", sessionId: session.id,
            authority: { kind: "legacy-heartbeat", committedFenceMs: fence.getTime() },
        });
        expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).active).toBe(true);
    });

    async function createForeignTerminalFixture() {
        harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: `srv_${randomUUID().replaceAll('-', '')}` });
        const host = await createEstablishedMachineFixture("terminal-host");
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.account.update({ where: { id: host.accountId }, data: { encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: host.machineId }, data: {
            metadata: encodePlainMachineStoredContent(PUBLISHED_METADATA),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: host.accountId,
            machineId: host.machineId, principal: { kind: 'account', accountId: requester.id }, level: 'view' }));
        const session = await db.session.create({ data: {
            accountId: requester.id, tag: randomUUID(), metadata: '{}', active: false,
        } });
        const binding = { accountId: requester.id, machineId: host.machineId, sessionId: session.id };
        await db.accessKey.create({ data: { ...binding, data: 'encrypted' } });
        const presence = createSessionPublisherPresence();
        const registered = await presence.registerPublisher({ socket: {}, binding,
            completeActivitySnapshot: { state: 'active', activeCount: 1 } });
        expect(registered.status).toBe('registered');
        if (registered.status !== 'registered') throw new Error('expected foreign publisher');
        await inTx(tx => machineAccess.removeMachineAccessGrantInTx(tx, { actorAccountId: host.accountId,
            machineId: host.machineId, principal: { kind: 'account', accountId: requester.id } }));
        machineUpdateHandler(host.accountId, host.socket as unknown as Socket, { ...HANDLER_OPTIONS,
            sessionPublisherPresence: presence });
        return { host, binding, presence, registered };
    }

    it("records only the installed host's process terminal fact after requester Machine access is revoked", async () => {
        const f = await createForeignTerminalFixture();
        const request = { v: 1, sessionId: f.binding.sessionId };
        await expect(f.presence.captureExplicitMachineStop({ binding: f.binding }))
            .resolves.toEqual({ status: 'rejected', reason: 'machine_control_unavailable' });
        const captured = MachineSessionTerminalCaptureResponseV1Schema.parse(
            (await emit(f.host, MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, request)).mock.calls[0][0]);
        expect(captured.status).toBe('captured');
        if (captured.status !== 'captured') throw new Error('expected host terminal capture after revocation');
        await db.session.update({ where: { id: f.binding.sessionId }, data: {
            latestTurnId: 'turn-after-capture', latestTurnStatus: 'in_progress', thinking: true,
        } });
        const ephemeral = vi.spyOn(eventRouter, 'emitEphemeral');
        const finalized = MachineSessionTerminalFinalizeResponseV1Schema.parse(
            (await emit(f.host, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1, { ...request, authority: captured.authority })).mock.calls[0][0]);
        expect(finalized).toEqual({ ...request, status: 'closed' });
        expect(ephemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: f.binding.accountId,
            payload: expect.objectContaining({ type: 'activity', id: f.binding.sessionId, active: false }) }));
        expect(await db.session.findUniqueOrThrow({ where: { id: f.binding.sessionId }, select: {
            active: true, publisherGenerationLastActiveAt: true, latestTurnId: true, latestTurnStatus: true, thinking: true,
        } })).toEqual({ active: false, publisherGenerationLastActiveAt: null,
            latestTurnId: 'turn-after-capture', latestTurnStatus: 'in_progress', thinking: true });
        expect(await emit(f.host, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1, { ...request, authority: captured.authority }))
            .toHaveBeenCalledWith({ ...request, status: 'already_inactive' });
    });

    it.each(['missing_installation', 'wrong_installation', 'wrong_owner', 'missing_target', 'wrong_target', 'wrong_home', 'stale_generation', 'stale_heartbeat', 'revoked_machine', 'revoked_credential'] as const)(
        'refuses host terminal finalization with %s after requester access loss', async failure => {
            const f = await createForeignTerminalFixture();
            const request = { v: 1, sessionId: f.binding.sessionId, authority: {
                kind: 'generation', publisherGeneration: f.registered.publisherGeneration.toString(),
            } };
            if (failure === 'missing_installation') delete f.host.socket.data![VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY];
            if (failure === 'wrong_installation') f.host.socket.data![VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY] = randomUUID();
            if (failure === 'wrong_owner') await db.machine.update({ where: { id: f.host.machineId }, data: { accountId: f.binding.accountId } });
            if (failure === 'missing_target') await db.session.update({ where: { id: f.binding.sessionId }, data: { runtimeMachineTarget: getActivePrismaRuntime().DbNull } });
            if (failure === 'wrong_target') await db.session.update({ where: { id: f.binding.sessionId }, data: { runtimeMachineTarget: {
                homeId: process.env.HAPPIER_SERVER_IDENTITY_ID!, ...f.binding, machineId: randomUUID(),
                installationId: f.host.socket.data![VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY] as string,
            } } });
            if (failure === 'wrong_home') process.env.HAPPIER_SERVER_IDENTITY_ID = `srv_${randomUUID().replaceAll('-', '')}`;
            if (failure === 'stale_generation') await db.session.update({ where: { id: f.binding.sessionId }, data: { publisherGeneration: { increment: 1 } } });
            if (failure === 'stale_heartbeat') await db.session.update({ where: { id: f.binding.sessionId }, data: { lastActiveAt: new Date(f.registered.committedFence.getTime() + 1) } });
            if (failure === 'revoked_machine') await db.machine.update({ where: { id: f.host.machineId }, data: { revokedAt: new Date() } });
            if (failure === 'revoked_credential') await suspend(f.host);
            expect(await emit(f.host, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1, request))
                .toHaveBeenCalledWith(expect.objectContaining({ status: failure.startsWith('stale_') ? 'superseded' : 'rejected' }));
            expect((await db.session.findUniqueOrThrow({ where: { id: f.binding.sessionId } })).active).toBe(true);
        },
    );

    it("uses the admitted socket without token verifications for daemon-state writes", async () => {
        const subject = await createEstablishedMachineFixture("state");
        const control = await createEstablishedMachineFixture("state-control");
        const verifications = vi.spyOn(auth, "verifyTokenForRoute");

        const admitted = await emit(subject, "machine-update-state", {
            machineId: subject.machineId,
            daemonState: "daemon-state-1",
            expectedVersion: 0,
            expectedDataEncryptionKey: null,
        });
        expect(admitted).toHaveBeenCalledWith(expect.objectContaining({ result: "success", version: 1 }));

        const changed = await emit(subject, "machine-update-state", {
            machineId: subject.machineId,
            daemonState: "daemon-state-2",
            expectedVersion: 1,
            expectedDataEncryptionKey: null,
        });
        expect(changed).toHaveBeenCalledWith(expect.objectContaining({ result: "success", version: 2 }));
        for (let beat = 0; beat < 3; beat++) expect(await emit(subject, "machine-update-state", {
            machineId: subject.machineId, daemonState: "daemon-state-2", expectedVersion: 2, expectedDataEncryptionKey: null,
        })).toHaveBeenCalledWith(expect.objectContaining({ result: "success", version: 2 }));

        const stored = await db.machine.findUnique({
            where: { id: subject.machineId },
            select: { daemonState: true, daemonStateVersion: true },
        });
        expect(stored).toEqual({ daemonState: "daemon-state-2", daemonStateVersion: 2 });

        const unaffected = await emit(control, "machine-update-state", {
            machineId: control.machineId,
            daemonState: "daemon-state-1",
            expectedVersion: 0,
            expectedDataEncryptionKey: null,
        });
        expect(unaffected).toHaveBeenCalledWith(expect.objectContaining({ result: "success", version: 1 }));
        expect(control.socket.disconnect).not.toHaveBeenCalled();
        expect(verifications.mock.calls.length).toBe(0);
    });

    it("replaces the capability projection, drops unknown capabilities and withdraws omitted leaves", async () => {
        const subject = await createEstablishedMachineFixture("capability-projection");
        const event = MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1;
        const capabilities = { sessionSpawn: { protocolVersions: [1] }, sessionFollow: { contextV1: true } };
        expect(await emit(subject, event, { machineId: subject.machineId, capabilities: {
            ...capabilities, futureRuntimeProtocol: { protocolVersions: [1] },
        } })).toHaveBeenCalledWith({ v: 1, result: "success", revision: 1 });
        expect(await db.machine.findUniqueOrThrow({
            where: { id: subject.machineId },
            select: { operationProtocolCapabilities: true, operationProtocolCapabilitiesRevision: true },
        })).toEqual({ operationProtocolCapabilities: capabilities, operationProtocolCapabilitiesRevision: 1 });
        const accountBeforeRefresh = await db.account.findUniqueOrThrow({
            where: { id: subject.accountId }, select: { seq: true },
        });
        expect(await emit(subject, event, {
            capabilities: { sessionFollow: { contextV1: true }, sessionSpawn: { protocolVersions: [1] } },
        })).toHaveBeenCalledWith({ v: 1, result: "success", revision: 1 });
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({
            operationProtocolCapabilities: capabilities, operationProtocolCapabilitiesRevision: 1,
        });
        expect(await db.account.findUniqueOrThrow({
            where: { id: subject.accountId }, select: { seq: true },
        })).toEqual(accountBeforeRefresh);
        expect(await emit(subject, event, { capabilities: {} }))
            .toHaveBeenCalledWith({ v: 1, result: "success", revision: 2 });
        expect(await emit(subject, event, {
            capabilities: { sessionSpawn: { protocolVersions: "1" } },
        })).toHaveBeenCalledWith({ v: 1, result: "error", code: "invalid_request" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({
            operationProtocolCapabilities: {}, operationProtocolCapabilitiesRevision: 2,
        });
    });

    it.each([
        { revokedAt: new Date(1) },
        { replacedByMachineId: "replacement-machine" },
    ])("preserves the prior capability projection when the Machine becomes unavailable ($revokedAt $replacedByMachineId)", async (unavailable) => {
        const subject = await createEstablishedMachineFixture("capability-unavailable");
        await db.machine.update({ where: { id: subject.machineId }, data: {
            ...unavailable,
            operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 7,
        } });
        expect(await emit(subject, MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, { capabilities: {} }))
            .toHaveBeenCalledWith({ v: 1, result: "error", code: "machine_unavailable" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({
            operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 7,
        });
    });

    it("publishes enrollment recovery to current Machine readers independently of content and other capabilities", async () => {
        const { owner, manager } = await createSharedMetadataFixture();
        const stranger = await createEstablishedMachineFixture("readiness-stranger");
        const event = MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1;
        const recovery = "account_mode_downgrade_unverified";
        const capabilities = { sessionFollow: { contextV1: true } };
        expect(await emit(owner, event, { capabilities })).toHaveBeenCalledWith({ v: 1, result: "success", revision: 1 });
        const futureCapability = { futureRuntimeProtocol: { protocolVersions: [99] } };
        await db.machine.update({ where: { id: owner.machineId }, data: {
            operationProtocolCapabilities: { ...capabilities, ...futureCapability },
        } });
        const beforeRecipient = (await db.account.findUniqueOrThrow({ where: { id: manager.accountId } })).seq;

        expect(await emit(stranger, event, { machineId: owner.machineId, enrollmentRecovery: recovery }))
            .toHaveBeenCalledWith({ v: 1, result: "error", code: "invalid_request" });
        expect(await emit(owner, event, { enrollmentRecovery: recovery }))
            .toHaveBeenCalledWith({ v: 1, result: "success", revision: 2 });
        expect((await db.account.findUniqueOrThrow({ where: { id: manager.accountId } })).seq).toBeGreaterThan(beforeRecipient);
        expect((await db.machine.findUniqueOrThrow({ where: { id: owner.machineId } })).operationProtocolCapabilities)
            .toEqual({ ...capabilities, ...futureCapability, enrollmentRecovery: recovery });

        const nextCapabilities = { ...capabilities, sessionSpawn: { protocolVersions: [1] } };
        expect(await emit(owner, event, { capabilities: { ...nextCapabilities, ...futureCapability } }))
            .toHaveBeenCalledWith({ v: 1, result: "success", revision: 3 });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = (accountId: string) => app.inject({ method: "GET", url: `/v1/machines/${owner.machineId}`,
                headers: { "x-test-user-id": accountId, ...currentAccountStoredContentCompatibilityHeaders } });
            for (const id of [owner.accountId, manager.accountId]) {
                const response = await read(id);
                expect(response.statusCode).toBe(200);
                expect(MachinePublishedRowV1Schema.parse(response.json().machine)).toMatchObject({
                    operationProtocolCapabilities: { ...nextCapabilities, enrollmentRecovery: recovery },
                    metadataVersion: 0, daemonStateVersion: 0,
                });
            }
            expect((await read(stranger.accountId)).statusCode).toBe(404);

            expect(await emit(owner, event, { enrollmentRecovery: null }))
                .toHaveBeenCalledWith({ v: 1, result: "success", revision: 4 });
            expect(MachinePublishedRowV1Schema.parse((await read(manager.accountId)).json().machine)).toMatchObject({
                operationProtocolCapabilities: { ...nextCapabilities, enrollmentRecovery: null },
            });
            expect(await emit(owner, event, { enrollmentRecovery: null }))
                .toHaveBeenCalledWith({ v: 1, result: "success", revision: 4 });
        });
    });

    it("uses the admitted socket without token verifications for metadata writes", async () => {
        const subject = await createEstablishedMachineFixture("metadata");
        const verifications = vi.spyOn(auth, "verifyTokenForRoute");

        const admitted = await emit(subject, "machine-update-metadata", {
            machineId: subject.machineId,
            metadata: "metadata-1",
            expectedVersion: 0,
            expectedDataEncryptionKey: null,
        });
        expect(admitted).toHaveBeenCalledWith(expect.objectContaining({ result: "success", version: 1 }));

        const changed = await emit(subject, "machine-update-metadata", {
            machineId: subject.machineId,
            metadata: "metadata-2",
            expectedVersion: 1,
            expectedDataEncryptionKey: null,
        });
        expect(changed).toHaveBeenCalledWith(expect.objectContaining({ result: "success", version: 2 }));

        const stored = await db.machine.findUnique({
            where: { id: subject.machineId },
            select: { metadata: true, metadataVersion: true },
        });
        expect(stored).toEqual({ metadata: "metadata-2", metadataVersion: 2 });
        expect(verifications.mock.calls.length).toBe(0);
    });

    it("admits a legacy owner's user-scoped metadata edit without making that row RPC-installation-ready", async () => {
        const subject = await createEstablishedMachineFixture("legacy-metadata");
        subject.socket.data!.clientType = "user-scoped";
        await db.machine.update({ where: { id: subject.machineId }, data: { installationId: null } });
        expect(await emit(subject, "machine-update-metadata", {
            machineId: subject.machineId, metadata: "legacy-updated", expectedVersion: 0, expectedDataEncryptionKey: null,
        })).toHaveBeenCalledWith({ result: "success", version: 1 });
        expect(await machineAccess.resolveMachineAdmission({ actorAccountId: subject.accountId, machineId: subject.machineId }))
            .toMatchObject({ kind: "denied", code: "machine_unavailable" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({ installationId: null, metadata: "legacy-updated", metadataVersion: 1 });
    });

    it("admits offline Manage metadata with its published owner basis, while Use cannot change encrypted policy", async () => {
        const f = await createSharedMetadataFixture();
        await f.grant("view");
        expect(await emit(f.manager, "machine-update-metadata", f.request))
            .toHaveBeenCalledWith({ result: "error", message: "Forbidden" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.owner.machineId } })).toMatchObject({
            metadata: f.originalMetadata, metadataVersion: 0,
        });
        await f.grant("admin");
        expect(await emit(f.manager, "machine-update-metadata", { ...f.request, expectedDataEncryptionKey: f.recipientEnvelope }))
            .toHaveBeenCalledWith({ result: "key-mismatch" });
        const ownerCursor = (await db.account.findUniqueOrThrow({ where: { id: f.owner.accountId } })).seq;
        const managerCursor = (await db.account.findUniqueOrThrow({ where: { id: f.manager.accountId } })).seq;
        const published = vi.spyOn(eventRouter, "emitUpdate");
        expect(await emit(f.manager, "machine-update-metadata", f.request))
            .toHaveBeenCalledWith({ result: "success", version: 1 });
        const stored = await db.machine.findUniqueOrThrow({ where: { id: f.owner.machineId } }).then(decodeMachineStoredContent);
        expect(await openSessionDataKeyBundleV0(decodeBase64(stored.metadata), f.dataKey))
            .toEqual({ status: "authenticated", value: { finitePolicyV1: { accepting: true, runAtMost: null } } });
        expect(stored.metadataVersion).toBe(1);
        expect(stored.active).toBe(false);
        expect(published.mock.calls.map(([event]) => event.payload.body).filter(body => body.t === "update-machine")).toEqual([
            expect.objectContaining({ keyBasis: { dataEncryptionKey: f.request.expectedDataEncryptionKey, metadataVersion: 1, daemonStateVersion: 0 } }),
            expect.objectContaining({ keyBasis: { dataEncryptionKey: f.request.expectedDataEncryptionKey, metadataVersion: 1, daemonStateVersion: 0 } }),
        ]);
        expect((await db.account.findUniqueOrThrow({ where: { id: f.owner.accountId } })).seq).toBeGreaterThan(ownerCursor);
        expect((await db.account.findUniqueOrThrow({ where: { id: f.manager.accountId } })).seq).toBeGreaterThan(managerCursor);
    });

    it.each(["user-scoped", undefined] as const)("keeps %s metadata ingress and publishes the committed cursor", async (clientType) => {
        const subject = await createEstablishedMachineFixture("metadata-scope");
        subject.socket.data!.clientType = clientType;
        // Socket publication is the network boundary; keep the real cursor and builder.
        const published = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        const request = { machineId: subject.machineId, metadata: "metadata-1", expectedVersion: 0, expectedDataEncryptionKey: null };
        expect(await emit(subject, "machine-update-metadata", { ...request, unexpectedAuthority: true }))
            .toHaveBeenCalledWith({ result: "error", message: "Invalid parameters" });
        expect(await emit(subject, "machine-update-metadata", request))
            .toHaveBeenCalledWith({ result: "success", version: 1 });
        const account = await db.account.findUniqueOrThrow({ where: { id: subject.accountId } });
        expect(published).toHaveBeenCalledWith(expect.objectContaining({
            userId: subject.accountId,
            payload: expect.objectContaining({ seq: account.seq, body: expect.objectContaining({
                t: "update-machine", machineId: subject.machineId, metadata: { value: "metadata-1", version: 1 },
            }) }),
        }));
    });

    it("publishes committed daemon state, cursor and browser freshness from the current custodian installation", async () => {
        const subject = await createEstablishedMachineFixture("state-projection");
        await db.machine.update({ where: { id: subject.machineId }, data: { active: false } });
        const published = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        const presence = vi.spyOn(eventRouter, "emitEphemeral").mockImplementation(() => {});
        expect(await emit(subject, "machine-update-state", {
            machineId: subject.machineId, daemonState: "daemon-state-1", expectedVersion: 0, expectedDataEncryptionKey: null,
        })).toHaveBeenCalledWith({ result: "success", version: 1 });
        const machine = await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } });
        const account = await db.account.findUniqueOrThrow({ where: { id: subject.accountId } });
        expect(machine).toMatchObject({ active: true, daemonState: "daemon-state-1", daemonStateVersion: 1 });
        // Coming online is its own Account change after this one, so each update carries its own cursor.
        expect(published).toHaveBeenCalledWith(expect.objectContaining({
            userId: subject.accountId,
            payload: expect.objectContaining({ seq: account.seq - 1, body: expect.objectContaining({
                t: "update-machine", machineId: subject.machineId,
                keyBasis: { dataEncryptionKey: null, metadataVersion: 0, daemonStateVersion: 1 },
                daemonState: { value: "daemon-state-1", version: 1 },
            }) }),
        }));
        expect(published).toHaveBeenCalledWith(expect.objectContaining({
            userId: subject.accountId,
            payload: expect.objectContaining({ seq: account.seq, body: expect.objectContaining({ t: "account-change", entityIds: [subject.machineId] }) }),
        }));
        expect(presence).toHaveBeenCalledWith(expect.objectContaining({ userId: subject.accountId,
            payload: { type: 'machine-activity', id: subject.machineId, active: true, activeAt: machine.lastActiveAt.getTime() },
        }));
    });

    it.each(["metadata", "state"] as const)("rejects the actual predecessor %s publisher shape without a write basis", async (field) => {
        const subject = await createEstablishedMachineFixture("predecessor-write");
        const dataKey = tweetnacl.randomBytes(32);
        const dataEncryptionKey = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine',
            suite: 'legacy',
            dataKey, recipientPublicKey: subject.content.publicKey, randomBytes: tweetnacl.randomBytes,
        }));
        const metadata = encodeBase64(await sealSessionDataKeyBundleV0(PUBLISHED_METADATA, dataKey));
        const daemonState = encodeBase64(await sealSessionDataKeyBundleV0({ status: "offline" }, dataKey));
        await db.machine.update({ where: { id: subject.machineId }, data: { metadata, daemonState, dataEncryptionKey } });
        expect(await machineAccess.resolveMachineAdmission({ actorAccountId: subject.accountId, machineId: subject.machineId }))
            .toMatchObject({ kind: "admitted", custodianAccountId: subject.accountId });
        const oldPublisherContent = encodeBase64(await sealSessionDataKeyBundleV0(field === "metadata"
            ? { ...PUBLISHED_METADATA, privateWork: { token: "old-private-value" } }
            : { status: "running", credentialSlots: { token: "old-private-value" } }, dataKey));
        const account = await db.account.findUniqueOrThrow({ where: { id: subject.accountId } });
        const published = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        // Clean ../0.2 HEAD 37a6541578749067b49d4579be8c752c9591b8c8
        // apiMachine publishers send only machineId, content and expectedVersion.
        expect(await emit(subject, `machine-update-${field}`, {
            machineId: subject.machineId, [field === "metadata" ? "metadata" : "daemonState"]: oldPublisherContent,
            expectedVersion: 0,
        })).toHaveBeenCalledWith({ result: "error", message: "Invalid parameters" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({
            metadata, metadataVersion: 0, daemonState, daemonStateVersion: 0,
        });
        expect((await db.account.findUniqueOrThrow({ where: { id: subject.accountId } })).seq).toBe(account.seq);
        expect(published).not.toHaveBeenCalled();
    });

    it.each(["metadata", "state"] as const)("preserves marked Plain %s upgrade and mode refusal", async (field) => {
        const subject = await createEstablishedMachineFixture("plain-upgrade");
        await db.account.update({ where: { id: subject.accountId }, data: {
            encryptionMode: "plain", publicKey: null, contentPublicKey: null, contentPublicKeySig: null,
        } });
        const metadata = encodePlainMachineStoredContent({ ...PUBLISHED_METADATA, host: "plain-host" });
        const daemonState = encodePlainMachineStoredContent({ status: "offline" });
        await db.machine.update({ where: { id: subject.machineId }, data: {
            metadata, daemonState, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const request = { machineId: subject.machineId, [field === "metadata" ? "metadata" : "daemonState"]: field === "metadata" ? metadata : daemonState,
            expectedVersion: 0, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER };
        expect(await emit(subject, `machine-update-${field}`, request)).toHaveBeenCalledWith({
            error: "client-upgrade-required", requirement: { v: 1, kind: "account-stored-content", minimumProtocolVersion: 2 },
        });
        writeAccountStoredContentCompatibilityForSocket(subject.socket as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({ accountStoredContentCompatibility: { v: 1, protocolVersion: 4 } }));
        expect(await emit(subject, `machine-update-${field}`, { ...request, [field === "metadata" ? "metadata" : "daemonState"]: "opaque-encrypted-bytes" }))
            .toHaveBeenCalledWith({ result: "error", message: "Invalid parameters" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({
            metadata, metadataVersion: 0, daemonState, daemonStateVersion: 0,
        });
        expect(await emit(subject, `machine-update-${field}`, request)).toHaveBeenCalledWith({ result: "success", version: 0 });
    });

    it("leaves metadata and publication unchanged for revoked or deleted Machines", async () => {
        const subject = await createEstablishedMachineFixture("metadata-unavailable");
        const published = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        const account = await db.account.findUniqueOrThrow({ where: { id: subject.accountId } });
        const request = { machineId: subject.machineId, metadata: "metadata-1", expectedVersion: 0, expectedDataEncryptionKey: null };
        await db.machine.update({ where: { id: subject.machineId }, data: { revokedAt: new Date(1) } });
        expect(await emit(subject, "machine-update-metadata", request)).toHaveBeenCalledWith(expect.objectContaining({ result: "error" }));
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({ metadata: "metadata-0", metadataVersion: 0 });
        await db.machine.delete({ where: { id: subject.machineId } });
        expect(await emit(subject, "machine-update-metadata", request)).toHaveBeenCalledWith(expect.objectContaining({ result: "error" }));
        expect((await db.account.findUniqueOrThrow({ where: { id: subject.accountId } })).seq).toBe(account.seq);
        expect(published).not.toHaveBeenCalled();
    });

    it("does not treat Manage or a held current DEK as custodian installation publication authority", async () => {
        const f = await createSharedMetadataFixture();
        f.manager.socket.data!.clientType = "machine-scoped";
        f.manager.socket.data!.machineId = f.owner.machineId;
        f.manager.socket.data![VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY] =
            f.owner.socket.data![VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY];
        const state = (await db.machine.findUniqueOrThrow({ where: { id: f.owner.machineId } })).daemonState;
        expect(await emit(f.manager, "machine-update-state", {
            machineId: f.owner.machineId, daemonState: f.metadata, expectedVersion: 0,
            expectedDataEncryptionKey: f.recipientEnvelope,
        })).toHaveBeenCalledWith({ result: "error", message: "Forbidden" });
        expect(await emit(f.manager, MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, { capabilities: {} }))
            .toHaveBeenCalledWith({ v: 1, result: "error", code: "machine_unavailable" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.owner.machineId } })).toMatchObject({
            daemonState: state, daemonStateVersion: 0, operationProtocolCapabilitiesRevision: null,
        });
    });

    it("retires recipient readiness and wakes its current row after an owner content-key transition", async () => {
        const f = await createSharedMetadataFixture();
        const beforeCursor = (await db.account.findUniqueOrThrow({ where: { id: f.manager.accountId } })).seq;
        const nextKey = tweetnacl.randomBytes(32);
        // Only a key sealed to the owner's current signed key, on an installation that acknowledged it, is committed.
        const { currentRecipient } = await createRotatedE2eeAccount({ existingAccountId: f.owner.accountId });
        const ownerRecipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [f.owner.accountId]))).get(f.owner.accountId);
        if (!ownerRecipient) throw new Error("Expected the owner's signed current recipient");
        const nextEnvelope = await sealAccountRecipientDataKey({ purpose: 'machine', dataKey: nextKey,
            recipient: { kind: 'other', recipient: ownerRecipient.recipient }, randomBytes: tweetnacl.randomBytes });
        const installation = installationKeyPairFixture();
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: f.owner.machineId } });
        await db.machine.update({ where: { id: f.owner.machineId }, data: {
            installationPublicKey: new Uint8Array(installation.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
            contentRootUpgradeV1: await createReadyMachineContentRootSlot({ accountId: f.owner.accountId,
                machineId: f.owner.machineId, installationId: installationId!, installation, currentRecipient }),
        } });
        const next = {
            dataEncryptionKey: nextEnvelope.encryptedDataKey,
            metadata: encodeBase64(await sealSessionDataKeyBundleV0({ finitePolicyV1: { accepting: false, runAtMost: null } }, nextKey)),
            daemonState: encodeBase64(await sealSessionDataKeyBundleV0({ status: "offline" }, nextKey)),
        };
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const result = await app.inject({ method: "POST", url: `/v1/machines/${f.owner.machineId}/content-key/transition`, headers: { "x-test-user-id": f.owner.accountId }, payload: {
                machineId: f.owner.machineId, expected: { dataEncryptionKey: f.request.expectedDataEncryptionKey, metadataVersion: 0, daemonStateVersion: 0 }, next,
                recipientContentPublicKeyFingerprint: nextEnvelope.recipientContentPublicKeyFingerprint,
            } });
            expect(result.statusCode).toBe(200);
            expect(result.json().kind).toBe("committed");
        });
        expect((await db.account.findUniqueOrThrow({ where: { id: f.manager.accountId } })).seq).toBeGreaterThan(beforeCursor);
        expect(await inTx(tx => machineAccess.readAccessibleMachineAccessInTx(tx, { actorAccountId: f.manager.accountId, machineId: f.owner.machineId })))
            .toMatchObject({ accessState: "key_pending" });
        expect(await emit(f.manager, "machine-update-metadata", { ...f.request, expectedVersion: 1 }))
            .toHaveBeenCalledWith({ result: "error", message: "Forbidden" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.owner.machineId } }).then(decodeMachineStoredContent)).toMatchObject({ ...next, dataEncryptionKey: new Uint8Array(decodeBase64(next.dataEncryptionKey)), metadataVersion: 1, daemonStateVersion: 1 });
    });

    it.each(["metadata", "state"] as const)("rejects unsafe whole Plain %s before shared publication", async (field) => {
        const owner = await createEstablishedMachineFixture("plain-safe-owner");
        const recipient = await createEstablishedMachineFixture("plain-safe-recipient");
        await db.account.update({ where: { id: owner.accountId }, data: {
            encryptionMode: "plain", publicKey: null, contentPublicKey: null, contentPublicKeySig: null,
        } });
        const metadata = encodePlainMachineStoredContent(PUBLISHED_METADATA);
        const daemonState = encodePlainMachineStoredContent({ status: "offline" });
        await db.machine.update({ where: { id: owner.machineId }, data: {
            metadata, daemonState, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), active: false,
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: owner.accountId, machineId: owner.machineId,
            principal: { kind: "account", accountId: recipient.accountId }, level: "admin",
        }))).toMatchObject({ kind: "saved", readiness: "ready" });
        for (const fixture of [owner, recipient]) {
            writeAccountStoredContentCompatibilityForSocket(fixture.socket as unknown as Socket,
                evaluateAccountStoredContentSocketCompatibility({ accountStoredContentCompatibility: { v: 1, protocolVersion: 4 } }));
        }
        recipient.socket.data!.clientType = "user-scoped";
        const actor = field === "metadata" ? recipient : owner;
        const unsafe = encodePlainMachineStoredContent(field === "metadata"
            ? { ...PUBLISHED_METADATA, privateWork: { token: "private-value" } }
            : { status: "running", credentialSlots: { token: "private-value" } });
        const cursors = await Promise.all([owner, recipient].map(f => db.account.findUniqueOrThrow({ where: { id: f.accountId } })));
        const published = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        expect(await emit(actor, `machine-update-${field}`, {
            machineId: owner.machineId, [field === "metadata" ? "metadata" : "daemonState"]: unsafe,
            expectedVersion: 0, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        })).toHaveBeenCalledWith({ result: "error", message: "Invalid parameters" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: owner.machineId } })).toMatchObject({
            metadata, metadataVersion: 0, daemonState, daemonStateVersion: 0, active: false,
        });
        for (const account of cursors) expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).seq).toBe(account.seq);
        expect(published).not.toHaveBeenCalled();
    });

    it("admits offline shared Plain Manage without client keys using the opaque owner write basis", async () => {
        const owner = await createEstablishedMachineFixture("shared-plain-owner");
        const manager = await createEstablishedMachineFixture("shared-plain-manager");
        for (const accountId of [owner.accountId, manager.accountId]) {
            await db.account.update({ where: { id: accountId }, data: {
                encryptionMode: "plain", publicKey: null, contentPublicKey: null, contentPublicKeySig: null,
            } });
        }
        const originalMetadata = encodePlainMachineStoredContent({ ...PUBLISHED_METADATA, finitePolicyV1: { accepting: false, runAtMost: null } });
        const metadata = encodePlainMachineStoredContent({ ...PUBLISHED_METADATA, finitePolicyV1: { accepting: true, runAtMost: null } });
        await db.machine.update({ where: { id: owner.machineId }, data: {
            metadata: originalMetadata, daemonState: encodePlainMachineStoredContent({ status: "offline" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), active: false,
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: owner.accountId, machineId: owner.machineId,
            principal: { kind: "account", accountId: manager.accountId }, level: "admin",
        }))).toMatchObject({ kind: "saved", readiness: "ready" });
        manager.socket.data!.clientType = "user-scoped";
        writeAccountStoredContentCompatibilityForSocket(manager.socket as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({ accountStoredContentCompatibility: { v: 1, protocolVersion: 4 } }));
        let expectedDataEncryptionKey = MACHINE_PLAIN_DATA_KEY_MARKER;
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: "GET", url: `/v1/machines/${owner.machineId}`, headers: { "x-test-user-id": manager.accountId, ...currentAccountStoredContentCompatibilityHeaders } });
            expect(response.statusCode).toBe(200);
            const published = MachinePublishedRowV1Schema.parse(response.json().machine);
            expect(published.dataEncryptionKey).toBeNull();
            expect(published.keyBasis).toEqual({ dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadataVersion: 0, daemonStateVersion: 0 });
            if (!published.keyBasis || published.keyBasis.dataEncryptionKey === null) throw new Error("Missing canonical Plain Machine key basis");
            expectedDataEncryptionKey = published.keyBasis.dataEncryptionKey;
        });
        const request = { machineId: owner.machineId, metadata, expectedVersion: 0, expectedDataEncryptionKey };
        expect(await emit(manager, "machine-update-metadata", { ...request, expectedDataEncryptionKey: null }))
            .toHaveBeenCalledWith({ result: "key-mismatch" });
        expect(await emit(manager, "machine-update-metadata", request))
            .toHaveBeenCalledWith({ result: "success", version: 1 });
        expect(await db.machine.findUniqueOrThrow({ where: { id: owner.machineId } })).toMatchObject({
            metadata, metadataVersion: 1, active: false, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        });
    });

    it("rechecks downgraded/revoked Manage and current envelope/version before changing content", async () => {
        const f = await createSharedMetadataFixture();
        expect(await emit(f.manager, "machine-update-metadata", { ...f.request, expectedVersion: 1 }))
            .toHaveBeenCalledWith({ result: "version-mismatch", version: 0, metadata: f.originalMetadata });
        await f.grant("view");
        expect(await emit(f.manager, "machine-update-metadata", f.request))
            .toHaveBeenCalledWith({ result: "error", message: "Forbidden" });
        await f.grant("admin");
        await inTx(tx => machineAccess.removeMachineAccessGrantInTx(tx, {
            actorAccountId: f.owner.accountId, machineId: f.owner.machineId,
            principal: { kind: "account", accountId: f.manager.accountId },
        }));
        expect(await emit(f.manager, "machine-update-metadata", f.request))
            .toHaveBeenCalledWith({ result: "error", message: "Forbidden" });
        await f.grant("admin");
        await db.machine.update({ where: { id: f.owner.machineId }, data: {
            dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'machine',
                suite: 'legacy',
                dataKey: tweetnacl.randomBytes(32), recipientPublicKey: f.owner.content.publicKey, randomBytes: tweetnacl.randomBytes,
            })),
        } });
        expect(await emit(f.manager, "machine-update-metadata", f.request))
            .toHaveBeenCalledWith({ result: "error", message: "Forbidden" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.owner.machineId } })).toMatchObject({
            metadata: f.originalMetadata, metadataVersion: 0,
        });
    });

    it.each(["metadata", "state"] as const)("rejects %s ciphertext encoded with a retired envelope even after the writer refreshes content revisions", async (field) => {
        const subject = await createEstablishedMachineFixture("key-currentness");
        await attestInstallation(subject);
        const retiredKey = tweetnacl.randomBytes(32);
        const currentKey = tweetnacl.randomBytes(32);
        const envelope = (key: Uint8Array) => new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine',
            suite: 'legacy',
            dataKey: key, recipientPublicKey: subject.content.publicKey, randomBytes: tweetnacl.randomBytes,
        }));
        const retiredEnvelope = encodeBase64(envelope(retiredKey));
        const currentEnvelope = envelope(currentKey);
        const metadata = encodeBase64(await sealSessionDataKeyBundleV0({ host: "current-host" }, currentKey));
        const daemonState = encodeBase64(await sealSessionDataKeyBundleV0({ status: "running" }, currentKey));
        const retiredContent = encodeBase64(await sealSessionDataKeyBundleV0({ stale: true }, retiredKey));
        await db.machine.update({ where: { id: subject.machineId }, data: {
            dataEncryptionKey: currentEnvelope, metadata, metadataVersion: 3,
            daemonState, daemonStateVersion: 4,
        } });
        if (field === "metadata") expect(await emit(subject, "machine-update-metadata", {
            machineId: subject.machineId, metadata: retiredContent, expectedVersion: 3, expectedDataEncryptionKey: retiredEnvelope,
        })).toHaveBeenCalledWith({ result: "key-mismatch" });
        else expect(await emit(subject, "machine-update-state", {
            machineId: subject.machineId, daemonState: retiredContent, expectedVersion: 4, expectedDataEncryptionKey: retiredEnvelope,
        })).toHaveBeenCalledWith({ result: "key-mismatch" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({
            metadata, metadataVersion: 3, daemonState, daemonStateVersion: 4,
        });
        const nextContent = encodeBase64(await sealSessionDataKeyBundleV0({ current: true }, currentKey));
        expect(await emit(subject, `machine-update-${field}`, {
            machineId: subject.machineId, [field === "metadata" ? "metadata" : "daemonState"]: nextContent,
            expectedVersion: field === "metadata" ? 3 : 4, expectedDataEncryptionKey: encodeBase64(currentEnvelope),
        })).toHaveBeenCalledWith(expect.objectContaining({ result: "success" }));
        const stored = await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } }).then(decodeMachineStoredContent);
        expect(await openSessionDataKeyBundleV0(decodeBase64(field === "metadata" ? stored.metadata : stored.daemonState!), currentKey))
            .toEqual({ status: "authenticated", value: { current: true } });
    });

    it.each(["metadata", "daemonState"] as const)("publishes Plain %s while preserving historical sibling content", async field => {
        const subject = await createEstablishedMachineFixture(`plain-${field}`);
        await db.account.update({ where: { id: subject.accountId }, data: {
            encryptionMode: "plain", publicKey: null, contentPublicKey: null, contentPublicKeySig: null,
        } });
        const metadata = encodePlainMachineStoredContent(PUBLISHED_METADATA);
        const daemonState = encodePlainMachineStoredContent({ status: "running" });
        await db.machine.update({ where: { id: subject.machineId }, data: {
            metadata, daemonState, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        writeAccountStoredContentCompatibilityForSocket(subject.socket as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({ accountStoredContentCompatibility: { v: 1, protocolVersion: 4 } }));
        const event = field === "metadata" ? "machine-update-metadata" : "machine-update-state";
        const publish = (value: unknown, expectedVersion: number) => emit(subject, event, {
            machineId: subject.machineId, [field]: encodePlainMachineStoredContent(value), expectedVersion,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        });
        const control = field === "metadata" ? { ...PUBLISHED_METADATA, host: "updated-host" } : { status: "running", pid: 10 };
        expect(await publish(control, 0)).toHaveBeenCalledWith({ result: "success", version: 1 });

        const sibling = field === "metadata" ? "daemonState" : "metadata";
        const retained = encodePlainMachineStoredContent(field === "metadata"
            ? { status: "running", managedActivity: { kind: "idle", since: 10 } }
            : { ...PUBLISHED_METADATA, setup: { version: 1, revision: 2, exclusions: [], sources: [
                { kind: "direct", setup: {} }, { kind: "accountPreset", presetId: "saved-preset", presetRevision: 1, setup: {} },
            ] } });
        await db.machine.update({ where: { id: subject.machineId }, data: { [sibling]: retained } });

        expect(await publish({ ...control, privateValue: "not a published field" }, 1))
            .toHaveBeenCalledWith({ result: "error", message: "Invalid parameters" });
        const next = field === "metadata" ? { ...PUBLISHED_METADATA, host: "reconnected-host" } : { status: "running", pid: 20 };
        expect(await publish(next, 1)).toHaveBeenCalledWith({ result: "success", version: 2 });
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({
            [field]: encodePlainMachineStoredContent(next), [`${field}Version`]: 2, [sibling]: retained, [`${sibling}Version`]: 0,
        });
    });

    it("uses the exact Plain marker identity without requiring any client Account encryption material", async () => {
        const subject = await createEstablishedMachineFixture("plain-keyless");
        await db.account.update({ where: { id: subject.accountId }, data: {
            encryptionMode: "plain", publicKey: null, contentPublicKey: null, contentPublicKeySig: null,
        } });
        const metadata = encodePlainMachineStoredContent({ ...PUBLISHED_METADATA, host: "plain-host", finitePolicyV1: { accepting: false, runAtMost: 2 } });
        // A stored predecessor envelope may carry additive fields; this state-only
        // mutation must not re-admit unchanged metadata as a new strict write.
        const storedMetadata = encodeBase64(new TextEncoder().encode(JSON.stringify({
            ...JSON.parse(new TextDecoder().decode(decodeBase64(metadata))), futureEnvelopeField: true,
        })));
        const daemonState = encodePlainMachineStoredContent({ status: "running" });
        await db.machine.update({ where: { id: subject.machineId }, data: {
            metadata: storedMetadata, daemonState, dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        writeAccountStoredContentCompatibilityForSocket(subject.socket as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({ accountStoredContentCompatibility: { v: 1, protocolVersion: 4 } }));
        expect(await emit(subject, "machine-update-state", { machineId: subject.machineId, daemonState, expectedVersion: 0, expectedDataEncryptionKey: null }))
            .toHaveBeenCalledWith({ result: "key-mismatch" });
        expect(await emit(subject, "machine-update-state", { machineId: subject.machineId, daemonState, expectedVersion: 0, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }))
            .toHaveBeenCalledWith({ result: "success", version: 0 });
        expect(await emit(subject, "machine-update-metadata", { machineId: subject.machineId, metadata, expectedVersion: 0, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }))
            .toHaveBeenCalledWith({ result: "success", version: 1 });
        await db.account.update({ where: { id: subject.accountId }, data: { encryptionMode: "e2ee" } });
        expect(await emit(subject, "machine-update-state", { machineId: subject.machineId, daemonState, expectedVersion: 0, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }))
            .toHaveBeenCalledWith(expect.objectContaining({ result: "error" }));
        expect(await db.machine.findUniqueOrThrow({ where: { id: subject.machineId } })).toMatchObject({ daemonState, daemonStateVersion: 0 });
    });

    it("uses the admitted socket without token verifications for operation-capability publication", async () => {
        const subject = await createEstablishedMachineFixture("capabilities");
        const verifications = vi.spyOn(auth, "verifyTokenForRoute");

        const admitted = await emit(subject, MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, {
            machineId: subject.machineId,
            capabilities: { sessionSpawn: { protocolVersions: [1] } },
        });
        expect(admitted).toHaveBeenCalledWith(expect.objectContaining({ v: 1, result: "success", revision: 1 }));

        const changed = await emit(subject, MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, {
            machineId: subject.machineId,
            capabilities: { sessionSpawn: { protocolVersions: [1] }, pluginWebhookClaim: { protocolVersions: [1] } },
        });
        expect(changed).toHaveBeenCalledWith(expect.objectContaining({ v: 1, result: "success", revision: 2 }));

        const stored = await db.machine.findUnique({
            where: { id: subject.machineId },
            select: { operationProtocolCapabilitiesRevision: true },
        });
        expect(stored?.operationProtocolCapabilitiesRevision).toBe(2);
        expect(verifications.mock.calls.length).toBe(0);
    });
});
