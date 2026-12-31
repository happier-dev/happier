import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import type { SideChatCurrentUiRouteV1 } from '@happier-dev/protocol/actions/clientDispatchV1';

import { apiSocket } from '@/sync/api/session/apiSocket';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** A socket reconnect deliberately gets a new renderer address. */
export function readSideChatRendererId(): string | null {
    return apiSocket.getSocketId() || null;
}

export function subscribeSideChatRendererId(listener: (rendererId: string | null) => void): () => void {
    let lastId = readSideChatRendererId();
    const update = () => {
        const nextId = readSideChatRendererId();
        if (nextId === lastId) return;
        lastId = nextId;
        listener(nextId);
    };
    const stopStatus = apiSocket.onStatusChange(update);
    // A replacement transport can connect while the Account socket is already online.
    const stopReconnect = apiSocket.onReconnected(update);
    return () => {
        stopStatus();
        stopReconnect();
    };
}

export type SideChatRouteClaimResult =
    | Readonly<{ status: 'applied' }>
    | Readonly<{ status: 'unavailable'; reason: string }>;

export function readClaimedSideChatRenderer(session: Parameters<typeof readSessionOwnerMetadataView>[0] | null | undefined) {
    const ownerMetadata = session && readSessionOwnerMetadataView(session);
    return ownerMetadata ? ownerMetadata.sideChatUiRouteV1?.rendererId ?? null : undefined;
}

export function readSideChatRendererBinding(
    claimedBy: string | null | undefined, rendererId: string | null,
): SideChatRouteClaimResult | undefined {
    if (claimedBy === undefined) return undefined;
    return rendererId && claimedBy === rendererId
        ? { status: 'applied' }
        : { status: 'unavailable', reason: 'route_claim_refused' };
}

export const SIDE_CHAT_RECORD_MISMATCH = 'side_chat_record_mismatch';

/** An explicit reclaim may replace a different renderer's existing Session binding. */
export async function claimSideChatCurrentUiRoute(input: ServerAccountScope & Readonly<{
    sessionId: string;
    recordPin?: SideChatCurrentUiRouteV1['recordPin'];
    preserveExistingRecordPin?: boolean;
    reclaim?: boolean;
    reconnectFromRenderers?: ReadonlySet<string>;
    isCallerCurrent?: () => boolean;
}>): Promise<SideChatRouteClaimResult> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    const rendererId = readSideChatRendererId();
    const { reconnectFromRenderers } = input;
    const replacingRenderer = input.reclaim === true || reconnectFromRenderers !== undefined;
    if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, input) || (replacingRenderer && !rendererId)) {
        return { status: 'unavailable', reason: 'route_claim_unavailable' };
    }
    const { sync } = await import('@/sync/sync');
    const isCurrent = () => lifetime.isCurrent() && readSideChatRendererId() === rendererId && (input.isCallerCurrent?.() ?? true);
    let result: SideChatRouteClaimResult = { status: 'unavailable', reason: 'route_claim_unavailable' };
    try {
        await sync.patchSessionMetadataWithRetry(input.sessionId, metadata => {
            const previous = metadata.sideChatUiRouteV1;
            const savedPin = previous?.recordPin;
            if (input.preserveExistingRecordPin && savedPin && input.recordPin
                && (savedPin.kind !== input.recordPin.kind || savedPin.id !== input.recordPin.id)) {
                result = { status: 'unavailable', reason: SIDE_CHAT_RECORD_MISMATCH };
                return metadata;
            }
            if (previous?.rendererId !== rendererId && (
                reconnectFromRenderers !== undefined ? (!previous?.rendererId || !reconnectFromRenderers.has(previous.rendererId)) : previous && !replacingRenderer
            )) {
                result = { status: 'unavailable', reason: 'route_claim_refused' };
                return metadata;
            }
            result = { status: 'applied' };
            const recordPin = replacingRenderer ? savedPin : input.recordPin ?? savedPin;
            if (previous?.rendererId === rendererId && previous.recordPin?.kind === recordPin?.kind
                && previous.recordPin?.id === recordPin?.id) return metadata;
            return { ...metadata, sideChatUiRouteV1: { rendererId, ...(recordPin ? { recordPin } : {}) } };
        }, { accountLifetime: { scope: lifetime.scope, isCurrent } });
        return result;
    } catch (error) {
        return { status: 'unavailable', reason: readActionErrorCodeV1(error) ?? 'route_claim_unavailable' };
    }
}
