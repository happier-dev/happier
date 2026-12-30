import { computeHasUnreadActivity } from "@happier-dev/session-core/messages";
import { summarizeSessionListReadableActivityFromMessageRecords } from '@/sync/domains/session/listing/sessionListRenderable';
import { deriveExternalSessionAttentionHasUnread } from '@/sync/domains/session/external/readExternalSessionAttention';
import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import {
    resolveLastViewedSessionSeq,
    type LastViewedSessionSeqInput,
} from '@/sync/domains/session/readCursor/resolveLastViewedSessionSeq';
import { hasUnreadActivityForSessionViewer } from '@/sync/domains/session/readState/sessionViewer';
import type { SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { resolveSessionListReadableSeq } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Metadata } from '@happier-dev/session-core/state';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { PrimaryTurnStatusV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionAddressFromLocalState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';

export type SessionReadState = 'read' | 'unread' | 'empty';

export type SessionReadStateAction =
    | { kind: 'mark-read'; visible: true; targetState: 'read' }
    | { kind: 'mark-unread'; visible: true; targetState: 'unread' }
    | { kind: 'none'; visible: false };

type SessionReadStateInput = LastViewedSessionSeqInput & Readonly<{
    id?: string;
    seq: number;
    latestTurnStatus?: PrimaryTurnStatusV1 | null;
    latestReadyEventSeq?: number | null;
    hasUnreadMessages?: unknown;
    viewer?: Readonly<Pick<SessionViewerProjectionV1, 'readState'> & Partial<Pick<SessionViewerProjectionV1, 'attention'>>>;
}>;

function resolveLegacyPendingActivityAt(metadata: unknown): number | undefined {
    if (!metadata || typeof metadata !== 'object') {
        return undefined;
    }
    const readStateV1 = (metadata as { readStateV1?: unknown }).readStateV1;
    if (!readStateV1 || typeof readStateV1 !== 'object') {
        return undefined;
    }
    const pendingActivityAt = (readStateV1 as { pendingActivityAt?: unknown }).pendingActivityAt;
    return typeof pendingActivityAt === 'number' && Number.isFinite(pendingActivityAt)
        ? pendingActivityAt
        : undefined;
}

function resolveReadableActivityForReadState(session: SessionReadStateInput) {
    const sessionId = typeof session.id === 'string' ? session.id.trim() : '';
    if (!sessionId) return undefined;

    const storageState = readRegisteredStorageState();
    const sessionMessages = storageState?.sessionMessages?.[sessionId];
    if (!sessionMessages) return undefined;
    if ((sessionMessages as { isLoaded?: unknown }).isLoaded !== true) return undefined;

    return summarizeSessionListReadableActivityFromMessageRecords(
        sessionMessages.messageIdsOldestFirst,
        sessionMessages.messagesById,
        sessionMessages.renderableAggregate,
    );
}

function readRenderableHasUnreadMessages(session: SessionReadStateInput): boolean | null {
    if (session.hasUnreadMessages === true) return true;
    if (session.hasUnreadMessages === false) return false;

    const sessionId = typeof session.id === 'string' ? session.id.trim() : '';
    if (!sessionId) return null;

    const storageState = readRegisteredStorageState();
    const address = resolveSessionAddressFromLocalState(storageState, sessionId);
    const renderable = address
        ? readSessionListRowForServerId(
            storageState?.sessionListRowsByServerId,
            address.serverId,
            address.sessionId,
        )
        : null;
    if (renderable?.hasUnreadMessages === true) return true;
    if (renderable?.hasUnreadMessages === false) return false;
    return null;
}

export function deriveSessionReadState(session: SessionReadStateInput, compactOwnerMetadata?: Metadata | null): SessionReadState {
    if (session.viewer?.readState.state === 'not_started') {
        return session.seq > 0 ? 'read' : 'empty';
    }
    const metadata = readSessionOwnerMetadataView({
        metadataLayoutVersion: session.metadataLayoutVersion,
        metadata: session.metadata as Metadata | null | undefined,
        ownerMetadataView: session.ownerMetadataView,
    });
    const attentionMetadata = compactOwnerMetadata === undefined ? metadata : compactOwnerMetadata;
    if (readExternalSessionLink(attentionMetadata)) {
        const externalSessionHasUnread = deriveExternalSessionAttentionHasUnread(attentionMetadata);
        if (externalSessionHasUnread === true) return 'unread';
        if (externalSessionHasUnread === false) return 'read';
    }

    const viewer = session.viewer;
    if ((viewer?.attention && hasUnreadActivityForSessionViewer({ readState: viewer.readState, attention: viewer.attention }))
        || (viewer === undefined && readRenderableHasUnreadMessages(session) === true)) {
        return 'unread';
    }

    const readableSeq = resolveSessionListReadableSeq(session, resolveReadableActivityForReadState(session));
    if (readableSeq <= 0) {
        return 'empty';
    }

    const hasUnread = computeHasUnreadActivity({
        sessionSeq: readableSeq,
        pendingActivityAt: 0,
        lastViewedSessionSeq: resolveLastViewedSessionSeq(session),
        lastViewedPendingActivityAt: resolveLegacyPendingActivityAt(metadata),
    });

    return hasUnread ? 'unread' : 'read';
}

/**
 * Explicit mark-read/mark-unread is admitted for any reader of the transcript,
 * tracked or not: the Home seeds the actor's own row on the explicit operation
 * (`session/personal/readState.ts#applyViewerReadCursorOperation`). Only
 * automatic advance still requires an existing frontier, so this action never
 * consults personal tracking — an untracked reader reads as `read` and is
 * offered `mark-unread`.
 */
export function resolveSessionReadStateAction(session: SessionReadStateInput, compactOwnerMetadata?: Metadata | null): SessionReadStateAction {
    const readState = deriveSessionReadState(session, compactOwnerMetadata);
    if (readState === 'empty') {
        return { kind: 'none', visible: false };
    }
    if (readState === 'unread') {
        return { kind: 'mark-read', visible: true, targetState: 'read' };
    }
    return { kind: 'mark-unread', visible: true, targetState: 'unread' };
}
