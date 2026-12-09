import { z } from 'zod';
import { AutomationCloudSeoCrawlTargetSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { MAX_HOSTED_USAGE_BUCKET_UNITS } from '@/app/plans/hostedUsageBucket';

export function readCloudSeoCrawlTarget(input: unknown) {
    const target = AutomationCloudSeoCrawlTargetSchema.safeParse(input);
    return target.success && target.data.maxPages <= MAX_HOSTED_USAGE_BUCKET_UNITS ? target.data : null;
}

const seoCrawlInput = z.strictObject({
    kind: z.literal('seo_crawl'),
    baseUrl: z.url({ protocol: /^https?$/ }),
    maxPages: z.number().int().min(1).max(MAX_HOSTED_USAGE_BUCKET_UNITS),
});
const gscSyncInput = z.strictObject({
    kind: z.literal('gsc_sync'),
    gscProperty: z.string().min(1),
    secret: z.strictObject({ resourceId: z.string().min(1), revision: z.number().int().positive() }),
});

// Only Home's deployed imports can enter this registry. Cloud scheduling of
// the credentialed jobs requires their occurrence-bound custody producers.
const verifiedCloud = {
    seo_crawl: {
        input: seoCrawlInput,
        metric: 'growth_crawl_pages',
        async execute(job: z.infer<typeof seoCrawlInput>, signal: AbortSignal, onPage: (total: number) => void | Promise<void>) {
            const { crawlSite } = await import('@happier-dev/plugins-seo/hosted');
            return crawlSite({ ...job, signal, onPage });
        },
    },
    gsc_sync: {
        input: gscSyncInput,
        metric: 'growth_gsc_syncs',
        async execute(job: z.infer<typeof gscSyncInput>, accessToken: string, signal: AbortSignal, latestFinalDate?: string) {
            const { fetchHostedGscSync } = await import('@happier-dev/plugins-seo/hosted');
            const { createFetchPluginHttpRuntime } = await import('@happier-dev/cli-common/plugins/http');
            return fetchHostedGscSync({ gscProperty: job.gscProperty, latestFinalDate, accessToken,
                http: createFetchPluginHttpRuntime(globalThis.fetch), signal });
        },
    },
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
