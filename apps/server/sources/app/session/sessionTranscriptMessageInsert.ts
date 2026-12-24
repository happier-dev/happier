import type { Prisma } from "@prisma/client";
import type { SessionTranscriptSurfaceItemReferencesV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import type { Tx } from "@/storage/inTx";
import { isPrismaErrorCode, prismaRuntime } from "@/storage/prisma";
import { encodeSessionMessageContentForStorage, toPrismaSessionMessageStoredContent } from "@/storage/sessionMessageContent";
import { notifySessionTranscriptMutationAfterCommit } from './sessionTranscriptMutationObserver';
import type { SessionTranscriptMessageWriteParams, SessionTranscriptStorageModeConflict, SessionTranscriptWriteAuthority } from './sessionTranscriptWrite';

const ALLOWED_TRANSCRIPT_STORAGE_STATES = {
    hosted: ["hosted"],
    historical_import: ["machine_only", "server_partial", "snapshot_complete"],
} as const satisfies Record<SessionTranscriptWriteAuthority, readonly string[]>;

export const TRANSCRIPT_STORAGE_AUTHORITY_MISMATCH = {
    ok: false,
    error: "storage-mode-conflict",
    code: "session_storage_authority_mismatch",
} as const satisfies SessionTranscriptStorageModeConflict;

export function isSessionTranscriptWriteAuthorityAllowed(
    currentStorageState: string,
    writeAuthority: SessionTranscriptWriteAuthority,
): boolean {
    return ALLOWED_TRANSCRIPT_STORAGE_STATES[writeAuthority].some(state => state === currentStorageState);
}

/**
 * The conversation is kept only outside the Home, and the Session can still run: its messages and turns are
 * delivered and counted without message rows. A finished copy of an outside conversation takes neither.
 */
export function isSessionTranscriptKeptOutsideHome(currentStorageState: string): boolean {
    return currentStorageState === "machine_only";
}

/** Reserve one contiguous range under the transcript storage authority in the same transaction as the insert. */
export async function allocateSessionTranscriptSequenceInTx<TSelect extends Prisma.SessionSelect>(
    tx: Tx,
    params: Readonly<{
        sessionId: string;
        writeAuthority: SessionTranscriptWriteAuthority;
        count: number;
        select: TSelect;
        meaningfulActivityAt?: Date;
    }>,
) {
    const allowedStates = ALLOWED_TRANSCRIPT_STORAGE_STATES[params.writeAuthority];
    try {
        const session = await tx.session.update({
            where: {
                id: params.sessionId,
                currentStorageState: allowedStates.length === 1 ? allowedStates[0] : { in: [...allowedStates] },
            },
            select: params.select,
            data: {
                seq: { increment: params.count },
                ...(params.meaningfulActivityAt ? { meaningfulActivityAt: params.meaningfulActivityAt } : {}),
            },
        });
        return { ok: true as const, session };
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2025")) throw error;
        return TRANSCRIPT_STORAGE_AUTHORITY_MISMATCH;
    }
}

export function prepareSessionTranscriptMessageInsertData(
    params: Pick<SessionTranscriptMessageWriteParams, "sessionId" | "content" | "usageTimingV1" | "localId" | "sidechainId"
        | "messageRole" | "sourceCreatedAt" | "sourceUpdatedAt" | "transcriptObservationProvenance" | "deliveryResolution"
        | "inputAdmissionReceipt" | "requestEqualityEvidenceV1">,
    row: Readonly<{
        seq: number;
        createdAt: Date;
        toolOutputBytes: Uint8Array<ArrayBuffer> | null;
        surfaceItemReference?: SessionTranscriptSurfaceItemReferencesV1;
        authorAccountId: string | null;
    }>,
) {
    const storedContent = encodeSessionMessageContentForStorage(params.content);
    return {
        sessionId: params.sessionId,
        seq: row.seq,
        ...storedContent,
        ...(row.toolOutputBytes !== null ? { toolOutputBytes: row.toolOutputBytes } : {}),
        // Prisma requires its JSON-null sentinel; the generated custom JSON input omits that sentinel type.
        content: toPrismaSessionMessageStoredContent(storedContent.content),
        usageTimingV1: params.usageTimingV1 ?? prismaRuntime.DbNull,
        localId: params.localId,
        sidechainId: params.sidechainId,
        messageRole: params.messageRole,
        ...(row.surfaceItemReference ? { surfaceItemReference: row.surfaceItemReference } : {}),
        createdAt: row.createdAt,
        ...(params.sourceCreatedAt ? { sourceCreatedAt: params.sourceCreatedAt } : {}),
        ...(params.sourceUpdatedAt ? { sourceUpdatedAt: params.sourceUpdatedAt } : {}),
        ...(params.transcriptObservationProvenance ? { transcriptObservationProvenance: params.transcriptObservationProvenance } : {}),
        ...(params.deliveryResolution ? { deliveryResolution: params.deliveryResolution } : {}),
        ...(params.inputAdmissionReceipt ? { inputAdmissionReceipt: params.inputAdmissionReceipt } : {}),
        authorAccountId: row.authorAccountId,
        ...(params.requestEqualityEvidenceV1 ? { requestEqualityEvidenceV1: params.requestEqualityEvidenceV1 } : {}),
    } satisfies Prisma.SessionMessageUncheckedCreateInput;
}

type SessionTranscriptMessageInsertNotification = Readonly<{
    id: string;
    sessionId: string;
    seq: number;
    createdAt: Date;
    updatedAt: Date;
    messageRole: unknown;
    content: PrismaJson.SessionMessageContent;
}>;

function toMutationMessage(message: SessionTranscriptMessageInsertNotification) {
    return {
        id: message.id,
        sessionId: message.sessionId,
        seq: message.seq,
        createdAtMs: message.createdAt.getTime(),
        updatedAtMs: message.updatedAt.getTime(),
        role: typeof message.messageRole === 'string' ? message.messageRole : null,
        content: message.content,
    };
}

export function notifySessionTranscriptMessageInsertAfterCommit(
    tx: Tx,
    message: SessionTranscriptMessageInsertNotification,
): void {
    notifySessionTranscriptMutationAfterCommit(tx, {
        kind: 'upsert',
        message: toMutationMessage(message),
    });
}

export function notifySessionTranscriptMessageBatchInsertAfterCommit(
    tx: Tx,
    messages: readonly SessionTranscriptMessageInsertNotification[],
): void {
    if (messages.length === 0) return;
    if (messages.length === 1) {
        notifySessionTranscriptMessageInsertAfterCommit(tx, messages[0]!);
        return;
    }
    notifySessionTranscriptMutationAfterCommit(tx, {
        kind: 'upsert-many',
        sessionId: messages[0]!.sessionId,
        messages: messages.map(toMutationMessage),
    });
}
