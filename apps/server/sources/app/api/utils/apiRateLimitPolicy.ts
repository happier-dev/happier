import proxyAddr from '@fastify/proxy-addr';
import type {
    FastifyRateLimitOptions,
    FastifyRateLimitStore,
    FastifyRateLimitStoreCtor,
} from '@fastify/rate-limit';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import type { FastifyBaseLogger, FastifyInstance, RawReplyDefaultExpression, RawRequestDefaultExpression, RawServerDefault } from 'fastify';
import { getSocketAdapterFromEnv, isRedisStreamsEnabled } from "@/config/backends";
import { parseIntEnv } from "@/config/env";
import { createRedisRateLimitClient } from "@/storage/redis/redis";
import { warn } from "@/utils/logging/log";

import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG as RATE_LIMIT_CONFIG } from "./apiRateLimitDefaults";
import { isRestrictedAuthTokenKind } from "@/app/api/utils/apiTokenRouteAdmission";
import { verifyRequestTokenDispositionOnce } from "./verifyRequestPrincipal";

export type ApiRateLimitRequest = Readonly<{
    ip?: unknown;
    headers?: Readonly<{ authorization?: unknown }>;
    routeOptions?: Readonly<{ config?: Readonly<{ allowApiToken?: unknown; allowAccountDirectoryToken?: unknown }> }>;
}>;

export type ApiRouteRateLimitConfig =
    | false
    | Readonly<{
          max: number;
          timeWindow: string;
          keyGenerator?: (request: ApiRateLimitRequest) => string | number | Promise<string | number>;
      }>;

export type ApiRateLimitKeyStrategy = "user-or-ip" | "ip-only";

const API_RATE_LIMIT_MAX_IP_KEY_LENGTH = 256;
const API_RATE_LIMIT_MAX_BEARER_TOKEN_LENGTH = 2048;
const API_RATE_LIMIT_MAX_USER_ID_LENGTH = 128;

function resolveApiRateLimitKeyStrategy(
    env: Record<string, string | undefined>,
    opts: { scope: "route" | "global" },
): ApiRateLimitKeyStrategy {
    const entry = opts.scope === "global"
        ? RATE_LIMIT_CONFIG.HAPPIER_API_RATE_LIMITS_GLOBAL_KEY_STRATEGY
        : RATE_LIMIT_CONFIG.HAPPIER_API_RATE_LIMITS_ROUTE_KEY_STRATEGY;
    const raw = readServerConfig(env, entry);
    if (raw === "default") {
        return opts.scope === "global" ? "ip-only" : "user-or-ip";
    }
    return raw;
}

function resolveIpKey(request: ApiRateLimitRequest): string {
    const ip = typeof request?.ip === "string" ? request.ip.trim() : "";
    const safeIp = ip.length > API_RATE_LIMIT_MAX_IP_KEY_LENGTH ? ip.slice(0, API_RATE_LIMIT_MAX_IP_KEY_LENGTH) : ip;
    return safeIp ? `ip:${safeIp}` : "ip:unknown";
}

function parseBearerTokenFromRequest(request: ApiRateLimitRequest): string | null {
    const raw = request?.headers?.authorization;
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.toLowerCase().startsWith("bearer ")) {
        const token = trimmed.slice(7).trim();
        if (!token) return null;
        if (token.length > API_RATE_LIMIT_MAX_BEARER_TOKEN_LENGTH) return null;
        return token;
    }
    return null;
}

