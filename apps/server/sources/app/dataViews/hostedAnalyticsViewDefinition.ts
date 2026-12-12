import { z } from 'zod/mini';

export const HostedAnalyticsViewSourceSchema = z.strictObject({
    operation: z.enum(['trend', 'breakdown', 'retention', 'funnel']),
    input: z.unknown(),
    measure: z.optional(z.enum(['events', 'uniqueActors', 'conversionFromStart'])),
});
export type HostedAnalyticsViewSource = z.output<typeof HostedAnalyticsViewSourceSchema>;

export function hostedAnalyticsDigestRange(scheduledFor: number, { since, until }: Readonly<{ since: number; until: number }>) {
    return { from: Math.max(0, scheduledFor - (until - since)), to: scheduledFor };
}
