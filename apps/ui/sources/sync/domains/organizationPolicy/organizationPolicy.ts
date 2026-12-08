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

/** Native startup supplies immutable observations, and the renderer uses the shared policy selector. */
export function readOrganizationPolicy(): OrganizationPolicyLoadResult {
    if (desktopHostKind() !== 'tauri') return absent;
    const config = readWebRuntimeConfig();
    if (config === loadedConfig) return loadedPolicy;
    loadedConfig = config;
    const legacyError = config?.organizationPolicyError;
    const file = config?.organizationPolicyFile ?? (legacyError
        ? { status: 'invalid' as const, error: { path: legacyError.path, code:
            legacyError.code === 'organization_policy_unreadable' ? 'file_unreadable'
                : legacyError.code === 'organization_policy_invalid_utf8' ? 'invalid_utf8' : legacyError.code } }
        : typeof config?.organizationPolicyJson === 'string'
            ? { status: 'present' as const, raw: config.organizationPolicyJson }
            : { status: 'absent' as const });
    loadedPolicy = resolveInstalledOrganizationPolicy({ file, macosManaged: config?.organizationPolicyManaged });
    return loadedPolicy;
}

export function getOrganizationPolicyFieldLock(field: OrganizationPolicyField): OrganizationPolicyLock | null {
    return getOrganizationPolicyLock(readOrganizationPolicy(), field);
}

/** The organization that turned a feature off, so Settings can show it as managed rather than missing. */
export function getOrganizationPolicyFeatureDenial(featureId: string): OrganizationPolicyLock | null {
    const result = readOrganizationPolicy();
    if (result.status !== 'loaded' || !result.policy.features?.deny.some((denied) => denied === featureId)) return null;
    return { organization: result.policy.organization, ...(result.policy.supportUrl ? { supportUrl: result.policy.supportUrl } : {}) };
}

/** Home adoption and focus share this admission; the configured locked Home remains usable. */
export function assertOrganizationHomeSelectionAllowed(serverUrl: string): void {
    assertOrganizationPolicyEndpointAllowed(readOrganizationPolicy(), 'home', serverUrl);
}
