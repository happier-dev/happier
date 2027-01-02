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

  it('shows a taken Task as stopped after the turn settles, then working when the Session wakes', () => {
    const group = (status: Parameters<typeof readPieceAgentFacts>[0], task: Parameters<typeof resolvePieceGroup>[0] = {}) =>
      resolvePieceGroup({ state: 'started', ...task, ...readPieceAgentFacts(status) });
    const quiet = { state: 'ready', bucket: 'finished', settled: true } as const;

    // The completed turn still reads Ready after the process ends by itself.
    expect(group(quiet)).toBe('stopped');
    expect(group({ state: 'finished_unseen', bucket: 'finished', settled: true })).toBe('stopped');
    expect(group({ state: 'stopped', bucket: 'idle' })).toBe('stopped');
    expect(group({ state: 'thinking', bucket: 'working' })).toBe('working');
    expect(group(quiet, { questionWaiting: true })).toBe('needs_you');
    expect(group(quiet, { state: 'ready_for_review' })).toBe('ready_for_review');
    expect(group(quiet, { state: 'completed' })).toBe('done');
    expect(group(quiet, { readiness: { ready: false, reason: 'on_hold' } })).toBe('waiting');
    expect(group({ state: 'stopped', bucket: 'idle' }, {
      readiness: { ready: false, reason: 'blocker_not_terminal' },
    })).toBe('stopped');
  });

  it('keeps helper activity, held work, and unknown Session status in their existing groups', () => {
    const group = (status: Parameters<typeof readPieceAgentFacts>[0]) =>
      resolvePieceGroup({ state: 'started', ...readPieceAgentFacts(status) });

    expect(group({ state: 'background_active', bucket: 'working' })).toBe('working');
    // Managed reports can keep a lead unsettled even when its own turn finished.
    expect(group({ state: 'finished_unseen', bucket: 'finished' })).toBe('working');
    expect(group({ state: 'ready', bucket: 'idle' })).toBe('working');
    expect(group({ state: 'usage_limited', bucket: 'idle' })).toBe('waiting');
    expect(group({ state: 'disconnected', bucket: 'offline' })).toBe('working');
    expect(group({ state: 'unknown', bucket: 'idle', settled: true })).toBe('working');
    expect(resolvePieceGroup({ state: 'started' })).toBe('working');
  });

  it('leaves phase headers out and respects readiness before an attempt', () => {
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: false, reason: 'task_group' } })).toBeNull();
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: false, reason: 'blocker_not_terminal' } })).toBe('waiting');
    expect(resolvePieceGroup({ state: 'unstarted', readiness: { ready: true } })).toBe('can_start');
    expect(resolvePieceGroup({ state: 'ready_for_review', readiness: { ready: false, reason: 'task_review_pending' } })).toBe('ready_for_review');
    expect(resolvePieceGroup({ state: 'completed' })).toBe('done');
  });
});
