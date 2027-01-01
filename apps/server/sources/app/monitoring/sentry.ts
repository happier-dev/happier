import * as Sentry from "@sentry/node";
import { createRequire, registerHooks } from "node:module";
import type { Log } from "@sentry/node";

import { parseOptionalBooleanEnv } from "@/config/env";
import { warn } from "@/utils/logging/log";
import { isBunRuntime } from "@/utils/runtime/isBunRuntime";
import { redactSentryEvent, redactSentryLog } from "./sentryLogRedaction";
import { redactHttpRequestUrlForLog } from "@/utils/logging/redactHttpRequestUrlForLog";
import { resolveSentryEnvironment } from './sentryEnvironment';

type Integration = Parameters<typeof Sentry.addIntegration>[0];

type ServerSentryConfig = {
    dsn: string;
    environment?: string;
    release?: string;
    tracesSampleRate: number;
    sendDefaultPii: boolean;
    enableLogs: boolean;
    logLevels: Array<Log["level"]>;
    profileSessionSampleRate: number;
    profileLifecycle: 'manual' | 'trace';
};

let cachedConfig: ServerSentryConfig | null = null;

function tryLoadNodeProfilingIntegration(): null | (() => Integration) {
    try {
        // The V8 native profiler aborts Bun/JSC before JavaScript can catch the load error.
        if (isBunRuntime()) throw new Error("Native Node profiling is unavailable under Bun");
        const req = createRequire(import.meta.url);
        const mod: typeof import("@sentry/profiling-node") = req("@sentry/profiling-node");
        const fn = mod?.nodeProfilingIntegration;
        if (typeof fn !== "function") throw new Error("Profiling integration is unavailable");
        return fn;
    } catch {
        warn({ module: "sentry", event: "profiling-unavailable" }, "Sentry profiling was requested but its native integration could not be loaded; error capture remains enabled.");
        return null;
    }
}

function parseRateEnv(raw: string | undefined, defaultValue: number): number {
    const parsed = Number.parseFloat(String(raw ?? "").trim());
    const value = Number.isFinite(parsed) ? parsed : defaultValue;
    return Math.max(0, Math.min(1, value));
}

function parseLogLevelsEnv(raw: string | undefined, defaultValue: Array<Log["level"]>): Array<Log["level"]> {
    const v = String(raw ?? "").trim();
    if (!v) return defaultValue;
    const allowed: Array<Log["level"]> = ["trace", "debug", "info", "warn", "error", "fatal"];
    const out: Array<Log["level"]> = [];
    for (const part of v.split(",")) {
        const candidate = part.trim().toLowerCase();
        if (!candidate) continue;
        if (allowed.includes(candidate as any)) {
            out.push(candidate as Log["level"]);
        }
    }
    return out.length > 0 ? out : defaultValue;
}

function resolveRelease(env: NodeJS.ProcessEnv): string | undefined {
    const explicit = (env.SENTRY_RELEASE ?? env.HAPPIER_SENTRY_RELEASE ?? env.HAPPIER_RELEASE ?? "").trim();
    return explicit || undefined;
}

function resolveProfileLifecycle(env: NodeJS.ProcessEnv): 'manual' | 'trace' {
    const raw = (env.SENTRY_PROFILE_LIFECYCLE ?? env.HAPPIER_SENTRY_PROFILE_LIFECYCLE ?? "").trim().toLowerCase();
    return raw === 'trace' ? 'trace' : 'manual';
}

function resolveDsn(env: NodeJS.ProcessEnv): string | null {
    const explicit = (env.SENTRY_DSN ?? env.HAPPIER_SENTRY_DSN ?? "").trim();
    if (explicit) return explicit;

    const useCentral =
        parseOptionalBooleanEnv(env.HAPPIER_SENTRY_USE_CENTRAL_DSN ?? env.SENTRY_USE_CENTRAL_DSN) ?? false;
    if (!useCentral) return null;

    const central = (env.HAPPIER_SENTRY_CENTRAL_DSN ?? env.SENTRY_CENTRAL_DSN ?? "").trim();
    return central || null;
}

export function resolveServerSentryConfig(env: NodeJS.ProcessEnv): ServerSentryConfig | null {
    const dsn = resolveDsn(env);
    if (!dsn) return null;

    const sendDefaultPii = parseOptionalBooleanEnv(env.SENTRY_SEND_DEFAULT_PII ?? env.HAPPIER_SENTRY_SEND_DEFAULT_PII) ?? false;
    const tracesSampleRate = parseRateEnv(env.SENTRY_TRACES_SAMPLE_RATE ?? env.HAPPIER_SENTRY_TRACES_SAMPLE_RATE, 0);
    const environment = resolveSentryEnvironment(env);
    const release = resolveRelease(env);
    const profileSessionSampleRate = parseRateEnv(
        env.SENTRY_PROFILE_SESSION_SAMPLE_RATE ?? env.HAPPIER_SENTRY_PROFILE_SESSION_SAMPLE_RATE,
        0,
    );
    const profileLifecycle = resolveProfileLifecycle(env);
    const enableLogs = parseOptionalBooleanEnv(env.SENTRY_ENABLE_LOGS ?? env.HAPPIER_SENTRY_ENABLE_LOGS) ?? false;
    const logLevels = parseLogLevelsEnv(env.SENTRY_LOG_LEVELS ?? env.HAPPIER_SENTRY_LOG_LEVELS, ["error", "fatal"]);

    return {
        dsn,
        sendDefaultPii,
        tracesSampleRate,
        environment,
        release,
        enableLogs,
        logLevels,
        profileSessionSampleRate,
        profileLifecycle,
    };
}

