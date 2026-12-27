import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig, readServerConfigRaw, type ServerConfigEnv, type ServerConfigReadValue } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import type { ServerConfigEntry } from '@happier-dev/protocol/serverConfig/serverConfigEntry';

import { buildHomeConfigEnvFromRecord, buildHomeLoginEligibilityEnv, isHomeSettingSecretUnreadable, readHomeConfigSnapshot, type HomeConfigSnapshot } from "./homeSettings";
import { readHomeConfigFlag, composeHomeConfigEnv, readHomeConfigEnvOrigin } from './homeConfigOverlay';
import { readSignInPolicyGeneration, tagEnvSignInPolicyGeneration } from '@/app/auth/signInPolicyGeneration';
import type { HomeGovernancePolicyRecord } from '@/app/home/governance/governancePolicy';

/**
 * The request-scoped configuration overlay (plan `2026-09-26-home-owner-console` §3.1
 * "Request/job-scoped configuration"; the `request.homeEnv` of §6 U11).
 *
 * A route that reads configuration reads it from here instead of `process.env`: the process
 * environment (deployment env plus the restart values this process started with) with the Home's
 * `apply: 'live'` settings filled in for every key the deployment leaves unset. The Home settings
 * row is read at most once per request, lazily, and only by requests that ask; nothing is cached
 * across requests, so every replica sees a change on its next request. The one exception is the
 * per-request authentication diagnostics flag (`authDiagnosticsFlag.ts`).
 *
 * A plain helper rather than a Fastify decorator, so the route modules registered by tests on bare
 * Fastify instances reach the same owner without extra composition.
 */
type RequestHomeConfig = {
    /** Read before the snapshot: a sign-in policy change after it discards this request's "yes". */
    signInPolicyGeneration: number;
    snapshot: Promise<HomeConfigSnapshot>;
    overlay?: Promise<ServerConfigEnv>;
};

const captures = new WeakMap<object, RequestHomeConfig>();

// Coalesce only concurrent in-flight Home snapshot reads under the same sign-in
// policy generation. Once settled, the slot clears immediately so every later
// request still observes committed Home/policy changes on its next read.
let inflightHomeConfigSnapshot: Readonly<{
    signInPolicyGeneration: number;
    promise: Promise<HomeConfigSnapshot>;
}> | null = null;

function readCoalescedHomeConfigSnapshot(signInPolicyGeneration: number): Promise<HomeConfigSnapshot> {
    if (inflightHomeConfigSnapshot && inflightHomeConfigSnapshot.signInPolicyGeneration === signInPolicyGeneration) {
        return inflightHomeConfigSnapshot.promise;
    }
    const promise = readHomeConfigSnapshot(process.env);
    const entry = { signInPolicyGeneration, promise };
    inflightHomeConfigSnapshot = entry;
    promise.finally(() => {
        if (inflightHomeConfigSnapshot === entry) inflightHomeConfigSnapshot = null;
    }).catch(() => {});
    return promise;
}

function captureRequestHomeConfig(request: object): RequestHomeConfig {
    const existing = captures.get(request);
    if (existing) return existing;
    // Deployment env is process-start fixed; retain its identity for startup deployment-lock provenance.
    const signInPolicyGeneration = readSignInPolicyGeneration();
    const capture: RequestHomeConfig = {
        signInPolicyGeneration,
        snapshot: readCoalescedHomeConfigSnapshot(signInPolicyGeneration),
    };
    captures.set(request, capture);
    // A failed capture refuses this read but does not poison a later retry.
    capture.snapshot.catch(() => {
        if (captures.get(request) === capture) captures.delete(request);
    });
    return capture;
}

/** Read a plain boolean flag through the same precedence/alias owner, without opening secrets. */
export async function readRequestHomeFlag<E extends ServerConfigEntry & { type: 'boolean'; sensitivity: 'plain' }>(
    request: object,
    entry: E,
): Promise<ServerConfigReadValue<E>> {
    const capture = captureRequestHomeConfig(request);
    if (capture.overlay) return readServerConfig(await capture.overlay, entry);
    return readHomeConfigSnapshotFlag(await capture.snapshot, entry);
}

