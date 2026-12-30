import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { PileApplyResultV1Schema, StorageItemRefV1Schema, StorageItemV1Schema } from './storageV1.js';
import { ExternalSessionsSourceSchema } from '../sessions/external/sourceCatalog.js';

export const LOCAL_HISTORY_NOTICE_DAYS = 7;

const text = () => z.string().check(z.minLength(1));
const count = () => z.number().check(z.int(), z.nonnegative());
const days = () => z.number().check(z.int(), z.minimum(1));
const period = () => z.union([days(), z.literal('never')]);
const target = () => ({ serverId: z.optional(text()), machineId: text() });

export const LocalHistorySourceV1Schema = lazyZodSchema(() => z.strictObject({
    agentId: text(), sourceKey: text(),
}));
export type LocalHistorySourceV1 = z.infer<typeof LocalHistorySourceV1Schema>;
export const LocalHistoryItemV1Schema = lazyZodSchema(() => z.strictObject({
    source: LocalHistorySourceV1Schema,
    remoteSessionId: text().check(z.regex(/^(?!\.{1,2}$)[^/\\\u0000]+$/u)),
}));
export type LocalHistoryItemV1 = z.infer<typeof LocalHistoryItemV1Schema>;
export const AgentLocalHistoryRetentionV1Schema = lazyZodSchema(() => z.strictObject({
    currentDays: z.nullable(days()), never: z.boolean(), defaultDays: days(), minDays: days(),
    presets: z.array(days()), neverDays: z.nullable(days()), writable: z.boolean(),
    blockedReason: z.optional(z.enum(['managed', 'unreadable'])),
}));
export type AgentLocalHistoryRetentionV1 = z.infer<typeof AgentLocalHistoryRetentionV1Schema>;

export const LocalHistorySessionRowV1Schema = lazyZodSchema(() => z.strictObject({
    ...LocalHistoryItemV1Schema.shape,
    title: z.string(), project: z.nullable(z.string()), updatedAtMs: count(),
    sizeBytes: z.nullable(count()), subagentTranscripts: z.nullable(count()),
    linkedSessionId: z.nullable(text()), leavesAtMs: z.nullable(count()), kept: z.boolean(),
    ref: z.nullable(StorageItemRefV1Schema), item: z.nullable(StorageItemV1Schema),
    externalSource: z.optional(ExternalSessionsSourceSchema),
}));
export type LocalHistorySessionRowV1 = z.infer<typeof LocalHistorySessionRowV1Schema>;

const retentionChange = () => ({ source: LocalHistorySourceV1Schema, days: period() });
export const LocalHistoryManagementCapabilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('allowed', [
    z.strictObject({ allowed: z.literal(true) }),
    z.strictObject({ allowed: z.literal(false), reason: z.enum(['codex_retained_by_rule', 'database_store', 'agent_retention']) }),
]));
export type LocalHistoryManagementCapabilityV1 = z.infer<typeof LocalHistoryManagementCapabilityV1Schema>;
export const LocalHistoryStatusInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), includeTotals: z.optional(z.boolean()),
    includeCleanupCapabilities: z.optional(z.literal(true)),
    retentionPreview: z.optional(z.strictObject(retentionChange())),
}));
export type LocalHistoryStatusInputV1 = z.infer<typeof LocalHistoryStatusInputV1Schema>;
export const LocalHistoryStatusResultV1Schema = lazyZodSchema(() => z.strictObject({
    sources: z.array(z.strictObject({
        source: LocalHistorySourceV1Schema, label: text(), storage: z.enum(['files', 'database']),
        canKeep: z.boolean(), retention: z.nullable(AgentLocalHistoryRetentionV1Schema),
        /** Why the Agent's cleanup period could not be read; `retention` is then null. */
        unavailableCode: z.optional(text()),
        bulkRemove: z.optional(LocalHistoryManagementCapabilityV1Schema),
        cleanup: z.optional(LocalHistoryManagementCapabilityV1Schema),
        olderThanDays: z.nullable(days()), count: z.nullable(count()), sizeBytes: z.nullable(count()),
        /** Omitted when the census or native retention is unknown, or totals were not requested. */
        leavingSoonCount: z.optional(count()),
    })),
    keptDueAtMs: z.nullable(count()), retentionPreviewCount: z.optional(count()),
    leavingSoonCount: z.optional(count()),
}));
export type LocalHistoryStatusResultV1 = z.infer<typeof LocalHistoryStatusResultV1Schema>;

