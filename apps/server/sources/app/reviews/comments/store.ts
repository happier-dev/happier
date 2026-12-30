import { createHash } from "node:crypto";
import type { Prisma as PrismaTypes } from "@prisma/client";
import type { ReviewCommentAppearanceInputV1, ReviewCommentAppearanceV1, ReviewCommentEventV1, ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewCommentEventRequestBindingV1 } from '@happier-dev/protocol/reviews/comments/content';
import type { ReviewCommentListRequestV1, ReviewCommentPublicationDispatchInstructionV1 } from '@happier-dev/protocol/reviews/comments/actions';
import type { ReviewCommentPublicationTransportResultV1 } from '@happier-dev/protocol/reviews/comments/publicationTransport';
import type { StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { BoundReviewCommentEventSensitiveEnvelopeV1Schema, ReviewCommentStructuralV1Schema, splitReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1, openReviewCommentSensitiveMigrationSourceV1, openStoredReviewCommentV1, type ReviewCommentStructuralV1 } from '@happier-dev/protocol/reviews/comments/content';
import type { ReviewFindingContent } from '@happier-dev/protocol/reviews/ReviewFinding';
import type { ReviewChangeScopeV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewCommentEventV1Schema, ReviewCommentV1Schema, type ReviewCommentChangesHintV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { ReviewCommentPublicationTransportResultV1Schema } from '@happier-dev/protocol/reviews/comments/publicationTransport';
import { StoredJsonContentEnvelopeSchema } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { type ReviewCommentStoredSourceV1 } from '@happier-dev/protocol/reviews/comments/mutation';
import { reviewCommentFindingScopeV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import { buildReviewCommentCanonicalStorageValues, buildReviewCommentStructuralFromStorageRow,
    readReviewCommentMigrationSourceFromStorageRow } from "./accountEncryptionMigrationPersistence";

import {
    type AccountEncryptionCurrentness,
} from "@/app/encryption/accountContentKeyAdmission";
import {
    acquireAccountEncryptionTransitionFenceInTx,
} from "@/app/encryption/accountEncryptionTransition";
import { areAccountScopedWritesAllowedForFence, type AccountScopedWrite } from "@/app/encryption/accountScopedWritePolicy";
import { db } from "@/storage/db";
import { inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import {
    getDbProviderFromEnv,
    isPrismaUniqueConstraintError,
    prismaRuntime as Prisma,
} from "@/storage/prisma";
import { ReviewCommentOperationError } from "./errors";
import type { ReviewAccessCapability } from "./permissions";
import { acquireArtifactPublicationLocksInTx, resolveArtifactAudienceInTx } from "@/app/artifacts/artifactAccessService";
import { markAccountsChanged } from "@/app/changes/markAccountChanged";
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    bindReviewCommentEventSensitiveForStorage,
    decodeReviewCommentEventSensitiveFromStorage,
} from "./events";
import {
    applyReviewCommentListQuery,
    createReviewCommentListPredicate,
    normalizeReviewCommentListFilters,
    pageReviewCommentListCandidates,
    readReviewCommentListCursorPosition,
    type ReviewCommentListResult,
} from "./queries";

export type ReviewCommentStoreListParams = Readonly<{
    reviewAccess?: ReviewAccessCapability;
    accountId: string;
    filters: ReviewCommentListRequestV1;
}>;

export type ReviewCommentStoreCommentParams = Readonly<{
    reviewAccess?: ReviewAccessCapability;
    accountId: string;
    commentId: string;
}>;

export type ReviewCommentStoreCommentsParams = Omit<ReviewCommentStoreCommentParams, 'commentId'> & Readonly<{
    commentIds: readonly string[];
}>;

export type ReviewCommentStoreCommitParams = Readonly<{
    reviewAccess?: ReviewAccessCapability;
    accountId: string;
    comment: ReviewCommentV1;
    event: ReviewCommentEventV1;
    storageMode?: "plain" | "e2ee";
    accountVersion?: number;
    accountEncryptionCurrentness?: AccountEncryptionCurrentness;
    eventEnvelope?: StoredJsonContentEnvelope;
    requestBinding: ReviewCommentEventRequestBindingV1;
}>;

export type ReviewCommentStoreCreateParams = ReviewCommentStoreCommitParams & Readonly<{
    appearance?: ReviewCommentAppearanceInputV1;
    createClientMutationId: string;
    createRequestFingerprint: string;
}>;

export type ReviewCommentStoreCreateResult = Readonly<{
    comment: ReviewCommentV1;
    replayed: boolean;
}>;

export type ReviewCommentCanonicalCommitParams = Omit<ReviewCommentStoreCommitParams, "comment"> & Readonly<{
    comment: ReviewCommentStructuralV1;
    sensitiveEnvelope: StoredJsonContentEnvelope;
    parentCurrentness?: Readonly<{ commentId: string; serverRevision: number }>;
}>;
export type ReviewCommentCanonicalCreateParams = ReviewCommentCanonicalCommitParams & Pick<ReviewCommentStoreCreateParams, "createClientMutationId" | "createRequestFingerprint" | "appearance">;
type CreateLookup = Pick<ReviewCommentCanonicalCreateParams, "accountId" | "reviewAccess" | "createClientMutationId" | "createRequestFingerprint" | "comment">;
export type ReviewCommentCanonicalCreateResult = Readonly<{ comment: ReviewCommentStoredSourceV1; replayed: boolean }>;
export type ReviewCommentCanonicalBatchResult<T> = T | Readonly<{ error: ReviewCommentOperationError }>;

export type ReviewCommentStorePublicationClaimParams = Readonly<{
    reviewAccess?: ReviewAccessCapability;
    accountId: string;
    entries: readonly Readonly<{
        commentId: string;
        serverRevision: number;
        publicationCorrelationId: string;
    }>[];
    verdictPublicationCorrelationId: string | null;
    targetKey: string;
    storageMode: "plain" | "e2ee";
    contentPublicKeyFingerprint: string | null;
    publicationPlanId: string;
    dispatchToken: string;
    settlement?: Readonly<{
        dispatchToken: string | null;
        result: ReviewCommentPublicationTransportResultV1;
    }>;
    createdAt: number;
}>;

export type ReviewCommentStorePublicationClaimResult = Readonly<{
    disposition: "dispatch" | "reconcile";
    dispatchToken: string | null;
    publicationPlanId: string;
    instructions: Readonly<{
        entries: readonly ReviewCommentPublicationDispatchInstructionV1[];
        verdict: ReviewCommentPublicationDispatchInstructionV1 | null;
    }>;
    priorResult: ReviewCommentPublicationTransportResultV1 | null;
}>;

export interface ReviewCommentStore {
    recordAppearance(appearance: ReviewCommentAppearanceV1): Promise<void>;
    listAppearances(params: Readonly<{ reviewId: string; roundOrdinal?: number }>): Promise<readonly ReviewCommentAppearanceV1[]>;
    getSource(params: ReviewCommentStoreCommentParams): Promise<ReviewCommentStoredSourceV1 | null>;
    getSources(params: ReviewCommentStoreCommentsParams): Promise<readonly ReviewCommentStoredSourceV1[]>;
    listSources(params: ReviewCommentStoreListParams): Promise<ReviewCommentListResult<ReviewCommentStoredSourceV1>>;
    findCreates(params: readonly CreateLookup[]): Promise<readonly ReviewCommentCanonicalBatchResult<ReviewCommentStoredSourceV1 | null>[]>;
    createCanonical(params: ReviewCommentCanonicalCreateParams): Promise<ReviewCommentCanonicalCreateResult>;
    commitCanonical(params: ReviewCommentCanonicalCommitParams): Promise<void>;
    createCanonicalBatch(params: readonly ReviewCommentCanonicalCreateParams[], replayAppearances?: readonly ReviewCommentAppearanceV1[]): Promise<readonly ReviewCommentCanonicalBatchResult<ReviewCommentCanonicalCreateResult>[]>;
    commitCanonicalBatch(params: readonly ReviewCommentCanonicalCommitParams[]): Promise<readonly ReviewCommentCanonicalBatchResult<Readonly<{ comment: ReviewCommentStoredSourceV1 }>>[]>;
    get(params: ReviewCommentStoreCommentParams): Promise<ReviewCommentV1 | null>;
    list(params: ReviewCommentStoreListParams): Promise<ReviewCommentListResult>;
    listEvents(params: ReviewCommentStoreCommentParams): Promise<readonly ReviewCommentEventV1[]>;
    create(params: ReviewCommentStoreCreateParams): Promise<ReviewCommentStoreCreateResult>;
    commit(params: ReviewCommentStoreCommitParams): Promise<void>;
    claimPublicationDispatch(
        params: ReviewCommentStorePublicationClaimParams,
    ): Promise<ReviewCommentStorePublicationClaimResult>;
}

type ReviewCommentRow = {
    id: string;
    account_id: string;
    review_id: string | null;
    round_ordinal: number | bigint | null;
    project_id: string | null;
    workspace_json: string | null;
    workspace_id: string | null;
    session_id: string | null;
    run_id: string | null;
    engine_id: string | null;
    finding_id: string | null;
    finding_identity: string | null;
    finding_severity: string | null;
    reviewed_fingerprint: string | null;
    review_triage_status: string | null;
    finding_scope_key: string | null;
    create_client_mutation_id: string | null;
    create_request_fingerprint: string | null;
    thread_id: string;
    parent_comment_id: string | null;
    state: string;
    flags_json: string;
    anchor_json: string;
    snapshot_envelope_json: string;
    body_envelope_json: string;
    body_version: number | bigint;
    author_json: string;
    edits_json: string;
    dispositions_json: string;
    evidence_json: string | null;
    transitions_json: string;
    fingerprint_json: string | null;
    linked_refs_json: string | null;
    suggested_fix_json: string | null;
    metadata_json: string | null;
    tombstone_json: string | null;
    server_revision: number | bigint;
    created_at: number | bigint;
    updated_at: number | bigint;
};

type ReviewCommentEventRow = {
    review_id?: string | null;
    event_id: string;
    comment_id: string;
    account_id: string;
    project_id: string | null;
    workspace_json: string | null;
    event_kind: string;
    event_envelope_json: string;
    bulk_action_id: string | null;
    client_mutation_id: string | null;
    actor_json: string;
    author_device_id: string | null;
    client_lamport: number | bigint | null;
    server_revision: number | bigint;
    created_at: number | bigint;
};

const COMMENT_SELECT_COLUMNS = [
    "id",
    "account_id",
    "review_id",
    "round_ordinal",
    "project_id",
    "workspace_id",
    "workspace_json",
    "session_id",
    "run_id",
    "engine_id",
    "finding_id",
    "finding_identity",
    "finding_severity",
    "reviewed_fingerprint",
    "review_triage_status",
    "finding_scope_key",
    "create_client_mutation_id",
    "create_request_fingerprint",
    "thread_id",
    "parent_comment_id",
    "state",
    "flags_json",
    "anchor_json",
    "snapshot_envelope_json",
    "body_envelope_json",
    "body_version",
    "author_json",
    "edits_json",
    "dispositions_json",
    "evidence_json",
    "transitions_json",
    "fingerprint_json",
    "linked_refs_json",
    "suggested_fix_json",
    "metadata_json",
    "tombstone_json",
    "server_revision",
    "created_at",
    "updated_at",
].join(", ");

function parseJson(value: string): unknown {
    return JSON.parse(value);
}

function stringifyJson(value: unknown): string {
    return JSON.stringify(value);
}

function stringifyOptionalJson(value: unknown): string | null {
    return typeof value === "undefined" ? null : stringifyJson(value);
}

type ReviewCommentStoredPublicationLifecycle = Readonly<{
    dispatchToken: string | null;
    result: ReviewCommentPublicationTransportResultV1 | null;
}>;

type ReviewCommentStoredPublicationClaim = Readonly<{
    publicationPlanId: string;
    lifecycle: ReviewCommentStoredPublicationLifecycle | null;
}>;

type ReviewCommentPublicationVerdictOutcome = Extract<
    ReviewCommentPublicationTransportResultV1["verdict"],
    { publicationCorrelationId: string }
>["outcome"];

function parseStoredPublicationClaim(value: string): ReviewCommentStoredPublicationClaim | null {
    const parsed = parseJson(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const publicationPlanId = (parsed as { publicationPlanId?: unknown }).publicationPlanId;
    if (typeof publicationPlanId !== "string") return null;
    const lifecycle = (parsed as { lifecycle?: unknown }).lifecycle;
    if (lifecycle === undefined) {
        // Claims written by the unreleased predecessor had no completion state. They remain
        // conservative answer-lost claims rather than becoming retryable by assumption.
        return { publicationPlanId, lifecycle: null };
    }
    if (lifecycle === null || typeof lifecycle !== "object" || Array.isArray(lifecycle)) return null;
    const dispatchToken = (lifecycle as { dispatchToken?: unknown }).dispatchToken;
    const result = (lifecycle as { result?: unknown }).result;
    if ((dispatchToken !== null && typeof dispatchToken !== "string")
        || (result !== null && !ReviewCommentPublicationTransportResultV1Schema.safeParse(result).success)) {
        return null;
    }
    return {
        publicationPlanId,
        lifecycle: {
            dispatchToken,
            result: result === null ? null : ReviewCommentPublicationTransportResultV1Schema.parse(result),
        },
    };
}

/** Whether a send still shows what the comment says: nothing was edited after it. */
function isPublishedTextCurrent(publishedAt: number, edits: ReviewCommentStoredSourceV1["structural"]["editHistory"]): boolean {
    return publishedAt >= (edits.at(-1)?.editedAt ?? 0);
}

function publicationResultOutcomes(result: ReviewCommentPublicationTransportResultV1 | null): Readonly<{
    entries: readonly (ReviewCommentPublicationTransportResultV1["entries"][number]["outcome"] | null)[];
    verdict: ReviewCommentPublicationVerdictOutcome | null;
}> {
    return {
        entries: result?.entries.map((entry) => entry.outcome) ?? [],
        verdict: result === null || "kind" in result.verdict ? null : result.verdict.outcome,
    };
}

function classifyPublicationClaims(
    params: ReviewCommentStorePublicationClaimParams,
    claims: readonly (ReviewCommentStoredPublicationClaim | undefined)[],
): Readonly<{ origin: ReviewCommentStoredPublicationClaim | undefined; owned: readonly number[]; replaced: ReadonlySet<number>; reused: ReadonlySet<number> }> {
    let origin: ReviewCommentStoredPublicationClaim | undefined;
    let missing = false;
    const owned: number[] = [];
    const replaced = new Set<number>();
    const reused = new Set<number>();
    const conflict = () => new ReviewCommentOperationError(
        "review_comment_idempotency_conflict",
        "A review comment is already claimed by a different publication plan",
    );
    claims.forEach((claim, index) => {
        if (claim === undefined) {
            missing = true;
            owned.push(index);
        } else if (claim.publicationPlanId === params.publicationPlanId) {
            if (origin && stringifyJson(origin.lifecycle) !== stringifyJson(claim.lifecycle)) throw conflict();
            origin = claim;
            owned.push(index);
        } else {
            const entry = params.entries[index];
            const lifecycle = claim.lifecycle;
            const at = lifecycle?.dispatchToken === null ? lifecycle.result?.entries.findIndex(previous =>
                previous.happierCommentId === entry?.commentId
                && previous.publicationCorrelationId === entry.publicationCorrelationId) ?? -1 : -1;
            const instruction = lifecycle?.result && at >= 0 ? publicationClaimInstructions({
                entryCount: lifecycle.result.entries.length, hasVerdict: false, lifecycle, allowDispatch: true,
            }).entries[at] : undefined;
            if (instruction === "dispatch" && params.settlement === undefined) {
                // The earlier plan could send this entry again, so nothing of it is at the forge.
                replaced.add(index);
                owned.push(index);
            } else if (instruction === "confirmed" && params.verdictPublicationCorrelationId !== null) {
                // A complete prior Review may lend its settled entry, but its sealed result
                // is bound to that plan. The forge reconciles the stable provider marker.
                reused.add(index);
            } else throw conflict();
        }
    });
    if (origin && (missing || replaced.size > 0)) throw conflict();
    return { origin, owned, replaced, reused };
}

function publicationClaimInstructions(params: Readonly<{
    entryCount: number;
    hasVerdict: boolean;
    lifecycle: ReviewCommentStoredPublicationLifecycle | null;
    allowDispatch: boolean;
    reused?: ReadonlySet<number>;
}>): ReviewCommentStorePublicationClaimResult["instructions"] {
    const outcomes = publicationResultOutcomes(params.lifecycle?.result ?? null);
    const activeOrUnknown = params.lifecycle === null || params.lifecycle.dispatchToken !== null;
    const hasUncertain = outcomes.entries.some((outcome) => outcome?.kind === "uncertain")
        || outcomes.verdict?.kind === "uncertain";
    const entryInstruction = (index: number): ReviewCommentPublicationDispatchInstructionV1 => {
        const outcome = outcomes.entries[index] ?? null;
        if (outcome?.kind === "published") return "confirmed";
        if (params.reused?.has(index)) return "reconcile";
        if (activeOrUnknown) return "reconcile";
        if (hasUncertain) return outcome?.kind === "uncertain" ? "reconcile" : "held";
        return params.allowDispatch ? "dispatch" : "held";
    };
    const verdictInstruction = (): ReviewCommentPublicationDispatchInstructionV1 | null => {
        if (!params.hasVerdict) return null;
        const outcome = outcomes.verdict;
        if (outcome?.kind === "published") return "confirmed";
        if (activeOrUnknown) return "reconcile";
        if (hasUncertain) return outcome?.kind === "uncertain" ? "reconcile" : "held";
        return params.allowDispatch ? "dispatch" : "held";
    };
    return {
        entries: Array.from({ length: params.entryCount }, (_, index) => entryInstruction(index)),
        verdict: verdictInstruction(),
    };
}

function publicationClaimResult(params: Readonly<{
    publicationPlanId: string;
    entryCount: number;
    hasVerdict: boolean;
    lifecycle: ReviewCommentStoredPublicationLifecycle | null;
    allowDispatch: boolean;
    reused?: ReadonlySet<number>;
}>): ReviewCommentStorePublicationClaimResult {
    const instructions = publicationClaimInstructions(params);
    const hasDispatch = instructions.entries.includes("dispatch") || instructions.verdict === "dispatch";
    return {
        disposition: hasDispatch ? "dispatch" : "reconcile",
        dispatchToken: hasDispatch ? params.lifecycle?.dispatchToken ?? null : null,
        publicationPlanId: params.publicationPlanId,
        instructions,
        priorResult: params.lifecycle?.result ?? null,
    };
}

function initialPublicationClaimResult(params: Readonly<{
    publicationPlanId: string;
    dispatchToken: string;
    entryCount: number;
    hasVerdict: boolean;
    reused: ReadonlySet<number>;
}>): ReviewCommentStorePublicationClaimResult {
    return {
        disposition: "dispatch",
        dispatchToken: params.dispatchToken,
        publicationPlanId: params.publicationPlanId,
        instructions: {
            entries: Array.from({ length: params.entryCount }, (_, index) =>
                params.reused.has(index) ? "reconcile" as const : "dispatch" as const),
            verdict: params.hasVerdict ? "dispatch" : null,
        },
        priorResult: null,
    };
}

function samePublishedOutcome(
    previous: ReviewCommentPublicationTransportResultV1["entries"][number]["outcome"],
    candidate: ReviewCommentPublicationTransportResultV1["entries"][number]["outcome"],
): boolean {
    return previous.kind === "published"
        && candidate.kind === "published"
        && previous.externalRefTag === candidate.externalRefTag;
}

function mergePublicationResult(params: Readonly<{
    previous: ReviewCommentPublicationTransportResultV1 | null;
    candidate: ReviewCommentPublicationTransportResultV1;
    mayRelease: boolean;
    mayResolveUncertainFailure: boolean;
}>): ReviewCommentPublicationTransportResultV1 {
    const previous = params.previous;
    const entries = params.candidate.entries.map((candidate, index) => {
        const prior = previous?.entries[index];
        if (prior?.outcome.kind === "published") {
            if (!samePublishedOutcome(prior.outcome, candidate.outcome)) {
                throw new ReviewCommentOperationError(
                    "review_comment_idempotency_conflict",
                    "A confirmed publication effect cannot be changed",
                );
            }
            return prior;
        }
        if (params.mayRelease || candidate.outcome.kind === "published") return candidate;
        if (params.mayResolveUncertainFailure
            && prior?.outcome.kind === "uncertain"
            && candidate.outcome.kind === "failed") {
            return candidate;
        }
        if (prior !== undefined) return prior;
        return { ...candidate, outcome: { kind: "uncertain" as const } };
    });
    let verdict: ReviewCommentPublicationTransportResultV1["verdict"];
    if ("kind" in params.candidate.verdict) {
        verdict = params.candidate.verdict;
    } else {
        const prior = previous !== null && !("kind" in previous.verdict)
            ? previous.verdict
            : null;
        if (prior?.outcome.kind === "published") {
            const candidate = params.candidate.verdict.outcome;
            const priorRef = prior.outcome.externalRefTag;
            const candidateRef = candidate.kind === "published" ? candidate.externalRefTag : undefined;
            if (candidate.kind !== "published" || priorRef !== candidateRef) {
                throw new ReviewCommentOperationError(
                    "review_comment_idempotency_conflict",
                    "A confirmed publication verdict cannot be changed",
                );
            }
            verdict = prior;
        } else if (params.mayRelease || params.candidate.verdict.outcome.kind === "published") {
            verdict = params.candidate.verdict;
        } else if (params.mayResolveUncertainFailure
            && prior?.outcome.kind === "uncertain"
            && params.candidate.verdict.outcome.kind === "failed") {
            verdict = params.candidate.verdict;
        } else if (prior !== null) {
            verdict = prior;
        } else {
            verdict = {
                ...params.candidate.verdict,
                outcome: {
                    kind: "uncertain",
                    ...(params.candidate.verdict.outcome.kind === "uncertain"
                        ? params.candidate.verdict.outcome
                        : {}),
                },
            };
        }
    }
    return ReviewCommentPublicationTransportResultV1Schema.parse({
        publicationPlanId: params.candidate.publicationPlanId,
        entries,
        verdict,
    });
}

function storageMode(params: { storageMode?: "plain" | "e2ee" }): "plain" | "e2ee" {
    return params.storageMode ?? "plain";
}

function bytesEqual(left: Uint8Array | null, right: Uint8Array | null): boolean {
    if (left === null || right === null) return left === right;
    if (left.byteLength !== right.byteLength) return false;
    return Buffer.from(left.buffer, left.byteOffset, left.byteLength).equals(
        Buffer.from(right.buffer, right.byteOffset, right.byteLength),
    );
}

function accountEncryptionCurrentnessMatches(
    expected: AccountEncryptionCurrentness,
    actual: AccountEncryptionCurrentness,
): boolean {
    return expected.encryptionMode === actual.encryptionMode
        && bytesEqual(expected.contentPublicKey, actual.contentPublicKey)
        && bytesEqual(
            expected.contentPublicKeySignature,
            actual.contentPublicKeySignature,
        )
        && expected.contentPublicKeyFingerprint
            === actual.contentPublicKeyFingerprint;
}

async function assertReviewCommentAccountWriteCurrentnessInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        storageMode: "plain" | "e2ee";
        accountVersion?: number;
        accountEncryptionCurrentness?: AccountEncryptionCurrentness;
    }>,
) {
    const fence = await acquireAccountEncryptionTransitionFenceInTx(
        tx,
        params.accountId, "content",
    );
    // Account.seq tracks all Account changes, including unrelated Session
    // activity. The locked persisted mode and key binding own this admission.
    if (
        fence.status !== "ready"
        || fence.account.currentness.encryptionMode !== params.storageMode
        || (
            params.accountEncryptionCurrentness
            && !accountEncryptionCurrentnessMatches(
                params.accountEncryptionCurrentness,
                fence.account.currentness,
            )
        )
    ) {
        throw new ReviewCommentOperationError(
            "review_comment_encryption_mode_mismatch",
            "Review-comment Account encryption state changed before persistence",
        );
    }
    return fence;
}

function parseStoredEnvelope(value: unknown, fieldName: string): StoredJsonContentEnvelope {
    const parsed = StoredJsonContentEnvelopeSchema.safeParse(value);
    if (!parsed.success) {
        throw new Error(`Invalid review-comment ${fieldName} envelope`);
    }
    return parsed.data;
}


function assertEnvelopeStorageMode(params: Readonly<{
    envelope: StoredJsonContentEnvelope;
    fieldName: string;
    storageMode: "plain" | "e2ee";
}>): void {
    const envelopeMode = params.envelope.t === "encrypted" ? "e2ee" : "plain";
    if (envelopeMode === params.storageMode) return;
    throw new ReviewCommentOperationError(
        "review_comment_encryption_mode_mismatch",
        `Review comment ${params.fieldName} envelope does not match ${params.storageMode} storage mode`,
    );
}


function decodeStoredEnvelope(value: string, fieldName: string): unknown {
    const envelope = parseStoredEnvelope(parseJson(value), fieldName);
    return envelope.t === "plain" ? envelope.v : envelope;
}

function toNumber(value: number | bigint): number {
    return typeof value === "bigint" ? Number(value) : value;
}


function rowToComment(row: ReviewCommentRow): ReviewCommentV1 {
    const source = rowToSource(row);
    if (source.source.layout === "canonical_v1") {
        const opened = openStoredReviewCommentV1({ stored: { v: 1, structural: source.structural,
            sensitiveEnvelope: source.source.envelope }, mode: "plain" });
        if (opened.status !== "available") throw new ReviewCommentOperationError("review_comment_encryption_mode_mismatch", "Review comment requires canonical client opening");
        return opened.comment;
    }
    if (source.source.sourceMode !== "plain") throw new ReviewCommentOperationError("review_comment_encryption_mode_mismatch", "Review comment requires canonical client opening");
    return ReviewCommentV1Schema.parse({
        v: 1,
        id: row.id,
        accountId: row.account_id,
        reviewId: row.review_id ?? undefined,
        roundOrdinal: row.round_ordinal == null ? undefined : toNumber(row.round_ordinal),
        projectId: row.project_id ?? undefined,
        workspace: row.workspace_json ? parseJson(row.workspace_json) : undefined,
        workspaceId: row.workspace_id ?? undefined,
        sessionId: row.session_id ?? undefined,
        runId: row.run_id ?? undefined,
        engineId: row.engine_id ?? undefined,
        findingId: row.finding_id ?? undefined,
        findingIdentity: row.finding_identity ?? undefined,
        findingSeverity: row.finding_severity ?? undefined,
        reviewedFingerprint: row.reviewed_fingerprint ?? undefined,
        reviewTriageStatus: row.review_triage_status ?? undefined,
        anchor: parseJson(row.anchor_json),
        snapshot: decodeStoredEnvelope(row.snapshot_envelope_json, "snapshot"),
        body: decodeStoredEnvelope(row.body_envelope_json, "body"),
        bodyVersion: toNumber(row.body_version),
        edits: parseJson(row.edits_json),
        author: parseJson(row.author_json),
        state: row.state,
        flags: parseJson(row.flags_json),
        dispositions: parseJson(row.dispositions_json),
        parentCommentId: row.parent_comment_id ?? undefined,
        threadId: row.thread_id,
        evidence: row.evidence_json ? parseJson(row.evidence_json) : undefined,
        transitions: parseJson(row.transitions_json),
        tombstone: row.tombstone_json ? parseJson(row.tombstone_json) : undefined,
        fingerprint: row.fingerprint_json ? parseJson(row.fingerprint_json) : undefined,
        linkedRefs: row.linked_refs_json ? parseJson(row.linked_refs_json) : undefined,
        suggestedFix: row.suggested_fix_json ? parseJson(row.suggested_fix_json) : undefined,
        metadata: row.metadata_json ? parseJson(row.metadata_json) : undefined,
        createdAt: toNumber(row.created_at),
        updatedAt: toNumber(row.updated_at),
        serverRevision: toNumber(row.server_revision),
    });
}

function rowToEvent(row: ReviewCommentEventRow): ReviewCommentEventV1 {
    const structuralEvent = ReviewCommentEventV1Schema.parse({
        eventId: row.event_id,
        commentId: row.comment_id,
        accountId: row.account_id,
        reviewId: row.review_id ?? undefined,
        projectId: row.project_id ?? undefined,
        workspace: row.workspace_json ? parseJson(row.workspace_json) : undefined,
        eventKind: row.event_kind,
        actor: parseJson(row.actor_json),
        createdAt: toNumber(row.created_at),
        serverRevision: toNumber(row.server_revision),
        bulkActionId: row.bulk_action_id ?? undefined,
        authorDeviceId: row.author_device_id ?? undefined,
        clientLamport: row.client_lamport == null ? undefined : toNumber(row.client_lamport),
        event: row.client_mutation_id
            ? { clientMutationId: row.client_mutation_id }
            : {},
    });
    const rawEnvelope = parseJson(row.event_envelope_json);
    const bound = BoundReviewCommentEventSensitiveEnvelopeV1Schema.safeParse(rawEnvelope);
    if (!bound.success) {
        return ReviewCommentEventV1Schema.parse({
            ...structuralEvent,
            event: decodeStoredEnvelope(row.event_envelope_json, "event"),
        });
    }
    return decodeReviewCommentEventSensitiveFromStorage({
        event: structuralEvent,
        stored: bound.data,
    });
}


function canonicalCommentValues(comment: ReviewCommentStructuralV1, envelope: StoredJsonContentEnvelope, mode: "plain" | "e2ee") {
    assertEnvelopeStorageMode({ envelope, fieldName: "sensitive", storageMode: mode });
    const canonical = buildReviewCommentCanonicalStorageValues({ structural: comment, targetSensitiveEnvelope: envelope });
    return {
        ...canonical,
        flagsJson: stringifyJson(comment.flags),
        anchorFilePath: null,
        anchorFolderPath: null,
        authorJson: stringifyJson(comment.author),
        dispositionsJson: stringifyJson(comment.dispositions),
    };
}

function rowToSource(row: ReviewCommentRow): ReviewCommentStoredSourceV1 {
    return { structural: buildReviewCommentStructuralFromStorageRow(row), source: readReviewCommentMigrationSourceFromStorageRow(row) };
}

function canonicalSource(params: Pick<ReviewCommentCanonicalCommitParams, "comment" | "sensitiveEnvelope">): ReviewCommentStoredSourceV1 {
    return { structural: params.comment, source: { v: 1, layout: "canonical_v1", envelope: params.sensitiveEnvelope } };
}

async function openPlainSource(source: ReviewCommentStoredSourceV1): Promise<ReviewCommentV1> {
    const opened = await openReviewCommentSensitiveMigrationSourceV1(source);
    if (opened.status !== "available") throw new ReviewCommentOperationError("review_comment_encryption_mode_mismatch", "Review comment requires canonical client opening");
    return opened.comment;
}

function canonicalizePlainCommit(params: ReviewCommentStoreCommitParams): ReviewCommentCanonicalCommitParams {
    if (storageMode(params) !== "plain") throw new ReviewCommentOperationError("review_comment_encryption_mode_mismatch", "Encrypted comments require the canonical record transport");
    const split = splitReviewCommentV1(params.comment);
    return { ...params, comment: split.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: "plain" }) };
}