/** One plain boolean from a captured snapshot, through the same precedence/alias owner, without opening secrets. */
export function readHomeConfigSnapshotFlag<E extends ServerConfigEntry & { type: 'boolean'; sensitivity: 'plain' }>(
    snapshot: HomeConfigSnapshot,
    entry: E,
): ServerConfigReadValue<E> {
    const values = Object.prototype.hasOwnProperty.call(snapshot.policyValues, entry.key)
        ? snapshot.policyValues : snapshot.record.values;
    return readHomeConfigFlag(snapshot.base, { [entry.key]: values[entry.key] }, entry);
}

/** Eligibility and any later full configuration reader share the same captured rows. */
export async function readRequestHomeLoginEligibilityEnv(request: object): Promise<ServerConfigEnv> {
    const capture = captureRequestHomeConfig(request);
    return capture.overlay ?? buildHomeLoginEligibilityEnv(await capture.snapshot, capture.signInPolicyGeneration);
}

export function readRequestHomeEnv(
    request: object,
    options?: Readonly<{ inferred: Readonly<Record<string, string>> }>,
): Promise<ServerConfigEnv> {
    const capture = captureRequestHomeConfig(request);
    if (!options && capture.overlay) return capture.overlay;
    let overlay = capture.overlay;
    if (!overlay) {
        overlay = capture.snapshot.then(snapshot => buildHomeConfigEnvFromRecord(
            snapshot.base, snapshot.record, undefined, snapshot.policyValues,
        ));
    }
    if (options) {
        // Reach can finish inference after authentication first read this snapshot. Recompose
        // through the same precedence owner, retaining the captured rows rather than reading again.
        overlay = overlay.then((env) => {
            const origin = readHomeConfigEnvOrigin(env);
            if (!origin) throw new Error('Request Home environment has no configuration origin');
            const prior = origin.inferred ?? {};
            const inferred = Object.entries(options.inferred);
            if (inferred.length === Object.keys(prior).length && inferred.every(([key, value]) => prior[key] === value)) return env;
            return composeHomeConfigEnv({ ...origin, inferred: options.inferred }, { snapshot: true });
        });
    }
    // An eligibility decision taken from this env keeps the generation the snapshot was read under.
    overlay = overlay.then(env => tagEnvSignInPolicyGeneration(env, capture.signInPolicyGeneration));
    capture.overlay = overlay;
    overlay.catch(() => {
        if (captures.get(request) === capture && capture.overlay === overlay) captures.delete(request);
    });
    return overlay;
}

/** Reuses the request's captured Home governance policy row without opening another read. */
export async function readRequestHomeGovernancePolicy(request: object): Promise<HomeGovernancePolicyRecord> {
    return (await captureRequestHomeConfig(request).snapshot).homeGovernancePolicy;
}

/** Pairs the request overlay with the revision of the settings that produced it. */
export async function readRequestHomeEnvAndSettingsRevision(request: object): Promise<Readonly<{
    env: ServerConfigEnv;
    revision: number;
}>> {
    const [snapshot, env] = await Promise.all([captureRequestHomeConfig(request).snapshot, readRequestHomeEnv(request)]);
    return { env, revision: snapshot.record.revision };
}

/** The SMTP password's redacted posture and effective environment come from the same stored rows. */
export async function readRequestHomeMailConfig(request: object): Promise<Readonly<{
    env: ServerConfigEnv;
    passwordUnreadable: boolean;
}>> {
    const snapshot = captureRequestHomeConfig(request).snapshot;
    const [{ record }, env] = await Promise.all([snapshot, readRequestHomeEnv(request)]);
    const password = SERVER_CONFIG.HAPPIER_AUTH_EMAIL_SMTP_PASSWORD;
    const passwordUnreadable = readServerConfigRaw(env, password) === null && isHomeSettingSecretUnreadable(record, password.key);
    return { env, passwordUnreadable };
}
