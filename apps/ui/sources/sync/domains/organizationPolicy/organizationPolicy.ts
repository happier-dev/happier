import {
    getOrganizationPolicyLock,
    assertOrganizationPolicyEndpointAllowed,
    resolveInstalledOrganizationPolicy,
    type OrganizationPolicyField,
    type OrganizationPolicyLoadResult,
    type OrganizationPolicyLock,
} from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { readWebRuntimeConfig, type HappierWebRuntimeConfig } from '@/sync/runtime/webRuntimeConfig';

const absent: OrganizationPolicyLoadResult = Object.freeze({ status: 'absent' });
let loadedConfig: HappierWebRuntimeConfig | null = null;
let loadedPolicy: OrganizationPolicyLoadResult = absent;
let loadedDeniedFeatures: ReadonlySet<string> | null = null;
let loadedFeatureLock: OrganizationPolicyLock | null = null;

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
        loadedDeniedFeatures = deny && deny.length > 0 ? new Set(deny) : null;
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
export function getOrganizationPolicyFeatureDenial(featureId: string): OrganizationPolicyLock | null {
    const result = readOrganizationPolicy();
    if (result.status !== 'loaded') return null;
    if (result === loadedPolicy) {
        return loadedDeniedFeatures?.has(featureId) ? loadedFeatureLock : null;
    }
    if (!result.policy.features?.deny.some((denied) => denied === featureId)) return null;
    return { organization: result.policy.organization, ...(result.policy.supportUrl ? { supportUrl: result.policy.supportUrl } : {}) };
}

/** Home adoption and focus share this admission; the configured locked Home remains usable. */
export function assertOrganizationHomeSelectionAllowed(serverUrl: string): void {
    assertOrganizationPolicyEndpointAllowed(readOrganizationPolicy(), 'home', serverUrl);
}
