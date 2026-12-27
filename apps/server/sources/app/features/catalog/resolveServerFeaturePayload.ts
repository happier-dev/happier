import { featuresSchema, type FeaturesResponse } from '../types';
import { applyFeatureDependencies, evaluateServerFeatureDecisions } from '@happier-dev/protocol/features/featureDecisionEngine';
import { evaluateFeatureBuildPolicy, type FeatureBuildPolicy } from '@happier-dev/protocol/features/buildPolicy';
import { FEATURE_IDS, FEATURE_CATALOG, getCanonicalFeatureId, isFeatureServerRepresented, type FeatureId } from '@happier-dev/protocol/features/catalog';
import { FeatureGatesSchema } from '@happier-dev/protocol/features/payload/featureGatesSchema';
import { readServerEnabledBit, tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { type FeatureDecision } from '@happier-dev/protocol/features/decision';

import type { ServerFeatureResolver } from './serverFeatureRegistry';
import { resolveServerFeatureBuildPolicy } from './serverFeatureBuildPolicy';
import { applyBrowserCapabilityFeatureGateClosure } from '../browserFeature';
import { isSessionSystemRecordsProtocolV1Active } from '@/app/session/systemRecords/sessionSystemRecordProtocolContract';
import { resolveAuthPolicyFromEnv } from '@/app/auth/authPolicy';
import { resolveEffectiveHomeSignInServicePolicy } from '@/app/auth/methods/signInServicePolicy';
import { resolveSetupSurfacePolicyFeature } from '../setupSurfacePolicyFeature';
import { resolvePublishedHomeDisplayName } from '@/app/teams/invitations/joinScreenHome';
import { readReadOnlyEnvOverlayView } from '@/app/home/settings/homeConfigOverlay';

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Mutates only freshly created accumulator objects; never mutates `patch` or any nested object in `patch`. */
function mergeDeepInto(target: Record<string, unknown>, patch: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(patch)) {
        if (isPlainObject(value)) {
            const existing = target[key];
            const child = isPlainObject(existing) ? existing : (target[key] = {});
            mergeDeepInto(child, value);
        } else {
            target[key] = value;
        }
    }
}

function clonePlainJsonValue<T>(value: T): T {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        const out = new Array(value.length);
        for (let i = 0; i < value.length; i += 1) {
            out[i] = clonePlainJsonValue(value[i]);
        }
        return out as unknown as T;
    }
    const source = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
        copy[key] = clonePlainJsonValue(source[key]);
    }
    return copy as T;
}

function deepFreezePlainJsonValue<T>(value: T): T {
    if (value === null || typeof value !== 'object') return value;
    if (Object.isFrozen(value)) return value;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
            deepFreezePlainJsonValue(value[i]);
        }
        return Object.freeze(value);
    }
    const source = value as Record<string, unknown>;
    const keys = Object.keys(source);
    for (let i = 0; i < keys.length; i += 1) {
        deepFreezePlainJsonValue(source[keys[i]!]);
    }
    return Object.freeze(value);
}

const SIGNING_KEY_EXPIRES_AT_ENV_KEY = 'HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT';

export type TrackedEnvSnapshot = Readonly<{
    getKeys: readonly (string | symbol)[];
    getValues: readonly unknown[];
    hasKeys: readonly (string | symbol)[];
    hasValues: readonly boolean[];
    systemRecordsV1Active: boolean;
    signingKeyExpiresAtMs: number | null;
    signingKeyWasExpired: boolean;
    /** True when `env` itself is a direct frozen object (`Object.isFrozen(env)`), enabling O(1) identity hits. */
    frozenEnv?: NodeJS.ProcessEnv;
    /** Single-layer HomeConfigOverlay revision captured when this snapshot was built. */
    overlayRevision?: number;
    /** Backing base object of the captured single-layer overlay. */
    overlayBase?: NodeJS.ProcessEnv;
    /** Frozen overrides map of the captured single-layer overlay (or `null` when empty). */
    overlayOverrides?: Readonly<Record<PropertyKey, unknown>> | null;
    /** True when the captured single-layer overlay's backing `base` is frozen (`Object.isFrozen`). */
    overlayBaseFrozen?: boolean;
    /** Subset of `getKeys` / `hasKeys` NOT shadowed by the overlay's frozen `overrides`. */
    overlayBaseGetKeys?: readonly (string | symbol)[];
    overlayBaseGetValues?: readonly unknown[];
    overlayBaseHasKeys?: readonly (string | symbol)[];
    overlayBaseHasValues?: readonly boolean[];
}>;

