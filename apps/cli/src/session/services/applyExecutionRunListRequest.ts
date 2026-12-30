import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ExecutionRunListRequest, ExecutionRunPublicState } from '@happier-dev/protocol';

import { matchesExecutionRunLegacyBackendId } from '@/agent/runtime/bridges/executionRun/backendTargets';

type ListableExecutionRun = Pick<ExecutionRunPublicState, 'backendTarget' | 'status' | 'startedAtMs' | 'runId'>;

export function applyExecutionRunListRequest<Run extends ListableExecutionRun>(
    runs: readonly Run[],
    request: ExecutionRunListRequest,
    canRead?: (run: Run) => boolean,
): Run[] {
    const requestedBackendId =
        typeof request.backendId === 'string' && request.backendId.trim().length > 0 ? request.backendId.trim() : null;
    const requestedBackendTargetKey =
        request.backendTarget ? buildBackendTargetKeyV2(readBackendTargetRefV2(request.backendTarget)) : null;
    const requestedStatus =
        typeof request.status === 'string' && request.status.trim().length > 0 ? request.status.trim() : null;
    const requestedLimit =
        typeof request.limit === 'number' && Number.isFinite(request.limit) && request.limit > 0
            ? Math.floor(request.limit)
            : null;

    const selected = runs.filter((run) => {
        if (requestedStatus && run.status !== requestedStatus) return false;
        const matchesBackend = requestedBackendTargetKey
            ? buildBackendTargetKeyV2(readBackendTargetRefV2(run.backendTarget)) === requestedBackendTargetKey
            : !requestedBackendId || matchesExecutionRunLegacyBackendId(run.backendTarget, requestedBackendId);
        return matchesBackend && (canRead?.(run) ?? true);
    });
    selected.sort((left, right) => right.startedAtMs - left.startedAtMs || left.runId.localeCompare(right.runId));
    return requestedLimit === null ? selected : selected.slice(0, requestedLimit);
}
