import { TriageTaskOriginReviewV1Schema } from '../../actions/taskReviewProtocol.js';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { SessionIndexedIdentifierMaxLengthV1 } from '@happier-dev/plugin-sdk/sessions';
import { CORPUS_COLLECTION_MIGRATIONS } from './migrations.js';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import {
    MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1,
    TriageConfiguredSourceInstanceV1JsonSchema,
    TriageAdmittedReviewV1Schema,
    TriageEntryRefV1JsonSchema,
    TriageReviewSkipV1Schema,
    PullRequestReviewResolvedRulesV1Schema,
} from '@happier-dev/triage-protocol/v1';

import {
    CORPUS_IDENTITY_TAG_LENGTH,
    CORPUS_IDENTITY_TAG_PATTERN,
    CORPUS_SESSION_LINKS_COLLECTION_ID,
    CORPUS_SESSION_LINKS_FIELD,
    CORPUS_SESSION_LINKS_INDEX_ID,
    CORPUS_SESSION_LINKS_UI_QUERY_ID,
    CORPUS_SESSION_LINKS_UI_QUERY_PAGE_SIZE,
    CORPUS_SOURCE_INSTANCES_COLLECTION_ID,
    CORPUS_SOURCE_INSTANCES_FIELD,
    CORPUS_SOURCE_INSTANCES_INDEX_ID,
    CORPUS_SOURCE_INSTANCE_LIFECYCLE,
    CORPUS_SOURCE_INSTANCE_RETIRED_REASONS,
    CORPUS_USER_MARKS_COLLECTION_ID,
    CORPUS_USER_MARKS_FIELD,
    CORPUS_USER_MARKS_INDEX_ID,
} from './ids.js';

/**
 * The declared Account Collections: exactly the three that hold durable user
 * state.
 *
 * Separation is by **writer**, not by topic. Each declared index is a
 * disclosure decision — an index value is plaintext server metadata even on an
 * E2EE Account — so every index below names the order it serves, and a "just in
 * case" index is a defect rather than a tuning choice. Between them a plaintext
 * and an E2EE Account disclose the same shapes: how many sources are
 * configured, how many entries have links, how many entries are pinned, and
 * which Sessions are involved.
 */

/** Every durable identity is a fixed-width tag over the row-id alphabet. */
const IDENTITY_TAG_SCHEMA: PluginJsonSchema = {
    type: 'string',
    minLength: CORPUS_IDENTITY_TAG_LENGTH,
    maxLength: CORPUS_IDENTITY_TAG_LENGTH,
    pattern: CORPUS_IDENTITY_TAG_PATTERN,
};

/** Our own clock, in milliseconds. Never a provider clock. */
const TIMESTAMP_MS_SCHEMA: PluginJsonSchema = { type: 'integer', minimum: 0 };

// Embedded resolved rules use the enclosing Collection's JSON Schema dialect,
// as in the published v3 declaration.
const { $schema: _reviewRulesDialect, ...STORED_REVIEW_SKIP_RULES_SCHEMA } = PullRequestReviewResolvedRulesV1Schema.jsonSchema;

const boundedText = (maxLength: number): PluginJsonSchema => ({
    type: 'string',
    minLength: 1,
    maxLength,
});

const IDENTIFIER_SCHEMA = boundedText(MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1);
const SESSION_ID_SCHEMA = boundedText(SessionIndexedIdentifierMaxLengthV1);
// Canonical public Plugin and contribution-local ids are each at most 256
// ASCII bytes; the slash-qualified projection therefore reaches 513 bytes.
const SOURCE_QUALIFIED_ID_SCHEMA = boundedText(513);
// Durable displays use the Collection's measured private-value envelope.
const TEXT_SCHEMA: PluginJsonSchema = { type: 'string', minLength: 1 };

const CORPUS_MIGRATION_ARTIFACT = {
    artifactId: 'triage-collection-migrations',
    exportName: 'collectionMigrations',
} as const;

/** The two display values a mark keeps so it stays nameable on its own bytes. */
const MARK_DISPLAY_SCHEMA: PluginJsonSchema = {
    type: 'object',
    properties: { title: TEXT_SCHEMA, scopeLabel: TEXT_SCHEMA },
    required: ['title', 'scopeLabel'],
    additionalProperties: false,
};

