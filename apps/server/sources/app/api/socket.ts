import { onShutdown } from "@/utils/process/shutdown";
import { Fastify } from "./types";
import { buildMachineActivityEphemeral, ClientConnection, eventRouter } from "@/app/events/eventRouter";
import {
    buildMachineOwnerConflictSocketPayload,
    readMachineDaemonOwnershipMetadataFromSocketAuth,
} from "@happier-dev/protocol";
import { Server, Socket } from "socket.io";
import { log } from "@/utils/logging/log";
import { auth } from "@/app/auth/auth";
import { decrementWebSocketConnection, incrementWebSocketConnection, websocketEventsCounter } from "../monitoring/metrics2";
import { linkSignInToMachine } from "@/app/auth/signIn/machineSignIn";
import { isSignInCurrent, readSignIn } from "@/app/auth/signIn/signIn";
import { enforceLoginEligibility } from "@/app/auth/enforceLoginEligibility";
import { usageHandler } from "./socket/usageHandler";
import { rpcHandler } from "./socket/rpcHandler";
import { pingHandler } from "./socket/pingHandler";
import { sessionUpdateHandler } from "./socket/sessionUpdateHandler";
import { machineUpdateHandler } from "./socket/machineUpdateHandler";
import { machineTransferHandler } from "./socket/machineTransferHandler";
import { artifactUpdateHandler } from "./socket/artifactUpdateHandler";
import { accessKeyHandler } from "./socket/accessKeyHandler";
import { getSocketRooms } from "./socketRooms";
import { CONNECTED_SERVICE_READER_SUPPORT_SOCKET_AUTH_FIELD, readConnectedServiceReaderSupport, SESSION_UPDATE_INTEREST_SOCKET_AUTH_FIELD, LIVE_TRANSCRIPT_DISABLED_SOCKET_AUTH_FIELD } from "@happier-dev/protocol";
import {
    SOCKET_RPC_DEFAULT_MAX_HTTP_BUFFER_BYTES,
    SOCKET_RPC_PING_INTERVAL_MS,
    SOCKET_RPC_PING_TIMEOUT_MS,
} from "@happier-dev/protocol/socketRpc";
import { createAdapter } from "@socket.io/redis-streams-adapter";
import { getRedisClient } from "@/storage/redis/redis";
import { randomUUID } from "node:crypto";
import { getSocketAdapterFromEnv, isRedisStreamsEnabled } from "@/config/backends";
import { db } from "@/storage/db";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { readMachineTransferFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readSessionScopedSocketBinding, resolveSessionScopedSocketBinding } from "./socket/sessionScopedBinding";
import { createMachineSocketOwnershipRegistry } from "./socket/machineSocketOwnershipRegistry";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { publishMachinePresenceSnapshot } from "@/app/presence/publishMachinePresenceSnapshot";
import { describeLoggableError } from "@/utils/logging/describeLoggableError";
import { registerSessionRuntimeActivitySnapshotSocketEvent } from "@/app/session/runtimeActivity/socketEvents";
import { publishSessionPublisherLifecycleUpdate } from "@/app/session/runtimeActivity/publishPublisherLifecycleUpdate";
import { registerUiFocusSocketEvent } from "./socket/registerUiFocusSocketEvent";
import { readHappierSocketData, type HappierSocketData } from "./socket/socketData";
import { registerReleasedUiV021SessionEndSocketEvent } from "@/app/session/compatibility/registerReleasedUiV021SessionEndSocketEvent";

export const DEFAULT_SOCKET_MAX_HTTP_BUFFER_SIZE = SOCKET_RPC_DEFAULT_MAX_HTTP_BUFFER_BYTES;

export function resolveSocketMaxHttpBufferSizeFromEnv(env: Record<string, string | undefined>): number {
    const raw = (env.HAPPIER_SOCKET_MAX_HTTP_BUFFER_SIZE ?? env.HAPPY_SOCKET_MAX_HTTP_BUFFER_SIZE ?? '').trim();
    if (!raw) return DEFAULT_SOCKET_MAX_HTTP_BUFFER_SIZE;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_SOCKET_MAX_HTTP_BUFFER_SIZE;
    return parsed;
}

export const DEFAULT_SOCKET_FAST_DISCONNECT_LOG_THRESHOLD_MS = 1_000;

