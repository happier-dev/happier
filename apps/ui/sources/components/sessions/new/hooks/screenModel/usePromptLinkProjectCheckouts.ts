import { useEffect, useState } from 'react';

import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readProjectAccountWorkspaceRefs, useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Reuse the focused Home's census and take one scoped read for another selected Home. */
export function usePromptLinkProjectCheckouts(
    enabled: boolean,
    selectedHome: ServerAccountScopeLifetime | null,
    activeScope: ServerAccountScope | null,
): readonly WorkspaceRefV1[] | undefined {
    const active = enabled && selectedHome !== null && areServerAccountScopesEqual(selectedHome.scope, activeScope);
    const activeRefs = useProjectAccountWorkspaceRefs(active);
    const activeHome = active ? selectedHome : null;
    const foreign = enabled && !active ? selectedHome : null;
    const [opened, setOpened] = useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        refs: readonly WorkspaceRefV1[] | undefined;
    }> | null>(null);

    useEffect(() => {
        if (!activeHome?.isCurrent()) return;
        fireAndForget(getSyncSingleton().projectAccountRowsOwnerFor(activeHome.scope)?.then(owner => owner.read()), { tag: 'PromptLink.projectCensus' });
    }, [activeHome]);

    useEffect(() => {
        if (!foreign?.isCurrent()) return;
        const { scope } = foreign;
        const controller = new AbortController();
        const retirement = foreign.onRetire(() => controller.abort());
        void (async () => {
            const [{ captureLazyActionAccountContext }, { createUiProjectAccountRowsClient }] = await Promise.all([
                import('@/sync/ops/actions/actionAccountContext'),
                import('@/sync/api/projects/projectAccountRowsClient'),
            ]);
            if (controller.signal.aborted) return;
            const account = await captureLazyActionAccountContext(scope.serverId, controller.signal, undefined, scope);
            try {
                const snapshot = await createUiProjectAccountRowsClient(account).read(controller.signal);
                account.assertCurrent();
                if (!controller.signal.aborted) setOpened({ lifetime: foreign, refs: readProjectAccountWorkspaceRefs({ projectAccountRows: snapshot }) });
            } finally {
                account.dispose();
            }
        })().catch(() => { /* An unavailable Home cannot contribute its checkout census. */ });
        return () => { controller.abort(); retirement.dispose(); };
    }, [foreign]);

    return active ? activeRefs : foreign !== null && opened?.lifetime === foreign ? opened.refs : undefined;
}
