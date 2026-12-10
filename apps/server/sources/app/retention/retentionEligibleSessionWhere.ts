import type { Prisma } from '@prisma/client';
import type { InactiveSessionRetentionPolicy } from './config/retentionPolicyTypes';

export type RetentionSessionWhere = Prisma.SessionWhereInput;

export function retentionSessionStorageWhere(mode: InactiveSessionRetentionPolicy['mode']): RetentionSessionWhere {
    if (mode !== 'remove_cloud_copy') return {};
    return {
        cloudCopyLeftAt: null,
        currentStorageState: { in: ['hosted', 'snapshot_complete'] },
        NOT: { tag: { startsWith: 'direct:v1:' }, seq: 0 },
    };
}

export function retentionEligibleSessionWhere(
    cutoff: Date,
    mode: InactiveSessionRetentionPolicy['mode'],
    tierWhere?: RetentionSessionWhere,
): RetentionSessionWhere {
    return {
        active: false,
        updatedAt: { lt: cutoff },
        lastActiveAt: { lt: cutoff },
        sessionPins: { none: {} },
        ...retentionSessionStorageWhere(mode),
        ...(tierWhere ? { AND: [tierWhere] } : {}),
    };
}