/** Mutation ids are Account-wide; a repeat is the same request in the same Review. */
function assertSameCreateRequest(
    existing: Readonly<{ requestFingerprint: string | null; reviewId?: string | null }>,
    request: Readonly<{ createRequestFingerprint: string; comment?: Pick<ReviewCommentStructuralV1, "reviewId"> }>,
): void {
    if (existing.requestFingerprint !== request.createRequestFingerprint
        || (existing.reviewId ?? null) !== (request.comment?.reviewId ?? null)) {
        throw new ReviewCommentOperationError(
            "review_comment_idempotency_conflict",
            "Review comment create mutation was already used for a different request",
        );
    }
}

function resolveCanonicalCreateReplay(
    row: ReviewCommentRow,
    request: Pick<CreateLookup, "createRequestFingerprint" | "comment">,
): ReviewCommentCanonicalCreateResult {
    assertSameCreateRequest({ requestFingerprint: row.create_request_fingerprint, reviewId: row.review_id }, request);
    return { comment: rowToSource(row), replayed: true };
}

function findingScopeKey(comment: Pick<ReviewCommentStructuralV1, "reviewId" | "findingIdentity" | "parentCommentId" | "workspace" | "projectId" | "sessionId">): string | null {
    if (!comment.findingIdentity || comment.parentCommentId) return null;
    return createHash("sha256").update(JSON.stringify(reviewCommentFindingScopeV1(comment))).digest("hex");
}

