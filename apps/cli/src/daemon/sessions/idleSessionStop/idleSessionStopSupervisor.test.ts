import { describe, expect, it } from 'vitest';

import type { StopSessionResult } from '../stopSessionContract';
import { createIdleSessionStopSupervisor, type IdleStopTrackedSession } from './idleSessionStopSupervisor';

const MINUTE = 60_000;

function harness(input: {
  minutes: number | null;
  sessions: IdleStopTrackedSession[];
  confirmIdle?: (sessionId: string) => Promise<boolean>;
  stopSession?: (sessionId: string) => Promise<StopSessionResult>;
}) {
  let now = 0;
  const confirmed: string[] = [];
  const stopped: string[] = [];
  const supervisor = createIdleSessionStopSupervisor({
    nowMs: () => now,
    readIdleStopMinutes: () => input.minutes,
    listTrackedSessions: () => input.sessions,
    confirmIdle: async (sessionId) => {
      confirmed.push(sessionId);
      return input.confirmIdle ? await input.confirmIdle(sessionId) : true;
    },
    stopSession: async (sessionId) => {
      stopped.push(sessionId);
      return input.stopSession ? await input.stopSession(sessionId) : { status: 'stopped' };
    },
  });
  return {
    supervisor,
    confirmed,
    stopped,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('idle session stop supervisor', () => {
  it('stops a session only after it has been idle for the configured minutes', async () => {
    const h = harness({ minutes: 30, sessions: [{ sessionId: 's1' }] });
    await h.supervisor.tick();
    h.advance(29 * MINUTE);
    await h.supervisor.tick();
    expect(h.stopped).toEqual([]);
    h.advance(1 * MINUTE);
    await h.supervisor.tick();
    expect(h.stopped).toEqual(['s1']);
  });

  it('makes no confirmation reads and stops nothing while the setting is off', async () => {
    const h = harness({ minutes: null, sessions: [{ sessionId: 's1' }] });
    await h.supervisor.tick();
    h.advance(24 * 60 * MINUTE);
    await h.supervisor.tick();
    expect(h.confirmed).toEqual([]);
    expect(h.stopped).toEqual([]);
  });

  it('treats an open turn and recorded turn activity as activity that restarts the idle clock', async () => {
    const session: IdleStopTrackedSession = { sessionId: 's1', activeTurnId: 't1' };
    const h = harness({ minutes: 30, sessions: [session] });
    await h.supervisor.tick();
    h.advance(45 * MINUTE);
    await h.supervisor.tick();
    expect(h.confirmed).toEqual([]);
    delete session.activeTurnId;
    h.supervisor.recordActivity('s1');
    h.advance(29 * MINUTE);
    await h.supervisor.tick();
    expect(h.stopped).toEqual([]);
    h.advance(1 * MINUTE);
    await h.supervisor.tick();
    expect(h.stopped).toEqual(['s1']);
  });

  it('keeps a session the server does not confirm as idle and waits a full period before asking again', async () => {
    const h = harness({ minutes: 30, sessions: [{ sessionId: 's1' }], confirmIdle: async () => false });
    await h.supervisor.tick();
    h.advance(30 * MINUTE);
    await h.supervisor.tick();
    expect(h.confirmed).toEqual(['s1']);
    h.advance(29 * MINUTE);
    await h.supervisor.tick();
    expect(h.confirmed).toEqual(['s1']);
    expect(h.stopped).toEqual([]);
  });

  it('retries an incomplete idle stop without clearing the stop ownership marker', async () => {
    const session: IdleStopTrackedSession = { sessionId: 's1' };
    let attempts = 0;
    const h = harness({
      minutes: 30,
      sessions: [session],
      stopSession: async () => {
        attempts += 1;
        session.stopRequested = true;
        return attempts === 1
          ? { status: 'incomplete', reason: 'runner_signal_incomplete' }
          : { status: 'stopped' };
      },
    });

    await h.supervisor.tick();
    h.advance(30 * MINUTE);
    await h.supervisor.tick();
    expect(attempts).toBe(1);
    expect(session.stopRequested).toBe(true);

    await h.supervisor.tick();
    expect(attempts).toBe(2);
    expect(session.stopRequested).toBe(true);
  });

  it('does not stop a session whose state changed while its idle check was in flight', async () => {
    type Harness = ReturnType<typeof harness> & { setMinutes: (m: number | null) => void };
    const changes: Array<(h: Harness, session: IdleStopTrackedSession) => void> = [
      (h) => h.supervisor.recordActivity('s1'),
      (_h, session) => {
        session.activeTurnId = 't2';
      },
      (_h, session) => {
        session.stopRequested = true;
      },
      (h) => {
        h.setMinutes(null);
      },
    ];
    for (const change of changes) {
      const session: IdleStopTrackedSession = { sessionId: 's1' };
      const input = { minutes: 30 as number | null, sessions: [session] };
      let h!: Harness;
      const base = harness({
        ...input,
        get minutes() {
          return input.minutes;
        },
        confirmIdle: async () => {
          change(h, session);
          return true;
        },
      });
      h = Object.assign(base, { setMinutes: (m: number | null) => { input.minutes = m; } });
      await h.supervisor.tick();
      h.advance(30 * MINUTE);
      await h.supervisor.tick();
      expect(h.confirmed).toEqual(['s1']);
      expect(h.stopped).toEqual([]);
    }
  });

  it('does not stop a session that is no longer due when the setting grows during the idle check', async () => {
    const session: IdleStopTrackedSession = { sessionId: 's1' };
    const input = { minutes: 30 as number | null, sessions: [session] };
    const h = harness({
      ...input,
      get minutes() {
        return input.minutes;
      },
      confirmIdle: async () => {
        input.minutes = 24 * 60;
        return true;
      },
    });
    await h.supervisor.tick();
    h.advance(30 * MINUTE);
    await h.supervisor.tick();
    expect(h.confirmed).toEqual(['s1']);
    expect(h.stopped).toEqual([]);
  });

  it('still completes a retry of an incomplete stop even when the setting grows', async () => {
    const session: IdleStopTrackedSession = { sessionId: 's1' };
    const input = { minutes: 30 as number | null, sessions: [session] };
    let attempts = 0;
    const h = harness({
      ...input,
      get minutes() {
        return input.minutes;
      },
      stopSession: async () => {
        attempts += 1;
        session.stopRequested = true;
        return attempts === 1
          ? { status: 'incomplete', reason: 'runner_signal_incomplete' }
          : { status: 'stopped' };
      },
    });
    await h.supervisor.tick();
    h.advance(30 * MINUTE);
    await h.supervisor.tick();
    expect(attempts).toBe(1);
    input.minutes = 24 * 60;
    await h.supervisor.tick();
    expect(attempts).toBe(2);
  });

  it('does not process a session already reserved by an overlapping tick', async () => {
    const sessionA: IdleStopTrackedSession = { sessionId: 'a' };
    const sessionB: IdleStopTrackedSession = { sessionId: 'b' };
    let releaseConfirm!: () => void;
    const confirmBarrier = new Promise<void>((resolve) => {
      releaseConfirm = resolve;
    });
    const h = harness({
      minutes: 30,
      sessions: [sessionA, sessionB],
      confirmIdle: async (sessionId) => {
        if (sessionId === 'a') await confirmBarrier;
        return true;
      },
    });
    await h.supervisor.tick();
    h.advance(30 * MINUTE);
    const firstTick = h.supervisor.tick();
    // Yield so the first tick selects both sessions and parks inside confirmIdle('a').
    await Promise.resolve();
    await h.supervisor.tick();
    releaseConfirm();
    await firstTick;
    expect(h.confirmed).toEqual(['a', 'b']);
    expect(h.stopped).toEqual(['a', 'b']);
  });

  it('skips sessions without an id or with a stop already requested', async () => {
    const h = harness({
      minutes: 30,
      sessions: [{ sessionId: null }, { sessionId: 's2', stopRequested: true }],
    });
    await h.supervisor.tick();
    h.advance(60 * MINUTE);
    await h.supervisor.tick();
    expect(h.confirmed).toEqual([]);
    expect(h.stopped).toEqual([]);
  });

  it('keeps going when a confirmation fails and retries only after another full period', async () => {
    let calls = 0;
    const h = harness({
      minutes: 30,
      sessions: [{ sessionId: 's1' }, { sessionId: 's2' }],
      confirmIdle: async (sessionId) => {
        calls += 1;
        if (sessionId === 's1') throw new Error('network');
        return true;
      },
    });
    await h.supervisor.tick();
    h.advance(30 * MINUTE);
    await h.supervisor.tick();
    expect(h.stopped).toEqual(['s2']);
    h.advance(10 * MINUTE);
    await h.supervisor.tick();
    expect(calls).toBe(2);
  });
});
