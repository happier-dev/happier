import { storageLogRoots } from '@/utils/logs/logRetention';
import { entries, inUse, isInUse, item, listedEntryStat, mapBounded, safe, STORAGE_FS_WALK_CONCURRENCY, contains, unavailableDirectory } from './filesystem';
import type { StorageCategoryDefinition, StorageCategoryItem } from './types';
import { filesystemCategoryAdapters } from './filesystemAdapters';

export const logs: StorageCategoryDefinition = {
    ...filesystemCategoryAdapters,
    id: 'logs', roots: context => storageLogRoots(context.deps.happyHomeDir),
    async items(context) {
        const currentLogs = await context.deps.currentLogPaths?.() ?? [];
        const days = context.logRetentionDays;
        const oldBefore = days === null ? null : context.now - days * 86_400_000;
        const onDenied = unavailableDirectory(context, 'logs');
        async function visit(root: string): Promise<StorageCategoryItem[]> {
            // These independent metadata reads share the directory's existing
            // listing boundary. Serial awaits let active scan ingestion delay
            // every log separately on each retained-page/catalog projection.
            const listed = await mapBounded(
                await entries(root, onDenied, context.discoveryPaths),
                STORAGE_FS_WALK_CONCURRENCY,
                async path => ({ path, stat: await listedEntryStat(path, onDenied) }),
            );
            const nested = await mapBounded(listed, STORAGE_FS_WALK_CONCURRENCY, async ({ path, stat }) => {
                if (!stat) return [] as StorageCategoryItem[];
                if (stat.isDirectory() && !stat.isSymbolicLink()) return await visit(path);
                const live = currentLogs.some(current => contains(path, current)) || isInUse(path, context);
                const old = !live && oldBefore !== null && stat.mtimeMs <= oldBefore;
                return [{ ...item('logs', path, live ? inUse : old ? { ...safe, reason: { code: 'old' } }
                    : { verdict: 'keep', reason: { code: 'recent' }, collectable: true },
                    { lastChangedAt: Math.trunc(stat.mtimeMs), evidence: ['log_file_modified_time'] }),
                    categoryGroup: old && days !== null ? { id: 'old', olderThanDays: days } : { id: 'recent' } }] as StorageCategoryItem[];
            });
            return nested.flat();
        }
        const byRoot = await mapBounded(logs.roots(context), STORAGE_FS_WALK_CONCURRENCY, visit);
        return byRoot.flat();
    },
};