function findingLookupQuery(accountId: string, key: string, comment?: ReviewCommentStructuralV1): PrismaTypes.Sql {
    if (comment?.reviewId) return Prisma.sql`SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)} FROM review_comments WHERE review_id = ${comment.reviewId} AND finding_identity = ${comment.findingIdentity} AND parent_comment_id IS NULL LIMIT 1`;
    return Prisma.sql`SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)} FROM review_comments WHERE account_id = ${accountId} AND finding_scope_key = ${key} LIMIT 1`;
}

function commentAccessPredicate(
    params: Readonly<{ accountId: string; reviewAccess?: ReviewAccessCapability }> | Readonly<{ accountId?: never; reviewAccess: ReviewAccessCapability }>,
    table?: 'review_comments',
): PrismaTypes.Sql {
    const reviewId = Prisma.raw(table ? `${table}.review_id` : 'review_id');
    const accountId = Prisma.raw(table ? `${table}.account_id` : 'account_id');
    return params.reviewAccess ? Prisma.sql`${reviewId} = ${params.reviewAccess.reviewId}`
        : Prisma.sql`${accountId} = ${params.accountId} AND ${reviewId} IS NULL`;
}

function createMutationLookupQuery(accountId: string, createClientMutationId: string): PrismaTypes.Sql {
    return Prisma.sql`
        SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)}
        FROM review_comments
        WHERE account_id = ${accountId} AND create_client_mutation_id = ${createClientMutationId}
        LIMIT 1
    `;
}

function appearanceSourceKey(appearance: ReviewCommentAppearanceInputV1): string {
    return createHash("sha256").update(JSON.stringify([appearance.runId, appearance.reviewerId, appearance.machineId ?? null, appearance.sessionId ?? null])).digest("hex");
}

async function recordAppearanceInTx(tx: Tx, appearance: ReviewCommentAppearanceV1, publish = true, publisher = publishReviewCommentChangeInTx): Promise<void> {
    const sourceKey = appearanceSourceKey(appearance);
    const insert = Prisma.sql`INSERT INTO review_comment_appearances (review_id, comment_id, round_ordinal, source_key, run_id, reviewer_id, machine_id, session_id)
        VALUES (${appearance.reviewId}, ${appearance.commentId}, ${appearance.roundOrdinal}, ${sourceKey}, ${appearance.runId}, ${appearance.reviewerId}, ${appearance.machineId ?? null}, ${appearance.sessionId ?? null})`;
    const inserted = await tx.$executeRaw(getDbProviderFromEnv(process.env, "postgres") === "mysql"
        // The Review publication lock serializes appearance writers. Avoid MySQL's
        // FOUND_ROWS no-op update count, which would publish an unchanged replay.
        ? Prisma.sql`INSERT INTO review_comment_appearances (review_id, comment_id, round_ordinal, source_key, run_id, reviewer_id, machine_id, session_id)
            SELECT ${appearance.reviewId}, ${appearance.commentId}, ${appearance.roundOrdinal}, ${sourceKey}, ${appearance.runId}, ${appearance.reviewerId}, ${appearance.machineId ?? null}, ${appearance.sessionId ?? null}
            WHERE NOT EXISTS (SELECT 1 FROM review_comment_appearances
                WHERE comment_id = ${appearance.commentId} AND round_ordinal = ${appearance.roundOrdinal} AND source_key = ${sourceKey})`
        : Prisma.sql`${insert} ON CONFLICT (comment_id, round_ordinal, source_key) DO NOTHING`);
    if (inserted > 0 && publish) {
        const rows = await tx.$queryRaw<ReviewCommentAppearanceChangeRow[]>(Prisma.sql`
            SELECT id, review_id, server_revision, state, review_triage_status,
                (SELECT COUNT(*) FROM review_comment_appearances WHERE comment_id = ${appearance.commentId}) AS appearance_count
            FROM review_comments WHERE id = ${appearance.commentId} LIMIT 1`);
        if (rows[0]) await publisher(tx, appearanceChangeComment(rows[0]), toNumber(rows[0].appearance_count));
    }
}

/** Changed Review facts use the Artifact audience and its typed Review-kind invalidation. */
export async function publishReviewChangeInTx(tx: Tx, input: Readonly<{
    reviewId: string;
    commentChanges?: ReviewCommentChangesHintV1['changes'];
}>): Promise<readonly string[]> {
    const accountIds = await resolveArtifactAudienceInTx(tx, input.reviewId);
    const metadata = input.commentChanges && await tx.reviewMetadata.findUnique({
        where: { artifactId: input.reviewId }, select: { projectSourceId: true, workflowId: true },
    });
    const reviewScope = metadata ? { v: 1, ...metadata } satisfies ReviewChangeScopeV1 : undefined;
    await markAccountsChanged(tx, { accountIds, kind: 'artifact', entityId: input.reviewId,
        hint: { artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
            ...(reviewScope ? { reviewScope } : {}),
            ...(input.commentChanges ? { reviewComments: { v: 1, changes: input.commentChanges } } : {}) } });
    return accountIds;
}

type ReviewCommentChangeComment = Pick<ReviewCommentStructuralV1, 'id' | 'reviewId' | 'serverRevision' | 'state' | 'reviewTriageStatus'>;
type ReviewCommentAppearanceChangeRow = Pick<ReviewCommentRow, 'id' | 'review_id' | 'server_revision' | 'state' | 'review_triage_status'> & {
    appearance_count: number | bigint;
};

function appearanceChangeComment(row: ReviewCommentAppearanceChangeRow): ReviewCommentChangeComment {
    return { id: row.id, reviewId: row.review_id ?? undefined, serverRevision: toNumber(row.server_revision),
        state: ReviewCommentV1Schema.shape.state.parse(row.state),
        reviewTriageStatus: ReviewCommentV1Schema.shape.reviewTriageStatus.parse(row.review_triage_status ?? undefined) };
}

function reviewCommentChangeHint(comment: ReviewCommentChangeComment, appearanceCount?: number): ReviewCommentChangesHintV1['changes'][number] {
    return {
        commentId: comment.id, serverRevision: comment.serverRevision, state: comment.state,
        ...(comment.reviewTriageStatus ? { reviewTriageStatus: comment.reviewTriageStatus } : {}),
        ...(appearanceCount === undefined ? {} : { appearanceCount }),
    };
}

async function publishReviewCommentChangeInTx(tx: Tx, comment: ReviewCommentChangeComment, appearanceCount?: number): Promise<void> {
    if (!comment.reviewId) return;
    await publishReviewChangeInTx(tx, { reviewId: comment.reviewId, commentChanges: [reviewCommentChangeHint(comment, appearanceCount)] });
}

/** Structural membership lookup for the Artifact admission owner; this grants no access. */
export async function readReviewCommentReviewIds(commentIds: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
    if (commentIds.length === 0) return new Map();
    const rows = await db.$queryRaw<Array<{ id: string; review_id: string | null }>>(Prisma.sql`SELECT id, review_id FROM review_comments WHERE id IN (${Prisma.join(commentIds)})`);
    return new Map(rows.map((row) => [row.id, row.review_id]));
}

export async function readReviewCommentReviewId(commentId: string): Promise<string | null> {
    return (await readReviewCommentReviewIds([commentId])).get(commentId) ?? null;
}

