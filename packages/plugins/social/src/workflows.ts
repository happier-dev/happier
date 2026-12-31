import type { PluginInvocationContext, PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult } from '@happier-dev/plugin-sdk/actions';
import { input } from '@happier-dev/plugin-sdk/automations';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolNumber, defineProtocolObject, defineProtocolUnion, type ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, SOCIAL_WEEKLY_LEARNING, socialActionId } from './actionIds.js';
import type { PublishComposeInput } from './composePublication.js';
import { closed, part, parts, readScheduledPostHistoryPage, recordedPosts, savedPost, scheduledPosts, scheduledProject, text, type SavedPostValue } from './postRecords.js';
import { asObject, refusal } from './providers/contract.js';
import { draftInput } from './postDraft.js';
import { requireMediaDigest } from './media.js';
import { assertScheduledProject } from './scheduled.js';
import { describeScheduledPosts } from './scheduleAuthoring.js';
import { previewPublication, readMachinePostSiteVisits, type SiteVisits } from './posting.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
export const autoPlugInput = defineProtocolObject({
    scheduledPostId: text, part, delayMinutes: defineProtocolNumber({ minimum: 1, integer: true }).optional(),
    project: scheduledProject,
}, closed);
const reviewedEvergreenInput = defineProtocolObject({
    scheduledPostId: text, parts: parts.optional(), publicToken: text.optional(),
}, closed);
export const evergreenInput = defineProtocolUnion([reviewedEvergreenInput, defineProtocolObject({
    scheduledPostIds: defineProtocolArray(text),
}, closed)]);
export const learningInput = defineProtocolObject({
    campaign: text.optional(),
    lookbackDays: defineProtocolNumber({ integer: true, minimum: 14, maximum: 30 }).optional(),
    feedbackHours: defineProtocolNumber({ integer: true, minimum: 48, maximum: 72 }).optional(),
}, closed);

function actionWorkflow(name: string, action: Parameters<typeof socialActionId>[0],
    inputs: PluginWorkflowContributionV1['definition']['inputs'], output = false, titleKey?: string): Omit<PluginWorkflowContributionV1, 'id'> {
    return { title: titleKey ? { key: titleKey, fallback: name } : name, definition: { version: 1, defaults: {}, inputs, blocks: [{
        kind: 'action', id: 'run', name, actionId: socialActionId(action),
        input: Object.fromEntries(inputs.map(({ name }) => [name, input(name)])),
    }], ...(output ? { finalOutput: { kind: 'result' as const, producer: { blockId: 'run', scope: { kind: 'current' as const } }, path: [] } } : {}) } };
}
const required = (name: string, valueType: 'string' | 'json') => ({ name, valueType, required: true });

const plugReplyTitle = 'Reply to the published post';
function plugReply(accountInput: 'account' | 'contributedAccount') {
    return actionWorkflow(plugReplyTitle, SOCIAL_ACTIONS.reply, [
        required(accountInput, 'json'), required('postId', 'string'), required('part', 'json'),
    ]);
}

const evergreenTitle = 'Review and republish an evergreen draft';
const evergreenAction = { kind: 'action' as const, name: evergreenTitle, actionId: socialActionId(SOCIAL_ACTIONS.evergreen) };
export { SOCIAL_WEEKLY_LEARNING } from './actionIds.js';

export const creatorWorkflows: Record<
    'social-timed-auto-plug' | 'social-evergreen' | typeof SOCIAL_WEEKLY_LEARNING,
    Omit<PluginWorkflowContributionV1, 'id'>