export function createApiRateLimitKeyGenerator(
    env: Record<string, string | undefined> = {},
    opts?: Readonly<{ strategy?: ApiRateLimitKeyStrategy; scope?: "route" | "global"; perSignIn?: boolean }>,
): (request: ApiRateLimitRequest) => Promise<string> {
    const strategy =
        opts?.strategy ??
        resolveApiRateLimitKeyStrategy(env, {
            scope: opts?.scope ?? "route",
        });

    return async (request) => {
        const ipKey = resolveIpKey(request);
        if (
            strategy === "ip-only"
            || request?.routeOptions?.config?.allowApiToken === true
        ) {
            return ipKey;
        }

        const token = parseBearerTokenFromRequest(request);
        if (!token) return ipKey;

        try {
            const allowLegacyHome = request?.routeOptions?.config?.allowAccountDirectoryToken !== true;
            const disposition = await verifyRequestTokenDispositionOnce(request, token, { allowLegacyHome });
            const verified = disposition.status === "verified" ? disposition.credential : null;
            if (isRestrictedAuthTokenKind(verified?.authTokenKind)) {
                return ipKey;
            }
            const userId = verified?.userId;
            if (typeof userId === "string") {
                const trimmed = userId.trim();
                if (trimmed.length > 0 && trimmed.length <= API_RATE_LIMIT_MAX_USER_ID_LENGTH) {
                    const signInId = verified?.signIn?.id ?? verified?.terminalCredential?.signInId;
                    return `uid:${trimmed}` + (opts?.perSignIn
                        ? `${signInId ? `:s:${signInId}` : ""}${verified?.tokenEpoch !== undefined ? `:e:${verified.tokenEpoch}` : ""}` : "");
                }
            }
        } catch {
            // fail closed to IP
        }
        return ipKey;
    };
}

export function gateRateLimitConfig(
    env: Record<string, string | undefined>,
    rateLimit: ApiRouteRateLimitConfig,
): ApiRouteRateLimitConfig {
    const enabled = readServerConfig(env, RATE_LIMIT_CONFIG.HAPPIER_API_RATE_LIMITS_ENABLED);
    if (!enabled) return false;
    return rateLimit;
}

export type ApiRateLimitRedisClient = Readonly<{
    status?: string;
    eval: (script: string, numkeys: number, ...args: string[]) => Promise<unknown>;
}>;

type RateLimitStoreCallback = (
    err: Error | null,
    result?: { current: number; ttl: number },
) => void;

type RateLimitStoreParams = Readonly<{
    continueExceeding?: boolean;
    exponentialBackoff?: boolean;
    timeWindow?: number;
    max?: number;
    routeInfo?: Readonly<{ method?: unknown; url?: unknown }>;
}>;

type RateLimitStoreChildOptions = Parameters<FastifyRateLimitStore["child"]>[0];

function readRateLimitStoreParams(value: unknown): RateLimitStoreParams {
    if (typeof value !== "object" || value === null) return {};
    return value as RateLimitStoreParams;
}

const RATE_LIMIT_DEFAULT_WINDOW_MS = 60_000;
const RATE_LIMIT_DEFAULT_MAX = 1_000;

const RATE_LIMIT_REDIS_INCR_LUA = [
    "local key = KEYS[1]",
    "local timeWindow = tonumber(ARGV[1])",
    "local max = tonumber(ARGV[2])",
    "local continueExceeding = ARGV[3] == 'true'",
    "local exponentialBackoff = ARGV[4] == 'true'",
    "local MAX_SAFE_INTEGER = (2^53) - 1",
    "local current = redis.call('INCR', key)",
    "if current == 1 or (continueExceeding and current > max) then",
    "  redis.call('PEXPIRE', key, timeWindow)",
    "elseif exponentialBackoff and current > max then",
    "  local backoffExponent = current - max - 1",
    "  timeWindow = math.min(timeWindow * (2 ^ backoffExponent), MAX_SAFE_INTEGER)",
    "  redis.call('PEXPIRE', key, timeWindow)",
    "else",
    "  local pttl = redis.call('PTTL', key)",
    "  if pttl < 0 then",
    "    redis.call('PEXPIRE', key, timeWindow)",
    "  else",
    "    timeWindow = pttl",
    "  end",
    "end",
    "return {current, timeWindow}",
].join("\n");

