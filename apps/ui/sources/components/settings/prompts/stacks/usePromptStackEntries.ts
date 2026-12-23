import * as React from 'react';
import type { PromptStackEntryV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import type { PromptStackIntentV1 } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { PromptLibraryStackUpdateResultV1Schema } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { PromptLibraryRowOperationError } from '@/sync/api/account/apiPromptLibraryCatalog';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { usePromptLibraryCatalogValue } from '@/sync/store/usePromptLibraryCatalog';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';

const EMPTY_ENTRIES: PromptStackEntryV1[] = [];

/** The editor and picker use the same Account-row stack mutation. */
export function usePromptStackEntries(surface: 'coding' | 'voice') {
    const scope = useAccountSettingsScope();
    const account = usePromptLibraryCatalogValue(surface, scope);
    const { execute } = useMountedActionExecution(scope);
    const entries = account.value?.entries ?? EMPTY_ENTRIES;
    const canUpdate = Boolean(scope && account.status === 'ready' && !account.stale);
    const update = React.useCallback(async (intent: PromptStackIntentV1): Promise<void> => {
        if (!canUpdate) throw new PromptLibraryRowOperationError('stack-unavailable');
        const result = await execute('prompts.stack.update', { surface, expectedRevision: account.revision, intent });
        if (!result.ok) throw new PromptLibraryRowOperationError(result.errorCode, result);
        const mutation = PromptLibraryStackUpdateResultV1Schema.parse(result.result);
        if (mutation.status !== 'updated') throw new PromptLibraryRowOperationError(mutation.status, mutation);
    }, [surface, canUpdate, account.revision, execute]);
    return {
        entries, update, canUpdate,
        hasLoadedEntries: account.value !== null,
        status: account.status,
        stale: account.stale,
    };
}
