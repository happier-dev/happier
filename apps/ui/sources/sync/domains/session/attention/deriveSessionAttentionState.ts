import type {
    DeriveSessionAttentionStateInput,
    SessionAttentionState,
} from './types';

function hasTerminalMaterializedTurnStatus(input: DeriveSessionAttentionStateInput): boolean {
    return input.latestTurnStatus === 'completed'
        || input.latestTurnStatus === 'cancelled'
        || input.latestTurnStatus === 'failed';
}

export function deriveSessionAttentionState(
    input: DeriveSessionAttentionStateInput,
): SessionAttentionState {
    if (input.hasWaitingActivity === true) return 'waiting';
    // A Session that works on after a failed turn says so first; its failure stays readable in the Session.
    if (input.isRunning === true) return 'running';
    if (input.latestTurnStatus === 'failed' && input.lastRuntimeIssue != null) return 'failed';
    if (hasTerminalMaterializedTurnStatus(input)) return 'idle';
    if (input.hasReviewActivity === true) return 'review';
    return 'idle';
}
