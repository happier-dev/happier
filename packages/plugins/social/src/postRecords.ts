import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/plugin-sdk/actions';
import { defineAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { ConnectedAccountActionFormSelectionV1Schema, QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { asObject, refusal, type Container, type Post } from './providers/contract.js';
import type { PublishOutcome } from './providers.js';
import { SOCIAL_COLLECTION_MIGRATIONS, SOCIAL_POSTS_MIGRATIONS_ARTIFACT_ID } from './collectionMigrations.js';
import { socialCalendarDate, socialCalendarDayFilter } from './postDates.js';

/** A confirmed unsent remainder is settled and cannot be retried from Queue. */
export function isReconciledFailure(outcome: Record<string, unknown> | null) {
    return outcome?.code === 'verified_unsent' || asObject(outcome?.cause).code === 'verified_unsent';
}

export function isSocialQueuePost(outcome: Record<string, unknown> | null, automationEnabled: boolean) {
    return outcome === null ? automationEnabled
        : outcome.status !== 'published' && outcome.status !== 'cancelled' && !isReconciledFailure(outcome);
}

export const text = defineProtocolString({ minLength: 1 });
export const timestamp = defineProtocolNumber({ integer: true, minimum: 0 });
export const closed = { policy: 'closed' } as const;
export const jsonValue = defineProtocolJsonValue();
export const sha256 = defineProtocolString({ pattern: '^[a-f0-9]{64}$' });
export const artifactRevision = defineProtocolObject({ bodyVersion: timestamp, headerVersion: timestamp.optional() }, closed);
/** A project on a Machine: where a scheduled post's Automation runs and where an app page reads attached files. */
export const scheduledProject = defineProtocolObject({ machineId: text, directory: text, workspaceRefId: text.optional() }, closed);
export const cloudCredential = defineProtocolObject({ resourceId: text, revision: defineProtocolNumber({ integer: true, minimum: 1 }) }, closed);
const brokerPublication = defineProtocolObject({
    brokerId: text, entryDigest: text,
    permission: defineProtocolObject({ permissionId: text, permissionDigest: text }, closed),
    stop: defineProtocolUnion([
        defineProtocolObject({ t: defineProtocolLiteral('plain'), v: jsonValue }, closed),
        defineProtocolObject({ t: defineProtocolLiteral('encrypted'), c: text }, closed),
    ]).optional(),
}, closed);
export const mimeType = defineProtocolUnion([defineProtocolLiteral('image/png'), defineProtocolLiteral('image/jpeg'), defineProtocolLiteral('video/mp4')]);
export const attachmentFields = {
    path: text, altText: text.optional(), sha256: sha256.optional(), artifactId: text.optional(),
    artifactRevision: artifactRevision.optional(), size: timestamp.optional(), mimeType: mimeType.optional(), mediaDeliveryUrl: text.optional(),
};
export const attachment = defineProtocolObject(attachmentFields, closed);
export const postText = defineProtocolString();
export const article = defineProtocolObject({ title: text, canonicalUrl: text.optional(), tags: defineProtocolArray(text).optional() }, closed);
export const providerOperand = {
    account: ConnectedAccountActionFormSelectionV1Schema.optional(),
    contributedAccount: QualifiedConnectedAccountRefSchema.optional(),
};
export const campaignFields = { campaign: text.optional(), keywordListIds: defineProtocolArray(text).optional(), publicToken: text.optional() };
export const publicationFields = { ...campaignFields, attributionSiteId: text.optional() };
const partFields = {
    article: article.optional(),
    media: defineProtocolArray(attachment).optional(),
};
export const part = defineProtocolObject({ text: postText, ...partFields }, closed);
export const parts = defineProtocolArray(part, { minItems: 1 });
export const scheduledCopyUpdateReceipt = defineProtocolObject({
    scheduledPostId: text, scheduledAt: timestamp, contentHash: defineProtocolUnion([sha256, defineProtocolLiteral(null)]),
    revision: timestamp, inverseParts: parts,
}, closed);
export const partOverride = defineProtocolObject({ text: postText.optional(), ...partFields }, closed);
export const selection = ConnectedAccountActionFormSelectionV1Schema;

export type StoredPart = ReturnType<typeof part.parse>;
export type StoredAttachment = NonNullable<StoredPart['media']>[number];
export const postRefs = defineProtocolArray(defineProtocolObject({ id: text, url: text, cid: text.optional() }, closed));
export const brokerTextPublicationOutcome = defineProtocolUnion([
    defineProtocolObject({ status: defineProtocolLiteral('published'), posts: postRefs }, closed),
    defineProtocolObject({
        status: defineProtocolLiteral('partial'), posts: postRefs, failedIndex: timestamp,
        cause: defineProtocolObject({ code: text, details: jsonValue.optional() }, closed),
    }, closed),
    defineProtocolObject({
        status: defineProtocolLiteral('outcome_unknown'), posts: postRefs, failedIndex: timestamp,
        profileUrl: defineProtocolString(), code: defineProtocolLiteral('reconnect_required').optional(),
        container: defineProtocolObject({
            id: text, createdAt: timestamp, expiresAt: timestamp.optional(),
            finalizing: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
        }, closed).optional(),
    }, closed),
]);
export const scheduledPublicationClaim = { status: 'outcome_unknown', code: 'publish_in_progress' } as const;
const approvedScheduledDraft = defineProtocolObject({
    triggerRevision: timestamp, parts, scheduledAt: timestamp, contentHash: sha256.optional(),
    cloudCredential: cloudCredential.optional(), brokerPublication: brokerPublication.optional(), outcome: jsonValue.optional(),
}, closed);

/** Read only worker checkpoint evidence from the existing loose receipt format. */
export function retainedScheduledPublication(outcome: unknown): Container | undefined {
    const receipt = asObject(outcome);
    const container = asObject(receipt.container);
    if (receipt.status !== 'outcome_unknown' || typeof container.id !== 'string' || !container.id
        || typeof container.createdAt !== 'number' || !Number.isFinite(container.createdAt)) return undefined;
    return { id: container.id, createdAt: container.createdAt,
        ...(typeof container.expiresAt === 'number' && Number.isFinite(container.expiresAt) ? { expiresAt: container.expiresAt } : {}),
        ...(container.finalizing === true ? { finalizing: true } : {}),
    };
}

export function recordedPosts(outcome: Record<string, unknown>): readonly Post[] {
    return outcome.posts === undefined ? [] : postRefs.parse(outcome.posts);
}

export function isReschedulableBrokerCredentialFailure(outcome: unknown): boolean {
    const failure = asObject(outcome);
    return failure.status === 'failed'
        && (failure.code === 'broker_credential_withdrawn' || failure.code === 'broker_credential_replaced')
        && recordedPosts(failure).length === 0;
}

export const scheduledPosts = defineAccountCollection({
    id: 'scheduled-posts', schemaVersion: 3, readableSchemaVersions: [1, 2, 3],
    rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
    migrations: SOCIAL_COLLECTION_MIGRATIONS['scheduled-posts'],
    migrationArtifact: { artifactId: SOCIAL_POSTS_MIGRATIONS_ARTIFACT_ID, exportName: 'collectionMigrations' },
    schema: defineProtocolObject({
        id: text, account: QualifiedConnectedAccountRefSchema, parts, scheduledAt: timestamp,
        siteId: text.optional(), teamId: text.optional(), cloudCredential: cloudCredential.optional(), brokerPublication: brokerPublication.optional(),
        ...publicationFields, contentHash: sha256.optional(), approvedDrafts: defineProtocolArray(approvedScheduledDraft).optional(),
        activeDraftRevision: timestamp.optional(),
        automationId: defineProtocolUnion([text, defineProtocolLiteral(null)]), outcome: jsonValue,
    }, closed),
});

type ScheduledPostValue = ReturnType<typeof scheduledPosts.schema.parse>;
type ScheduledDraftContent = Pick<ReturnType<typeof approvedScheduledDraft.parse>,
    'parts' | 'scheduledAt' | 'contentHash' | 'cloudCredential' | 'brokerPublication'>;

export function scheduledDraftContent({ parts, scheduledAt, contentHash, cloudCredential, brokerPublication }: ScheduledDraftContent) {
    return {
        parts, scheduledAt,
        ...(contentHash === undefined ? {} : { contentHash }),
        ...(cloudCredential === undefined ? {} : { cloudCredential }),
        ...(brokerPublication === undefined ? {} : { brokerPublication }),
    };
}

export function withScheduledDraft(value: ScheduledPostValue, draft: ScheduledDraftContent): ScheduledPostValue {
    // An older draft can omit a hash or credential that the current copy has.
    const { contentHash: _currentHash, cloudCredential: _currentCredential, brokerPublication: _currentPermission, ...sharedFields } = value;
    return { ...sharedFields, ...scheduledDraftContent(draft) };
}

export function selectedScheduledDraft(value: ScheduledPostValue, triggerRevision: number) {
    const revisions = value.approvedDrafts;
    return revisions
        ? revisions.find(draft => draft.triggerRevision === triggerRevision) ?? null
        : scheduledDraftContent(value);
}

export function selectedScheduledOutcome(value: ReturnType<typeof scheduledPosts.schema.parse>, triggerRevision?: number) {
    if (triggerRevision === undefined) return value.outcome;
    if (!value.approvedDrafts) return asObject(value.outcome).status === 'cancelled' ? null : value.outcome;
    const draft = value.approvedDrafts.find(item => item.triggerRevision === triggerRevision);
    const outcome = draft?.outcome ?? (value.activeDraftRevision === undefined || value.activeDraftRevision === triggerRevision
        ? value.outcome : null);
    return asObject(outcome).status === 'cancelled' ? null : outcome;
}

/** Write the outcome of the selected draft or of a manual publication of the current post. */
export function withScheduledOutcome<Outcome>(saved: ScheduledPostValue, outcome: Outcome, triggerRevision?: number) {
    // Only an activated draft is sent, so a newer one is current even when saving that was interrupted.
    const newer = triggerRevision !== undefined && (saved.activeDraftRevision === undefined || triggerRevision > saved.activeDraftRevision)
        ? saved.approvedDrafts?.find(draft => draft.triggerRevision === triggerRevision) : undefined;
    const value = newer ? { ...withScheduledDraft(saved, newer), activeDraftRevision: newer.triggerRevision } : saved;
    const activeDraft = triggerRevision === undefined || value.activeDraftRevision === undefined
        || value.activeDraftRevision === triggerRevision;
    return {
        ...value,
        ...(activeDraft ? { outcome } : {}),
        ...(triggerRevision === undefined || !value.approvedDrafts ? {} : { approvedDrafts: value.approvedDrafts.map(draft =>
            draft.triggerRevision === triggerRevision ? { ...draft, outcome } : draft) }),
    };
}

type SocialPostStorage = Pick<PluginInvocationContext['services']['storage'], 'account'>;

export function collection(context: { services: { storage: SocialPostStorage } }) {
    return requireAccountStorage(context, {
        code: 'social_storage_unavailable', message: 'Social post history is unavailable.',
    }).collection(scheduledPosts);
}

type SocialPostReader = Pick<PluginInvocationContext, 'signal'> & {
    services: { storage: SocialPostStorage; actions: Pick<PluginInvocationContext['services']['actions'], 'execute'> };
};

export async function savedPost(id: string, context: SocialPostReader) {
    const row = await collection(context).get(id, { signal: context.signal });
    if (row) return row;
    const cloud = await cloudPost(id, context);
    if (!cloud) throw refusal('scheduled_post_not_found');
    return cloud;
}

export type SavedPostValue = ReturnType<typeof scheduledPosts.schema.parse>;
export type SavedPost = { rowId: string; revision: number; value: SavedPostValue };

async function cloudPost(id: string, context: SocialPostReader): Promise<SavedPost | null> {
    const openedRows: { value: JsonValue; revision: number }[] = [];
    const result = await context.services.actions.execute(SOCIAL_SCHEDULED_POST_ACTION_V1.get, { scheduledPostId: id }, {
        signal: context.signal, cloudSocialPost: { opened: row => { if (row) openedRows.push(row); } },
    });
    if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
    if (!result.found) return null;
    const opened = openedRows[0];
    if (!opened) throw refusal('social_storage_unavailable');
    return { rowId: id, revision: opened.revision, value: scheduledPosts.schema.parse(opened.value) };
}

export async function readScheduledPostHistoryPage(cursor: string | undefined, context: PluginInvocationContext) {
    const { signal, services } = context;
    if (!cursor?.startsWith('cloud:')) {
        const page = await collection(context).query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', cursor }, { signal });
        return { rows: page.rows, nextCursor: page.nextCursor ?? 'cloud:' };
    }
    let openedPage: { rows: readonly { value: JsonValue; revision: number }[]; nextAfterId?: string } | undefined;
    const afterId = cursor.slice('cloud:'.length);
    const result = await services.actions.execute(SOCIAL_SCHEDULED_POST_ACTION_V1.list, afterId ? { afterId } : {}, {
        signal, cloudSocialPost: { openedPage: page => { openedPage = page; } },
    });
    if (isPluginActionApprovalRequestCreated(result)) return result;
    if (!openedPage) throw refusal('social_storage_unavailable');
    const rows = openedPage.rows.map(({ value, revision }) => {
        const parsed = scheduledPosts.schema.parse(value);
        return { rowId: parsed.id, value: parsed, revision };
    });
    return { rows, nextCursor: openedPage.nextAfterId ? `cloud:${openedPage.nextAfterId}` : null };
}

const calendarDay = defineProtocolString({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
export const scheduledCalendarRange = defineProtocolObject({
    fromDay: calendarDay, throughDay: calendarDay, timeZone: text,
    includeScheduled: defineProtocolLiteral(true).optional(), networks: defineProtocolArray(text, { minItems: 1 }).optional(),
}, closed);
export type ScheduledCalendarRange = ReturnType<typeof scheduledCalendarRange.parse>;

/** Calendar placement comes from a dated receipt, including partially sent posts. */
export function recordedPublicationTime(outcome: unknown): number | undefined {
    const { posts, publishedAt } = asObject(outcome);
    return Array.isArray(posts) && posts.length > 0 && typeof publishedAt === 'number' && Number.isFinite(publishedAt)
        ? publishedAt : undefined;
}

/** Date a receipt with confirmed posts from the earliest already recorded publication. */
export function publicationTimeFields(outcome: unknown, previous: unknown, observedAt?: number): { publishedAt?: number } {
    const { posts } = asObject(outcome);
    if (!Array.isArray(posts) || posts.length === 0) return {};
    const publishedAt = recordedPublicationTime(previous) ?? recordedPublicationTime(outcome) ?? observedAt;
    return publishedAt === undefined ? {} : { publishedAt };
}

export function validatedCalendarDayFilter(range: ScheduledCalendarRange) {
    const { fromDay, throughDay, timeZone, networks } = range;
    const validDay = (day: string) => {
        const date = new Date(`${day}T00:00:00Z`);
        return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
    };
    if (fromDay > throughDay || !validDay(fromDay) || !validDay(throughDay)) throw refusal('invalid_input');
    try { socialCalendarDate(0, timeZone); } catch { throw refusal('invalid_input'); }
    return socialCalendarDayFilter(fromDay, throughDay, networks);
}

export function historyError(error: unknown) {
    return { code: isPluginError(error) ? error.code : 'social_storage_unavailable' };
}

export async function recordPublication(
    outcome: PublishOutcome,
    observedAt: number | undefined,
    save: (receipt: PublishOutcome & { publishedAt?: number }) => Promise<unknown>,
    previous?: unknown,
) {
    const receipt = { ...outcome, ...publicationTimeFields(outcome, previous, observedAt) };
    try {
        await save(receipt);
        return outcome;
    } catch (error) {
        return { ...receipt, historyError: historyError(error) };
    }
}