type MemoizedPayloadEntry = TrackedEnvSnapshot & Readonly<{
    payload: FeaturesResponse;
}>;

type MemoizedGateEntry = TrackedEnvSnapshot & Readonly<{
    enabled: boolean;
}>;

const PAYLOAD_CACHE_MAX_ENTRIES = 16;
const GATE_CACHE_MAX_ENTRIES = 8;

const memoizableResolverRegistries = new WeakSet<readonly ServerFeatureResolver[]>();
const payloadCacheByRegistry = new WeakMap<readonly ServerFeatureResolver[], MemoizedPayloadEntry[]>();
const gateCacheByRegistry = new WeakMap<readonly ServerFeatureResolver[], Map<FeatureId, MemoizedGateEntry[]>>();

/** Marks a static, pure-env resolver registry (such as `serverFeatureRegistry`) as eligible for tracked-env memoization. */
export function registerMemoizableServerFeatureRegistry(resolvers: readonly ServerFeatureResolver[]): void {
    memoizableResolverRegistries.add(resolvers);
}

function isMemoizableResolverRegistry(resolvers: readonly ServerFeatureResolver[]): boolean {
    if (memoizableResolverRegistries.has(resolvers)) return true;
    if (
        Object.isFrozen(resolvers)
        && resolvers.length > 0
        && resolvers.every((resolver) => Object.isFrozen(resolver) && Array.isArray(resolver.featureRoots))
    ) {
        memoizableResolverRegistries.add(resolvers);
        return true;
    }
    return false;
}