export function createInMemoryReviewCommentStore(): ReviewCommentStore {
    const appearances = new Map<string, ReviewCommentAppearanceV1>();
    const recordAppearance = async (appearance: ReviewCommentAppearanceV1) => {
        appearances.set(JSON.stringify([appearance.reviewId, appearance.commentId, appearance.roundOrdinal, appearanceSourceKey(appearance)]), appearance);
    };
    const comments = new Map<string, ReviewCommentStructuralV1>();
    const sources = new Map<string, ReviewCommentStoredSourceV1>();
    const events = new Map<string, ReviewCommentEventV1[]>();
    const creates = new Map<string, Readonly<{ commentId: string; requestFingerprint: string }>>();
    const publicationClaims = new Map<string, ReviewCommentStoredPublicationClaim>();
    const projectAppearances = (items: readonly ReviewCommentStoredSourceV1[]) => {
        const grouped = new Map<string, ReviewCommentAppearanceInputV1[]>();
        for (const { reviewId: _reviewId, commentId, ...appearance } of appearances.values()) {
            const group = grouped.get(commentId) ?? [];
            group.push(appearance);
            grouped.set(commentId, group);
        }
        return items.map(item => item.structural.reviewId ? { ...item, structural: { ...item.structural, appearances: grouped.get(item.structural.id) ?? [] } } : item);
    };
    const readSource = (params: ReviewCommentStoreCommentParams) => {
        const item = sources.get(`${params.reviewAccess?.ownerAccountId ?? params.accountId}:${params.commentId}`);
        return item && (params.reviewAccess ? item.structural.reviewId === params.reviewAccess.reviewId : !item.structural.reviewId) ? item : null;
    };
    const getSources = async (params: ReviewCommentStoreCommentsParams) => projectAppearances(
        [...new Set(params.commentIds)].flatMap(commentId => {
            const source = readSource({ ...params, commentId });
            return source ? [source] : [];
        }));
    const getSource = async (params: ReviewCommentStoreCommentParams) => {
        return (await getSources({ ...params, commentIds: [params.commentId] }))[0] ?? null;
    };
    function findCreate(params: Readonly<{ reviewAccess?: ReviewAccessCapability; accountId: string; createClientMutationId: string; createRequestFingerprint: string; structural?: ReviewCommentStructuralV1 }>) {
        const existing = creates.get(`${params.reviewAccess?.ownerAccountId ?? params.accountId}:${params.createClientMutationId}`);
        if (existing) {
            const source = sources.get(`${params.reviewAccess?.ownerAccountId ?? params.accountId}:${existing.commentId}`) ?? null;
            assertSameCreateRequest({ requestFingerprint: existing.requestFingerprint, reviewId: source?.structural.reviewId },
                { createRequestFingerprint: params.createRequestFingerprint, comment: params.structural });
            return source;
        }
        const key = params.structural ? findingScopeKey(params.structural) : null;
        return key ? [...sources.values()].find((item) => (params.structural?.reviewId || item.structural.accountId === params.accountId) && findingScopeKey(item.structural) === key) ?? null : null;
    }
    function persistCommit(params: ReviewCommentCanonicalCommitParams) {
        if (params.parentCurrentness && [...sources.values()].find((item) => item.structural.id === params.parentCurrentness!.commentId)?.structural.serverRevision !== params.parentCurrentness.serverRevision) throw new ReviewCommentOperationError("review_comment_conflict", "Review comment parent revision is stale");
        const key = `${params.comment.accountId}:${params.comment.id}`;
        const existing = sources.get(key);
        if ((existing && existing.structural.serverRevision !== params.comment.serverRevision - 1) || (!existing && params.comment.serverRevision !== 1)) throw new ReviewCommentOperationError("review_comment_conflict", "Review comment revision is stale");
        canonicalCommentValues(params.comment, params.sensitiveEnvelope, storageMode(params));
        const storedEvent = bindReviewCommentEventSensitiveForStorage({ event: params.event, requestBinding: params.requestBinding, eventEnvelope: params.eventEnvelope, storageMode: storageMode(params) });
        comments.set(key, params.comment);
        sources.set(key, canonicalSource(params));
        events.set(key, [...(events.get(key) ?? []), decodeReviewCommentEventSensitiveFromStorage({ event: params.event, stored: storedEvent })]);
    }
    async function persistCreate(params: ReviewCommentCanonicalCreateParams): Promise<ReviewCommentCanonicalCreateResult> {
        const replay = findCreate({ ...params, structural: params.comment });
        if (replay) {
            if (params.appearance && replay.structural.reviewId) await recordAppearance({ ...params.appearance, reviewId: replay.structural.reviewId, commentId: replay.structural.id });
            return { comment: replay, replayed: true };
        }
        persistCommit(params);
        creates.set(`${params.reviewAccess?.ownerAccountId ?? params.accountId}:${params.createClientMutationId}`, { commentId: params.comment.id, requestFingerprint: params.createRequestFingerprint });
        if (params.appearance && params.comment.reviewId) await recordAppearance({ ...params.appearance, reviewId: params.comment.reviewId, commentId: params.comment.id });
        return { comment: canonicalSource(params), replayed: false };
    }
    return {
        recordAppearance,
        async listAppearances(params) { return [...appearances.values()].filter((item) => item.reviewId === params.reviewId && (params.roundOrdinal === undefined || item.roundOrdinal === params.roundOrdinal)); },
        getSource,
        getSources,
        findCreates: async (params) => params.map(({ comment, ...item }) => {
            try { return findCreate({ ...item, structural: comment }); }
            catch (error) {
                if (!(error instanceof ReviewCommentOperationError)) throw error;
                return { error };
            }
        }),
        createCanonical: persistCreate,
        commitCanonical: async (params) => persistCommit(params),
        createCanonicalBatch: async (params, replayAppearances = []) => {
            const results: ReviewCommentCanonicalBatchResult<ReviewCommentCanonicalCreateResult>[] = [];
            for (const item of params) {
                try { results.push(await persistCreate(item)); }
                catch (error) { if (!(error instanceof ReviewCommentOperationError)) throw error; results.push({ error }); }
            }
            for (const appearance of replayAppearances) await recordAppearance(appearance);
            return results;
        },
        commitCanonicalBatch: async (params) => params.map(item => {
            try { persistCommit(item); return { comment: canonicalSource(item) }; }
            catch (error) { if (!(error instanceof ReviewCommentOperationError)) throw error; return { error }; }
        }),
        async listSources(params) {
            if (params.filters.filePath || params.filters.folderPath || params.filters.severity || params.filters.taxonomyIds?.length) throw new ReviewCommentOperationError("review_comment_invalid_filter", "Sensitive filters require client-side opening");
            const visible = projectAppearances([...sources.values()].filter((item) => params.reviewAccess ? item.structural.reviewId === params.reviewAccess.reviewId : !item.structural.reviewId && item.structural.accountId === params.accountId));
            const result = applyReviewCommentListQuery(visible.map((item) => ({ ...item.structural, anchor: {} })), params.filters);
            const byId = new Map(visible.map(item => [item.structural.id, item]));
            return { items: result.items.map((item) => byId.get(item.id)!), cursor: result.cursor };
        },
        async get(params) { const item = await getSource(params); return item ? await openPlainSource(item) : null; },
        async list(params) {
            const opened = await Promise.all(projectAppearances([...sources.values()].filter((item) => params.reviewAccess ? item.structural.reviewId === params.reviewAccess.reviewId : !item.structural.reviewId && item.structural.accountId === params.accountId)).map(openPlainSource));
            return applyReviewCommentListQuery(opened, params.filters);
        },
        async listEvents(params) {
            const source = await getSource(params);
            return source ? events.get(`${source.structural.accountId}:${params.commentId}`) ?? [] : [];
        },
        async create(params) {
            const result = await persistCreate({ ...canonicalizePlainCommit(params), createClientMutationId: params.createClientMutationId, createRequestFingerprint: params.createRequestFingerprint });
            return { comment: await openPlainSource(result.comment), replayed: result.replayed };
        },
        async commit(params) { await persistCommit(canonicalizePlainCommit(params)); },
        async claimPublicationDispatch(params) {
            const claimKeys = [
                ...params.entries.map((entry) => `${params.accountId}:${entry.commentId}:${params.targetKey}`),
                ...(params.verdictPublicationCorrelationId === null
                    ? []
                    : [`${params.accountId}:verdict:${params.verdictPublicationCorrelationId}`]),
            ];
            const { origin: first, owned, reused } = classifyPublicationClaims(params,
                claimKeys.map(claimKey => publicationClaims.get(claimKey)));
            const ownedKeys = owned.map(index => claimKeys[index]!);
            if (first) {
                if (params.settlement !== undefined) {
                    const lifecycle = first.lifecycle;
                    const mayRelease = params.settlement.dispatchToken !== null;
                    const mayResolveUncertainFailure = !mayRelease && lifecycle?.dispatchToken === null;
                    if (mayRelease && lifecycle?.dispatchToken !== params.settlement.dispatchToken) {
                        throw new ReviewCommentOperationError(
                            "review_comment_idempotency_conflict",
                            "The publication completion belongs to a stale dispatch",
                        );
                    }
                    const merged: ReviewCommentStoredPublicationLifecycle = {
                        dispatchToken: mayRelease
                            ? null
                            : lifecycle?.dispatchToken ?? null,
                        result: mergePublicationResult({
                            previous: lifecycle?.result ?? null,
                            candidate: params.settlement.result,
                            mayRelease,
                            mayResolveUncertainFailure,
                        }),
                    };
                    const settled = { publicationPlanId: params.publicationPlanId, lifecycle: merged };
                    ownedKeys.forEach((claimKey) => publicationClaims.set(claimKey, settled));
                    return publicationClaimResult({
                        publicationPlanId: params.publicationPlanId,
                        entryCount: params.entries.length,
                        hasVerdict: params.verdictPublicationCorrelationId !== null,
                        lifecycle: merged,
                        allowDispatch: false,
                        reused,
                    });
                }
                const current = publicationClaimResult({
                    publicationPlanId: params.publicationPlanId,
                    entryCount: params.entries.length,
                    hasVerdict: params.verdictPublicationCorrelationId !== null,
                    lifecycle: first.lifecycle,
                    allowDispatch: true,
                    reused,
                });
                if (current.disposition === "dispatch") {
                    const retried: ReviewCommentStoredPublicationClaim = {
                        publicationPlanId: params.publicationPlanId,
                        lifecycle: {
                            dispatchToken: params.dispatchToken,
                            result: first.lifecycle?.result ?? null,
                        },
                    };
                    ownedKeys.forEach((claimKey) => publicationClaims.set(claimKey, retried));
                    return { ...current, dispatchToken: params.dispatchToken };
                }
                return current;
            }
            if (params.settlement !== undefined) {
                throw new ReviewCommentOperationError(
                    "review_comment_idempotency_conflict",
                    "Publication completion has no matching dispatch claim",
                );
            }
            for (const expected of params.entries) {
                const comment = params.reviewAccess
                    ? [...comments.values()].find(item => item.id === expected.commentId && item.reviewId === params.reviewAccess!.reviewId)
                    : comments.get(`${params.accountId}:${expected.commentId}`);
                if (!comment || comment.serverRevision !== expected.serverRevision) {
                    throw new ReviewCommentOperationError(
                        "review_comment_conflict",
                        `Review comment changed before publication: ${expected.commentId}`,
                    );
                }
            }
            const claimed: ReviewCommentStoredPublicationClaim = {
                publicationPlanId: params.publicationPlanId,
                lifecycle: { dispatchToken: params.dispatchToken, result: null },
            };
            ownedKeys.forEach((claimKey) => publicationClaims.set(claimKey, claimed));
            return initialPublicationClaimResult({
                publicationPlanId: params.publicationPlanId,
                dispatchToken: params.dispatchToken,
                entryCount: params.entries.length,
                hasVerdict: params.verdictPublicationCorrelationId !== null,
                reused,
            });
        },
    };
}

function eventClientMutationId(event: ReviewCommentEventV1): string | null {
    const value = event.event.clientMutationId;
    return typeof value === "string" ? value : null;
}

function structuralJsonText(column: "author_json" | "flags_json", key: string): PrismaTypes.Sql {
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const field = Prisma.raw(column);
    if (provider === "sqlite") return Prisma.sql`json_extract(${field}, ${`$.${key}`})`;
    if (provider === "mysql") return Prisma.sql`JSON_UNQUOTE(JSON_EXTRACT(${field}, ${`$.${key}`}))`;
    return Prisma.sql`CAST(${field} AS jsonb)->>${key}`;
}

function activeCommentPredicates(): PrismaTypes.Sql[] {
    const redacted = structuralJsonText("flags_json", "redacted");
    return [
        Prisma.sql`state NOT IN ('resolved', 'dismissed') AND tombstone_json IS NULL`,
        getDbProviderFromEnv(process.env, "postgres") === "sqlite"
            ? Prisma.sql`COALESCE(${redacted}, 0) <> 1`
            : Prisma.sql`COALESCE(${redacted}, 'false') <> 'true'`,
    ];
}

function buildWhere(params: ReviewCommentStoreListParams): PrismaTypes.Sql[] {
    const filters = normalizeReviewCommentListFilters(params.filters);
    const where = [commentAccessPredicate(params)];
    if (filters.reviewId) where.push(Prisma.sql`review_id = ${filters.reviewId}`);
    if (filters.commentIds !== undefined) where.push(filters.commentIds.length > 0
        ? Prisma.sql`id IN (${Prisma.join(filters.commentIds)})` : Prisma.sql`1 = 0`);
    const byAppearance = Boolean(params.reviewAccess && (filters.roundOrdinal || filters.runId || filters.sessionId || filters.engineId));
    if (filters.roundOrdinal && !params.reviewAccess) where.push(Prisma.sql`1 = 0`);
    if (!byAppearance && filters.projectId) where.push(Prisma.sql`project_id = ${filters.projectId}`);
    if (!byAppearance && filters.workspace) where.push(Prisma.sql`workspace_json = ${stringifyJson({ machineId: filters.workspace.machineId, path: filters.workspace.path })}`);
    if (filters.workspaceId) where.push(Prisma.sql`workspace_id = ${filters.workspaceId}`);
    if (filters.findingSeverity) where.push(Prisma.sql`finding_severity = ${filters.findingSeverity}`);
    if (byAppearance) {
        const appearanceWhere = [Prisma.sql`appearance.review_id = ${params.reviewAccess!.reviewId}`];
        const attachedWhere = [Prisma.sql`review_id = ${params.reviewAccess!.reviewId} AND round_ordinal IS NOT NULL`];
        if (filters.roundOrdinal) attachedWhere.push(Prisma.sql`round_ordinal = ${filters.roundOrdinal}`);
        if (filters.runId) attachedWhere.push(Prisma.sql`run_id = ${filters.runId}`);
        if (filters.sessionId) attachedWhere.push(Prisma.sql`session_id = ${filters.sessionId}`);
        if (filters.engineId) attachedWhere.push(Prisma.sql`engine_id = ${filters.engineId}`);
        if (filters.workspace) attachedWhere.push(Prisma.sql`workspace_json = ${stringifyJson({ machineId: filters.workspace.machineId, path: filters.workspace.path })}`);
        if (filters.roundOrdinal) appearanceWhere.push(Prisma.sql`appearance.round_ordinal = ${filters.roundOrdinal}`);
        if (filters.runId) appearanceWhere.push(Prisma.sql`appearance.run_id = ${filters.runId}`);
        if (filters.sessionId) appearanceWhere.push(Prisma.sql`appearance.session_id = ${filters.sessionId}`);
        const appearanceRoot = filters.engineId
            ? Prisma.sql`JOIN review_comments root ON root.id = appearance.comment_id`
            : Prisma.empty;
        if (filters.engineId) appearanceWhere.push(Prisma.sql`(appearance.reviewer_id = ${filters.engineId} OR root.engine_id = ${filters.engineId})`);
        if (filters.workspace) appearanceWhere.push(Prisma.sql`appearance.machine_id = ${filters.workspace.machineId}`);
        where.push(Prisma.sql`id IN (SELECT id FROM review_comments WHERE ${Prisma.join(attachedWhere, ' AND ')}
            UNION SELECT appearance.comment_id FROM review_comment_appearances appearance ${appearanceRoot}
            WHERE ${Prisma.join(appearanceWhere, ' AND ')})`);
    } else {
        if (filters.sessionId) where.push(Prisma.sql`session_id = ${filters.sessionId}`);
        if (filters.runId) where.push(Prisma.sql`run_id = ${filters.runId}`);
        if (filters.engineId) where.push(Prisma.sql`engine_id = ${filters.engineId}`);
    }
    if (filters.states.length === 1) {
        where.push(Prisma.sql`state = ${filters.states[0]}`);
    } else if (filters.states.length > 1) {
        where.push(Prisma.sql`state IN (${Prisma.join(filters.states)})`);
    }
    if (!filters.includeHistory) where.push(...activeCommentPredicates());
    if (filters.authorKind) where.push(Prisma.sql`${structuralJsonText("author_json", "kind")} = ${filters.authorKind}`);
    if (filters.authorId) where.push(Prisma.sql`COALESCE(${structuralJsonText("author_json", "userId")}, ${structuralJsonText("author_json", "pluginId")}, ${structuralJsonText("author_json", "agentId")}, ${structuralJsonText("author_json", "runId")}) = ${filters.authorId}`);
    return where;
}

