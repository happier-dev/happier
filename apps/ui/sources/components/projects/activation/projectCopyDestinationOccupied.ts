import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

/**
 * Copy once found files in the chosen folder and stopped before the first write. The destination reports it as a stale
 * approval because no replacement was approved; nothing changed after the person asked. Reads the Open refusal and the
 * recorded failure, which name the same code differently.
 */
export function isProjectCopyDestinationOccupied(refusal: unknown): boolean {
    if (typeof refusal !== 'object' || refusal === null) return false;
    const code = 'code' in refusal ? refusal.code : 'errorCode' in refusal ? refusal.errorCode : null;
    if (code !== 'approval_stale' || !('effectAttempted' in refusal) || refusal.effectAttempted !== false) return false;
    const cause = readActionFailureCauseV1('failureCause' in refusal ? refusal.failureCause : undefined);
    return cause.phase === 'workspace_sync.target_bootstrap.approval'
        && 'nativeErrorReason' in cause && cause.nativeErrorReason === 'approval_absent';
}
