import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { ExternalSessionOperationSocketCommandV1Schema, makeExternalSessionHistoricalImportBatchIdV1, validateExternalSessionOperationSocketBatchV1, type ExternalSessionOperationClaimV1, type ExternalSessionOperationSocketBatchLimitsV1, type ExternalSessionOperationSocketCommandV1, type ExternalSessionOperationSocketResponseV1 } from '@happier-dev/protocol/sessions/external/operationActionsV1';
import { ExternalSessionMaterializationPublicationV1Schema, type ExternalSessionMaterializationPublicationV1, type ExternalSessionPriorStableStorageV1 } from '@happier-dev/protocol/sessions/external/operationV1';

import { createSessionMachineAccessKeyInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { prepareSessionAccountCursorLocks } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { initializeExternalLinkedSessionStorage } from "@/app/session/externalLinkedSessionStorageInitialization";
import { notifySessionHumanPresenceAccessChanged } from "@/app/session/humanPresence/sessionHumanPresenceService";
import { fenceExactCurrentPublisherAuthorityInTx } from "@/app/session/pending/hasExactCurrentPublisherAuthorityInTx";
import { updateSessionMetadataEnvelopeTupleInTx } from "@/app/session/sessionWriteService";
import { resolveVisibleSessionSeq, stampViewerUnreadEntryInTx } from "@/app/session/personal/readState";
import {
    HISTORICAL_IMPORT_TRANSCRIPT_OBSERVATION_PROVENANCE,
    writeHistoricalSessionMessageBatchInTx,
} from "@/app/session/sessionTranscriptWrite";
import {
    findExactHostSessionSystemRecordInTx,
    writeExternalSessionHistoricalImportRecordInTx,
    type ExactHostSessionSystemRecordLookup,
} from "@/app/session/systemRecords/sessionSystemRecordService";
import { afterTx, inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { deleteMessageReactionsForMessageIdsInTx } from "@/app/expressions/deleteMessageReactions";
import { getDbProviderFromEnv } from "@/storage/prisma";
import type { Prisma } from "@prisma/client";
import { notifySessionTranscriptMutationAfterCommit } from './sessionTranscriptMutationObserver';

import {
    EXTERNAL_SESSION_AUTHORITY_NAMESPACE as HISTORICAL_IMPORT_NAMESPACE,
    EXTERNAL_LINKED_TAKEOVER_ADMISSION_KIND as TAKEOVER_ADMISSION_KIND,
    readExternalLinkedTakeoverRuntimeBound,
} from './externalLinkedTakeoverInputAuthority';
import { emitPendingChanged } from './pending/publishPendingMutation';
const HISTORICAL_IMPORT_KIND = "historical_import";

/**
 * A durable authority row is either ABSENT or PRESENT. A present row this server cannot
 * interpret is NOT absent: collapsing the two into `null` let a caller mint fresh
 * authority and overwrite the record it failed to read. Readers of durable authority
 * return this three-way result so `missing` can initialize while `invalid_present`
 * fails closed.
 */
type DurableAuthorityRead<TRecord> =
    | Readonly<{ kind: "missing" }>
    | Readonly<{ kind: "valid"; record: TRecord }>
    | Readonly<{ kind: "invalid_present" }>;

const DURABLE_AUTHORITY_UNREADABLE_MESSAGE =
    "Historical import durable authority is present but unreadable by this server.";

class HistoricalImportDiscardConflictError extends Error {
    constructor() {
        super("Historical import discard row ownership no longer matches.");
        this.name = "HistoricalImportDiscardConflictError";
    }
}

class HistoricalImportStorageStateTransitionConflictError extends Error {
    constructor() {
        super("Historical import storage authority changed during transition.");
        this.name = "HistoricalImportStorageStateTransitionConflictError";
    }
}

class HistoricalImportSystemRecordAddressCollisionError extends Error {
    constructor() {
        super("Historical import job address collides with another system record.");
        this.name = "HistoricalImportSystemRecordAddressCollisionError";
    }
}

class HistoricalImportSystemRecordKindConflictError extends Error {
    constructor() {
        super("Historical import job address belongs to another system record kind.");
        this.name = "HistoricalImportSystemRecordKindConflictError";
    }
}

class HistoricalImportSystemRecordCreateRaceError extends Error {
    constructor() {
        super("Historical import job creation raced another command.");
        this.name = "HistoricalImportSystemRecordCreateRaceError";
    }
}

type HistoricalImportInsertedSequenceSpan = Readonly<{
    firstSeq: number;
    lastSeq: number;
}>;

type HistoricalImportJob = Readonly<{
    v: 1;
    machineId: string;
    claim: ExternalSessionOperationClaimV1;
    revision: number;
    priorStorageState: "machine_only" | "snapshot_complete";
    acceptedThroughServerSeq: number | null;
    /**
     * Pre-span current-dev job compatibility. No released/predecessor writer exists;
     * remove after retained development jobs are completed or discarded.
     */
    insertedMessageIds: readonly string[] | null;
    /**
     * Exact sequence ranges allocated by the canonical historical writer for this
     * unpublished job. `null` together with `insertedMessageIds: null` means an
     * older job lacks sufficient ownership evidence and cannot be discarded.
     */
    insertedSequenceSpans: readonly HistoricalImportInsertedSequenceSpan[] | null;
    /**
     * The finalization receipt is owned by this job rather than the Session's
     * mutable current publication. Absent values are pre-receipt current-dev
     * jobs and cannot safely reconstruct a terminal response after publication
     * advances.
     */
    publication?: ExternalSessionMaterializationPublicationV1;
    state: "importing" | "finalized" | "discarded";
    admission: PersistedTakeoverAdmission | null;
}>;

type PersistedTakeoverAdmissionCommand = Extract<
    ExternalSessionOperationSocketCommandV1,
    { kind: "admit_persisted_takeover"; mode: "persisted" }
>;

type ExternalLinkedTakeoverAdmissionCommand = Extract<
    ExternalSessionOperationSocketCommandV1,
    { kind: "admit_persisted_takeover"; mode: "external_linked" }
>;

type BindExternalLinkedTakeoverCommand = Extract<
    ExternalSessionOperationSocketCommandV1, { kind: "bind_external_linked_takeover" }
>;
type ExternalLinkedTakeoverCommand = ExternalLinkedTakeoverAdmissionCommand | BindExternalLinkedTakeoverCommand;

type PersistedTakeoverAdmission = Readonly<
    Pick<
        PersistedTakeoverAdmissionCommand,
        | "attemptId"
        | "publisherPrecondition"
        | "expectedSessionMetadataVersion"
        | "metadataPatch"
        | "expectedSessionSeq"
        | "expectedPublication"
    >
>;

type ExternalLinkedTakeoverAdmissionRecord = Readonly<{
    v: 1;
    machineId: string;
    /**
     * The one current admission attempt for this operation. This is deliberately
     * not a receipt history: an explicit post-bind retry replaces it, while an
     * ambiguous acknowledgement reuses this exact value.
     */
    attemptId: string;
    /** The canonical operation claim admitted for this attempt. */
    operationClaimId: string;
    /** The daemon operation revision at which this attempt was first admitted. */
    operationRevision: number;
    expectedSessionMetadataVersion: number;
    expectedSessionSeq: number;
    expectedPriorStableStorage: ExternalLinkedTakeoverAdmissionCommand["expectedPriorStableStorage"];
    runtimeBound?: true;
}>;

function errorResponse(
    errorCode: Extract<ExternalSessionOperationSocketResponseV1, { kind: "error" }>["errorCode"],
    message: string,
): Extract<ExternalSessionOperationSocketResponseV1, { kind: "error" }> {
    return { v: 1, kind: "error", errorCode, message };
}

type HistoricalImportBatchWriteError = Extract<
    Awaited<ReturnType<typeof writeHistoricalSessionMessageBatchInTx>>,
    { ok: false }
>["error"];

/**
 * Project the canonical historical-batch writer's rejection onto the external-Session
 * operation wire vocabulary. A storage-authority or storage-policy rejection is a
 * storage-mode conflict on the wire, not a generic invalid state: the CLI importer
 * distinguishes the two, and collapsing them hides a re-inspect-and-retry condition
 * behind a terminal-looking error.
 */
function historicalImportBatchWriteErrorCode(
    error: HistoricalImportBatchWriteError,
): Extract<ExternalSessionOperationSocketResponseV1, { kind: "error" }>["errorCode"] {
    switch (error) {
        case "stable-item-conflict":
            return "batch_conflict";
        case "storage-mode-conflict":
            return "storage_mode_conflict";
        case "session-not-found":
        case "invalid-item":
        case "reserved-local-id":
            return "invalid_state";
        default: {
            const exhaustive: never = error;
            return exhaustive;
        }
    }
}

function readInsertedSequenceSpans(
    value: unknown,
): readonly HistoricalImportInsertedSequenceSpan[] | null {
    if (!Array.isArray(value)) return null;
    const spans: HistoricalImportInsertedSequenceSpan[] = [];
    for (const candidate of value) {
        if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
            return null;
        }
        const record = candidate as Record<string, unknown>;
        if (
            typeof record.firstSeq !== "number"
            || !Number.isSafeInteger(record.firstSeq)
            || record.firstSeq < 1
            || typeof record.lastSeq !== "number"
            || !Number.isSafeInteger(record.lastSeq)
            || record.lastSeq < record.firstSeq
        ) {
            return null;
        }
        const prior = spans.at(-1);
        if (prior && record.firstSeq <= prior.lastSeq + 1) return null;
        spans.push({
            firstSeq: record.firstSeq,
            lastSeq: record.lastSeq,
        });
    }
    return spans;
}

function readJob(value: unknown): HistoricalImportJob | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const claim = record.claim;
    if (
        record.v !== 1
        || typeof record.machineId !== "string"
        || !record.machineId
        || typeof record.revision !== "number"
        || !Number.isSafeInteger(record.revision)
        || record.revision < 0
        || (record.priorStorageState !== "machine_only" && record.priorStorageState !== "snapshot_complete")
        || (
            record.acceptedThroughServerSeq !== null
            && (
                typeof record.acceptedThroughServerSeq !== "number"
                || !Number.isSafeInteger(record.acceptedThroughServerSeq)
                || record.acceptedThroughServerSeq < 0
            )
        )
        || (
            record.insertedMessageIds !== undefined
            && record.insertedMessageIds !== null
            && (
                !Array.isArray(record.insertedMessageIds)
                || record.insertedMessageIds.some((id) => typeof id !== "string" || !id)
                || new Set(record.insertedMessageIds).size !== record.insertedMessageIds.length
            )
        )
    ) {
        return null;
    }
    const parsedInsertedSequenceSpans = record.insertedSequenceSpans !== undefined
        && record.insertedSequenceSpans !== null
        ? readInsertedSequenceSpans(record.insertedSequenceSpans)
        : undefined;
    if (
        (parsedInsertedSequenceSpans === null)
        || (
            Array.isArray(record.insertedMessageIds)
            && Array.isArray(record.insertedSequenceSpans)
        )
        || (
            record.state !== "importing"
            && record.state !== "finalized"
            && record.state !== "discarded"
        )
    ) {
        return null;
    }
    const parsedClaim = ExternalSessionOperationSocketCommandV1Schema.safeParse({
        v: 1,
        kind: "inspect",
        claim,
        expectedRevision: record.revision,
    });
    if (!parsedClaim.success) return null;
    let publication: ExternalSessionMaterializationPublicationV1 | undefined;
    if (record.publication !== undefined) {
        const parsedPublication = ExternalSessionMaterializationPublicationV1Schema.safeParse(
            record.publication,
        );
        if (!parsedPublication.success) return null;
        publication = parsedPublication.data;
    }
    const admissionInput = record.admission;
    let admission: PersistedTakeoverAdmission | null = null;
    if (admissionInput !== undefined && admissionInput !== null) {
        if (typeof admissionInput !== "object" || Array.isArray(admissionInput)) return null;
        const parsedAdmission = ExternalSessionOperationSocketCommandV1Schema.safeParse({
            v: 1,
            kind: "admit_persisted_takeover",
            mode: "persisted",
            claim: parsedClaim.data.claim,
            expectedRevision: record.revision,
            ...admissionInput,
        });
        if (
            !parsedAdmission.success
            || parsedAdmission.data.kind !== "admit_persisted_takeover"
            || parsedAdmission.data.mode !== "persisted"
        ) {
            return null;
        }
        admission = {
            attemptId: parsedAdmission.data.attemptId,
            publisherPrecondition: parsedAdmission.data.publisherPrecondition,
            expectedSessionMetadataVersion: parsedAdmission.data.expectedSessionMetadataVersion,
            metadataPatch: parsedAdmission.data.metadataPatch,
            expectedSessionSeq: parsedAdmission.data.expectedSessionSeq,
            expectedPublication: parsedAdmission.data.expectedPublication,
        };
    }
    return {
        v: 1,
        machineId: record.machineId,
        claim: parsedClaim.data.claim,
        revision: record.revision,
        priorStorageState: record.priorStorageState,
        acceptedThroughServerSeq: record.acceptedThroughServerSeq as number | null,
        insertedMessageIds: Array.isArray(record.insertedMessageIds)
            ? record.insertedMessageIds as string[]
            : null,
        insertedSequenceSpans: parsedInsertedSequenceSpans ?? null,
        ...(publication === undefined ? {} : { publication }),
        state: record.state,
        admission,
    };
}

