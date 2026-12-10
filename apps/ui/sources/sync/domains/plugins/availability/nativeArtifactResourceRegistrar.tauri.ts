import { withActionFailureCauseDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';

import type {
    PluginNativeArtifactResourceProfileIsolationCapability,
    PluginNativeArtifactResourceRegistrar,
    PluginNativeArtifactResourceRegistrationResult,
} from './nativeArtifactResource';

export type TauriHostedArtifactCommandInvoke = <T>(
    command: string,
    args?: Record<string, unknown> | Uint8Array,
) => Promise<T>;

const sharedTextEncoder = new TextEncoder();
const sharedTextDecoder = new TextDecoder();

export type CurrentLoadRegistrationFramePayload = Readonly<{
    token: string;
    storagePartitionId: string;
    storage: Readonly<{
        kind: 'currentLoad';
        resources: readonly Readonly<{
            resourceId: string;
            digest: string;
            byteSize: number;
            bytes: Uint8Array;
        }>[];
    }>;
    policyTable: unknown;
}>;

/**
 * Encodes current-load artifact registration as `[u32 LE head_len][UTF-8 JSON head][raw resource bytes...]`,
 * matching `artifactByteCache.tauri.ts` and eliminating Base64 (+33%) and JSON string overhead.
 */
export function encodeCurrentLoadRegistrationFrame(
    registration: CurrentLoadRegistrationFramePayload,
): Uint8Array {
    const headBytes = sharedTextEncoder.encode(JSON.stringify({
        token: registration.token,
        storagePartitionId: registration.storagePartitionId,
        storage: {
            kind: 'currentLoad',
            resources: registration.storage.resources.map((resource) => ({
                resourceId: resource.resourceId,
                digest: resource.digest,
                byteSize: resource.byteSize,
            })),
        },
        policyTable: registration.policyTable,
    }));
    let totalBody = 0;
    for (const resource of registration.storage.resources) {
        totalBody += resource.bytes.byteLength;
    }
    const frame = new Uint8Array(4 + headBytes.byteLength + totalBody);
    new DataView(frame.buffer, frame.byteOffset, frame.byteLength).setUint32(0, headBytes.byteLength, true);
    frame.set(headBytes, 4);
    let offset = 4 + headBytes.byteLength;
    for (const resource of registration.storage.resources) {
        frame.set(resource.bytes, offset);
        offset += resource.bytes.byteLength;
    }
    return frame;
}

export function decodeCurrentLoadRegistrationFrame(frame: Uint8Array): CurrentLoadRegistrationFramePayload {
    const headLen = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0, true);
    const bodyStart = 4 + headLen;
    const head = JSON.parse(sharedTextDecoder.decode(frame.subarray(4, bodyStart))) as {
        token: string;
        storagePartitionId: string;
        storage: {
            kind: 'currentLoad';
            resources: readonly { resourceId: string; digest: string; byteSize: number }[];
        };
        policyTable: unknown;
    };
    let offset = bodyStart;
    const resources = head.storage.resources.map((resource) => {
        const bytes = frame.subarray(offset, offset + resource.byteSize);
        offset += resource.byteSize;
        return {
            resourceId: resource.resourceId,
            digest: resource.digest,
            byteSize: resource.byteSize,
            bytes,
        };
    });
    return {
        token: head.token,
        storagePartitionId: head.storagePartitionId,
        storage: {
            kind: 'currentLoad',
            resources,
        },
        policyTable: head.policyTable,
    };
}

const registered = Object.freeze({ kind: 'registered' as const });
const registrationFailed = Object.freeze({
    kind: 'unavailable' as const,
    code: 'native_artifact_resource_registration_failed' as const,
});