> = {
    'social-timed-auto-plug': actionWorkflow('Schedule a timed follow-up reply', SOCIAL_ACTIONS.autoPlug, [
        required('scheduledPostId', 'string'), required('part', 'json'), required('project', 'json'),
    ], false, 'plugin.social.workflows.socialTimedAutoPlug.title'),
    'social-evergreen': {
        title: { key: 'plugin.social.workflows.socialEvergreen.title', fallback: evergreenTitle },
        definition: {
            version: 1,
            defaults: {},
            inputs: [
                { name: 'scheduledPostId', valueType: 'string', required: false },
                { name: 'scheduledPostIds', valueType: 'json', required: false },
            ],
            blocks: [{
                kind: 'if', id: 'choose-posts', name: evergreenTitle,
                when: { kind: 'exists', value: input('scheduledPostIds') },
                then: [{ ...evergreenAction, id: 'run', input: { scheduledPostIds: input('scheduledPostIds') } }],
                otherwise: [{ ...evergreenAction, id: 'run-saved-post', input: { scheduledPostId: input('scheduledPostId') } }],
            }],
        },
    },
    [SOCIAL_WEEKLY_LEARNING]: actionWorkflow('Write weekly Social takeaways', SOCIAL_ACTIONS.weeklyLearning, [], true, 'plugin.social.workflows.socialWeeklyLearning.title'),
};

export async function scheduleAutoPlug(request: ReturnType<typeof autoPlugInput.parse>, context: PluginInvocationContext) {
    const { invokedAtMs, signal, services } = context;
    assertScheduledProject(request.project, context);
    const { value } = await savedPost(request.scheduledPostId, context);
    const outcome = asObject(value.outcome);
    const [post] = recordedPosts(outcome);
    if (!post || typeof outcome.publishedAt !== 'number') throw refusal('published_post_required');
    const scheduledAt = Math.max(outcome.publishedAt + (request.delayMinutes ?? 30) * minute, invokedAtMs);
    requireMediaDigest([request.part]);
    const accountInput = value.account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
    const workflow = plugReply(accountInput);
    const added = await services.actions.execute('workflow.trigger.add', {
        target: { kind: 'inline', definition: workflow.definition },
        display: { name: plugReplyTitle, description: describeScheduledPosts([{ parts: [request.part] }]) },
        project: request.project, inputs: { [accountInput]: value.account, postId: post.id, part: request.part },
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
    }, { signal });
    if (isPluginActionApprovalRequestCreated(added)) return added;
    return { automationId: added.set.automationId, scheduledAt };
}

const evergreenUnavailable = { status: 'skipped', reason: 'publication_unavailable' } as const;

async function reviewEvergreenPost(value: Awaited<ReturnType<typeof savedPost>>['value'],
    request: Partial<ReturnType<typeof reviewedEvergreenInput.parse>>, context: PluginInvocationContext): Promise<ProtocolJsonValue | void> {
    const draft = request.parts ?? draftInput(value.parts);
    const unchanged = request.parts === undefined &&
        !value.parts.some(part => part.media?.some(media => media.mediaDeliveryUrl !== undefined));
    const content = { parts: draft,
        ...(unchanged && value.contentHash !== undefined ? { contentHash: value.contentHash } : {}),
        ...(request.publicToken === undefined ? {} : { publicToken: request.publicToken }),
    };
    const copy: PublishComposeInput['targets'][number] = value.account.service.pluginId === SOCIAL_PLUGIN_ID
        ? { account: value.account, ...content }
        : { contributedAccount: value.account, ...content };
    const campaign = {
        ...(value.campaign ? { campaign: value.campaign } : {}),
        ...(value.keywordListIds ? { keywordListIds: value.keywordListIds } : {}),
    };
    const publishAction = { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publish };
    if (value.attributionSiteId !== undefined) {
        if (copy.publicToken !== undefined && copy.publicToken === value.publicToken) throw refusal('invalid_input');
        const reviewedDraft = await previewPublication({ siteId: value.attributionSiteId, ...campaign,
            targets: [copy],
        }, context);
        return context.services.actions.execute(publishAction, reviewedDraft, { signal: context.signal });
    }
    const publication: ProtocolJsonValue = { ...copy, ...campaign };
    return context.services.actions.execute(publishAction, publication, { signal: context.signal });
}

