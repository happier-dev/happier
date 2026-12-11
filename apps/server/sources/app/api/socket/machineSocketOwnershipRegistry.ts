import type { Server } from "socket.io";
import type { Redis } from 'ioredis';

import { getRedisClient } from "@/storage/redis/redis";
import { log } from "@/utils/logging/log";

export type MachineSocketOwnershipRegistryConfig =
    | { enabled: false }
    | { enabled: true; instanceId: string; ttlSeconds?: number };

export type MachineSocketOwnerSnapshot = Readonly<{
    socketId: string;
    runtimeId?: string;
    cliVersion?: string;
    publicReleaseChannel?: string;
    startupSource?: string;
    serviceManaged?: boolean;
    serviceLabel?: string;
}>;

type MachineSocketOwnerInput = Readonly<{
    runtimeId?: string;
    cliVersion?: string;
    publicReleaseChannel?: string;
    startupSource?: string;
    serviceManaged?: boolean;
    serviceLabel?: string;
    takeoverRequested?: boolean;
}>;

type ClaimOwnerResult =
    | Readonly<{ result: "granted" }>
    | Readonly<{ result: "already-owned-by-self" }>
    | Readonly<{ result: "takeover-granted" }>
    | Readonly<{ result: "conflict"; owner: MachineSocketOwnerSnapshot }>;

const DEFAULT_MACHINE_SOCKET_OWNER_TTL_SECONDS = 120;
const UNKNOWN_REDIS_CONFLICT_OWNER_SOCKET_ID = "unknown";
/** Bounded pipeline/eval chunk size for batched machine ownership lease renewals. */
const REFRESH_PIPELINE_BATCH_SIZE = 256;

const CLAIM_IF_AVAILABLE_OR_SELF_OR_TAKEOVER_SCRIPT = [
    "local existingSocketId = redis.call('HGET', KEYS[1], 'socketId')",
    "local existingRuntimeId = redis.call('HGET', KEYS[1], 'runtimeId')",
    "local existingServiceManaged = redis.call('HGET', KEYS[1], 'serviceManaged')",
    "local existingStartupSource = redis.call('HGET', KEYS[1], 'startupSource')",
    "local existingServiceLabel = redis.call('HGET', KEYS[1], 'serviceLabel')",
    "local existingStartupSourceKnown = existingStartupSource == 'manual' or existingStartupSource == 'background-service' or existingStartupSource == 'self-restart' or existingStartupSource == 'installer'",
    "local existingServiceManagedEffective = existingServiceManaged == 'true' or (existingServiceManaged ~= 'false' and (existingStartupSource == 'background-service' or ((not existingStartupSourceKnown or existingStartupSource == 'unknown' or not existingStartupSource or existingStartupSource == '') and existingServiceLabel and existingServiceLabel ~= '')))",
    "local takeoverRequested = ARGV[11] == '1'",
    "if (not existingSocketId) or existingSocketId == ARGV[1] or (ARGV[2] ~= '' and existingRuntimeId == ARGV[2]) then",
    "  redis.call('HSET', KEYS[1], 'socketId', ARGV[1], 'runtimeId', ARGV[2], 'instanceId', ARGV[3], 'updatedAt', ARGV[4], 'cliVersion', ARGV[5], 'publicReleaseChannel', ARGV[6], 'startupSource', ARGV[7], 'serviceManaged', ARGV[8], 'serviceLabel', ARGV[9])",
    "  redis.call('EXPIRE', KEYS[1], ARGV[10])",
    "  if existingSocketId and (existingSocketId == ARGV[1] or (ARGV[2] ~= '' and existingRuntimeId == ARGV[2])) then return {'self', existingSocketId} end",
    "  return 'granted'",
    "end",
    "if takeoverRequested and not existingServiceManagedEffective then",
    "  redis.call('HSET', KEYS[1], 'socketId', ARGV[1], 'runtimeId', ARGV[2], 'instanceId', ARGV[3], 'updatedAt', ARGV[4], 'cliVersion', ARGV[5], 'publicReleaseChannel', ARGV[6], 'startupSource', ARGV[7], 'serviceManaged', ARGV[8], 'serviceLabel', ARGV[9])",
    "  redis.call('EXPIRE', KEYS[1], ARGV[10])",
    "  return {'takeover', existingSocketId}",
    "end",
    "return 'conflict'",
].join(" ");

const DEL_IF_SOCKET_ID_SCRIPT =
    "if redis.call('HGET', KEYS[1], 'socketId') == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

