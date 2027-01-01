import { signExternalActionMachineRpcRequestV1 } from "@happier-dev/protocol/actions/externalActionMachineSignature";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from "fastify";
import * as privacyKit from "privacy-kit";
import { randomUUID } from "node:crypto";
import { io as ioClient } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    encodePeerTcpTunnelBinaryFrameV2,
    PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
    PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT,
    type PeerTcpTunnelRelayEnvelope,
} from "@happier-dev/protocol";
import { RPC_ERROR_CODES, RPC_METHODS } from "@happier-dev/protocol/rpc";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import { callSocketRpc } from "@happier-dev/sync-client";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1 } from "@happier-dev/protocol/sessions/control/machineSessionTerminalV1";

import { auth } from "@/app/auth/auth";
import { eventRouter } from "@/app/events/eventRouter";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { revokeMachineInTx } from "@/app/machines/machineMutations";
import { mintProviderBrokerRelayAuthorizationV2 } from "@/app/machines/peer/mediation/tunnel/authorization";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { resolvePeerMediationGrantSigningConfig } from "@/app/machines/peer/mediation/mintDirectRouteGrantV1";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { computeExternalActionRequestEnvelopeDigestV1, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1 } from "@happier-dev/protocol";
import { deriveSessionCreationTagV1, PRESENT_USER_SESSION_CREATION_NAMESPACE } from "@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1";
import { buildSessionSpawnInitialInputLocalIdV1 } from "@happier-dev/protocol/sessions/messages/spawnedFirstTurn";
import { setEligibleMachineAccessGrantInTx } from "@/testkit/machineAccessGrant.testkit";
import { createAuthenticatedTestApp } from "./testkit/sqliteFastify";
import { registerSessionCreateOrLoadRoute } from "./routes/session/registerSessionCreateOrLoadRoute";
import { registerExternalActionRoutes } from "./routes/actions/registerExternalActionRoutes";
import { accessKeysRoutes } from "./routes/accessKeys/accessKeysRoutes";
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from "@happier-dev/protocol/machines/operationProtocolCapabilitiesV1";
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from "@happier-dev/protocol/actions/externalActionApi";
import { projectExternalActionRequesterHttpAuthorization } from "../../../../cli/src/api/externalActionExecutionAuthorization";
import { commitRestrictedDaemonSessionBirth, readRestrictedSessionHttpAuthority } from "../../../../cli/src/daemon/spawn/commitRestrictedDaemonSessionBirth";
import { startSocket } from "./socket";
import { readCurrentSocketCredential } from "./socket/socketCredentialCurrentness";
import type { Fastify as AppFastify } from "./types";

function waitForConnection(socket: ReturnType<typeof ioClient>): Promise<"connected" | "rejected"> {
    return new Promise((resolve) => {
        socket.once("connect", () => resolve("connected"));
        socket.once("connect_error", () => resolve("rejected"));
        socket.connect();
    });
}

function registerRpcMethod(socket: ReturnType<typeof ioClient>, method: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
            cleanup();
            reject(new Error(`Timed out registering RPC method: ${method}`));
        }, 5_000);
        const cleanup = () => {
            clearTimeout(timeout);
            socket.off(SOCKET_RPC_EVENTS.REGISTERED, onRegistered);
            socket.off(SOCKET_RPC_EVENTS.ERROR, onError);
        };
        const onRegistered = (payload: unknown) => {
            if (
                payload
                && typeof payload === "object"
                && (payload as { method?: unknown }).method === method
            ) {
                cleanup();
                resolve();
            }
        };
        const onError = (payload: unknown) => {
            cleanup();
            reject(new Error(`RPC registration failed: ${JSON.stringify(payload)}`));
        };
        socket.on(SOCKET_RPC_EVENTS.REGISTERED, onRegistered);
        socket.on(SOCKET_RPC_EVENTS.ERROR, onError);
        socket.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
    });
}

