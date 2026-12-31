import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { ParticipantExecutionRunRecipientRoutingIdentityV1Schema } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { SessionExecutionRunPendingEnqueueRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { z } from 'zod/mini';
import { optional } from 'zod/mini';
import { Platform } from 'react-native';
import {
    assertValidPendingMessageId,
    isValidPendingMessageId,
} from '@/sync/domains/pending/pendingMessageId';

import { getPersistenceStorage } from './persistenceStorage';
import { scopedSessionLocalStateKey } from './sessionLocalStateKeys';
import { readBrowserRecord, updateBrowserRecord, updateBrowserRecords } from './browserRecordStorage';

const PendingEnqueueRequestEnvelopeSchema = z.strictObject({
    v: z.literal(1),
    body: z.string(),
    wakeProofPending: optional(z.literal(true)),
    recipient: optional(ParticipantExecutionRunRecipientRoutingIdentityV1Schema),
});
export type PersistedPendingEnqueueRequestV1 = Readonly<z.infer<typeof PendingEnqueueRequestEnvelopeSchema>>;
const StoredPendingEnqueueRequestEnvelopeSchema = createStoredReadSchema(PendingEnqueueRequestEnvelopeSchema);

export type PendingOutboxQuarantineReason =
    | 'unsupported_persisted_operation'
    | 'invalid_persisted_local_id'
    | 'invalid_persisted_envelope';

export type PersistedPendingOutboxMessage = Readonly<{
    sessionId: string;
    localId: string;
    createdAt: number;
    text: string;
    displayText?: string;
    reviewApplyRetrySelection?: string;
    retainForRetry?: true;
    rawRecord: unknown;
    operation: 'enqueue' | 'cancel' | 'quarantined';
    withdrawAtHome?: true;
    quarantineReason?: PendingOutboxQuarantineReason;
    request: PersistedPendingEnqueueRequestV1;
}>;

function pendingOutboxKey(scope: ServerAccountScope): string {
    return scopedSessionLocalStateKey('session-pending-outbox-v1', scope);
}

function isValidPendingEnqueueBody(body: string, localId: string, wakeProofPending?: true): boolean {
    try {
        const parsed = JSON.parse(body) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        const record = parsed as Record<string, unknown>;
        // Execution-run routing belongs to its strict recipient envelope, not main input.
        if ('recipient' in record || 'targetExecutionRunId' in record || 'v' in record) return false;
        if ('targetMachineId' in record
            && (typeof record.targetMachineId !== 'string' || record.targetMachineId.trim().length === 0)) return false;
        if (record.localId !== localId || record.messageRole !== 'user') return false;
        const hasCiphertextField = Object.prototype.hasOwnProperty.call(record, 'ciphertext');
        const hasContentField = Object.prototype.hasOwnProperty.call(record, 'content');
        const hasCiphertext = typeof record.ciphertext === 'string' && record.ciphertext.length > 0;
        const content = record.content;
        const hasPlainContent = Boolean(content)
            && typeof content === 'object'
            && !Array.isArray(content)
            && (content as Record<string, unknown>).t === 'plain'
            && Object.prototype.hasOwnProperty.call(content, 'v');
        return (hasCiphertext && !hasContentField && !wakeProofPending) || (hasPlainContent && !hasCiphertextField);
    } catch {
        return false;
    }
}

function parsePendingEnqueueRequest(value: unknown, localId: string, stored = false): PersistedPendingEnqueueRequestV1 | null {
    const envelope = (stored ? StoredPendingEnqueueRequestEnvelopeSchema : PendingEnqueueRequestEnvelopeSchema).safeParse(value);
    if (!envelope.success) return null;
    const input = envelope.data;
    if (input.recipient === undefined) {
        if (Object.prototype.hasOwnProperty.call(input, 'recipient')) return null;
        return isValidPendingEnqueueBody(input.body, localId, input.wakeProofPending)
            ? { v: 1, body: input.body, ...(input.wakeProofPending ? { wakeProofPending: true } : {}) }
            : null;
    }
    if (input.wakeProofPending) return null;
    try {
        const rawBody: unknown = JSON.parse(input.body);
        const body = (stored ? createStoredReadSchema(SessionExecutionRunPendingEnqueueRequestV1Schema)
            : SessionExecutionRunPendingEnqueueRequestV1Schema).safeParse(rawBody);
        if (!body.success || body.data.localId !== localId || body.data.messageRole !== 'user') return null;
        return { v: 1, body: stored && !pluginJsonValuesEqual(rawBody, body.data)
            ? JSON.stringify(body.data) : input.body, recipient: input.recipient };
    } catch {
        return null;
    }
}

function parseRow(sessionId: string, value: unknown): PersistedPendingOutboxMessage | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const input = value as Record<string, unknown>;
    const localId = readPendingLocalId(input.localId);
    const createdAt = typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
        ? input.createdAt
        : 0;
    const text = typeof input.text === 'string' ? input.text : '';
    if (localId === null) return null;
    const requestInput = input.request;
    const request = requestInput && typeof requestInput === 'object' && !Array.isArray(requestInput)
        ? requestInput as Record<string, unknown>
        : null;
    const requestBody = typeof request?.body === 'string' ? request.body : '';
    const validatedRequest = parsePendingEnqueueRequest(request, localId, true);
    const quarantinedRecipient = createStoredReadSchema(ParticipantExecutionRunRecipientRoutingIdentityV1Schema).safeParse(request?.recipient);
    const requestEnvelopeValid = validatedRequest !== null;
    const persistedQuarantineReason = input.quarantineReason === 'unsupported_persisted_operation'
        || input.quarantineReason === 'invalid_persisted_local_id'
        || input.quarantineReason === 'invalid_persisted_envelope'
        ? input.quarantineReason
        : null;
    const quarantineReason: PendingOutboxQuarantineReason | null = !isValidPendingMessageId(localId)
        ? 'invalid_persisted_local_id'
        : !requestEnvelopeValid
            ? 'invalid_persisted_envelope'
            : input.operation === 'quarantined'
                ? persistedQuarantineReason ?? 'unsupported_persisted_operation'
                : input.operation !== undefined && input.operation !== 'enqueue' && input.operation !== 'cancel'
                    ? 'unsupported_persisted_operation'
                    : null;
    return {
        sessionId,
        localId,
        createdAt,
        text,
        ...(typeof input.displayText === 'string' ? { displayText: input.displayText } : {}),
        ...(typeof input.reviewApplyRetrySelection === 'string' ? { reviewApplyRetrySelection: input.reviewApplyRetrySelection } : {}),
        ...(input.retainForRetry === true ? { retainForRetry: true } : {}),
        ...(input.operation === 'cancel' && input.withdrawAtHome === true ? { withdrawAtHome: true } : {}),
        rawRecord: input.rawRecord,
        operation: quarantineReason ? 'quarantined' : input.operation === 'cancel' ? 'cancel' : 'enqueue',
        ...(quarantineReason ? { quarantineReason } : {}),
        request: validatedRequest ?? {
            v: 1, body: requestBody,
            ...(quarantinedRecipient.success ? { recipient: quarantinedRecipient.data } : {}),
        },
    };
}