const REFRESH_IF_SOCKET_ID_SCRIPT = [
    "if redis.call('HGET', KEYS[1], 'socketId') ~= ARGV[1] then return 0 end",
    "redis.call('HSET', KEYS[1], 'updatedAt', ARGV[2], 'instanceId', ARGV[3])",
    "redis.call('EXPIRE', KEYS[1], ARGV[4])",
    "return 1",
].join(" ");

const REFRESH_BATCH_IF_SOCKET_ID_SCRIPT = [
    "local count = #KEYS",
    "local now = ARGV[1]",
    "local instanceId = ARGV[2]",
    "local ttl = ARGV[3]",
    "local results = {}",
    "for i = 1, count do",
    "  local key = KEYS[i]",
    "  local socketId = ARGV[3 + i]",
    "  if redis.call('HGET', key, 'socketId') ~= socketId then",
    "    results[i] = 0",
    "  else",
    "    redis.call('HSET', key, 'updatedAt', now, 'instanceId', instanceId)",
    "    redis.call('EXPIRE', key, ttl)",
    "    results[i] = 1",
    "  end",
    "end",
    "return results",
].join(" ");

type MachineSocketOwnershipRedisPipeline = Readonly<{
    eval: (...args: unknown[]) => unknown;
    exec: () => Promise<Array<[Error | null, unknown]> | null>;
}>;

