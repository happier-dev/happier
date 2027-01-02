import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { useWorkflowRunDetailRead } from './useOpenedWorkflowRunDetail';

/** The Run an unsaved Preset or Crew is made from, read on its Home; a reload reads it again. */
export function useRunDraftSource(runId: string | null, scope: ServerAccountScope | null): Readonly<{
    detail: ReturnType<typeof useWorkflowRunDetailRead>['detail']; failed: boolean; retry: () => void;
}> {
    const { binding } = useServerCredentialAccountScopeBinding(runId ? scope?.serverId : null);
    const { detail, failure, retry } = useWorkflowRunDetailRead(runId, areServerAccountScopesEqual(binding?.scope, scope) ? binding : null);
    return { detail, failed: failure !== undefined, retry };
}