export function createTrackedEnvProxy(env: NodeJS.ProcessEnv) {
    const gets = new Map<string | symbol, unknown>();
    const hasChecks = new Map<string | symbol, boolean>();
    let cacheable = true;
    const proxy = new Proxy(env, {
        get(target, prop) {
            const value = Reflect.get(target, prop, target);
            if ((typeof value === 'object' && value !== null) || typeof value === 'function') {
                cacheable = false;
            } else if (!gets.has(prop)) {
                gets.set(prop, value);
            }
            return value;
        },
        has(target, prop) {
            const present = Reflect.has(target, prop);
            if (!hasChecks.has(prop)) {
                hasChecks.set(prop, present);
            }
            return present;
        },
        ownKeys(target) {
            cacheable = false;
            return Reflect.ownKeys(target);
        },
        getOwnPropertyDescriptor(target, prop) {
            cacheable = false;
            return Reflect.getOwnPropertyDescriptor(target, prop);
        },
    });
    return {
        proxy,
        snapshot(systemRecordsV1Active: boolean, activePayload?: FeaturesResponse): TrackedEnvSnapshot | null {
            if (!cacheable) return null;
            let signingKeyExpiresAtMs: number | null = null;
            const rawExpiresAt = gets.get(SIGNING_KEY_EXPIRES_AT_ENV_KEY);
            if (typeof rawExpiresAt === 'string' && rawExpiresAt.trim().length > 0) {
                const parsed = Number(rawExpiresAt.trim());
                if (Number.isFinite(parsed) && parsed > 0) {
                    signingKeyExpiresAtMs = parsed;
                }
            }
            if (activePayload) {
                for (const key of activePayload.capabilities.machines.peerMediation.grantSigningKeys) {
                    if (typeof key.expiresAt === 'number' && Number.isFinite(key.expiresAt)) {
                        signingKeyExpiresAtMs = signingKeyExpiresAtMs === null
                            ? key.expiresAt
                            : Math.min(signingKeyExpiresAtMs, key.expiresAt);
                    }
                }
            }
            const getKeys: (string | symbol)[] = [];
            const getValues: unknown[] = [];
            for (const [key, value] of gets) {
                getKeys.push(key);
                getValues.push(value);
            }
            const hasKeys: (string | symbol)[] = [];
            const hasValues: boolean[] = [];
            for (const [key, present] of hasChecks) {
                hasKeys.push(key);
                hasValues.push(present);
            }
            const overlay = env === process.env ? null : readReadOnlyEnvOverlayView(env);
            const unwrappedSingleLayer = overlay !== null
                && (overlay.base === process.env || readReadOnlyEnvOverlayView(overlay.base) === null);
            const effectiveBase = unwrappedSingleLayer ? overlay.base : env;
            const isProcessEnvBase = effectiveBase === process.env;
            const dedupedHasKeys: (string | symbol)[] = [];
            const dedupedHasValues: boolean[] = [];
            for (let i = 0; i < hasKeys.length; i += 1) {
                const key = hasKeys[i]!;
                // On `process.env`, every existing key has a string value and every missing key is `undefined`,
                // so a `get` check on the same key already proves presence/absence without a second C++ lookup.
                if (isProcessEnvBase && gets.has(key) && ((gets.get(key) !== undefined) === hasValues[i])) {
                    continue;
                }
                dedupedHasKeys.push(key);
                dedupedHasValues.push(hasValues[i]!);
            }
            if (!unwrappedSingleLayer) {
                const isDirectFrozenEnv = overlay === null && env !== process.env && Object.isFrozen(env);
                return {
                    getKeys,
                    getValues,
                    hasKeys: dedupedHasKeys,
                    hasValues: dedupedHasValues,
                    systemRecordsV1Active,
                    signingKeyExpiresAtMs,
                    signingKeyWasExpired: signingKeyExpiresAtMs !== null && Date.now() >= signingKeyExpiresAtMs,
                    ...(isDirectFrozenEnv ? { frozenEnv: env } : {}),
                };
            }
            const overlayBaseFrozen = overlay.base !== process.env && Object.isFrozen(overlay.base);
            const overrides = overlay.overrides;
            let overlayBaseGetKeys: (string | symbol)[] = getKeys;
            let overlayBaseGetValues: unknown[] = getValues;
            let overlayBaseHasKeys: (string | symbol)[] = dedupedHasKeys;
            let overlayBaseHasValues: boolean[] = dedupedHasValues;
            if (overrides !== null && !overlayBaseFrozen) {
                overlayBaseGetKeys = [];
                overlayBaseGetValues = [];
                for (let i = 0; i < getKeys.length; i += 1) {
                    const key = getKeys[i]!;
                    if (!Object.hasOwn(overrides, key)) {
                        overlayBaseGetKeys.push(key);
                        overlayBaseGetValues.push(getValues[i]);
                    }
                }
                overlayBaseHasKeys = [];
                overlayBaseHasValues = [];
                for (let i = 0; i < dedupedHasKeys.length; i += 1) {
                    const key = dedupedHasKeys[i]!;
                    if (!Object.hasOwn(overrides, key)) {
                        overlayBaseHasKeys.push(key);
                        overlayBaseHasValues.push(dedupedHasValues[i]!);
                    }
                }
            }
            return {
                getKeys,
                getValues,
                hasKeys: dedupedHasKeys,
                hasValues: dedupedHasValues,
                systemRecordsV1Active,
                signingKeyExpiresAtMs,
                signingKeyWasExpired: signingKeyExpiresAtMs !== null && Date.now() >= signingKeyExpiresAtMs,
                overlayRevision: overlay.revision,
                overlayBase: overlay.base,
                overlayOverrides: overrides,
                overlayBaseFrozen,
                overlayBaseGetKeys,
                overlayBaseGetValues,
                overlayBaseHasKeys,
                overlayBaseHasValues,
            };
        },
    };
}