describe("ephemeral Runner socket admission", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-runner-socket-",
            initAuth: true,
            env: {
                HANDY_MASTER_SECRET: "runner-socket-secret",
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
            },
        });
    }, 480_000);

    afterEach(async () => {
        await db.ephemeralRunnerActivation.deleteMany();
        await db.accessKey.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    async function createOrdinaryMachine(accountId: string) {
        const { id: signInId } = await db.accountSignIn.create({ data: { accountId, kind: "terminal" } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keys = installationKeyPairFixture();
        await db.machine.create({ data: {
            id: machineId, accountId, signInId, installationId, installationMlDsa65PublicKey: keys.publicKey,
            metadata: encodePlainMachineStoredContent({ v: 1 }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        return {
            token: await auth.createToken(accountId, undefined,
                { kind: "terminal", authority: "account_automation", signIn: { existing: signInId } }),
            clientType: "machine-scoped",
            machineId,
            installationId,
            installationProof: signMachineInstallationProof({
                payload: { version: 1, installationId, machineId, accountId },
                privateKey: Buffer.from(keys.secretKey).toString("base64url"),
            }),
            ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        };
    }

    async function createFixture() {
        const account = await db.account.create({
            data: { publicKey: `runner-socket-${randomUUID()}`, encryptionMode: "plain" },
        });
        const activationId = randomUUID();
        const sessionId = `runner-session-${randomUUID()}`;
        const machineId = `runner-machine-${randomUUID()}`;
        const installationId = `runner-installation-${randomUUID()}`;
        const installation = installationKeyPairFixture();
        const installationPublicKey = privacyKit.encodeBase64(
            Uint8Array.from(installation.ed25519PublicKey),
            "base64url",
        ).replace(/=+$/u, "");
        const installationPrivateKey = privacyKit.encodeBase64(
            Uint8Array.from(installation.secretKey),
            "base64url",
        ).replace(/=+$/u, "");
        await db.session.create({
            data: {
                id: sessionId,
                accountId: account.id,
                tag: `runner-tag-${randomUUID()}`,
                metadata: "{}",
                encryptionMode: "plain",
                metadataLayoutVersion: 1,
            },
        });
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                kind: "ephemeral_session_runner",
                metadata: encodePlainMachineStoredContent({ v: 1 }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId,
                installationPublicKey: Buffer.from(installation.ed25519PublicKey),
                installationMlDsa65PublicKey: Buffer.from(installation.publicKey),
            },
        });
        await db.accessKey.create({
            data: { accountId: account.id, sessionId, machineId, data: "runner-scoped-access" },
        });
        await db.ephemeralRunnerActivation.create({
            data: {
                id: activationId,
                creatorAccountId: account.id,
                creatorTokenEpoch: account.tokenEpoch,
                draftId: `runner-draft-${randomUUID()}`,
                sessionId,
                machineId,
                state: "materialized",
                workspacePolicy: "choose_on_endpoint",
                homeServerIdentityId: "srv_runner_socket",
                activationSigningPublicKey: installationPublicKey,
                authoringCommitment: "a".repeat(43),
                artifact: {},
                endpointFactsRecipient: { mode: "plain", creatorAccountId: account.id },
            },
        });
        const principal = {
            kind: "ephemeral_session_runner" as const,
            authority: "session_runtime" as const,
            accountId: account.id,
            activationId,
            sessionId,
            machineId,
            installationId,
            installationPublicKey,
            creatorTokenEpoch: account.tokenEpoch,
        };
        const token = await auth.createToken(
            account.id,
            { ephemeralSessionRunnerPrincipal: principal },
            { signIn: { none: "readiness" }, kind: "ephemeral_session_runner", authority: "session_runtime" },
        );
        const accountToken = await auth.createToken(
            account.id,
            undefined,
            { signIn: { none: "readiness" }, kind: "account", authority: "present_user" },
        );
        const installationProof = signMachineInstallationProof({
            payload: { version: 1, installationId, machineId, accountId: account.id },
            privateKey: installationPrivateKey,
        });
        return { account, activationId, sessionId, machineId, installationId, installationPublicKey, installationProof, token, accountToken };
    }

    function createProviderBrokerOpen(input: Readonly<{
        accountId: string;
        targetMachineId: string;
        relaySocketId: string;
        tunnelId: string;
    }>): PeerTcpTunnelRelayEnvelope {
        const signingKey = resolvePeerMediationGrantSigningConfig(process.env);
        if (!signingKey.ok) throw new Error(signingKey.reasonCode);
        const minted = mintProviderBrokerRelayAuthorizationV2({
            accountId: input.accountId,
            targetMachineId: input.targetMachineId,
            relaySocketId: input.relaySocketId,
            binding: {
                v: 1,
                kind: "external_api_key",
                teamId: "runner-relay-team",
                resourceId: "runner-relay-resource",
                requestId: `request-${input.tunnelId}`,
                externalApiKeyId: "550e8400-e29b-41d4-a716-446655440000",
                operationId: "550e8400-e29b-41d4-a716-446655440001",
                brokerPlacementFingerprint: "a".repeat(64),
                assignedAccountId: input.accountId,
                assignedTeamMembershipId: "runner-relay-membership",
            },
            tunnelId: input.tunnelId,
            nowMs: Date.now(),
            ttlMs: 30_000,
            serverGateEnabled: true,
            serverCaps: {
                maxBytes: 1024 * 1024,
                maxFrameBytes: 64 * 1024,
                maxIdleMs: 10_000,
                maxDurationMs: 30_000,
            },
            signingKey,
        });
        if (!minted.ok) throw new Error(`failed to mint test relay grant: ${minted.reasonCode}`);
        return {
            v: 1,
            scopeUserId: input.accountId,
            sender: { kind: "user", socketId: input.relaySocketId },
            recipient: { kind: "machine", machineId: input.targetMachineId },
            frame: {
                v: 1,
                kind: "open",
                open: {
                    v: 1,
                    kind: "open",
                    tunnelId: input.tunnelId,
                    targetMachineId: input.targetMachineId,
                    routeKind: "server_relay",
                    selectedEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                    relayAuthorization: minted.relayAuthorization,
                },
            },
        };
    }

    function waitForRelayEnvelope(
        socket: ReturnType<typeof ioClient>,
        predicate: (envelope: PeerTcpTunnelRelayEnvelope) => boolean,
    ): Promise<PeerTcpTunnelRelayEnvelope> {
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                cleanup();
                reject(new Error("Timed out waiting for peer tunnel relay envelope"));
            }, 2_000);
            const cleanup = () => {
                clearTimeout(timeout);
                socket.off(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, onEnvelope);
            };
            const onEnvelope = (raw: unknown) => {
                const envelope = raw as PeerTcpTunnelRelayEnvelope;
                if (!predicate(envelope)) return;
                cleanup();
                resolve(envelope);
            };
            socket.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, onEnvelope);
        });
    }

    it("admits only the exact materialized Session and Machine sockets", async () => {
        const fixture = await createFixture();
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("socket server unavailable");
        const origin = `http://127.0.0.1:${address.port}`;
        const createSocket = (authPayload: Readonly<Record<string, unknown>>, token = fixture.token) => ioClient(origin, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: { token, ...authPayload },
        });
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            const session = createSocket({
                clientType: "session-scoped",
                sessionId: fixture.sessionId,
                machineId: fixture.machineId,
            });
            sockets.push(session);
            await expect(waitForConnection(session)).resolves.toBe("connected");

            const machine = createSocket({
                clientType: "machine-scoped",
                machineId: fixture.machineId,
                runtimeId: fixture.activationId,
                startupSource: "ephemeral-runner",
                installationId: fixture.installationId,
                installationPublicKey: fixture.installationPublicKey,
                installationProof: fixture.installationProof,
            });
            sockets.push(machine);
            await expect(waitForConnection(machine)).resolves.toBe("connected");

            for (const authPayload of [
                { clientType: "user-scoped" },
                { clientType: "session-scoped", sessionId: "other", machineId: fixture.machineId },
                { clientType: "session-scoped", sessionId: fixture.sessionId, machineId: "other" },
                { clientType: "session-scoped", sessionId: fixture.sessionId },
                { clientType: "machine-scoped", machineId: "other" },
            ]) {
                const denied = createSocket(authPayload);
                sockets.push(denied);
                await expect(waitForConnection(denied)).resolves.toBe("rejected");
            }

            const accountTokenImpostor = createSocket({
                clientType: "machine-scoped",
                machineId: fixture.machineId,
            }, fixture.accountToken);
            sockets.push(accountTokenImpostor);
            await expect(waitForConnection(accountTokenImpostor)).resolves.toBe("rejected");
        } finally {
            for (const socket of sockets) socket.close();
            await app.close();
        }
    }, 30_000);

    it("rejects Runner-bearer replay without the installation proof while preserving the current Machine owner", async () => {
        const fixture = await createFixture();
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("socket server unavailable");
        const origin = `http://127.0.0.1:${address.port}`;
        const machineAuth = {
            token: fixture.token,
            clientType: "machine-scoped",
            machineId: fixture.machineId,
            runtimeId: fixture.activationId,
            startupSource: "ephemeral-runner",
            installationId: fixture.installationId,
            installationPublicKey: fixture.installationPublicKey,
            installationProof: fixture.installationProof,
        } as const;
        const createMachineSocket = () => ioClient(origin, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: machineAuth,
        });
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            const owner = createMachineSocket();
            sockets.push(owner);
            await expect(waitForConnection(owner)).resolves.toBe("connected");

            const replay = ioClient(origin, {
                path: "/v1/updates",
                transports: ["websocket"],
                reconnection: false,
                autoConnect: false,
                auth: {
                    token: fixture.token,
                    clientType: "machine-scoped",
                    machineId: fixture.machineId,
                    runtimeId: fixture.activationId,
                    startupSource: "ephemeral-runner",
                },
            });
            sockets.push(replay);
            await expect(waitForConnection(replay)).resolves.toBe("rejected");
            expect(owner.connected).toBe(true);
        } finally {
            for (const socket of sockets) socket.close();
            await app.close();
        }
    }, 30_000);

    it("denies Runner-originated RPC calls before an ordinary Machine receives them", async () => {
        const fixture = await createFixture();
        const ordinary = await createOrdinaryMachine(fixture.account.id);
        const ordinaryMachineId = ordinary.machineId;
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("socket server unavailable");
        const origin = `http://127.0.0.1:${address.port}`;
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            const target = ioClient(origin, {
                path: "/v1/updates",
                transports: ["websocket"],
                reconnection: false,
                autoConnect: false,
                auth: ordinary,
            });
            const runner = ioClient(origin, {
                path: "/v1/updates",
                transports: ["websocket"],
                reconnection: false,
                autoConnect: false,
                auth: {
                    token: fixture.token,
                    clientType: "machine-scoped",
                    machineId: fixture.machineId,
                    runtimeId: fixture.activationId,
                    startupSource: "ephemeral-runner",
                    installationId: fixture.installationId,
                    installationPublicKey: fixture.installationPublicKey,
                    installationProof: fixture.installationProof,
                },
            });
            sockets.push(target, runner);
            await expect(Promise.all([
                waitForConnection(target),
                waitForConnection(runner),
            ])).resolves.toEqual(["connected", "connected"]);

            const methods = [
                `${ordinaryMachineId}:${RPC_METHODS.STOP_DAEMON}`,
                `${ordinaryMachineId}:${RPC_METHODS.DAEMON_VOICE_CLIENT_RAW_CREDENTIAL_MATERIALIZE}`,
            ];
            const receivedRequests: unknown[] = [];
            target.on(SOCKET_RPC_EVENTS.REQUEST, (request: unknown) => {
                receivedRequests.push(request);
            });
            for (const method of methods) {
                await registerRpcMethod(target, method);
            }

            for (const method of methods) {
                await expect(runner.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, {
                    method,
                    params: { request: "restricted-runner-call" },
                })).resolves.toEqual({
                    ok: false,
                    error: "Forbidden",
                    errorCode: RPC_ERROR_CODES.FORBIDDEN,
                });
            }
            expect(receivedRequests).toEqual([]);
        } finally {
            for (const socket of sockets) socket.close();
            await app.close();
        }
    }, 30_000);

    it("relays a valid signed provider-broker flow through only the current Runner Machine socket", async () => {
        const fixture = await createFixture();
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("socket server unavailable");
        const origin = `http://127.0.0.1:${address.port}`;
        const createSocket = (
            authPayload: Readonly<Record<string, unknown>>,
            token = fixture.token,
        ) => ioClient(origin, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: { token, ...authPayload },
        });
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            const owner = createSocket({ clientType: "user-scoped" }, fixture.accountToken);
            const runnerMachine = createSocket({
                clientType: "machine-scoped",
                machineId: fixture.machineId,
                runtimeId: fixture.activationId,
                startupSource: "ephemeral-runner",
                installationId: fixture.installationId,
                installationPublicKey: fixture.installationPublicKey,
                installationProof: fixture.installationProof,
            });
            const runnerSession = createSocket({
                clientType: "session-scoped",
                sessionId: fixture.sessionId,
                machineId: fixture.machineId,
            });
            sockets.push(owner, runnerMachine, runnerSession);
            await expect(Promise.all([
                waitForConnection(owner),
                waitForConnection(runnerMachine),
                waitForConnection(runnerSession),
            ])).resolves.toEqual(["connected", "connected", "connected"]);
            if (!owner.id || !runnerSession.id) throw new Error("socket identity unavailable");

            const tunnelId = `runner-provider-relay-${randomUUID()}`;
            const runnerReceivedOpen = waitForRelayEnvelope(
                runnerMachine,
                (envelope) => envelope.v === 1
                    && envelope.frame.kind === "open"
                    && envelope.frame.open.tunnelId === tunnelId,
            );
            owner.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createProviderBrokerOpen({
                accountId: fixture.account.id,
                targetMachineId: fixture.machineId,
                relaySocketId: owner.id,
                tunnelId,
            }));
            await expect(runnerReceivedOpen).resolves.toMatchObject({
                recipient: { kind: "machine", machineId: fixture.machineId },
                frame: { kind: "open", open: { tunnelId } },
            });

            const responsePayload = new TextEncoder().encode("provider-response");
            const ownerReceivedResponse = waitForRelayEnvelope(
                owner,
                (envelope) => envelope.v === 2,
            );
            runnerMachine.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, {
                v: 2,
                scopeUserId: fixture.account.id,
                sender: { kind: "machine", machineId: fixture.machineId },
                recipient: { kind: "user", socketId: owner.id },
                encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                frame: encodePeerTcpTunnelBinaryFrameV2({
                    header: {
                        version: 2,
                        kind: "data",
                        tunnelId,
                        direction: "daemon_to_client",
                        sequence: 0,
                        payloadLength: responsePayload.byteLength,
                    },
                    payload: responsePayload,
                }),
            } satisfies PeerTcpTunnelRelayEnvelope);
            await expect(ownerReceivedResponse).resolves.toMatchObject({
                sender: { kind: "machine", machineId: fixture.machineId },
                recipient: { kind: "user", socketId: owner.id },
            });

            const sessionTunnelId = `runner-session-relay-${randomUUID()}`;
            let sessionRelayReachedMachine = false;
            const observeSessionRelay = (envelope: PeerTcpTunnelRelayEnvelope) => {
                if (
                    envelope.v === 1
                    && envelope.frame.kind === "open"
                    && envelope.frame.open.tunnelId === sessionTunnelId
                ) {
                    sessionRelayReachedMachine = true;
                }
            };
            runnerMachine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, observeSessionRelay);
            runnerSession.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createProviderBrokerOpen({
                accountId: fixture.account.id,
                targetMachineId: fixture.machineId,
                relaySocketId: runnerSession.id,
                tunnelId: sessionTunnelId,
            }));
            await new Promise((resolve) => setTimeout(resolve, 100));
            runnerMachine.off(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, observeSessionRelay);
            expect(sessionRelayReachedMachine).toBe(false);

            const invalidGrant = createProviderBrokerOpen({
                accountId: fixture.account.id,
                targetMachineId: fixture.machineId,
                relaySocketId: owner.id,
                tunnelId: `invalid-grant-${randomUUID()}`,
            });
            if (invalidGrant.v !== 1 || invalidGrant.frame.kind !== "open") {
                throw new Error("unexpected relay test envelope");
            }
            const invalidGrantOpen = invalidGrant.frame.open;
            const invalidGrantAuthorization = invalidGrantOpen.relayAuthorization;
            if (invalidGrantAuthorization === undefined) {
                throw new Error("expected signed relay authorization");
            }
            const invalidSignatureRejection = waitForRelayEnvelope(
                owner,
                (envelope) => envelope.v === 1
                    && envelope.frame.kind === "abort"
                    && envelope.frame.tunnelId === invalidGrantOpen.tunnelId,
            );
            owner.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, {
                ...invalidGrant,
                frame: {
                    ...invalidGrant.frame,
                    open: {
                        ...invalidGrantOpen,
                        relayAuthorization: {
                            ...invalidGrantAuthorization,
                            signature: {
                                ...invalidGrantAuthorization.signature,
                                valueBase64Url: Buffer.from(new Uint8Array(3309).fill(1)).toString("base64url"),
                            },
                        },
                    },
                },
            });
            await expect(invalidSignatureRejection).resolves.toMatchObject({
                frame: { kind: "abort", reasonCode: "relay_authorization_invalid" },
            });

            const unsignedTunnelId = `unsigned-grant-${randomUUID()}`;
            const unsignedGrantRejection = new Promise<unknown>((resolve, reject) => {
                const timeout = setTimeout(() => {
                    owner.off("error", onError);
                    reject(new Error("Timed out waiting for unsigned relay rejection"));
                }, 2_000);
                const onError = (error: unknown) => {
                    clearTimeout(timeout);
                    owner.off("error", onError);
                    resolve(error);
                };
                owner.on("error", onError);
            });
            owner.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, {
                ...createProviderBrokerOpen({
                    accountId: fixture.account.id,
                    targetMachineId: fixture.machineId,
                    relaySocketId: owner.id,
                    tunnelId: unsignedTunnelId,
                }),
                frame: {
                    v: 1,
                    kind: "open",
                    open: {
                        v: 1,
                        kind: "open",
                        tunnelId: unsignedTunnelId,
                        targetMachineId: fixture.machineId,
                        routeKind: "server_relay",
                    },
                },
            });
            await expect(unsignedGrantRejection).resolves.toMatchObject({
                type: "peer-tunnel",
            });

            const wrongTarget = createProviderBrokerOpen({
                accountId: fixture.account.id,
                targetMachineId: fixture.machineId,
                relaySocketId: owner.id,
                tunnelId: `wrong-target-${randomUUID()}`,
            });
            if (wrongTarget.v !== 1 || wrongTarget.frame.kind !== "open") {
                throw new Error("unexpected relay test envelope");
            }
            const wrongTargetOpen = wrongTarget.frame.open;
            const wrongTargetRejection = waitForRelayEnvelope(
                owner,
                (envelope) => envelope.v === 1
                    && envelope.frame.kind === "abort"
                    && envelope.frame.tunnelId === wrongTargetOpen.tunnelId,
            );
            owner.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, {
                ...wrongTarget,
                recipient: { kind: "machine", machineId: "another-machine" },
                frame: {
                    ...wrongTarget.frame,
                    open: { ...wrongTargetOpen, targetMachineId: "another-machine" },
                },
            });
            await expect(wrongTargetRejection).resolves.toMatchObject({
                frame: { kind: "abort", reasonCode: "relay_authorization_invalid" },
            });

            const disconnected = new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(() => reject(new Error("revoked Runner Machine stayed connected")), 2_000);
                runnerMachine.once("disconnect", () => {
                    clearTimeout(timeout);
                    resolve();
                });
            });
            await inTx(async (tx) => {
                const result = await revokeMachineInTx(tx, {
                    accountId: fixture.account.id,
                    machineId: fixture.machineId,
                });
                expect(result.ok).toBe(true);
            });
            await disconnected;

            const revokedTunnelId = `revoked-runner-relay-${randomUUID()}`;
            const revokedRejection = waitForRelayEnvelope(
                owner,
                (envelope) => envelope.v === 1
                    && envelope.frame.kind === "abort"
                    && envelope.frame.tunnelId === revokedTunnelId,
            );
            owner.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createProviderBrokerOpen({
                accountId: fixture.account.id,
                targetMachineId: fixture.machineId,
                relaySocketId: owner.id,
                tunnelId: revokedTunnelId,
            }));
            await expect(revokedRejection).resolves.toMatchObject({
                frame: { kind: "abort", reasonCode: "route_unavailable" },
            });
        } finally {
            for (const socket of sockets) socket.close();
            await app.close();
        }
    }, 30_000);

    it("admits a Restricted installation only on its own Machine socket", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const signIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: "terminal" } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keys = installationKeyPairFixture();
        await db.machine.create({ data: {
            id: machineId, accountId: account.id, signInId: signIn.id, installationId,
            installationMlDsa65PublicKey: keys.publicKey, accessClass: "restricted",
            metadata: encodePlainMachineStoredContent({ host: "restricted", platform: "linux", happyCliVersion: "test",
                homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const other = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
        const homeId = await getOrCreateServerIdentityId();
        const token = await auth.createToken(account.id, {
            restrictedMachine: { v: 1, homeId, machineId, installationId },
        }, { kind: "restricted_machine", authority: "account_automation", signIn: { existing: signIn.id } });
        const accountToken = await auth.createToken(account.id, undefined,
            { kind: "account", authority: "present_user", signIn: { none: "readiness" } });
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("socket server unavailable");
        const sockets: ReturnType<typeof ioClient>[] = [];
        const connect = (authPayload: Readonly<Record<string, unknown>>) => {
            const socket = ioClient(`http://127.0.0.1:${address.port}`, {
                path: "/v1/updates", transports: ["websocket"], reconnection: false, autoConnect: false,
                auth: { token, accountStoredContentCompatibility: { v: 1, protocolVersion: 4 }, ...authPayload },
            });
            sockets.push(socket);
            return socket;
        };
        const installation = {
            installationId,
            installationProof: signMachineInstallationProof({
                payload: { version: 1, installationId, machineId, accountId: account.id },
                privateKey: Buffer.from(keys.secretKey).toString("base64url"),
            }),
        };
        try {
            for (const attempt of [
                { clientType: "user-scoped" },
                { clientType: "session-scoped", sessionId: randomUUID(), machineId, ...installation },
                { clientType: "machine-scoped", machineId: other.id, ...installation },
                { clientType: "machine-scoped", machineId, installationId },
            ]) {
                await expect(waitForConnection(connect(attempt))).resolves.toBe("rejected");
            }

            const watcher = connect({ clientType: "user-scoped", token: accountToken });
            await expect(waitForConnection(watcher)).resolves.toBe("connected");
            const announced: unknown[] = [];
            watcher.on("ephemeral", payload => { if (payload?.type === "machine-activity") announced.push(payload); });
            const daemon = connect({ clientType: "machine-scoped", machineId, ...installation });
            await expect(waitForConnection(daemon)).resolves.toBe("connected");
            // Open Apps show a computer as unreachable until the Home says that it connected again.
            await expect.poll(() => announced).toContainEqual(expect.objectContaining({ id: machineId, active: true, reconnected: true }));
            const readLastActiveAt = async () =>
                (await db.machine.findUniqueOrThrow({ where: { id: machineId } })).lastActiveAt.getTime();
            await daemon.timeout(5_000).emitWithAck("ping");
            const connectedAt = await readLastActiveAt();
            await expect.poll(() => Date.now()).toBeGreaterThan(connectedAt);
            daemon.emit("machine-alive", { machineId, time: Date.now() });
            await expect.poll(readLastActiveAt).toBeGreaterThan(connectedAt);

            const owner = connect({ clientType: "user-scoped", token: accountToken });
            await expect(waitForConnection(owner)).resolves.toBe("connected");

            const method = `${machineId}:${RPC_METHODS.MACHINES_VITALS_GET}`;
            daemon.on(SOCKET_RPC_EVENTS.REQUEST, (_request, respond) => respond({ state: "reporting" }));
            await registerRpcMethod(daemon, method);
            const serverSocket = [...eventRouter.getConnections(account.id) ?? []]
                .find(connection => connection.socket.id === daemon.id)?.socket;
            if (!serverSocket) throw new Error("Restricted socket connection unavailable");
            const credential = await readCurrentSocketCredential(account.id, serverSocket);
            expect(credential).toMatchObject({
                authTokenKind: "restricted_machine", authority: "account_automation",
                restrictedMachine: { v: 1, homeId, machineId, installationId },
            });
            expect(credential).not.toHaveProperty("ephemeralSessionRunnerPrincipal");
            expect(credential).not.toHaveProperty("apiTokenPrincipal");
            await expect(callSocketRpc({ socket: owner, target: { kind: "machine", id: machineId },
                method: RPC_METHODS.MACHINES_VITALS_GET, params: {}, content: { mode: "plain" }, timeoutMs: 5_000 }))
                .resolves.toEqual({ state: "reporting" });
            await expect(registerRpcMethod(daemon, RPC_METHODS.MACHINES_VITALS_GET)).rejects.toThrow("Forbidden");
            await expect(registerRpcMethod(daemon, `${other.id}:${RPC_METHODS.MACHINES_VITALS_GET}`)).rejects.toThrow("Forbidden");
            await expect(daemon.timeout(5_000).emitWithAck(SOCKET_RPC_EVENTS.CALL, { method, params: {} }))
                .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });

            const state = { expectedVersion: 0, expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                daemonState: encodePlainMachineStoredContent({ status: "running" }) };
            await expect(daemon.timeout(5_000).emitWithAck("machine-update-state", { ...state, machineId: other.id }))
                .resolves.toMatchObject({ result: "error" });
            await expect(daemon.timeout(5_000).emitWithAck("machine-update-state", { ...state, machineId }))
                .resolves.toMatchObject({ result: "success", version: 1 });
            expect((await db.machine.findUniqueOrThrow({ where: { id: other.id } })).daemonStateVersion).toBe(0);

            const requester = await db.account.create({ data: { encryptionMode: "plain" } });
            const hostSessionId = randomUUID();
            const lastActiveAt = new Date();
            const hosted = await db.session.create({ data: {
                id: hostSessionId, accountId: requester.id, tag: randomUUID(), active: true, metadata: "{}",
                lastActiveAt, runtimeMachineTarget: {
                    homeId, accountId: requester.id, sessionId: hostSessionId, machineId, installationId,
                },
            } });
            const sibling = await db.session.create({ data: {
                accountId: account.id, tag: randomUUID(), active: true, metadata: "{}", lastActiveAt,
            } });
            const capture = (sessionId: string) => daemon.timeout(5_000)
                .emitWithAck(MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, { v: 1, sessionId });
            const finalize = (sessionId: string) => daemon.timeout(5_000)
                .emitWithAck(MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1, { v: 1, sessionId,
                    authority: { kind: "legacy-heartbeat", committedFenceMs: lastActiveAt.getTime() } });
            await expect(capture(hosted.id)).resolves.toMatchObject({ status: "captured" });
            await expect(capture(sibling.id)).resolves.toMatchObject({ status: "rejected" });
            await expect(finalize(sibling.id)).resolves.toMatchObject({ status: "rejected", reason: "unauthorized" });
            await expect(finalize(hosted.id)).resolves.toMatchObject({ status: "closed" });
            expect((await db.session.findUniqueOrThrow({ where: { id: sibling.id } })).active).toBe(true);
            expect((await db.session.findUniqueOrThrow({ where: { id: hosted.id } })).active).toBe(false);

            const observed: string[] = [];
            const ownUpdate = new Promise<void>(resolve => daemon.on("ephemeral", payload => {
                if (payload?.type !== "machine-activity") return;
                observed.push(payload.id);
                if (payload.id === machineId) resolve();
            }));
            for (const recipientFilter of [
                { type: "all-user-authenticated-connections" } as const,
                { type: "user-machine-scoped-only" } as const,
                { type: "machine-only", machineId: other.id } as const,
                { type: "machine-only", machineId } as const,
            ]) {
                const id = recipientFilter.type === "machine-only" ? recipientFilter.machineId : "account-wide";
                await eventRouter.emitEphemeral({ userId: account.id, recipientFilter,
                    payload: { type: "machine-activity", id, active: true, activeAt: Date.now() } });
            }
            await ownUpdate;
            expect(observed).toEqual([machineId]);

            // A start waits here for what the person's device sealed to this installation; the Home says when it is there.
            const published: string[] = [];
            const ownBirth = new Promise<void>(resolve => daemon.on("ephemeral", payload => {
                if (payload?.type !== "machine-session-birth-published") return;
                published.push(payload.sessionId);
                if (payload.sessionId === hosted.id) resolve();
            }));
            const birth = { custodianAccountId: account.id, machineId, installationId, sessionId: sibling.id };
            eventRouter.emitRestrictedSessionBirthPublished({ ...birth, machineId: other.id });
            eventRouter.emitRestrictedSessionBirthPublished({ ...birth, installationId: randomUUID() });
            eventRouter.emitRestrictedSessionBirthPublished({ ...birth, sessionId: hosted.id });
            await expect(Promise.race([ownBirth.then(() => "published"), new Promise(resolve => setTimeout(resolve, 5_000, "silent"))]))
                .resolves.toBe("published");
            expect(published).toEqual([hosted.id]);
        } finally {
            for (const socket of sockets) socket.close();
            await app.close();
        }
    }, 30_000);

    it("accepts only the signed first message of a guest's Start over a Restricted connection", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" });
        const custodian = await db.account.create({ data: { publicKey: `custodian-${randomUUID()}`, encryptionMode: "plain" } });
        const guest = await db.account.create({ data: { publicKey: `guest-${randomUUID()}`, encryptionMode: "plain" } });
        const signIn = await db.accountSignIn.create({ data: { accountId: custodian.id, kind: "terminal" } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keys = installationKeyPairFixture();
        await db.machine.create({ data: {
            id: machineId, accountId: custodian.id, signInId: signIn.id, installationId, active: true,
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), accessClass: "restricted",
            metadata: encodePlainMachineStoredContent({ host: "restricted", platform: "linux", happyCliVersion: "test",
                homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId,
            principal: { kind: "account", accountId: guest.id }, level: "view" }))).toMatchObject({ kind: "saved" });
        const homeId = await getOrCreateServerIdentityId();
        const token = await auth.createToken(custodian.id, {
            restrictedMachine: { v: 1, homeId, machineId, installationId },
        }, { kind: "restricted_machine", authority: "account_automation", signIn: { existing: signIn.id } });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        startSocket(app);
        registerSessionCreateOrLoadRoute(app);
        accessKeysRoutes(app);
        registerExternalActionRoutes(app, { dispatch: async () => ({ kind: "placement_error", code: "target_unavailable" }) });
        const serverHttpBaseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
        const daemon = ioClient(serverHttpBaseUrl, {
            path: "/v1/updates", transports: ["websocket"], reconnection: false, autoConnect: false,
            auth: { token, accountStoredContentCompatibility: { v: 1, protocolVersion: 4 }, clientType: "machine-scoped", machineId,
                installationId,
                installationProof: signMachineInstallationProof({
                    payload: { version: 1, installationId, machineId, accountId: custodian.id },
                    privateKey: Buffer.from(keys.secretKey).toString("base64url"),
                }) },
        });
        try {
            await expect(waitForConnection(daemon)).resolves.toBe("connected");
            const connection = [...eventRouter.getConnections(custodian.id) ?? []].find(({ socket }) => socket.id === daemon.id)?.socket;
            if (!connection) throw new Error("Restricted socket connection unavailable");
            expect({ capabilities: connection.listenerCount(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1),
                firstMessage: connection.listenerCount(SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1) })
                .toEqual({ capabilities: 1, firstMessage: 1 });
            // Connecting withdrew the previous daemon's capabilities. Guests can start here once this daemon publishes its own.
            expect(await daemon.timeout(30_000).emitWithAck(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, { machineId,
                capabilities: { sessionInputAdmission: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] } } }))
                .toMatchObject({ result: "success" });
            const requestId = randomUUID();
            const creationKey = randomUUID();
            const target = { kind: "machine" as const, machineId };
            const envelope = { v: 1 as const, requestId, target, input: { creationKey, initialInput: { text: "Start here" },
                directory: { kind: "path", path: "/workspace" },
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } } } };
            const guestToken = await auth.createToken(guest.id, undefined,
                { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
            const minted = await app.inject({ method: "POST", url: bindExternalActionExecutionAuthorizationHttpPathV1("session.spawn_new"),
                headers: { authorization: `Bearer ${guestToken}` }, payload: { v: 1, machineId, envelope } });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            expect(authorization.binding).toMatchObject({ accountId: guest.id, custodianAccountId: custodian.id, machineId, installationId,
                restrictedTarget: true, verifiedPresentSessionSpawnCreationTag: expect.any(String) });
            const projected = await projectExternalActionRequesterHttpAuthorization({ authorization, serverId: homeId,
                serverIdentityId: homeId, serverHttpBaseUrl, target, installationId, privateKey: keys.secretKey,
                rootAdmitted: true, isCurrent: async () => true });
            const authority = projected && readRestrictedSessionHttpAuthority(projected, token);
            if (!projected || !authority) throw new Error("Expected the Restricted daemon to hold the signed Start");
            const birth = await commitRestrictedDaemonSessionBirth({ authorization: projected, authority, token,
                metadata: { path: "/workspace", host: "restricted", homeDir: "/home/test", happyHomeDir: "/home/test/.happier",
                    happyLibDir: "/home/test/lib", happyToolsDir: "/home/test/tools", machineId } });
            expect(birth, "Home must commit the Restricted Session").toMatchObject({ created: true });
            const sessionId = birth!.sessionId;
            // The guest's own app binds the new Session to the Machine. The daemon waits for that before sending.
            const bound = await app.inject({ method: "POST", url: `/v1/access-keys/${sessionId}/${machineId}`,
                headers: { authorization: `Bearer ${guestToken}` }, payload: { data: "session-machine-control:fixture" } });
            expect(bound.statusCode, bound.body).toBe(200);
            const send = async (localId: string, signed: boolean) => {
                const request = { v: 1 as const, sessionId, targetMachineId: machineId, localId,
                    content: { t: "plain" as const, v: { role: "user", content: { type: "text", text: "Start here" } } },
                    requestedAction: { v: 1 as const, kind: "send_now" as const } };
                const effect = { effectActionId: "session.message.send" as const, installationId, target: { kind: "session" as const, sessionId } };
                const externalAction = { v: 1 as const, authorization, ...effect, machineSignature: signExternalActionMachineRpcRequestV1({
                    ...effect, authorizationToken: authorization.token, requestId, event: SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
                    method: SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, params: request, privateKey: keys.secretKey }) };
                return await daemon.timeout(30_000).emitWithAck(SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
                    signed ? { ...request, externalAction } : request);
            };
            const localId = buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: deriveSessionCreationTagV1({
                callerCreationNamespace: PRESENT_USER_SESSION_CREATION_NAMESPACE, creationKey }) });
            const unauthorized = { v: 1, result: { status: "rejected", code: "session_input_unauthorized" } };
            expect.soft(await send(localId, false)).toMatchObject(unauthorized);
            expect.soft(await send("a-later-send", true)).toMatchObject(unauthorized);
            expect.soft(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
            expect(await send(localId, true)).toEqual({ v: 1, result: { status: "accepted", localId } });
            expect(await db.sessionPendingMessage.findMany({ where: { sessionId }, select: { localId: true, inputAdmissionReceipt: true } }))
                .toMatchObject([{ localId, inputAdmissionReceipt: {
                    verifiedPresentUser: true, actorAccountId: guest.id, sessionRelationship: "owner" } }]);
        } finally {
            daemon.close();
            await app.close();
            harness.resetEnv();
        }
    });

    it("keeps the temporary Runner Machine out of broad Machine activity fanout", async () => {
        const fixture = await createFixture();
        const { token: persistentToken, ...persistentAuth } = await createOrdinaryMachine(fixture.account.id);
        const persistentMachineId = persistentAuth.machineId;
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("socket server unavailable");
        const origin = `http://127.0.0.1:${address.port}`;
        const createSocket = (
            authPayload: Readonly<Record<string, unknown>>,
            token = fixture.token,
        ) => ioClient(origin, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: { token, ...authPayload },
        });
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            const owner = createSocket({ clientType: "user-scoped" }, fixture.accountToken);
            sockets.push(owner);
            await expect(waitForConnection(owner)).resolves.toBe("connected");
            const machineActivity: Array<Readonly<{ id: string; active: boolean }>> = [];
            owner.on("ephemeral", (payload: unknown) => {
                const event = payload as { type?: string; id?: string; active?: boolean } | null;
                if (event?.type !== "machine-activity" || typeof event.id !== "string") return;
                machineActivity.push({ id: event.id, active: event.active === true });
            });

            const runnerMachine = createSocket({
                clientType: "machine-scoped",
                machineId: fixture.machineId,
                runtimeId: fixture.activationId,
                startupSource: "ephemeral-runner",
                installationId: fixture.installationId,
                installationPublicKey: fixture.installationPublicKey,
                installationProof: fixture.installationProof,
            });
            sockets.push(runnerMachine);
            await expect(waitForConnection(runnerMachine)).resolves.toBe("connected");
            runnerMachine.close();

            // The ordinary persistent daemon keeps its broad activity contract, so an
            // absent Runner event proves the exclusion rather than a silent harness.
            const persistentMachine = createSocket(persistentAuth, persistentToken);
            sockets.push(persistentMachine);
            await expect(waitForConnection(persistentMachine)).resolves.toBe("connected");
            const deadline = Date.now() + 5_000;
            while (Date.now() < deadline && !machineActivity.some(({ id }) => id === persistentMachineId)) {
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
            expect(machineActivity).toContainEqual({ id: persistentMachineId, active: true });
            expect(machineActivity.filter(({ id }) => id === fixture.machineId)).toEqual([]);
        } finally {
            for (const socket of sockets) socket.close();
            await app.close();
        }
    }, 30_000);

    it("disconnects both established restricted profiles after exact Machine revocation and rejects reconnect", async () => {
        const fixture = await createFixture();
        const app = Fastify({ logger: false }) as unknown as AppFastify;
        startSocket(app);
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("socket server unavailable");
        const origin = `http://127.0.0.1:${address.port}`;
        const createSocket = (
            authPayload: Readonly<Record<string, unknown>>,
            token = fixture.token,
        ) => ioClient(origin, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: { token, ...authPayload },
        });
        const sessionAuth = {
            clientType: "session-scoped",
            sessionId: fixture.sessionId,
            machineId: fixture.machineId,
        } as const;
        const machineAuth = {
            clientType: "machine-scoped",
            machineId: fixture.machineId,
            runtimeId: fixture.activationId,
            startupSource: "ephemeral-runner",
            installationId: fixture.installationId,
            installationPublicKey: fixture.installationPublicKey,
            installationProof: fixture.installationProof,
        } as const;
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            const session = createSocket(sessionAuth);
            const machine = createSocket(machineAuth);
            const ownerSession = createSocket({
                clientType: "session-scoped",
                sessionId: fixture.sessionId,
            }, fixture.accountToken);
            sockets.push(session, machine, ownerSession);
            await expect(Promise.all([
                waitForConnection(session),
                waitForConnection(machine),
                waitForConnection(ownerSession),
            ])).resolves.toEqual(["connected", "connected", "connected"]);

            const disconnected = [session, machine].map((socket) => new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("restricted Runner socket stayed connected")), 5_000);
                socket.once("disconnect", () => {
                    clearTimeout(timer);
                    resolve();
                });
            }));
            await inTx(async (tx) => {
                const result = await revokeMachineInTx(tx, {
                    accountId: fixture.account.id,
                    machineId: fixture.machineId,
                });
                expect(result.ok).toBe(true);
            });
            await Promise.all(disconnected);
            expect(ownerSession.connected).toBe(true);

            const sessionReconnect = createSocket(sessionAuth);
            const machineReconnect = createSocket(machineAuth);
            sockets.push(sessionReconnect, machineReconnect);
            await expect(Promise.all([
                waitForConnection(sessionReconnect),
                waitForConnection(machineReconnect),
            ])).resolves.toEqual(["rejected", "rejected"]);
        } finally {
            for (const socket of sockets) socket.close();
            await app.close();
        }
    }, 30_000);
});
