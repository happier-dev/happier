import type { PluginInvocationContext, PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { input } from '@happier-dev/plugin-sdk/automations';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolNumber, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, socialActionId } from './actionIds.js';
import { closed, part, parts, readScheduledPostHistoryPage, recordedPosts, scheduledProject, text } from './postRecords.js';
import { asObject, refusal } from './providers/contract.js';
import { draftInput, draftOverrideFields, resolveDraft } from './postDraft.js';
import { requireMediaDigest } from './media.js';
import { assertScheduledProject, savedPost } from './scheduled.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
export const autoPlugInput = defineProtocolObject({
    scheduledPostId: text, part, delayMinutes: defineProtocolNumber({ minimum: 1, integer: true }).optional(),
    project: scheduledProject,
}, closed);
export const evergreenInput = defineProtocolObject({
    scheduledPostId: text, revisedParts: parts.optional(), ...draftOverrideFields, publicToken: text.optional(),
}, closed);
export const learningInput = defineProtocolObject({
    campaign: text.optional(),
    lookbackDays: defineProtocolNumber({ integer: true, minimum: 14, maximum: 30 }).optional(),
    feedbackHours: defineProtocolNumber({ integer: true, minimum: 48, maximum: 72 }).optional(),
}, closed);

function actionWorkflow(title: string, action: Parameters<typeof socialActionId>[0],
    inputs: PluginWorkflowContributionV1['definition']['inputs']): Omit<PluginWorkflowContributionV1, 'id'> {
    return { title, definition: { version: 1, defaults: {}, inputs, blocks: [{
        kind: 'action', id: 'run', name: title, actionId: socialActionId(action),
        input: Object.fromEntries(inputs.map(({ name }) => [name, input(name)])),
    }] } };
}
const required = (name: string, valueType: 'string' | 'json') => ({ name, valueType, required: true });

function plugReply(accountInput: 'account' | 'contributedAccount') {
    return actionWorkflow('Reply to the published post', SOCIAL_ACTIONS.reply, [
        required(accountInput, 'json'), required('postId', 'string'), required('part', 'json'),
    ]);
}

export const creatorWorkflows = {
    'social-timed-auto-plug': actionWorkflow('Schedule a timed follow-up reply', SOCIAL_ACTIONS.autoPlug, [
        required('scheduledPostId', 'string'), required('part', 'json'), required('project', 'json'),
    ]),
    'social-evergreen': actionWorkflow('Review and republish an evergreen draft', SOCIAL_ACTIONS.evergreen, [
        required('scheduledPostId', 'string'),
    ]),
    'social-weekly-learning': actionWorkflow('Write weekly Social takeaways', SOCIAL_ACTIONS.weeklyLearning, []),
};

export async function scheduleAutoPlug(request: ReturnType<typeof autoPlugInput.parse>, context: PluginInvocationContext) {
    const { invokedAtMs, signal, services } = context;
    assertScheduledProject(request.project, context);
    const { value } = await savedPost(request.scheduledPostId, context);
    const outcome = asObject(value.outcome);
    const [post] = recordedPosts(outcome);
    if (!post || typeof outcome.publishedAt !== 'number') throw refusal('published_post_required');
    const scheduledAt = outcome.publishedAt + (request.delayMinutes ?? 30) * minute;
    if (scheduledAt <= invokedAtMs) throw refusal('follow_up_time_elapsed');
    requireMediaDigest([request.part]);
    const accountInput = value.account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
    const workflow = plugReply(accountInput);
    const added = await services.actions.execute('workflow.trigger.add', {
        target: { kind: 'inline', definition: workflow.definition },
        display: { name: workflow.title, description: 'Send a follow-up reply through the usual Social approval policy.' },
        project: request.project, inputs: { [accountInput]: value.account, postId: post.id, part: request.part },
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
    }, { signal });
    if (isPluginActionApprovalRequestCreated(added)) return added;
    return { automationId: added.set.automationId, scheduledAt };
}

