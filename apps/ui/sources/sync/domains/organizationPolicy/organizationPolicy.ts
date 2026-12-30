import {
    getOrganizationPolicyClientCertificateSelector,
    getOrganizationPolicyLock,
    assertOrganizationPolicyEndpointAllowed,
    resolveInstalledOrganizationPolicy,
    type OrganizationPolicyField,
    type OrganizationPolicyLoadResult,
    type OrganizationPolicyLock,
} from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { getCanonicalFeatureId, type FeatureId } from '@happier-dev/protocol/features/catalog';
import { isDevice } from 'expo-device';
import { Platform } from 'react-native';
import { homeClientCertificateNative } from '@/sync/runtime/homeClientCertificates/native';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { readWebRuntimeConfig, type HappierWebRuntimeConfig } from '@/sync/runtime/webRuntimeConfig';

const absent: OrganizationPolicyLoadResult = Object.freeze({ status: 'absent' });
let loadedConfig: HappierWebRuntimeConfig | null = null;
let loadedPolicy: OrganizationPolicyLoadResult = absent;
let loadedDeniedFeatures: ReadonlySet<FeatureId> | null = null;
let loadedFeatureLock: OrganizationPolicyLock | null = null;

let mobilePolicy: { raw: string | null; result: OrganizationPolicyLoadResult } | undefined;
let mobileRead: Promise<void> | undefined;
const mobileHomeSelectionListeners = new Set<() => void>();
const mobilePolicyListeners = new Set<() => void>();

export function subscribeToOrganizationPolicy(listener: () => void): () => void {
    mobilePolicyListeners.add(listener);
    return () => { mobilePolicyListeners.delete(listener); };
}
const mobileCertificatePolicyListeners = new Set<(previous: OrganizationPolicyLoadResult, next: OrganizationPolicyLoadResult) => void>();

/** A policy change can replace the grant even when its reference stays the same. */
export function subscribeToHomeCertificatePolicy(origin: string, listener: (referenceChanged: boolean) => void): () => void {
    function onPolicyChange(previous: OrganizationPolicyLoadResult, next: OrganizationPolicyLoadResult): void {
        const before = getOrganizationPolicyClientCertificateSelector(previous, 'home', origin);
        const after = getOrganizationPolicyClientCertificateSelector(next, 'home', origin);
        if (before || after) listener(before?.reference !== after?.reference);
    }
    mobileCertificatePolicyListeners.add(onPolicyChange);
    return () => { mobileCertificatePolicyListeners.delete(onPolicyChange); };
}

export function subscribeToMobileOrganizationHomeSelection(listener: () => void): void {
    mobileHomeSelectionListeners.add(listener);
}

function readPolicyHome(result: OrganizationPolicyLoadResult) {
    return result.status === 'loaded' ? result.policy.home : undefined;
}

function readHomeCertificateSelection(result: OrganizationPolicyLoadResult) {
    const home = readPolicyHome(result);
    const selector = home && getOrganizationPolicyClientCertificateSelector(result, 'home', home.url);
    const origin = home && selector ? resolveHomeClientCertificateOrigin(home.url) : null;
    return origin && selector ? { origin, reference: selector.reference, locked: selector.locked } : null;
}

export function subscribeToMobileHomeCertificateConnectionChange(
    listener: (origin: string, kind: 'binding_policy_changed' | 'binding_available') => void,
): () => void {
    function onPolicyChange(previous: OrganizationPolicyLoadResult, next: OrganizationPolicyLoadResult): void {
        const before = readHomeCertificateSelection(previous);
        const after = readHomeCertificateSelection(next);
        if (before && after && before.origin === after.origin) {
            if (before.locked !== after.locked) listener(after.origin, 'binding_policy_changed');
            else if (before.reference !== after.reference) listener(after.origin, 'binding_available');
            return;
        }
        if (before?.locked) listener(before.origin, 'binding_policy_changed');
        if (after) listener(after.origin, after.locked ? 'binding_policy_changed' : 'binding_available');
    }
    mobileCertificatePolicyListeners.add(onPolicyChange);
    return () => { mobileCertificatePolicyListeners.delete(onPolicyChange); };
}

function commitMobilePolicy(raw: string | null, result: OrganizationPolicyLoadResult): void {
    const previous = mobilePolicy;
    mobilePolicy = { raw, result };
    // Initial consumers already await this observation before reading a grant.
    const before = readPolicyHome(previous?.result ?? absent);
    const after = readPolicyHome(result);
    // Publish the effective selection before transport observers read it.
    if (before?.url !== after?.url || before?.locked !== after?.locked) {
        for (const listener of mobileHomeSelectionListeners) listener();
    }
    if (previous) {
        for (const listener of mobileCertificatePolicyListeners) listener(previous.result, result);
    }
    for (const listener of mobilePolicyListeners) listener();
}

