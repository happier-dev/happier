import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ExecutionRunActivityNotification } from './executionRunActivityBus';

/** A live update carries no title or label: the row that is already known keeps its own. */
export function keepKnownRunDisplay(next: ExecutionRunPublicState, known: ExecutionRunPublicState | undefined): ExecutionRunPublicState {
    return next.display || !known?.display ? next : { ...next, display: known.display };
}

/** Apply the bus's validated projection while retaining fetched result fields.
 * Terminal and incomplete notifications still require the owner's result read.
 */
export function applyExecutionRunActivityState<T extends Readonly<{ run?: ExecutionRunPublicState | null }>>(
    loaded: T,
    notification: ExecutionRunActivityNotification,
): T | null {
    if (!loaded.run || notification.runId !== loaded.run.runId || !notification.state || notification.terminal) return null;
    return { ...loaded, run: keepKnownRunDisplay(notification.state, loaded.run) };
}
