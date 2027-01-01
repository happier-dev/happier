import { describe, expect, it, vi } from 'vitest';
import * as tmp from 'tmp';
import { configuration } from '@/configuration';
import { readTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';

import {
  primeAgentStateForUi,
  reportSessionToDaemonIfRunning,
  resolveTerminalAttachmentPersistenceBinding,
  persistTerminalAttachmentInfoIfNeeded,
} from '@/agent/runtime/startupSideEffects';
import type { Metadata } from '@/api/types';

const metadataStub = {} as Metadata;

describe('startup side effects: daemon session reporting retry', () => {
  it.each(['terminal', 'daemon'] as const)('persists the current Herdr terminal as %s ownership', async (startedBy) => {
    const dir = tmp.dirSync({ unsafeCleanup: true });
    const home = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!;
    Object.defineProperty(configuration, 'happyHomeDir', { ...home, value: dir.name });
    const terminal: NonNullable<Metadata['terminal']> = {
      mode: 'herdr',
      herdr: { sessionName: 'work', socketPath: '/tmp/work.sock', terminalId: 'term_42', paneId: 'w1:p2' },
      controlServiceabilityV1: { v: 1, attachmentId: 'attachment-current', state: 'servable', observedAt: 1 },
    };
    try {
      await persistTerminalAttachmentInfoIfNeeded({ sessionId: 'current-terminal', terminal, startedBy });
      expect(await readTerminalAttachmentInfo({ happyHomeDir: dir.name, sessionId: 'current-terminal' })).toMatchObject({
        version: startedBy === 'terminal' ? 3 : 2,
        ...(startedBy === 'terminal' ? { lifecycle: 'borrowed' } : {}),
        attachmentId: 'attachment-current',
        handle: { kind: 'herdr', terminalId: 'term_42' },
      });
    } finally {
      Object.defineProperty(configuration, 'happyHomeDir', home);
      dir.removeCallback();
    }
  });

  it('resolves the existing bound tmux identity for local attachment persistence', () => {
    expect(resolveTerminalAttachmentPersistenceBinding({
      mode: 'tmux',
      tmux: { target: 'happy:window-1', tmpDir: '/tmp/custom-tmux' },
      controlServiceabilityV1: {
        v: 1,
        attachmentId: 'attachment-1',
        state: 'servable',
        observedAt: 1,
      },
    })).toMatchObject({
      attachmentId: 'attachment-1',
      handle: {
        attachmentId: 'attachment-1',
        kind: 'tmux',
        sessionName: 'happy',
        paneId: 'window-1',
        socketDir: '/tmp/custom-tmux',
      },
    });
  });

  it('reports newer concurrent metadata even when the older in-flight report succeeds', async () => {
    let releaseFirstAttempt!: (value: { error?: string }) => void;
    const firstAttempt = new Promise<{ error?: string }>((resolve) => {
      releaseFirstAttempt = resolve;
    });
    const observedMetadata: Metadata[] = [];
    const notifyDaemonSessionStartedFn = vi.fn(async (_sessionId: string, metadata: Metadata) => {
      observedMetadata.push(metadata);
      return observedMetadata.length === 1 ? await firstAttempt : {};
    });
    const deps = { notifyDaemonSessionStartedFn };

    const first = reportSessionToDaemonIfRunning(
      { sessionId: 'session-newer-metadata', metadata: { startedBy: 'terminal' } as Metadata },
      deps,
    );
    await vi.waitFor(() => expect(notifyDaemonSessionStartedFn).toHaveBeenCalledTimes(1));
    const latestMetadata = { startedBy: 'daemon', claudeSessionId: 'claude-current' } as Metadata;
    const second = reportSessionToDaemonIfRunning(
      { sessionId: 'session-newer-metadata', metadata: latestMetadata, requireDaemonAck: true },
      deps,
    );

    releaseFirstAttempt({});
    await Promise.all([first, second]);

    expect(observedMetadata).toEqual([
      { startedBy: 'terminal' },
      latestMetadata,
    ]);
  });

  it('coalesces concurrent reports for one session and retries with the latest metadata and strongest readiness requirement', async () => {
    let releaseFirstAttempt!: (value: { error?: string }) => void;
    const firstAttempt = new Promise<{ error?: string }>((resolve) => {
      releaseFirstAttempt = resolve;
    });
    const observedMetadata: Metadata[] = [];
    const onFirstReported = vi.fn(async () => {});
    const onSecondReported = vi.fn(async () => {});
    let calls = 0;
    let now = 0;
    const notifyDaemonSessionStartedFn = vi.fn(async (_sessionId: string, metadata: Metadata) => {
      observedMetadata.push(metadata);
      calls += 1;
      if (calls === 1) return await firstAttempt;
      return {};
    });
    const commonDeps = {
      notifyDaemonSessionStartedFn,
      sleepFn: async (ms: number) => {
        now += ms;
      },
      nowFn: () => now,
      retryTimeoutMs: 1_000,
      retryIntervalMs: 100,
    };

    const first = reportSessionToDaemonIfRunning(
      { sessionId: 'session-coalesced', metadata: { startedBy: 'terminal' } as Metadata },
      { ...commonDeps, onReported: onFirstReported },
    );
    await vi.waitFor(() => expect(notifyDaemonSessionStartedFn).toHaveBeenCalledTimes(1));
    const latestMetadata = { startedBy: 'daemon', claudeSessionId: 'claude-current' } as Metadata;
    const second = reportSessionToDaemonIfRunning(
      { sessionId: 'session-coalesced', metadata: latestMetadata, requireDaemonAck: true },
      { ...commonDeps, onReported: onSecondReported },
    );

    releaseFirstAttempt({ error: 'No daemon running, no state file found' });
    await Promise.all([first, second]);

    expect(notifyDaemonSessionStartedFn).toHaveBeenCalledTimes(2);
    expect(observedMetadata).toEqual([
      { startedBy: 'terminal' },
      latestMetadata,
    ]);
    expect(onFirstReported).toHaveBeenCalledTimes(1);
    expect(onSecondReported).toHaveBeenCalledTimes(1);
  });

  it('does not emit unhandledRejection when priming agent state fails', async () => {
    const onUnhandled = vi.fn();
    process.on('unhandledRejection', onUnhandled);
    try {
      const session = {
        updateAgentState: async () => {
          throw new Error('updateAgentState failed');
        },
      };

      primeAgentStateForUi(session as any, '[Test]');

      // Give Node a chance to surface an unhandled rejection if one was created.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('retries transient daemon-unavailable errors and succeeds', async () => {
    const errors = [
      { error: 'No daemon running, no state file found' },
      { error: 'Request failed: /session-started, HTTP 503 (session_startup_reconciliation_failed)' },
      {},
    ];
    let calls = 0;
    let now = 0;

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-1', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async () => {
          const next = errors[calls] ?? {};
          calls++;
          return next;
        },
        sleepFn: async (ms) => {
          now += ms;
        },
        nowFn: () => now,
        retryTimeoutMs: 1_000,
        retryIntervalMs: 100,
      },
    );

    expect(calls).toBe(3);
  });

  it('invokes the daemon-reported callback after a retry succeeds', async () => {
    const errors = [
      { error: 'No daemon running, no state file found' },
      {},
    ];
    let calls = 0;
    let now = 0;
    const onReported = vi.fn(async () => {});

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-reported', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async () => {
          const next = errors[calls] ?? {};
          calls++;
          return next;
        },
        sleepFn: async (ms) => {
          now += ms;
        },
        nowFn: () => now,
        retryTimeoutMs: 1_000,
        retryIntervalMs: 100,
        onReported,
      },
    );

    expect(calls).toBe(2);
    expect(onReported).toHaveBeenCalledTimes(1);
  });

  it('retries daemon report when control auth is temporarily out of sync', async () => {
    let calls = 0;
    let now = 0;

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-2', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async () => {
          calls++;
          return { error: 'Unauthorized' };
        },
        sleepFn: async (ms) => {
          now += ms;
        },
        nowFn: () => now,
        retryTimeoutMs: 1_000,
        retryIntervalMs: 100,
      },
    );

    expect(calls).toBeGreaterThan(1);
  });

  it('backs off while the daemon keeps rejecting the report', async () => {
    const delays: number[] = [];
    let now = 0;

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-backoff', metadata: { startedBy: 'daemon' } as Metadata },
      {
        notifyDaemonSessionStartedFn: async () => ({
          error: 'Request failed: /session-started, HTTP 503 (session_startup_reconciliation_failed)',
          errorCode: 'session_startup_reconciliation_failed',
        }),
        sleepFn: async (ms) => {
          delays.push(ms);
          now += ms;
        },
        nowFn: () => now,
        retryTimeoutMs: 90_000,
        retryIntervalMs: 250,
      },
    );

    expect(delays.slice(0, 5)).toEqual([250, 500, 1_000, 2_000, 2_000]);
    expect(delays.length).toBeLessThan(60);
    expect(now).toBe(90_000);
  });

  it('keeps daemon discovery responsive when no daemon is running yet', async () => {
    let now = 0;
    const attempts: number[] = [];
    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-discovery', metadata: metadataStub, requireDaemonAck: true },
      {
        notifyDaemonSessionStartedFn: async () => {
          attempts.push(now);
          return now >= 750 ? { status: 'ok' } : { error: 'No daemon running' };
        },
        sleepFn: async (ms) => { now += ms; },
        nowFn: () => now,
        retryTimeoutMs: 2_000,
        retryIntervalMs: 250,
      },
    );
    expect(attempts).toEqual([0, 250, 500, 750]);
  });

  it('uses a bounded HTTP timeout per daemon-report attempt', async () => {
    const observedTimeouts: Array<number | null | undefined> = [];

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-3', metadata: metadataStub },
      {
        notifyDaemonSessionStartedFn: async (_sessionId, _metadata, options) => {
          observedTimeouts.push(options?.timeoutMs);
          return {};
        },
      },
    );

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-3b', metadata: { startedBy: 'daemon' } as Metadata },
      {
        notifyDaemonSessionStartedFn: async (_sessionId, _metadata, options) => {
          observedTimeouts.push(options?.timeoutMs);
          return {};
        },
      },
    );

    expect(observedTimeouts).toEqual([2_500, 10_000]);
  });

  it('uses a longer default retry window for daemon-started sessions', async () => {
    let calls = 0;
    let now = 0;

    await reportSessionToDaemonIfRunning(
      { sessionId: 'session-4', metadata: { startedBy: 'daemon' } as Metadata },
      {
        notifyDaemonSessionStartedFn: async () => {
          calls++;
          return { error: 'No daemon running, no state file found' };
        },
        sleepFn: async (ms) => {
          now += ms;
        },
        nowFn: () => now,
        retryIntervalMs: 30_000,
      },
    );

    // With retryInterval=30s and daemon-default retryTimeout=90s, we should observe:
    // attempt at t=0, 30s, 60s, 90s (then stop).
    expect(calls).toBe(4);
  });

  it('fails closed when a readiness report exhausts retries without daemon acknowledgement', async () => {
    await expect(reportSessionToDaemonIfRunning(
      {
        sessionId: 'session-readiness',
        metadata: { startedBy: 'daemon' } as Metadata,
        requireDaemonAck: true,
      },
      {
        notifyDaemonSessionStartedFn: async () => ({ error: 'No daemon running, no state file found' }),
        nowFn: () => 1_000,
        retryTimeoutMs: 0,
      },
    )).rejects.toThrow('Claude runtime readiness was not acknowledged by the daemon');
  });

  it('uses a longer default retry window when daemon autostart is enabled for terminal sessions', async () => {
    const previousAutostart = process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
    process.env.HAPPIER_SESSION_AUTOSTART_DAEMON = '1';

    try {
      let calls = 0;
      let now = 0;

      await reportSessionToDaemonIfRunning(
        { sessionId: 'session-5', metadata: metadataStub },
        {
          notifyDaemonSessionStartedFn: async () => {
            calls++;
            return { error: 'No daemon running, no state file found' };
          },
          sleepFn: async (ms) => {
            now += ms;
          },
          nowFn: () => now,
          retryIntervalMs: 10_000,
        },
      );

      // With daemon autostart enabled we should keep retrying past the old 10s terminal window:
      // attempt at t=0, 10s, 20s, 30s (then stop).
      expect(calls).toBe(4);
    } finally {
      if (previousAutostart === undefined) delete process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
      else process.env.HAPPIER_SESSION_AUTOSTART_DAEMON = previousAutostart;
    }
  });
});
