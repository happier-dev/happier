import type { Prisma } from '@prisma/client';

import type { FiniteSessionRetentionMode } from './config/retentionPolicyTypes';

export type RetentionSessionWhere = Prisma.SessionWhereInput;

export function cloudTranscriptSessionWhere() {
    return {
        cloudCopyLeftAt: null,
        NOT: { tag: { startsWith: 'direct:v1:' }, seq: 0 },
    } satisfies RetentionSessionWhere;
}

export function retentionSessionScopeWhere(mode: FiniteSessionRetentionMode): RetentionSessionWhere {
    return mode === 'remove_cloud_copy' ? cloudTranscriptSessionWhere() : {};
}

export function retentionEligibleSessionWhere(
    cutoff: Date,
    options: { mode?: FiniteSessionRetentionMode; tierWhere?: RetentionSessionWhere } = {},
): RetentionSessionWhere {
    const { mode = 'remove_cloud_copy', tierWhere } = options;
    return {
        active: false,
        updatedAt: { lt: cutoff },
        lastActiveAt: { lt: cutoff },
        sessionPins: { none: {} },
        ...retentionSessionScopeWhere(mode),
        ...(tierWhere ? { AND: [tierWhere] } : {}),
    };
}