function normalizeOptionalString(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOwnerSnapshot(
    socketId: string,
    owner: MachineSocketOwnerInput,
): MachineSocketOwnerSnapshot {
    const resolvedServiceManaged = resolveOwnerServiceManaged(owner);
    return {
        socketId,
        ...(owner.runtimeId ? { runtimeId: owner.runtimeId } : null),
        ...(owner.cliVersion ? { cliVersion: owner.cliVersion } : null),
        ...(owner.publicReleaseChannel ? { publicReleaseChannel: owner.publicReleaseChannel } : null),
        ...(owner.startupSource ? { startupSource: owner.startupSource } : null),
        ...(typeof resolvedServiceManaged === "boolean" ? { serviceManaged: resolvedServiceManaged } : null),
        ...(owner.serviceLabel ? { serviceLabel: owner.serviceLabel } : null),
    };
}

function resolveOwnerServiceManaged(owner: Readonly<{
    serviceManaged?: boolean;
    startupSource?: string;
    serviceLabel?: string;
}>): boolean | undefined {
    if (typeof owner.serviceManaged === "boolean") {
        return owner.serviceManaged;
    }
    if (owner.startupSource === "background-service") {
        return true;
    }
    if (!owner.startupSource || owner.startupSource === "unknown") {
        return normalizeOptionalString(owner.serviceLabel) ? true : undefined;
    }
    return undefined;
}

function isManualOwner(owner: MachineSocketOwnerSnapshot): boolean {
    return resolveOwnerServiceManaged(owner) !== true;
}

function resolveOwnershipKey(params: Readonly<{ accountId: string; machineId: string }>): string {
    return `machine-owner:${params.accountId}:${params.machineId}`;
}

function resolveMachineSocketOwnerTtlSeconds(config: MachineSocketOwnershipRegistryConfig): number {
    if (!config.enabled) return 0;
    if (typeof config.ttlSeconds === "number" && Number.isFinite(config.ttlSeconds) && config.ttlSeconds > 0) {
        return Math.floor(config.ttlSeconds);
    }
    const raw = normalizeOptionalString(process.env.HAPPIER_MACHINE_SOCKET_OWNER_TTL_SECONDS);
    if (!raw) return DEFAULT_MACHINE_SOCKET_OWNER_TTL_SECONDS;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MACHINE_SOCKET_OWNER_TTL_SECONDS;
    return parsed;
}

export function createMachineSocketOwnershipRegistry(params: Readonly<{
    io: Server;
    config: MachineSocketOwnershipRegistryConfig;
    redis?: Pick<Redis, 'eval' | 'hmget'> & Partial<Readonly<{ pipeline: () => MachineSocketOwnershipRedisPipeline }>>;
}>) {
    const localOwners = new Map<string, MachineSocketOwnerSnapshot>();
    const refreshEntries = new Map<string, { socketId: string; nextRefreshAtMs: number }>();
    let maxScheduledRefreshAtMs = Number.NEGATIVE_INFINITY;
    let sharedRefreshTimer: NodeJS.Timeout | null = null;
    let sharedRefreshTimerAtMs = Number.POSITIVE_INFINITY;
    const ttlSeconds = resolveMachineSocketOwnerTtlSeconds(params.config);
    const refreshIntervalMs = Math.max(1000, Math.floor((ttlSeconds * 1000) / 2));
    const refreshCoalesceWindowMs = Math.min(1000, Math.floor(refreshIntervalMs / 10));

    function readLocalSocket(socketId: string) {
        return params.io.sockets.sockets.get(socketId);
    }

    function isSocketLive(socketId: string): boolean {
        return readLocalSocket(socketId)?.connected === true;
    }

    function disconnectSocketById(socketId: string): void {
        try {
            params.io.in(socketId).disconnectSockets(true);
        } catch {
            try {
                readLocalSocket(socketId)?.disconnect(true);
            } catch {
                // best-effort only
            }
        }
    }

    async function evictOwnerBySocketId(key: string, socketId: string): Promise<void> {
        localOwners.delete(key);
        stopRefreshLoop(key);
        disconnectSocketById(socketId);
        if (!params.config.enabled) return;

        const redis = params.redis ?? getRedisClient();
        await redis.eval(DEL_IF_SOCKET_ID_SCRIPT, 1, key, socketId);
    }

    function revokeLocalOwnership(key: string, socketId: string): void {
        const current = localOwners.get(key);
        if (current?.socketId === socketId) {
            localOwners.delete(key);
            stopRefreshLoop(key);
        }
        disconnectSocketById(socketId);
    }

    function pruneStaleLocalOwner(key: string): void {
        const current = localOwners.get(key);
        if (!current) return;
        if (isSocketLive(current.socketId)) return;
        localOwners.delete(key);
        stopRefreshLoop(key);
    }

    async function readRedisOwner(key: string): Promise<MachineSocketOwnerSnapshot | null> {
        if (!params.config.enabled) return null;
        const redis = params.redis ?? getRedisClient();
        const [
            socketId,
            runtimeId,
            cliVersion,
            publicReleaseChannel,
            startupSource,
            serviceManaged,
            serviceLabel,
        ] = await redis.hmget(
            key,
            "socketId",
            "runtimeId",
            "cliVersion",
            "publicReleaseChannel",
            "startupSource",
            "serviceManaged",
            "serviceLabel",
        );
        if (typeof socketId !== "string" || socketId.trim().length === 0) return null;
        const owner = {
            socketId,
            ...(normalizeOptionalString(runtimeId) ? { runtimeId: normalizeOptionalString(runtimeId) } : null),
            ...(normalizeOptionalString(cliVersion) ? { cliVersion: normalizeOptionalString(cliVersion) } : null),
            ...(normalizeOptionalString(publicReleaseChannel) ? { publicReleaseChannel: normalizeOptionalString(publicReleaseChannel) } : null),
            ...(normalizeOptionalString(startupSource) ? { startupSource: normalizeOptionalString(startupSource) } : null),
            ...(serviceManaged === "true" ? { serviceManaged: true } : serviceManaged === "false" ? { serviceManaged: false } : null),
            ...(normalizeOptionalString(serviceLabel) ? { serviceLabel: normalizeOptionalString(serviceLabel) } : null),
        } satisfies MachineSocketOwnerSnapshot;
        const resolvedServiceManaged = resolveOwnerServiceManaged(owner);
        return typeof resolvedServiceManaged === "boolean"
            ? { ...owner, serviceManaged: resolvedServiceManaged }
            : owner;
    }

    function clearSharedRefreshTimer(): void {
        if (sharedRefreshTimer) {
            clearTimeout(sharedRefreshTimer);
            sharedRefreshTimer = null;
            sharedRefreshTimerAtMs = Number.POSITIVE_INFINITY;
        }
    }

    function handleRefreshResult(key: string, socketId: string, refreshed: unknown): void {
        if (refreshed !== 1) {
            revokeLocalOwnership(key, socketId);
        }
    }

    function handleRefreshFailure(
        redis: Pick<Redis, 'eval'>,
        key: string,
        socketId: string,
        error: unknown,
    ): void {
        log({ module: "machine-socket-ownership", level: "warn", reason: errorName(error) },
            "Machine socket ownership refresh failed; disconnecting the owner");
        const current = localOwners.get(key);
        if (current?.socketId === socketId) {
            void redis.eval(DEL_IF_SOCKET_ID_SCRIPT, 1, key, socketId).catch(() => {
                // The refresh failure above is already reported; the key expires at its TTL.
            });
        }
        revokeLocalOwnership(key, socketId);
    }

    function scheduleRefreshEntry(key: string, socketId: string, nextRefreshAtMs: number): void {
        refreshEntries.delete(key);
        refreshEntries.set(key, { socketId, nextRefreshAtMs });
        if (nextRefreshAtMs >= maxScheduledRefreshAtMs) {
            maxScheduledRefreshAtMs = nextRefreshAtMs;
            return;
        }
        // Rare backward system-clock adjustment: restore non-decreasing order by deadline.
        const sorted = [...refreshEntries.entries()].sort((a, b) => a[1].nextRefreshAtMs - b[1].nextRefreshAtMs);
        refreshEntries.clear();
        let maxAt = Number.NEGATIVE_INFINITY;
        for (const [entryKey, entryVal] of sorted) {
            refreshEntries.set(entryKey, entryVal);
            if (entryVal.nextRefreshAtMs > maxAt) maxAt = entryVal.nextRefreshAtMs;
        }
        maxScheduledRefreshAtMs = maxAt;
    }

    function armSharedRefreshTimer(): void {
        if (!params.config.enabled || refreshEntries.size === 0) {
            maxScheduledRefreshAtMs = Number.NEGATIVE_INFINITY;
            clearSharedRefreshTimer();
            return;
        }
        // `refreshEntries` is maintained in non-decreasing `nextRefreshAtMs` insertion order,
        // so the earliest deadline is always the Map head in O(1).
        const firstEntry = refreshEntries.values().next().value;
        const earliestAtMs = firstEntry ? firstEntry.nextRefreshAtMs : Number.POSITIVE_INFINITY;
        if (!Number.isFinite(earliestAtMs)) {
            clearSharedRefreshTimer();
            return;
        }
        if (sharedRefreshTimer !== null && sharedRefreshTimerAtMs === earliestAtMs) return;
        clearSharedRefreshTimer();
        sharedRefreshTimerAtMs = earliestAtMs;
        sharedRefreshTimer = setTimeout(() => {
            sharedRefreshTimer = null;
            sharedRefreshTimerAtMs = Number.POSITIVE_INFINITY;
            runSharedRefreshTick();
        }, Math.max(0, earliestAtMs - Date.now()));
        sharedRefreshTimer.unref?.();
    }

    function runSharedRefreshTick(): void {
        if (!params.config.enabled || refreshEntries.size === 0) return;
        const now = Date.now();
        const cutoff = now + refreshCoalesceWindowMs;
        const due: Array<{ key: string; socketId: string }> = [];
        for (const [key, entry] of refreshEntries) {
            if (entry.nextRefreshAtMs > cutoff) break;
            due.push({ key, socketId: entry.socketId });
        }
        const nextAtMs = now + refreshIntervalMs;
        for (const entry of due) {
            scheduleRefreshEntry(entry.key, entry.socketId, nextAtMs);
        }
        armSharedRefreshTimer();
        if (due.length === 0) return;

        const redis = params.redis ?? getRedisClient();
        const instanceId = params.config.instanceId;
        const nowStr = now.toString();
        const ttlStr = ttlSeconds.toString();

        if (due.length === 1) {
            const entry = due[0]!;
            void redis
                .eval(
                    REFRESH_IF_SOCKET_ID_SCRIPT,
                    1,
                    entry.key,
                    entry.socketId,
                    nowStr,
                    instanceId,
                    ttlStr,
                )
                .then((refreshed) => handleRefreshResult(entry.key, entry.socketId, refreshed))
                .catch((error: unknown) => handleRefreshFailure(redis, entry.key, entry.socketId, error));
            return;
        }

        const createPipeline = typeof redis.pipeline === "function" ? () => redis.pipeline!() : null;
        for (let offset = 0; offset < due.length; offset += REFRESH_PIPELINE_BATCH_SIZE) {
            const chunk = due.slice(offset, offset + REFRESH_PIPELINE_BATCH_SIZE);
            if (createPipeline) {
                const pipeline = createPipeline();
                for (const entry of chunk) {
                    pipeline.eval(
                        REFRESH_IF_SOCKET_ID_SCRIPT,
                        1,
                        entry.key,
                        entry.socketId,
                        nowStr,
                        instanceId,
                        ttlStr,
                    );
                }
                void pipeline.exec()
                    .then((results) => {
                        for (let i = 0; i < chunk.length; i += 1) {
                            const entry = chunk[i]!;
                            const tuple = results?.[i];
                            if (!tuple) {
                                handleRefreshFailure(redis, entry.key, entry.socketId, new Error("redis_pipeline_empty"));
                                continue;
                            }
                            const [err, refreshed] = tuple;
                            if (err) {
                                handleRefreshFailure(redis, entry.key, entry.socketId, err);
                            } else {
                                handleRefreshResult(entry.key, entry.socketId, refreshed);
                            }
                        }
                    })
                    .catch((error: unknown) => {
                        for (const entry of chunk) {
                            handleRefreshFailure(redis, entry.key, entry.socketId, error);
                        }
                    });
            } else {
                void redis
                    .eval(
                        REFRESH_BATCH_IF_SOCKET_ID_SCRIPT,
                        chunk.length,
                        ...chunk.map((entry) => entry.key),
                        nowStr,
                        instanceId,
                        ttlStr,
                        ...chunk.map((entry) => entry.socketId),
                    )
                    .then((results) => {
                        const list = Array.isArray(results) ? results : [];
                        for (let i = 0; i < chunk.length; i += 1) {
                            const entry = chunk[i]!;
                            handleRefreshResult(entry.key, entry.socketId, list[i]);
                        }
                    })
                    .catch((error: unknown) => {
                        for (const entry of chunk) {
                            handleRefreshFailure(redis, entry.key, entry.socketId, error);
                        }
                    });
            }
        }
    }

    function startRefreshLoop(key: string, socketId: string): void {
        if (!params.config.enabled) return;
        scheduleRefreshEntry(key, socketId, Date.now() + refreshIntervalMs);
        armSharedRefreshTimer();
    }

    function stopRefreshLoop(key: string): void {
        if (!refreshEntries.delete(key)) return;
        if (refreshEntries.size === 0) {
            maxScheduledRefreshAtMs = Number.NEGATIVE_INFINITY;
        }
        armSharedRefreshTimer();
    }

    return {
        /** Compares the accepted claim before Socket.IO makes its namespace socket live. */
        async isOwner(identity: Readonly<{ accountId: string; machineId: string; socketId: string }>): Promise<boolean> {
            const key = resolveOwnershipKey(identity);
            const owner = params.config.enabled ? await readRedisOwner(key) : localOwners.get(key);
            return owner?.socketId === identity.socketId;
        },

        /** The existing lease is the authority; a partial room census cannot choose a new owner. */
        async readOwner(identity: Readonly<{ accountId: string; machineId: string }>): Promise<MachineSocketOwnerSnapshot | null> {
            const key = resolveOwnershipKey(identity);
            if (params.config.enabled) return await readRedisOwner(key);
            pruneStaleLocalOwner(key);
            return localOwners.get(key) ?? null;
        },

        async claimOwner(paramsForClaim: Readonly<{
            accountId: string;
            machineId: string;
            socketId: string;
            owner: MachineSocketOwnerInput;
        }>): Promise<ClaimOwnerResult> {
            const key = resolveOwnershipKey(paramsForClaim);
            pruneStaleLocalOwner(key);

            const takeoverRequested = paramsForClaim.owner.takeoverRequested === true;
            const normalizedOwner = normalizeOwnerSnapshot(paramsForClaim.socketId, paramsForClaim.owner);
            const localOwner = localOwners.get(key);
            let takeoverSocketId: string | null = null;
            if (localOwner) {
                const isSelf = localOwner.socketId === paramsForClaim.socketId
                    || Boolean(localOwner.runtimeId && normalizedOwner.runtimeId && localOwner.runtimeId === normalizedOwner.runtimeId);
                if (isSelf) {
                    // Redis-backed reclaims must publish the socket before retiring its predecessor.
                    if (!params.config.enabled) {
                        if (localOwner.socketId !== paramsForClaim.socketId) {
                            disconnectSocketById(localOwner.socketId);
                        }
                        localOwners.set(key, normalizedOwner);
                        startRefreshLoop(key, paramsForClaim.socketId);
                        return { result: "already-owned-by-self" };
                    }
                } else if (isSocketLive(localOwner.socketId)) {
                    if (takeoverRequested && isManualOwner(localOwner)) {
                        takeoverSocketId = localOwner.socketId;
                    } else {
                        return { result: "conflict", owner: localOwner };
                    }
                } else {
                    await evictOwnerBySocketId(key, localOwner.socketId);
                }
            }

            if (params.config.enabled) {
                const redis = params.redis ?? getRedisClient();
                const claimResult = await redis.eval(
                    CLAIM_IF_AVAILABLE_OR_SELF_OR_TAKEOVER_SCRIPT,
                    1,
                    key,
                    paramsForClaim.socketId,
                    normalizedOwner.runtimeId ?? "",
                    params.config.instanceId,
                    Date.now().toString(),
                    normalizedOwner.cliVersion ?? "",
                    normalizedOwner.publicReleaseChannel ?? "",
                    normalizedOwner.startupSource ?? "",
                    typeof normalizedOwner.serviceManaged === "boolean" ? String(normalizedOwner.serviceManaged) : "",
                    normalizedOwner.serviceLabel ?? "",
                    ttlSeconds.toString(),
                    takeoverRequested ? "1" : "0",
                );
                const claimKind = Array.isArray(claimResult) ? claimResult[0] : claimResult;
                const claimPriorSocketId = Array.isArray(claimResult) && typeof claimResult[1] === "string" && claimResult[1].length > 0
                    ? claimResult[1]
                    : null;
                if (claimKind === "conflict") {
                    const owner = await readRedisOwner(key);
                    if (owner) {
                        return { result: "conflict", owner };
                    }
                    return { result: "conflict", owner: { socketId: UNKNOWN_REDIS_CONFLICT_OWNER_SOCKET_ID } };
                }
                if (claimKind === "self") {
                    const priorSocketId =
                        (claimPriorSocketId && claimPriorSocketId !== paramsForClaim.socketId ? claimPriorSocketId : null)
                        ?? (localOwner?.socketId && localOwner.socketId !== paramsForClaim.socketId ? localOwner.socketId : null);
                    if (priorSocketId) {
                        disconnectSocketById(priorSocketId);
                    }
                    localOwners.set(key, normalizedOwner);
                    startRefreshLoop(key, paramsForClaim.socketId);
                    return { result: "already-owned-by-self" };
                }
                if (claimKind === "takeover") {
                    const takeoverTargetSocketId =
                        takeoverSocketId
                        || (localOwner?.socketId && localOwner.socketId !== paramsForClaim.socketId ? localOwner.socketId : null)
                        || (claimPriorSocketId && claimPriorSocketId !== paramsForClaim.socketId ? claimPriorSocketId : null);
                    if (takeoverTargetSocketId && takeoverTargetSocketId !== paramsForClaim.socketId) {
                        disconnectSocketById(takeoverTargetSocketId);
                    }
                    localOwners.set(key, normalizedOwner);
                    startRefreshLoop(key, paramsForClaim.socketId);
                    return { result: "takeover-granted" };
                }
            }

            if (takeoverSocketId) {
                disconnectSocketById(takeoverSocketId);
                localOwners.set(key, normalizedOwner);
                startRefreshLoop(key, paramsForClaim.socketId);
                return { result: "takeover-granted" };
            }

            // Redis may have lost the lease while the previous socket stayed live.
            if (localOwner && localOwner.socketId !== paramsForClaim.socketId) {
                disconnectSocketById(localOwner.socketId);
            }
            localOwners.set(key, normalizedOwner);
            startRefreshLoop(key, paramsForClaim.socketId);
            return { result: "granted" };
        },

        async releaseOwner(paramsForRelease: Readonly<{
            accountId: string;
            machineId: string;
            socketId: string;
        }>): Promise<void> {
            const key = resolveOwnershipKey(paramsForRelease);
            const localOwner = localOwners.get(key);
            if (localOwner?.socketId === paramsForRelease.socketId) {
                localOwners.delete(key);
                stopRefreshLoop(key);
            }
            if (!params.config.enabled) return;

            const redis = params.redis ?? getRedisClient();
            try {
                await redis.eval(DEL_IF_SOCKET_ID_SCRIPT, 1, key, paramsForRelease.socketId);
            } catch (error) {
                // Not rethrown into socket disconnect handlers. The key stays until its TTL,
                // so a reconnect in that window can conflict: report it.
                log({ module: "machine-socket-ownership", level: "warn", reason: errorName(error) },
                    "Machine socket ownership release failed; the lease expires at its TTL");
            }
        },
    };
}

function errorName(error: unknown): string {
    return error instanceof Error ? error.name : typeof error;
}