export const LocalHistorySessionsListInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), source: z.optional(LocalHistorySourceV1Schema), search: z.optional(z.string()), project: z.optional(z.string()),
    /** A project facet value. The legacy `project` input searches by substring. */
    projectPath: z.optional(text()),
    kept: z.optional(z.boolean()), linked: z.optional(z.boolean()), leavingSoon: z.optional(z.boolean()),
    sort: z.optional(z.enum(['newest', 'oldest', 'largest', 'leaving'])),
    cursor: z.optional(text()), pageSize: z.optional(count().check(z.minimum(1))),
}));
export type LocalHistorySessionsListInputV1 = z.infer<typeof LocalHistorySessionsListInputV1Schema>;
export const LocalHistorySessionsListResultV1Schema = lazyZodSchema(() => z.strictObject({
    rows: z.array(LocalHistorySessionRowV1Schema), nextCursor: z.nullable(text()), totalCount: count(),
    /** Observed project paths across the matching result, before paging. */
    projectFacets: z.optional(z.strictObject({ paths: z.array(text()), complete: z.boolean() })),
    /** Linked-only results contain proven matches, but the Account lookup did not cover every candidate. */
    annotationsIncomplete: z.optional(z.literal(true)),
    unavailableSources: z.optional(z.array(z.strictObject({
        source: LocalHistorySourceV1Schema, label: text(), code: text(), retryable: z.boolean(),
    }))),
}));
export type LocalHistorySessionsListResultV1 = z.infer<typeof LocalHistorySessionsListResultV1Schema>;
export const LocalHistoryDueListInputV1Schema = lazyZodSchema(() => z.strictObject(target()));
export const LocalHistoryDueListResultV1Schema = lazyZodSchema(() => z.strictObject({
    rows: z.array(LocalHistorySessionRowV1Schema), incomplete: z.optional(z.literal(true)),
}));
export type LocalHistoryDueListResultV1 = z.infer<typeof LocalHistoryDueListResultV1Schema>;
export const LocalHistoryItemsInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), items: z.array(LocalHistoryItemV1Schema).check(z.minLength(1)),
}));
export type LocalHistoryItemsInputV1 = z.infer<typeof LocalHistoryItemsInputV1Schema>;
export const LocalHistoryItemsResultV1Schema = lazyZodSchema(() => z.strictObject({ changed: count() }));

export const LocalHistoryRetentionSetInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), ...retentionChange(), expectedCurrentDays: z.optional(z.nullable(days())),
}));
export type LocalHistoryRetentionSetInputV1 = z.infer<typeof LocalHistoryRetentionSetInputV1Schema>;
export const LocalHistoryRetentionSetResultV1Schema = lazyZodSchema(() => z.strictObject({
    currentDays: z.nullable(days()), never: z.boolean(),
}));
export const LocalHistoryCleanupPreviewInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), agentId: text(), olderThanDays: days(),
}));
export type LocalHistoryCleanupPreviewInputV1 = z.infer<typeof LocalHistoryCleanupPreviewInputV1Schema>;
export const LocalHistoryCleanupPreviewResultV1Schema = lazyZodSchema(() => z.strictObject({
    count: count(), bytes: count(), reviewedBatch: z.optional(text()), annotationsIncomplete: z.optional(z.boolean()),
}));
export const LocalHistoryCleanupSetInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...target(), agentId: text(), olderThanDays: z.nullable(days()), expectedCurrentDays: z.optional(z.nullable(days())),
    /** The Action fills this from the same pile expectations shown in its review. */
    reviewedBatch: z.optional(text()),
}));
export type LocalHistoryCleanupSetInputV1 = z.infer<typeof LocalHistoryCleanupSetInputV1Schema>;
export const LocalHistoryCleanupSetResultV1Schema = lazyZodSchema(() => z.strictObject({
    olderThanDays: z.nullable(days()), applied: z.nullable(PileApplyResultV1Schema),
    /** The period was saved, but the reviewed immediate move did not return a result. */
    applicationFailure: z.optional(z.strictObject({ errorCode: text() })),
}));

/** A shorter policy admits sessions that were previously kept. */
export function localHistoryCleanupNeedsReview(next: number | null, current: number | null | undefined): boolean {
    return next !== null && (current == null || next < current);
}