export function matchesTrackedEnvSnapshot(
    env: NodeJS.ProcessEnv,
    snapshot: TrackedEnvSnapshot,
    systemRecordsV1Active: boolean,
): boolean {
    if (snapshot.systemRecordsV1Active !== systemRecordsV1Active) return false;
    if (
        snapshot.signingKeyExpiresAtMs !== null
        && (Date.now() >= snapshot.signingKeyExpiresAtMs) !== snapshot.signingKeyWasExpired
    ) {
        return false;
    }
    if (snapshot.frozenEnv !== undefined && env === snapshot.frozenEnv) {
        return true;
    }
    // Unwrap single-layer read-only HomeConfigOverlay views once so key checks read
    // directly from `overrides` / `base` without crossing Proxy traps on every key.
    const overlay = env === process.env ? null : readReadOnlyEnvOverlayView(env);
    if (overlay !== null && snapshot.overlayBase !== undefined && overlay.base === snapshot.overlayBase) {
        if (snapshot.overlayBaseFrozen) {
            if (
                overlay.revision === snapshot.overlayRevision
                || overlay.overrides === snapshot.overlayOverrides
            ) {
                return true;
            }
            // Same immutable frozen base, different Home overrides: only keys touched by either
            // override map can differ from the cached snapshot!
            const currentOverrides = overlay.overrides;
            const snapshotOverrides = snapshot.overlayOverrides;
            const { getKeys, getValues, hasKeys, hasValues } = snapshot;
            const frozenBase = overlay.base as Record<PropertyKey, unknown>;
            for (let i = 0; i < getKeys.length; i += 1) {
                const key = getKeys[i]!;
                const inCurrent = currentOverrides !== null && Object.hasOwn(currentOverrides, key);
                const inSnapshot = snapshotOverrides !== null && snapshotOverrides !== undefined && Object.hasOwn(snapshotOverrides, key);
                if (!inCurrent && !inSnapshot) continue;
                const actual = inCurrent ? currentOverrides[key] : frozenBase[key];
                if (actual !== getValues[i]) return false;
            }
            for (let i = 0; i < hasKeys.length; i += 1) {
                const key = hasKeys[i]!;
                const inCurrent = currentOverrides !== null && Object.hasOwn(currentOverrides, key);
                const inSnapshot = snapshotOverrides !== null && snapshotOverrides !== undefined && Object.hasOwn(snapshotOverrides, key);
                if (!inCurrent && !inSnapshot) continue;
                const actual = inCurrent || (key in frozenBase);
                if (actual !== hasValues[i]) return false;
            }
            return true;
        }
        if (overlay.revision === snapshot.overlayRevision) {
            const base = overlay.base as Record<PropertyKey, unknown>;
            const getKeys = snapshot.overlayBaseGetKeys ?? snapshot.getKeys;
            const getValues = snapshot.overlayBaseGetValues ?? snapshot.getValues;
            for (let i = 0; i < getKeys.length; i += 1) {
                if (base[getKeys[i]!] !== getValues[i]) return false;
            }
            const hasKeys = snapshot.overlayBaseHasKeys ?? snapshot.hasKeys;
            if (hasKeys.length > 0) {
                const hasValues = snapshot.overlayBaseHasValues ?? snapshot.hasValues;
                for (let i = 0; i < hasKeys.length; i += 1) {
                    if ((hasKeys[i]! in base) !== hasValues[i]) return false;
                }
            }
            return true;
        }
    }

    const unwrappedSingleLayer = overlay !== null
        && (overlay.base === process.env || readReadOnlyEnvOverlayView(overlay.base) === null);
    const base = (unwrappedSingleLayer ? overlay.base : env) as Record<PropertyKey, unknown>;
    const overrides = unwrappedSingleLayer ? overlay.overrides : null;
    const { getKeys, getValues, hasKeys, hasValues } = snapshot;

    if (overrides === null) {
        for (let i = 0; i < getKeys.length; i += 1) {
            if (base[getKeys[i]!] !== getValues[i]) return false;
        }
        for (let i = 0; i < hasKeys.length; i += 1) {
            if ((hasKeys[i]! in base) !== hasValues[i]) return false;
        }
    } else {
        for (let i = 0; i < getKeys.length; i += 1) {
            const key = getKeys[i]!;
            const actual = Object.hasOwn(overrides, key) ? overrides[key] : base[key];
            if (actual !== getValues[i]) return false;
        }
        for (let i = 0; i < hasKeys.length; i += 1) {
            const key = hasKeys[i]!;
            const actual = Object.hasOwn(overrides, key) || (key in base);
            if (actual !== hasValues[i]) return false;
        }
    }
    return true;
}