/**
 * The import operation owns exactly the rows recorded by its durable job while
 * it can still be discarded. Retention consumes this predicate rather than
 * parsing or reconstructing historical-import ownership itself.
 */
export function createRecoverableExternalSessionHistoricalImportMessageWhere(
    params: Readonly<{
        sessionId: string;
        records: readonly Readonly<{
            namespace: unknown;
            kind: unknown;
            content: unknown;
        }>[];
    }>,
): Prisma.SessionMessageWhereInput | null {
    const ownershipClauses: Prisma.SessionMessageWhereInput[] = [];
    for (const record of params.records) {
        if (
            record.namespace !== HISTORICAL_IMPORT_NAMESPACE
            || record.kind !== HISTORICAL_IMPORT_KIND
        ) {
            continue;
        }
        const job = readJob(record.content);
        if (!job) {
            // A present historical-import row this server cannot parse may still own
            // inserted rows we can no longer enumerate. Retention must fail CLOSED:
            // protect the whole Session rather than sweep messages that only a
            // recoverable import could put back.
            return { sessionId: params.sessionId };
        }
        if (
            job.state !== "importing"
            || job.claim.sessionId !== params.sessionId
        ) {
            continue;
        }
        if (job.insertedMessageIds !== null && job.insertedMessageIds.length > 0) {
            ownershipClauses.push({ id: { in: [...job.insertedMessageIds] } });
        }
        for (const span of job.insertedSequenceSpans ?? []) {
            ownershipClauses.push({
                seq: {
                    gte: span.firstSeq,
                    lte: span.lastSeq,
                },
            });
        }
    }
    return ownershipClauses.length > 0
        ? { sessionId: params.sessionId, OR: ownershipClauses }
        : null;
}

function claimsEqual(
    left: ExternalSessionOperationClaimV1,
    right: ExternalSessionOperationClaimV1,
): boolean {
    return left.sessionId === right.sessionId
        && left.operationId === right.operationId
        && left.operationClaimId === right.operationClaimId;
}

/**
 * The daemon operation record — not this job — owns `operationClaimId`, and it rotates by
 * design. Materialization runs `begin`/`batch`/`finalize` under one local exclusion claim and
 * releases it when the operation parks for the user; Resume, Retry and Discard each acquire a
 * fresh claim and bind it into the record. A job that permanently bound the episode which ran
 * `begin` therefore rejects its own successor, and an ordinary persisted takeover can never
 * admit.
 *
 * Succession is monotone and exact: same Session, same operation, same authenticated machine,
 * and a daemon revision strictly newer than the one this job is bound to. The daemon writes the
 * successor claim and the successor revision in a single operation-record CAS, so only an owner
 * that read the record after the current binding can present a newer revision. The caller
 * rebinds claim and revision together inside this transaction, which makes the superseded claim
 * fail the claim fence for every later command at or below the revision it can still present.
 */
function supersedesBoundClaim(
    job: HistoricalImportJob,
    command: ExternalSessionOperationSocketCommandV1,
): boolean {
    return job.claim.sessionId === command.claim.sessionId
        && job.claim.operationId === command.claim.operationId
        && job.claim.operationClaimId !== command.claim.operationClaimId
        && command.expectedRevision > job.revision;
}

function authorizesBoundClaim(
    job: HistoricalImportJob,
    command: ExternalSessionOperationSocketCommandV1,
): boolean {
    return claimsEqual(job.claim, command.claim)
        || supersedesBoundClaim(job, command);
}

/**
 * Bind the job to the owner episode that issued this command. Claim and revision advance
 * together so an authorized successor becomes authoritative atomically with the transaction
 * that acts on it.
 */
async function bindCommandOwnerInTx(
    tx: Tx,
    actorUserId: string,
    job: HistoricalImportJob,
    command: ExternalSessionOperationSocketCommandV1,
    observed?: ExactHostSessionSystemRecordLookup,
): Promise<HistoricalImportJob> {
    if (
        claimsEqual(job.claim, command.claim)
        && command.expectedRevision <= job.revision
    ) {
        return job;
    }
    const bound: HistoricalImportJob = {
        ...job,
        claim: command.claim,
        revision: Math.max(job.revision, command.expectedRevision),
    };
    await writeJobInTx(tx, actorUserId, bound, observed);
    return bound;
}

