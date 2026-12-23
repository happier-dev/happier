import { TELEMETRY_ANALYTICS_VISIT_MEASURES_V1 } from '@happier-dev/plugin-sdk/database';
import { z } from 'zod/mini';

export const HostedAnalyticsViewSourceSchema = z.strictObject({
    operation: z.enum(['trend', 'breakdown', 'retention', 'funnel', 'overview']),
    input: z.unknown(),
    measure: z.optional(z.enum(['events', 'uniqueActors', 'conversionFromStart', ...TELEMETRY_ANALYTICS_VISIT_MEASURES_V1])),
});
export type HostedAnalyticsViewSource = z.output<typeof HostedAnalyticsViewSourceSchema>;

export function hostedAnalyticsDigestRange(scheduledFor: number, { since, until }: Readonly<{ since: number; until: number }>) {
    return { from: Math.max(0, scheduledFor - (until - since)), to: scheduledFor };
}
