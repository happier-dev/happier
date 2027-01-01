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

  it('requires a returned Task even when the agent has finished its own turn', () => {
    const started = (status: Parameters<typeof readPieceAgentFacts>[0]) =>
      resolvePieceGroup({ state: 'started', ...readPieceAgentFacts(status) });
    const lead = { state: 'finished_unseen', bucket: 'finished', settled: true };
    // The lead Session can finish its turn while a helper's Task is still claimed.
    expect(started(lead)).toBe('working');
    expect(started({ state: 'usage_limited', bucket: 'idle' })).toBe('waiting');
    // A computer that can't be reached, and no agent at all.
    expect(started({ state: 'disconnected', bucket: 'offline' })).toBe('working');
    expect(resolvePieceGroup({ state: 'started' })).toBe('working');
    // At rest only because its own helpers still work.
    expect(started({ state: 'ready', bucket: 'idle' })).toBe('working');
    expect(resolvePieceGroup({ state: 'started', readiness: { ready: false, reason: 'on_hold' } })).toBe('waiting');
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: true } })).toBe('can_start');
  });

  it('leaves phase headers out and respects readiness before an attempt', () => {
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: false, reason: 'task_group' } })).toBeNull();
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: false, reason: 'blocker_not_terminal' } })).toBe('waiting');
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: true } })).toBe('can_start');
    expect(resolvePieceGroup({ state: 'ready_for_review', readiness: { ready: false, reason: 'task_review_pending' } })).toBe('ready_for_review');
    expect(resolvePieceGroup({ state: 'completed' })).toBe('done');
  });
});
