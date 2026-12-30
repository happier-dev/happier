import { z } from 'zod';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { WorkflowAcceptedCloudSnapshotV1Schema, type WorkflowAcceptedCloudSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { CloudWorkflowTemplateOutput } from '@/app/workflows/settleCloudWorkflowTemplateOutput';
import { AutomationCloudGrowthLearningTargetSchema, AutomationCloudGscCredentialSchema, AutomationCloudSeoCrawlTargetSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { SEO_PLUGIN_ID } from '@happier-dev/plugins-seo/identity';
import { SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/scheduled-posts';

import { MAX_HOSTED_USAGE_BUCKET_UNITS } from '@/app/plans/hostedUsageBucket';

export function readCloudSeoCrawlTarget(input: unknown) {
    const target = AutomationCloudSeoCrawlTargetSchema.safeParse(input);
    if (!target.success) return null;
    const ceiling = Math.max(target.data.maxPages ?? 0, target.data.noSitemapPageLimit ?? 0);
    return ceiling >= 1 && ceiling <= MAX_HOSTED_USAGE_BUCKET_UNITS ? target.data : null;
}

const seoCrawlInput = z.strictObject({
    kind: z.literal('seo_crawl'),
    baseUrl: z.url({ protocol: /^https?$/ }),
    maxPages: z.number().int().min(1).max(MAX_HOSTED_USAGE_BUCKET_UNITS).optional(),
    noSitemapPageLimit: z.number().int().min(1).max(MAX_HOSTED_USAGE_BUCKET_UNITS).optional(),
});
const gscSyncInput = z.strictObject({
    kind: z.literal('gsc_sync'),
    gscProperty: z.string().min(1),
    secret: AutomationCloudGscCredentialSchema,
});

export async function readCloudGrowthLearningTemplate(input: unknown, workflow: unknown) {
    const target = AutomationCloudGrowthLearningTargetSchema.safeParse(input);
    if (!target.success || target.data.workflow !== workflow) return null;
    const source = parseWorkflowDefinitionRefV1(target.data.workflow);
    if (source?.kind !== 'plugin') return null;
    const { pluginId, localId } = source.contribution;
    if (pluginId === SOCIAL_PLUGIN_ID && target.data.gscProperty === undefined
        && target.data.bingProperty === undefined && target.data.analyticsEnvironmentId === undefined && target.data.conversionGoal === undefined) {
        const { creatorWorkflows, SOCIAL_WEEKLY_LEARNING } = await import('@happier-dev/plugins-social/scheduled-posts');
        return localId === SOCIAL_WEEKLY_LEARNING
            ? { kind: 'social' as const, target: target.data, workflow: creatorWorkflows[SOCIAL_WEEKLY_LEARNING] } : null;
    }
    if (pluginId === SEO_PLUGIN_ID && target.data.siteId !== null && target.data.campaign === undefined && target.data.siteAnalytics === undefined) {
        const { deployImpactLearning, SEO_DEPLOY_IMPACT_LEARNING } = await import('@happier-dev/plugins-seo/hosted');
        return localId === SEO_DEPLOY_IMPACT_LEARNING
            ? { kind: 'seo' as const, target: { ...target.data, siteId: target.data.siteId }, workflow: deployImpactLearning } : null;
    }
    return null;
}

export async function freezeCloudGrowthLearningOccurrence(input: Readonly<{
    automationId: string; workflow: unknown; target: unknown;
}>) {
    const entry = await readCloudGrowthLearningTemplate(input.target, input.workflow);
    if (!entry) return null;
    const { target } = entry;
    const { prepareCloudWorkflowTemplate } = await import('@/app/workflows/settleCloudWorkflowTemplateOutput');
    const accepted = prepareCloudWorkflowTemplate({ automationId: input.automationId, workflow: entry.workflow,
        inputs: { ...(target.siteId === null ? {} : { siteId: target.siteId }),
            ...(target.campaign === undefined ? {} : { campaign: target.campaign }),
            ...(target.gscProperty === undefined ? {} : { gscProperty: target.gscProperty }) } });
    return accepted ? { kind: entry.kind, target, ...accepted } : null;
}

export const CloudGrowthLearningOccurrenceSchema: z.ZodType<{
    kind: 'social' | 'seo';
    target: z.infer<typeof AutomationCloudGrowthLearningTargetSchema>;
    accepted: WorkflowAcceptedCloudSnapshotV1;
    blockId: string;
}> = z.strictObject({
    kind: z.enum(['social', 'seo']), target: AutomationCloudGrowthLearningTargetSchema,
    accepted: WorkflowAcceptedCloudSnapshotV1Schema, blockId: z.string().min(1),
});

/** Reads this Home's Analytics as the Account that set the schedule. */
async function createGrowthAnalyticsReader(accountId: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
    const [{ createHostedAnalyticsService }, { getOrCreateServerIdentityId }] = await Promise.all([
        import('@/app/deployments/hostedAnalyticsService'), import('@/app/serverIdentity/serverIdentity'),
    ]);
    const analytics = createHostedAnalyticsService(env);
    const serverId = await getOrCreateServerIdentityId(env);
    return async (operation: 'trend' | 'referralChannels' | 'webVitals', query: { environmentId: string } & Record<string, unknown>) => {
        const { body } = await analytics.queryHostedAnalytics(accountId, { authenticationAuthority: 'account_automation' },
            operation, { ...query, serverId }, signal);
        if ('code' in body) throw new PluginError({ code: body.code });
        return body.result;
    };
}

export async function executeCloudGrowthLearning(input: Readonly<{
    occurrence: z.infer<typeof CloudGrowthLearningOccurrenceSchema>;
    requesterAccountId: string; invokedAtMs: number; env: NodeJS.ProcessEnv; signal: AbortSignal;
}>): Promise<CloudWorkflowTemplateOutput> {
    const { occurrence: { kind, target, accepted, blockId }, requesterAccountId, invokedAtMs, env, signal } = input;
    const { createHostedGrowthStore } = await import('./growthStore');
    const store = createHostedGrowthStore(requesterAccountId);
    signal.throwIfAborted();
    if (kind === 'social') {
        const { readAdmittedPublicPostMetrics, readPostSiteVisits, readProviderFeedback, readWeeklyLearningDocument } =
            await import('@happier-dev/plugins-social/scheduled-posts');
        const { createFetchPluginHttpRuntime } = await import('@happier-dev/cli-common/plugins/http');
        const http = createFetchPluginHttpRuntime(globalThis.fetch);
        const siteAnalytics = new Map(target.siteAnalytics?.map(site => [site.siteId, site]));
        let analytics: ReturnType<typeof createGrowthAnalyticsReader> | undefined;
        const document = await readWeeklyLearningDocument({ campaign: target.campaign }, {
            invokedAtMs, signal,
            async readPage(cursor) {
                const page = await store.listScheduledSocialPosts({ take: 100, ...(cursor ? { afterId: cursor } : {}) });
                return { rows: page.rows.filter(row => target.siteId === null || target.siteId === row.value.siteId),
                    nextCursor: page.nextAfterId ?? null };
            },
            readSiteVisits: rows => readPostSiteVisits(rows, { invokedAtMs, signal,
                async readSiteAnalytics(siteId, window, selection) {
                    const site = siteAnalytics.get(siteId);
                    if (!site) return null;
                    try {
                        analytics ??= createGrowthAnalyticsReader(requesterAccountId, env, signal);
                        return await (await analytics)('referralChannels', { ...window, environmentId: site.environmentId,
                            attribution: { ...selection, goalEvents: site.goalEvent ? [site.goalEvent] : [] } });
                    } catch (error) {
                        signal.throwIfAborted();
                        if (isPluginError(error)) throw error;
                        throw new PluginError({ code: 'analytics_result_unavailable' }, { cause: error });
                    }
                },
            }),
            readMetrics: (account, postId) => readProviderFeedback(
                () => readAdmittedPublicPostMetrics(account, postId, { http, signal }), signal,
            ),
        });
        if (!('posts' in document)) throw new Error('Retained Social evidence unexpectedly requested approval');
        return { accepted, blockId, document, result: { posts: document.posts } };
    }
    if (target.siteId === null) throw new Error('Admitted deploy learning has no site');
    const { readCloudDeployLearningDocument } = await import('@happier-dev/plugins-seo/hosted');
    const goal = target.conversionGoal;
    const environmentId = goal?.environmentId ?? target.analyticsEnvironmentId;
    let analytics: ReturnType<typeof createGrowthAnalyticsReader> | undefined;
    const read = () => analytics ??= createGrowthAnalyticsReader(requesterAccountId, env, signal);
    const document = await readCloudDeployLearningDocument({ siteId: target.siteId, gscProperty: target.gscProperty,
        bingProperty: target.bingProperty, invokedAtMs, signal,
        conversions: goal && {
            event: goal.event,
            readTrend: async window => (await read())('trend', { environmentId: goal.environmentId, ...window }),
        },
        readWebVitals: environmentId ? async window => (await read())('webVitals', { environmentId, ...window }) : undefined,
        history: {
            listSiteRows: (siteId, rowKind, page) => store.listSiteRows(siteId, rowKind, page),
            async countSiteRows(siteId, rowKind, idPrefix) {
                const count = await store.countPlacedSiteRows(siteId, rowKind, idPrefix);
                if (count === null) throw new PluginError({ code: 'growth_placement_unavailable' });
                return count;
            },
        } });
    const review = { accepted, blockId, deployReviewSiteId: target.siteId };
    return document ? { ...review, document, result: { status: 'written', changedPages: document.changedPages,
        insufficientSample: document.insufficientSample, deploys: document.deploys } } : { ...review, result: { status: 'no_eligible_deploys' } };
}

// Only Home's deployed imports can enter this registry. Cloud scheduling of
// the credentialed jobs requires their occurrence-bound custody producers.
const verifiedCloud = {
    seo_crawl: {
        input: seoCrawlInput,
        metric: 'growth_crawl_pages',
        async execute(job: z.infer<typeof seoCrawlInput>, reservedPages: number, signal: AbortSignal,
            onPage: (total: number) => void | Promise<void>, reserveMorePages?: (upTo: number) => Promise<number>): Promise<Awaited<ReturnType<typeof import('@happier-dev/plugins-seo/hosted').crawlSite>>> {
            const { crawlSite } = await import('@happier-dev/plugins-seo/hosted');
            return crawlSite({ ...job, reservedPages, reserveMorePages, signal, onPage });
        },
    },
    gsc_sync: {
        input: gscSyncInput,
        metric: 'growth_gsc_syncs',
        async execute(job: z.infer<typeof gscSyncInput>, accessToken: string, signal: AbortSignal,
            basis: import('@happier-dev/plugins-seo/hosted').HostedGscSyncBasis) {
            const { fetchHostedGscSync } = await import('@happier-dev/plugins-seo/hosted');
            const { createFetchPluginHttpRuntime } = await import('@happier-dev/cli-common/plugins/http');
            return fetchHostedGscSync({ gscProperty: job.gscProperty, accessToken, ...basis, includeQueryPages: true,
                http: createFetchPluginHttpRuntime(globalThis.fetch), signal });
        },
    },
    workflow_template: { input: AutomationCloudGrowthLearningTargetSchema },
    social_publish: {
        input: z.strictObject({ kind: z.literal('social_publish'), scheduledPostId: z.string().min(1) }),
        metric: 'growth_social_jobs',
    },
} as const;

function isKnownCloudGrowthJobKind(kind: unknown): kind is keyof typeof verifiedCloud {
    return typeof kind === 'string' && Object.hasOwn(verifiedCloud, kind);
}

export const verifiedCloudGrowthJobKinds = Object.keys(verifiedCloud).filter(isVerifiedCloudGrowthJobKind);

export function isVerifiedCloudGrowthJobKind(kind: unknown): kind is keyof typeof verifiedCloud {
    return isKnownCloudGrowthJobKind(kind);
}

export function selectVerifiedCloudGrowthJob<K extends keyof typeof verifiedCloud>(kind: K): (typeof verifiedCloud)[K];
export function selectVerifiedCloudGrowthJob(kind: unknown): (typeof verifiedCloud)[keyof typeof verifiedCloud] | null;
export function selectVerifiedCloudGrowthJob(kind: unknown) {
    return isKnownCloudGrowthJobKind(kind) ? verifiedCloud[kind] : null;
}