export async function queueEvergreen(request: ReturnType<typeof evergreenInput.parse>, context: PluginInvocationContext) {
    const { value } = await savedPost(request.scheduledPostId, context);
    if (asObject(value.outcome).status !== 'published') return { status: 'skipped', reason: 'publication_unavailable' } as const;
    const accountInput = value.account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
    const draft = resolveDraft(request.revisedParts ?? draftInput(value.parts), request, value.account);
    const unchanged = request.revisedParts === undefined && request.overridesByAccount === undefined && request.overridesByNetwork === undefined &&
        !value.parts.some(part => part.media?.some(media => media.mediaDeliveryUrl !== undefined));
    return context.services.actions.execute({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publish }, {
        [accountInput]: value.account,
        parts: draft,
        ...(unchanged && value.contentHash !== undefined ? { contentHash: value.contentHash } : {}),
        ...(request.publicToken === undefined ? {} : { publicToken: request.publicToken }),
        ...(value.campaign ? { campaign: value.campaign } : {}),
        ...(value.keywordListIds ? { keywordListIds: value.keywordListIds } : {}),
    }, { signal: context.signal });
}

async function feedbackMetrics(account: QualifiedConnectedAccountRef, postId: string, context: PluginInvocationContext) {
    const { signal, services } = context;
    const accountInput = account.service.pluginId === SOCIAL_PLUGIN_ID ? 'account' : 'contributedAccount';
    try {
        const result = asObject(await services.actions.execute({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.metrics }, {
            [accountInput]: account, postId,
        }, { signal }));
        if (result.status !== 'available') return [];
        return Object.entries(asObject(result.counts)).flatMap(([name, count]) => typeof count === 'number' ? [`${name} ${count}`] : []);
    } catch (error) {
        signal.throwIfAborted();
        if (!isPluginError(error)) throw error;
        return [];
    }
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

export async function weeklyLearning(request: ReturnType<typeof learningInput.parse>, context: PluginInvocationContext) {
    const { invokedAtMs, signal, services } = context;
    const min = invokedAtMs - (request.lookbackDays ?? 21) * day;
    const max = invokedAtMs - (request.feedbackHours ?? 48) * hour;
    const earliestFeedback = invokedAtMs - 72 * hour;
    const entries: string[] = [];
    let observedMetrics = 0;
    let cursor: string | undefined;
    do {
        const page = await readScheduledPostHistoryPage(cursor, context);
        if (isPluginActionApprovalRequestCreated(page)) return page;
        const pagePosts: Array<Readonly<{ account: QualifiedConnectedAccountRef; id: string; url: string; readMetrics: boolean }>> = [];
        for (const { value } of page.rows) {
            if (request.campaign && value.campaign !== request.campaign) continue;
            const outcome = asObject(value.outcome);
            if (typeof outcome.publishedAt !== 'number' || outcome.publishedAt < min || outcome.publishedAt > max) continue;
            const readMetrics = outcome.publishedAt >= earliestFeedback;
            for (const post of recordedPosts(outcome)) {
                pagePosts.push({ account: value.account, id: post.id, url: post.url, readMetrics });
            }
        }
        const metricsByPost = await mapWithConcurrency(
            pagePosts,
            WEEKLY_LEARNING_METRICS_CONCURRENCY,
            (item) => item.readMetrics ? feedbackMetrics(item.account, item.id, context) : Promise.resolve<string[]>([]),
            signal,
        );
        for (let index = 0; index < pagePosts.length; index += 1) {
            const post = pagePosts[index]!;
            const metrics = metricsByPost[index]!;
            if (metrics.length) observedMetrics++;
            entries.push(`- ${post.url} \u00b7 ${metrics.length ? metrics.join(', ') : 'Provider metrics unavailable for the feedback window'}`);
        }
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    const saved = await services.actions.execute('artifact.create', {
        header: { kind: 'markdown', title: 'Weekly Social takeaways' },
        body: ['# Weekly Social takeaways', '', '## Publications with a complete feedback window', '',
            ...(entries.length ? entries : ['No eligible publications in this window.']), '',
            '## Takeaways', '',
            `Provider metrics were available for ${observedMetrics} of ${entries.length} eligible publications.`,
            'Site attribution is unavailable in this run.'].join('\n'),
    }, { signal });
    if (isPluginActionApprovalRequestCreated(saved)) return saved;
    return { artifactId: saved.artifactId, posts: entries.length };
}
