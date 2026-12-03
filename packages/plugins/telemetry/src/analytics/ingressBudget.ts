function positiveSetting(value: string | undefined, fallback: number): number {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

/** One budget per authenticated environment on this collector listener. */
export function createAnalyticsIngressBudget(env: NodeJS.ProcessEnv) {
    const perSecond = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND, 100);
    const burst = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST, 1000);
    const monthlyEvents = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_EVENTS, 1_000_000);
    const monthlyBytes = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_BYTES, 1024 ** 3);
    const partitions = new Map<string, { tokens: number; updated: number; events: number; bytes: number }>();
    let nextMonth = 0;

    return {
        consume(partition: string, events: number, bytes: number, now: number) {
            if (now >= nextMonth) {
                const date = new Date(now);
                nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
                partitions.clear();
            }
            const balance = partitions.get(partition) ?? { tokens: burst, updated: now, events: 0, bytes: 0 };
            const tokens = Math.min(burst, balance.tokens + Math.max(0, now - balance.updated) * perSecond / 1000);
            if (balance.events + events > monthlyEvents || balance.bytes + bytes > monthlyBytes) {
                return { code: 'monthly_quota_exceeded', message: 'Monthly product event quota exceeded',
                    retryAfter: Math.max(1, Math.ceil((nextMonth - now) / 1000)) };
            }
            // Even an empty batch consumes one token for parsing and admission work.
            const cost = Math.max(events, 1);
            if (cost > tokens) {
                return { code: 'rate_limited', message: 'Product event rate exceeded',
                    retryAfter: Math.max(1, Math.ceil((cost - tokens) / perSecond)) };
            }
            partitions.set(partition, { tokens: tokens - cost, updated: now,
                events: balance.events + events, bytes: balance.bytes + bytes });
            return undefined;
        },
    };
}