const MAX_FALLBACK_RATE_LIMIT_ENTRIES = 5_000;
const FALLBACK_WARNING_INTERVAL_MS = 60_000;

export function resolveApiRateLimitRedisNamespace(env: Record<string, string | undefined>): string {
    const scope = env.HAPPIER_SOCKET_ADAPTER_SCOPE?.trim();
    return scope ? `happier:rate-limit:${scope}:` : "happier:rate-limit:";
}

export function shouldUseRedisRateLimitStore(env: Record<string, string | undefined>): boolean {
    const adapter = getSocketAdapterFromEnv(env as NodeJS.ProcessEnv, "memory");
    return isRedisStreamsEnabled(env as NodeJS.ProcessEnv, adapter);
}

/**
 * Bounded per-pod fallback counter matching `@fastify/rate-limit`'s LocalStore
 * semantics so a transient Redis outage neither returns HTTP 500 nor weakens
 * rate limiting into an open bypass.
 */
function createBoundedLocalFallbackStore(params: Readonly<{
    continueExceeding: boolean;
    exponentialBackoff: boolean;
}>): Readonly<{ incr(key: string, timeWindow: number, max: number): { current: number; ttl: number } }> {
    const entries = new Map<string, { current: number; ttl: number; iterationStartMs: number }>();
    return {
        incr(key: string, timeWindow: number, max: number): { current: number; ttl: number } {
            const nowInMs = Date.now();
            const existing = entries.get(key);
            let record: { current: number; ttl: number; iterationStartMs: number };
            if (!existing || existing.iterationStartMs + timeWindow <= nowInMs) {
                record = { current: 1, ttl: timeWindow, iterationStartMs: nowInMs };
            } else {
                const current = existing.current + 1;
                let ttl: number;
                let iterationStartMs = existing.iterationStartMs;
                if (params.continueExceeding && current > max) {
                    ttl = timeWindow;
                    iterationStartMs = nowInMs;
                } else if (params.exponentialBackoff && current > max) {
                    const backoffExponent = current - max - 1;
                    const computed = timeWindow * (2 ** backoffExponent);
                    ttl = Number.isSafeInteger(computed) ? computed : Number.MAX_SAFE_INTEGER;
                    iterationStartMs = nowInMs;
                } else {
                    ttl = Math.max(1, timeWindow - (nowInMs - existing.iterationStartMs));
                }
                record = { current, ttl, iterationStartMs };
            }
            if (existing) entries.delete(key);
            else if (entries.size >= MAX_FALLBACK_RATE_LIMIT_ENTRIES) {
                const oldestKey = entries.keys().next().value;
                if (oldestKey !== undefined) entries.delete(oldestKey);
            }
            entries.set(key, record);
            return { current: record.current, ttl: record.ttl };
        },
    };
}

