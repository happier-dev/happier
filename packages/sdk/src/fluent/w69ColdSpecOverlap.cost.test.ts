import { describe, expect, it, vi } from 'vitest';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const tracker = vi.hoisted(() => ({
  active: 0,
  peak: 0,
  specLoads: [] as string[],
}));

vi.mock('../actions/loadPublicActionSpec.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../actions/loadPublicActionSpec.js')>();
  return {
    ...actual,
    loadSdkActionSpec: async (actionId: string) => {
      tracker.specLoads.push(actionId);
      tracker.active += 1;
      tracker.peak = Math.max(tracker.peak, tracker.active);
      await delay(25);
      tracker.active -= 1;
      return {
        id: actionId,
        surfaces: { api: true },
        inputSchema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
        outputSchema: { safeParse: (value: unknown) => ({ success: true as const, data: value }) },
      } as unknown as Awaited<ReturnType<typeof actual.loadSdkActionSpec>>;
    },
  };
});

import { createSessions } from './sessions.js';

describe('W69 SDK cold ActionSpec overlap cost contract', () => {
  it('overlaps loadSdkActionSpec(session.spawn_new) with agents.backends.list during sessions.spawn', async () => {
    tracker.active = 0;
    tracker.peak = 0;
    tracker.specLoads.length = 0;

    const sessions = createSessions({
      execute: (async (actionId: string) => {
        if (actionId === 'agents.backends.list') {
          tracker.active += 1;
          tracker.peak = Math.max(tracker.peak, tracker.active);
          await delay(25);
          tracker.active -= 1;
          return {
            items: [{ agentId: 'claude', enabled: true, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }],
          };
        }
        throw new Error(`unexpected execute: ${actionId}`);
      }) as never,
      spawn: async () => ({
        requestId: 'spawn-1',
        result: {
          type: 'success',
          sessionId: 'sess-1',
          initialInput: { status: 'accepted' },
        },
      }) as never,
      followTranscript: (() => { throw new Error('unused'); }) as never,
      requireSessionId: (id) => id,
      live: async () => { throw new Error('unused'); },
    });

    const session = await sessions.spawn({ agent: 'claude', directory: '/tmp' } as never);
    expect(session.id).toBe('sess-1');
    // Before fix: agents.backends.list awaited before loadSdkActionSpec(session.spawn_new) (peak === 1).
    // After fix: spec load starts concurrently with agents.backends.list (peak === 2).
    expect(tracker.peak).toBe(2);
  });

  it('overlaps loadSdkActionSpec(session.transcript.get) with execution.run.get during runs.history', async () => {
    tracker.active = 0;
    tracker.peak = 0;
    tracker.specLoads.length = 0;

    const sessions = createSessions({
      execute: (async (actionId: string) => {
        if (actionId === 'execution.run.get') {
          tracker.active += 1;
          tracker.peak = Math.max(tracker.peak, tracker.active);
          await delay(25);
          tracker.active -= 1;
          return { run: { sidechainId: 'sc-1' } };
        }
        if (actionId === 'session.transcript.get') {
          return { ok: true, items: [], hasMore: false, nextCursor: null };
        }
        throw new Error(`unexpected execute: ${actionId}`);
      }) as never,
      spawn: async () => { throw new Error('unused'); },
      followTranscript: (() => { throw new Error('unused'); }) as never,
      requireSessionId: (id) => id,
      live: async () => { throw new Error('unused'); },
    });

    const history = await sessions.get('sess-1').runs.get('run-1').history();
    expect((history as { ok: boolean }).ok).toBe(true);
    // Before fix: execution.run.get awaited before loadSdkActionSpec(session.transcript.get) (peak === 1).
    // After fix: spec load overlaps with execution.run.get (peak === 2).
    expect(tracker.peak).toBe(2);
  });
});
