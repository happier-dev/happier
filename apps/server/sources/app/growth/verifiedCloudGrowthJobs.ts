import { z } from 'zod';

import { MAX_HOSTED_USAGE_BUCKET_UNITS } from '@/app/plans/hostedUsageBucket';

const seoCrawlInput = z.strictObject({
    kind: z.literal('seo_crawl'),
    baseUrl: z.url({ protocol: /^https?$/ }),
    maxPages: z.number().int().min(1).max(MAX_HOSTED_USAGE_BUCKET_UNITS),
});

// Only Home's deployed imports can enter this registry. Cloud scheduling of
// the credentialed jobs requires their occurrence-bound custody producers.
const verifiedCloud = {
    seo_crawl: {
        input: seoCrawlInput,
        metric: 'growth_crawl_pages',
        async execute(job: z.infer<typeof seoCrawlInput>, signal: AbortSignal, onPage: (total: number) => void) {
            const { crawlSite } = await import('@happier-dev/plugins-seo/hosted');
            return crawlSite({ ...job, signal, onPage });
        },
    },
} as const;

export function selectVerifiedCloudGrowthJob(kind: unknown) {
    if (kind === 'seo_crawl') return verifiedCloud[kind];
    return null;
}
