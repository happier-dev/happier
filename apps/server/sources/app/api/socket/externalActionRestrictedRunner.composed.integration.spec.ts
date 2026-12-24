import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import {
    SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
    encodeBase64,
    encodePlainMachineStoredContent,
    normalizeActionsSettingsV1,
    sealBoxBundle,
    sealEncryptedDataKeyEnvelopeV1,
    type ExternalActionExecutionAuthorizationV1,
} from "@happier-dev/protocol";
import {
    EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
} from "@happier-dev/protocol/actions";
import { formatAccountApiTokenCredentialV1 } from "@happier-dev/protocol/auth/accountApiTokens";
import { admitAccountWritePolicy } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { wrapApiTokenEncryptionAccessV2 } from "@happier-dev/protocol/crypto/apiTokenEncryptionAccess";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { RunnerRuntimeBootstrapV1Schema } from "@happier-dev/protocol/ephemeralRunner/bootstrap";
import { signRunnerEndpointProjectionProofV1 } from "@happier-dev/protocol/ephemeralRunner/endpointProjection";
import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    createSessionOwnerMetadataV1,
    projectSessionSharedMetadataV1,
} from "@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1";
import { sealSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
import { projectVerifiedOtherResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { io as ioClient } from "socket.io-client";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ZodTypeProvider } from "fastify-type-provider-zod";

import { auth } from "@/app/auth/auth";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { enableErrorHandlers } from "@/app/api/utils/enableErrorHandlers";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { registerEphemeralRunnerRoutes } from "@/app/ephemeralRunner/routes";
import {
    RUNNER_MACHINE_CONTENT_KEY,
    materializationFixture,
    materializationRequest,
    protectedMaterializationRequest,
} from "@/app/ephemeralRunner/runnerMaterialization.testkit";
import { initializeServerIdentityCache } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createEnvPatcher } from "@/testkit/env";

import { registerExternalActionRoutes } from "../routes/actions/registerExternalActionRoutes";
import { registerAccountEncryptionRoutes } from "../routes/account/registerAccountEncryptionRoutes";
import { registerAccountSettingsRoutes } from "../routes/account/registerAccountSettingsRoutes";
import { registerAccountApiTokenManagementRoutes } from "../routes/auth/registerAccountApiTokenManagementRoutes";
import { featuresRoutes } from "../routes/features/featuresRoutes";
import { registerSessionListingRoutes } from "../routes/session/registerSessionListingRoutes";
import { registerSessionMessageRoutes } from "../routes/session/registerSessionMessageRoutes";
import { sessionPendingRoutes } from "../routes/session/pendingRoutes";
import { machinesRoutes } from "../routes/machines/machinesRoutes";
import { registerAutomationSessionSendSelectionRoute } from "../routes/automations/registerAutomationActionRoutes";
import { startSocket } from "../socket";
import { plainPrivateLabel, prepareCurrentE2eeAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";

type TestSdkClient = Readonly<{
    actions: Readonly<{
        session: Readonly<{
            message: Readonly<{
                send: (
                    input: Readonly<{ sessionId: string; message: string; localId: string }>,
                    options: Readonly<{ target: Readonly<{ kind: "session"; sessionId: string }> }>,
                ) => Promise<unknown>;
            }>;
        }>;
    }>;
    close: () => Promise<void>;
}>;

type TestSocket = ReturnType<typeof ioClient>;
type TestPendingEnqueue = (
    request: Readonly<Record<string, unknown>>,
    options?: Readonly<{ callerInputAuthorization?: ExternalActionExecutionAuthorizationV1 }>,
) => Promise<unknown>;
type TestRunnerMachineClient = Readonly<{
    connect: () => Promise<void>;
    close: () => Promise<void>;
    enqueueSessionPending: TestPendingEnqueue;
}>;
type TestRunnerBootstrap =
    | Readonly<{ mode: "plain" }>
    | Readonly<{ mode: "e2ee"; sessionDataEncryptionKey: Uint8Array; machineContentKey: Uint8Array }>;

async function importTestModule<T>(specifier: string): Promise<T> {
    // This composition deliberately exercises current CLI and SDK source from
    // the server harness. Dynamic import keeps server typechecking rooted in
    // this package while Vitest loads the real neighboring implementations.
    return import(specifier) as Promise<T>;
}

function waitForConnection(socket: ReturnType<typeof ioClient>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            socket.off("connect", onConnect);
            socket.off("connect_error", onConnectError);
        };
        const onConnect = () => {
            cleanup();
            resolve();
        };
        const onConnectError = (error: unknown) => {
            cleanup();
            reject(error);
        };
        socket.on("connect", onConnect);
        socket.on("connect_error", onConnectError);
    });
}

