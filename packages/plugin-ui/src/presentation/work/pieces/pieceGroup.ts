export const PIECE_GROUP_ORDER = [
  'needs_you', 'failed', 'can_start', 'working', 'waiting', 'ready_for_review', 'done', 'stopped', 'canceled',
] as const;

export type PieceGroup = typeof PIECE_GROUP_ORDER[number];

export type PieceGroupInput = Readonly<{
  state?: 'backlog' | 'unstarted' | 'started' | 'ready_for_review' | 'completed' | 'canceled';
  readiness?: Readonly<{ ready: true }> | Readonly<{ ready: false; reason: string }>;
  running?: boolean;
  questionWaiting?: boolean;
  lastAttempt?: 'stopped' | 'failed';
  /** Whoever took it came back and is at rest. Only said when that is known. */
  resting?: boolean;
  /** Whoever took it really waits: for a usage limit, a place, or because it is paused or blocked. */
  held?: boolean;
}>;

/** What the agent on a piece says about it. Nothing where its state isn't known, so a missing answer never counts as a result. */
export type PieceAgentFacts = Readonly<Pick<PieceGroupInput, 'running' | 'resting' | 'held'>>;

const HELD_STATES: ReadonlySet<string> = new Set(['usage_limited', 'waiting_for_startup_lock', 'waiting_for_capacity', 'queued', 'paused', 'blocked']);
const RETURNED_STATES: ReadonlySet<string> = new Set(['succeeded', 'completed', 'waiting_for_review']);

/**
 * The one reading of an agent's Work status for the piece it took. `settled` is the Session's own fact that its
 * latest turn completed and nothing of its own still runs; whether anybody read the answer says nothing here.
 */
export function readPieceAgentFacts(status: Readonly<{ state: string; bucket: string; settled?: boolean }>): PieceAgentFacts {
  if (HELD_STATES.has(status.state)) return { held: true };
  if (status.bucket === 'working') return { running: true };
  return status.settled || RETURNED_STATES.has(status.state) ? { resting: true } : {};
}

export function resolvePieceGroup(input: PieceGroupInput): PieceGroup | null {
  const { state, readiness, running, questionWaiting, lastAttempt, resting, held } = input;
  if (readiness?.ready === false && readiness.reason === 'task_group') return null;
  if (state === 'canceled') return 'canceled';
  if (questionWaiting) return 'needs_you';
  if (running) return 'working';
  if (lastAttempt) return lastAttempt;
  if (state === 'ready_for_review') return 'ready_for_review';
  if (state === 'completed') return 'done';
  if (state === 'unstarted' && readiness?.ready === true) return 'can_start';
  if (state === 'started') {
    if (held || readiness?.ready === false && (readiness.reason === 'on_hold' || readiness.reason === 'blocker_not_terminal')) return 'waiting';
    // The Task says it is in progress. Only an agent known to have come back says more than that.
    return resting ? 'ready_for_review' : 'working';
  }
  return 'waiting';
}