/** The resolvers' merged, validated payload: every bit is the resolvers' own answer (no policy, no closure). */
function assembleServerFeaturePayload(
    env: NodeJS.ProcessEnv,
    resolvers: readonly ServerFeatureResolver[],
): FeaturesResponse {
    if (resolvers.length === 0) {
        throw new Error('resolveServerFeaturePayload: resolvers list is empty');
    }

    const setupSurfacePolicy = resolveSetupSurfacePolicyFeature();
    const mergedFeatures: Record<string, unknown> = {};
    mergeDeepInto(mergedFeatures, setupSurfacePolicy.features as Record<string, unknown>);
    const mergedCapabilities: Record<string, unknown> = {};
    for (const resolver of resolvers) {
        const partial = resolver(env);
        if (partial.features && typeof partial.features === 'object') {
            mergeDeepInto(mergedFeatures, partial.features as Record<string, unknown>);
        }
        if (partial.capabilities && typeof partial.capabilities === 'object') {
            mergeDeepInto(mergedCapabilities, partial.capabilities as Record<string, unknown>);
        }
    }

    const authPolicy = resolveAuthPolicyFromEnv(env);
    const accountDirectory = isPlainObject(mergedCapabilities.accountDirectory)
        ? mergedCapabilities.accountDirectory
        : null;
    const accountDirectoryCapable = accountDirectory?.homeDirectory === true;
    // This assembler is synchronous and reads no database, so it publishes the
    // deployment recommendation without the persisted Home narrowing; the
    // `/v1/features` route replaces it with the effective Home value it resolves.
    const deploymentSignInService = authPolicy.signInService ?? null;
    const signInService = resolveEffectiveHomeSignInServicePolicy({
        envPolicy: deploymentSignInService,
        narrowing: null,
        accountDirectoryCapable,
    }) ?? undefined;
    const accountServicePresentation = accountDirectoryCapable
        ? authPolicy.accountServicePresentation ?? undefined
        : undefined;
    const homeDisplayName = resolvePublishedHomeDisplayName(env);

    // Startup converts historical anchor projections automatically. The route
    // retains per-Session barriers for any legacy or inconsistent rows.
    mergeDeepInto(mergedCapabilities, {
        session: {
            messages: {
                role: true,
                turns: true,
            },
        },
    });
    if (isSessionSystemRecordsProtocolV1Active()) {
        mergeDeepInto(mergedCapabilities, {
            session: { systemRecords: { protocolVersions: [1] } },
        });
    }

    const parsed = featuresSchema.safeParse({
        features: mergedFeatures,
        capabilities: mergedCapabilities,
        ...(signInService ? { signInService } : {}),
        ...(accountServicePresentation ? { accountServicePresentation } : {}),
        ...(homeDisplayName ? { homePresentation: { v: 1, displayName: homeDisplayName } } : {}),
    });
    if (!parsed.success) {
        // Only run the focused feature-gates check on failure to preserve the
        // specific gate error diagnostic without double-parsing on every request.
        const parsedFeatureGates = FeatureGatesSchema.safeParse(mergedFeatures);
        if (!parsedFeatureGates.success) {
            throw new Error(`Invalid /v1/features feature gates: ${parsedFeatureGates.error.message}`);
        }
        throw new Error(`Invalid /v1/features payload: ${parsed.error.message}`);
    }

    const payload = parsed.data;
    if (deploymentSignInService?.mode === 'self' && !accountDirectoryCapable) {
        payload.capabilities.auth.misconfig.push({
            code: 'auth_sign_in_service_self_unavailable',
            message: 'Self sign-in service mode requires the Account Directory capability',
            kind: 'auth-sign-in-service-config',
            envVars: ['HAPPIER_AUTH_SIGN_IN_SERVICE_MODE'],
        });
    }

    return payload;
}

function evaluateServerFeaturePayloadUncached(
    env: NodeJS.ProcessEnv,
    resolvers: readonly ServerFeatureResolver[],
): FeaturesResponse {
    const payload = assembleServerFeaturePayload(env, resolvers);

    // 1) Enforce build-policy denies on represented server features (fail-closed).
    const buildPolicy = resolveServerFeatureBuildPolicy(env);
    for (const featureId of FEATURE_IDS) {
        if (evaluateFeatureBuildPolicy(buildPolicy, featureId) !== 'deny') continue;
        tryWriteServerEnabledBitInPlace(payload, featureId, false);
    }

    // Diagnostic-only capability annotations (never used as feature gates by clients).
    payload.capabilities.voice.disabledByBuildPolicy =
        evaluateFeatureBuildPolicy(buildPolicy, "voice.happierVoice") === "deny" ||
        evaluateFeatureBuildPolicy(buildPolicy, "voice") === "deny";

    // 2) Enforce dependencies between represented server features to a fixed point.
    applyFeatureDependencies({ serverPayload: payload });
    applyBrowserCapabilityFeatureGateClosure(payload);
    if (readServerEnabledBit(payload, 'plugins.webhooks') !== true && payload.capabilities.plugins) {
        delete payload.capabilities.plugins.publicWebhooks;
        delete payload.capabilities.plugins.homeChannelApps;
    }

    // Retained clients read this historical bit; Sections share Sessions availability.
    payload.features.sessions.folders.enabled = payload.features.sessions.enabled;

    return payload;
}

