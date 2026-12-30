import { describe, expect, it } from 'vitest';

import { readPieceAgentFacts, resolvePieceGroup } from './pieceGroup.js';

describe('the shared work piece group', () => {
  it('lets a witnessed failure defeat an apparently completed task and a witnessed retry move a stopped attempt back to work', () => {
    expect(resolvePieceGroup({ state: 'completed', lastAttempt: 'failed' })).toBe('failed');
    expect(resolvePieceGroup({ state: 'started', lastAttempt: 'stopped', running: true })).toBe('working');
    expect(resolvePieceGroup({ state: 'started', lastAttempt: 'stopped' })).toBe('stopped');
    expect(resolvePieceGroup({ state: 'started', running: true, questionWaiting: true })).toBe('needs_you');
    expect(resolvePieceGroup({ state: 'canceled', lastAttempt: 'stopped' })).toBe('canceled');
  });

  it('keeps a started Task at work unless its agent is known to have come back or really waits', () => {
    const started = (state: string, bucket: string, settled = false) =>
      resolvePieceGroup({ state: 'started', ...readPieceAgentFacts({ state, bucket, settled }) });
    // Answered and at rest, whether or not anybody read it.
    expect(started('finished_unseen', 'finished', true)).toBe('ready_for_review');
    expect(started('ready', 'finished', true)).toBe('ready_for_review');
    // Unread alone doesn't say that its turn ended.
    expect(started('finished_unseen', 'finished')).toBe('working');
    expect(started('usage_limited', 'idle')).toBe('waiting');
    // A computer that can't be reached, and no agent at all.
    expect(started('disconnected', 'offline')).toBe('working');
    expect(resolvePieceGroup({ state: 'started' })).toBe('working');
    // At rest only because its own helpers still work.
    expect(started('ready', 'idle')).toBe('working');
    expect(resolvePieceGroup({ state: 'started', readiness: { ready: false, reason: 'on_hold' }, resting: true })).toBe('waiting');
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: true }, resting: true })).toBe('can_start');
  });

  it('leaves phase headers out and respects readiness before an attempt', () => {
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: false, reason: 'task_group' } })).toBeNull();
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: false, reason: 'blocker_not_terminal' } })).toBe('waiting');
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: true } })).toBe('can_start');
    expect(resolvePieceGroup({ state: 'ready_for_review', readiness: { ready: false, reason: 'task_review_pending' } })).toBe('ready_for_review');
    expect(resolvePieceGroup({ state: 'completed' })).toBe('done');
  });
});
