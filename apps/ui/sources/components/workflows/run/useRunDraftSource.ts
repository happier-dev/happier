import * as React from 'react';

import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { useOpenedWorkflowRunDetail } from './useOpenedWorkflowRunDetail';

/** The Run an unsaved Preset or Crew is made from, read on its Home; a reload reads it again. */
export function useRunDraftSource(runId: string | null, scope: ServerAccountScope | null): Readonly<{
    detail: ReturnType<typeof useOpenedWorkflowRunDetail>; failed: boolean; retry: () => void;
}> {
    const { binding } = useServerCredentialAccountScopeBinding(runId ? scope?.serverId : null);
    const [attempt, setAttempt] = React.useState<Readonly<{ count: number; failed: boolean }>>({ count: 0, failed: false });
    const reportFailure = React.useCallback(() => setAttempt(current => ({ ...current, failed: true })), []);
    const detail = useOpenedWorkflowRunDetail(runId, areServerAccountScopesEqual(binding?.scope, scope) ? binding : null,
        { attempt: attempt.count, reportFailure });
    return { detail, failed: runId !== null && detail === undefined && attempt.failed,
        retry: React.useCallback(() => setAttempt(current => ({ count: current.count + 1, failed: false })), []) };
}
