import { describe, expect, it } from 'vitest';

import { resolvePieceGroup } from './pieceGroup.js';

describe('the shared work piece group', () => {
  it('lets a witnessed failure defeat an apparently completed task and a witnessed retry move a stopped attempt back to work', () => {
    expect(resolvePieceGroup({ state: 'completed', lastAttempt: 'failed' })).toBe('failed');
    expect(resolvePieceGroup({ state: 'started', lastAttempt: 'stopped', running: true })).toBe('working');
    expect(resolvePieceGroup({ state: 'started', lastAttempt: 'stopped' })).toBe('stopped');
    expect(resolvePieceGroup({ state: 'started', running: true, questionWaiting: true })).toBe('needs_you');
    expect(resolvePieceGroup({ state: 'canceled', lastAttempt: 'stopped' })).toBe('canceled');
  });

  it('leaves phase headers out and respects readiness before an attempt', () => {
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: false, reason: 'task_group' } })).toBeNull();
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: false, reason: 'blocker_not_terminal' } })).toBe('waiting');
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: true } })).toBe('can_start');
    expect(resolvePieceGroup({ state: 'ready_for_review', readiness: { ready: false, reason: 'task_review_pending' } })).toBe('ready_for_review');
    expect(resolvePieceGroup({ state: 'completed' })).toBe('done');
  });
});
