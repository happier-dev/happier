import { isMessageStructuredPresentationV1Candidate } from '@happier-dev/protocol/sessions/messages/messageStructuredPresentationV1';
import { resolveSessionStoredContentEnvelope, type OpenSessionStoredContentResult } from '@happier-dev/sync-client/content/sessionStoredContent';
import { resolveStoredContentKindForSessionEncryptionMode, type SessionEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import type { SessionMessagePageRowV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { readStoredSessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';


import type { DecryptedMessage } from '@/sync/domains/state/storageTypes';
import type { SessionEncryption } from '@/sync/encryption/sessionEncryption';
import { parseAdmittedRawRecord, type AdmittedRawRecord, type RawRecord } from "@happier-dev/session-core/raw";

type StoredSessionEncryptedContent = Readonly<{
    t: 'encrypted';
    c: string;
}>;

type StoredSessionPlainContent = Readonly<{
    t: 'plain';
    v: unknown;
}>;

function isStoredSessionEncryptedContent(value: unknown): value is StoredSessionEncryptedContent {
    return Boolean(
        value
        && typeof value === 'object'
        && (value as StoredSessionEncryptedContent).t === 'encrypted'
        && typeof (value as StoredSessionEncryptedContent).c === 'string',
    );
}

function isStoredSessionPlainContent(value: unknown): value is StoredSessionPlainContent {
    return Boolean(
        value
        && typeof value === 'object'
        && (value as StoredSessionPlainContent).t === 'plain'
        && 'v' in (value as StoredSessionPlainContent),
    );
}

function parseAdmittedRawRecordCandidate(candidate: unknown): AdmittedRawRecord | null {
    // The reserved structured-presentation discriminator is Message-owned in
    // Protocol; the transport reader consumes it rather than re-deriving it,
    // so a change to the persisted profile reservation cannot diverge here.
    if (isMessageStructuredPresentationV1Candidate(candidate)) {
        return null;
    }

    return parseAdmittedRawRecord(candidate);
}

function decodeStoredContentInput(content: unknown): unknown {
    if (typeof content !== 'string') return content;
    try {
        return JSON.parse(content);
    } catch {
        return content;
    }
}

/** Synchronous raw-record admission returning the owner-minted admitted handle for single-pass normalization. */
export function readStoredSessionAdmittedRawRecordSync(content: unknown): AdmittedRawRecord | null {
    const decodedContent = decodeStoredContentInput(content);
    const candidate = isStoredSessionPlainContent(decodedContent)
        ? decodedContent.v
        : decodedContent;
    return parseAdmittedRawRecordCandidate(candidate);
}

/** Synchronous raw-record admission for already-decrypted or plain stored message payloads. */
export function readStoredSessionRawRecordSync(content: unknown): RawRecord | null {
    return readStoredSessionAdmittedRawRecordSync(content)?.record ?? null;
}

export async function readStoredSessionRawRecord(params: Readonly<{
    content: unknown;
    decryptEncrypted?: (ciphertext: string) => Promise<unknown> | unknown;
}>): Promise<RawRecord | null> {
    const { content, decryptEncrypted } = params;
    if (!decryptEncrypted) {
        return readStoredSessionRawRecordSync(content);
    }

    const decodedContent = decodeStoredContentInput(content);
    const rawContent = isStoredSessionPlainContent(decodedContent)
        ? decodedContent.v
        : isStoredSessionEncryptedContent(decodedContent)
            ? await decryptEncrypted(decodedContent.c)
            : null;

    return parseAdmittedRawRecordCandidate(rawContent ?? decodedContent)?.record ?? null;
}

/**
 * Opens the rows of one Session a person or Agent asked for by name, together: a Session from before a new recovery key
 * may need the Account's key history, and one page is one history read.
 */
export async function openNamedSessionMessages(
    context: Readonly<{ mode: 'plain' } | { mode: 'e2ee'; encryption: Pick<SessionEncryption, 'decryptMessages'> | null }>,
    messages: readonly SessionMessagePageRowV1[],
    signal?: AbortSignal,
): Promise<OpenSessionStoredContentResult[]> {
    const envelopes = messages.map(message => resolveSessionStoredContentEnvelope(context, message.content));
    const encryption = context.mode === 'e2ee' ? context.encryption : null;
    const opened = encryption && envelopes.some(envelope => envelope.status === 'ready')
        ? await encryption.decryptMessages([...messages], { historicalSessionDemand: true, signal }) : [];
    return envelopes.map((envelope, index) => {
        if (envelope.status !== 'ready') return envelope;
        if (envelope.content.t === 'plain') return { status: 'ready', value: envelope.content.v };
        if (!encryption) return { status: 'locked' };
        const value: unknown = opened[index]?.content;
        return value === null || value === undefined ? { status: 'corrupt_or_unopenable' } : { status: 'ready', value };
    });
}

export async function readStoredSessionMessage<Row extends SessionMessagePageRowV1>(params: Readonly<{
    message: Row | null | undefined;
    sessionEncryptionMode: SessionEncryptionMode;
    decryptMessage?: (message: Row) => Promise<DecryptedMessage | null>;
}>): Promise<DecryptedMessage | null> {
    const message = params.message;
    if (!message) {
        return null;
    }
    // This is the typed wire boundary, so consume Protocol's mode decision
    // without reparsing each socket event or inferring mode from key presence.
    if (message.content?.t !== resolveStoredContentKindForSessionEncryptionMode(params.sessionEncryptionMode)) {
        return null;
    }

    if (isStoredSessionPlainContent(message.content)) {
        const admittedRawRecord = readStoredSessionAdmittedRawRecordSync(message.content);
        const content = admittedRawRecord?.record ?? null;
        const resolution = readStoredSessionMessageDeliveryResolutionV1(message.deliveryResolution);
        const acceptedDelivery = resolution?.kind === 'provider_accepted' && resolution.content.t === 'plain'
            ? resolution.content.v : undefined;
        return {
            id: message.id,
            seq: message.seq,
            localId: message.localId ?? null,
            messageRole: message.messageRole ?? null,
            content,
            ...(admittedRawRecord ? { admittedRawRecord } : {}),
            createdAt: message.createdAt,
            ...(content !== null && acceptedDelivery ? { acceptedDelivery } : {}),
        };
    }

    if (!params.decryptMessage) {
        return null;
    }

    const decrypted = await params.decryptMessage(message);
    if (!decrypted) {
        return null;
    }

    const admittedRawRecord = readStoredSessionAdmittedRawRecordSync(decrypted.content);
    return {
        ...decrypted,
        content: admittedRawRecord?.record ?? null,
        ...(admittedRawRecord ? { admittedRawRecord } : { admittedRawRecord: undefined }),
        messageRole: decrypted.messageRole ?? message.messageRole ?? null,
    };
}