function admissionsEqual(
    left: PersistedTakeoverAdmission,
    right: PersistedTakeoverAdmissionCommand,
): boolean {
    return left.attemptId === right.attemptId
        && left.publisherPrecondition.machineId
            === right.publisherPrecondition.machineId
        && left.publisherPrecondition.committedFenceMs
            === right.publisherPrecondition.committedFenceMs
        && left.publisherPrecondition.publisherGeneration
            === right.publisherPrecondition.publisherGeneration
        && left.expectedSessionMetadataVersion === right.expectedSessionMetadataVersion
        && isDeepStrictEqual(left.metadataPatch, right.metadataPatch)
        && left.expectedSessionSeq === right.expectedSessionSeq
        && left.expectedPublication.materializationPublicationId
            === right.expectedPublication.materializationPublicationId
        && left.expectedPublication.materializedThroughSourceAt
            === right.expectedPublication.materializedThroughSourceAt
        && left.expectedPublication.publishedThroughServerSeq
            === right.expectedPublication.publishedThroughServerSeq;
}

function takeoverAdmittedResponse(
    job: HistoricalImportJob,
    attemptId: string,
): Extract<ExternalSessionOperationSocketResponseV1, { kind: "takeover_admitted" }> {
    return {
        v: 1,
        kind: "takeover_admitted",
        mode: "persisted",
        claim: job.claim,
        revision: job.revision,
        attemptId,
    };
}

function localIdForOperation(operationId: string): string {
    return `historical-import:${operationId}`;
}

function localIdForTakeoverAdmission(operationId: string): string {
    return `takeover-admission:${operationId}`;
}

function externalLinkedTakeoverAdmissionResponse(
    command: ExternalLinkedTakeoverAdmissionCommand,
): Extract<ExternalSessionOperationSocketResponseV1, { kind: "takeover_admitted" }> {
    return {
        v: 1,
        kind: "takeover_admitted",
        mode: "external_linked",
        claim: command.claim,
        revision: command.expectedRevision,
        attemptId: command.attemptId,
    };
}

function readExternalLinkedTakeoverAdmissionRecord(
    value: unknown,
    command: ExternalLinkedTakeoverCommand,
): ExternalLinkedTakeoverAdmissionRecord | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (
        record.v !== 1
        || typeof record.machineId !== "string"
        || !record.machineId
        || typeof record.operationClaimId !== "string"
        || !record.operationClaimId
        || Object.keys(record).some((key) => ![
            "v",
            "machineId",
            "attemptId",
            "operationClaimId",
            "operationRevision",
            "expectedSessionMetadataVersion",
            "expectedSessionSeq",
            "expectedPriorStableStorage",
            "runtimeBound",
        ].includes(key))
        || (record.runtimeBound !== undefined && record.runtimeBound !== true)
    ) {
        return null;
    }
    const parsed = ExternalSessionOperationSocketCommandV1Schema.safeParse({
        v: 1,
        kind: "admit_persisted_takeover",
        mode: "external_linked",
        claim: command.claim,
        expectedRevision: record.operationRevision,
        attemptId: record.attemptId,
        publisherPrecondition: {
            machineId: record.machineId,
            committedFenceMs: command.publisherPrecondition.committedFenceMs,
            publisherGeneration: command.publisherPrecondition.publisherGeneration,
        },
        expectedSessionMetadataVersion: record.expectedSessionMetadataVersion,
        expectedSessionSeq: record.expectedSessionSeq,
        expectedPriorStableStorage: record.expectedPriorStableStorage,
    });
    if (
        !parsed.success
        || parsed.data.kind !== "admit_persisted_takeover"
        || parsed.data.mode !== "external_linked"
    ) {
        return null;
    }
    return {
        v: 1,
        machineId: record.machineId,
        attemptId: parsed.data.attemptId,
        operationClaimId: record.operationClaimId,
        operationRevision: parsed.data.expectedRevision,
        expectedSessionMetadataVersion: parsed.data.expectedSessionMetadataVersion,
        expectedSessionSeq: parsed.data.expectedSessionSeq,
        expectedPriorStableStorage: parsed.data.expectedPriorStableStorage,
        ...(readExternalLinkedTakeoverRuntimeBound(record) ? { runtimeBound: true as const } : {}),
    };
}

function externalLinkedTakeoverAdmissionRecordFromCommand(
    command: ExternalLinkedTakeoverAdmissionCommand,
    machineId: string,
): ExternalLinkedTakeoverAdmissionRecord {
    return {
        v: 1,
        machineId,
        attemptId: command.attemptId,
        operationClaimId: command.claim.operationClaimId,
        operationRevision: command.expectedRevision,
        expectedSessionMetadataVersion: command.expectedSessionMetadataVersion,
        expectedSessionSeq: command.expectedSessionSeq,
        expectedPriorStableStorage: command.expectedPriorStableStorage,
    };
}

async function readExternalLinkedTakeoverAdmissionInTx(
    tx: Tx,
    actorUserId: string,
    command: ExternalLinkedTakeoverCommand,
): Promise<
    | Exclude<DurableAuthorityRead<ExternalLinkedTakeoverAdmissionRecord>, { kind: "valid" } | { kind: "missing" }>
    | Readonly<{ kind: "missing"; observed: ExactHostSessionSystemRecordLookup }>
    | Readonly<{
        kind: "valid";
        record: ExternalLinkedTakeoverAdmissionRecord;
        observed: ExactHostSessionSystemRecordLookup;
    }>
> {
    const lookup = await findExactHostSessionSystemRecordInTx(tx, {
        accountId: actorUserId,
        sessionId: command.claim.sessionId,
        namespace: HISTORICAL_IMPORT_NAMESPACE,
        localId: localIdForTakeoverAdmission(command.claim.operationId),
    });
    if (!lookup.ok) throw new HistoricalImportSystemRecordAddressCollisionError();
    if (!lookup.row) return { kind: "missing", observed: lookup };
    if (lookup.row.kind !== TAKEOVER_ADMISSION_KIND) {
        throw new HistoricalImportSystemRecordKindConflictError();
    }
    const record = readExternalLinkedTakeoverAdmissionRecord(lookup.row.content, command);
    return record ? { kind: "valid", record, observed: lookup } : { kind: "invalid_present" };
}

async function writeExternalLinkedTakeoverAdmissionInTx(
    tx: Tx,
    actorUserId: string,
    command: ExternalLinkedTakeoverAdmissionCommand,
    machineId: string,
    observed?: ExactHostSessionSystemRecordLookup,
): Promise<void> {
    const localId = localIdForTakeoverAdmission(command.claim.operationId);
    const result = await writeExternalSessionHistoricalImportRecordInTx(tx, {
        accountId: actorUserId,
        sessionId: command.claim.sessionId,
        kind: TAKEOVER_ADMISSION_KIND,
        localId,
        content: externalLinkedTakeoverAdmissionRecordFromCommand(command, machineId),
        observed,
    });
    if (result.ok) return;
    if (result.code === "address_collision") throw new HistoricalImportSystemRecordAddressCollisionError();
    if (result.code === "kind_conflict") throw new HistoricalImportSystemRecordKindConflictError();
    throw new HistoricalImportSystemRecordCreateRaceError();
}

function externalLinkedAdmissionFencesMatch(
    session: Readonly<{
        metadataVersion: number;
        currentStorageState: string;
        seq: number;
        acceptedThroughServerSeq: number | null;
        materializationPublicationId: string | null;
        materializedThroughSourceAt: bigint | null;
        publishedThroughServerSeq: number | null;
        pendingVersion: number;
        pendingCount: number;
        pendingBlockedCount: number;
        active: boolean;
        thinking: boolean;
    }>,
    command: ExternalLinkedTakeoverAdmissionCommand,
): boolean {
    return session.metadataVersion === command.expectedSessionMetadataVersion
        && session.seq === command.expectedSessionSeq
        && session.active
        && !session.thinking
        && (() => {
            const current = inspectPriorStableStorage(session);
            return current !== null
                && priorStableStorageEqual(
                    current,
                    command.expectedPriorStableStorage,
                );
        })();
}

/**
 * Whether the incoming command is an exact replay of the one admitted
 * attempt: the same attempt, the same canonical operation claim, the same
 * daemon operation revision, and identical expected Session/stable
 * storage fences. A lost-ack replay re-acknowledges only this exact command;
 * a lower revision or a different claim at the same revision is superseded
 * state, not a replay.
 */
function externalLinkedAdmissionAttemptMatches(
    stored: ExternalLinkedTakeoverAdmissionRecord,
    current: ExternalLinkedTakeoverAdmissionCommand,
): boolean {
    return stored.attemptId === current.attemptId
        && stored.operationClaimId === current.claim.operationClaimId
        && stored.operationRevision === current.expectedRevision
        && stored.expectedSessionMetadataVersion
            === current.expectedSessionMetadataVersion
        && stored.expectedSessionSeq === current.expectedSessionSeq
        && priorStableStorageEqual(
            stored.expectedPriorStableStorage,
            current.expectedPriorStableStorage,
        );
}