function resolveServerFeaturePayloadInternal(
    env: NodeJS.ProcessEnv,
    resolvers: readonly ServerFeatureResolver[],
    readOnly: boolean,
): FeaturesResponse {
    if (!isMemoizableResolverRegistry(resolvers)) {
        const payload = evaluateServerFeaturePayloadUncached(env, resolvers);
        return readOnly ? deepFreezePlainJsonValue(clonePlainJsonValue(payload)) : payload;
    }
    const systemRecordsV1Active = isSessionSystemRecordsProtocolV1Active();
    let entries = payloadCacheByRegistry.get(resolvers);
    if (entries) {
        for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i]!;
            if (!matchesTrackedEnvSnapshot(env, entry, systemRecordsV1Active)) continue;
            if (i > 0) {
                entries.splice(i, 1);
                entries.unshift(entry);
            }
            return readOnly ? entry.payload : clonePlainJsonValue(entry.payload);
        }
    }

    const tracker = createTrackedEnvProxy(env);
    const payload = evaluateServerFeaturePayloadUncached(tracker.proxy, resolvers);
    const snapshot = tracker.snapshot(systemRecordsV1Active, payload);
    if (snapshot) {
        if (!entries) {
            entries = [];
            payloadCacheByRegistry.set(resolvers, entries);
        }
        // Always clone before freezing so shared Zod `.default(...)` objects or resolver
        // constants are never frozen in place across later uncached evaluations.
        const cachedPayload = deepFreezePlainJsonValue(clonePlainJsonValue(payload));
        entries.unshift({ ...snapshot, payload: cachedPayload });
        if (entries.length > PAYLOAD_CACHE_MAX_ENTRIES) {
            entries.length = PAYLOAD_CACHE_MAX_ENTRIES;
        }
        return readOnly ? cachedPayload : payload;
    }
    return readOnly ? deepFreezePlainJsonValue(clonePlainJsonValue(payload)) : payload;
}

export function resolveServerFeaturePayload(
    env: NodeJS.ProcessEnv,
    resolvers: readonly ServerFeatureResolver[],
): FeaturesResponse {
    return resolveServerFeaturePayloadInternal(env, resolvers, false);
}

/**
 * Same canonical resolution and tracked-env invalidation as `resolveServerFeaturePayload`,
 * returning the deeply frozen cached payload directly without per-call deep cloning.
 */
export function resolveServerFeaturePayloadReadOnly(
    env: NodeJS.ProcessEnv,
    resolvers: readonly ServerFeatureResolver[],
): Readonly<FeaturesResponse> {
    return resolveServerFeaturePayloadInternal(env, resolvers, true);
}