export async function queueEvergreen(request: ReturnType<typeof evergreenInput.parse>, context: PluginInvocationContext) {
    if ('scheduledPostId' in request) {
        const { value } = await savedPost(request.scheduledPostId, context);
        return asObject(value.outcome).status === 'published' ? reviewEvergreenPost(value, request, context) : evergreenUnavailable;
    }
    const { scheduledPostIds } = request;
    if (scheduledPostIds.length === 0) return evergreenUnavailable;
    const { caller, signal } = context;
    if (caller?.kind !== 'automationRun') throw refusal('scheduled_automation_required');
    const { kv } = requireAccountStorage(context, { code: 'social_storage_unavailable', message: 'Social post history is unavailable.' });
    const key = `evergreen:${caller.automationId}`;
    const cursor = await kv.get(key, { signal });
    const previous = cursor && 'value' in cursor && typeof cursor.value === 'string' ? scheduledPostIds.indexOf(cursor.value) : -1;

    for (let offset = 1; offset <= scheduledPostIds.length; offset++) {
        signal.throwIfAborted();
        const postId = scheduledPostIds[(previous + offset) % scheduledPostIds.length]!;
        let publication;
        try {
            publication = await savedPost(postId, context);
        } catch (error) {
            if (isPluginError(error) && error.code === 'scheduled_post_not_found') continue;
            throw error;
        }
        if (asObject(publication.value.outcome).status !== 'published') continue;
        // Claim the position before dispatch. A simultaneous run that read the same cursor cannot dispatch it again.
        await kv.set(key, postId, { expectedVersion: cursor?.version ?? 'absent', signal });
        return reviewEvergreenPost(publication.value, {}, context);
    }
    return evergreenUnavailable;
}

export async function readProviderFeedback(readMetrics: () => Promise<unknown>, signal: AbortSignal) {
    try {
        const result = asObject(await readMetrics());
        if (result.status !== 'available') return [];
        const counts = Object.entries(asObject(result.counts)).flatMap(([name, count]) => typeof count === 'number' ? [`${name} ${count}`] : []);
        const asOf = typeof result.asOf === 'number' ? new Date(result.asOf).toJSON() : null;
        return counts.length && asOf ? [...counts, `as of ${asOf}`] : counts;
    } catch (error) {
        signal.throwIfAborted();
        if (!isPluginError(error)) throw error;
        return [];
    }
}

function feedbackMetrics(account: QualifiedConnectedAccountRef, postId: string, context: PluginInvocationContext) {
    const { signal, services } = context;
    const accountInput = account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
    return readProviderFeedback(() => services.actions.execute({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.metrics }, {
        [accountInput]: account, postId,
    }, { signal }), signal);
}

const WEEKLY_LEARNING_METRICS_CONCURRENCY = 6;

async function mapWithConcurrency<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<R>,
    signal?: AbortSignal,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            signal?.throwIfAborted();
            const index = nextIndex;
            if (index >= items.length) return;
            nextIndex = index + 1;
            results[index] = await worker(items[index]!);
        }
    }));
    return results;
}

type LearningPage = Readonly<{
    rows: readonly Readonly<{ value: ReturnType<typeof scheduledPosts.schema.parse> }>[];
    nextCursor: string | null;
}> | ActionApprovalRequestCreatedResult;

