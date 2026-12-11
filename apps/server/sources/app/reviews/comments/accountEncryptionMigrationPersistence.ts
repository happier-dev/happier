import type { BoundReviewCommentEventSensitiveEnvelopeV1, ReviewCommentAnchorIndexV1, ReviewCommentAccountEncryptionMigrationInventoryResponseV1, ReviewCommentStructuralV1, ReviewCommentSensitiveMigrationSourceV1, StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import type { ReviewCommentEventV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { BoundReviewCommentEventSensitiveEnvelopeV1Schema, ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema, ReviewCommentAnchorIndexV1Schema, ReviewCommentEventRequestBindingV1Schema, ReviewCommentStructuralV1Schema, ReviewCommentSensitiveMigrationSourceV1Schema, StoredReviewCommentV1Schema, bindReviewCommentEventSensitiveEnvelopeV1, classifyReviewCommentEventSensitiveMigrationLayoutV1, openReviewCommentSensitiveEnvelopeV1, reviewCommentEventSensitiveBindingMatchesV1 } from '@happier-dev/protocol/reviews/comments/content';
import { ReviewCommentAnchorV1Schema, ReviewCommentEventV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { StoredJsonContentEnvelopeSchema } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { createStoredReadSchema } from "@happier-dev/protocol/json/storedReadSchema";
import { readAccountScopedTargetWritesRejectionInTx, type AccountScopedWrite } from "@/app/encryption/accountScopedWritePolicy";

import type { Tx } from "@/storage/inTx";
import { prismaRuntime as Prisma } from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type {
    ReviewCommentAccountEncryptionMigrationPersistence,
    ReviewCommentAccountEncryptionMigrationStoredComment,
    ReviewCommentAccountEncryptionMigrationStoredEvent,
} from "./accountEncryptionMigration";

export const REVIEW_COMMENT_CANONICAL_SENSITIVE_LAYOUT_MARKER_JSON =
    '{"v":1,"layout":"review_comment_sensitive_in_body_v1"}';

const STORED_REVIEW_COMMENT_ANCHOR_SCHEMA = createStoredReadSchema(ReviewCommentAnchorV1Schema);
const STORED_REVIEW_COMMENT_STRUCTURAL_SCHEMA = createStoredReadSchema(ReviewCommentStructuralV1Schema);
const STORED_REVIEW_COMMENT_ANCHOR_INDEX_SCHEMA = createStoredReadSchema(ReviewCommentAnchorIndexV1Schema);
const STORED_REVIEW_COMMENT_MIGRATION_SOURCE_SCHEMA = createStoredReadSchema(ReviewCommentSensitiveMigrationSourceV1Schema);
const STORED_REVIEW_COMMENT_EVENT_SCHEMA = createStoredReadSchema(ReviewCommentEventV1Schema);

export type ReviewCommentMigrationStorageCommentRow = {
    id: string;
    account_id: string;
    review_id?: string | null;
    round_ordinal?: number | bigint | null;
    project_id: string | null;
    workspace_json?: string | null;
    finding_identity?: string | null;
    finding_severity?: string | null;
    reviewed_fingerprint?: string | null;
    review_triage_status?: string | null;
    workspace_id: string | null;
    session_id: string | null;
    run_id: string | null;
    engine_id: string | null;
    finding_id: string | null;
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

export type ReviewCommentMigrationStorageEventRow = {
    event_id: string;
    comment_id: string;
    account_id: string;
    review_id?: string | null;
    project_id: string | null;
    workspace_json?: string | null;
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

export type ReviewCommentCanonicalStorageValues = Readonly<{
    anchorJson: string;
    snapshotEnvelopeJson: string;
    bodyEnvelopeJson: string;
    editsJson: string;
    evidenceJson: null;
    transitionsJson: string;
    fingerprintJson: string | null;
    linkedRefsJson: null;
    suggestedFixJson: null;
    metadataJson: null;
    tombstoneJson: string | null;
}>;

function parseJson(value: string): unknown {
    return JSON.parse(value);
}

function toNumber(value: number | bigint): number {
    return typeof value === "bigint" ? Number(value) : value;
}

function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    return `{${Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
        .join(",")}}`;
}

const CANONICAL_SENSITIVE_LAYOUT_MARKER_CANONICAL_JSON = canonicalJson(
    parseJson(REVIEW_COMMENT_CANONICAL_SENSITIVE_LAYOUT_MARKER_JSON),
);

export function isReviewCommentCanonicalSensitiveLayout(
    row: ReviewCommentMigrationStorageCommentRow,
): boolean {
    if (row.snapshot_envelope_json === REVIEW_COMMENT_CANONICAL_SENSITIVE_LAYOUT_MARKER_JSON) {
        return true;
    }
    try {
        return canonicalJson(parseJson(row.snapshot_envelope_json))
            === CANONICAL_SENSITIVE_LAYOUT_MARKER_CANONICAL_JSON;
    } catch {
        return false;
    }
}

function anchorIndexFromLegacy(value: unknown): ReviewCommentAnchorIndexV1 {
    const anchor = STORED_REVIEW_COMMENT_ANCHOR_SCHEMA.parse(value);
    return ReviewCommentAnchorIndexV1Schema.parse({
        kind: anchor.kind,
    });
}

function structuralEditHistory(value: unknown): unknown[] {
    if (!Array.isArray(value)) throw new Error("review_comment_migration_inventory_mismatch");
    return value.map((item) => {
        if (!item || typeof item !== "object") {
            throw new Error("review_comment_migration_inventory_mismatch");
        }
        const edit = item as Record<string, unknown>;
        return {
            editId: edit.editId,
            editedAt: edit.editedAt,
            editedBy: edit.editedBy,
        };
    });
}

function structuralTransitionHistory(value: unknown): unknown[] {
    if (!Array.isArray(value)) throw new Error("review_comment_migration_inventory_mismatch");
    return value.map((item) => {
        if (!item || typeof item !== "object") {
            throw new Error("review_comment_migration_inventory_mismatch");
        }
        const {
            reason: _reason,
            evidence: _evidence,
            ...structural
        } = item as Record<string, unknown>;
        return structural;
    });
}

function structuralTombstone(value: unknown): unknown {
    if (!value || typeof value !== "object") {
        throw new Error("review_comment_migration_inventory_mismatch");
    }
    const { reason: _reason, ...structural } = value as Record<string, unknown>;
    return structural;
}

function fingerprintIndex(value: unknown): unknown {
    if (!value || typeof value !== "object") {
        throw new Error("review_comment_migration_inventory_mismatch");
    }
    return {
        normalizedMessageHash: (value as Record<string, unknown>).normalizedMessageHash,
    };
}

export function buildReviewCommentStructuralFromStorageRow(
    row: ReviewCommentMigrationStorageCommentRow,
    canonicalLayout?: boolean,
): ReviewCommentStructuralV1 {
    const current = canonicalLayout ?? isReviewCommentCanonicalSensitiveLayout(row);
    return STORED_REVIEW_COMMENT_STRUCTURAL_SCHEMA.parse({
        v: 1,
        id: row.id,
        accountId: row.account_id,
        reviewId: row.review_id ?? undefined,
        roundOrdinal: row.round_ordinal == null ? undefined : toNumber(row.round_ordinal),
        projectId: row.project_id ?? undefined,
        workspace: row.workspace_json ? parseJson(row.workspace_json) : undefined,
        findingIdentity: row.finding_identity ?? undefined,
        findingSeverity: row.finding_severity ?? undefined,
        reviewedFingerprint: row.reviewed_fingerprint ?? undefined,
        reviewTriageStatus: row.review_triage_status ?? undefined,
        workspaceId: row.workspace_id ?? undefined,
        sessionId: row.session_id ?? undefined,
        runId: row.run_id ?? undefined,
        engineId: row.engine_id ?? undefined,
        findingId: row.finding_id ?? undefined,
        anchorIndex: current
            ? STORED_REVIEW_COMMENT_ANCHOR_INDEX_SCHEMA.parse(parseJson(row.anchor_json))
            : anchorIndexFromLegacy(parseJson(row.anchor_json)),
        bodyVersion: toNumber(row.body_version),
        editHistory: structuralEditHistory(parseJson(row.edits_json)),
        author: parseJson(row.author_json),
        state: row.state,
        flags: parseJson(row.flags_json),
        dispositions: parseJson(row.dispositions_json),
        parentCommentId: row.parent_comment_id ?? undefined,
        threadId: row.thread_id,
        transitionHistory: structuralTransitionHistory(parseJson(row.transitions_json)),
        tombstone: row.tombstone_json
            ? structuralTombstone(parseJson(row.tombstone_json))
            : undefined,
        fingerprintIndex: row.fingerprint_json ? fingerprintIndex(parseJson(row.fingerprint_json)) : undefined,
        createdAt: toNumber(row.created_at),
        updatedAt: toNumber(row.updated_at),
        serverRevision: toNumber(row.server_revision),
    });
}

export function readReviewCommentMigrationSourceFromStorageRow(
    row: ReviewCommentMigrationStorageCommentRow,
    canonicalLayout?: boolean,
): ReviewCommentSensitiveMigrationSourceV1 {
    if (canonicalLayout ?? isReviewCommentCanonicalSensitiveLayout(row)) {
        return ReviewCommentSensitiveMigrationSourceV1Schema.parse({
            v: 1,
            layout: "canonical_v1",
            envelope: StoredJsonContentEnvelopeSchema.parse(parseJson(row.body_envelope_json)),
        });
    }
    const snapshotEnvelope = StoredJsonContentEnvelopeSchema.parse(parseJson(row.snapshot_envelope_json));
    const bodyEnvelope = StoredJsonContentEnvelopeSchema.parse(parseJson(row.body_envelope_json));
    if (snapshotEnvelope.t !== bodyEnvelope.t) {
        throw new Error("review_comment_migration_envelope_mismatch");
    }
    return STORED_REVIEW_COMMENT_MIGRATION_SOURCE_SCHEMA.parse({
        v: 1,
        layout: "legacy_split_v1",
        sourceMode: bodyEnvelope.t === "encrypted" ? "e2ee" : "plain",
        anchor: parseJson(row.anchor_json),
        snapshotEnvelope,
        bodyEnvelope,
        edits: parseJson(row.edits_json),
        ...(row.evidence_json ? { evidence: parseJson(row.evidence_json) } : {}),
        transitions: parseJson(row.transitions_json),
        ...(row.tombstone_json ? { tombstone: parseJson(row.tombstone_json) } : {}),
        ...(row.fingerprint_json ? { fingerprint: parseJson(row.fingerprint_json) } : {}),
        ...(row.linked_refs_json ? { linkedRefs: parseJson(row.linked_refs_json) } : {}),
        ...(row.suggested_fix_json ? { suggestedFix: parseJson(row.suggested_fix_json) } : {}),
        ...(row.metadata_json ? { metadata: parseJson(row.metadata_json) } : {}),
    });
}

export function buildStoredReviewCommentFromStorageRow(
    row: ReviewCommentMigrationStorageCommentRow,
): StoredReviewCommentV1 {
    if (!isReviewCommentCanonicalSensitiveLayout(row)) {
        throw new Error("review_comment_legacy_sensitive_layout");
    }
    const source = readReviewCommentMigrationSourceFromStorageRow(row, true);
    if (source.layout !== "canonical_v1") {
        throw new Error("review_comment_legacy_sensitive_layout");
    }
    return StoredReviewCommentV1Schema.parse({
        v: 1,
        structural: buildReviewCommentStructuralFromStorageRow(row, true),
        sensitiveEnvelope: source.envelope,
    });
}

function eventFromStorageRow(
    row: ReviewCommentMigrationStorageEventRow,
    details: Record<string, unknown>,
): ReviewCommentEventV1 {
    return STORED_REVIEW_COMMENT_EVENT_SCHEMA.parse({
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
        event: details,
    });
}

export function buildReviewCommentStoredEventFromStorageRow(
    row: ReviewCommentMigrationStorageEventRow,
    options?: Readonly<{ requireBoundEnvelope?: boolean }>,
): ReviewCommentAccountEncryptionMigrationStoredEvent {
    const raw = parseJson(row.event_envelope_json);
    const current = options?.requireBoundEnvelope
        ? { success: true as const, data: BoundReviewCommentEventSensitiveEnvelopeV1Schema.parse(raw) }
        : BoundReviewCommentEventSensitiveEnvelopeV1Schema.safeParse(raw);
    if (current.success) {
        const event = eventFromStorageRow(
            row,
            row.client_mutation_id ? { clientMutationId: row.client_mutation_id } : {},
        );
        if (!reviewCommentEventSensitiveBindingMatchesV1({ event, bound: current.data })) {
            throw new Error("review_comment_migration_event_binding_mismatch");
        }
        return {
            event,
            sensitiveEnvelope: current.data,
            sourceLayout:
                classifyReviewCommentEventSensitiveMigrationLayoutV1(
                    current.data.sensitive,
                ),
        };
    }
    const legacySensitive = StoredJsonContentEnvelopeSchema.parse(raw);
    const details = legacySensitive.t === "plain"
        ? legacySensitive.v
        : row.client_mutation_id
            ? { clientMutationId: row.client_mutation_id }
            : {};
    if (!details || typeof details !== "object" || Array.isArray(details)) {
        throw new Error("review_comment_migration_event_binding_mismatch");
    }
    const event = eventFromStorageRow(row, {
        ...(details as Record<string, unknown>),
        ...(row.client_mutation_id ? { clientMutationId: row.client_mutation_id } : {}),
    });
    return {
        event,
        sensitiveEnvelope: bindReviewCommentEventSensitiveEnvelopeV1({
            event,
            requestBinding: ReviewCommentEventRequestBindingV1Schema.parse({
                v: 1,
                accountId: event.accountId,
                projectId: event.projectId,
                actionId: event.eventKind === "created"
                    ? "reviews.comments.create"
                    : event.eventKind === "edited"
                        ? "reviews.comments.edit"
                        : event.eventKind === "transitioned"
                            ? "reviews.comments.transition"
                            : event.eventKind === "replied"
                                ? "reviews.comments.reply"
                                : event.eventKind === "redacted"
                                    ? "reviews.comments.redact"
                                    : event.eventKind === "disposition_set"
                                        ? "reviews.comments.setDisposition"
                                        : "reviews.comments.attachEvidence",
                eventKind: event.eventKind,
                actor: event.actor,
                clientMutationId: row.client_mutation_id ?? `legacy:${event.eventId}`,
                target: event.eventKind === "created"
                    ? { kind: "create" }
                    : { kind: "comment", commentId: event.commentId },
                expectedCurrentness: event.eventKind === "created"
                    ? { kind: "create" }
                    : {
                        kind: "comment",
                        expectedServerRevision: Math.max(1, event.serverRevision - 1),
                    },
            }),
            sensitive: legacySensitive,
        }),
        sourceLayout: "legacy_split_v1",
    };
}

export function buildReviewCommentAccountEncryptionMigrationInventory(params: Readonly<{
    accountId: string;
    commentRows: readonly ReviewCommentMigrationStorageCommentRow[];
    eventRows: readonly ReviewCommentMigrationStorageEventRow[];
}>): readonly ReviewCommentAccountEncryptionMigrationStoredComment[] {
    const eventsByCommentId = new Map<string, ReviewCommentAccountEncryptionMigrationStoredEvent[]>();
    for (const eventRow of params.eventRows) {
        if (eventRow.account_id !== params.accountId) {
            throw new Error("review_comment_migration_inventory_mismatch");
        }
        const current = eventsByCommentId.get(eventRow.comment_id) ?? [];
        current.push(buildReviewCommentStoredEventFromStorageRow(eventRow));
        eventsByCommentId.set(eventRow.comment_id, current);
    }
    const seen = new Set<string>();
    const inventory = params.commentRows.map((row) => {
        if (row.account_id !== params.accountId || seen.has(row.id)) {
            throw new Error("review_comment_migration_inventory_mismatch");
        }
        seen.add(row.id);
        const canonical = isReviewCommentCanonicalSensitiveLayout(row);
        return {
            commentId: row.id,
            accountId: row.account_id,
            serverRevision: toNumber(row.server_revision),
            bodyVersion: toNumber(row.body_version),
            structural: buildReviewCommentStructuralFromStorageRow(row, canonical),
            sensitiveSource: readReviewCommentMigrationSourceFromStorageRow(row, canonical),
            events: eventsByCommentId.get(row.id) ?? [],
        };
    });
    for (const commentId of eventsByCommentId.keys()) {
        if (!seen.has(commentId)) {
            throw new Error("review_comment_migration_inventory_mismatch");
        }
    }
    return inventory;
}

export function buildReviewCommentAccountEncryptionMigrationInventoryResponse(
    inventory: readonly ReviewCommentAccountEncryptionMigrationStoredComment[],
): ReviewCommentAccountEncryptionMigrationInventoryResponseV1 {
    return ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema.parse({
        v: 1,
        items: inventory.map((item) => ({
            structural: item.structural,
            sensitiveSource: item.sensitiveSource,
            events: item.events,
        })),
    });
}

export function buildReviewCommentCanonicalStorageValues(params: Readonly<{
    targetSensitiveEnvelope: StoredJsonContentEnvelope;
}> & (Readonly<{ row: ReviewCommentMigrationStorageCommentRow }> | Readonly<{ structural: ReviewCommentStructuralV1 }>)): ReviewCommentCanonicalStorageValues {
    const structural = "structural" in params ? params.structural : buildReviewCommentStructuralFromStorageRow(params.row);
    const target = params.targetSensitiveEnvelope;
    if (
        target.t === "plain"
        && openReviewCommentSensitiveEnvelopeV1({
            structural,
            envelope: target,
            mode: "plain",
        }).status !== "available"
    ) {
        throw new Error("review_comment_migration_comment_binding_mismatch");
    }
    return {
        anchorJson: JSON.stringify(structural.anchorIndex),
        snapshotEnvelopeJson: REVIEW_COMMENT_CANONICAL_SENSITIVE_LAYOUT_MARKER_JSON,
        bodyEnvelopeJson: JSON.stringify(target),
        editsJson: JSON.stringify(structural.editHistory),
        evidenceJson: null,
        transitionsJson: JSON.stringify(structural.transitionHistory),
        fingerprintJson: structural.fingerprintIndex
            ? JSON.stringify(structural.fingerprintIndex)
            : null,
        linkedRefsJson: null,
        suggestedFixJson: null,
        metadataJson: null,
        tombstoneJson: structural.tombstone
            ? JSON.stringify(structural.tombstone)
            : null,
    };
}

const COMMENT_MIGRATION_SELECT_COLUMNS = [
    "id",
    "account_id",
    "review_id",
    "round_ordinal",
    "project_id",
    "workspace_json",
    "finding_identity",
    "finding_severity",
    "reviewed_fingerprint",
    "review_triage_status",
    "workspace_id",
    "session_id",
    "run_id",
    "engine_id",
    "finding_id",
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

const EVENT_MIGRATION_SELECT_COLUMNS = [
    "event_id",
    "comment_id",
    "account_id",
    "project_id",
    "workspace_json",
    "event_kind",
    "event_envelope_json",
    "bulk_action_id",
    "client_mutation_id",
    "actor_json",
    "author_device_id",
    "client_lamport",
    "server_revision",
    "created_at",
].join(", ");

export function createReviewCommentAccountEncryptionMigrationPersistenceInTx(
    tx: Tx,
): ReviewCommentAccountEncryptionMigrationPersistence {
    // Keep the exact storage bytes read for admission, including legacy JSON
    // serialization, alongside the already-parsed structural record so batched
    // writes retain the original compare-and-swap without re-parsing rows.
    let commentsById = new Map<string, Readonly<{
        row: ReviewCommentMigrationStorageCommentRow;
        structural: ReviewCommentStructuralV1;
    }>>();
    let eventsById = new Map<string, ReviewCommentMigrationStorageEventRow>();
    return {
        async readInventory(accountId) {
            const commentRows = await tx.$queryRaw<ReviewCommentMigrationStorageCommentRow[]>(Prisma.sql`
                SELECT ${Prisma.raw(COMMENT_MIGRATION_SELECT_COLUMNS)}
                FROM review_comments
                WHERE account_id = ${accountId} AND review_id IS NULL
                ORDER BY id ASC
            `);
            if (commentRows.length === 0) {
                commentsById = new Map();
                eventsById = new Map();
                return [];
            }
            const eventRows = await tx.$queryRaw<ReviewCommentMigrationStorageEventRow[]>(Prisma.sql`
                SELECT ${Prisma.raw(EVENT_MIGRATION_SELECT_COLUMNS)}
                FROM review_comment_events
                WHERE account_id = ${accountId}
                    AND comment_id IN (SELECT id FROM review_comments WHERE account_id = ${accountId} AND review_id IS NULL)
                ORDER BY comment_id ASC, server_revision ASC, event_id ASC
            `);
            const inventory = buildReviewCommentAccountEncryptionMigrationInventory({
                accountId,
                commentRows,
                eventRows,
            });
            commentsById = new Map(commentRows.map((row, index) => [row.id, { row, structural: inventory[index]!.structural }]));
            eventsById = new Map(eventRows.map(row => [row.event_id, row]));
            return inventory;
        },
        async readPublicationCorrelationCount(accountId) {
            // Every retained row counts: settlement is recorded inside `target_json`
            // rather than by deleting the correlation.
            const rows = await tx.$queryRaw<Array<{ count: number | bigint }>>(Prisma.sql`
                SELECT COUNT(*) AS count
                FROM review_comment_publication_correlations
                WHERE account_id = ${accountId}
                    AND (comment_id IS NULL OR comment_id IN (SELECT id FROM review_comments WHERE account_id = ${accountId} AND review_id IS NULL))
            `);
            return toNumber(rows[0]?.count ?? 0);
        },
        async rewriteSensitiveEnvelopes(params) {
            const writes: AccountScopedWrite[] = [];
            for (const item of params.items) {
                if (item.targetSensitiveEnvelope.t === "encrypted") {
                    writes.push({ kind: "review_comment_sensitive", ciphertext: item.targetSensitiveEnvelope.c });
                }
                for (const event of item.events) {
                    const { sensitive } = event.targetSensitiveEnvelope;
                    if (sensitive.t === "encrypted") writes.push({ kind: "review_comment_event_sensitive", ciphertext: sensitive.c });
                }
            }
            if (await readAccountScopedTargetWritesRejectionInTx(tx, params.accountId, params.targetMode, writes)) {
                throw new Error("review_comment_migration_write_policy_mismatch");
            }
            const comments = params.items.map(item => {
                const entry = commentsById.get(item.commentId)!;
                return { item, row: entry.row, values: buildReviewCommentCanonicalStorageValues({
                    structural: entry.structural, targetSensitiveEnvelope: item.targetSensitiveEnvelope,
                }) };
            });
            // Six CASE columns use two binds per row; the CAS uses five.
            // The Account scope and canonical layout marker are fixed binds.
            for (const chunk of portableQueryChunks({ values: comments, bindingsPerValue: 17, fixedBindings: 2 })) {
                const columns = [
                    ["anchor_json", "anchorJson"],
                    ["body_envelope_json", "bodyEnvelopeJson"],
                    ["edits_json", "editsJson"],
                    ["transitions_json", "transitionsJson"],
                    ["fingerprint_json", "fingerprintJson"],
                    ["tombstone_json", "tombstoneJson"],
                ] as const;
                const assignments = columns.map(([column, key]) => Prisma.sql`
                    ${Prisma.raw(column)} = CASE id ${Prisma.join(chunk.map(({ item, values }) =>
                        Prisma.sql`WHEN ${item.commentId} THEN ${values[key]}`), " ")} END`);
                const affected = await tx.$executeRaw(Prisma.sql`
                    UPDATE review_comments
                    SET ${Prisma.join(assignments)},
                        snapshot_envelope_json = ${REVIEW_COMMENT_CANONICAL_SENSITIVE_LAYOUT_MARKER_JSON},
                        evidence_json = NULL, linked_refs_json = NULL,
                        suggested_fix_json = NULL, metadata_json = NULL
                    WHERE account_id = ${params.accountId} AND review_id IS NULL
                        AND (${Prisma.join(chunk.map(({ item, row }) => Prisma.sql`
                            (id = ${item.commentId} AND server_revision = ${item.expectedServerRevision}
                                AND body_version = ${item.expectedBodyVersion}
                                AND snapshot_envelope_json = ${row.snapshot_envelope_json}
                                AND body_envelope_json = ${row.body_envelope_json})`), " OR ")})
                `);
                if (affected !== chunk.length) throw new Error("review_comment_migration_inventory_mismatch");
            }
            const events = params.items.flatMap(item => item.events.map(event => ({
                commentId: item.commentId, event, row: eventsById.get(event.eventId)!,
            })));
            // Event CASE uses two binds, and its original-byte CAS uses three.
            for (const chunk of portableQueryChunks({ values: events, bindingsPerValue: 5, fixedBindings: 1 })) {
                const affected = await tx.$executeRaw(Prisma.sql`
                    UPDATE review_comment_events
                    SET event_envelope_json = CASE event_id ${Prisma.join(chunk.map(({ event }) =>
                        Prisma.sql`WHEN ${event.eventId} THEN ${JSON.stringify(event.targetSensitiveEnvelope)}`), " ")} END
                    WHERE account_id = ${params.accountId}
                        AND (${Prisma.join(chunk.map(({ commentId, event, row }) => Prisma.sql`
                            (comment_id = ${commentId} AND event_id = ${event.eventId}
                                AND event_envelope_json = ${row.event_envelope_json})`), " OR ")})
                `);
                if (affected !== chunk.length) throw new Error("review_comment_migration_inventory_mismatch");
            }
        },
    };
}