export const CORPUS_SOURCE_INSTANCES_COLLECTION = defineAccountCollection({
    id: CORPUS_SOURCE_INSTANCES_COLLECTION_ID,
    schemaVersion: 4,
    readableSchemaVersions: [1, 2, 3, 4],
    schema: {
        type: 'object',
        properties: {
            [CORPUS_SOURCE_INSTANCES_FIELD.instanceTag]: IDENTITY_TAG_SCHEMA,
            [CORPUS_SOURCE_INSTANCES_FIELD.sourceQualifiedId]: SOURCE_QUALIFIED_ID_SCHEMA,
            [CORPUS_SOURCE_INSTANCES_FIELD.lifecycle]: {
                type: 'string',
                enum: [CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, CORPUS_SOURCE_INSTANCE_LIFECYCLE.retired],
            },
            [CORPUS_SOURCE_INSTANCES_FIELD.configuredAtMs]: TIMESTAMP_MS_SCHEMA,
            [CORPUS_SOURCE_INSTANCES_FIELD.configured]: TriageConfiguredSourceInstanceV1JsonSchema,
            [CORPUS_SOURCE_INSTANCES_FIELD.retiredReason]: {
                type: 'string',
                enum: [...CORPUS_SOURCE_INSTANCE_RETIRED_REASONS],
            },
        },
        required: [
            CORPUS_SOURCE_INSTANCES_FIELD.instanceTag,
            CORPUS_SOURCE_INSTANCES_FIELD.sourceQualifiedId,
            CORPUS_SOURCE_INSTANCES_FIELD.lifecycle,
            CORPUS_SOURCE_INSTANCES_FIELD.configuredAtMs,
            CORPUS_SOURCE_INSTANCES_FIELD.configured,
        ],
        additionalProperties: false,
    },
    rowIdField: CORPUS_SOURCE_INSTANCES_FIELD.instanceTag,
    identityFields: [CORPUS_SOURCE_INSTANCES_FIELD.instanceTag],
    /**
     * The exact account ref, the source-local matching key and the source's
     * routing configuration stay inside the private `configured` payload. Only
     * the installed contribution identity — which the contribution set already
     * discloses — and the lifecycle ordinal are projected.
     */
    serverReadable: [
        CORPUS_SOURCE_INSTANCES_FIELD.sourceQualifiedId,
        CORPUS_SOURCE_INSTANCES_FIELD.lifecycle,
        CORPUS_SOURCE_INSTANCES_FIELD.configuredAtMs,
    ],
    indexes: [{
        // Enumerating configured instances for Settings, view-driven refresh and
        // configured-tuple matching. It discloses how many instances exist and
        // how many are retired.
        id: CORPUS_SOURCE_INSTANCES_INDEX_ID.byLifecycle,
        fields: [
            { field: CORPUS_SOURCE_INSTANCES_FIELD.lifecycle, direction: 'asc' },
            { field: CORPUS_SOURCE_INSTANCES_FIELD.configuredAtMs, direction: 'asc' },
        ],
    }],
    uiQueries: [],
    relations: [],
    // Native, reserved host Connected Account and credentialless Account-data
    // bindings widen the configured union; retained configuration stays valid.
    migrations: CORPUS_COLLECTION_MIGRATIONS[CORPUS_SOURCE_INSTANCES_COLLECTION_ID],
    migrationArtifact: CORPUS_MIGRATION_ARTIFACT,
});

