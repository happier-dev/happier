import { canPickUpTodoV1 } from '@happier-dev/plugin-sdk/protocol';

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
  /** Whoever took it really waits: for a usage limit, a place, or because it is paused or blocked. */
  held?: boolean;
  /** The current Session claimant is at rest. The Task is still taken. */
  atRest?: boolean;
  /** The current claimant's first Session read is pending. */
  sessionLoading?: true;
}>;

/** What the agent on a piece says about it. Nothing where its state isn't known, so a missing answer never counts as a result. */
export type PieceAgentFacts = Readonly<Pick<PieceGroupInput, 'running' | 'held' | 'atRest'>>;

const HELD_STATES: ReadonlySet<string> = new Set(['usage_limited', 'waiting_for_startup_lock', 'waiting_for_capacity', 'queued', 'paused', 'blocked']);

/** Live activity for the piece an agent took. The Task's return owns its review state. */
export function readPieceAgentFacts(status: Readonly<{ state: string; bucket: string; settled?: boolean }>): PieceAgentFacts {
  if (HELD_STATES.has(status.state)) return { held: true };
  if (status.bucket === 'working') return { running: true };
  if (status.state === 'stopped' || status.settled === true && (status.bucket === 'finished'
    || status.state === 'ready' || status.state === 'unread' || status.state === 'mentioned')) {
    return { atRest: true };
  }
  return {};
}

export function resolvePieceGroup(input: PieceGroupInput): PieceGroup | null {
  const { state, readiness, running, questionWaiting, lastAttempt, held, atRest, sessionLoading } = input;
  if (readiness?.ready === false && readiness.reason === 'task_group') return null;
  if (state === 'canceled') return 'canceled';
  if (questionWaiting) return 'needs_you';
  if (running) return 'working';
  if (lastAttempt) return lastAttempt;
  if (state === 'ready_for_review') return 'ready_for_review';
  if (state === 'completed') return 'done';
  if (state === 'started') {
    if (held || readiness?.ready === false && readiness.reason === 'on_hold') return 'waiting';
    if (atRest) return 'stopped';
    if (readiness?.ready === false && readiness.reason === 'blocker_not_terminal') return 'waiting';
    return sessionLoading ? 'waiting' : 'working';
  }
  return state !== undefined && canPickUpTodoV1(state, readiness?.ready) ? 'can_start' : 'waiting';
}