export function resolveSocketFastDisconnectLogThresholdMsFromEnv(env: Record<string, string | undefined>): number {
    const raw = (env.HAPPIER_SOCKET_FAST_DISCONNECT_LOG_THRESHOLD_MS ?? env.HAPPY_SOCKET_FAST_DISCONNECT_LOG_THRESHOLD_MS ?? '').trim();
    if (!raw) return DEFAULT_SOCKET_FAST_DISCONNECT_LOG_THRESHOLD_MS;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_SOCKET_FAST_DISCONNECT_LOG_THRESHOLD_MS;
    return parsed;
}

export const DEFAULT_SOCKET_PLANNED_RESTART_RETRY_AFTER_MS = 10_000;

export function resolveSocketPlannedRestartRetryAfterMsFromEnv(env: Record<string, string | undefined>): number {
    const raw = (
        env.HAPPIER_SOCKET_PLANNED_RESTART_RETRY_AFTER_MS
        ?? env.HAPPY_SOCKET_PLANNED_RESTART_RETRY_AFTER_MS
        ?? ''
    ).trim();
    if (!raw) return DEFAULT_SOCKET_PLANNED_RESTART_RETRY_AFTER_MS;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_SOCKET_PLANNED_RESTART_RETRY_AFTER_MS;
    return parsed;
}

export function emitSocketPlannedRestart(
    io: Readonly<{ emit: (event: string, payload: { retryAfterMs: number }) => unknown }>,
    retryAfterMs: number,
): void {
    const normalizedRetryAfterMs = Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? Math.floor(retryAfterMs)
        : DEFAULT_SOCKET_PLANNED_RESTART_RETRY_AFTER_MS;
    io.emit('server:restarting', { retryAfterMs: normalizedRetryAfterMs });
}

async function isSocketStillAllowed(socketData: HappierSocketData, connection: ClientConnection): Promise<boolean> {
    if (!socketData.signIn || !(await isSignInCurrent(db, socketData.signIn))) return false;
    if (connection.connectionType !== 'machine-scoped') return true;
    const machine = await db.machine.findFirst({
        where: { accountId: connection.userId, id: connection.machineId },
        select: { revokedAt: true },
    });
    return machine !== null && machine.revokedAt === null;
}