function createRedisRateLimitStoreClass(config: Readonly<{
    redis: ApiRateLimitRedisClient;
    nameSpace: string;
}>): FastifyRateLimitStoreCtor {
    let nextWarningAt = 0;
    const warnFallbackOnce = (reason: string): void => {
        const now = Date.now();
        if (now < nextWarningAt) return;
        nextWarningAt = now + FALLBACK_WARNING_INTERVAL_MS;
        warn(
            { module: "api-rate-limit-redis", event: "fallback_local_store", reason },
            "API rate-limit Redis store unavailable; enforcing bounded per-pod fallback limit",
        );
    };

    function createStoreInstance(
        prefix: string,
        continueExceeding: boolean,
        exponentialBackoff: boolean,
        defaultTimeWindow: number,
        defaultMax: number,
    ): FastifyRateLimitStore {
        const fallback = createBoundedLocalFallbackStore({ continueExceeding, exponentialBackoff });
        return {
            incr(key: string, cb: RateLimitStoreCallback, timeWindow?: number, max?: number): void {
                const resolvedWindow = typeof timeWindow === "number" ? timeWindow : defaultTimeWindow;
                const resolvedMax = typeof max === "number" ? max : defaultMax;
                if (config.redis.status !== undefined && config.redis.status !== "ready") {
                    warnFallbackOnce(`redis_status_${config.redis.status}`);
                    cb(null, fallback.incr(key, resolvedWindow, resolvedMax));
                    return;
                }
                void config.redis
                    .eval(
                        RATE_LIMIT_REDIS_INCR_LUA,
                        1,
                        `${prefix}${key}`,
                        String(resolvedWindow),
                        String(resolvedMax),
                        String(continueExceeding),
                        String(exponentialBackoff),
                    )
                    .then(
                        (raw) => {
                            if (Array.isArray(raw) && raw.length >= 2) {
                                const current = Number(raw[0]);
                                const ttl = Number(raw[1]);
                                if (Number.isFinite(current) && Number.isFinite(ttl)) {
                                    cb(null, { current, ttl });
                                    return;
                                }
                            }
                            warnFallbackOnce("malformed_redis_reply");
                            cb(null, fallback.incr(key, resolvedWindow, resolvedMax));
                        },
                        () => {
                            warnFallbackOnce("redis_eval_error");
                            cb(null, fallback.incr(key, resolvedWindow, resolvedMax));
                        },
                    );
            },
            child(routeOptions: RateLimitStoreChildOptions): FastifyRateLimitStore {
                const parsed = readRateLimitStoreParams(routeOptions);
                const method = typeof parsed.routeInfo?.method === "string"
                    ? parsed.routeInfo.method
                    : typeof routeOptions.method === "string"
                        ? routeOptions.method
                        : "";
                const url = typeof parsed.routeInfo?.url === "string"
                    ? parsed.routeInfo.url
                    : typeof routeOptions.url === "string"
                        ? routeOptions.url
                        : "";
                const childPrefix = `${prefix}${method}:${url}:`;
                return createStoreInstance(
                    childPrefix,
                    parsed.continueExceeding === true,
                    parsed.exponentialBackoff === true,
                    typeof parsed.timeWindow === "number" ? parsed.timeWindow : defaultTimeWindow,
                    typeof parsed.max === "number" ? parsed.max : defaultMax,
                );
            },
        };
    }

    return class HappierRedisRateLimitStore implements FastifyRateLimitStore {
        private readonly inner: FastifyRateLimitStore;

        constructor(options: FastifyRateLimitOptions) {
            const parsed = readRateLimitStoreParams(options);
            this.inner = createStoreInstance(
                config.nameSpace,
                parsed.continueExceeding === true,
                parsed.exponentialBackoff === true,
                typeof parsed.timeWindow === "number" ? parsed.timeWindow : RATE_LIMIT_DEFAULT_WINDOW_MS,
                typeof parsed.max === "number" ? parsed.max : RATE_LIMIT_DEFAULT_MAX,
            );
        }

        incr(key: string, cb: RateLimitStoreCallback, timeWindow?: number, max?: number): void {
            (this.inner.incr as (
                key: string,
                cb: RateLimitStoreCallback,
                timeWindow?: number,
                max?: number,
            ) => void)(key, cb, timeWindow, max);
        }

        child(routeOptions: RateLimitStoreChildOptions): FastifyRateLimitStore {
            return this.inner.child(routeOptions);
        }
    };
}

