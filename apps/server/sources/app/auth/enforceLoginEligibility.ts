import { LRUTtlMap } from "@/utils/collections/lru";
import { resolveAuthPolicyFromEnv } from "@/app/auth/authPolicy";
import type { LoginEligibilityResult } from "@/app/auth/loginEligibilityResult";
import { isActiveHomeAccountStatus, type AccountStatusV1 } from '@happier-dev/protocol/home/governance';
import { resolveIdentityRuntimeById } from "@/app/auth/providers/identityProviderCatalog";
import {
    observeLoginEligibilityStage,
    observeLoginEligibilityTotalOk,
    recordLoginEligibilityCache,
    recordLoginEligibilityPositiveCacheHit,
} from "@/app/monitoring/metrics/authMetrics";
import { inTx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";
import { advanceSignInPolicyGeneration, readEnvSignInPolicyGeneration, readSignInPolicyGeneration } from "@/app/auth/signInPolicyGeneration";
import { readRuntimeHomeBaseEnv } from "@/app/home/settings/startupHomeEnv";
import type { VerifiedAuthToken } from "@/app/auth/auth";

// 15s keeps steady-state interactive requests warm across typical think intervals
// without re-reading HomeSettings every second; Home sign-in policy changes and
// OIDC offboarding still invalidate immediately, and Account status/epoch stay uncached.
const DEFAULT_LOGIN_ELIGIBILITY_CACHE_TTL_MS = 15_000;
const LOGIN_ELIGIBILITY_OK: LoginEligibilityResult = Object.freeze({ ok: true });
const DEFAULT_LOGIN_ELIGIBILITY_CACHE_MAX_ENTRIES = 20_000;

let loginEligibilityPositiveCache: LRUTtlMap<string, true> | null = null;
let loginEligibilityInflight = new Map<string, Promise<LoginEligibilityResult>>();
let frozenEnvCacheConfig: Readonly<{
    env: Readonly<NodeJS.ProcessEnv>;
    ttlMs: number;
    maxEntries: number;
}> | null = null;

function resolveLoginEligibilityCacheTtlMsFromEnv(env: NodeJS.ProcessEnv): number {
    const rawVal = env.AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS;
    if (rawVal === undefined || rawVal === "") {
        return DEFAULT_LOGIN_ELIGIBILITY_CACHE_TTL_MS;
    }
    const raw = rawVal.toString().trim();
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    if (!Number.isFinite(parsed) || parsed < 0) {
        return DEFAULT_LOGIN_ELIGIBILITY_CACHE_TTL_MS;
    }
    return Math.max(0, Math.min(60_000, parsed));
}

function resolveLoginEligibilityCacheMaxEntriesFromEnv(env: NodeJS.ProcessEnv): number {
    const rawVal = env.AUTH_LOGIN_ELIGIBILITY_CACHE_MAX_ENTRIES;
    if (rawVal === undefined || rawVal === "") {
        return DEFAULT_LOGIN_ELIGIBILITY_CACHE_MAX_ENTRIES;
    }
    const raw = rawVal.toString().trim();
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    if (!Number.isFinite(parsed) || parsed < 0) {
        return DEFAULT_LOGIN_ELIGIBILITY_CACHE_MAX_ENTRIES;
    }
    return Math.max(0, Math.min(200_000, parsed));
}

function getLoginEligibilityPositiveCache(): LRUTtlMap<string, true> | null {
    // Cache TTL and max entries are deployment keys, never live Home settings.
    // Under the frozen startup env, resolve them once by object identity (0 C++ process.env reads/req).
    // When unfrozen (tests), read live process.env so vi.stubEnv mutations take effect immediately.
    const frozenBase = readRuntimeHomeBaseEnv();
    let ttlMs: number;
    let maxEntries: number;
    if (frozenBase !== null) {
        let cached = frozenEnvCacheConfig;
        if (cached === null || cached.env !== frozenBase) {
            cached = {
                env: frozenBase,
                ttlMs: resolveLoginEligibilityCacheTtlMsFromEnv(frozenBase),
                maxEntries: resolveLoginEligibilityCacheMaxEntriesFromEnv(frozenBase),
            };
            frozenEnvCacheConfig = cached;
        }
        ttlMs = cached.ttlMs;
        maxEntries = cached.maxEntries;
    } else {
        frozenEnvCacheConfig = null;
        const env = process.env;
        ttlMs = resolveLoginEligibilityCacheTtlMsFromEnv(env);
        maxEntries = resolveLoginEligibilityCacheMaxEntriesFromEnv(env);
    }

    if (ttlMs <= 0 || maxEntries <= 0) {
        loginEligibilityPositiveCache = null;
        return null;
    }

    const existing = loginEligibilityPositiveCache;
    if (existing) {
        return existing;
    }

    loginEligibilityPositiveCache = new LRUTtlMap<string, true>({
        ttlMs,
        maxSize: maxEntries,
    });
    return loginEligibilityPositiveCache;
}

/** Drops one Account's cached positive result (an offboarding verdict elsewhere revoked it). */
export function dropLoginEligibilityPositiveCacheEntry(accountId: string): void {
    loginEligibilityPositiveCache?.delete(accountId);
}

/**
 * A Home sign-in policy change re-decides eligibility at once: cached positive results were
 * decided under the previous policy, and a decision still in flight cannot cache its result.
 */
export function invalidateLoginEligibilityPositiveCache(): void {
    advanceSignInPolicyGeneration();
    loginEligibilityPositiveCache?.clear();
    loginEligibilityInflight = new Map();
}

/**
 * Synchronous fast path for already-verified same-admission credentials when
 * the existing positive eligibility cache is warm. Never adds a new TTL or
 * caches Account lifecycle; returns `null` on any miss or validation mismatch
 * so the caller falls through to `enforceLoginEligibility`.
 */
export function tryEnforceLoginEligibilitySync(
    rawAccountId: string,
    verifiedCredential: VerifiedAuthToken,
): LoginEligibilityResult | null {
    const accountId = typeof rawAccountId === "string"
        ? (rawAccountId.length > 0 && rawAccountId.charCodeAt(0) > 32 && rawAccountId.charCodeAt(rawAccountId.length - 1) > 32
            ? rawAccountId
            : rawAccountId.trim())
        : String(rawAccountId).trim();
    if (!accountId || verifiedCredential.userId !== accountId) {
        return null;
    }
    const positiveCache = getLoginEligibilityPositiveCache();
    if (positiveCache?.get(accountId) === true) {
        recordLoginEligibilityPositiveCacheHit();
        observeLoginEligibilityTotalOk(0);
        return LOGIN_ELIGIBILITY_OK;
    }
    return null;
}

export async function enforceLoginEligibility(params: {
    accountId: string;
    /**
     * Reads the live sign-in policy from the request or standalone Home eligibility overlay.
     * Called only when the
     * positive cache misses, so a hot result costs no Home read; a Home change applies at the next miss.
     */
    readEnv: () => Promise<NodeJS.ProcessEnv>;
    now?: Date;
    /** The canonical verifier result from this admission only; never a cached caller projection. */
    verifiedCredential?: VerifiedAuthToken;
}): Promise<LoginEligibilityResult> {
    const startedAt = Date.now();
    const rawAccountId = params.accountId;
    const accountId = typeof rawAccountId === "string"
        ? (rawAccountId.length > 0 && rawAccountId.charCodeAt(0) > 32 && rawAccountId.charCodeAt(rawAccountId.length - 1) > 32
            ? rawAccountId
            : rawAccountId.trim())
        : String(rawAccountId).trim();
    // Captured before the policy is read: a result decided under an older policy is never cached.
    // An env a Home configuration reader built earlier carries the generation it was read under.
    let generation = readSignInPolicyGeneration();
    if (!accountId || (params.verifiedCredential && params.verifiedCredential.userId !== accountId)) {
        observeLoginEligibilityStage({
            stage: "total",
            result: "error",
            durationMs: Date.now() - startedAt,
        });
        return { ok: false, statusCode: 401, error: "invalid-token" };
    }

    // Token verification already reads current Account lifecycle (and signed-token epoch).
    // Reuse that same-admission fact; standalone login callers still read lifecycle even
    // while the provider result is hot. Neither path caches Account lifecycle.
    if (!params.verifiedCredential) {
        let account: { id: string; status: AccountStatusV1 } | null = null;
        const accountLookupStartedAt = Date.now();
        try {
            account = await inTx(tx => tx.account.findUnique({
                where: { id: accountId },
                select: { id: true, status: true },
            }), { readOnly: true, singleStatementRead: true });
            observeLoginEligibilityStage({
                stage: "account_lookup",
                result: "ok",
                durationMs: Date.now() - accountLookupStartedAt,
            });
        } catch (error) {
            observeLoginEligibilityStage({
                stage: "account_lookup",
                result: "error",
                durationMs: Date.now() - accountLookupStartedAt,
            });
            log(
                { module: "auth-login-eligibility", level: "error" },
                "Failed to look up account for eligibility enforcement",
                { accountId, error },
            );
            observeLoginEligibilityStage({
                stage: "total",
                result: "error",
                durationMs: Date.now() - startedAt,
            });
            return { ok: false, statusCode: 503, error: "upstream_error" };
        }
        if (!account) {
            observeLoginEligibilityStage({
                stage: "total",
                result: "error",
                durationMs: Date.now() - startedAt,
            });
            return { ok: false, statusCode: 401, error: "invalid-token" };
        }

        if (!isActiveHomeAccountStatus(account.status)) {
            observeLoginEligibilityStage({
                stage: "total",
                result: "error",
                durationMs: Date.now() - startedAt,
            });
            return { ok: false, statusCode: 403, error: "account-disabled" };
        }
    }

    // The cache TTL and size are deployment keys, never live Home settings.
    const positiveCache = getLoginEligibilityPositiveCache();
    if (positiveCache?.get(accountId) === true) {
        recordLoginEligibilityPositiveCacheHit();
        observeLoginEligibilityTotalOk(Date.now() - startedAt);
        return LOGIN_ELIGIBILITY_OK;
    }
    recordLoginEligibilityCache({ cache: "positive_result", result: "miss" });

    const cachePositive = (cache: LRUTtlMap<string, true> | null): void => {
        if (generation === readSignInPolicyGeneration()) cache?.set(accountId, true);
    };

    const inflight = loginEligibilityInflight.get(accountId);
    if (inflight) {
        recordLoginEligibilityCache({ cache: "inflight", result: "hit" });
        return await inflight;
    }
    recordLoginEligibilityCache({ cache: "inflight", result: "miss" });

    const eligibilityPromise = (async (): Promise<LoginEligibilityResult> => {
        let env: NodeJS.ProcessEnv;
        try {
            env = await params.readEnv();
        } catch (error) {
            log(
                { module: "auth-login-eligibility", level: "error" },
                "Failed to read the sign-in policy for eligibility enforcement",
                { accountId, error },
            );
            observeLoginEligibilityStage({
                stage: "total",
                result: "error",
                durationMs: Date.now() - startedAt,
            });
            return { ok: false, statusCode: 503, error: "upstream_error" };
        }
        generation = Math.min(generation, readEnvSignInPolicyGeneration(env) ?? generation);
        const policy = resolveAuthPolicyFromEnv(env);
        if (policy.requiredLoginProviders.length === 0) {
            cachePositive(positiveCache);
            observeLoginEligibilityStage({
                stage: "total",
                result: "ok",
                durationMs: Date.now() - startedAt,
            });
            return { ok: true };
        }

        const providerChecksStartedAt = Date.now();
        const now = params.now ?? new Date();
        for (const providerIdRaw of policy.requiredLoginProviders) {
            const providerId = providerIdRaw.toString().trim().toLowerCase();
            if (!providerId) continue;

            let result: LoginEligibilityResult;
            try {
                const provider = (await resolveIdentityRuntimeById(env, providerId))?.provider;
                if (!provider?.enforceLoginEligibility) {
                    observeLoginEligibilityStage({
                        stage: "provider_checks",
                        result: "error",
                        durationMs: Date.now() - providerChecksStartedAt,
                    });
                    log(
                        { module: "auth-policy", level: "warn" },
                        "Required login provider is not registered for eligibility enforcement",
                        { providerId },
                    );
                    observeLoginEligibilityStage({
                        stage: "total",
                        result: "error",
                        durationMs: Date.now() - startedAt,
                    });
                    return { ok: false, statusCode: 503, error: "upstream_error" };
                }
                result = await provider.enforceLoginEligibility({
                    accountId: accountId,
                    env,
                    policy,
                    now,
                });
            } catch (error) {
                observeLoginEligibilityStage({
                    stage: "provider_checks",
                    result: "error",
                    durationMs: Date.now() - providerChecksStartedAt,
                });
                log(
                    { module: "auth-login-eligibility", level: "error" },
                    "Required login provider eligibility enforcement failed",
                    { accountId: accountId, providerId, error },
                );
                observeLoginEligibilityStage({
                    stage: "total",
                    result: "error",
                    durationMs: Date.now() - startedAt,
                });
                return { ok: false, statusCode: 503, error: "upstream_error" };
            }
            if (!result.ok) {
                observeLoginEligibilityStage({
                    stage: "provider_checks",
                    result: "error",
                    durationMs: Date.now() - providerChecksStartedAt,
                });
                observeLoginEligibilityStage({
                    stage: "total",
                    result: "error",
                    durationMs: Date.now() - startedAt,
                });
                return result;
            }
        }
        observeLoginEligibilityStage({
            stage: "provider_checks",
            result: "ok",
            durationMs: Date.now() - providerChecksStartedAt,
        });

        const result = { ok: true } satisfies LoginEligibilityResult;
        cachePositive(positiveCache);
        observeLoginEligibilityStage({
            stage: "total",
            result: "ok",
            durationMs: Date.now() - startedAt,
        });
        return result;
    })();

    loginEligibilityInflight.set(accountId, eligibilityPromise);
    try {
        return await eligibilityPromise;
    } finally {
        if (loginEligibilityInflight.get(accountId) === eligibilityPromise) {
            loginEligibilityInflight.delete(accountId);
        }
    }
}