/** Placement supplies the admitted evidence; the Social owner selects and renders it. */
export async function readWeeklyLearningDocument(request: ReturnType<typeof learningInput.parse>, effects: Readonly<{
    invokedAtMs: number;
    signal: AbortSignal;
    readPage(cursor: string | undefined): Promise<LearningPage>;
    readMetrics(account: QualifiedConnectedAccountRef, postId: string): Promise<string[]>;
    onPublication?(row: SavedPostValue, recordedPartCount: number): void;
    /** Site visits by saved post, including unavailable measurements. */
    readSiteVisits(rows: readonly SavedPostValue[]): Promise<ReadonlyMap<string, SiteVisits>>;
}>) {
    const { invokedAtMs, signal } = effects;
    const min = invokedAtMs - (request.lookbackDays ?? 21) * day;
    const max = invokedAtMs - (request.feedbackHours ?? 48) * hour;
    const entries: string[] = [];
    let observedMetrics = 0;
    let measuredVisits = 0;
    let eligibleVisitRecords = 0;
    let cursor: string | undefined;
    do {
        signal.throwIfAborted();
        const page = await effects.readPage(cursor);
        if (isPluginActionApprovalRequestCreated(page)) return page;
        const pagePosts: Array<Readonly<{ visitRecordId: string | null; account: QualifiedConnectedAccountRef; id: string; url: string }>> = [];
        const selected: SavedPostValue[] = [];
        for (const { value } of page.rows) {
            if (request.campaign && value.campaign !== request.campaign) continue;
            const outcome = asObject(value.outcome);
            if (typeof outcome.publishedAt !== 'number' || outcome.publishedAt < min || outcome.publishedAt > max) continue;
            selected.push(value);
            const posts = recordedPosts(outcome);
            if (posts.length > 0) {
                eligibleVisitRecords++;
                effects.onPublication?.(value, posts.length);
            }
            for (const [partIndex, post] of posts.entries()) {
                // Provider metrics are per part. Website attribution belongs to the saved record.
                const visitRecordId = partIndex === 0 ? value.id : null;
                pagePosts.push({ visitRecordId, account: value.account, id: post.id, url: post.url });
            }
        }
        const metricsByPost = await mapWithConcurrency(
            pagePosts,
            WEEKLY_LEARNING_METRICS_CONCURRENCY,
            (item) => effects.readMetrics(item.account, item.id),
            signal,
        );
        const visits = await effects.readSiteVisits(selected);
        for (let index = 0; index < pagePosts.length; index += 1) {
            const post = pagePosts[index]!;
            const metrics = metricsByPost[index]!;
            if (metrics.length) observedMetrics++;
            const site = post.visitRecordId === null ? undefined : visits.get(post.visitRecordId);
            if (site?.status === 'available') measuredVisits++;
            const siteResult = site?.status === 'available'
                ? ' · ' + [`${site.count} site clicks`, ...site.goals.map(goal => `${goal.event} ${goal.count}`),
                    `cumulative through ${new Date(site.asOf).toISOString()}`].join(', ') : '';
            entries.push(`- ${post.url} · ${metrics.length ? metrics.join(', ') : 'Provider metrics unavailable'}${siteResult}`);
        }
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    const title = request.campaign ? `Weekly Social takeaways: ${request.campaign}` : 'Weekly Social takeaways';
    return {
        title,
        markdown: [`# ${title}`, '', '## Publications old enough for feedback', '',
            ...(entries.length ? entries : ['No eligible publications in this window.']), '', '## Takeaways', '',
            `Provider metrics were available for ${observedMetrics} of ${entries.length} eligible publications.`,
            `Site visits were measured for ${measuredVisits} of ${eligibleVisitRecords} eligible publications.`].join('\n'),
        posts: entries.length,
    };
}

/** The takeaways as this Account's Machine reads them; `onPublication` receives each record with confirmed parts. */
export function readAccountLearning(request: ReturnType<typeof learningInput.parse>, context: PluginInvocationContext,
    onPublication?: (row: SavedPostValue, recordedPartCount: number) => void) {
    const { invokedAtMs, signal } = context;
    return readWeeklyLearningDocument(request, { invokedAtMs, signal,
        readPage: cursor => readScheduledPostHistoryPage(cursor, context),
        readMetrics: (account, postId) => feedbackMetrics(account, postId, context),
        ...(onPublication === undefined ? {} : { onPublication }),
        readSiteVisits: rows => readMachinePostSiteVisits(rows, context),
    });
}

export async function weeklyLearning(request: ReturnType<typeof learningInput.parse>, context: PluginInvocationContext) {
    const { signal, services } = context;
    const report = await readAccountLearning(request, context);
    if (isPluginActionApprovalRequestCreated(report)) return report;
    const saved = await services.actions.execute('artifact.create', {
        header: { kind: 'markdown', title: report.title }, body: report.markdown,
    }, { signal });
    if (isPluginActionApprovalRequestCreated(saved)) return saved;
    return { artifactId: saved.artifactId, posts: report.posts };
}
