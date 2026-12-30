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
}>;

export function resolvePieceGroup(input: PieceGroupInput): PieceGroup | null {
  const { state, readiness, running, questionWaiting, lastAttempt } = input;
  if (readiness?.ready === false && readiness.reason === 'task_group') return null;
  if (state === 'canceled') return 'canceled';
  if (questionWaiting) return 'needs_you';
  if (running) return 'working';
  if (lastAttempt) return lastAttempt;
  if (state === 'ready_for_review') return 'ready_for_review';
  if (state === 'completed') return 'done';
  if (state === 'unstarted' && readiness?.ready === true) return 'can_start';
  return 'waiting';
}