function parsePendingOutbox(raw: string | undefined, strict = false): Record<string, PersistedPendingOutboxMessage[]> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid pending outbox');
        const result: Record<string, PersistedPendingOutboxMessage[]> = {};
        for (const [rawSessionId, rawRows] of Object.entries(parsed as Record<string, unknown>)) {
            const sessionId = rawSessionId.trim();
            if (!sessionId || !Array.isArray(rawRows)) {
                if (strict) throw new Error('Invalid pending outbox session');
                continue;
            }
            const rows = rawRows
                .map((row) => parseRow(sessionId, row))
                .filter((row): row is PersistedPendingOutboxMessage => row !== null);
            if (strict && rows.length !== rawRows.length) throw new Error('Invalid pending outbox row');
            if (rows.length > 0) result[sessionId] = rows;
        }
        return result;
    } catch (error) {
        if (strict) throw error;
        return {};
    }
}

function updatePendingOutbox<T>(
    scope: ServerAccountScope,
    update: (outbox: Record<string, PersistedPendingOutboxMessage[]>) => T,
): Promise<T> {
    const key = pendingOutboxKey(scope);
    const storage = getPersistenceStorage();
    if (Platform.OS !== 'web') {
        const outbox = parsePendingOutbox(storage.getString(key));
        const previous = JSON.stringify(outbox);
        const result = update(outbox);
        if (JSON.stringify(outbox) !== previous) writePendingOutbox(outbox, scope);
        return Promise.resolve(result);
    }
    const legacy = storage.getString(key);
    return updateBrowserRecords([key], (records) => {
        const current = records.get(key);
        assertLegacyOutboxCompatible(current, legacy);
        const outbox = parsePendingOutbox(current ?? legacy, true);
        const previousNormalized = JSON.stringify(outbox);
        const result = update(outbox);
        const nonEmpty = Object.fromEntries(Object.entries(outbox).filter(([, rows]) => rows.length > 0));
        const nextNormalized = JSON.stringify(nonEmpty);
        const values = new Map<string, string | undefined>();
        if (nextNormalized !== previousNormalized || (current === undefined && legacy !== undefined && nextNormalized !== "{}" )) {
            values.set(key, nextNormalized === "{}" ? undefined : nextNormalized);
        }
        return { values, result };
    }).then((result) => {
        if (legacy !== undefined && storage.getString(key) === legacy) storage.delete(key);
        return result;
    });
}