export function startSocket(app: Fastify) {
    const socketAdapter = getSocketAdapterFromEnv(process.env, "memory");
    const shouldEnableRedisAdapter = isRedisStreamsEnabled(process.env, socketAdapter);
    const serverRoutedTransferEnabled = isServerFeatureEnabledForRequest(
        'machines.transfer.serverRouted',
        process.env,
    );
    const machineTransferFeatureEnv = readMachineTransferFeatureEnv(process.env);
    const fastDisconnectLogThresholdMs = resolveSocketFastDisconnectLogThresholdMsFromEnv(process.env);
    const plannedRestartRetryAfterMs = resolveSocketPlannedRestartRetryAfterMsFromEnv(process.env);
    // The strict snapshot event is registered before production composition is activated, but no
    // socket can write through it until the canonical presence owner registers that exact socket.
    const sessionPublisherPresence = createSessionPublisherPresence();

    const instanceId = process.env.HAPPIER_INSTANCE_ID?.trim() || process.env.HAPPY_INSTANCE_ID?.trim() || randomUUID();

    const io = new Server(app.server, {
        cors: {
            origin: "*",
            methods: ["GET", "POST", "OPTIONS"],
            // We authenticate via token in the Socket.IO handshake, not cookies.
            credentials: false,
            allowedHeaders: ["authorization", "content-type"]
        },
        ...(shouldEnableRedisAdapter ? { adapter: createAdapter(getRedisClient()) } : {}),
        transports: ['websocket', 'polling'],
        pingTimeout: SOCKET_RPC_PING_TIMEOUT_MS,
        pingInterval: SOCKET_RPC_PING_INTERVAL_MS,
        path: '/v1/updates',
        maxHttpBufferSize: resolveSocketMaxHttpBufferSizeFromEnv(process.env),
        allowUpgrades: true,
        upgradeTimeout: 10000,
        connectTimeout: 20000,
        serveClient: false // Don't serve the client files
    });

    let plannedSocketShutdownStarted = false;

    function rejectSocket(params: {
        statusCode: number;
        error: string;
        provider?: string;
        owner?: Record<string, unknown>;
    }) {
        const err: Error & { data?: Record<string, unknown> } = new Error(params.error);
        err.data = {
            error: params.error,
            statusCode: params.statusCode,
            ...(params.provider ? { provider: params.provider } : {}),
            ...(params.owner ? { owner: params.owner } : {}),
        };
        return err;
    }

    let rpcListeners = new Map<string, Map<string, Socket>>();
    const machineSocketOwnershipRegistry = createMachineSocketOwnershipRegistry({
        io,
        config: shouldEnableRedisAdapter ? { enabled: true, instanceId } : { enabled: false },
    });
    eventRouter.setIo(io);

    const authenticateSocket = async (socket: Socket, next: (error?: Error) => void) => {
        const token = socket.handshake.auth.token as string;
        const clientType = socket.handshake.auth.clientType as 'session-scoped' | 'user-scoped' | 'machine-scoped' | undefined;
        const clientPurpose = socket.handshake.auth.clientPurpose as string | undefined;
        const sessionId = socket.handshake.auth.sessionId as string | undefined;
        const machineId = socket.handshake.auth.machineId as string | undefined;
        const takeoverRequested = socket.handshake.auth.takeover === true;

        if (!token) {
            return next(rejectSocket({ statusCode: 401, error: 'invalid-token' }));
        }

        if (clientType === 'session-scoped' && !sessionId) {
            return next(rejectSocket({ statusCode: 400, error: 'missing-session-id' }));
        }

        if (clientType === 'machine-scoped' && !machineId) {
            return next(rejectSocket({ statusCode: 400, error: 'missing-machine-id' }));
        }

        const verified = await auth.verifyToken(token);
        if (!verified) {
            return next(rejectSocket({ statusCode: 401, error: 'invalid-token' }));
        }

        const signIn = readSignIn(verified);
        const eligibility = await enforceLoginEligibility({ accountId: verified.userId, env: process.env, signIn });
        if (!eligibility.ok) {
            return next(rejectSocket({
                statusCode: eligibility.statusCode,
                // Clients already know this answer: they stop retrying and ask the person to sign in.
                error: eligibility.error === 'sign-in-ended' ? 'invalid-token' : eligibility.error,
                ...(eligibility.error === 'provider-required' ? { provider: eligibility.provider } : {}),
            }));
        }

        const socketData = readHappierSocketData(socket);

        if (clientType === 'machine-scoped') {
            const machine = await db.machine.findFirst({
                where: { accountId: verified.userId, id: machineId },
                select: { id: true, revokedAt: true, replacedByMachineId: true },
            });
            if (!machine) {
                return next(rejectSocket({ statusCode: 403, error: 'invalid-machine' }));
            }
            if (machine.revokedAt) {
                return next(rejectSocket({ statusCode: 410, error: 'machine-revoked' }));
            }
            if (machine.replacedByMachineId) {
                return next(rejectSocket({ statusCode: 410, error: 'machine-replaced' }));
            }

            const ownershipResult = await machineSocketOwnershipRegistry.claimOwner({
                accountId: verified.userId,
                machineId: machineId!,
                socketId: socket.id,
                owner: {
                    ...readMachineDaemonOwnershipMetadataFromSocketAuth(socket.handshake.auth),
                    takeoverRequested,
                },
            });
            if (ownershipResult.result === "conflict") {
                const { socketId: _socketId, ...ownerDetails } = ownershipResult.owner;
                return next(rejectSocket({
                    statusCode: 409,
                    error: "machine-owner-conflict",
                    owner: buildMachineOwnerConflictSocketPayload(
                        readMachineDaemonOwnershipMetadataFromSocketAuth(ownerDetails),
                    ).owner,
                }));
            }

            // Linked only once this socket owns the Machine: a refused claim leaves no trace of the sign-in on it.
            const releaseClaim = () => machineSocketOwnershipRegistry.releaseOwner({
                accountId: verified.userId,
                machineId: machineId!,
                socketId: socket.id,
            });
            const linked = await linkSignInToMachine(signIn, machineId!).catch(async (error: unknown) => {
                await releaseClaim();
                throw error;
            });
            if (!linked) {
                await releaseClaim();
                return next(rejectSocket({ statusCode: 401, error: 'invalid-token' }));
            }
        }

        if (clientType === 'session-scoped' && sessionId) {
            const binding = await resolveSessionScopedSocketBinding({
                userId: verified.userId,
                sessionId,
                machineId,
            });
            if (!binding.ok) {
                return next(rejectSocket({ statusCode: binding.statusCode, error: binding.error }));
            }
            socketData.sessionScopedBinding = binding.binding;
        }

        socketData.userId = verified.userId;
        socketData.signIn = signIn;
        socketData.clientType = clientType;
        socketData.clientPurpose = clientPurpose;
        socketData.sessionId = sessionId;
        socketData.machineId = machineId;
        socketData.connectedServiceIds = readConnectedServiceReaderSupport(socket.handshake.auth[CONNECTED_SERVICE_READER_SUPPORT_SOCKET_AUTH_FIELD]);
        return next();
    };

    // Socket.IO consumes next(), not a middleware Promise. Keep infrastructure
    // failures on that callback boundary so they cannot escape as rejections.
    io.use((socket, next) => {
        void authenticateSocket(socket, next).catch((error) => {
            log(
                { module: 'websocket-auth-handshake', error: describeLoggableError(error) },
                'Socket authentication handshake failed unexpectedly',
            );
            next(rejectSocket({ statusCode: 503, error: 'upstream_error' }));
        });
    });

    io.on("connection", (socket) => {
        const connectedAtMs = Date.now();
        const remoteAddress = socket.handshake.address;
        const remotePort =
            typeof (socket.conn as unknown as { remotePort?: unknown } | undefined)?.remotePort === 'number'
                ? (socket.conn as unknown as { remotePort: number }).remotePort
                : undefined;
        const userAgent =
            typeof socket.handshake.headers['user-agent'] === 'string'
                ? socket.handshake.headers['user-agent']
                : undefined;
        const transport = (socket.conn as unknown as { transport?: { name?: string } } | undefined)?.transport?.name;
        const remoteLabel = `${remoteAddress ?? 'unknown'}${typeof remotePort === 'number' ? `:${remotePort}` : ''}`;
        const userAgentLabel = userAgent ? userAgent.slice(0, 160) : 'unknown';

        log(
            { module: 'websocket', socketId: socket.id, remoteAddress, userAgent, transport },
            `New connection attempt from socket: ${socket.id} (remote=${remoteLabel}, transport=${transport ?? 'unknown'}, ua=${userAgentLabel})`,
        );
        const socketData = readHappierSocketData(socket);
        const userId = socketData.userId;
        const clientType = socketData.clientType;
        const clientPurpose = socketData.clientPurpose;
        const sessionId =
            socketData.sessionScopedBinding?.sessionId
            ?? socketData.sessionId;
        const machineId = socketData.machineId;

        if (!userId) {
            socket.disconnect();
            return;
        }

        log(
            {
                module: 'websocket',
                socketId: socket.id,
                userId,
                clientType: clientType || 'user-scoped',
                clientPurpose: clientPurpose || 'unknown',
                sessionId: sessionId || 'none',
                machineId: machineId || 'none',
                remoteAddress,
                userAgent,
                transport,
            },
            `Token verified: ${userId}, clientType: ${clientType || 'user-scoped'}, purpose: ${clientPurpose || 'unknown'}, sessionId: ${sessionId || 'none'}, machineId: ${machineId || 'none'}, socketId: ${socket.id} (remote=${remoteLabel}, transport=${transport ?? 'unknown'}, ua=${userAgentLabel})`,
        );

        // Store connection based on type
        const metadata = { clientType: clientType || 'user-scoped', clientPurpose: clientPurpose || 'unknown', sessionId, machineId };
        let connection: ClientConnection;
        if (metadata.clientType === 'session-scoped' && sessionId) {
            connection = {
                connectionType: 'session-scoped',
                socket,
                userId,
                sessionId
            };
        } else if (metadata.clientType === 'machine-scoped' && machineId) {
            connection = {
                connectionType: 'machine-scoped',
                socket,
                userId,
                machineId
            };
        } else {
            const interest: unknown = socket.handshake.auth[SESSION_UPDATE_INTEREST_SOCKET_AUTH_FIELD];
            connection = {
                connectionType: 'user-scoped',
                socket,
                userId,
                ...(clientType === 'user-scoped' && typeof interest === 'string' && interest.trim() && interest === interest.trim()
                    ? { sessionUpdateInterest: interest }
                    : {}),
                ...(clientType === 'user-scoped' && socket.handshake.auth[LIVE_TRANSCRIPT_DISABLED_SOCKET_AUTH_FIELD] === true
                    ? { liveTranscriptDisabled: true }
                    : {}),
            };
        }
        eventRouter.addConnection(userId, connection);
        incrementWebSocketConnection(connection.connectionType);

        // Join Socket.IO rooms for multi-process fanout.
        socket.join(getSocketRooms({
            ...connection,
            clientType: metadata.clientType,
            connectedServiceIds: socketData.connectedServiceIds,
            terminalSignInId: socketData.signIn?.terminalSignInId,
        }));
        // The handshake check ran before the join, so a sign-out in between found no socket to close.
        void isSocketStillAllowed(socketData, connection).catch((error) => {
            log({ module: 'websocket', level: 'warn', userId, error: describeLoggableError(error) },
                'Failed to confirm the sign-in after connecting; closing the socket');
            return false;
        }).then((allowed) => {
            if (!allowed) socket.disconnect(true);
        });

        // Broadcast daemon online status
        if (connection.connectionType === 'machine-scoped') {
            // Broadcast daemon online
            const machineActivity = buildMachineActivityEphemeral(machineId!, true, Date.now());
            eventRouter.emitEphemeral({
                userId,
                payload: machineActivity,
                recipientFilter: { type: 'user-scoped-only' }
            });
        }

        if (connection.connectionType === 'user-scoped') {
            // Machine liveness is push-only, so a client resuming from the background has missed
            // every `machine-activity` emitted while it was away. Settle it from persisted presence
            // instead of leaving the client to wait for the next 20s keep-alive or to pull
            // `/v1/machines` on the foreground-boot critical path.
            void publishMachinePresenceSnapshot({ accountId: userId, socket }).catch((error) => {
                log(
                    { module: 'websocket', level: 'warn', userId, error: describeLoggableError(error) },
                    'Failed to publish machine presence snapshot on connect',
                );
            });
        }

        socket.on('disconnect', (reason) => {
            websocketEventsCounter.inc({ event_type: 'disconnect' });

            // Cleanup connections
            eventRouter.removeConnection(userId, connection);
            decrementWebSocketConnection(connection.connectionType);
            if (connection.connectionType === 'session-scoped') {
                void sessionPublisherPresence.forgetDisconnectedPublisher({ socket }).then(async (result) => {
                    if (result.status !== 'applied') return;
                    await publishSessionPublisherLifecycleUpdate({
                        sessionId: connection.sessionId,
                        participantCursors: result.participantCursors,
                        projection: result.projection,
                    });
                }).catch((error) => {
                    log(
                        { module: 'session-publisher-presence', level: 'warn', sessionId: connection.sessionId, error },
                        'Failed to settle or publish disconnected session publisher lifecycle',
                    );
                });
            }
            if (connection.connectionType === 'machine-scoped') {
                const disconnectedMachineId = connection.machineId;
                const disconnectedAt = Date.now();
                void machineSocketOwnershipRegistry.releaseOwner({
                    accountId: userId,
                    machineId: disconnectedMachineId,
                    socketId: socket.id,
                }).then((released) => {
                    if (!released || plannedSocketShutdownStarted) return;
                    eventRouter.emitEphemeral({
                        userId,
                        payload: buildMachineActivityEphemeral(disconnectedMachineId, false, disconnectedAt),
                        recipientFilter: { type: 'user-scoped-only' },
                    });
                }).catch((error) => {
                    log(
                        { module: 'machine-presence', error: describeLoggableError(error) },
                        'Failed to publish machine disconnect',
                    );
                });
            }

            const durationMs = Math.max(0, Date.now() - connectedAtMs);
            const isFastDisconnect = fastDisconnectLogThresholdMs > 0 && durationMs <= fastDisconnectLogThresholdMs;

            log(
                {
                    module: 'websocket',
                    socketId: socket.id,
                    userId,
                    clientType: metadata.clientType,
                    clientPurpose: metadata.clientPurpose,
                    sessionId: sessionId || 'none',
                    machineId: machineId || 'none',
                    reason,
                    durationMs,
                    ...(isFastDisconnect ? { remoteAddress, userAgent, transport } : null),
                },
                isFastDisconnect
                    ? `User disconnected: ${userId} (reason=${String(reason)}, durationMs=${durationMs}, socketId=${socket.id}, clientType=${metadata.clientType}, purpose=${metadata.clientPurpose}, remote=${remoteLabel}, transport=${transport ?? 'unknown'}, ua=${userAgentLabel})`
                    : `User disconnected: ${userId} (reason=${String(reason)}, durationMs=${durationMs}, socketId=${socket.id}, clientType=${metadata.clientType}, purpose=${metadata.clientPurpose})`,
            );

        });

        // Handlers
        let userRpcListeners = rpcListeners.get(userId);
        if (!userRpcListeners) {
            userRpcListeners = new Map<string, Socket>();
            rpcListeners.set(userId, userRpcListeners);
        }
        rpcHandler(userId, socket, userRpcListeners, rpcListeners, {
            io,
            // Cluster-aware RPC routing only works when a shared Socket.IO adapter is enabled.
            redisRegistry: shouldEnableRedisAdapter ? { enabled: true, instanceId } : { enabled: false },
            sessionPublisherPresence,
        });
        usageHandler(userId, socket);
        const sessionBinding = connection.connectionType === "session-scoped"
            ? readSessionScopedSocketBinding(socket)
            : null;
        sessionUpdateHandler(
            userId,
            socket,
            connection,
            sessionBinding?.proof === "machine-access-key" && sessionBinding.machineId
                ? {
                    presence: sessionPublisherPresence,
                    binding: {
                        accountId: userId,
                        machineId: sessionBinding.machineId,
                        sessionId: sessionBinding.sessionId,
                    },
                }
                : undefined,
        );
        if (connection.connectionType === "user-scoped") {
            registerUiFocusSocketEvent(socket);
            registerReleasedUiV021SessionEndSocketEvent({
                socket,
                accountId: userId,
            });
        }
        if (connection.connectionType === "session-scoped") {
            if (sessionBinding) {
                if (sessionBinding.proof === "machine-access-key" && sessionBinding.machineId) {
                    registerSessionRuntimeActivitySnapshotSocketEvent({
                        socket,
                        presence: sessionPublisherPresence,
                        binding: {
                            accountId: userId,
                            machineId: sessionBinding.machineId,
                            sessionId: sessionBinding.sessionId,
                        },
                        publish: async ({
                            sessionId: publishedSessionId,
                            projection,
                            active,
                            activeAt,
                            latestTurnId,
                            latestTurnStatus,
                            latestTurnStatusObservedAt,
                            lastRuntimeIssue,
                            badgeAttentionChanged,
                            participantCursor,
                        }) => {
                            await publishSessionPublisherLifecycleUpdate({
                                sessionId: publishedSessionId,
                                participantCursors: [participantCursor],
                                ...(projection ? { projection } : {}),
                                ...(typeof active === 'boolean' ? { active } : {}),
                                ...(typeof activeAt === 'number' ? { activeAt } : {}),
                                ...(latestTurnId !== undefined ? { latestTurnId } : {}),
                                ...(latestTurnStatus !== undefined ? { latestTurnStatus } : {}),
                                ...(latestTurnStatusObservedAt !== undefined ? { latestTurnStatusObservedAt } : {}),
                                ...(lastRuntimeIssue !== undefined ? { lastRuntimeIssue } : {}),
                                ...(typeof badgeAttentionChanged === 'boolean' ? { badgeAttentionChanged } : {}),
                                skipSenderAccountId: userId,
                                skipSenderConnection: connection,
                            });
                        },
                    });
                }
            }
        }
        pingHandler(socket);
        machineUpdateHandler(userId, socket);
        machineTransferHandler(userId, socket, {
            io,
            serverRoutedTransferEnabled,
            serverRoutedTransferMaxBytes: machineTransferFeatureEnv.serverRoutedMaxBytes,
            serverRoutedTransferMaxActiveTransfersPerSocket: machineTransferFeatureEnv.serverRoutedMaxActiveTransfersPerSocket,
        });
        artifactUpdateHandler(userId, socket);
        accessKeyHandler(userId, socket);
        // Ready
        log(
            {
                module: 'websocket',
                socketId: socket.id,
                userId,
                clientType: metadata.clientType,
                clientPurpose: metadata.clientPurpose,
                sessionId: sessionId || 'none',
                machineId: machineId || 'none',
                remoteAddress,
                userAgent,
                transport,
            },
            `User connected: ${userId} (socketId=${socket.id}, clientType=${metadata.clientType}, purpose=${metadata.clientPurpose}, remote=${remoteLabel}, transport=${transport ?? 'unknown'}, ua=${userAgentLabel})`,
        );
    });

    onShutdown('api:socket', async () => {
        plannedSocketShutdownStarted = true;
        try {
            emitSocketPlannedRestart(io, plannedRestartRetryAfterMs);
        } catch (error) {
            log({ module: 'websocket', error }, 'Failed to broadcast planned socket restart before shutdown');
        }
        await io.close();
    });
}