export const CORPUS_SESSION_LINKS_COLLECTION = defineAccountCollection({
    id: CORPUS_SESSION_LINKS_COLLECTION_ID,
    schemaVersion: 3,
    readableSchemaVersions: [1, 2, 3],
    schema: {
        type: 'object',
        properties: {
            [CORPUS_SESSION_LINKS_FIELD.linkTag]: IDENTITY_TAG_SCHEMA,
            [CORPUS_SESSION_LINKS_FIELD.entryTag]: IDENTITY_TAG_SCHEMA,
            [CORPUS_SESSION_LINKS_FIELD.sessionId]: SESSION_ID_SCHEMA,
            [CORPUS_SESSION_LINKS_FIELD.linkedAtMs]: TIMESTAMP_MS_SCHEMA,
            [CORPUS_SESSION_LINKS_FIELD.entryRef]: TriageEntryRefV1JsonSchema,
            [CORPUS_SESSION_LINKS_FIELD.identityEntryRef]: TriageEntryRefV1JsonSchema,
            [CORPUS_SESSION_LINKS_FIELD.displayPathAtLink]: TEXT_SCHEMA,
        },
        required: [
            CORPUS_SESSION_LINKS_FIELD.linkTag,
            CORPUS_SESSION_LINKS_FIELD.entryTag,
            CORPUS_SESSION_LINKS_FIELD.sessionId,
            CORPUS_SESSION_LINKS_FIELD.linkedAtMs,
            CORPUS_SESSION_LINKS_FIELD.entryRef,
            CORPUS_SESSION_LINKS_FIELD.identityEntryRef,
            CORPUS_SESSION_LINKS_FIELD.displayPathAtLink,
        ],
        additionalProperties: false,
    },
    rowIdField: CORPUS_SESSION_LINKS_FIELD.linkTag,
    identityFields: [
        CORPUS_SESSION_LINKS_FIELD.linkTag,
        CORPUS_SESSION_LINKS_FIELD.entryTag,
    ],
    serverReadable: [
        CORPUS_SESSION_LINKS_FIELD.entryTag,
        CORPUS_SESSION_LINKS_FIELD.sessionId,
        CORPUS_SESSION_LINKS_FIELD.linkedAtMs,
    ],
    indexes: [
        {
            // The surface reading one entry's links, and the merge retarget.
            id: CORPUS_SESSION_LINKS_INDEX_ID.byEntry,
            fields: [{ field: CORPUS_SESSION_LINKS_FIELD.entryTag, direction: 'asc' }],
        },
        {
            // A Session reading its linked entries; host ids are already plaintext.
            id: CORPUS_SESSION_LINKS_INDEX_ID.bySession,
            fields: [{ field: CORPUS_SESSION_LINKS_FIELD.sessionId, direction: 'asc' }],
        },
    ],
    uiQueries: [{
        // The Session cockpit's one read. It is prefixed on the mounted
        // `SessionId` so a mount can only ever see its own Session's links, and
        // it projects the link's own clock alone: the entry a link points at is
        // not stored anywhere, so the private row's frozen display path — read
        // by the same mount's Data client — is what a row renders from.
        id: CORPUS_SESSION_LINKS_UI_QUERY_ID.linkedForSession,
        indexId: CORPUS_SESSION_LINKS_INDEX_ID.bySession,
        parameters: {
            [CORPUS_SESSION_LINKS_FIELD.sessionId]: {
                kind: 'string',
                maxUtf8Bytes: SessionIndexedIdentifierMaxLengthV1,
            },
        },
        prefix: [{ kind: 'parameter', parameterId: CORPUS_SESSION_LINKS_FIELD.sessionId }],
        order: 'asc',
        pageSize: CORPUS_SESSION_LINKS_UI_QUERY_PAGE_SIZE,
        projectedFields: [CORPUS_SESSION_LINKS_FIELD.linkedAtMs],
    }],
    relations: [{
        id: 'session',
        kind: 'host',
        field: CORPUS_SESSION_LINKS_FIELD.sessionId,
        hostKind: 'session',
    }],
    // The canonical contribution-id grammar widened; retained links keep their addresses.
    migrations: CORPUS_COLLECTION_MIGRATIONS[CORPUS_SESSION_LINKS_COLLECTION_ID],
    migrationArtifact: CORPUS_MIGRATION_ARTIFACT,
});