/** Managed authority is resolved by Home selection and protected requests. */
export function initializeMobileOrganizationPolicy(): Promise<void> | undefined {
    if (mobileRead) return mobileRead;
    const native = homeClientCertificateNative;
    if (!native?.readManagedOrganizationPolicy || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return;
    // No iOS simulator can receive a managed app deployment, and ManagedApp never answers
    // its first configuration read there, in a Release build either.
    if (Platform.OS === 'ios' && isDevice === false) return;
    const kind = Platform.OS === 'ios' ? 'ios_managed' : 'android_managed';
    const read = native.readManagedOrganizationPolicy.bind(native);

    function refresh(): void {
        const observed: Promise<void> = Promise.resolve().then(() => read()).then(
            raw => {
                if (observed !== mobileRead) return mobileRead;
                if (mobilePolicy && mobilePolicy.raw === raw && (raw !== null || mobilePolicy.result.status === 'absent')) return;
                commitMobilePolicy(raw, resolveInstalledOrganizationPolicy({
                    file: { status: 'absent' },
                    mobileManaged: { kind, content: raw === null ? { status: 'absent' } : { status: 'present', raw } },
                }));
            },
            () => {
                if (observed !== mobileRead) return mobileRead;
                commitMobilePolicy(null, resolveInstalledOrganizationPolicy({
                    file: { status: 'absent' },
                    mobileManaged: { kind, content: {
                        status: 'invalid', error: { path: '$', code: 'managed_policy_unavailable' },
                    } },
                }));
            },
        );
        mobileRead = observed;
    }

    native.addListener('managedOrganizationPolicyChanged', refresh);
    refresh();
    return mobileRead;
}

/** Keep the observed policy value private to native grant admission. */
export function readOrganizationCertificate(
    address: string,
    scope: 'home' | 'accountService',
) {
    const policy = readOrganizationPolicy();
    const selector = getOrganizationPolicyClientCertificateSelector(policy, scope, address);
    if (selector && policy.status === 'loaded') {
        return { ...selector, policy: mobilePolicy?.raw ?? null, address: policy.policy[scope]!.url };
    }
}

function hasOrganizationPolicyInputs(config: HappierWebRuntimeConfig | null): config is HappierWebRuntimeConfig {
    return config !== null && (
        config.organizationPolicyFile !== undefined
        || config.organizationPolicyError !== undefined
        || typeof config.organizationPolicyJson === 'string'
        || config.organizationPolicyManaged !== undefined
    );
}

/** Native startup supplies immutable observations, and the renderer uses the shared policy selector. */
export function readOrganizationPolicy(): OrganizationPolicyLoadResult {
    if (mobilePolicy) return mobilePolicy.result;
    const config = readWebRuntimeConfig();
    if (!hasOrganizationPolicyInputs(config)) return absent;
    if (desktopHostKind() !== 'tauri') return absent;
    if (config === loadedConfig) return loadedPolicy;
    loadedConfig = config;
    const legacyError = config.organizationPolicyError;
    const file = config.organizationPolicyFile ?? (legacyError
        ? { status: 'invalid' as const, error: { path: legacyError.path, code:
            legacyError.code === 'organization_policy_unreadable' ? 'file_unreadable'
                : legacyError.code === 'organization_policy_invalid_utf8' ? 'invalid_utf8' : legacyError.code } }
        : typeof config.organizationPolicyJson === 'string'
            ? { status: 'present' as const, raw: config.organizationPolicyJson }
            : { status: 'absent' as const });
    loadedPolicy = resolveInstalledOrganizationPolicy({ file, macosManaged: config.organizationPolicyManaged });
    if (loadedPolicy.status === 'loaded') {
        const deny = loadedPolicy.policy.features?.deny;
        loadedDeniedFeatures = deny && deny.length > 0 ? new Set(deny.map(getCanonicalFeatureId)) : null;
        loadedFeatureLock = loadedDeniedFeatures
            ? Object.freeze({
                organization: loadedPolicy.policy.organization,
                ...(loadedPolicy.policy.supportUrl ? { supportUrl: loadedPolicy.policy.supportUrl } : {}),
            })
            : null;
    } else {
        loadedDeniedFeatures = null;
        loadedFeatureLock = null;
    }
    return loadedPolicy;
}

export function getOrganizationPolicyFieldLock(field: OrganizationPolicyField): OrganizationPolicyLock | null {
    return getOrganizationPolicyLock(readOrganizationPolicy(), field);
}

/** The organization that turned a feature off, so Settings can show it as managed rather than missing. */
export function getOrganizationPolicyFeatureDenial(featureId: FeatureId): OrganizationPolicyLock | null {
    const canonicalFeatureId = getCanonicalFeatureId(featureId);
    const result = readOrganizationPolicy();
    if (result.status !== 'loaded') return null;
    if (result === loadedPolicy) {
        return loadedDeniedFeatures?.has(canonicalFeatureId) ? loadedFeatureLock : null;
    }
    if (!result.policy.features?.deny.some(denied => getCanonicalFeatureId(denied) === canonicalFeatureId)) return null;
    return { organization: result.policy.organization, ...(result.policy.supportUrl ? { supportUrl: result.policy.supportUrl } : {}) };
}

/** Home adoption and focus share this admission; the configured locked Home remains usable. */
export function assertOrganizationHomeSelectionAllowed(serverUrl: string): void {
    assertOrganizationPolicyEndpointAllowed(readOrganizationPolicy(), 'home', serverUrl);
}
