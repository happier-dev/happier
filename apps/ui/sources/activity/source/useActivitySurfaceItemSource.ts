import { useMemo } from 'react';

import { usePublishedInboxAccountNotices } from '@/hooks/inbox/useInboxArtifactSource';
import { useInboxExecutionRunSource } from '@/hooks/inbox/useInboxExecutionRunSource';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';

import type { ActivityNonSessionSource } from './activityAttentionSourceTypes';

export function useActivitySurfaceItemSource(enabled: boolean): ActivityNonSessionSource | undefined {
    const work = useInboxExecutionRunSource(enabled).activityWork;
    const notices = usePublishedInboxAccountNotices(enabled);
    return useMemo(() => {
        if (!enabled) return undefined;
        if (!work) return notices ? { scope: notices.scope, accountNotices: notices.notices } : undefined;
        if (!notices || !areServerAccountScopesEqual(work.scope, notices.scope)) return work;
        return { ...work, accountNotices: notices.notices };
    }, [enabled, notices, work]);
}
