import { describe, expect, it } from 'vitest';

import { resolveStartDaemonMachinePreflightDecision } from './machinePreflightDecision';

const state = { pid: 123, httpPort: 43210, startedAt: 0, startedWithCliVersion: '0.2.27' };

describe('resolveStartDaemonMachinePreflightDecision', () => {
  it('skips the synchronous machine preflight for matching self-restart replacements', () => {
    expect(resolveStartDaemonMachinePreflightDecision({
      incumbent: { status: 'running', state },
      runningDaemonVersionMatches: true,
      startupSource: 'self-restart',
    })).toBe('skip_sync_preflight_for_self_restart');
  });

  it('runs the synchronous machine preflight for matching manual starts', () => {
    expect(resolveStartDaemonMachinePreflightDecision({
      incumbent: { status: 'running', state },
      runningDaemonVersionMatches: true,
      startupSource: 'manual',
    })).toBe('run_sync_preflight');
  });

  it('skips the synchronous machine preflight for self-restart even when the current state does not match yet', () => {
    expect(resolveStartDaemonMachinePreflightDecision({
      incumbent: { status: 'running', state },
      runningDaemonVersionMatches: false,
      startupSource: 'self-restart',
    })).toBe('skip_sync_preflight_for_self_restart');
  });

  it('continues to lock acquisition when the inspected incumbent is absent', () => {
    expect(resolveStartDaemonMachinePreflightDecision({
      incumbent: { status: 'not-running' },
      runningDaemonVersionMatches: false,
      startupSource: 'background-service',
    })).toBe('acquire_lifecycle_lock');
  });

  it('attempts Stop for a mismatched daemon with an unverified publication', () => {
    expect(resolveStartDaemonMachinePreflightDecision({
      incumbent: { status: 'starting', state },
      runningDaemonVersionMatches: false,
      startupSource: 'manual',
    })).toBe('stop_current_daemon');
  });

  it('joins lock acquisition for a startup owner without a publication', () => {
    expect(resolveStartDaemonMachinePreflightDecision({
      incumbent: { status: 'starting', pid: state.pid },
      runningDaemonVersionMatches: false,
      startupSource: 'manual',
    })).toBe('acquire_lifecycle_lock');
  });

  it('stops the current daemon before preflight when a manual start sees a version or machine mismatch', () => {
    expect(resolveStartDaemonMachinePreflightDecision({
      incumbent: { status: 'running', state },
      runningDaemonVersionMatches: false,
      startupSource: 'manual',
    })).toBe('stop_current_daemon');
  });
});
