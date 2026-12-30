import { describe, expect, it } from 'vitest';

import { DaemonExecutionRunMarkerSchema } from './daemonExecutionRuns.js';

describe('DaemonExecutionRunMarkerSchema', () => {
  it('rejects invalid resumeHandle shapes', () => {
    const parsed = DaemonExecutionRunMarkerSchema.safeParse({
      happyHomeDir: '/tmp/happy',
      pid: 123,
      happySessionId: 'session_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'plan',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'succeeded',
      startedAtMs: 0,
      updatedAtMs: 1,
      resumeHandle: {
        kind: 'vendor_session.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        // vendorSessionId missing on purpose
      },
    });

    expect(parsed.success).toBe(false);
  });

  it('accepts a valid resumeHandle', () => {
    const parsed = DaemonExecutionRunMarkerSchema.safeParse({
      happyHomeDir: '/tmp/happy',
      pid: 123,
      happySessionId: 'session_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'plan',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'succeeded',
      startedAtMs: 0,
      updatedAtMs: 1,
      resumeHandle: {
        kind: 'vendor_session.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        vendorSessionId: 'vendor-session-123',
      },
    });

    expect(parsed.success).toBe(true);
  });

  it('accepts legacy backendId fields in markers and resume handles', () => {
    const parsed = DaemonExecutionRunMarkerSchema.safeParse({
      happyHomeDir: '/tmp/happy',
      pid: 123,
      happySessionId: 'session_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'plan',
      backendId: 'codex',
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'succeeded',
      startedAtMs: 0,
      updatedAtMs: 1,
      resumeHandle: {
        kind: 'vendor_session.v1',
        backendId: 'codex',
        vendorSessionId: 'vendor-session-123',
      },
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) {
      throw parsed.error;
    }
    expect(parsed.data.backendTarget).toEqual({ kind: 'builtInAgent', agentId: 'codex' });
    expect(parsed.data.resumeHandle).toMatchObject({
      kind: 'vendor_session.v1',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      vendorSessionId: 'vendor-session-123',
    });
  });

  it('validates optional boolean notifyParentOnCompletion in daemon execution-run markers', () => {
    const baseMarker = {
      happyHomeDir: '/tmp/happy',
      pid: 123,
      happySessionId: 'session_1',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'plan',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      runClass: 'bounded',
      ioMode: 'request_response',
      retentionPolicy: 'resumable',
      status: 'running',
      startedAtMs: 0,
      updatedAtMs: 1,
    };

    const omitted = DaemonExecutionRunMarkerSchema.safeParse(baseMarker);
    expect(omitted.success).toBe(true);
    if (omitted.success) {
      expect(omitted.data.notifyParentOnCompletion).toBeUndefined();
    }

    const enabled = DaemonExecutionRunMarkerSchema.safeParse({ ...baseMarker, notifyParentOnCompletion: true });
    expect(enabled.success).toBe(true);
    if (enabled.success) {
      expect(enabled.data.notifyParentOnCompletion).toBe(true);
    }

    const disabled = DaemonExecutionRunMarkerSchema.safeParse({ ...baseMarker, notifyParentOnCompletion: false });
    expect(disabled.success).toBe(true);
    if (disabled.success) {
      expect(disabled.data.notifyParentOnCompletion).toBe(false);
    }

    expect(DaemonExecutionRunMarkerSchema.safeParse({ ...baseMarker, notifyParentOnCompletion: 'true' }).success).toBe(false);
    expect(DaemonExecutionRunMarkerSchema.safeParse({ ...baseMarker, notifyParentOnCompletion: 1 }).success).toBe(false);
  });
});