const SERVER_SENTRY_PRELOAD_INTEGRATIONS = [
    "Http",
    "Fastify",
    "Postgres",
    "Mysql",
    "Mysql2",
    "Redis",
] as const;

/** The packages those integrations wrap when they are imported. A package that is to be traced newly is added here. */
const SERVER_SENTRY_INSTRUMENTED_PACKAGES = [
    "fastify",
    "pg",
    "pg-pool",
    "mysql",
    "mysql2",
    "ioredis",
    "redis",
    "@redis/client",
    "@node-redis/client",
];

const SERVER_SENTRY_ALL_PRELOADED_INSTRUMENTATION_NAMES = [
    "Fastify",
    "Fastify.v3",
    "Postgres",
    "PostgresJs",
    "Mysql",
    "Mysql2",
    "Redis.IORedis",
    "Redis.Redis",
] as const;

const SERVER_SENTRY_TRACING_ONLY_INSTRUMENTATION_NAMES: ReadonlySet<string> = new Set([
    "Postgres",
    "PostgresJs",
    "Mysql",
    "Mysql2",
    "Redis.IORedis",
    "Redis.Redis",
]);

type PreloadedSentryInstrumentation = Readonly<{
    disable?: () => void;
    enable?: () => void;
}>;

const NOT_PRELOADED_SENTRY_INSTRUMENTATION = Symbol("not-preloaded-sentry-instrumentation");

function readPreloadedSentryInstrumentations(): Array<readonly [string, PreloadedSentryInstrumentation]> {
    let generateInstrumentOnce: typeof Sentry.generateInstrumentOnce | undefined;
    try {
        generateInstrumentOnce = Sentry.generateInstrumentOnce;
    } catch {
        // Partial module mocks in unit tests may omit `generateInstrumentOnce`.
        return [];
    }
    if (typeof generateInstrumentOnce !== "function") return [];
    const found: Array<readonly [string, PreloadedSentryInstrumentation]> = [];
    for (const name of SERVER_SENTRY_ALL_PRELOADED_INSTRUMENTATION_NAMES) {
        try {
            // `generateInstrumentOnce` queries the live `INSTRUMENTED` registry in the exact
            // `@sentry/node` module graph populated by `preloadOpenTelemetry` (ESM or CJS).
            // Throwing a sentinel in the creator leaves the registry untouched when absent.
            const lookup = generateInstrumentOnce(name, () => {
                throw NOT_PRELOADED_SENTRY_INSTRUMENTATION;
            });
            const instance = lookup() as unknown as PreloadedSentryInstrumentation | undefined;
            if (instance && typeof instance === "object") {
                found.push([name, instance]);
            }
        } catch (error) {
            if (error !== NOT_PRELOADED_SENTRY_INSTRUMENTATION) {
                // Best-effort lookup: never fail startup if an instrumentation probe throws.
            }
        }
    }
    return found;
}

function disablePreloadedSentryInstrumentations(mode: "all" | "tracing-only"): void {
    for (const [name, instance] of readPreloadedSentryInstrumentations()) {
        if (mode === "tracing-only" && !SERVER_SENTRY_TRACING_ONLY_INSTRUMENTATION_NAMES.has(name)) {
            continue;
        }
        try {
            instance.disable?.();
        } catch {
            // Best-effort unpatch: never fail server startup if an instrumentation refuses disable.
        }
    }
}

/**
 * Sentry puts its import hook on a second thread, and every file the Home loads afterwards waits for that thread: 9 of
 * the 34 seconds a start from source took. The library it uses can run the same hook in this thread.
 */
function registerSentryImportHook(): void {
    // Sentry's own mark that the hook is there. Without it, it adds the second thread.
    const global = globalThis as typeof globalThis & { _sentryEsmLoaderHookRegistered?: boolean };
    if (global._sentryEsmLoaderHookRegistered || isBunRuntime() || typeof registerHooks !== "function") return;
    try {
        // Sentry's copy of the library: the packages to wrap are registered there.
        const requireFromSentry = createRequire(createRequire(import.meta.url).resolve("@sentry/node"));
        const hooks: {
            register: (options: { include: string[] }) => void;
            supportsSyncHooks: () => boolean;
        } = requireFromSentry("import-in-the-middle/register-hooks.mjs");
        if (!hooks.supportsSyncHooks()) return;
        hooks.register({ include: SERVER_SENTRY_INSTRUMENTED_PACKAGES });
        global._sentryEsmLoaderHookRegistered = true;
    } catch {
        // Sentry registers its own.
    }
}

