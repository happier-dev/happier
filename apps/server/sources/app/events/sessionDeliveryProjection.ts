import { projectSessionDiagnosticContentForRecipient, projectSessionNotDeliveredForRecipient } from '@/app/session/sessionTranscriptPublicationPolicy';
import type { Socket } from 'socket.io';
import { z } from 'zod/mini';
import { isSessionListPreviewMessage } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { buildSessionMessageObservationFactsV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageObservationFactsV1';
import { isSessionAllowedActionEventLocalId, SESSION_ALLOWED_ACTION_EVENT_LOCAL_ID_PREFIX, SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { classifySessionEventDelivery } from '@happier-dev/protocol/sessions/sessionEventDelivery';
import { ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { appliesDurableMessageAppends, consumesSessionLatestMessage, consumesSessionPersonalEvents, readSessionSocketConsumption } from '@/app/api/socket/sessionConsumption';
import { isVerifiedPresentPersonRequest } from '@/app/api/utils/requirePresentUser';
import { readAccountStoredContentCompatibilityForSocketData } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { projectSessionTurnWaitingCompatibility } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';
import { needsFullVisitorTranscriptMessage, projectExecutionRunUpdateForVisitor, projectSessionUpdateBodyForVisitor, readVisitorChoicesKey } from '@/app/session/access/embedVisitorFailureProjection';
import { readEmbedVisitorSender } from '@/app/session/access/sessionAccessAuthentication';
import { log } from '@/utils/logging/log';
import type { SocketRoomEventName } from './socketRoomEmitter';

// Each entry lives only as long as its delivery payload, so sockets that receive the same
// projection share one object and Socket.IO encodes it once.
const hintProjectionByDelivery = new WeakMap<object, unknown>();
const identifiedAllowedActionHintByDelivery = new WeakMap<object, unknown>();
const omittedMetadataProjectionByDelivery = new WeakMap<object, unknown>();
const deltaProjectionByDelivery = new WeakMap<object, unknown>();
const strippedAppendProjectionByDelivery = new WeakMap<object, unknown>();
const sharedMessageProjectionByDelivery = new WeakMap<object, unknown>();
const apiTokenViewerProjectionByDelivery = new WeakMap<object, unknown>();
const embedVisitorProjectionByDelivery = new WeakMap<object, unknown>();
const turnWaitingProjectionByDelivery = new WeakMap<object, unknown>();
const viewerOnlySessionUpdateByDelivery = new WeakMap<object, boolean>();

function projectOncePerDelivery(
    projections: WeakMap<object, unknown>,
    delivery: object,
    project: () => unknown,
): unknown {
    if (projections.has(delivery)) return projections.get(delivery);
    const projection = project();
    projections.set(delivery, projection);
    return projection;
}

function projectPayloadForSocket(data: Socket['data'], payload: unknown): unknown {
    if (!payload || typeof payload !== 'object') return payload;
    const compatibility = readAccountStoredContentCompatibilityForSocketData(data);
    if ((compatibility.declaration?.protocolVersion ?? 0) < ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION) {
        payload = projectOncePerDelivery(turnWaitingProjectionByDelivery, payload, () =>
            projectSessionTurnWaitingCompatibility(payload, compatibility));
    }
    if (data.authTokenKind !== 'api_token' || !payload || typeof payload !== 'object') return payload;
    const container = payload as Readonly<Record<string, unknown>>;
    if (container.type === 'execution-run-updated' && readEmbedVisitorSender(data.apiTokenPrincipal)) {
        return projectOncePerDelivery(embedVisitorProjectionByDelivery, container, () => projectExecutionRunUpdateForVisitor(container));
    }
    const body = container.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return payload;
    const update = body as Readonly<Record<string, unknown>>;
    const viewed = update.t !== 'update-session' || !('access' in update) ? container
        : projectOncePerDelivery(apiTokenViewerProjectionByDelivery, container, () => {
            const { access: _access, ...viewerBody } = update;
            return { ...container, body: viewerBody };
        }) as typeof container;
    if (!readEmbedVisitorSender(data.apiTokenPrincipal)) return viewed;
    const { grant } = data.apiTokenPrincipal;
    const byChoices = projectOncePerDelivery(embedVisitorProjectionByDelivery, viewed, () => new Map()) as Map<string, unknown>;
    const choices = readVisitorChoicesKey(grant);
    if (!byChoices.has(choices)) byChoices.set(choices,
        { ...viewed, body: projectSessionUpdateBodyForVisitor(viewed.body as Readonly<Record<string, unknown>>, grant) });
    return byChoices.get(choices);
}

/** Live transcript segments: delivered to UI consumers only through admitted live demand. */
export function isLiveTranscriptSegmentDelivery(eventName: SocketRoomEventName, payload: unknown): boolean {
    if (eventName !== 'ephemeral' || !payload || typeof payload !== 'object') return false;
    const type = (payload as Readonly<Record<string, unknown>>).type;
    return type === 'transcript-stream-segment' || type === 'transcript-stream-segment-delta';
}

/** Publisher-streamed events, decided per socket once rather than per event. */
export function classifyLiveSessionDelivery(eventName: SocketRoomEventName, payload: unknown): "segment" | "execution-run" | null {
    if (isLiveTranscriptSegmentDelivery(eventName, payload)) return "segment";
    return eventName === 'ephemeral' && !!payload && typeof payload === 'object'
        && (payload as Readonly<Record<string, unknown>>).type === 'execution-run-updated' ? "execution-run" : null;
}

function isMessageUpdateAppend(value: unknown): value is Readonly<{ content: unknown; base: Readonly<{ updatedAt: number; length: number }> }> {
    if (!value || typeof value !== 'object') return false;
    const { content, base } = value as Readonly<Record<string, unknown>>;
    if (!content || typeof content !== 'object' || !base || typeof base !== 'object') return false;
    const { updatedAt, length } = base as Readonly<Record<string, unknown>>;
    return Number.isSafeInteger(updatedAt) && Number.isSafeInteger(length) && (length as number) >= 0;
}

const VIEWER_ONLY_SESSION_UPDATE_KEYS = new Set(['t', 'id', 'sid', 'viewer', 'lastViewedSessionSeq']);

function isScopedRpcSocket(data: Socket['data']): boolean {
    return data.clientType === 'user-scoped' && data.clientPurpose === 'scoped-rpc';
}

function isNonSyncSessionScopedSocket(data: Socket['data']): boolean {
    return data.clientType === 'session-scoped' && data.clientPurpose !== 'sync';
}

function isViewerOnlySessionUpdatePayload(payload: Readonly<Record<string, unknown>>): boolean {
    const cached = viewerOnlySessionUpdateByDelivery.get(payload);
    if (cached !== undefined) return cached;
    const body = payload.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        viewerOnlySessionUpdateByDelivery.set(payload, false);
        return false;
    }
    const record = body as Readonly<Record<string, unknown>>;
    if (record.t !== 'update-session') {
        viewerOnlySessionUpdateByDelivery.set(payload, false);
        return false;
    }
    let hasViewerField = false;
    for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        if (record[key] === undefined) continue;
        if (!VIEWER_ONLY_SESSION_UPDATE_KEYS.has(key)) {
            viewerOnlySessionUpdateByDelivery.set(payload, false);
            return false;
        }
        if (key === 'viewer' || key === 'lastViewedSessionSeq') hasViewerField = true;
    }
    viewerOnlySessionUpdateByDelivery.set(payload, hasViewerField);
    return hasViewerField;
}

/**
 * Whether this socket reads this Session delivery at all. Decided before the per-socket
 * access decision, so a socket with no reader costs neither an admission nor an emit.
 */
export function socketConsumesSessionDelivery(data: Socket['data'], eventName: SocketRoomEventName, payload: unknown): boolean {
    if (!payload || typeof payload !== 'object') return true;
    const record = payload as Readonly<Record<string, unknown>>;
    if (eventName === 'update') {
        if (isNonSyncSessionScopedSocket(data) && isViewerOnlySessionUpdatePayload(record)) return false;
        return true;
    }
    if (eventName !== 'ephemeral') return true;
    // The pooled UI RPC carrier only invokes rpc-call and never consumes Session ephemerals.
    if (isScopedRpcSocket(data)) return false;
    if (isLiveTranscriptSegmentDelivery(eventName, payload)) {
        const sessionId = record.sessionId;
        if (typeof sessionId === 'string' && sessionId.length > 0) {
            const event = record.type === 'transcript-stream-segment' ? 'checkpoint' : 'delta';
            return classifySessionEventDelivery({ event, consumption: readSessionSocketConsumption(data, sessionId) }).delivery !== 'skip';
        }
    }
    const type = record.type;
    if (type === 'session-personal-event') return consumesSessionPersonalEvents(data);
    if (type === 'session-draft-updated' || type === 'session-draft-v2-updated') {
        return !isNonSyncSessionScopedSocket(data);
    }
    return true;
}

const allowedActionInvocationId = z.uuid({ version: 'v4' });

export function isAllowedActionDeliveryMessage(message: Readonly<{ messageRole?: unknown; localId?: unknown }> | undefined):
    message is { messageRole: 'event'; localId: string } {
    return message?.messageRole === 'event' && typeof message.localId === 'string'
        && isSessionAllowedActionEventLocalId(message.localId);
}

/** Project content demand using the same current Session snapshot as delivery admission. */
export function projectSessionDeliveryForSocket(
    data: Socket['data'],
    sessionId: string,
    eventName: SocketRoomEventName,
    payload: unknown,
    isSessionOwner: boolean,
    metadataLayoutVersion: number,
): unknown | null {
    if (!payload || typeof payload !== 'object') return projectPayloadForSocket(data, payload);
    let record = payload as Readonly<Record<string, unknown>>;
    if (isLiveTranscriptSegmentDelivery(eventName, payload)) {
        const event = record.type === 'transcript-stream-segment' ? 'checkpoint' : 'delta';
        return classifySessionEventDelivery({ event, consumption: readSessionSocketConsumption(data, sessionId) }).delivery === 'skip' ? null : payload;
    }
    if (eventName === 'update' && record.body && typeof record.body === 'object') {
        let body = record.body as Readonly<Record<string, unknown>>;
        if (body.t === 'update-session'
            // Recipients still consume completion and Action facts from shared metadata.
            && isSessionOwner
            && classifySessionEventDelivery({ event: body.t, consumption: readSessionSocketConsumption(data, sessionId) }).delivery === 'hint'
            && body.metadata && typeof body.metadata === 'object' && 'version' in body.metadata) {
            return projectPayloadForSocket(data, projectOncePerDelivery(omittedMetadataProjectionByDelivery, record, () => {
                const { metadata, ownerMetadata: _ownerMetadata, ...projection } = body;
                return { ...record, body: {
                    ...projection, metadataDocument: 'omitted', metadataVersion: (metadata as { version: unknown }).version,
                    metadataLayoutVersion: body.metadataLayoutVersion ?? metadataLayoutVersion,
                } };
            }));
        }
        if (body.t === 'new-message' || body.t === 'message-updated') {
            if (body.delivery !== 'full' && body.delivery !== 'hint') {
                log({ module: 'websocket', level: 'warn', sessionId }, 'Session message delivery discriminant unavailable');
                return null;
            }
            const message = body.message as SessionMessageV1 | undefined;
            if (isAllowedActionDeliveryMessage(message) && !readEmbedVisitorSender(data.apiTokenPrincipal)) {
                if (data.apiTokenPrincipal) return null;
                const invocationId = message.localId.slice(SESSION_ALLOWED_ACTION_EVENT_LOCAL_ID_PREFIX.length);
                const localId = isVerifiedPresentPersonRequest(data) && allowedActionInvocationId.safeParse(invocationId).success
                    ? message.localId : null;
                const projections = localId === null ? hintProjectionByDelivery : identifiedAllowedActionHintByDelivery;
                return projectOncePerDelivery(projections, record, () => ({
                    id: record.id, seq: record.seq, createdAt: record.createdAt,
                    body: {
                        t: body.t, sid: body.sid, id: body.id, delivery: 'hint',
                        message: {
                            id: message.id, seq: message.seq, localId, messageRole: message.messageRole,
                            createdAt: message.createdAt, updatedAt: message.updatedAt ?? message.createdAt,
                            attentionImpact: SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT,
                        },
                    },
                }));
            }
            if (!isSessionOwner && body.delivery === 'full') {
                record = projectOncePerDelivery(sharedMessageProjectionByDelivery, record, () => {
                    const message = body.message as SessionMessageV1 | undefined;
                    if (!message) return record;
                    const content = projectSessionDiagnosticContentForRecipient(message.content, false);
                    const notDelivered = projectSessionNotDeliveredForRecipient(message.notDelivered, false);
                    return content === message.content && notDelivered === message.notDelivered ? record
                        : { ...record, body: { ...body, message: { ...message, content, ...(notDelivered ? { notDelivered } : {}) } } };
                }) as typeof record;
                body = record.body as typeof body;
                payload = record;
            }
            const visitorTranscript = readEmbedVisitorSender(data.apiTokenPrincipal) && needsFullVisitorTranscriptMessage(body.message);
            const decision = classifySessionEventDelivery({ event: body.t === 'new-message' ? 'new-message' : 'message-updated', consumption: readSessionSocketConsumption(data, sessionId) });
            if (decision.delivery === 'hint' && body.delivery === 'full'
                && !(body.t === 'new-message' && consumesSessionLatestMessage(data, sessionId)
                    && isSessionListPreviewMessage(body.message as SessionMessageV1))) {
                // Protected forwarding carries the canonical producer's already-serialized full row.
                const hintSource = visitorTranscript ? projectPayloadForSocket(data, record) as typeof record : record;
                return projectOncePerDelivery(hintProjectionByDelivery, hintSource, () => {
                    const { append: _append, ...fullBody } = hintSource.body as typeof body;
                    return { ...record, body: { ...fullBody, delivery: 'hint', message: buildSessionMessageObservationFactsV1(fullBody.message as SessionMessageV1) } };
                });
            }
            const append = body.append;
            if (append !== undefined) {
                // A revision's producer append: only what changed reaches a consumer that applies
                // it against the named base; every other full-body consumer keeps the full row.
                if (!visitorTranscript && appliesDurableMessageAppends(data) && isMessageUpdateAppend(append)) {
                    return projectPayloadForSocket(data, projectOncePerDelivery(deltaProjectionByDelivery, record, () => {
                        const { append: _append, ...fullBody } = body;
                        return {
                            ...record, body: {
                                ...fullBody, delivery: 'delta', message: { ...(body.message as Record<string, unknown>), content: append.content }, base: append.base,
                            },
                        };
                    }));
                }
                return projectPayloadForSocket(data, projectOncePerDelivery(strippedAppendProjectionByDelivery, record, () => {
                    const { append: _append, ...fullBody } = body;
                    return { ...record, body: fullBody };
                }));
            }
        }
    }
    return projectPayloadForSocket(data, payload);
}