export function resolveApiRateLimitPluginOptions(
    env: Record<string, string | undefined>,
    opts?: Readonly<{ redis?: ApiRateLimitRedisClient }>,
): Readonly<{
    global: boolean;
    max?: number;
    timeWindow?: string;
    keyGenerator?: (request: ApiRateLimitRequest) => string | number | Promise<string | number>;
    store?: FastifyRateLimitStoreCtor;
}> {
    const enabled = readServerConfig(env, RATE_LIMIT_CONFIG.HAPPIER_API_RATE_LIMITS_ENABLED);
    if (!enabled) {
        return { global: false };
    }

    const globalMax = readServerConfig(env, RATE_LIMIT_CONFIG.HAPPIER_API_RATE_LIMITS_GLOBAL_MAX);
    const timeWindow = readServerConfig(env, RATE_LIMIT_CONFIG.HAPPIER_API_RATE_LIMITS_GLOBAL_WINDOW);

    const keyGenerator = createApiRateLimitKeyGenerator(env, { scope: "global" });
    const store = opts?.redis
        ? createRedisRateLimitStoreClass({
            redis: opts.redis,
            nameSpace: resolveApiRateLimitRedisNamespace(env),
        })
        : undefined;
    if (globalMax <= 0) {
        return store ? { global: false, keyGenerator, store } : { global: false, keyGenerator };
    }

    return store
        ? { global: true, max: globalMax, timeWindow, keyGenerator, store }
        : { global: true, max: globalMax, timeWindow, keyGenerator };
}

export async function enableApiRateLimits<Logger extends FastifyBaseLogger>(
    app: FastifyInstance<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, Logger>,
    env: Record<string, string | undefined>,
): Promise<void> {
    const enabled = readServerConfig(env, RATE_LIMIT_CONFIG.HAPPIER_API_RATE_LIMITS_ENABLED);
    let redisClient: ApiRateLimitRedisClient | undefined;
    if (enabled && shouldUseRedisRateLimitStore(env)) {
        const url = env.REDIS_URL?.trim();
        if (url) {
            const connection = createRedisRateLimitClient({ url });
            redisClient = connection.client;
            app.addHook("onClose", async () => {
                connection.close();
            });
        }
    }
    // Install the plugin's onRoute hook before the API registers its routes.
    await app.register(
        import('@fastify/rate-limit'),
        resolveApiRateLimitPluginOptions(env, redisClient ? { redis: redisClient } : undefined),
    );
}

export function resolveRouteRateLimit(
    env: Record<string, string | undefined>,
    params: Readonly<{
        maxEnvKey: string;
        windowEnvKey: string;
        defaultMax: number;
        defaultWindow: string;
        keyGenerator?: (request: ApiRateLimitRequest) => string | number | Promise<string | number>;
    }>,
): ApiRouteRateLimitConfig {
    const enabled = readServerConfig(env, RATE_LIMIT_CONFIG.HAPPIER_API_RATE_LIMITS_ENABLED);
    if (!enabled) return false;

    const maxRaw = env[params.maxEnvKey];
    const max = parseIntEnv(maxRaw, params.defaultMax, { min: 0 });
    if (max <= 0) return false;

    const windowRaw = (env[params.windowEnvKey] ?? "").trim();
    const timeWindow = windowRaw.length > 0 ? windowRaw : params.defaultWindow;

    return {
        max,
        timeWindow,
        ...(params.keyGenerator ? { keyGenerator: params.keyGenerator } : null),
    };
}

export type ApiProxyTrust = boolean | ((address: string, hop: number) => boolean);

export function resolveApiTrustProxy(env: Record<string, string | undefined>): ApiProxyTrust | undefined {
    const value = readServerConfig(env, RATE_LIMIT_CONFIG.HAPPIER_SERVER_TRUST_PROXY)?.trim();
    if (!value) return undefined;
    const keyword = value.toLowerCase();
    if (["true", "yes", "on"].includes(keyword)) return true;
    if (["false", "no", "off"].includes(keyword)) return false;
    if (/^\d+$/.test(value)) {
        throw new Error(
            `Invalid HAPPIER_SERVER_TRUST_PROXY: ${value}. Hop counts are not supported; ` +
                "list your proxies' addresses or CIDRs instead, comma-separated (for example 127.0.0.1 or 10.0.0.0/8).",
        );
    }
    return proxyAddr.compile(value.split(",").map((address) => address.trim()));
}
