import { z } from 'zod/mini';

export const HostedAnalyticsViewSourceSchema = z.strictObject({
    operation: z.enum(['trend', 'breakdown', 'retention', 'funnel']),
    input: z.unknown(),
    measure: z.optional(z.enum(['events', 'uniqueActors', 'conversionFromStart'])),
});