async function readCommentRows(params: ReviewCommentStoreListParams): Promise<ReviewCommentRow[]> {
    const filters = normalizeReviewCommentListFilters(params.filters);
    const position = readReviewCommentListCursorPosition(filters);
    const where = buildWhere(params);
    if (position) where.push(Prisma.sql`(updated_at < ${position.updatedAt}
        OR (updated_at = ${position.updatedAt} AND server_revision < ${position.serverRevision})
        OR (updated_at = ${position.updatedAt} AND server_revision = ${position.serverRevision} AND id < ${position.id}))`);
    return readMatchingCommentRows(db, where, Prisma.sql`LIMIT ${filters.limit + 1}`);
}

function readMatchingCommentRows(tx: Tx, where: readonly PrismaTypes.Sql[], limit = Prisma.empty): Promise<ReviewCommentRow[]> {
    return tx.$queryRaw<ReviewCommentRow[]>(Prisma.sql`
        SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)}
        FROM review_comments
        WHERE ${Prisma.join(where, " AND ")}
        ORDER BY updated_at DESC, server_revision DESC, id DESC
        ${limit}
    `);
}

export async function readAdmittedReviewFindingsInTx(tx: Tx, access: ReviewAccessCapability): Promise<ReviewFindingContent[] | undefined> {
    if (access.encryptionMode !== "plain") return undefined;
    const rows = await readMatchingCommentRows(tx, [
        commentAccessPredicate({ reviewAccess: access }),
        Prisma.sql`parent_comment_id IS NULL`,
        ...activeCommentPredicates(),
    ]);
    const findings: ReviewFindingContent[] = [];
    for (const row of rows) {
        let source: ReviewCommentStoredSourceV1;
        try {
            source = rowToSource(row);
        } catch {
            // An unreadable stored root makes the optional findings projection unavailable.
            return undefined;
        }
        const opened = await openReviewCommentSensitiveMigrationSourceV1(source);
        if (opened.status !== "available") return undefined;
        if (opened.comment.finding) findings.push(opened.comment.finding);
    }
    return findings;
}

async function sourcesWithAppearances(rows: readonly ReviewCommentRow[]): Promise<ReviewCommentStoredSourceV1[]> {
    const sources = rows.map(rowToSource);
    const ids = sources.filter(source => source.structural.reviewId).map(source => source.structural.id);
    if (ids.length === 0) return sources;
    const byComment = new Map<string, ReviewCommentAppearanceInputV1[]>();
    // Ordered SQLite findMany binds its implicit LIMIT and OFFSET as well as the ids.
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
        const appearances = await db.reviewCommentAppearance.findMany({ where: { commentId: { in: [...chunk] } },
            select: { commentId: true, roundOrdinal: true, runId: true, reviewerId: true, machineId: true, sessionId: true },
            orderBy: [{ roundOrdinal: 'asc' }, { sourceKey: 'asc' }] });
        for (const appearance of appearances) {
            const entries = byComment.get(appearance.commentId) ?? [];
            entries.push({ roundOrdinal: appearance.roundOrdinal, runId: appearance.runId, reviewerId: appearance.reviewerId,
                ...(appearance.machineId ? { machineId: appearance.machineId } : {}), ...(appearance.sessionId ? { sessionId: appearance.sessionId } : {}) });
            byComment.set(appearance.commentId, entries);
        }
    }
    return sources.map(source => source.structural.reviewId
        ? { ...source, structural: { ...source.structural, appearances: byComment.get(source.structural.id) ?? [] } } : source);
}

/** Marks what the reading Account published itself, at the comment's current version, from its own settled dispatches. */
async function sourcesWithOwnPublications(accountId: string, sources: readonly ReviewCommentStoredSourceV1[]): Promise<ReviewCommentStoredSourceV1[]> {
    const publishedAt = new Map<string, number>();
    // One publication writes the same settlement on each of its comments; read it once.
    const publishedByClaim = new Map<string, ReadonlySet<string>>();
    for (const chunk of portableQueryChunks({ values: sources.map(source => source.structural.id), bindingsPerValue: 1, fixedBindings: 3 })) {
        const correlations = await db.reviewCommentPublicationCorrelation.findMany({ where: { accountId, commentId: { in: [...chunk] } },
            select: { commentId: true, publicationCorrelationId: true, targetJson: true, createdAt: true } });
        for (const { commentId, publicationCorrelationId, targetJson, createdAt } of correlations) {
            let published = publishedByClaim.get(targetJson);
            if (!published) {
                published = new Set(parseStoredPublicationClaim(targetJson)?.lifecycle?.result?.entries
                    .filter(entry => entry.outcome.kind === "published").map(entry => entry.publicationCorrelationId));
                publishedByClaim.set(targetJson, published);
            }
            if (published.has(publicationCorrelationId)) {
                publishedAt.set(commentId!, Math.max(publishedAt.get(commentId!) ?? 0, Number(createdAt)));
            }
        }
    }
    return sources.map(source => isPublishedTextCurrent(publishedAt.get(source.structural.id) ?? -1, source.structural.editHistory)
        ? { ...source, structural: { ...source.structural, published: true as const } } : source);
}