async function bindExternalLinkedTakeoverInTx(
    tx: Tx,
    actorUserId: string,
    transportMachineId: string,
    session: Parameters<typeof externalLinkedAdmissionFencesMatch>[0] & Readonly<{ id: string }>,
    command: BindExternalLinkedTakeoverCommand,
): Promise<ExternalSessionOperationSocketResponseV1> {
    const existing = await readExternalLinkedTakeoverAdmissionInTx(tx, actorUserId, command);
    if (existing.kind === "invalid_present") return errorResponse("upgrade_required", DURABLE_AUTHORITY_UNREADABLE_MESSAGE);
    if (existing.kind !== "valid"
        || existing.record.machineId !== transportMachineId
        || existing.record.attemptId !== command.attemptId
        || existing.record.operationClaimId !== command.claim.operationClaimId) {
        return errorResponse("invalid_state", "External-linked runtime binding has no matching takeover admission.");
    }
    if (!existing.record.runtimeBound) {
        const prior = inspectPriorStableStorage(session);
        if (prior?.state !== "snapshot_complete" || !priorStableStorageEqual(prior, existing.record.expectedPriorStableStorage)) {
            return errorResponse("invalid_state", "External-linked runtime binding no longer matches the published snapshot.");
        }
        const result = await writeExternalSessionHistoricalImportRecordInTx(tx, {
            accountId: actorUserId,
            sessionId: session.id,
            kind: TAKEOVER_ADMISSION_KIND,
            localId: localIdForTakeoverAdmission(command.claim.operationId),
            content: { ...existing.record, runtimeBound: true },
            observed: existing.observed,
        });
        if (!result.ok) throw new HistoricalImportSystemRecordCreateRaceError();
        const publication = await markAccountChanged(tx, { accountId: actorUserId, kind: "session", entityId: session.id });
        afterTx(tx, async () => {
            await emitPendingChanged({
                sessionId: session.id,
                changedByAccountId: actorUserId,
                pendingCount: session.pendingCount,
                pendingBlockedCount: session.pendingBlockedCount,
                pendingVersion: session.pendingVersion,
                recipientCursors: [{ accountId: actorUserId, cursor: publication.resolveCursor() }],
            });
        });
    }
    return { v: 1, kind: "takeover_bound", claim: command.claim, revision: command.expectedRevision, attemptId: command.attemptId };
}

async function admitExternalLinkedTakeoverInTx(input: Readonly<{
    tx: Tx;
    actorUserId: string;
    transportMachineId: string;
    session: Parameters<typeof externalLinkedAdmissionFencesMatch>[0] & Readonly<{ id: string }>;
    command: ExternalLinkedTakeoverAdmissionCommand;
}>): Promise<ExternalSessionOperationSocketResponseV1> {
    const { command } = input;
    if (!externalLinkedAdmissionFencesMatch(input.session, command)) {
        return errorResponse(
            "invalid_state",
            "External-linked takeover admission fences do not match canonical authority.",
        );
    }
    const existingRead = await readExternalLinkedTakeoverAdmissionInTx(
        input.tx,
        input.actorUserId,
        command,
    );
    if (existingRead.kind === "invalid_present") {
        return errorResponse("upgrade_required", DURABLE_AUTHORITY_UNREADABLE_MESSAGE);
    }
    if (existingRead.kind === "valid") {
        const existing = existingRead.record;
        if (
            existing.machineId !== input.transportMachineId
            || !externalLinkedAdmissionFencesMatch(input.session, command)
        ) {
            return errorResponse(
                "invalid_state",
                "External-linked takeover admission no longer matches canonical authority.",
            );
        }
        if (externalLinkedAdmissionAttemptMatches(existing, command)) {
            return externalLinkedTakeoverAdmissionResponse(command);
        }
        if (existing.runtimeBound || command.expectedRevision <= existing.operationRevision) {
            return errorResponse(
                "invalid_state",
                "External-linked takeover attempt is superseded by canonical authority.",
            );
        }
    }
    await writeExternalLinkedTakeoverAdmissionInTx(
        input.tx,
        input.actorUserId,
        command,
        input.transportMachineId,
        existingRead.observed,
    );
    return externalLinkedTakeoverAdmissionResponse(command);
}

async function readJobInTx(
    tx: Tx,
    actorUserId: string,
    command: ExternalSessionOperationSocketCommandV1,
): Promise<
    | Exclude<DurableAuthorityRead<HistoricalImportJob>, { kind: "valid" } | { kind: "missing" }>
    | Readonly<{ kind: "missing"; observed: ExactHostSessionSystemRecordLookup }>
    | Readonly<{ kind: "valid"; record: HistoricalImportJob; observed: ExactHostSessionSystemRecordLookup }>
> {
    const lookup = await findExactHostSessionSystemRecordInTx(tx, {
        accountId: actorUserId,
        sessionId: command.claim.sessionId,
        namespace: HISTORICAL_IMPORT_NAMESPACE,
        localId: localIdForOperation(command.claim.operationId),
    });
    if (!lookup.ok) throw new HistoricalImportSystemRecordAddressCollisionError();
    if (!lookup.row) return { kind: "missing", observed: lookup };
    if (lookup.row.kind !== HISTORICAL_IMPORT_KIND) {
        throw new HistoricalImportSystemRecordKindConflictError();
    }
    const record = readJob(lookup.row.content);
    return record ? { kind: "valid", record, observed: lookup } : { kind: "invalid_present" };
}

async function writeJobInTx(
    tx: Tx,
    actorUserId: string,
    job: HistoricalImportJob,
    observed?: ExactHostSessionSystemRecordLookup,
): Promise<void> {
    const {
        insertedMessageIds,
        insertedSequenceSpans,
        publication,
        ...jobWithoutDiscardOwnership
    } = job;
    const content = {
        ...jobWithoutDiscardOwnership,
        ...(insertedMessageIds === null ? {} : { insertedMessageIds }),
        ...(insertedSequenceSpans === null ? {} : { insertedSequenceSpans }),
        ...(publication === undefined ? {} : { publication }),
    };
    const localId = localIdForOperation(job.claim.operationId);
    const result = await writeExternalSessionHistoricalImportRecordInTx(tx, {
        accountId: actorUserId,
        sessionId: job.claim.sessionId,
        kind: HISTORICAL_IMPORT_KIND,
        localId,
        content,
        observed,
    });
    if (result.ok) return;
    if (result.code === "address_collision") throw new HistoricalImportSystemRecordAddressCollisionError();
    if (result.code === "kind_conflict") throw new HistoricalImportSystemRecordKindConflictError();
    throw new HistoricalImportSystemRecordCreateRaceError();
}

function appendInsertedSequenceSpans(
    spans: readonly HistoricalImportInsertedSequenceSpan[],
    insertedSeqs: readonly number[],
): readonly HistoricalImportInsertedSequenceSpan[] {
    if (insertedSeqs.length === 0) return spans;
    const next = spans.map((span) => ({ ...span }));
    for (const seq of [...insertedSeqs].sort((left, right) => left - right)) {
        const prior = next.at(-1);
        if (prior && seq <= prior.lastSeq) {
            throw new HistoricalImportDiscardConflictError();
        }
        if (prior && seq === prior.lastSeq + 1) {
            next[next.length - 1] = { ...prior, lastSeq: seq };
        } else {
            next.push({ firstSeq: seq, lastSeq: seq });
        }
    }
    return next;
}

function insertedSequenceSpanRowCount(
    spans: readonly HistoricalImportInsertedSequenceSpan[],
): number {
    return spans.reduce(
        (count, span) => count + (span.lastSeq - span.firstSeq + 1),
        0,
    );
}

function authorizeJob(
    job: HistoricalImportJob,
    transportMachineId: string,
    command: ExternalSessionOperationSocketCommandV1,
): ExternalSessionOperationSocketResponseV1 | null {
    if (job.machineId !== transportMachineId) {
        return errorResponse("wrong_machine_socket", "Historical import belongs to another machine.");
    }
    if (!claimsEqual(job.claim, command.claim)) {
        return errorResponse("wrong_operation_claim", "Historical import claim does not match.");
    }
    if (job.revision !== command.expectedRevision) {
        return errorResponse("stale_revision", "Historical import revision is stale.");
    }
    return null;
}

function authorizeDiscardJob(
    job: HistoricalImportJob,
    transportMachineId: string,
    command: Extract<ExternalSessionOperationSocketCommandV1, { kind: "discard" }>,
): ExternalSessionOperationSocketResponseV1 | null {
    if (job.machineId !== transportMachineId) {
        return errorResponse("wrong_machine_socket", "Historical import belongs to another machine.");
    }
    if (!authorizesBoundClaim(job, command)) {
        return errorResponse("wrong_operation_claim", "Historical import claim does not match.");
    }
    // The daemon operation record advances for interruption/cancellation without
    // a server command. Its exact current revision is validated by the daemon
    // action owner; the server rejects only revisions older than its last bind.
    if (command.expectedRevision < job.revision) {
        return errorResponse("stale_revision", "Historical import revision is stale.");
    }
    return null;
}