/** A bit-only decision from the same producers and policy, without unrelated diagnostics. */
export function resolveServerFeatureGate(
    env: NodeJS.ProcessEnv,
    resolvers: readonly ServerFeatureResolver[],
    featureId: FeatureId,
): boolean {
    featureId = getCanonicalFeatureId(featureId);
    if (featureId === 'sessions.folders') featureId = 'sessions';
    if (resolvers.length === 0) throw new Error('resolveServerFeaturePayload: resolvers list is empty');

    const memoizable = isMemoizableResolverRegistry(resolvers);
    const systemRecordsV1Active = isSessionSystemRecordsProtocolV1Active();
    let gateEntries: MemoizedGateEntry[] | undefined;
    if (memoizable) {
        gateEntries = gateCacheByRegistry.get(resolvers)?.get(featureId);
        if (gateEntries) {
            for (let i = 0; i < gateEntries.length; i += 1) {
                const entry = gateEntries[i]!;
                if (!matchesTrackedEnvSnapshot(env, entry, systemRecordsV1Active)) continue;
                if (i > 0) {
                    gateEntries.splice(i, 1);
                    gateEntries.unshift(entry);
                }
                return entry.enabled;
            }
        }
    }

    const tracker = memoizable ? createTrackedEnvProxy(env) : null;
    const evaluationEnv = tracker ? tracker.proxy : env;
    const required = new Set<FeatureId>();
    const include = (id: FeatureId): void => {
        if (required.has(id)) return;
        required.add(id);
        for (const dependencyId of FEATURE_CATALOG[id].dependencies) include(dependencyId);
    };
    include(featureId);
    const roots = new Set([...required].map(id => id.split('.')[0]));
    const mergedFeatures: Record<string, unknown> = {};
    mergeDeepInto(mergedFeatures, resolveSetupSurfacePolicyFeature().features as Record<string, unknown>);
    for (const resolver of resolvers) {
        // Plain externally composed resolvers have no declared projection, so preserve them.
        if (resolver.featureRoots && !resolver.featureRoots.some(root => roots.has(root))) continue;
        const partial = resolver(evaluationEnv);
        if (partial.features) mergeDeepInto(mergedFeatures, partial.features as Record<string, unknown>);
    }
    const document = JSON.stringify(mergedFeatures);
    const buildPolicy = resolveServerFeatureBuildPolicy(evaluationEnv);
    const decided = decidedServerFeatureGates.get(featureId);
    let enabled: boolean;
    if (decided && decided.document === document && decided.buildPolicy === buildPolicy) {
        enabled = decided.enabled;
    } else {
        const parsed = FeatureGatesSchema.safeParse(mergedFeatures);
        if (!parsed.success) throw new Error(`Invalid /v1/features feature gates: ${parsed.error.message}`);
        const projection: Pick<FeaturesResponse, 'features'> = { features: parsed.data };
        const decisions = evaluateServerFeatureDecisions({
            serverPayload: projection,
            featureIds: [featureId],
            buildPolicy: id => evaluateFeatureBuildPolicy(buildPolicy, id),
        });
        enabled = decisions.get(featureId)?.state === 'enabled';
        decidedServerFeatureGates.set(featureId, { document, buildPolicy, enabled });
    }

    if (tracker) {
        const snapshot = tracker.snapshot(systemRecordsV1Active);
        if (snapshot) {
            let byFeature = gateCacheByRegistry.get(resolvers);
            if (!byFeature) {
                byFeature = new Map();
                gateCacheByRegistry.set(resolvers, byFeature);
            }
            let list = byFeature.get(featureId);
            if (!list) {
                list = [];
                byFeature.set(featureId, list);
            }
            list.unshift({ ...snapshot, enabled });
            if (list.length > GATE_CACHE_MAX_ENTRIES) {
                list.length = GATE_CACHE_MAX_ENTRIES;
            }
        }
    }
    return enabled;
}

/**
 * The last decision per feature. A bit is a pure function of the resolvers' merged output and the
 * build policy (whose owner returns one identity per configuration), so a call whose resolvers
 * produce the same document is not validated and decided again. Resolvers still run on every call:
 * a changed environment or Home overlay changes the document and is decided afresh. One entry per
 * catalog feature; an invalid document throws before anything is recorded.
 */
const decidedServerFeatureGates = new Map<FeatureId, Readonly<{ document: string; buildPolicy: FeatureBuildPolicy; enabled: boolean }>>();

/**
 * Why each server feature is on or off for this configuration (plan §3.8, invariant I9): the same
 * assembled payload, build policy and dependency engine as `resolveServerFeaturePayload`, answered
 * as typed decisions (`blockedBy`, `blockingDependencyId`) instead of closed bits. The Home console
 * reads these; it never reconstructs the closure.
 */
export function resolveServerFeatureDecisions(
    env: NodeJS.ProcessEnv,
    resolvers: readonly ServerFeatureResolver[],
): FeatureDecision[] {
    const payload = assembleServerFeaturePayload(env, resolvers);
    const buildPolicy = resolveServerFeatureBuildPolicy(env);
    const decisions = evaluateServerFeatureDecisions({
        serverPayload: payload,
        buildPolicy: (featureId) => evaluateFeatureBuildPolicy(buildPolicy, featureId),
    });
    return [...new Set(decisions.values())].filter((decision) =>
        decision.featureId !== 'sessions.folders' && isFeatureServerRepresented(decision.featureId));
}