function assertLegacyOutboxCompatible(current: string | undefined, legacy: string | undefined): void {
    if (current !== undefined && legacy !== undefined && current !== legacy) {
        throw Object.assign(new Error('An older tab has different pending messages. Both copies were preserved; resolve those pending messages before retrying.'), {
            code: 'pending_outbox_storage_conflict',
        });
    }
}

export async function loadPendingOutbox(scope: ServerAccountScope): Promise<Record<string, PersistedPendingOutboxMessage[]>> {
    if (Platform.OS !== 'web') return parsePendingOutbox(getPersistenceStorage().getString(pendingOutboxKey(scope)));
    const key = pendingOutboxKey(scope);
    const storage = getPersistenceStorage();
    const legacy = storage.getString(key);
    const raw = legacy === undefined
        ? await readBrowserRecord(key)
        : await updateBrowserRecord(key, (current) => {
            assertLegacyOutboxCompatible(current, legacy);
            return { value: current ?? legacy, result: current ?? legacy };
        });
    if (legacy !== undefined && storage.getString(key) === legacy) storage.delete(key);
    return parsePendingOutbox(raw, true);
}

export async function listPendingOutboxSessionIds(scope: ServerAccountScope): Promise<string[]> {
    return Object.keys(await loadPendingOutbox(scope)).sort();
}

export async function loadPendingOutboxForSession(
    sessionId: string,
    scope: ServerAccountScope,
): Promise<PersistedPendingOutboxMessage[]> {
    return (await loadPendingOutbox(scope))[sessionId.trim()] ?? [];
}

export async function findPendingOutboxMessage(
    sessionId: string,
    localId: string,
    scope: ServerAccountScope,
): Promise<PersistedPendingOutboxMessage | null> {
    if (readPendingLocalId(localId) === null) return null;
    return (await loadPendingOutboxForSession(sessionId, scope))
        .find((row) => row.localId === localId) ?? null;
}

function writePendingOutbox(
    outbox: Record<string, PersistedPendingOutboxMessage[]>,
    scope: ServerAccountScope,
): void {
    const storage = getPersistenceStorage();
    const key = pendingOutboxKey(scope);
    const nonEmpty = Object.fromEntries(Object.entries(outbox).filter(([, rows]) => rows.length > 0));
    if (Object.keys(nonEmpty).length === 0) {
        if (storage.getString(key) !== undefined) storage.delete(key);
        return;
    }
    const serialized = JSON.stringify(nonEmpty);
    if (storage.getString(key) === serialized) return;
    storage.set(key, serialized);
}