function terminalResponse(
    job: HistoricalImportJob,
): Extract<
    ExternalSessionOperationSocketResponseV1,
    { kind: "finalized" | "discarded" | "error" }
> | null {
    if (job.state === "finalized") {
        const publication = job.publication;
        if (
            publication === undefined
            || publication.publishedThroughServerSeq !== (job.acceptedThroughServerSeq ?? 0)
        ) {
            return errorResponse(
                "internal_error",
                "Finalized historical import publication is unavailable.",
            );
        }
        return {
            v: 1,
            kind: "finalized",
            claim: job.claim,
            revision: job.revision,
            acceptedThroughServerSeq: job.acceptedThroughServerSeq ?? 0,
            publication,
        };
    }
    if (job.state === "discarded") {
        return {
            v: 1,
            kind: "discarded",
            claim: job.claim,
            revision: job.revision,
        };
    }
    return null;
}

function readMaterializationPublication(
    session: Readonly<{
        materializationPublicationId: string | null;
        materializedThroughSourceAt: bigint | null;
        publishedThroughServerSeq: number | null;
    }>,
): ExternalSessionMaterializationPublicationV1 | null {
    const materializedThroughSourceAt = session.materializedThroughSourceAt === null
        ? Number.NaN
        : Number(session.materializedThroughSourceAt);
    if (
        !session.materializationPublicationId
        || !Number.isSafeInteger(materializedThroughSourceAt)
        || materializedThroughSourceAt < 0
        || session.publishedThroughServerSeq === null
        || !Number.isSafeInteger(session.publishedThroughServerSeq)
        || session.publishedThroughServerSeq < 0
    ) {
        return null;
    }
    return {
        materializationPublicationId: session.materializationPublicationId,
        materializedThroughSourceAt,
        publishedThroughServerSeq: session.publishedThroughServerSeq,
    };
}

function readPriorStableStorage(
    job: HistoricalImportJob,
    session: Parameters<typeof readMaterializationPublication>[0],
): ExternalSessionPriorStableStorageV1 | null {
    if (job.priorStorageState === "machine_only") {
        return { state: "machine_only" };
    }
    const publication = readMaterializationPublication(session);
    return publication
        ? { state: "snapshot_complete", publication }
        : null;
}

function inspectPriorStableStorage(
    session: Readonly<{
        currentStorageState: string;
        seq: number;
        acceptedThroughServerSeq: number | null;
        materializationPublicationId: string | null;
        materializedThroughSourceAt: bigint | null;
        publishedThroughServerSeq: number | null;
    }>,
): ExternalSessionPriorStableStorageV1 | null {
    if (session.currentStorageState === "machine_only") {
        return { state: "machine_only" };
    }
    if (session.currentStorageState === "snapshot_complete") {
        const publication = readMaterializationPublication(session);
        return publication
            ? { state: "snapshot_complete", publication }
            : null;
    }
    if (
        session.currentStorageState === "hosted"
        && session.seq === 0
        && session.acceptedThroughServerSeq === null
        && session.materializationPublicationId === null
        && session.materializedThroughSourceAt === null
        && session.publishedThroughServerSeq === null
    ) {
        return { state: "machine_only" };
    }
    return null;
}

function priorStableStorageEqual(
    left: ExternalSessionPriorStableStorageV1,
    right: ExternalSessionPriorStableStorageV1,
): boolean {
    if (left.state !== right.state) return false;
    if (left.state === "machine_only" || right.state === "machine_only") {
        return true;
    }
    return left.publication.materializationPublicationId
        === right.publication.materializationPublicationId
        && left.publication.materializedThroughSourceAt
            === right.publication.materializedThroughSourceAt
        && left.publication.publishedThroughServerSeq
            === right.publication.publishedThroughServerSeq;
}

function authorizeResumeJob(
    job: HistoricalImportJob,
    transportMachineId: string,
    command: ExternalSessionOperationSocketCommandV1,
): ExternalSessionOperationSocketResponseV1 | null {
    if (job.machineId !== transportMachineId) {
        return errorResponse("wrong_machine_socket", "Historical import belongs to another machine.");
    }
    if (!authorizesBoundClaim(job, command)) {
        return errorResponse("wrong_operation_claim", "Historical import claim does not match.");
    }
    // The daemon operation revision is canonical and can advance through several
    // durable local states between server acknowledgements. A bound current
    // revision advances this job; any older client is stale after that point.
    if (command.expectedRevision < job.revision) {
        return errorResponse("stale_revision", "Historical import revision is stale.");
    }
    return null;
}

/**
 * Server-owned historical-import command.
 *
 * It binds one authenticated machine/operation claim, delegates every transcript row to the
 * canonical historical writer, and publishes the accepted sequence ceiling atomically. It owns
 * no daemon operation lifecycle, retries, scheduler, attention, Pending, or hosted-turn effects.
 */
export async function executeExternalSessionHistoricalImportCommand(params: Readonly<{
    actorUserId: string;
    transportMachineId: string;
    command: unknown;
    limits: ExternalSessionOperationSocketBatchLimitsV1;
}>): Promise<ExternalSessionOperationSocketResponseV1> {
    return await executeExternalSessionHistoricalImportCommandWithCreateRaceRetry(params, true);
}

