import { PENDING_INPUT_PROTOCOL_VERSION_V1, PENDING_INPUT_PROTOCOL_VERSION_V3, PENDING_INPUT_PROTOCOL_VERSION_V4, PENDING_INPUT_PROTOCOL_VERSION_V5, PENDING_INPUT_PROTOCOL_VERSION_V6 } from '@happier-dev/protocol/clientCompatibility/primitives';

import type { ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { isReleasedServerV021CompatibilitySnapshot } from '@/sync/api/capabilities/releasedServerV021Compatibility';

export type PendingInputServerWireMode =
    | 'pending_input_v1'
    | 'pending_input_v3'
    | 'pending_input_v4'
    | 'pending_input_v5'
    | 'released_server_v0_2_1'
    | 'indeterminate';

export function shouldSchedulePendingOutboxTransportRetry(mode: PendingInputServerWireMode): boolean {
    return mode !== 'indeterminate';
}

export function supportsPendingNativeAnswers(snapshot: ServerFeaturesSnapshot): boolean {
    return snapshot.status === 'ready'
        && (snapshot.features.capabilities.session.pendingInput?.protocolVersion ?? 0) >= PENDING_INPUT_PROTOCOL_VERSION_V6;
}

// Compatibility seam provenance: immutable server-v0.2.1 commit 4913c1e.
// UI owns only this server/account HTTP enqueue-shape choice; it is not CLI Runtime or provider authority.
// Remove the released serializer when server-v0.2.1 leaves the supported compatibility window.
export function resolvePendingInputServerWireMode(
    snapshot: ServerFeaturesSnapshot | Readonly<{ status: 'loading' }>,
): PendingInputServerWireMode {
    if (snapshot.status !== 'ready') return 'indeterminate';
    const pendingInputVersion =
        snapshot.features.capabilities.session.pendingInput?.protocolVersion;
    if (pendingInputVersion !== undefined && pendingInputVersion >= PENDING_INPUT_PROTOCOL_VERSION_V5) {
        return 'pending_input_v5';
    }
    if (pendingInputVersion !== undefined && pendingInputVersion >= PENDING_INPUT_PROTOCOL_VERSION_V4) {
        return 'pending_input_v4';
    }
    if (pendingInputVersion !== undefined && pendingInputVersion >= PENDING_INPUT_PROTOCOL_VERSION_V3) {
        return 'pending_input_v3';
    }
    if (
        pendingInputVersion !== undefined
        && pendingInputVersion >= PENDING_INPUT_PROTOCOL_VERSION_V1
    ) {
        return 'pending_input_v1';
    }
    if (isReleasedServerV021CompatibilitySnapshot(snapshot)) {
        return 'released_server_v0_2_1';
    }
    return 'indeterminate';
}