export async function savePendingOutboxMessage(
    message: Omit<PersistedPendingOutboxMessage, 'operation' | 'quarantineReason'> & Readonly<{ operation?: 'enqueue' | 'cancel' }>,
    scope: ServerAccountScope,
): Promise<PersistedPendingOutboxMessage> {
    const sessionId = message.sessionId.trim();
    const localId = message.localId;
    if (!sessionId) throw new Error('Pending outbox sessionId and localId are required');
    assertValidPendingMessageId(localId);
    const request = parsePendingEnqueueRequest(message.request, localId);
    if (!request) {
        throw new Error('Pending outbox request envelope is invalid');
    }
    return updatePendingOutbox(scope, (outbox) => {
        const rows = outbox[sessionId] ?? [];
        const existing = rows.find((row) => row.localId === localId);
        if (existing) {
            if (existing.request.recipient?.runId !== request.recipient?.runId) {
                throw Object.assign(new Error('Pending outbox target conflicts with the existing input'), {
                    code: 'session_input_idempotency_conflict',
                });
            }
            return existing;
        }
        const next = {
            ...message,
            sessionId,
            localId,
            request,
            operation: message.operation ?? 'enqueue',
        };
        outbox[sessionId] = [...rows, next];
        return next;
    });
}

/** Persist exactly the body that can now be sent, even when two App tabs resume the same draft. */
export async function freezePendingOutboxWakeProof(
    row: PersistedPendingOutboxMessage,
    body: string,
    scope: ServerAccountScope,
): Promise<PersistedPendingOutboxMessage | null> {
    return updatePendingOutbox(scope, outbox => {
        const rows = outbox[row.sessionId] ?? [];
        const index = rows.findIndex(candidate => candidate.localId === row.localId);
        if (index < 0) return null;
        const existing = rows[index]!;
        if (existing.operation !== 'enqueue' || !existing.request.wakeProofPending) return existing;
        const ready = { ...existing, request: { v: 1 as const, body } };
        rows[index] = ready;
        return ready;
    });
}

export async function markPendingOutboxMessageCancelRequested(
    sessionId: string,
    localId: string,
    scope: ServerAccountScope,
    withdrawAtHome?: true,
): Promise<PersistedPendingOutboxMessage | null> {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId || readPendingLocalId(localId) === null) return null;
    return updatePendingOutbox(scope, (outbox) => {
        const rows = outbox[normalizedSessionId];
        if (!rows) return null;
        const index = rows.findIndex((row) => row.localId === localId);
        if (index < 0) return null;
        const existing = rows[index]!;
        if (existing.operation === 'quarantined') return existing;
        if (existing.operation === 'cancel' && (!withdrawAtHome || existing.withdrawAtHome)) return existing;
        const next = { ...existing, operation: 'cancel' as const, ...(withdrawAtHome ? { withdrawAtHome } : {}) };
        const nextRows = [...rows];
        nextRows[index] = next;
        outbox[normalizedSessionId] = nextRows;
        return next;
    });
}

export function isPendingOutboxMessageQuarantined(
    message: PersistedPendingOutboxMessage,
): message is PersistedPendingOutboxMessage & Readonly<{
    operation: 'quarantined';
    quarantineReason: PendingOutboxQuarantineReason;
}> {
    return message.operation === 'quarantined' && message.quarantineReason !== undefined;
}

/** Returns the observed operation even when the expected operation prevents removal. */
export async function removePendingOutboxMessage(
    sessionId: string,
    localId: string,
    scope: ServerAccountScope,
    expectedOperation?: 'enqueue' | 'cancel',
): Promise<PersistedPendingOutboxMessage['operation'] | null> {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId || readPendingLocalId(localId) === null) return null;
    return updatePendingOutbox(scope, (outbox) => {
        const rows = outbox[normalizedSessionId];
        if (!rows) return null;
        const operation = rows.find((row) => row.localId === localId)?.operation ?? null;
        if (operation === null) return null;
        const nextRows = rows.filter((row) => row.localId !== localId
            || (expectedOperation !== undefined && row.operation !== expectedOperation));
        if (nextRows.length === rows.length) return operation;
        if (nextRows.length === 0) delete outbox[normalizedSessionId];
        else outbox[normalizedSessionId] = nextRows;
        return operation;
    });
}