async function executeExternalSessionHistoricalImportCommandWithCreateRaceRetry(params: Readonly<{
    actorUserId: string;
    transportMachineId: string;
    command: unknown;
    limits: ExternalSessionOperationSocketBatchLimitsV1;
}>, retryCreateRace: boolean): Promise<ExternalSessionOperationSocketResponseV1> {
    const parsed = ExternalSessionOperationSocketCommandV1Schema.safeParse(params.command);
    if (!parsed.success) {
        return errorResponse("invalid_state", "Invalid historical import command.");
    }
    const command = parsed.data;
    const batchValidation = validateExternalSessionOperationSocketBatchV1(command, params.limits);
    if (!batchValidation.ok) {
        return errorResponse(
            batchValidation.errorCode,
            batchValidation.errorCode === "too_many_items"
                ? "Historical import command exceeds the negotiated item ceiling."
                : "Historical import command exceeds the negotiated socket byte ceiling.",
        );
    }
    if (command.kind !== "batch") {
        const serializedBytes = Buffer.byteLength(JSON.stringify(command), "utf8");
        if (serializedBytes > params.limits.maxSerializedBytes) {
            return errorResponse("serialized_bytes_exceeded", "Historical import command exceeds the socket byte ceiling.");
        }
    }
    if (
        command.kind === "batch"
        && command.batchId !== makeExternalSessionHistoricalImportBatchIdV1(
            command.items.map((item) => item.localId),
        )
    ) {
        return errorResponse(
            "batch_conflict",
            "Historical import batch id does not match its ordered stable item identities.",
        );
    }

    try {
        if (command.kind === "inspect") {
            return await inReadSnapshot(async (tx) => {
                const [session, jobRead] = await Promise.all([
                    tx.session.findFirst({
                        where: { id: command.claim.sessionId, accountId: params.actorUserId },
                        select: {
                            id: true,
                            createdAt: true,
                            metadataVersion: true,
                            currentStorageState: true,
                            seq: true,
                            acceptedThroughServerSeq: true,
                            materializationPublicationId: true,
                            materializedThroughSourceAt: true,
                            publishedThroughServerSeq: true,
                            pendingVersion: true,
                            pendingCount: true,
                            pendingBlockedCount: true,
                            active: true,
                            thinking: true,
                        },
                    }),
                    readJobInTx(tx, params.actorUserId, command),
                ]);
                if (!session) return errorResponse("wrong_session", "Session is unavailable.");
                if (jobRead.kind === "invalid_present") {
                    return errorResponse("upgrade_required", DURABLE_AUTHORITY_UNREADABLE_MESSAGE);
                }
                const job = jobRead.kind === "valid" ? jobRead.record : null;
                if (job) {
                    const rejection = authorizeResumeJob(
                        job,
                        params.transportMachineId,
                        command,
                    );
                    if (rejection) return rejection;
                    const priorStableStorage = job.priorStorageState === "machine_only"
                        ? { state: "machine_only" as const }
                        : job.state === "importing"
                            ? readPriorStableStorage(job, session)
                            : null;
                    return priorStableStorage
                        ? {
                            v: 1,
                            kind: "authority",
                            claim: command.claim,
                            revision: command.expectedRevision,
                            priorStableStorage,
                        }
                        : errorResponse(
                            "internal_error",
                            "Historical import prior storage authority is unavailable.",
                        );
                }
                const priorStableStorage = inspectPriorStableStorage(session);
                return priorStableStorage
                    ? {
                        v: 1,
                        kind: "authority",
                        claim: command.claim,
                        revision: command.expectedRevision,
                        priorStableStorage,
                    }
                    : errorResponse(
                        "storage_mode_conflict",
                        "Session has no inspectable historical storage authority.",
                    );
            });
        }
        return await inTx(async (tx) => {
        if (command.kind === "admit_persisted_takeover" || command.kind === "bind_external_linked_takeover") {
            if (command.publisherPrecondition.machineId !== params.transportMachineId) {
                return errorResponse("wrong_machine_socket", "Takeover publisher belongs to another machine.");
            }
            // Lock the exact publisher before reading the live admission tuple.
            // Viewer projections intentionally hide this state for external Sessions.
            if (!await fenceExactCurrentPublisherAuthorityInTx(tx, {
                accountId: params.actorUserId,
                machineId: params.transportMachineId,
                sessionId: command.claim.sessionId,
                committedFence: new Date(command.publisherPrecondition.committedFenceMs),
                publisherGeneration: BigInt(command.publisherPrecondition.publisherGeneration),
            }, params.actorUserId, command.claim.sessionId)) {
                return errorResponse("invalid_state", "Takeover publisher authority was superseded.");
            }
        }
        let session = await tx.session.findFirst({
            where: { id: command.claim.sessionId, accountId: params.actorUserId },
            select: {
                id: true,
                createdAt: true,
                metadataVersion: true,
                currentStorageState: true,
                seq: true,
                acceptedThroughServerSeq: true,
                materializationPublicationId: true,
                materializedThroughSourceAt: true,
                publishedThroughServerSeq: true,
                pendingVersion: true,
                pendingCount: true,
                pendingBlockedCount: true,
                active: true,
                thinking: true,
            },
        });
        if (!session) return errorResponse("wrong_session", "Session is unavailable.");
        if (command.kind === "bind_external_linked_takeover") {
            return await bindExternalLinkedTakeoverInTx(tx, params.actorUserId, params.transportMachineId, session, command);
        }
        if (
            command.kind === "admit_persisted_takeover"
            && command.mode === "external_linked"
        ) {
            return await admitExternalLinkedTakeoverInTx({
                tx,
                actorUserId: params.actorUserId,
                transportMachineId: params.transportMachineId,
                session,
                command,
            });
        }
        const jobRead = await readJobInTx(tx, params.actorUserId, command);
        if (jobRead.kind === "invalid_present") {
            return errorResponse("upgrade_required", DURABLE_AUTHORITY_UNREADABLE_MESSAGE);
        }
        let job: HistoricalImportJob | null = jobRead.kind === "valid" ? jobRead.record : null;
        const isNewBegin = command.kind === "begin" && !job;
        if (command.kind === "begin" && !job) {
            const currentPriorStableStorage = inspectPriorStableStorage(session);
            if (
                !currentPriorStableStorage
                || !priorStableStorageEqual(
                    currentPriorStableStorage,
                    command.expectedPriorStableStorage,
                )
            ) {
                return errorResponse(
                    "storage_mode_conflict",
                    "Historical import prior storage authority changed before begin.",
                );
            }
        }
        // From here on the Home refuses the runner's messages, so a running Session is stopped first.
        if (
            isNewBegin
            && session.currentStorageState !== "snapshot_complete"
            && session.active
        ) {
            return errorResponse("session_active", "Stop the Session before importing its conversation.");
        }
        if (
            session.currentStorageState === "hosted"
            && isNewBegin
        ) {
            const initialized = await initializeExternalLinkedSessionStorage(
                tx,
                session,
                params.actorUserId,
            );
            if (!initialized.ok) {
                return errorResponse(
                    "storage_mode_conflict",
                    initialized.reason === "unsafe_authority"
                        ? "Hosted session contains server-owned state and cannot be reclassified for materialization."
                        : "Session storage authority changed while materialization began.",
                );
            }
            session = { ...session, currentStorageState: initialized.session.currentStorageState };
        }

        if (command.kind === "begin") {
            if (!job) {
                if (
                    session.currentStorageState !== "machine_only"
                    && session.currentStorageState !== "snapshot_complete"
                ) {
                    return errorResponse("invalid_state", "Session cannot begin historical import.");
                }
                job = {
                    v: 1,
                    machineId: params.transportMachineId,
                    claim: command.claim,
                    revision: command.expectedRevision,
                    priorStorageState: session.currentStorageState,
                    acceptedThroughServerSeq: null,
                    insertedMessageIds: null,
                    insertedSequenceSpans: [],
                    state: "importing",
                    admission: null,
                };
                await writeJobInTx(tx, params.actorUserId, job, jobRead.observed);
            } else {
                const rejection = authorizeResumeJob(
                    job,
                    params.transportMachineId,
                    command,
                );
                if (rejection) return rejection;
                if (job.state === "finalized") {
                    // A successor that names this job's own final receipt as its starting
                    // snapshot extends the job. A replay of the original begin returns its receipt.
                    const prior = command.expectedPriorStableStorage;
                    if (
                        job.admission
                        || !job.publication
                        || command.expectedRevision <= job.revision
                        || !priorStableStorageEqual(prior, { state: "snapshot_complete", publication: job.publication })
                    ) {
                        job = await bindCommandOwnerInTx(tx, params.actorUserId, job, command, jobRead.observed);
                        return terminalResponse(job)!;
                    }
                    const current = inspectPriorStableStorage(session);
                    if (
                        !current || !priorStableStorageEqual(current, prior)
                        || session.seq !== job.publication.publishedThroughServerSeq
                    ) {
                        return errorResponse("storage_mode_conflict", "Historical import publication changed before extension.");
                    }
                    const { publication: _published, ...finalized } = job;
                    job = {
                        ...finalized,
                        claim: command.claim,
                        revision: command.expectedRevision,
                        priorStorageState: "snapshot_complete",
                        insertedMessageIds: null,
                        insertedSequenceSpans: [],
                        state: "importing",
                    };
                    await writeJobInTx(tx, params.actorUserId, job, jobRead.observed);
                } else {
                    const priorStableStorage = readPriorStableStorage(job, session);
                    if (
                        !priorStableStorage
                        || !priorStableStorageEqual(priorStableStorage, command.expectedPriorStableStorage)
                    ) {
                        return errorResponse(
                            "storage_mode_conflict",
                            "Historical import prior storage authority no longer matches begin.",
                        );
                    }
                    job = await bindCommandOwnerInTx(tx, params.actorUserId, job, command, jobRead.observed);
                }
            }
            const rejection = authorizeJob(job, params.transportMachineId, command);
            if (rejection) return rejection;
            const terminal = terminalResponse(job);
            if (terminal) return terminal;
            if (job.state !== "importing") {
                return errorResponse("invalid_state", "Historical import is already finalized.");
            }
            const priorStableStorage = readPriorStableStorage(job, session);
            if (!priorStableStorage) {
                return errorResponse(
                    "internal_error",
                    "Historical import prior storage authority is unavailable.",
                );
            }
            return {
                v: 1,
                kind: "ready",
                claim: command.claim,
                revision: job.revision,
                historicalImportJobId: localIdForOperation(command.claim.operationId),
                limits: params.limits,
                priorStableStorage,
                ...(job.acceptedThroughServerSeq === null
                    ? {}
                    : { acceptedThroughServerSeq: job.acceptedThroughServerSeq }),
            };
        }

        if (command.kind === "resume") {
            if (!job) return errorResponse("wrong_operation", "Historical import operation was not begun.");
            const rejection = authorizeResumeJob(job, params.transportMachineId, command);
            if (rejection) return rejection;
            job = await bindCommandOwnerInTx(tx, params.actorUserId, job, command, jobRead.observed);
            const terminal = terminalResponse(job);
            if (terminal) return terminal;
            const priorStableStorage = readPriorStableStorage(job, session);
            if (!priorStableStorage) {
                return errorResponse(
                    "internal_error",
                    "Historical import prior storage authority is unavailable.",
                );
            }
            return {
                v: 1,
                kind: "ready",
                claim: command.claim,
                revision: job.revision,
                historicalImportJobId: localIdForOperation(command.claim.operationId),
                limits: params.limits,
                priorStableStorage,
                ...(job.acceptedThroughServerSeq === null
                    ? {}
                    : { acceptedThroughServerSeq: job.acceptedThroughServerSeq }),
            };
        }

        if (!job || jobRead.kind !== "valid") return errorResponse("wrong_operation", "Historical import operation was not begun.");
        const rejection = command.kind === "discard"
            ? authorizeDiscardJob(job, params.transportMachineId, command)
            : command.kind === "admit_persisted_takeover"
                ? authorizeResumeJob(job, params.transportMachineId, command)
                : authorizeJob(job, params.transportMachineId, command);
        if (rejection) return rejection;

        if (
            command.kind === "admit_persisted_takeover"
            && command.mode === "persisted"
        ) {
            if (job.admission) {
                if (
                    !admissionsEqual(job.admission, command)
                    || job.state !== "finalized"
                    || session.currentStorageState !== "hosted"
                    || session.acceptedThroughServerSeq !== null
                    || session.materializationPublicationId !== null
                    || session.materializedThroughSourceAt !== null
                    || session.publishedThroughServerSeq !== null
                ) {
                    return errorResponse(
                        "invalid_state",
                        "Persisted takeover admission no longer matches canonical authority.",
                    );
                }
                const metadataRetry =
                    await updateSessionMetadataEnvelopeTupleInTx(tx, {
                        actorUserId: params.actorUserId,
                        sessionId: session.id,
                        ...command.metadataPatch,
                        publisherPrecondition: command.publisherPrecondition,
                    });
                if (!metadataRetry.ok) {
                    return errorResponse(
                        "invalid_state",
                        "Persisted takeover link retirement no longer matches canonical metadata.",
                    );
                }
                job = await bindCommandOwnerInTx(tx, params.actorUserId, job, command, jobRead.observed);
                return takeoverAdmittedResponse(job, command.attemptId);
            }

            const publication = command.expectedPublication;
            if (
                job.state !== "finalized"
                || session.currentStorageState !== "snapshot_complete"
                || session.acceptedThroughServerSeq !== null
                || session.metadataVersion !== command.expectedSessionMetadataVersion
                || command.metadataPatch.sharedMetadata.expectedVersion
                    !== command.expectedSessionMetadataVersion
                || session.seq !== command.expectedSessionSeq
                || !session.active
                || session.thinking
                || session.materializationPublicationId
                    !== publication.materializationPublicationId
                || session.materializedThroughSourceAt
                    !== BigInt(publication.materializedThroughSourceAt)
                || session.publishedThroughServerSeq
                    !== publication.publishedThroughServerSeq
                || job.acceptedThroughServerSeq
                    !== publication.publishedThroughServerSeq
            ) {
                return errorResponse(
                    "invalid_state",
                    "Persisted takeover admission fences do not match canonical authority.",
                );
            }

            const metadataUpdated =
                await updateSessionMetadataEnvelopeTupleInTx(tx, {
                    actorUserId: params.actorUserId,
                    sessionId: session.id,
                    ...command.metadataPatch,
                    publisherPrecondition: command.publisherPrecondition,
                });
            if (!metadataUpdated.ok) {
                return errorResponse(
                    "invalid_state",
                    "Persisted takeover link retirement changed during admission.",
                );
            }

            const updated = await tx.session.updateMany({
                where: {
                    id: session.id,
                    accountId: params.actorUserId,
                    currentStorageState: "snapshot_complete",
                    acceptedThroughServerSeq: null,
                    metadataVersion: metadataUpdated.sharedMetadata.version,
                    seq: command.expectedSessionSeq,
                    // Capture live queue state inside this transaction, never
                    // from a publication-filtered viewer projection.
                    pendingVersion: session.pendingVersion,
                    pendingCount: session.pendingCount,
                    pendingBlockedCount: session.pendingBlockedCount,
                    active: true,
                    lastActiveAt: new Date(
                        command.publisherPrecondition.committedFenceMs,
                    ),
                    thinking: false,
                    materializationPublicationId:
                        publication.materializationPublicationId,
                    materializedThroughSourceAt:
                        BigInt(publication.materializedThroughSourceAt),
                    publishedThroughServerSeq:
                        publication.publishedThroughServerSeq,
                },
                data: {
                    currentStorageState: "hosted",
                    acceptedThroughServerSeq: null,
                    materializationPublicationId: null,
                    materializedThroughSourceAt: null,
                    publishedThroughServerSeq: null,
                },
            });
            if (updated.count !== 1) {
                return errorResponse(
                    "invalid_state",
                    "Persisted takeover authority changed during admission.",
                );
            }
            // Becoming hosted opens live delivery to collaborators, a publication
            // change that held audiences consume through the access-change push.
            afterTx(tx, () => notifySessionHumanPresenceAccessChanged({ sessionId: session.id }));

            job = {
                ...job,
                claim: command.claim,
                revision: command.expectedRevision,
                admission: {
                    attemptId: command.attemptId,
                    publisherPrecondition: command.publisherPrecondition,
                    expectedSessionMetadataVersion: command.expectedSessionMetadataVersion,
                    metadataPatch: command.metadataPatch,
                    expectedSessionSeq: command.expectedSessionSeq,
                    expectedPublication: command.expectedPublication,
                },
            };
            await writeJobInTx(tx, params.actorUserId, job, jobRead.observed);
            return takeoverAdmittedResponse(job, command.attemptId);
        }

        if (command.kind === "batch") {
            if (job.state !== "importing") {
                return errorResponse("invalid_state", "Historical import is not accepting batches.");
            }
            const written = await writeHistoricalSessionMessageBatchInTx(tx, {
                sessionId: session.id,
                writeAuthority: "historical_import",
                storagePolicy: readEncryptionFeatureEnv(process.env).storagePolicy,
                items: command.items.map((item) => ({
                    localId: item.localId,
                    sidechainId: item.sidechainId,
                    messageRole: item.messageRole,
                    content: item.content,
                    toolOutputPart: item.toolOutputPart,
                    legacyInlineContentDigest: item.legacyInlineContentDigest,
                    usageTimingV1: item.usageTimingV1,
                    transcriptObservationProvenance:
                        HISTORICAL_IMPORT_TRANSCRIPT_OBSERVATION_PROVENANCE,
                    ...(item.sourceCreatedAtMs === undefined
                        ? {}
                        : { sourceCreatedAt: new Date(item.sourceCreatedAtMs) }),
                    ...(item.sourceUpdatedAtMs === undefined
                        ? {}
                        : { sourceUpdatedAt: new Date(item.sourceUpdatedAtMs) }),
                })),
            });
            if (!written.ok) {
                if (
                    written.error === "stable-item-conflict"
                    && written.storedSeq !== undefined
                    && session.publishedThroughServerSeq !== null
                    && written.storedSeq <= session.publishedThroughServerSeq
                ) {
                    return errorResponse("source_changed", "Source history differs from the published snapshot.");
                }
                return errorResponse(
                    historicalImportBatchWriteErrorCode(written.error),
                    `Historical import batch rejected: ${written.error}.`,
                );
            }
            const expectedAcceptedThroughServerSeq = job.acceptedThroughServerSeq;
            const acceptedThroughServerSeq = Math.max(
                job.acceptedThroughServerSeq ?? 0,
                written.lastSeq ?? 0,
            );
            const insertedMessageIds = job.insertedMessageIds === null
                ? null
                : [
                    ...job.insertedMessageIds,
                    ...written.insertedMessages.map((message) => message.id),
                ];
            const insertedSequenceSpans = job.insertedSequenceSpans === null
                ? null
                : appendInsertedSequenceSpans(
                    job.insertedSequenceSpans,
                    written.insertedMessages.map((message) => message.seq),
                );
            job = {
                ...job,
                acceptedThroughServerSeq,
                insertedMessageIds,
                insertedSequenceSpans,
            };
            await writeJobInTx(tx, params.actorUserId, job, jobRead.observed);
            if (job.priorStorageState === "machine_only") {
                const transitioned = await tx.session.updateMany({
                    where: {
                        id: session.id,
                        accountId: params.actorUserId,
                        currentStorageState: expectedAcceptedThroughServerSeq === null
                            ? "machine_only"
                            : "server_partial",
                        acceptedThroughServerSeq: expectedAcceptedThroughServerSeq,
                        materializationPublicationId: null,
                        materializedThroughSourceAt: null,
                        publishedThroughServerSeq: null,
                    },
                    data: {
                        currentStorageState: "server_partial",
                        acceptedThroughServerSeq,
                    },
                });
                if (transitioned.count !== 1) {
                    throw new HistoricalImportStorageStateTransitionConflictError();
                }
                const visibleSessionSeq = resolveVisibleSessionSeq({
                    ...session,
                    seq: Math.max(session.seq, written.lastSeq ?? 0),
                    currentStorageState: "server_partial",
                    acceptedThroughServerSeq,
                });
                if (visibleSessionSeq > resolveVisibleSessionSeq(session)) {
                    await stampViewerUnreadEntryInTx(tx, {
                        sessionId: session.id,
                        ownerAccountId: params.actorUserId,
                        visibleSessionSeq,
                        at: new Date(),
                    });
                }
            }
            return {
                v: 1,
                kind: "batch_accepted",
                claim: command.claim,
                revision: job.revision,
                batchId: command.batchId,
                acceptedThroughServerSeq,
            };
        }

        if (command.kind === "finalize") {
            if (job.state === "finalized") {
                return terminalResponse(job)!;
            }
            const acceptedThroughServerSeq = job.acceptedThroughServerSeq ?? 0;
            if (
                job.state !== "importing"
                || command.expectedAcceptedThroughServerSeq !== acceptedThroughServerSeq
            ) {
                return errorResponse("stale_revision", "Historical import accepted ceiling does not match.");
            }
            if (
                session.publishedThroughServerSeq !== null
                && acceptedThroughServerSeq < session.publishedThroughServerSeq
            ) {
                return errorResponse(
                    "invalid_state",
                    "Historical import cannot retract the current published ceiling.",
                );
            }
            const publishedAt = new Date();
            let latestSourceMs = -1;
            if (acceptedThroughServerSeq > 0) {
                const { _max: sourceTimes } = await tx.sessionMessage.aggregate({
                    where: { sessionId: session.id, seq: { lte: acceptedThroughServerSeq } },
                    _max: { sourceCreatedAt: true, sourceUpdatedAt: true },
                });
                latestSourceMs = Math.max(
                    sourceTimes.sourceCreatedAt?.getTime() ?? -1,
                    sourceTimes.sourceUpdatedAt?.getTime() ?? -1,
                );
            }
            const publication: ExternalSessionMaterializationPublicationV1 = {
                materializationPublicationId: randomUUID(),
                materializedThroughSourceAt: Math.min(
                    publishedAt.getTime(),
                    latestSourceMs < 0 ? session.createdAt.getTime() : latestSourceMs,
                ),
                publishedThroughServerSeq: acceptedThroughServerSeq,
            };
            const transitioned = await tx.session.updateMany({
                where: {
                    id: session.id,
                    accountId: params.actorUserId,
                    ...(job.priorStorageState === "machine_only"
                        ? {
                            currentStorageState: job.acceptedThroughServerSeq === null
                                ? "machine_only"
                                : "server_partial",
                            acceptedThroughServerSeq: job.acceptedThroughServerSeq,
                            materializationPublicationId: null,
                            materializedThroughSourceAt: null,
                            publishedThroughServerSeq: null,
                        }
                        : {
                            currentStorageState: "snapshot_complete",
                            acceptedThroughServerSeq: null,
                            materializationPublicationId:
                                session.materializationPublicationId,
                            materializedThroughSourceAt:
                                session.materializedThroughSourceAt,
                            publishedThroughServerSeq:
                                session.publishedThroughServerSeq,
                        }),
                },
                data: {
                    currentStorageState: "snapshot_complete",
                    cloudCopyLeftAt: null,
                    acceptedThroughServerSeq: null,
                    materializationPublicationId:
                        publication.materializationPublicationId,
                    materializedThroughSourceAt:
                        BigInt(publication.materializedThroughSourceAt),
                    publishedThroughServerSeq: acceptedThroughServerSeq,
                },
            });
            if (transitioned.count !== 1) {
                throw new HistoricalImportStorageStateTransitionConflictError();
            }
            if (job.priorStorageState === "machine_only") {
                // Publication is the first point where the source Machine has a Home transcript to continue.
                await createSessionMachineAccessKeyInTx(tx, {
                    accountId: params.actorUserId,
                    machineId: job.machineId,
                    sessionId: session.id,
                    data: randomUUID(),
                });
            }
            // People it was shared with before can open it from now on. Their keys come from
            // the owner's computer, which counts only people who can see the Session.
            if (job.priorStorageState === "machine_only" && await tx.session.count({
                where: { id: session.id, encryptionMode: "e2ee", grants: { some: {} } },
            }) > 0) {
                await markAccountChanged(tx, {
                    accountId: params.actorUserId, kind: "share", entityId: session.id,
                });
            }
            const visibleSessionSeq = resolveVisibleSessionSeq({
                ...session,
                ...publication,
                currentStorageState: "snapshot_complete",
                acceptedThroughServerSeq: null,
            });
            if (visibleSessionSeq > resolveVisibleSessionSeq(session)) {
                await stampViewerUnreadEntryInTx(tx, {
                    sessionId: session.id,
                    visibleSessionSeq,
                    at: publishedAt,
                });
            }
            job = {
                ...job,
                publication,
                state: "finalized",
            };
            await writeJobInTx(tx, params.actorUserId, job, jobRead.observed);
            return terminalResponse(job)!;
        }

        if (command.kind === "discard") {
            if (job.state === "discarded") {
                return terminalResponse(job)!;
            }
            if (
                job.state !== "importing"
                || job.priorStorageState !== "machine_only"
                || (
                    job.insertedMessageIds === null
                    && job.insertedSequenceSpans === null
                )
                || (
                    job.acceptedThroughServerSeq === null
                        ? session.currentStorageState !== "machine_only"
                        : session.currentStorageState !== "server_partial"
                )
                || session.materializationPublicationId !== null
                || session.publishedThroughServerSeq !== null
            ) {
                return errorResponse(
                    "invalid_state",
                    "Historical import lacks exact unpublished discard authority.",
                );
            }
            const discardedMessageIds: string[] = [];
            if (job.insertedMessageIds !== null && job.insertedMessageIds.length > 0) {
                let deletedCount = 0;
                for (const chunk of portableQueryChunks({ values: job.insertedMessageIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    const deleted = await tx.sessionMessage.deleteMany({
                        where: {
                            sessionId: session.id,
                            id: { in: [...chunk] },
                        },
                    });
                    deletedCount += deleted.count;
                }
                if (deletedCount !== job.insertedMessageIds.length) {
                    throw new HistoricalImportDiscardConflictError();
                }
                discardedMessageIds.push(...job.insertedMessageIds);
            }
            if (
                job.insertedSequenceSpans !== null
                && job.insertedSequenceSpans.length > 0
            ) {
                for (const spans of portableQueryChunks({ values: job.insertedSequenceSpans, bindingsPerValue: 2, fixedBindings: 3 })) {
                    const where = {
                        sessionId: session.id,
                        OR: spans.map(span => ({ seq: { gte: span.firstSeq, lte: span.lastSeq } })),
                    };
                    const rowsToDelete = await tx.sessionMessage.findMany({ where, select: { id: true } });
                    const deleted = await tx.sessionMessage.deleteMany({ where });
                    if (deleted.count !== insertedSequenceSpanRowCount(spans)) {
                        throw new HistoricalImportDiscardConflictError();
                    }
                    discardedMessageIds.push(...rowsToDelete.map(row => row.id));
                }
            }
            if (discardedMessageIds.length > 0) {
                await deleteMessageReactionsForMessageIdsInTx(tx, discardedMessageIds);
                notifySessionTranscriptMutationAfterCommit(tx, {
                    kind: 'remove-messages',
                    messageIds: discardedMessageIds,
                });
            }
            const transitioned = await tx.session.updateMany({
                where: {
                    id: session.id,
                    accountId: params.actorUserId,
                    currentStorageState: job.acceptedThroughServerSeq === null
                        ? "machine_only"
                        : "server_partial",
                    acceptedThroughServerSeq: job.acceptedThroughServerSeq,
                    materializationPublicationId: null,
                    materializedThroughSourceAt: null,
                    publishedThroughServerSeq: null,
                },
                data: {
                    currentStorageState: "machine_only",
                    acceptedThroughServerSeq: null,
                    materializationPublicationId: null,
                    materializedThroughSourceAt: null,
                    publishedThroughServerSeq: null,
                },
            });
            if (transitioned.count !== 1) {
                throw new HistoricalImportStorageStateTransitionConflictError();
            }
            job = {
                ...job,
                claim: command.claim,
                revision: command.expectedRevision,
                acceptedThroughServerSeq: null,
                insertedMessageIds: null,
                insertedSequenceSpans: [],
                state: "discarded",
            };
            await writeJobInTx(tx, params.actorUserId, job, jobRead.observed);
            return terminalResponse(job)!;
        }

        return errorResponse("invalid_state", "Historical import command is invalid.");
        }, {
            // Serializable reads take shared locks on MySQL. Admit the complete
            // Account audience and Session before those reads can precede the
            // transcript writer's exclusive locks in a concurrent command.
            prepare: getDbProviderFromEnv(process.env, "postgres") === "mysql"
                ? () => prepareSessionAccountCursorLocks([command.claim.sessionId], [params.actorUserId])
                : undefined,
            isolationLevel: "Serializable", // Job custody and lifecycle decisions depend on prior reads.
        });
    } catch (error) {
        if (error instanceof HistoricalImportStorageStateTransitionConflictError) {
            return errorResponse("storage_mode_conflict", error.message);
        }
        if (error instanceof HistoricalImportDiscardConflictError) {
            return errorResponse("invalid_state", error.message);
        }
        if (error instanceof HistoricalImportSystemRecordAddressCollisionError) {
            return errorResponse("internal_error", error.message);
        }
        if (error instanceof HistoricalImportSystemRecordKindConflictError) {
            return errorResponse("internal_error", error.message);
        }
        if (retryCreateRace && error instanceof HistoricalImportSystemRecordCreateRaceError) {
            return await executeExternalSessionHistoricalImportCommandWithCreateRaceRetry(params, false);
        }
        throw error;
    }
}
