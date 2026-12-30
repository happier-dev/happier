import { describe, expect, it, vi } from 'vitest';
import * as tmp from 'tmp';
import { configuration } from '@/configuration';
import { readTerminalHostAttachmentState } from '@/terminal/attachment/terminalAttachmentInfo';

import {
  admitPersistedTakeoverBeforeRuntime,
  reportPersistedTakeoverRuntimeBound,
  reportSessionToDaemonIfRunning,
  resolveTerminalAttachmentPersistenceBinding,
  persistTerminalAttachmentInfoIfNeeded,
  sendTerminalFallbackMessageIfNeeded,
} from '@/agent/runtime/startupSideEffects';
import type { Metadata } from '@/api/types';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';

const metadataStub = {} as Metadata;
const publisherPrecondition = {
  machineId: 'machine-1',
  committedFenceMs: 1,
  publisherGeneration: '1',
} as const;

describe('startup side effects: daemon session reporting retry', () => {
  it('reports the runner’s current version and Home for a retained Session snapshot', async () => {
    const retainedHome = `${configuration.happyHomeDir}-before-move`;
    const metadata = { ...metadataStub, happyHomeDir: retainedHome, version: '0.2.29' };
    let report: Metadata | undefined;

    await reportSessionToDaemonIfRunning({ sessionId: 'session-reopened-after-home-move', metadata }, {
      notifyDaemonSessionStartedFn: async (_sessionId, reported) => {
        report = reported;
        return { status: 'ok' };
      },
    });

    expect(report).toMatchObject({ happyHomeDir: configuration.happyHomeDir, version: configuration.currentCliVersion });
    expect(metadata).toMatchObject({ happyHomeDir: retainedHome, version: '0.2.29' });
  });

  it('uses each hosted Session report policy at the daemon HTTP boundary', async () => {
    const timeouts = await Promise.all([321, 654].map(timeoutMs => runInHostedSessionScope({
      environment: { HAPPIER_DAEMON_REPORT_SESSION_HTTP_TIMEOUT_MS: String(timeoutMs) },
    }, async () => {
      let observed: number | null | undefined;
      await reportSessionToDaemonIfRunning({ sessionId: `scoped-report-${timeoutMs}`, metadata: metadataStub }, {
        notifyDaemonSessionStartedFn: async (_sessionId, _metadata, options) => {
          observed = options?.timeoutMs;
          return {};
        },
      });
      return observed;
    })));
    expect(timeouts).toEqual([321, 654]);
  });

  it.each([
    ['herdr', 'terminal', 3],
    ['herdr', 'daemon', 2],
    ['tmux', 'terminal', 2],
  ] as const)('persists %s with %s launch ownership', async (mode, startedBy, version) => {
    const dir = tmp.dirSync({ unsafeCleanup: true });
    const home = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!;
    Object.defineProperty(configuration, 'happyHomeDir', { ...home, value: dir.name });
    const terminal: NonNullable<Metadata['terminal']> = {
      mode,
      ...(mode === 'herdr'
        ? { herdr: { sessionName: 'work', socketPath: '/tmp/work.sock', terminalId: 'term_42', paneId: 'w1:p2' } }
        : { tmux: { target: 'work:w1' } }),
      controlServiceabilityV1: { v: 1, attachmentId: 'attachment-current', state: 'servable', observedAt: 1 },
    };
    try {
      await persistTerminalAttachmentInfoIfNeeded({ sessionId: 'current-terminal', terminal, startedBy });
      expect(await readTerminalHostAttachmentState({ happyHomeDir: dir.name, sessionId: 'current-terminal' })).toMatchObject({
        status: 'present',
        info: {
          version,
          ...(version === 3 ? { lifecycle: 'borrowed' } : {}),
          attachmentId: 'attachment-current',
          handle: mode === 'herdr' ? { kind: 'herdr', terminalId: 'term_42' } : { kind: 'tmux', paneId: 'w1' },
        },
      });
    } finally {
      Object.defineProperty(configuration, 'happyHomeDir', home);
      dir.removeCallback();
    }
  });

  it('resolves the existing bound tmux identity for local host persistence', () => {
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
      { startedBy: 'terminal', happyHomeDir: configuration.happyHomeDir, version: configuration.currentCliVersion },
      { ...latestMetadata, happyHomeDir: configuration.happyHomeDir, version: configuration.currentCliVersion },
    ]);
  });

  it('coalesces concurrent reports for one session and retries with the latest metadata and strongest readiness requirement', async () => {
    let releaseFirstAttempt!: (value: { error?: string }) => void;
    const firstAttempt = new Promise<{ error?: string }>((resolve) => {
      releaseFirstAttempt = resolve;
    });
    const observedMetadata: Metadata[] = [];
    let calls = 0;
    let now = 0;
    const notifyDaemonSessionStartedFn = vi.fn(async (_sessionId: string, metadata: Metadata) => {
      observedMetadata.push(metadata);
      calls += 1;
      if (calls === 1) return await firstAttempt;
      return {};
    });
    const deps = {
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
      deps,
    );
    await vi.waitFor(() => expect(notifyDaemonSessionStartedFn).toHaveBeenCalledTimes(1));
    const latestMetadata = { startedBy: 'daemon', claudeSessionId: 'claude-current' } as Metadata;
    const second = reportSessionToDaemonIfRunning(
      { sessionId: 'session-coalesced', metadata: latestMetadata, requireDaemonAck: true },
      deps,
    );

    releaseFirstAttempt({ error: 'No daemon running, no state file found' });
    await Promise.all([first, second]);

    expect(notifyDaemonSessionStartedFn).toHaveBeenCalledTimes(2);
    expect(observedMetadata).toEqual([
      { startedBy: 'terminal', happyHomeDir: configuration.happyHomeDir, version: configuration.currentCliVersion },
      { ...latestMetadata, happyHomeDir: configuration.happyHomeDir, version: configuration.currentCliVersion },
    ]);
  });

  it('admits the terminal fallback notice through committed transcript delivery', async () => {
    const sendSessionEvent = vi.fn();
    const enqueueSessionEventCommitted = vi.fn(async () => ({
      persisted: true,
      delivered: false,
    }));

    await sendTerminalFallbackMessageIfNeeded({
      session: {
        sendSessionEvent,
        enqueueSessionEventCommitted,
      } as never,
      terminal: {
        mode: 'plain',
        requested: 'tmux',
        fallbackReason: 'tmux is unavailable',
      },
    });

    expect(enqueueSessionEventCommitted).toHaveBeenCalledWith({
      type: 'message',
      message: expect.stringContaining("couldn't be started in tmux"),
    });
    expect(sendSessionEvent).not.toHaveBeenCalled();
  });

  it('requires one exact daemon acknowledgement for persisted-takeover admission', async () => {
    const notifyDaemonSessionStartedFn = vi.fn(async () => ({ status: 'ok' as const }));

    await admitPersistedTakeoverBeforeRuntime({
      sessionId: 'session-takeover',
      metadata: { startedBy: 'daemon', version: '0.2.29' } as Metadata,
      correlation: {
        mode: 'persisted' as const,
        operationId: 'operation-1',
        attemptId: 'attempt-1',
        publisherPrecondition,
      },
    }, {
      notifyDaemonSessionStartedFn,
      reportAttemptTimeoutMs: 1_234,
    });

    expect(notifyDaemonSessionStartedFn).toHaveBeenCalledWith(
      'session-takeover',
      { startedBy: 'daemon', version: configuration.currentCliVersion },
      {
        timeoutMs: 1_234,
        persistedTakeoverAdmission: {
          mode: 'persisted',
          operationId: 'operation-1',
          attemptId: 'attempt-1',
          publisherPrecondition,
          phase: 'admit',
        },
      },
    );
  });

  it('reports runtime_bound through the same exact private request', async () => {
    const notifyDaemonSessionStartedFn = vi.fn(async () => ({ status: 'ok' as const }));

    await reportPersistedTakeoverRuntimeBound({
      sessionId: 'session-takeover',
      metadata: { startedBy: 'daemon', version: '0.2.29' } as Metadata,
      correlation: {
        mode: 'persisted' as const,
        operationId: 'operation-1',
        attemptId: 'attempt-1',
        publisherPrecondition,
      },
    }, {
      notifyDaemonSessionStartedFn,
      reportAttemptTimeoutMs: 1_234,
    });

    expect(notifyDaemonSessionStartedFn).toHaveBeenCalledWith(
      'session-takeover',
      { startedBy: 'daemon', version: configuration.currentCliVersion },
      {
        timeoutMs: 1_234,
        persistedTakeoverAdmission: {
          mode: 'persisted',
          operationId: 'operation-1',
          attemptId: 'attempt-1',
          publisherPrecondition,
          phase: 'runtime_bound',
        },
      },
    );
  });

  it('retries one ambiguous runtime_bound response with the exact same attempt', async () => {
    const notifyDaemonSessionStartedFn = vi.fn()
      .mockResolvedValueOnce({
        error: 'Request failed: /session-started, response ended before acknowledgement',
      })
      .mockResolvedValueOnce({ status: 'ok' as const });
    const report = {
      sessionId: 'session-takeover',
      metadata: { startedBy: 'daemon' } as Metadata,
      correlation: {
        mode: 'persisted' as const,
        operationId: 'operation-1',
        attemptId: 'attempt-1',
        publisherPrecondition,
      },
    };

    await reportPersistedTakeoverRuntimeBound(report, {
      notifyDaemonSessionStartedFn,
      reportAttemptTimeoutMs: 1_234,
    });

    expect(notifyDaemonSessionStartedFn).toHaveBeenCalledTimes(2);
    expect(notifyDaemonSessionStartedFn).toHaveBeenNthCalledWith(
      1,
      'session-takeover',
      { startedBy: 'daemon', version: configuration.currentCliVersion },
      {
        timeoutMs: 1_234,
        persistedTakeoverAdmission: {
          mode: 'persisted',
          operationId: 'operation-1',
          attemptId: 'attempt-1',
          publisherPrecondition,
          phase: 'runtime_bound',
        },
      },
    );
    expect(notifyDaemonSessionStartedFn).toHaveBeenNthCalledWith(
      2,
      'session-takeover',
      { startedBy: 'daemon', version: configuration.currentCliVersion },
      {
        timeoutMs: 1_234,
        persistedTakeoverAdmission: {
          mode: 'persisted',
          operationId: 'operation-1',
          attemptId: 'attempt-1',
          publisherPrecondition,
          phase: 'runtime_bound',
        },
      },
    );
  });

  it('fails runtime_bound closed after one bounded identical retry', async () => {
    const notifyDaemonSessionStartedFn = vi.fn(async () => ({
      error: 'Request failed: /session-started, response ended before acknowledgement',
    }));

    await expect(reportPersistedTakeoverRuntimeBound({
      sessionId: 'session-takeover',
      metadata: { startedBy: 'daemon' } as Metadata,
      correlation: {
        mode: 'persisted',
        operationId: 'operation-1',
        attemptId: 'attempt-1',
        publisherPrecondition,
      },
    }, {
      notifyDaemonSessionStartedFn,
      reportAttemptTimeoutMs: 1_234,
    })).rejects.toMatchObject({
      code: 'persisted_takeover_admission_ambiguous',
    });

    expect(notifyDaemonSessionStartedFn).toHaveBeenCalledTimes(2);
  });

  it('fails persisted-takeover admission closed on a 503 or ambiguous response', async () => {
    await expect(admitPersistedTakeoverBeforeRuntime({
      sessionId: 'session-takeover',
      metadata: { startedBy: 'daemon' } as Metadata,
      correlation: {
        mode: 'persisted',
        operationId: 'operation-1',
        attemptId: 'attempt-1',
        publisherPrecondition,
      },
    }, {
      notifyDaemonSessionStartedFn: async () => ({
        error: 'Request failed: /session-started, HTTP 503',
        errorCode: 'persisted_takeover_admission_failed',
      }),
    })).rejects.toMatchObject({
      code: 'persisted_takeover_admission_failed',
    });
  });

  it('retries transient daemon-unavailable errors and succeeds', async () => {
    const errors = [
      { error: 'No daemon running, no state file found' },
      { error: 'No daemon running, no state file found' },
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

  it.each([
    ['daemon', ''],
    ['terminal', ''],
    ['terminal', 'yes'],
  ] as const)('preserves report environment overrides for %s starts with autostart=%s', async (startedBy, autostart) => {
    vi.stubEnv('HAPPIER_SESSION_AUTOSTART_DAEMON', autostart);
    vi.stubEnv('HAPPIER_DAEMON_REPORT_SESSION_RETRY_TIMEOUT_MS', ' 250000 ');
    vi.stubEnv('HAPPIER_DAEMON_REPORT_SESSION_RETRY_INTERVAL_MS', '5');
    vi.stubEnv('HAPPIER_DAEMON_REPORT_SESSION_HTTP_TIMEOUT_MS', '50000');
    let now = 0;
    const attemptTimeouts: Array<number | undefined> = [];
    const retryIntervals: number[] = [];
    try {
      await reportSessionToDaemonIfRunning({
        sessionId: `session-env-${startedBy}-${autostart}`,
        metadata: { startedBy } as Metadata,
      }, {
        notifyDaemonSessionStartedFn: async (_sessionId, _metadata, options) => {
          attemptTimeouts.push(options?.timeoutMs ?? undefined);
          return { error: 'No daemon running, no state file found' };
        },
        sleepFn: async (ms) => {
          retryIntervals.push(ms);
          now += 60_000;
        },
        nowFn: () => now,
      });

      expect(attemptTimeouts).toEqual([30_000, 30_000, 30_000]);
      expect(retryIntervals).toEqual([50, 50]);
      expect(now).toBe(120_000);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('slows repeated reconciliation failures and retries promptly again if the daemon goes away', async () => {
    let now = 0;
    const attempts: number[] = [];
    await reportSessionToDaemonIfRunning(
      { sessionId: 'reconciliation-backoff', metadata: metadataStub, requireDaemonAck: true },
      {
        notifyDaemonSessionStartedFn: async () => {
          attempts.push(now);
          if (attempts.length >= 7) return { status: 'ok' };
          if (attempts.length >= 5) return { error: 'No daemon running' };
          return {
            error: 'Request failed: /session-started, HTTP 503 (session_startup_reconciliation_failed)',
            errorCode: 'session_startup_reconciliation_failed',
          };
        },
        sleepFn: async (ms) => { now += ms; },
        nowFn: () => now,
        retryTimeoutMs: 5_000,
        retryIntervalMs: 250,
      },
    );
    expect(attempts).toEqual([0, 250, 750, 1_750, 3_750, 4_000, 4_250]);
  });

  it('throws after bounded retries when daemon readiness acknowledgement is required', async () => {
    let calls = 0;
    let now = 0;

    await expect(reportSessionToDaemonIfRunning(
      {
        sessionId: 'session-required-readiness',
        metadata: { startedBy: 'daemon' } as Metadata,
        requireDaemonAck: true,
      },
      {
        notifyDaemonSessionStartedFn: async () => {
          calls++;
          return { error: 'Request failed with status code 503' };
        },
        sleepFn: async (ms) => {
          now += ms;
        },
        nowFn: () => now,
        retryTimeoutMs: 200,
        retryIntervalMs: 100,
      },
    )).rejects.toThrow('Daemon session readiness was not acknowledged');

    expect(calls).toBe(3);
  });

  it('keeps terminal and attach-style daemon reporting best effort by default', async () => {
    await expect(reportSessionToDaemonIfRunning(
      {
        sessionId: 'session-best-effort',
        metadata: { startedBy: 'terminal' } as Metadata,
      },
      {
        notifyDaemonSessionStartedFn: async () => {
          throw new Error('non-transient observer failure');
        },
        retryTimeoutMs: 0,
      },
    )).resolves.toBeUndefined();
  });
});