export function createSqlReviewCommentStore(): ReviewCommentStore {
    async function getSources(params: ReviewCommentStoreCommentsParams): Promise<readonly ReviewCommentStoredSourceV1[]> {
        const rows: ReviewCommentRow[] = [];
        for (const ids of portableQueryChunks({ values: [...new Set(params.commentIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
            rows.push(...await db.$queryRaw<ReviewCommentRow[]>(Prisma.sql`SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)} FROM review_comments WHERE ${commentAccessPredicate(params)} AND id IN (${Prisma.join(ids)})`));
        }
        return sourcesWithAppearances(rows);
    }
    async function persistAppearance(appearance: ReviewCommentAppearanceV1): Promise<void> {
        await inTx(async (tx) => {
            await acquireArtifactPublicationLocksInTx(tx, appearance.reviewId);
            await recordAppearanceInTx(tx, appearance);
        });
    }

    function prepareCanonicalWrite(params: ReviewCommentCanonicalCommitParams) {
        const comment = params.comment;
        const event = params.event;
        const mode = storageMode(params);
        const values = canonicalCommentValues(comment, params.sensitiveEnvelope, mode);
        const eventEnvelopeJson = stringifyJson(bindReviewCommentEventSensitiveForStorage({
            event,
            requestBinding: params.requestBinding,
            eventEnvelope: params.eventEnvelope,
            storageMode: mode,
        }));
        return { comment, event, values, eventEnvelopeJson };
    }

    function canonicalCommentCreateData(prepared: ReturnType<typeof prepareCanonicalWrite>, identity?: Pick<ReviewCommentCanonicalCreateParams, 'createClientMutationId' | 'createRequestFingerprint'>) {
        const { comment, values } = prepared;
        const key = findingScopeKey(comment);
        const data = {
            id: comment.id,
            accountId: comment.accountId,
            reviewId: comment.reviewId,
            roundOrdinal: comment.roundOrdinal,
            projectId: comment.projectId ?? null,
            workspaceJson: stringifyOptionalJson(comment.workspace),
            findingIdentity: comment.findingIdentity,
            findingSeverity: comment.findingSeverity,
            reviewedFingerprint: comment.reviewedFingerprint,
            reviewTriageStatus: comment.reviewTriageStatus,
            findingScopeKey: comment.reviewId ? null : key,
            workspaceId: comment.workspaceId,
            sessionId: comment.sessionId,
            runId: comment.runId,
            engineId: comment.engineId,
            findingId: comment.findingId,
            createClientMutationId: identity?.createClientMutationId ?? null,
            createRequestFingerprint: identity?.createRequestFingerprint ?? null,
            threadId: comment.threadId,
            parentCommentId: comment.parentCommentId,
            state: comment.state,
            flagsJson: values.flagsJson,
            anchorJson: values.anchorJson,
            anchorFilePath: values.anchorFilePath,
            anchorFolderPath: values.anchorFolderPath,
            snapshotEnvelopeJson: values.snapshotEnvelopeJson,
            bodyEnvelopeJson: values.bodyEnvelopeJson,
            bodyVersion: comment.bodyVersion,
            authorJson: values.authorJson,
            editsJson: values.editsJson,
            dispositionsJson: values.dispositionsJson,
            evidenceJson: values.evidenceJson,
            transitionsJson: values.transitionsJson,
            fingerprintJson: values.fingerprintJson,
            linkedRefsJson: values.linkedRefsJson,
            suggestedFixJson: values.suggestedFixJson,
            metadataJson: values.metadataJson,
            tombstoneJson: values.tombstoneJson,
            serverRevision: comment.serverRevision,
            createdAt: BigInt(comment.createdAt),
            updatedAt: BigInt(comment.updatedAt),
        };
        return data;
    }

    function prepareCanonicalCreate(params: ReviewCommentCanonicalCreateParams) {
        const prepared = prepareCanonicalWrite(params);
        return { ...prepared, key: findingScopeKey(prepared.comment), data: canonicalCommentCreateData(prepared, params) };
    }

    async function insertCanonicalEventsInTx(tx: Tx, writes: readonly ReturnType<typeof prepareCanonicalWrite>[]): Promise<void> {
        const rows = writes.map(({ event, eventEnvelopeJson }) => Prisma.sql`(
            ${event.eventId}, ${event.commentId}, ${event.accountId}, ${event.projectId ?? null}, ${stringifyOptionalJson(event.workspace)},
            ${event.eventKind}, ${eventEnvelopeJson}, ${event.bulkActionId ?? null}, ${eventClientMutationId(event)},
            ${stringifyJson(event.actor)}, ${event.authorDeviceId ?? null}, ${event.clientLamport ?? null},
            ${event.serverRevision}, ${event.createdAt})`);
        for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: row => row.values.length })) {
            await tx.$executeRaw(Prisma.sql`INSERT INTO review_comment_events (
                event_id, comment_id, account_id, project_id, workspace_json, event_kind, event_envelope_json,
                bulk_action_id, client_mutation_id, actor_json, author_device_id, client_lamport, server_revision, created_at
            ) VALUES ${Prisma.join(chunk)}`);
        }
    }

    async function persistCreateInTx(tx: Tx, params: ReviewCommentCanonicalCreateParams, publisher = publishReviewCommentChangeInTx): Promise<ReviewCommentCanonicalCreateResult> {
        const prepared = prepareCanonicalCreate(params);
        const { comment, key, data } = prepared;
        const existingRows = await tx.$queryRaw<ReviewCommentRow[]>(
            createMutationLookupQuery(params.reviewAccess?.ownerAccountId ?? params.accountId, params.createClientMutationId),
        );
        const existing = existingRows[0];
        if (existing) {
            const replay = resolveCanonicalCreateReplay(existing, params);
            if (params.appearance && replay.comment.structural.reviewId) await recordAppearanceInTx(tx, { ...params.appearance, reviewId: replay.comment.structural.reviewId, commentId: replay.comment.structural.id }, true, publisher);
            return replay;
        }

        if (key) {
            const rows = await tx.$queryRaw<ReviewCommentRow[]>(findingLookupQuery(params.accountId, key, comment));
            if (rows[0]) {
                const found = rowToSource(rows[0]);
                if (params.appearance && found.structural.reviewId) await recordAppearanceInTx(tx, { ...params.appearance, reviewId: found.structural.reviewId, commentId: found.structural.id }, true, publisher);
                return { comment: found, replayed: true };
            }
        }
        if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") {
            // SQLite admits one writer, so the lookup above observes the winning write.
            await tx.reviewComment.create({ data });
        } else {
            const inserted = await tx.reviewComment.createMany({ data: [data], skipDuplicates: true });
            if (inserted.count === 0) {
                const rows = await tx.$queryRaw<ReviewCommentRow[]>(createMutationLookupQuery(params.reviewAccess?.ownerAccountId ?? params.accountId, params.createClientMutationId));
                const replay = rows[0] ? resolveCanonicalCreateReplay(rows[0], params)
                    : key ? (await tx.$queryRaw<ReviewCommentRow[]>(findingLookupQuery(params.accountId, key, comment)))[0] : undefined;
                if (!replay) {
                    // Preserve an unrelated uniqueness failure rather than treating it as a replay.
                    await tx.reviewComment.create({ data });
                    throw new Error("Conflicting Review comment insert did not resolve to its canonical identity");
                }
                const result = "comment" in replay ? replay : { comment: rowToSource(replay), replayed: true };
                if (params.appearance && result.comment.structural.reviewId) await recordAppearanceInTx(tx, { ...params.appearance, reviewId: result.comment.structural.reviewId, commentId: result.comment.structural.id }, true, publisher);
                return result;
            }
        }
        await insertCanonicalEventsInTx(tx, [prepared]);
        if (params.appearance && comment.reviewId) await recordAppearanceInTx(tx, { ...params.appearance, reviewId: comment.reviewId, commentId: comment.id }, false);
        await publisher(tx, comment);
        return { comment: canonicalSource(params), replayed: false };
    }

    async function persistCreate(params: ReviewCommentCanonicalCreateParams): Promise<ReviewCommentCanonicalCreateResult> {
        return inTx(async tx => {
            const failures = await admitCanonicalWritesInTx(tx, [params]);
            if (failures.has(params)) throw failures.get(params)!;
            return persistCreateInTx(tx, params);
        });
    }

    function assertCanonicalCommitRevision(params: ReviewCommentCanonicalCommitParams, revisions: ReadonlyMap<string, number>) {
        const comment = params.comment;
        if (params.parentCurrentness && revisions.get(params.parentCurrentness.commentId) !== params.parentCurrentness.serverRevision) {
            throw new ReviewCommentOperationError("review_comment_conflict", "Review comment parent revision is stale");
        }
        const existing = revisions.get(comment.id);
        if (existing === undefined && comment.serverRevision !== 1) {
            throw new ReviewCommentOperationError("review_comment_conflict", "Cannot create a review comment at a non-initial serverRevision");
        }
        if (existing !== undefined && existing !== comment.serverRevision - 1) {
            throw new ReviewCommentOperationError("review_comment_conflict", "Review comment serverRevision is stale");
        }
        return existing;
    }

    function canonicalUpdateFields({ comment, values }: ReturnType<typeof prepareCanonicalWrite>) {
        return {
            review_id: comment.reviewId ?? null,
            round_ordinal: comment.roundOrdinal ?? null,
            project_id: comment.projectId ?? null,
            workspace_json: stringifyOptionalJson(comment.workspace),
            finding_identity: comment.findingIdentity ?? null,
            finding_severity: comment.findingSeverity ?? null,
            reviewed_fingerprint: comment.reviewedFingerprint ?? null,
            review_triage_status: comment.reviewTriageStatus ?? null,
            workspace_id: comment.workspaceId ?? null,
            session_id: comment.sessionId ?? null,
            run_id: comment.runId ?? null,
            engine_id: comment.engineId ?? null,
            finding_id: comment.findingId ?? null,
            thread_id: comment.threadId,
            parent_comment_id: comment.parentCommentId ?? null,
            state: comment.state,
            flags_json: values.flagsJson,
            anchor_json: values.anchorJson,
            anchor_file_path: values.anchorFilePath,
            anchor_folder_path: values.anchorFolderPath,
            snapshot_envelope_json: values.snapshotEnvelopeJson,
            body_envelope_json: values.bodyEnvelopeJson,
            body_version: comment.bodyVersion,
            author_json: values.authorJson,
            edits_json: values.editsJson,
            dispositions_json: values.dispositionsJson,
            evidence_json: values.evidenceJson,
            transitions_json: values.transitionsJson,
            fingerprint_json: values.fingerprintJson,
            linked_refs_json: values.linkedRefsJson,
            suggested_fix_json: values.suggestedFixJson,
            metadata_json: values.metadataJson,
            tombstone_json: values.tombstoneJson,
            server_revision: comment.serverRevision,
            updated_at: comment.updatedAt,
        };
    }

    async function persistCommitInTx(tx: Tx, params: ReviewCommentCanonicalCommitParams, revisions: ReadonlyMap<string, number>, publisher = publishReviewCommentChangeInTx): Promise<void> {
        const prepared = prepareCanonicalWrite(params);
        const { comment, values } = prepared;
        const existing = assertCanonicalCommitRevision(params, revisions);

        if (existing) {
            const updated = await tx.$executeRaw(Prisma.sql`
                UPDATE review_comments
                SET ${Prisma.join(Object.entries(canonicalUpdateFields(prepared)).map(([column, value]) =>
                    Prisma.sql`${Prisma.raw(column)} = ${value}`))}
                WHERE ${commentAccessPredicate(params)} AND id = ${comment.id} AND server_revision = ${comment.serverRevision - 1}
            `);
            if (updated !== 1) throw new ReviewCommentOperationError("review_comment_conflict", "Review comment serverRevision changed before persistence");
        } else {
            await tx.$executeRaw(Prisma.sql`
                INSERT INTO review_comments (
                    id, account_id, review_id, round_ordinal, project_id, workspace_json, finding_identity, finding_severity, reviewed_fingerprint, review_triage_status, workspace_id, session_id, run_id, engine_id,
                    finding_id, thread_id, parent_comment_id, state, flags_json, anchor_json,
                    anchor_file_path, anchor_folder_path, snapshot_envelope_json, body_envelope_json,
                    body_version, author_json, edits_json, dispositions_json, evidence_json,
                    transitions_json, fingerprint_json, linked_refs_json, suggested_fix_json,
                    metadata_json, tombstone_json, server_revision, created_at, updated_at
                ) VALUES (
                    ${comment.id}, ${comment.accountId}, ${comment.reviewId ?? null}, ${comment.roundOrdinal ?? null}, ${comment.projectId ?? null}, ${stringifyOptionalJson(comment.workspace)},
                    ${comment.findingIdentity ?? null}, ${comment.findingSeverity ?? null}, ${comment.reviewedFingerprint ?? null}, ${comment.reviewTriageStatus ?? null}, ${comment.workspaceId ?? null},
                    ${comment.sessionId ?? null}, ${comment.runId ?? null}, ${comment.engineId ?? null},
                    ${comment.findingId ?? null}, ${comment.threadId}, ${comment.parentCommentId ?? null},
                    ${comment.state}, ${values.flagsJson}, ${values.anchorJson}, ${values.anchorFilePath},
                    ${values.anchorFolderPath}, ${values.snapshotEnvelopeJson}, ${values.bodyEnvelopeJson},
                    ${comment.bodyVersion}, ${values.authorJson}, ${values.editsJson},
                    ${values.dispositionsJson}, ${values.evidenceJson}, ${values.transitionsJson},
                    ${values.fingerprintJson}, ${values.linkedRefsJson}, ${values.suggestedFixJson},
                    ${values.metadataJson}, ${values.tombstoneJson}, ${comment.serverRevision},
                    ${comment.createdAt}, ${comment.updatedAt}
                )
            `);
        }

        await insertCanonicalEventsInTx(tx, [prepared]);
        await publisher(tx, comment);
    }

    async function admitCanonicalWritesInTx(tx: Tx, params: readonly ReviewCommentCanonicalCommitParams[], additionalReviewIds: readonly string[] = []): Promise<ReadonlyMap<ReviewCommentCanonicalCommitParams, ReviewCommentOperationError>> {
        const reviewIds = [...new Set([...params.flatMap(item => item.comment.reviewId ? [item.comment.reviewId] : []), ...additionalReviewIds])].sort();
        for (const reviewId of reviewIds) await acquireArtifactPublicationLocksInTx(tx, reviewId);
        const admissions = new Map<string, { admission: Parameters<typeof assertReviewCommentAccountWriteCurrentnessInTx>[1]; items: ReviewCommentCanonicalCommitParams[] }>();
        for (const item of params) {
            const admission = { accountId: item.reviewAccess?.ownerAccountId ?? item.accountId,
                storageMode: storageMode(item), accountVersion: item.accountVersion,
                accountEncryptionCurrentness: item.reviewAccess ? undefined : item.accountEncryptionCurrentness };
            const key = JSON.stringify([admission.accountId, admission.storageMode, admission.accountEncryptionCurrentness]);
            const group = admissions.get(key) ?? { admission, items: [] };
            group.items.push(item); admissions.set(key, group);
        }
        const failures = new Map<ReviewCommentCanonicalCommitParams, ReviewCommentOperationError>();
        for (const { admission, items } of admissions.values()) {
            try {
                const fence = await assertReviewCommentAccountWriteCurrentnessInTx(tx, admission);
                for (const item of items) {
                    if (item.comment.reviewId) continue;
                    const writes: AccountScopedWrite[] = [];
                    if (item.sensitiveEnvelope.t === "encrypted") {
                        writes.push({ kind: "review_comment_sensitive", ciphertext: item.sensitiveEnvelope.c });
                    }
                    if (item.eventEnvelope?.t === "encrypted") {
                        writes.push({ kind: "review_comment_event_sensitive", ciphertext: item.eventEnvelope.c });
                    }
                    if (!areAccountScopedWritesAllowedForFence(tx, admission.accountId, fence, writes)) {
                        failures.set(item, new ReviewCommentOperationError("review_comment_encryption_mode_mismatch",
                            "Review comment ciphertext does not match the Account write policy"));
                    }
                }
            }
            catch (error) {
                if (!(error instanceof ReviewCommentOperationError)) throw error;
                for (const item of items) failures.set(item, error);
            }
        }
        return failures;
    }

    async function readCommitRevisionsInTx(tx: Tx, params: readonly ReviewCommentCanonicalCommitParams[]): Promise<ReadonlyMap<string, number>> {
        const scopes = new Map<string, ReviewCommentCanonicalCommitParams[]>();
        for (const item of params) {
            const key = JSON.stringify([item.accountId, item.reviewAccess?.reviewId]);
            const group = scopes.get(key) ?? [];
            group.push(item); scopes.set(key, group);
        }
        const provider = getDbProviderFromEnv(process.env, "postgres");
        const revisions = new Map<string, number>();
        for (const group of scopes.values()) {
            const ids = [...new Set(group.flatMap(item => [item.comment.id, ...(item.parentCurrentness ? [item.parentCurrentness.commentId] : [])]))].sort();
            // Review writes hold the Artifact lock; personal writes lock selected rows in id order.
            const lockClause = !group[0]!.reviewAccess && provider !== "sqlite"
                ? Prisma.sql`ORDER BY id ASC FOR UPDATE`
                : Prisma.empty;
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
                const rows = await tx.$queryRaw<Array<{ id: string; server_revision: number | bigint }>>(Prisma.sql`
                    SELECT id, server_revision FROM review_comments
                    WHERE ${commentAccessPredicate(group[0]!)} AND id IN (${Prisma.join(chunk)})
                    ${lockClause}`);
                for (const row of rows) revisions.set(row.id, toNumber(row.server_revision));
            }
        }
        return revisions;
    }

    async function persistCommit(params: ReviewCommentCanonicalCommitParams): Promise<void> {
        await inTx(async tx => {
            const failures = await admitCanonicalWritesInTx(tx, [params]);
            if (failures.has(params)) throw failures.get(params)!;
            await persistCommitInTx(tx, params, await readCommitRevisionsInTx(tx, [params]));
        });
    }

    async function readCreateMutationRows(client: Pick<Tx, '$queryRaw'>, params: readonly CreateLookup[]): Promise<ReviewCommentRow[]> {
        const groups = new Map<string, Set<string>>();
        for (const item of params) {
            const accountId = item.reviewAccess?.ownerAccountId ?? item.accountId;
            const ids = groups.get(accountId) ?? new Set<string>();
            ids.add(item.createClientMutationId);
            groups.set(accountId, ids);
        }
        const rows: ReviewCommentRow[] = [];
        for (const [accountId, ids] of groups) {
            for (const chunk of portableQueryChunks({ values: [...ids], bindingsPerValue: 1, fixedBindings: 1 })) {
                rows.push(...await client.$queryRaw<ReviewCommentRow[]>(Prisma.sql`SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)}
                    FROM review_comments WHERE account_id = ${accountId} AND create_client_mutation_id IN (${Prisma.join(chunk)})`));
            }
        }
        return rows;
    }

    function findingLookup(item: CreateLookup) {
        const { comment } = item;
        if (!comment.findingIdentity || comment.parentCommentId) return null;
        if (comment.reviewId) return { scope: 'review' as const, id: comment.reviewId, value: comment.findingIdentity };
        return { scope: 'account' as const, id: item.accountId, value: findingScopeKey(comment)! };
    }

    async function readCreateFindingRows(client: Pick<Tx, '$queryRaw'>, params: readonly CreateLookup[]): Promise<ReviewCommentRow[]> {
        const groups = { review: new Map<string, Set<string>>(), account: new Map<string, Set<string>>() };
        for (const item of params) {
            const lookup = findingLookup(item);
            if (!lookup) continue;
            const group = groups[lookup.scope];
            const values = group.get(lookup.id) ?? new Set<string>();
            values.add(lookup.value);
            group.set(lookup.id, values);
        }
        const rows: ReviewCommentRow[] = [];
        for (const [reviewId, identities] of groups.review) {
            for (const chunk of portableQueryChunks({ values: [...identities], bindingsPerValue: 1, fixedBindings: 1 })) {
                rows.push(...await client.$queryRaw<ReviewCommentRow[]>(Prisma.sql`SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)}
                    FROM review_comments WHERE review_id = ${reviewId} AND finding_identity IN (${Prisma.join(chunk)}) AND parent_comment_id IS NULL`));
            }
        }
        for (const [accountId, scopeKeys] of groups.account) {
            for (const chunk of portableQueryChunks({ values: [...scopeKeys], bindingsPerValue: 1, fixedBindings: 1 })) {
                rows.push(...await client.$queryRaw<ReviewCommentRow[]>(Prisma.sql`SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)}
                    FROM review_comments WHERE account_id = ${accountId} AND finding_scope_key IN (${Prisma.join(chunk)})`));
            }
        }
        return rows;
    }

    async function readCreateBatchRowsInTx(tx: Tx, params: readonly ReviewCommentCanonicalCreateParams[]): Promise<ReviewCommentRow[]> {
        const mutations = await readCreateMutationRows(tx, params);
        return [...mutations, ...await readCreateFindingRows(tx, params)];
    }

    /** Every appearance writer holds its Review parent, so one set read owns replay detection. */
    async function recordAppearancesInTx(tx: Tx, appearances: readonly Readonly<{ appearance: ReviewCommentAppearanceV1; publish: boolean }>[],
        publisher: typeof publishReviewCommentChangeInTx): Promise<void> {
        if (appearances.length === 0) return;
        const key = (commentId: string, roundOrdinal: number, sourceKey: string) => JSON.stringify([commentId, roundOrdinal, sourceKey]);
        const pending = new Map(appearances.map(item => [key(item.appearance.commentId, item.appearance.roundOrdinal, appearanceSourceKey(item.appearance)), item]));
        for (const ids of portableQueryChunks({ values: [...new Set(appearances.map(item => item.appearance.commentId))], bindingsPerValue: 1 })) {
            const rows = await tx.$queryRaw<Array<{ comment_id: string; round_ordinal: number | bigint; source_key: string }>>(Prisma.sql`
                SELECT comment_id, round_ordinal, source_key FROM review_comment_appearances WHERE comment_id IN (${Prisma.join(ids)})`);
            for (const row of rows) pending.delete(key(row.comment_id, toNumber(row.round_ordinal), row.source_key));
        }
        const inserts = [...pending.values()];
        const rows = inserts.map(({ appearance }) => Prisma.sql`(${appearance.reviewId}, ${appearance.commentId}, ${appearance.roundOrdinal},
            ${appearanceSourceKey(appearance)}, ${appearance.runId}, ${appearance.reviewerId}, ${appearance.machineId ?? null}, ${appearance.sessionId ?? null})`);
        for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: row => row.values.length })) {
            await tx.$executeRaw(Prisma.sql`INSERT INTO review_comment_appearances
                (review_id, comment_id, round_ordinal, source_key, run_id, reviewer_id, machine_id, session_id) VALUES ${Prisma.join(chunk)}`);
        }
        for (const ids of portableQueryChunks({ values: [...new Set(inserts.filter(item => item.publish).map(item => item.appearance.commentId))], bindingsPerValue: 1 })) {
            const changed = await tx.$queryRaw<ReviewCommentAppearanceChangeRow[]>(Prisma.sql`
                SELECT id, review_id, server_revision, state, review_triage_status,
                    (SELECT COUNT(*) FROM review_comment_appearances appearance WHERE appearance.comment_id = review_comments.id) AS appearance_count
                FROM review_comments WHERE id IN (${Prisma.join(ids)})`);
            for (const row of changed) await publisher(tx, appearanceChangeComment(row), toNumber(row.appearance_count));
        }
    }

    async function persistCreateBatchInTx(tx: Tx, params: readonly ReviewCommentCanonicalCreateParams[], publisher: typeof publishReviewCommentChangeInTx) {
        const results = new Map<ReviewCommentCanonicalCreateParams, ReviewCommentCanonicalBatchResult<ReviewCommentCanonicalCreateResult>>();
        const existingRows = await readCreateBatchRowsInTx(tx, params);
        const mutationKey = (accountId: string, mutationId: string) => JSON.stringify([accountId, mutationId]);
        const findingMapKey = (comment: Pick<ReviewCommentStructuralV1, "accountId" | "reviewId">, key: string) =>
            comment.reviewId ? JSON.stringify(["review", comment.reviewId, key]) : JSON.stringify(["account", comment.accountId, key]);
        const mutations = new Map<string, Readonly<{ fingerprint: string | null; comment: ReviewCommentStoredSourceV1 }>>();
        const findings = new Map<string, ReviewCommentStoredSourceV1>();
        for (const row of existingRows) {
            const comment = rowToSource(row);
            if (row.create_client_mutation_id !== null) mutations.set(mutationKey(row.account_id, row.create_client_mutation_id), { fingerprint: row.create_request_fingerprint, comment });
            const key = findingScopeKey(comment.structural);
            if (key) findings.set(findingMapKey(comment.structural, key), comment);
        }
        const writes: Array<{ item: ReviewCommentCanonicalCreateParams; prepared: ReturnType<typeof prepareCanonicalCreate> }> = [];
        const appearances: Array<{ appearance: ReviewCommentAppearanceV1; publish: boolean }> = [];
        for (const item of params) {
            try {
                const prepared = prepareCanonicalCreate(item);
                const id = mutationKey(item.reviewAccess?.ownerAccountId ?? item.accountId, item.createClientMutationId);
                const replay = mutations.get(id);
                if (replay) assertSameCreateRequest({ requestFingerprint: replay.fingerprint, reviewId: replay.comment.structural.reviewId }, item);
                const scopedFindingKey = prepared.key ? findingMapKey({ accountId: item.accountId, reviewId: item.comment.reviewId }, prepared.key) : null;
                const found = replay?.comment ?? (scopedFindingKey ? findings.get(scopedFindingKey) : undefined);
                const comment = found ?? canonicalSource(item);
                results.set(item, { comment, replayed: found !== undefined });
                if (item.appearance && comment.structural.reviewId) appearances.push({ appearance: { ...item.appearance, reviewId: comment.structural.reviewId, commentId: comment.structural.id }, publish: found !== undefined });
                if (found) continue;
                writes.push({ item, prepared });
                mutations.set(id, { fingerprint: item.createRequestFingerprint, comment });
                if (scopedFindingKey) findings.set(scopedFindingKey, comment);
            } catch (error) {
                if (!(error instanceof ReviewCommentOperationError)) throw error;
                results.set(item, { error });
            }
        }
        for (const chunk of portableQueryChunks({ values: writes, bindingsPerValue: write => Object.keys(write.prepared.data).length })) {
            const inserted = await tx.reviewComment.createMany({ data: chunk.map(write => write.prepared.data),
                ...(getDbProviderFromEnv(process.env, "postgres") === "sqlite" ? {} : { skipDuplicates: true }) });
            if (inserted.count !== chunk.length) {
                // Mutation ids and personal finding scope keys are Account-wide; Review locks do not serialize them.
                // Roll back this attempt only when a canonical winner explains every skipped insert.
                const winners = await readCreateBatchRowsInTx(tx, chunk.map(write => write.item));
                for (const { item, prepared } of chunk) {
                    const winner = winners.find(row => row.account_id === (item.reviewAccess?.ownerAccountId ?? item.accountId)
                        && row.create_client_mutation_id === item.createClientMutationId
                        || prepared.key !== null && (item.comment.reviewId
                            ? row.review_id === item.comment.reviewId && row.finding_identity === item.comment.findingIdentity && row.parent_comment_id === null
                            : row.account_id === item.accountId && row.finding_scope_key === prepared.key));
                    if (!winner) {
                        // An unrelated unique violation retains Prisma's original failure and rolls back all rows.
                        await tx.reviewComment.create({ data: prepared.data });
                        throw new Error("Conflicting Review comment insert did not resolve to its canonical identity");
                    }
                }
                throw new TransactionReplayRequiredError("review-comment-create-identity-changed");
            }
        }
        await insertCanonicalEventsInTx(tx, writes.map(write => write.prepared));
        for (const { prepared } of writes) await publisher(tx, prepared.comment);
        await recordAppearancesInTx(tx, appearances, publisher);
        return results;
    }

    async function persistCommitBatchInTx(tx: Tx, params: readonly ReviewCommentCanonicalCommitParams[], publisher: typeof publishReviewCommentChangeInTx,
        revisions: ReadonlyMap<string, number>) {
        const results = new Map<ReviewCommentCanonicalCommitParams, ReviewCommentCanonicalBatchResult<Readonly<{ comment: ReviewCommentStoredSourceV1 }>>>();
        const groups = new Map<string, Array<{ item: ReviewCommentCanonicalCommitParams; prepared: ReturnType<typeof prepareCanonicalWrite> }>>();
        const inserts: Array<{ item: ReviewCommentCanonicalCommitParams; prepared: ReturnType<typeof prepareCanonicalWrite> }> = [];
        const changedIds = new Set<string>();
        for (const item of params) {
            try {
                const prepared = prepareCanonicalWrite(item);
                const existing = assertCanonicalCommitRevision(item, revisions);
                if (changedIds.has(item.comment.id)) throw new ReviewCommentOperationError("review_comment_conflict", "Review comment serverRevision changed before persistence");
                changedIds.add(item.comment.id);
                if (existing === undefined) inserts.push({ item, prepared });
                else {
                    const scope = JSON.stringify([item.accountId, item.reviewAccess?.reviewId]);
                    const group = groups.get(scope) ?? [];
                    group.push({ item, prepared }); groups.set(scope, group);
                }
                results.set(item, { comment: canonicalSource(item) });
            } catch (error) {
                if (!(error instanceof ReviewCommentOperationError)) throw error;
                results.set(item, { error });
            }
        }
        for (const group of groups.values()) {
            const predicate = commentAccessPredicate(group[0]!.item);
            const columns = Object.keys(canonicalUpdateFields(group[0]!.prepared)) as Array<keyof ReturnType<typeof canonicalUpdateFields>>;
            for (const chunk of portableQueryChunks({ values: group, bindingsPerValue: columns.length * 2 + 2, fixedBindings: predicate.values.length })) {
                // The existing column anchors each CASE's SQL type, including all-null batches.
                const assignments = columns.map(column => Prisma.sql`${Prisma.raw(column)} = CASE id
                    ${Prisma.join(chunk.map(({ prepared }) => Prisma.sql`WHEN ${prepared.comment.id} THEN ${canonicalUpdateFields(prepared)[column]}`), ' ')} ELSE ${Prisma.raw(column)} END`);
                const matches = chunk.map(({ prepared }) => Prisma.sql`(id = ${prepared.comment.id} AND server_revision = ${prepared.comment.serverRevision - 1})`);
                const updated = await tx.$executeRaw(Prisma.sql`UPDATE review_comments SET ${Prisma.join(assignments)}
                    WHERE ${predicate} AND (${Prisma.join(matches, ' OR ')})`);
                // Review writers hold the Artifact lock and personal writers lock their target rows FOR UPDATE
                // (or serialize on SQLite). A mismatch rolls back to prevent an event for an unapplied update.
                if (updated !== chunk.length) throw new Error("Review comment revisions changed while holding the commit lock");
            }
        }
        for (const chunk of portableQueryChunks({ values: inserts, bindingsPerValue: write => Object.keys(canonicalCommentCreateData(write.prepared)).length })) {
            await tx.reviewComment.createMany({ data: chunk.map(write => canonicalCommentCreateData(write.prepared)) });
        }
        const writes = [...groups.values()].flat().concat(inserts);
        await insertCanonicalEventsInTx(tx, writes.map(write => write.prepared));
        for (const { prepared } of writes) await publisher(tx, prepared.comment);
        return results;
    }

    /** One admission and publication for a batch; typed item conflicts never abort valid siblings. */
    async function persistCanonicalBatch<T extends ReviewCommentCanonicalCommitParams, R>(
        params: readonly T[],
        persist: (tx: Tx, items: readonly T[], publisher: typeof publishReviewCommentChangeInTx, revisions: ReadonlyMap<string, number>) => Promise<ReadonlyMap<T, ReviewCommentCanonicalBatchResult<R>>>,
        readRevisions: boolean,
        replayAppearances: readonly ReviewCommentAppearanceV1[] = [],
    ): Promise<readonly ReviewCommentCanonicalBatchResult<R>[]> {
        if (params.length === 0 && replayAppearances.length === 0) return [];
        return inTx(async tx => {
            const failures = await admitCanonicalWritesInTx(tx, params, replayAppearances.map(appearance => appearance.reviewId));
            const admitted = params.filter(item => !failures.has(item));
            const revisions = readRevisions ? await readCommitRevisionsInTx(tx, admitted) : new Map<string, number>();
            const changes = new Map<string, Map<string, ReviewCommentChangesHintV1['changes'][number]>>();
            const publisher: typeof publishReviewCommentChangeInTx = async (_tx, comment, appearanceCount) => {
                if (!comment.reviewId) return;
                const group = changes.get(comment.reviewId) ?? new Map();
                group.set(comment.id, reviewCommentChangeHint(comment, appearanceCount));
                changes.set(comment.reviewId, group);
            };
            const persisted = await persist(tx, admitted, publisher, revisions);
            const results = params.map(item => {
                const error = failures.get(item);
                return error ? { error } : persisted.get(item)!;
            });
            await recordAppearancesInTx(tx, replayAppearances.map(appearance => ({ appearance, publish: true })), publisher);
            for (const [reviewId, group] of changes) await publishReviewChangeInTx(tx, { reviewId, commentChanges: [...group.values()] });
            return results;
        });
    }

    return {
        recordAppearance: persistAppearance,
        async listAppearances(params) {
            const rows = await db.$queryRaw<Array<{ review_id: string; comment_id: string; round_ordinal: number; run_id: string; reviewer_id: string; machine_id: string | null; session_id: string | null }>>(Prisma.sql`
                SELECT review_id, comment_id, round_ordinal, run_id, reviewer_id, machine_id, session_id FROM review_comment_appearances
                WHERE review_id = ${params.reviewId} ${params.roundOrdinal === undefined ? Prisma.empty : Prisma.sql`AND round_ordinal = ${params.roundOrdinal}`}
                ORDER BY round_ordinal, comment_id, source_key`);
            return rows.map((row) => ({ reviewId: row.review_id, commentId: row.comment_id, roundOrdinal: row.round_ordinal,
                runId: row.run_id, reviewerId: row.reviewer_id, ...(row.machine_id ? { machineId: row.machine_id } : {}), ...(row.session_id ? { sessionId: row.session_id } : {}) }));
        },
        async getSource(params) {
            return (await getSources({ ...params, commentIds: [params.commentId] }))[0] ?? null;
        },
        getSources,
        async listSources(params) {
            if (params.filters.filePath || params.filters.folderPath || params.filters.severity || params.filters.taxonomyIds?.length) throw new ReviewCommentOperationError("review_comment_invalid_filter", "Sensitive filters require client-side opening");
            const sources = await sourcesWithOwnPublications(params.accountId, await sourcesWithAppearances(await readCommentRows(params)));
            const views = sources.map((item) => ({ ...item.structural, anchor: {} }));
            const result = pageReviewCommentListCandidates(views, params.filters);
            const byId = new Map(sources.map((item) => [item.structural.id, item]));
            return { items: result.items.map((item) => byId.get(item.id)!), cursor: result.cursor };
        },
        async findCreates(params) {
            const scopeKey = (id: string, value: string) => JSON.stringify([id, value]);
            const mutations = new Map((await readCreateMutationRows(db, params))
                .map(row => [scopeKey(row.account_id, row.create_client_mutation_id!), row]));
            const byMutation = params.map(item => mutations.get(scopeKey(item.reviewAccess?.ownerAccountId ?? item.accountId, item.createClientMutationId)));
            const findings = { review: new Map<string, ReviewCommentRow>(), account: new Map<string, ReviewCommentRow>() };
            for (const row of await readCreateFindingRows(db, params.filter((_, index) => !byMutation[index]))) {
                if (row.review_id && row.finding_identity && !row.parent_comment_id) {
                    const key = scopeKey(row.review_id, row.finding_identity);
                    if (!findings.review.has(key)) findings.review.set(key, row);
                }
                if (row.finding_scope_key) findings.account.set(scopeKey(row.account_id, row.finding_scope_key), row);
            }
            return params.map((item, index) => {
                try {
                    const row = byMutation[index];
                    if (row) return resolveCanonicalCreateReplay(row, item).comment;
                    const lookup = findingLookup(item);
                    const found = lookup && findings[lookup.scope].get(scopeKey(lookup.id, lookup.value));
                    return found ? rowToSource(found) : null;
                } catch (error) {
                    if (!(error instanceof ReviewCommentOperationError)) throw error;
                    return { error };
                }
            });
        },
        async get(params) {
            const rows = await db.$queryRaw<ReviewCommentRow[]>(Prisma.sql`
                SELECT ${Prisma.raw(COMMENT_SELECT_COLUMNS)}
                FROM review_comments
                WHERE ${commentAccessPredicate(params)} AND id = ${params.commentId}
                LIMIT 1
            `);
            const row = rows[0];
            return row ? openPlainSource((await sourcesWithAppearances([row]))[0]!) : null;
        },
        async list(params) {
            const sources = await sourcesWithOwnPublications(params.accountId, await sourcesWithAppearances(await readCommentRows(params)));
            const page = pageReviewCommentListCandidates(await Promise.all(sources.map(openPlainSource)), params.filters);
            return { items: page.items.filter(createReviewCommentListPredicate(params.filters)), cursor: page.cursor };
        },
        async listEvents(params) {
            // SQLite stores int64 values even in an INTEGER-declared column, but Prisma
            // decodes that declaration as int32. Project epoch milliseconds as a JS number.
            const createdAt = getDbProviderFromEnv(process.env, "postgres") === "sqlite"
                ? Prisma.sql`CAST(e.created_at AS REAL) AS created_at`
                : Prisma.sql`e.created_at`;
            const rows = await db.$queryRaw<ReviewCommentEventRow[]>(Prisma.sql`
                SELECT e.event_id, e.comment_id, e.account_id, review_comments.review_id, e.project_id, e.workspace_json, e.event_kind, e.event_envelope_json,
                    e.bulk_action_id, e.client_mutation_id, e.actor_json, e.author_device_id, e.client_lamport,
                    e.server_revision, ${createdAt}
                FROM review_comment_events e
                INNER JOIN review_comments ON review_comments.id = e.comment_id
                WHERE e.comment_id = ${params.commentId} AND ${commentAccessPredicate(params, 'review_comments')}
                ORDER BY e.server_revision ASC
            `);
            return rows.map(rowToEvent);
        },
        async create(params) {
            const result = await persistCreate({ ...canonicalizePlainCommit(params), createClientMutationId: params.createClientMutationId, createRequestFingerprint: params.createRequestFingerprint });
            return { comment: await openPlainSource(result.comment), replayed: result.replayed };
        },
        async commit(params) { await persistCommit(canonicalizePlainCommit(params)); },
        createCanonical: persistCreate,
        commitCanonical: persistCommit,
        createCanonicalBatch: (params, replayAppearances) => persistCanonicalBatch(params, persistCreateBatchInTx, false, replayAppearances),
        commitCanonicalBatch: params => persistCanonicalBatch(params, persistCommitBatchInTx, true),
        async claimPublicationDispatch(params) {
            const expectedCorrelations = [
                ...params.entries.map((entry) => entry.publicationCorrelationId),
                ...(params.verdictPublicationCorrelationId === null ? [] : [params.verdictPublicationCorrelationId]),
            ];
            const provider = getDbProviderFromEnv(process.env, "postgres");
            const lockClause = provider === "sqlite" ? Prisma.empty : Prisma.sql`FOR UPDATE`;
            const assertPublicationAccountCurrent = async (tx: Tx) => {
                const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
                if (fence.status !== "ready"
                    || fence.account.currentness.encryptionMode !== params.storageMode
                    || (params.storageMode === "e2ee"
                        && fence.account.currentness.contentPublicKeyFingerprint !== params.contentPublicKeyFingerprint)) {
                    throw new ReviewCommentOperationError("review_comment_encryption_mode_mismatch",
                        "Publication Account encryption state changed before persistence");
                }
                return fence;
            };
            const resolveInTx = async (tx: Tx, options: Readonly<{
                settlement: ReviewCommentStorePublicationClaimParams["settlement"];
                allowNew: boolean;
            }>): Promise<ReviewCommentStorePublicationClaimResult> => {
                const fence = await assertPublicationAccountCurrent(tx);
                const rows = await tx.$queryRaw<Array<{
                    publication_correlation_id: string;
                    target_json: string;
                    created_at: number | bigint;
                }>>(Prisma.sql`
                    SELECT publication_correlation_id, target_json, ${provider === "sqlite"
                        ? Prisma.sql`CAST(created_at AS REAL) AS created_at` : Prisma.sql`created_at`}
                    FROM review_comment_publication_correlations
                    WHERE account_id = ${params.accountId}
                        AND publication_correlation_id IN (${Prisma.join(expectedCorrelations)})
                    ${lockClause}
                `);
                const claims = new Map(rows.map(row => [row.publication_correlation_id,
                    parseStoredPublicationClaim(row.target_json)]));
                if ([...claims.values()].some(claim => claim === null)) {
                    throw new ReviewCommentOperationError(
                        "review_comment_idempotency_conflict",
                        "A stored publication claim cannot be opened",
                    );
                }
                const { origin: first, owned, replaced, reused } = classifyPublicationClaims(params,
                    expectedCorrelations.map(correlation => claims.get(correlation) ?? undefined));
                const ownedCorrelations = owned.map(index => expectedCorrelations[index]!);
                if (!first) {
                    if (!options.allowNew) {
                        throw new ReviewCommentOperationError("review_comment_idempotency_conflict",
                            "Publication completion has no matching dispatch claim");
                    }
                    if (params.entries.length > 0) {
                        const expectedRows = Prisma.join(params.entries.map((entry) => Prisma.sql`
                            (id = ${entry.commentId} AND server_revision = ${entry.serverRevision})
                        `), " OR ");
                        const matched = await tx.$queryRaw<Array<{ id: string; edits_json: string }>>(Prisma.sql`
                            SELECT id, edits_json
                            FROM review_comments
                            WHERE ${commentAccessPredicate(params)}
                                AND (${expectedRows})
                            ${lockClause}
                        `);
                        if (matched.length !== params.entries.length) {
                            throw new ReviewCommentOperationError(
                                "review_comment_conflict",
                                "One or more review comments changed before publication",
                            );
                        }
                        // The provider keeps the text it got: beside an edited comment the verdict would claim the new one.
                        const publishedAt = new Map(rows.map(row => [row.publication_correlation_id, Number(row.created_at)]));
                        const edits = new Map(matched.map(row => [row.id, parseJson(row.edits_json) as ReviewCommentStoredSourceV1["structural"]["editHistory"]]));
                        if ([...reused].some(index => !isPublishedTextCurrent(
                            publishedAt.get(expectedCorrelations[index]!)!, edits.get(params.entries[index]!.commentId)!))) {
                            throw new ReviewCommentOperationError("review_comment_idempotency_conflict",
                                "A review comment was edited after it was published");
                        }
                    }
                    const storedClaim = stringifyJson({
                        v: 1, publicationPlanId: params.publicationPlanId,
                        lifecycle: { dispatchToken: params.dispatchToken, result: null },
                    });
                    if (replaced.size > 0) await tx.$executeRaw(Prisma.sql`
                        UPDATE review_comment_publication_correlations
                        SET target_json = ${storedClaim}, created_at = ${params.createdAt}
                        WHERE account_id = ${params.accountId}
                            AND publication_correlation_id IN (${Prisma.join([...replaced].map(index => expectedCorrelations[index]!))})
                    `);
                    const claimRows = owned.filter(index => !replaced.has(index)).map(index => Prisma.sql`
                        (${expectedCorrelations[index]!}, ${params.accountId}, ${params.entries[index]?.commentId ?? null},
                            ${params.targetKey}, ${storedClaim}, ${params.createdAt})
                    `);
                    if (claimRows.length > 0) await tx.$executeRaw(Prisma.sql`
                        INSERT INTO review_comment_publication_correlations (
                            publication_correlation_id, account_id, comment_id, target_key,
                            target_json, created_at
                        ) VALUES ${Prisma.join(claimRows)}
                    `);
                    return initialPublicationClaimResult({
                        publicationPlanId: params.publicationPlanId,
                        dispatchToken: params.dispatchToken,
                        entryCount: params.entries.length,
                        hasVerdict: params.verdictPublicationCorrelationId !== null,
                        reused,
                    });
                }
                if (options.settlement !== undefined) {
                    const mayRelease = options.settlement.dispatchToken !== null;
                    const mayResolveUncertainFailure = !mayRelease && first.lifecycle?.dispatchToken === null;
                    if (mayRelease && first.lifecycle?.dispatchToken !== options.settlement.dispatchToken) {
                        throw new ReviewCommentOperationError(
                            "review_comment_idempotency_conflict",
                            "The publication completion belongs to a stale dispatch",
                        );
                    }
                    const { entries, verdict } = options.settlement.result;
                    const contents = entries.map(entry => entry.outcome.content);
                    if (!("kind" in verdict)) contents.push(verdict.outcome.content);
                    const writes = contents.flatMap((content): AccountScopedWrite[] => content?.t === "encrypted"
                        ? [{ kind: "review_comment_sensitive", ciphertext: content.c }] : []);
                    if (!areAccountScopedWritesAllowedForFence(tx, params.accountId, fence, writes)) {
                        throw new ReviewCommentOperationError("review_comment_encryption_mode_mismatch",
                            "Publication ciphertext does not match the Account write policy");
                    }
                    const lifecycle: ReviewCommentStoredPublicationLifecycle = {
                        dispatchToken: mayRelease
                            ? null
                            : first.lifecycle?.dispatchToken ?? null,
                        result: mergePublicationResult({
                            previous: first.lifecycle?.result ?? null,
                            candidate: options.settlement.result,
                            mayRelease,
                            mayResolveUncertainFailure,
                        }),
                    };
                    const storedClaim = stringifyJson({
                        v: 1,
                        publicationPlanId: params.publicationPlanId,
                        lifecycle,
                    });
                    await tx.$executeRaw(Prisma.sql`
                        UPDATE review_comment_publication_correlations
                        SET target_json = ${storedClaim}
                        WHERE account_id = ${params.accountId}
                            AND publication_correlation_id IN (${Prisma.join(ownedCorrelations)})
                    `);
                    return publicationClaimResult({
                        publicationPlanId: params.publicationPlanId,
                        entryCount: params.entries.length,
                        hasVerdict: params.verdictPublicationCorrelationId !== null,
                        lifecycle,
                        allowDispatch: false,
                        reused,
                    });
                }
                const current = publicationClaimResult({
                    publicationPlanId: params.publicationPlanId,
                    entryCount: params.entries.length,
                    hasVerdict: params.verdictPublicationCorrelationId !== null,
                    lifecycle: first.lifecycle,
                    allowDispatch: true,
                    reused,
                });
                if (current.disposition !== "dispatch") return current;
                const lifecycle: ReviewCommentStoredPublicationLifecycle = {
                    dispatchToken: params.dispatchToken,
                    result: first.lifecycle?.result ?? null,
                };
                const storedClaim = stringifyJson({
                    v: 1,
                    publicationPlanId: params.publicationPlanId,
                    lifecycle,
                });
                await tx.$executeRaw(Prisma.sql`
                    UPDATE review_comment_publication_correlations
                    SET target_json = ${storedClaim}
                    WHERE account_id = ${params.accountId}
                        AND publication_correlation_id IN (${Prisma.join(ownedCorrelations)})
                `);
                return { ...current, dispatchToken: params.dispatchToken };
            };
            try {
                // Account-first fencing keeps lookup and first admission atomic
                // with other claimants and encryption transitions.
                return await inTx(tx => resolveInTx(tx, {
                    settlement: params.settlement,
                    allowNew: params.settlement === undefined,
                }));
            } catch (error) {
                if (!isPrismaUniqueConstraintError(error)) throw error;
                return await inTx(tx => resolveInTx(tx, { settlement: undefined, allowNew: false }));
            }
        },
    };
}
