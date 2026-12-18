import type { Prisma } from '@prisma/client';

import { accountTierWhere } from '@/app/plans/accountPlanEntitlement';
import { resolveLimitTable, type LimitTable } from '@/app/plans/accountLimits';
import { readFromSimpleCache, writeToSimpleCache } from '@/storage/cache/simpleCache';
import type { AccountLimitsV1 } from '@happier-dev/protocol';

import type { RetentionRule, RetentionRuleResult } from './retentionRuleRegistry';

type RetentionLimit = 'sessionRetentionDays' | 'subagentRetentionDays' | 'toolOutputRetentionDays';
type Tier = { key: string; days: number; sessionRetentionDays?: number | null; sessionWhere?: Prisma.SessionWhereInput };

type BatchParams = Parameters<RetentionRule['run']>[0];
type TierBatch = (params: BatchParams & { scanCursor?: string }) => Promise<RetentionRuleResult & {
    nextScanCursor?: string;
}>;

function readScanProgress(value: string | null, keys: readonly string[]) {
    const cursors = new Map<string, string>();
    try {
        const parsed: unknown = value === null ? null : JSON.parse(value);
        if (!parsed || typeof parsed !== 'object' || !('cursors' in parsed) || !('nextTier' in parsed)) {
            return { cursors, nextTier: undefined };
        }
        if (parsed.cursors && typeof parsed.cursors === 'object') {
            for (const [key, cursor] of Object.entries(parsed.cursors)) {
                if (keys.includes(key) && typeof cursor === 'string') cursors.set(key, cursor);
            }
        }
        return { cursors, nextTier: typeof parsed.nextTier === 'string' ? parsed.nextTier : undefined };
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return { cursors, nextTier: undefined };
    }
}

export function resolveSweepLimitTable(env: NodeJS.ProcessEnv | undefined): LimitTable | undefined {
    return env ? resolveLimitTable(env) : undefined;
}

/** Round-robin the tiers inside the domain's existing batch, time and row budgets. */
export function retainByAccountTier(
    id: string,
    limit: RetentionLimit,
    table: LimitTable | undefined,
    fallbackDays: (policy: Parameters<RetentionRule['run']>[0]['policy']) => number | null,
    createTierRule: (tier: Tier) => TierBatch,
    saveScanProgress?: (params: BatchParams) => boolean,
): RetentionRule {
    const pending: { key: string; run: TierBatch }[] = [];
    const key = `retention.scan.v1:${id}`;
    let initialized = false;
    let tierKeys: string[] = [];
    let progress: ReturnType<typeof readScanProgress> | undefined;
    let previous: string | null = null;
    const addTier = (tier: Tier) => pending.push({ key: tier.key, run: createTierRule(tier) });
    return {
        id,
        ...(saveScanProgress ? { checkpoint: async () => {
            if (!progress) return;
            if (previous === null && progress.nextTier === undefined && progress.cursors.size === 0) return;
            const next = JSON.stringify({ nextTier: progress.nextTier, cursors: Object.fromEntries(progress.cursors) });
            if (next !== previous) await writeToSimpleCache(key, next);
        } } : {}),
        run: async params => {
            if (!initialized) {
                initialized = true;
                if (params.policy.enabled && table?.ok) {
                    const add = (plan: string | null, limits: AccountLimitsV1) => {
                        const days = limits[limit];
                        if (days === null) return;
                        addTier({
                            key: plan === null ? 'base' : `plan.${plan}`,
                            days,
                            sessionRetentionDays: limits.sessionRetentionDays,
                            sessionWhere: { account: accountTierWhere(plan, table, params.now) },
                        });
                    };
                    add(null, table.base);
                    for (const [id, plan] of table.plans) add(id, plan.limits);
                } else if (!table) {
                    const days = fallbackDays(params.policy);
                    if (days !== null) addTier({ key: 'legacy', days });
                }
                if (pending.length && saveScanProgress?.(params)) {
                    tierKeys = pending.map(tier => tier.key);
                    previous = await readFromSimpleCache(key);
                    progress = readScanProgress(previous, tierKeys);
                    const start = tierKeys.indexOf(progress.nextTier ?? '');
                    if (start > 0) pending.push(...pending.splice(0, start));
                }
            }
            while (params.shouldContinue?.() !== false) {
                const next = pending.shift();
                if (!next) break;
                const { nextScanCursor, ...result } = await next.run({ ...params, scanCursor: progress?.cursors.get(next.key) });
                if (result.hasMore) pending.push(next);
                if (progress) {
                    if (!result.hasMore) progress.cursors.delete(next.key);
                    else if (nextScanCursor !== undefined) progress.cursors.set(next.key, nextScanCursor);
                    if (result.deleted > 0 || (result.candidatesExamined ?? 0) > 0) {
                        progress.nextTier = pending[0]?.key ?? tierKeys[(tierKeys.indexOf(next.key) + 1) % tierKeys.length];
                    }
                }
                if (result.hasMore || result.deleted > 0 || (result.candidatesExamined ?? 0) > 0) {
                    return { ...result, hasMore: pending.length > 0 };
                }
            }
            return { id, deleted: 0, hasMore: pending.length > 0 };
        },
    };
}