function waitForRpcRegistration(
    socket: ReturnType<typeof ioClient>,
    method: string,
): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const retry = setInterval(() => {
            socket.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
        }, 50);
        const cleanup = () => {
            clearInterval(retry);
            socket.off(SOCKET_RPC_EVENTS.REGISTERED, onRegistered);
            socket.off(SOCKET_RPC_EVENTS.ERROR, onError);
            socket.off("disconnect", onDisconnect);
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
            reject(new Error(`Restricted Runner RPC registration failed: ${JSON.stringify(payload)}`));
        };
        const onDisconnect = (reason: string) => {
            cleanup();
            reject(new Error(`Restricted Runner RPC socket disconnected before registration: ${reason}`));
        };
        socket.on(SOCKET_RPC_EVENTS.REGISTERED, onRegistered);
        socket.on(SOCKET_RPC_EVENTS.ERROR, onError);
        socket.on("disconnect", onDisconnect);
        socket.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
    });
}

/** The bootstrap and metadata a creator App seals for its reviewed Runner; the Home relays the first and stores the rest. */
async function createRunnerThroughHome(mode: "plain" | "e2ee", endpoint: string) {
    const recoverySecret = tweetnacl.randomBytes(32);
    const content = tweetnacl.box.keyPair();
    const fixture = await materializationFixture(mode, false, false, mode === "plain" ? undefined
        : { signingKey: tweetnacl.sign.keyPair.fromSeed(recoverySecret), content });
    const { activation } = fixture.created;
    const { launchManifestCommitment, machineContentKeyBinding } = fixture.review;
    const metadata = { path: "/work/materialized-runner", host: "runner.example.test", version: "0.3.0",
        os: "linux", machineId: activation.machineId, homeDir: "/runner/home", happyHomeDir: "/runner/home" };
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error("Expected the creator's owner metadata");
    const shared = projectSessionSharedMetadataV1({ metadata });
    const sessionDataKey = tweetnacl.randomBytes(32);
    const enrollment = mode === "plain" ? null : await enrollE2eeFixtureAccount(fixture.account.id, recoverySecret);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: fixture.account.id } });

    const sealedBootstrap = encodeBase64(sealBoxBundle({
        plaintext: new TextEncoder().encode(JSON.stringify(RunnerRuntimeBootstrapV1Schema.parse({
            v: 1, purpose: "happier.ephemeral-session-runner.runtime",
            homeServerIdentityId: activation.homeServerIdentityId, activationId: activation.activationId,
            creatorAccountId: fixture.account.id, sessionId: activation.sessionId, machineId: activation.machineId,
            installationId: fixture.claim.payload.installation.installationId, launchManifestCommitment,
            ...(mode === "plain" ? { storedContent: { mode }, machineContent: { mode } } : {
                storedContent: { mode, sessionDataEncryptionKey: encodeBase64(sessionDataKey, "base64url") },
                machineContent: { mode, binding: machineContentKeyBinding,
                    machineContentKeyBase64Url: encodeBase64(RUNNER_MACHINE_CONTENT_KEY, "base64url") },
            }),
        }))),
        recipientPublicKey: decodeBase64(fixture.claim.payload.runnerBoxPublicKey, "base64url"),
        randomBytes: tweetnacl.randomBytes,
    }), "base64url");
    const { encrypt } = await importTestModule<{
        encrypt: (key: Uint8Array, variant: "dataKey", data: unknown) => Uint8Array;
    }>("../../../../../cli/src/api/encryption.ts");
    const base = enrollment
        ? (await protectedMaterializationRequest(fixture, projectVerifiedOtherResourceRecipientV1(enrollment.binding), sessionDataKey)).request
        : materializationRequest(fixture);
    const accountToken = await auth.createToken(fixture.account.id, undefined,
        { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
    const response = await fetch(`${endpoint}/v1/ephemeral-runners/activations/${activation.activationId}/session`, {
        method: "PUT",
        headers: { authorization: `Bearer ${accountToken}`, "content-type": "application/json" },
        body: JSON.stringify({ ...base, sealedBootstrap,
            session: { ...base.session, requestedStorageState: "machine_only",
                metadata: mode === "plain" ? JSON.stringify(shared) : encodeBase64(encrypt(sessionDataKey, "dataKey", shared)),
                ownerMetadata: mode === "plain" ? createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)
                    : sealSessionOwnerMetadataEnvelopeV1({
                        material: accountScopedWriteV2At ? { type: "contentRoot", contentRoot } : { type: "dataKey", machineKey: content.secretKey },
                        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
                        ownerMetadata: owner.ownerMetadata, randomBytes: tweetnacl.randomBytes }) },
            machine: { ...base.machine, metadata: mode === "plain" ? encodePlainMachineStoredContent({ host: metadata.host })
                : encodeBase64(encrypt(RUNNER_MACHINE_CONTENT_KEY, "dataKey", { host: metadata.host })) },
        }),
    });
    const materialized = await response.json();
    expect(materialized, JSON.stringify(materialized)).toMatchObject({ status: "materialized" });

    // The person's API token, as their App creates it for this Account.
    const tokenId = randomUUID();
    if (!enrollment) {
        const { token } = await auth.createApiToken({ accountId: fixture.account.id, tokenId, label: plainPrivateLabel("Restricted Runner composition") });
        return { fixture, sessionDataKey, sealedBootstrap, accountToken, credential: token };
    }
    const wrappingSecret = tweetnacl.randomBytes(32);
    const pins = { serverIdentityId: activation.homeServerIdentityId, accountId: fixture.account.id,
        contentPublicKey: encodeBase64(content.publicKey), accountXWingPublicKey: enrollment.binding.xWingDraft11Pk };
    const access = await wrapApiTokenEncryptionAccessV2({ context: { tokenId, ...pins }, wrappingSecret,
        contentPrivateKey: content.secretKey, contentRoot, randomBytes: tweetnacl.randomBytes });
    const { token } = await auth.createApiToken({ accountId: fixture.account.id, tokenId, encryption: { access },
        label: await prepareCurrentE2eeAccountApiTokenLabel(fixture.account.id, tokenId, "Restricted Runner composition") });
    return { fixture, sessionDataKey, sealedBootstrap, accountToken,
        credential: formatAccountApiTokenCredentialV1({ bearer: token, wrappingSecret: encodeBase64(wrappingSecret, "base64url"), ...pins }) };
}

