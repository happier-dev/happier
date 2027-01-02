import * as React from 'react';

import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';

import { readExistingAppFeaturePages, type ExistingAppFeaturePagesRead } from './readExistingAppFeaturePages';

/** The pages the project has already; `null` until they are read. Another `attempt` reads them again. */
export function useExistingAppFeaturePages({ scope, active, attempt }: Readonly<{ scope: WorkspaceScopeBase | null; active: boolean; attempt: number }>): ExistingAppFeaturePagesRead | null {
    const [existing, setExisting] = React.useState<ExistingAppFeaturePagesRead | null>(null);
    React.useEffect(() => {
        if (!active || !scope) return undefined;
        const controller = new AbortController();
        setExisting(null);
        readExistingAppFeaturePages(workspaceFileSystemTargetFromScope(scope), controller.signal)
            .then(read => { if (!controller.signal.aborted) setExisting(read); }, () => undefined);
        return () => controller.abort();
    }, [active, attempt, scope]);
    return existing;
}
