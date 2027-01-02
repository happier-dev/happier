import { readServerConfigRaw, type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { HOME_AUTH_METHOD_ENABLE_KEYS, HOME_CERTIFICATE_SETTING_KEYS, HOME_ANONYMOUS_SIGNUP_KEY, HOME_STORAGE_POLICY_KEY, HOME_KEYLESS_ACCOUNTS_KEY } from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import { type HomeAuthenticationPolicyReadV1 } from '@happier-dev/protocol/home/governance';
import { type ServerConfigRegistry, type ServerConfigValue } from '@happier-dev/protocol/serverConfig/serverConfigEntry';

import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG } from "@/app/api/utils/apiRateLimitDefaults";
import { composeHomeConfigEnv, readHomeConfigEnvOrigin } from "@/app/home/settings/homeConfigOverlay";
import { buildStartupHomeEnv, readHomeDeploymentEnv, readRuntimeHomeBaseEnv } from "@/app/home/settings/startupHomeEnv";
import { homeAuthenticationPolicyConfigValues } from "@/app/home/settings/startupHomeSettingsRead";
export { homeAuthenticationPolicyConfigValues };
import { SERVER_CONFIG_REGISTRY } from "@/config/serverConfigRegistry";

/**
 * The Home authentication policy document as deployment configuration (plan
 * `2026-09-26-home-owner-console` §3.4, R4, AM-4, D-1).
 *
 * The document is the Home-side value of the sign-in and storage ceiling keys. Its owner is the
 * governance policy (it runs the viable-login check before a save), but its effect is the one
 * precedence rule every other Home setting has: a document value fills the matching env key only
 * where the deployment left that key unset, so an explicitly set key stays a lock, and each key's
 * registry `apply` decides whether it takes effect on the next request (`live`) or at the next
 * server start (`restart`, the storage policy). The unchanged `(env)` readers then decide both
 * directions: widening arrives as an env value, narrowing stays in
 * `applyHomePolicyToAuthMethodDecision`.
 */
export { HOME_AUTH_METHOD_ENABLE_KEYS, HOME_ANONYMOUS_SIGNUP_KEY, HOME_STORAGE_POLICY_KEY, HOME_KEYLESS_ACCOUNTS_KEY };

/**
 * Keys a method needs before any Home decision can offer it, where this Home knows them. The
 * console leads the unavailable row to where they are set ("needs its own GitHub OAuth app first"),
 * or names them when only the deployment can. Certificates start with trusting a gateway; the same
 * setup asks for the gateway's address.
 */
export const HOME_AUTH_METHOD_PREREQUISITE_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    github: Object.freeze(["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"]),
    mtls: Object.freeze([HOME_CERTIFICATE_SETTING_KEYS.trustForwardedHeaders]),
});

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function sameValues(a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => hasOwn(b, key) && a[key] === b[key]);
}

/**
 * `env` as the Home runs under `read`: the document's live values over the deployment env.
 *
 * `env` may be the request/job overlay, which already carries the stored document; the overlay is
 * rebuilt from its deployment base so a prospective document replaces the stored one instead of
 * reading as a lock. Any other env is treated as the deployment env itself.
 */
export function applyHomeAuthenticationPolicyToEnv(
    env: ServerConfigEnv,
    read: HomeAuthenticationPolicyReadV1 | undefined,
): NodeJS.ProcessEnv {
    const values = homeAuthenticationPolicyConfigValues(read);
    const origin = readHomeConfigEnvOrigin(env);
    if (origin && sameValues(origin.policyValues, values)) return env as NodeJS.ProcessEnv;
    return composeHomeConfigEnv(origin
        ? { ...origin, policyValues: values }
        : { base: env, settingsValues: {}, policyValues: values, openedSecrets: {} }) as NodeJS.ProcessEnv;
}

/**
 * The env whose explicit values are the deployment's locks: the overlay's base, and for the
 * process environment, or the copy a running server freezes from it, the snapshot taken at start
 * (before applied Home values were written into it).
 */
export function readHomeAuthenticationLockEnv(env: ServerConfigEnv): ServerConfigEnv {
    const base = readHomeConfigEnvOrigin(env)?.base ?? env;
    return base === process.env || base === readRuntimeHomeBaseEnv() ? readHomeDeploymentEnv() : base;
}

/** The deployment key that fixes `key`, or `null` when the Home decides it. */
export function readHomeAuthenticationLock(env: ServerConfigEnv, key: string): string | null {
    const entry = hasOwn(SERVER_CONFIG_REGISTRY, key) ? SERVER_CONFIG_REGISTRY[key] : undefined;
    if (!entry) return null;
    return readServerConfigRaw(readHomeAuthenticationLockEnv(env), entry) ? key : null;
}

/**
 * The widest env this Home could run under: every method, keyless Accounts and anonymous signup
 * turned on where the deployment left them unset. The console lists a method as a choice when it
 * is viable here, and as fixed or unavailable when it is not.
 */
export function homeAuthenticationCeilingEnv(env: ServerConfigEnv): NodeJS.ProcessEnv {
    const values: Record<string, ServerConfigValue> = { [HOME_ANONYMOUS_SIGNUP_KEY]: true, [HOME_KEYLESS_ACCOUNTS_KEY]: true };
    for (const key of Object.values(HOME_AUTH_METHOD_ENABLE_KEYS)) values[key] = true;
    // Not an overlay: the decision owner must treat these values as the env it was given.
    return composeHomeConfigEnv(
        { base: readHomeConfigEnvOrigin(env)?.base ?? env, settingsValues: readHomeConfigEnvOrigin(env)?.settingsValues ?? {}, policyValues: values, openedSecrets: readHomeConfigEnvOrigin(env)?.openedSecrets ?? {} },
        { register: false },
    ) as NodeJS.ProcessEnv;
}

/**
 * Project the restart values that decide sign-in (the certificate gateway and the storage policy)
 * using the startup overlay, without changing the running view. `undefined` when none is pending.
 */
export function projectHomeSignInEnvAfterRestart(
    env: ServerConfigEnv,
    authenticationPolicy: HomeAuthenticationPolicyReadV1,
    registry: ServerConfigRegistry = SERVER_CONFIG_REGISTRY,
): ServerConfigEnv | undefined {
    const origin = readHomeConfigEnvOrigin(env);
    if (!origin) return undefined;
    const deploymentEnv = readHomeAuthenticationLockEnv(env);
    const policyValues = homeAuthenticationPolicyConfigValues(authenticationPolicy);
    const keys = [API_RATE_LIMIT_GLOBAL_SERVER_CONFIG.HAPPIER_SERVER_TRUST_PROXY.key, HOME_STORAGE_POLICY_KEY]
        .filter((key) => hasOwn(registry, key) && (
            hasOwn(policyValues, key) || hasOwn(origin.settingsValues, key) || deploymentEnv[key] !== origin.base[key]
        ));
    if (keys.length === 0) return undefined;
    const startup = buildStartupHomeEnv({
        env: deploymentEnv,
        stored: { values: { ...origin.settingsValues, ...policyValues }, secrets: {} },
        registry: Object.fromEntries(keys.map((key) => [key, registry[key]!])),
        now: new Date(),
    }).env;
    const pending = Object.fromEntries(keys.filter((key) => startup[key] !== origin.base[key]).map((key) => [key, startup[key]]));
    if (Object.keys(pending).length === 0) return undefined;
    return composeHomeConfigEnv({
        ...origin, base: { ...origin.base, ...pending }, policyValues,
    }, { registry, snapshot: true });
}