export const CORPUS_USER_MARKS_COLLECTION = defineAccountCollection({
    id: CORPUS_USER_MARKS_COLLECTION_ID,
    schemaVersion: 3,
    readableSchemaVersions: [1, 2, 3],
    schema: {
        type: 'object',
        properties: {
            [CORPUS_USER_MARKS_FIELD.markTag]: IDENTITY_TAG_SCHEMA,
            [CORPUS_USER_MARKS_FIELD.pinned]: { type: 'boolean' },
            [CORPUS_USER_MARKS_FIELD.markedAtMs]: TIMESTAMP_MS_SCHEMA,
            [CORPUS_USER_MARKS_FIELD.entryRef]: TriageEntryRefV1JsonSchema,
            [CORPUS_USER_MARKS_FIELD.displayAtMark]: MARK_DISPLAY_SCHEMA,
            // Optional private intent widens the existing contract; no new index
            // or row migration is needed for retained marks without an origin.
            [CORPUS_USER_MARKS_FIELD.originReview]: TriageTaskOriginReviewV1Schema.jsonSchema,
            // The v3 storage contract has no length bound. Review receipts and the mark writer enforce a non-empty ID.
            [CORPUS_USER_MARKS_FIELD.admittedReview]: {
                ...TriageAdmittedReviewV1Schema.jsonSchema,
                properties: {
                    ...TriageAdmittedReviewV1Schema.jsonSchema.properties,
                    reviewId: { type: 'string' },
                },
            },
            // Private payload beside the admitted Review: never projected or indexed, sealed on an E2EE Account.
            // Published v3 marks retain the resolved rules, including inline severity.
            // The detail reader projects only rules that can decide a skip.
            [CORPUS_USER_MARKS_FIELD.reviewSkip]: {
                ...TriageReviewSkipV1Schema.jsonSchema,
                properties: {
                    ...TriageReviewSkipV1Schema.jsonSchema.properties,
                    rules: STORED_REVIEW_SKIP_RULES_SCHEMA,
                },
            },
            [CORPUS_USER_MARKS_FIELD.originError]: {
                type: 'object',
                properties: { entryRef: TriageEntryRefV1JsonSchema, display: MARK_DISPLAY_SCHEMA },
                required: ['entryRef', 'display'],
                additionalProperties: false,
            },
            // The reader's fix-PR choice (`design/FIX-LINK.md`). Private payload:
            // never projected, never indexed, sealed on an E2EE Account. Durable
            // intent is retained independently of relationship query page sizes.
            [CORPUS_USER_MARKS_FIELD.fixPullRequests]: {
                type: 'object',
                properties: {
                    linked: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                entryRef: TriageEntryRefV1JsonSchema,
                                displayAtLink: MARK_DISPLAY_SCHEMA,
                                linkedAtMs: TIMESTAMP_MS_SCHEMA,
                            },
                            required: ['entryRef', 'displayAtLink', 'linkedAtMs'],
                            additionalProperties: false,
                        },
                    },
                    dismissed: {
                        type: 'array',
                        items: TriageEntryRefV1JsonSchema,
                    },
                },
                required: ['linked', 'dismissed'],
                additionalProperties: false,
            },
        },
        required: [
            CORPUS_USER_MARKS_FIELD.markTag,
            CORPUS_USER_MARKS_FIELD.pinned,
            CORPUS_USER_MARKS_FIELD.markedAtMs,
            CORPUS_USER_MARKS_FIELD.entryRef,
            CORPUS_USER_MARKS_FIELD.displayAtMark,
        ],
        additionalProperties: false,
    },
    rowIdField: CORPUS_USER_MARKS_FIELD.markTag,
    identityFields: [CORPUS_USER_MARKS_FIELD.markTag],
    serverReadable: [
        CORPUS_USER_MARKS_FIELD.pinned,
        CORPUS_USER_MARKS_FIELD.markedAtMs,
    ],
    indexes: [{
        // The pinned section: the marks query owns its cursor, order and count.
        id: CORPUS_USER_MARKS_INDEX_ID.byPinned,
        fields: [
            { field: CORPUS_USER_MARKS_FIELD.pinned, direction: 'asc' },
            { field: CORPUS_USER_MARKS_FIELD.markedAtMs, direction: 'desc' },
        ],
    }],
    uiQueries: [],
    relations: [],
    // Fix-PR intent is optional; existing pin intent and display bytes survive.
    migrations: CORPUS_COLLECTION_MIGRATIONS[CORPUS_USER_MARKS_COLLECTION_ID],
    migrationArtifact: CORPUS_MIGRATION_ARTIFACT,
});

/**
 * Every declared Account Collection, in one place, for the checks that reason
 * about the set rather than about one Collection.
 *
 * The manifest does not compose this array: `definePlugin` names each
 * definition under its own local id and projects both the static declaration
 * and the executable migration half from it, so there is one owner for the two
 * halves instead of a hand-maintained map beside these definitions.
 */
export const CORPUS_ACCOUNT_COLLECTIONS = [
    CORPUS_SOURCE_INSTANCES_COLLECTION,
    CORPUS_SESSION_LINKS_COLLECTION,
    CORPUS_USER_MARKS_COLLECTION,
] as const;
