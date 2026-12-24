import { ANALYTICS_INGEST_LIMITS_V1 } from '@happier-dev/plugin-sdk/database';

function positiveSetting(value: string | undefined): number | undefined {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

type TokenBalance = { tokens: number; updated: number };
type IngressRefusal = Readonly<{
    code: 'rate_limited' | 'monthly_quota_exceeded';
    message: string;
    retryAfter: number;
}>;

function availableTokens(balance: TokenBalance, now: number, burst: number, perSecond: number): number {
    return Math.min(burst, balance.tokens + Math.max(0, now - balance.updated) * perSecond / 1000);
}

function reclaimRefilledIp(balances: Map<string, TokenBalance>, now: number, burst: number, perSecond: number): boolean {
    const oldest = balances.entries().next().value;
    if (!oldest) return true;
    const [ip, balance] = oldest;
    if (availableTokens(balance, now, burst, perSecond) < burst) return false;
    return balances.delete(ip);
}

/** Rate limits per authenticated Environment on this listener. Hosted usage is metered in SQL. */
export function createAnalyticsIngressBudget(env: NodeJS.ProcessEnv, { enforceMonthlyQuota = true } = {}) {
    // A collector on one CPU core stores 314 events a second when each comes in its own request, the way page views do
    // (AMD EPYC 7763, 1,000,000 stored events; scripts/benchmarks/analytics-store/collector.ts). The burst is ten seconds of that.
    const perSecond = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_RATE_EVENTS_PER_SECOND) ?? 300;
    const burst = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_RATE_BURST) ?? 3000;
    const noOriginIpPerSecond = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_EVENTS_PER_SECOND) ?? 10;
    // Let an Origin-less public client send one full valid protocol batch.
    const noOriginIpBurst = positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST) ?? ANALYTICS_INGEST_LIMITS_V1.batchEvents;
    const monthlyEvents = enforceMonthlyQuota ? positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_EVENTS) : undefined;
    const monthlyBytes = enforceMonthlyQuota ? positiveSetting(env.HAPPIER_TELEMETRY_ANALYTICS_MONTHLY_BYTES) : undefined;
    const partitions = new Map<string, TokenBalance & { events: number; bytes: number }>();
    // Public clients with an allowed Origin skip IP fairness. Each Environment owns its capacity.
    const noOriginIps = new Map<string, Map<string, TokenBalance>>();
    const maxTrackedIpsPerEnvironment = 10_000;
    let nextMonth = 0;

    return {
        consume(partition: string, events: number, bytes: number, now: number,
            options?: Readonly<{ publicNoOriginIp?: string }>): IngressRefusal | undefined {
            if (now >= nextMonth) {
                const date = new Date(now);
                nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
                partitions.clear();
                // Refilled IPs have no retained debt. A balance still refilling crosses the quota boundary unchanged.
                for (const [environment, balances] of noOriginIps) {
                    for (const [ip, balance] of balances) {
                        if (availableTokens(balance, now, noOriginIpBurst, noOriginIpPerSecond) === noOriginIpBurst) balances.delete(ip);
                    }
                    if (balances.size === 0) noOriginIps.delete(environment);
                }
            }
            // Even an empty batch consumes one token for parsing and admission work.
            const cost = Math.max(events, 1);
            const balance = partitions.get(partition) ?? { tokens: burst, updated: now, events: 0, bytes: 0 };
            const tokens = availableTokens(balance, now, burst, perSecond);
            const usedEvents = monthlyEvents === undefined ? 0 : balance.events + events;
            const usedBytes = monthlyBytes === undefined ? 0 : balance.bytes + bytes;
            if ((monthlyEvents !== undefined && usedEvents > monthlyEvents) || (monthlyBytes !== undefined && usedBytes > monthlyBytes)) {
                return { code: 'monthly_quota_exceeded', message: 'Monthly product event quota exceeded',
                    retryAfter: Math.max(1, Math.ceil((nextMonth - now) / 1000)) };
            }
            if (cost > tokens) {
                return { code: 'rate_limited', message: 'Product event rate exceeded',
                    retryAfter: Math.max(1, Math.ceil((cost - tokens) / perSecond)) };
            }
            // Only a request admitted by the Environment can spend its IP allowance.
            const ip = options?.publicNoOriginIp;
            if (ip) {
                const balances = noOriginIps.get(partition) ?? new Map<string, TokenBalance>();
                const ipBalance = balances.get(ip);
                // Overflow IPs use the Environment's rate and quota alone until a spent entry refills.
                if (ipBalance || balances.size < maxTrackedIpsPerEnvironment
                    || reclaimRefilledIp(balances, now, noOriginIpBurst, noOriginIpPerSecond)) {
                    const ipTokens = ipBalance ? availableTokens(ipBalance, now, noOriginIpBurst, noOriginIpPerSecond) : noOriginIpBurst;
                    if (cost > ipTokens) {
                        return { code: 'rate_limited', message: 'Product event IP rate exceeded for non-browser public key',
                            retryAfter: Math.max(1, Math.ceil((cost - ipTokens) / noOriginIpPerSecond)) };
                    }
                    balances.delete(ip);
                    balances.set(ip, { tokens: ipTokens - cost, updated: now });
                    noOriginIps.set(partition, balances);
                }
            }
            partitions.set(partition, { tokens: tokens - cost, updated: now,
                events: usedEvents, bytes: usedBytes });
            return undefined;
        },
    };
}
