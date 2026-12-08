import { readDeclaredVendorHandoffRefusal, resolveAgentIdFromSessionMetadata, VENDOR_HANDOFF_UNSUPPORTED } from '@happier-dev/agents';

import { readMachineTargetForSession } from '@/sync/ops/sessionMachineTarget';

import { resolveSessionHandoffSourceMachineId } from './resolveSessionHandoffSourceMachineId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

type SessionLike = Readonly<{
    metadata?: Record<string, unknown> | null;
    metadataLayoutVersion?: number;
    ownerMetadataView?: Record<string, unknown> | null;
}>;

export type SessionHandoffUiAvailability =
    | Readonly<{
        available: true;
        reason: 'available';
    }>
    | Readonly<{
        available: false;
        reason:
            | 'handoff_feature_disabled'
            | typeof VENDOR_HANDOFF_UNSUPPORTED
            | 'session_ineligible';
    }>;

function normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function hasResolvableSessionHandoffSource(input: Readonly<{
    sessionId?: string | null;
    reachableMachineId?: string | null;
    sessionMetadata: Record<string, unknown> | null;
}>): boolean {
    const sessionId = normalizeNonEmptyString(input.sessionId);
    const reachableMachineId = normalizeNonEmptyString(input.reachableMachineId)
        ?? (sessionId ? readMachineTargetForSession(sessionId)?.machineId : null)
        ?? null;
    const { sessionMetadata } = input;
    if (!reachableMachineId && !sessionMetadata) {
        return false;
    }

    return resolveSessionHandoffSourceMachineId({
        reachableMachineId,
        ...(sessionMetadata ? { sessionMetadata } : {}),
    }) !== null;
}

export function resolveSessionHandoffUiAvailability(input: Readonly<{
    sessionId?: string | null;
    reachableMachineId?: string | null;
    session: SessionLike | null | undefined;
    sessionHandoffFeatureEnabled: boolean;
}>): SessionHandoffUiAvailability {
    if (input.sessionHandoffFeatureEnabled !== true) {
        return {
            available: false,
            reason: 'handoff_feature_disabled',
        };
    }

    const metadata = input.session
        ? readSessionOwnerMetadataView({
            metadataLayoutVersion: input.session.metadataLayoutVersion,
            metadata: input.session.metadata ?? null,
            ownerMetadataView: input.session.ownerMetadataView,
        })
        : null;
    const refusal = readDeclaredVendorHandoffRefusal(resolveAgentIdFromSessionMetadata(metadata));
    if (refusal) return { available: false, reason: refusal.errorCode };

    if (!hasResolvableSessionHandoffSource({
        sessionId: input.sessionId,
        reachableMachineId: input.reachableMachineId,
        sessionMetadata: metadata,
    })) {
        return {
            available: false,
            reason: 'session_ineligible',
        };
    }

    return { available: true, reason: 'available' };
}
