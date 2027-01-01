import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ExecutionRunActivityNotification } from './executionRunActivityBus';

/** A live update carries no title, label or folder: the Run that is already known keeps its own. */
export function keepKnownRunDetails(next: ExecutionRunPublicState, known: ExecutionRunPublicState | undefined): ExecutionRunPublicState {
    const display = next.display ? undefined : known?.display;
    const workspace = next.workspace ? undefined : known?.workspace;
    const sameRun = known && next.runId === known.runId && next.callId === known.callId && next.startedAtMs === known.startedAtMs;
    const result = sameRun && known.resultRecipientSessionId && next.status === known.status
        && (next.status === 'running' || (known.resultReturnedAt !== undefined && next.finishedAtMs === known.finishedAtMs)) ? {
        resultRecipientSessionId: known.resultRecipientSessionId,
        resultOutstanding: known.resultOutstanding,
        resultReturnedAt: known.resultReturnedAt,
        resultHostMachineId: known.resultHostMachineId,
    } : undefined;
    return display || workspace || result
        ? { ...result, ...next, ...(display ? { display } : {}), ...(workspace ? { workspace } : {}) }
        : next;
}

/** Apply the bus's validated projection while retaining fetched result fields.
 * Terminal and incomplete notifications still require the owner's result read.
 */
export function applyExecutionRunActivityState<T extends Readonly<{ run?: ExecutionRunPublicState | null }>>(
    loaded: T,
    notification: ExecutionRunActivityNotification,
): T | null {
    if (!loaded.run || notification.runId !== loaded.run.runId || !notification.state || notification.terminal) return null;
    return { ...loaded, run: keepKnownRunDetails(notification.state, loaded.run) };
}