describe("protected SDK Session-targeted transport dispatch to a restricted Runner", () => {
    let harness: LightSqliteHarness | undefined;
    const openedServers: FastifyInstance[] = [];
    const cliHomeEnv = createEnvPatcher(["HAPPIER_HOME_DIR"]);

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-restricted-runner-action-composition-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: "srv_activation_service",
                HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: "1",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
        // The CLI source reads its private home when it loads.
        cliHomeEnv.set("HAPPIER_HOME_DIR", join(harness.baseDir, "runner-home"));
    }, 120_000);

    afterAll(async () => {
        await Promise.all(openedServers.map(async (server) => await server.close().catch(() => undefined)));
        process.exitCode = 0;
        await harness?.close();
        cliHomeEnv.restore();
    });

    it.each(["plain", "e2ee"] as const)("uses the activation-signed Session claim, Session room, and Runner key for protected Action transport to a %s Account's Runner without an Account daemon", async (mode) => {
        await initializeServerIdentityCache();

        const home = Fastify({ logger: false });
        openedServers.push(home);
        home.register(rateLimit, { global: false });
        enableSchemaValidation(home);
        const app = home.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        enableAuthentication(app);
        enableErrorHandlers(app);
        featuresRoutes(app);
        registerEphemeralRunnerRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerAccountSettingsRoutes(app);
        registerAccountApiTokenManagementRoutes(app);
        registerSessionListingRoutes(app);
        registerSessionMessageRoutes(app);
        sessionPendingRoutes(app);
        machinesRoutes(app);
        registerAutomationSessionSendSelectionRoute(app);
        startSocket(app);
        registerExternalActionRoutes(app);
        let actionDispatchHttpRequests = 0;
        app.addHook("onRequest", async (request) => {
            if (request.url === "/v1/actions/session.message.send") actionDispatchHttpRequests += 1;
        });
        const endpoint = await home.listen({ host: "127.0.0.1", port: 0 });

        const { fixture, sessionDataKey, sealedBootstrap, credential } = await createRunnerThroughHome(mode, endpoint);
        const { activation } = fixture.created;
        const { activationId, sessionId, machineId } = activation;
        const { installationId, publicKey: installationPublicKey } = fixture.claim.payload.installation;
        const { launchManifestCommitment } = fixture.review;
        const installationPrivateKey = fixture.installationKey.secretKey;

        const { createEphemeralRunnerHttpControlConnection } = await importTestModule<{
            createEphemeralRunnerHttpControlConnection: (input: unknown) => Readonly<{
                waitForMaterialization: (args: unknown) => Promise<Readonly<{ runtimeToken: string; sealedBootstrap: string }>>;
                close: () => Promise<void>;
            }>;
        }>("../../../../../cli/src/ephemeralRunner/controlClient");
        const { openSealedRunnerRuntimeBootstrap } = await importTestModule<{
            openSealedRunnerRuntimeBootstrap: (input: unknown) => TestRunnerBootstrap;
        }>("../../../../../cli/src/ephemeralRunner/runtimeBootstrap");
        const { fetchServerFeaturesSnapshot } = await importTestModule<{
            fetchServerFeaturesSnapshot: (input: unknown) => Promise<Readonly<{ status: string; provenance?: string }>>;
        }>("../../../../../cli/src/features/serverFeaturesClient");
        const { registerRestrictedRunnerExternalActions } = await importTestModule<{
            registerRestrictedRunnerExternalActions: (rpc: unknown, input: unknown) => void;
        }>("../../../../../cli/src/ephemeralRunner/registerRestrictedRunnerExternalActions");
        const { createScopedRuntimeActionSettingsProvider } = await importTestModule<{
            createScopedRuntimeActionSettingsProvider: (settings: unknown) => unknown;
        }>("../../../../../cli/src/settings/scopedRuntimeActionSettingsProvider");
        const { createRestrictedMachineRpcClient } = await importTestModule<{
            createRestrictedMachineRpcClient: (input: unknown) => TestRunnerMachineClient;
        }>("../../../../../cli/src/ephemeralRunner/createRestrictedMachineRpcClient");
        const { createMachineSocketTransport } = await importTestModule<{
            createMachineSocketTransport: (input: unknown) => Readonly<{ socket: TestSocket; transport: unknown }>;
        }>("../../../../../cli/src/api/machine/connection/createMachineSocketTransport");
        const { createLoopbackHomeIdentityProbe } = await importTestModule<{ createLoopbackHomeIdentityProbe: unknown }>(
            "../../../../../cli/src/api/connection/createLoopbackReadinessProbe");
        const { createManagedConnectionSupervisor } = await importTestModule<{ createManagedConnectionSupervisor: unknown }>(
            "../../../../../../packages/connection-supervisor/src/index");
        const { enqueueSessionPendingByMachineOnSocket } = await importTestModule<{
            enqueueSessionPendingByMachineOnSocket: (input: unknown) => Promise<unknown>;
        }>("../../../../../cli/src/api/machine/enqueueSessionPendingByMachine");
        const { decrypt } = await importTestModule<{
            decrypt: (key: Uint8Array, variant: "dataKey", data: Uint8Array) => unknown;
        }>("../../../../../cli/src/api/encryption.ts");
        const { connect } = await importTestModule<{
            connect: (options: Readonly<{ endpoint: string; token: string }>) => TestSdkClient;
        }>("../../../../../../packages/sdk/src/connect");

        // The Runner collects its token, keys and feature list from this Home, as its process does.
        const control = createEphemeralRunnerHttpControlConnection({
            activationId,
            request: async (path: string, init: RequestInit, signal: AbortSignal) => {
                const response = await fetch(`${endpoint}${path}`, { ...init, signal });
                expect(response.status).toBe(200);
                return await response.json();
            },
            createProjectionProof: (commitment: string | null) => signRunnerEndpointProjectionProofV1({
                payload: { v: 1, purpose: "happier.ephemeral-session-runner.endpoint-projection", activationId, sessionId, machineId,
                    launchManifestCommitment: commitment, creatorTokenEpoch: activation.creatorTokenEpoch },
                activationSecretKey: fixture.activationKey.secretKey,
                installationSecretKey: installationPrivateKey,
            }),
        });
        const projected = await control.waitForMaterialization({ launchManifestCommitment, signal: new AbortController().signal });
        await control.close();
        expect(projected.sealedBootstrap).toBe(sealedBootstrap);
        const { runtimeToken } = projected;
        const bootstrap = openSealedRunnerRuntimeBootstrap({
            sealedBootstrap: projected.sealedBootstrap,
            runnerBoxSecretKey: fixture.runnerBoxKey.secretKey,
            binding: fixture.claim.payload.binding,
            installationId,
            launchManifestCommitment,
            reviewedMachineContentKeyBinding: fixture.review.machineContentKeyBinding,
        });
        const serverFeaturesSnapshot = await fetchServerFeaturesSnapshot({ serverUrl: endpoint, token: runtimeToken });
        expect(serverFeaturesSnapshot).toMatchObject({ status: "ready", provenance: "authenticated" });

        const principal = {
            kind: "ephemeral_session_runner",
            authority: "session_runtime",
            accountId: fixture.account.id,
            activationId,
            sessionId,
            machineId,
            installationId,
            installationPublicKey,
            creatorTokenEpoch: activation.creatorTokenEpoch,
        } as const;
        const sessionSocket = ioClient(endpoint, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: {
                token: runtimeToken,
                clientType: "session-scoped",
                sessionId,
                machineId,
            },
        });
        let runnerSocket: TestSocket | undefined;
        let sendAuthorization: ExternalActionExecutionAuthorizationV1 | undefined;
        // The Runner's own production client; only its socket is observed here.
        const runnerMachine: TestRunnerMachineClient = createRestrictedMachineRpcClient({
            principal,
            homeServerIdentityId: activation.homeServerIdentityId,
            runtimeOrigin: endpoint,
            runtimeToken,
            serverFeaturesSnapshot,
            transportEnvironment: {},
            installationProof: fixture.claim.payload.installation.proof,
            installationPrivateKey,
            transport: bootstrap.mode === "plain" ? { encryptionMode: "plain" }
                : { encryptionMode: "e2ee", encryptionKey: bootstrap.machineContentKey, encryptionVariant: "dataKey" },
            registerHandlers: (rpc: unknown) => registerRestrictedRunnerExternalActions(rpc, {
                binding: fixture.claim.payload.binding,
                principal,
                runtimeOrigin: endpoint,
                runtimeToken,
                bootstrap,
                serverId: activation.homeServerIdentityId,
                actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({ v: 1, actions: {} })),
                installationPrivateKey,
                enqueueSessionPending: ((request, options) =>
                    runnerMachine.enqueueSessionPending(request, options)) satisfies TestPendingEnqueue,
            }),
            dependencies: {
                createSupervisor: createManagedConnectionSupervisor,
                probeReadiness: createLoopbackHomeIdentityProbe,
                createTransport: (params: unknown) => {
                    const created = createMachineSocketTransport(params);
                    runnerSocket = created.socket;
                    created.socket.onAnyOutgoing((event: string, payload?: { externalAction?: { authorization: ExternalActionExecutionAuthorizationV1 } }) => {
                        if (event === SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1) sendAuthorization ??= payload?.externalAction?.authorization;
                    });
                    return created;
                },
            },
        });

        const sessionConnected = waitForConnection(sessionSocket);
        sessionSocket.connect();
        await sessionConnected;
        await expect.poll(async () => {
            sessionSocket.emit("session-alive", { sid: sessionId, time: Date.now() });
            return (await db.session.findUniqueOrThrow({
                where: { id: sessionId },
                select: { active: true },
            })).active;
        }).toBe(true);

        await runnerMachine.connect();
        if (!runnerSocket) throw new Error("Expected the Runner's Machine socket");
        const machineSocket = runnerSocket;
        const rpcMethod = `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
        await waitForRpcRegistration(machineSocket, rpcMethod);
        // The Runner itself publishes what it can receive; the Home requires both before it dispatches.
        await expect.poll(async () => (await db.machine.findUniqueOrThrow({ where: { id: machineId } })).operationProtocolCapabilities)
            .toMatchObject({ externalActionExecutionAuthorization: expect.anything(), sessionInputAdmission: expect.anything() });

        // Another Session of this Account that names this same Machine: only the Runner's own Session binding can refuse it.
        const otherSession = await db.session.create({
            data: {
                id: `session-${randomUUID()}`,
                accountId: fixture.account.id,
                tag: `other-${randomUUID()}`,
                metadata: "other-session",
                encryptionMode: mode,
                active: true,
                lastActiveAt: new Date(),
                ...(mode === "e2ee" ? { dataKeyEnvelopes: { create: {
                    recipientAccountId: fixture.account.id,
                    encryptedDataKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                        purpose: "session", suite: "legacy", dataKey: sessionDataKey,
                        recipientPublicKey: fixture.contentPublicKey, randomBytes: tweetnacl.randomBytes,
                    })),
                } } } : {}),
            },
            select: { id: true },
        });
        await db.accessKey.create({
            data: { accountId: fixture.account.id, machineId, sessionId: otherSession.id, data: "other-session-access" },
        });

        const client = connect({ endpoint, token: credential });
        try {
            const localId = `runner-message-${randomUUID()}`;
            const text = "Hello from the restricted Runner composition";
            const result = await client.actions.session.message.send(
                { sessionId, message: text, localId },
                { target: { kind: "session", sessionId } },
            );
            expect(result).toEqual({ status: "accepted", localId });
            expect(actionDispatchHttpRequests).toBe(1);
            const { content } = await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId, localId } },
            });
            const message = { role: "user", content: { type: "text", text } };
            if (mode === "plain") {
                expect(content).toMatchObject({ t: "plain", v: message });
            } else {
                // The message is sealed with this Session's key, not with the key of the Runner's Machine.
                if (content.t !== "encrypted") throw new Error("Expected encrypted Pending content");
                expect(decrypt(sessionDataKey, "dataKey", decodeBase64(content.c))).toMatchObject(message);
                expect(decrypt(RUNNER_MACHINE_CONTENT_KEY, "dataKey", decodeBase64(content.c))).toBeNull();
            }

            // The Home itself bounds the Runner, whatever its process sends.
            const sendFromRunner = async (targetSessionId: string, callerInputAuthorization?: ExternalActionExecutionAuthorizationV1) => {
                return await enqueueSessionPendingByMachineOnSocket({
                    socket: machineSocket,
                    machineId,
                    readInstallation: () => ({ installationId, privateKey: installationPrivateKey }),
                    request: {
                        v: 1, sessionId: targetSessionId, targetMachineId: machineId, localId: `runner-direct-${randomUUID()}`,
                        content, requestedAction: { v: 1, kind: "enqueue" },
                    },
                    options: callerInputAuthorization ? { callerInputAuthorization } : {},
                });
            };
            if (!sendAuthorization) throw new Error("Expected the Home-signed send authorization");
            for (const refused of [
                await sendFromRunner(otherSession.id, sendAuthorization),
                await sendFromRunner(otherSession.id),
                await sendFromRunner(sessionId),
            ]) expect(refused).toMatchObject({ status: "rejected", code: "session_input_unauthorized" });
            await expect(runnerMachine.enqueueSessionPending({
                v: 1, sessionId: otherSession.id, targetMachineId: machineId, localId: `runner-other-${randomUUID()}`,
                content, requestedAction: { v: 1, kind: "enqueue" },
            }, { callerInputAuthorization: sendAuthorization })).resolves.toEqual({ status: "rejected", code: "session_input_unauthorized" });
            await expect(db.sessionPendingMessage.count({
                where: { sessionId: { in: [sessionId, otherSession.id] } },
            })).resolves.toBe(1);

            // Re-registering on the already admitted production socket must
            // reread the materialized activation binding. A tampered binding
            // therefore cannot keep the previously proven Runner authority.
            // (The currentness owner intentionally rechecks the persisted
            // activation tuple; it does not trust a mutable claim JSON blob.)
            await db.ephemeralRunnerActivation.update({
                where: { id: activationId },
                data: { machineId: `${machineId}-tampered` },
            });
            await expect(waitForRpcRegistration(machineSocket, rpcMethod)).rejects.toThrow(/Forbidden/u);
        } finally {
            await client.close();
            await runnerMachine.close();
            sessionSocket.close();
        }
    }, 120_000);
});