function windowsWryArtifactFrameOrigin(storagePartitionId: string): string {
    // Wry's Windows custom-protocol transport maps
    // `happier-hosted-artifact://<partition>` to this HTTPS origin when the
    // restricted child enables `with_https_scheme(true)`.
    return `https://happier-hosted-artifact.${storagePartitionId}`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactlyKeys(value: Readonly<Record<string, unknown>>, expected: readonly string[]): boolean {
    const actual = Object.keys(value);
    return actual.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function isProfileIsolationCapability(value: unknown): value is PluginNativeArtifactResourceProfileIsolationCapability {
    return value === 'MULTI_PROFILE'
        || value === 'DOCUMENT_START_SCRIPT'
        || value === 'WEB_MESSAGE_LISTENER';
}

function readRegistrationResult(
    value: unknown,
    storagePartitionId: string,
): PluginNativeArtifactResourceRegistrationResult {
    if (!isRecord(value)) return registrationFailed;
    if (value.kind === 'registered' && hasExactlyKeys(value, ['kind'])) return registered;
    if (
        value.kind === 'registered'
        && typeof value.frameOrigin === 'string'
        && value.frameOrigin === windowsWryArtifactFrameOrigin(storagePartitionId)
        && hasExactlyKeys(value, ['kind', 'frameOrigin'])
    ) {
        return Object.freeze({
            kind: 'registered' as const,
            frameOrigin: value.frameOrigin,
        });
    }
    if (
        value.kind === 'unavailable'
        && value.code === 'hosted_web_profile_isolation_unavailable'
        && value.capability !== undefined
        && hasExactlyKeys(value, ['kind', 'code', 'capability'])
        && isProfileIsolationCapability(value.capability)
    ) {
        return Object.freeze({
            kind: 'unavailable' as const,
            code: 'hosted_web_profile_isolation_unavailable' as const,
            capability: value.capability,
        });
    }
    return registrationFailed;
}

/**
 * The desktop transport is intentionally a narrow Tauri-command adapter, not
 * an Artifact/currentness owner. Registration first loads the official Tauri
 * API module, so `unregister` can dispatch its native tombstone without
 * reaching for an ambient guest global and settle the acknowledgement the
 * canonical registry now waits for. The registry still makes the token
 * unavailable to JS immediately on revocation; this command's settled result
 * only decides when the canonical registry drops its bookkeeping, and a
 * resolved false or rejected command re-enters its existing
 * diagnostics/retry owner instead of being swallowed.
 */
export function createTauriPluginNativeArtifactResourceRegistrar(input: Readonly<{
    invoke?: TauriHostedArtifactCommandInvoke;
}> = {}): PluginNativeArtifactResourceRegistrar {
    let invoke = input.invoke;
    let loadingInvoke: Promise<TauriHostedArtifactCommandInvoke> | null = null;

    const resolveInvoke = async (): Promise<TauriHostedArtifactCommandInvoke> => {
        if (invoke) return invoke;
        loadingInvoke ??= import('@tauri-apps/api/core')
            .then((module) => module.invoke)
            .catch((error) => {
                loadingInvoke = null;
                throw error;
            });
        invoke = await loadingInvoke;
        return invoke;
    };

    return Object.freeze({
        register: async (registration) => {
            let dispatch: TauriHostedArtifactCommandInvoke;
            try {
                dispatch = await resolveInvoke();
            } catch (error) {
                return Object.freeze(withActionFailureCauseDiagnostic(registrationFailed, error, 'plugin_availability.native_module_load'));
            }
            try {
                const wirePayload = registration.storage.kind === 'currentLoad'
                    ? encodeCurrentLoadRegistrationFrame({
                        token: registration.token,
                        storagePartitionId: registration.storagePartitionId,
                        storage: registration.storage,
                        policyTable: registration.policyTable,
                    })
                    : {
                        input: {
                            token: registration.token,
                            storagePartitionId: registration.storagePartitionId,
                            storage: registration.storage,
                            policyTable: registration.policyTable,
                        },
                    };
                return readRegistrationResult(await dispatch(
                    'desktop_hosted_artifact_register',
                    wirePayload,
                ), registration.storagePartitionId);
            } catch (error) {
                return Object.freeze(withActionFailureCauseDiagnostic(registrationFailed, error, 'plugin_availability.native_register'));
            }
        },
        unregister: (token) => {
            const dispatch = invoke;
            if (!dispatch) return false;
            // The command result is the acknowledgement the canonical registry
            // keeps its registration indexed for; it is deliberately not
            // swallowed here. Account/currentness retirement still does not
            // await it (REQ14): revocation is synchronous, only the
            // bookkeeping drop follows the settled native fact.
            return dispatch('desktop_hosted_artifact_unregister', { token })
                .then((acknowledged) => acknowledged === true)
                .catch(() => false);
        },
    });
}
