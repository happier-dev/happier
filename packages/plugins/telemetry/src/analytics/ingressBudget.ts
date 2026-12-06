function positiveSetting(value: string | undefined): number | undefined {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** Rate limits per authenticated Environment on this listener. Hosted usage is metered in SQL. */
export function createAnalyticsIngressBudget(env: NodeJS.ProcessEnv, { enforceMonthlyQuota = true } = {}) {
    const perSecond = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND) ?? 100;
    const burst = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST) ?? 1000;
    const noOriginIpPerSecond = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_EVENTS_PER_SECOND) ?? 10;
    const noOriginIpBurst = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST) ?? 100;
    const monthlyEvents = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_EVENTS) ?? 1_000_000;
    const monthlyBytes = enforceMonthlyQuota ? positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_BYTES) : undefined;
    const partitions = new Map<string, { tokens: number; updated: number; events: number; bytes: number }>();
    const noOriginIps = new Map<string, { tokens: number; updated: number }>();
    const maxTrackedIps = 10_000;
    let nextMonth = 0;

    return {
        consume(partition: string, events: number, bytes: number, now: number, options?: Readonly<{ publicNoOriginIp?: string }>) {
            if (now >= nextMonth) {
                const date = new Date(now);
                nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
                partitions.clear();
                noOriginIps.clear();
            }
            // Even an empty batch consumes one token for parsing and admission work.
            const cost = Math.max(events, 1);
            if (options?.publicNoOriginIp) {
                const ipKey = `${partition}\0${options.publicNoOriginIp}`;
                if (!noOriginIps.has(ipKey) && noOriginIps.size >= maxTrackedIps) {
                    const oldest = noOriginIps.keys().next().value;
                    if (oldest !== undefined) noOriginIps.delete(oldest);
                }
                const ipBalance = noOriginIps.get(ipKey) ?? { tokens: noOriginIpBurst, updated: now };
                const ipTokens = Math.min(noOriginIpBurst, ipBalance.tokens + Math.max(0, now - ipBalance.updated) * noOriginIpPerSecond / 1000);
                if (cost > ipTokens) {
                    return { code: 'rate_limited', message: 'Product event IP rate exceeded for non-browser public key',
                        retryAfter: Math.max(1, Math.ceil((cost - ipTokens) / noOriginIpPerSecond)) };
                }
                noOriginIps.delete(ipKey);
                noOriginIps.set(ipKey, { tokens: ipTokens - cost, updated: now });
            }
            const balance = partitions.get(partition) ?? { tokens: burst, updated: now, events: 0, bytes: 0 };
            const tokens = Math.min(burst, balance.tokens + Math.max(0, now - balance.updated) * perSecond / 1000);
            const usedBytes = monthlyBytes === undefined ? 0 : balance.bytes + bytes;
            if (enforceMonthlyQuota && (balance.events + events > monthlyEvents || (monthlyBytes !== undefined && usedBytes > monthlyBytes))) {
                return { code: 'monthly_quota_exceeded', message: 'Monthly product event quota exceeded',
                    retryAfter: Math.max(1, Math.ceil((nextMonth - now) / 1000)) };
            }
            if (cost > tokens) {
                return { code: 'rate_limited', message: 'Product event rate exceeded',
                    retryAfter: Math.max(1, Math.ceil((cost - tokens) / perSecond)) };
            }
            partitions.set(partition, { tokens: tokens - cost, updated: now,
                events: balance.events + events, bytes: usedBytes });
            return undefined;
        },
    };
}