/** Instrument runtime dependencies before import without fixing the client to deployment-only config. */
export function prepareServerSentryInstrumentation(): void {
    registerSentryImportHook();
    Sentry.preloadOpenTelemetry({
        integrations: [...SERVER_SENTRY_PRELOAD_INTEGRATIONS],
    });
    for (const [, instance] of readPreloadedSentryInstrumentations()) {
        try {
            instance.enable?.();
        } catch {
            // Ignore instrumentation re-enable errors if already enabled or mocked.
        }
    }
}

export function initializeServerSentry(env: NodeJS.ProcessEnv): void {
    // Startup composition configures the client once, after resolving saved restart settings.
    if (Sentry.getClient()) return;

    const resolved = resolveServerSentryConfig(env);
    if (!resolved) {
        // Sentry is disabled for this process lifetime (SENTRY_DSN is restart-applied):
        // detach preloaded OpenTelemetry monkey-patches (notably pg.Client.prototype.query)
        // so disabled Sentry adds zero per-query CPU overhead.
        disablePreloadedSentryInstrumentations("all");
        return;
    }

    cachedConfig = resolved;
    const shouldConfigureIntegrations = resolved.tracesSampleRate > 0 || resolved.profileSessionSampleRate > 0 || resolved.enableLogs;
    Sentry.init({
        dsn: resolved.dsn,
        ...(resolved.environment ? { environment: resolved.environment } : null),
        ...(resolved.release ? { release: resolved.release } : null),
        sendDefaultPii: resolved.sendDefaultPii,
        dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: false,
            urlQueryParams: false,
            httpBodies: [],
            graphQL: { document: false, variables: false },
            genAI: { inputs: false, outputs: false },
            databaseQueryData: false,
            stackFrameVariables: false,
        },
        beforeSend: redactSentryEvent,
        beforeSendTransaction: redactSentryEvent,
        ...(resolved.enableLogs ? { enableLogs: true, beforeSendLog: redactSentryLog } : null),
        ...(resolved.tracesSampleRate > 0 ? { tracesSampleRate: resolved.tracesSampleRate } : null),
        ...(resolved.profileSessionSampleRate > 0
            ? { profileSessionSampleRate: resolved.profileSessionSampleRate, profileLifecycle: resolved.profileLifecycle }
            : null),
        ...(shouldConfigureIntegrations
            ? {
                  integrations: (integrations) => {
                      const next = [...integrations];

                      if (resolved.tracesSampleRate > 0) {
                          // We keep error capture in our Fastify error handler to preserve consistent 4xx/5xx policy and custom context.
                          // Set `shouldHandleError` to false to avoid double-capturing 5xx errors.
                          next.push(
                              Sentry.fastifyIntegration({
                                  shouldHandleError: () => false,
                              }),
                          );
                      }

                      if (resolved.profileSessionSampleRate > 0) {
                          const profilingFactory = tryLoadNodeProfilingIntegration();
                          if (profilingFactory) next.push(profilingFactory());
                      }

                      if (resolved.enableLogs) {
                          try {
                              next.push(
                                  Sentry.pinoIntegration({
                                      autoInstrument: true,
                                      error: { levels: [], handled: true },
                                      log: { levels: resolved.logLevels },
                                  }),
                              );
                          } catch {
                              // ignore
                          }
                      }

                      return next;
                  },
              }
            : null),
    });
    if (resolved.tracesSampleRate <= 0) {
        // Error capture stays active with HTTP isolation, while high-frequency DB/Redis
        // tracing wrappers are detached when distributed tracing is off.
        disablePreloadedSentryInstrumentations("tracing-only");
    }
}

export function captureFastifyExceptionForSentry(error: unknown, request: {
    method?: unknown;
    url?: unknown;
    ip?: unknown;
    userId?: unknown;
    headers?: Record<string, unknown> | undefined;
}): void {
    // If Sentry isn't initialized, avoid any work.
    if (!Sentry.getClient()) return;

    const method = typeof request.method === "string" ? request.method : "unknown";
    const url = typeof request.url === "string" ? request.url : "";
    const path = redactHttpRequestUrlForLog(url);
    const ip = typeof request.ip === "string" ? request.ip : undefined;
    const userAgent = typeof request.headers?.["user-agent"] === "string" ? (request.headers["user-agent"] as string) : undefined;
    Sentry.withScope((scope) => {
        scope.setTag("runtime", "server");
        scope.setTag("http.method", method);
        if (path) scope.setTag("http.path", path);

        if (cachedConfig?.sendDefaultPii) {
            if (userAgent) scope.setExtra("http.userAgent", userAgent);
            if (ip) scope.setExtra("http.ip", ip);
            const userId = typeof request.userId === "string" ? request.userId : null;
            if (userId) {
                scope.setUser({ id: userId });
            }
        }

        Sentry.captureException(error);
    });
}
