import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { resolveEffectiveRetentionDomains } from '@/app/retention/config/retentionPolicyState';
import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';

type RuleDomainId = Exclude<keyof RetentionPolicy['domains'], 'sessions' | 'accountChanges'>;

type CreateDeleteManyRetentionRuleParams = Readonly<{
    modelName: keyof typeof db;
    primaryField: string;
    cutoffField: string;
    extraWhere?: (cutoff: Date) => Record<string, unknown>;
} & ({ id: RuleDomainId; intrinsicExpiry?: false } | { id: string; intrinsicExpiry: true })>;

export function createDeleteManyRetentionRule(params: CreateDeleteManyRetentionRuleParams): RetentionRule {
    let dryRunOffset = 0;
    return {
        id: params.id,
        ...(params.intrinsicExpiry ? { intrinsicExpiry: true as const } : {}),
        run: async ({ policy, batchSize, dryRun, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun, now }) => {
            let cutoff: Date;
            let cutoffFilter: Readonly<{ lte: Date } | { lt: Date }>;
            if (params.intrinsicExpiry) {
                cutoff = now;
                cutoffFilter = { lte: cutoff };
            } else {
                const domainPolicy = resolveEffectiveRetentionDomains(policy)[params.id];
                if (domainPolicy.mode === 'keep_forever') {
                    return { id: params.id, deleted: 0 };
                }
                cutoff = new Date(
                    now.getTime() - domainPolicy.days * 24 * 60 * 60 * 1000,
                );
                cutoffFilter = { lt: cutoff };
            }
            const limit = Math.max(1, Math.min(batchSize, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun ?? batchSize));
            const model = db[params.modelName] as any;
            const where = {
                [params.cutoffField]: cutoffFilter,
                ...(params.extraWhere ? params.extraWhere(cutoff) : null),
            };
            const rows = await model.findMany({
                where,
                orderBy: { [params.cutoffField]: 'asc' },
                take: limit,
                ...(dryRun && dryRunOffset > 0 ? { skip: dryRunOffset } : null),
                select: {
                    [params.primaryField]: true,
                },
            });
            if (dryRun) {
                dryRunOffset += rows.length;
                return {
                    id: params.id,
                    deleted: rows.length,
                    candidatesExamined: rows.length,
                    hasMore: rows.length === limit,
                };
            }
            if (rows.length === 0) {
                return { id: params.id, deleted: 0, candidatesExamined: 0, hasMore: false };
            }

            const identifiers = rows.map((row: Record<string, unknown>) => row[params.primaryField]);
            const extraFilter = params.extraWhere ? params.extraWhere(cutoff) : null;
            let deletedCount = 0;
            for (const identifierChunk of portableQueryChunks({ values: identifiers, bindingsPerValue: 1, fixedBindings: 8 })) {
                const result = await model.deleteMany({
                    where: {
                        [params.primaryField]: { in: [...identifierChunk] },
                        [params.cutoffField]: cutoffFilter,
                        ...extraFilter,
                    },
                });
                deletedCount += result.count;
            }
            return {
                id: params.id,
                deleted: deletedCount,
                candidatesExamined: rows.length,
                hasMore: rows.length === limit,
            };
        },
    };
}
