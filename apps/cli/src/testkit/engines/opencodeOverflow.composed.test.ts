import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';

import { openSession, startRun } from './host';
import { withOpenCodeEngine } from './opencode';
import recording from './recordings/opencode-overflow-copy.json';

const completed = { status: 'completed', reason: '' };
const recovery = 'SESSION RECOVERED: The retained note is amber.';
const idle = recording.recovered.slice(-2);

function replayAt(frames: readonly unknown[], start: number): readonly unknown[] {
  return JSON.parse(JSON.stringify(frames), (_key, value: unknown) =>
    typeof value === 'number' && value >= 1798359583184 ? start + value - 1798359583184 : value);
}

describe.each([['Session', openSession], ['Run', startRun]] as const)('attached OpenCode 1.19.6 in a %s', (_surface, open) => {
  it('keeps the original fourth turn when overflow compaction copies its input', () => withOpenCodeEngine(async ({ vendor, ...engine }) => {
    const warmUp = (index: number) => `Note ${index}: amber. ${'Inventory items. '.repeat(600)}`;
    const conversation = await open({ ...engine, vendor }, warmUp(1));
    try {
      for (let index = 1; index <= 3; index++) {
        if (index > 1) await conversation.send(warmUp(index));
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(index));
        await vendor.say('The retained note is amber.');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(completed);
        await vi.waitFor(() => expect(conversation.working).toBe(false));
      }
      const history = vendor.holdNextHistoryRead();
      const sending = conversation.send('Answer with the color retained from the inventory.');
      void sending.catch(() => undefined);
      try {
        await Promise.race([history.requested, sending.then(() => history.requested)]);
        const start = Date.now();
        const clock = performance.now();
        // Keep the relative SSE event times and move provider row timestamps together.
        // Release the blocked history GET once both prompt rows are visible, before idle.
        const replay = async (frames: readonly { offsetMs: number }[]) => {
          for (const frame of frames) {
            const remaining = clock + frame.offsetMs - performance.now();
            if (remaining > 0) await delay(remaining);
            await vendor.replay!(replayAt([frame], start));
          }
        };
        await replay(recording.beforeCompaction);
        await replay(recording.compaction);
        await replay(recording.recovered.slice(0, -idle.length));
        history.release();
        await replay(idle);
        await sending;
        expect(await conversation.outcome()).toEqual(completed);
        if ('readOutcomes' in conversation) expect(conversation.readOutcomes()).toEqual(Array(4).fill(completed));
        // A detached Run publishes its retained transcript independently of its terminal outcome.
        const rows = await vi.waitFor(() => {
          const { rows } = conversation.readAppTranscriptSources();
          const recoveryRows = rows.filter(row => row.role === 'agent' && row.content.some(part => part.type === 'text' && part.text === recovery));
          expect(recoveryRows).toHaveLength(1);
          return rows;
        });
        expect(JSON.stringify(rows)).not.toContain('SESSION INTERNAL COMPACTION');
      } finally {
        history.release();
      }
    } finally {
      await conversation.dispose();
    }
  }, 'attached-healthy'), 20_000);

  it.each([
    ['never starts', 'Context too long: maximum context length exceeded.'],
    ['fails', 'The model refused the compaction summary.'],
  ] as const)('reports the provider reason when compaction %s and OpenCode goes idle', (result, reason) => withOpenCodeEngine(async engine => {
    const conversation = await open(engine, 'Remember the inventory.');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const start = Date.now();
      const frames: unknown[] = [...recording.beforeCompaction];
      if (result === 'fails') {
        frames.push(...recording.compaction.slice(0, 4));
        const summary = recording.compaction[3]!.properties.info!;
        const error = { name: 'UnknownError', data: { message: reason } };
        frames.push(
          { type: 'session.error', properties: { sessionID: '$conversation', error } },
          { type: 'message.updated', properties: { info: { ...summary, error, time: { ...summary.time, completed: 1798359583277 } } } },
        );
      }
      await engine.vendor.replay!(replayAt([...frames, ...idle], start));
      expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(reason) });
      if ('readOutcomes' in conversation) expect(conversation.readOutcomes()).toHaveLength(1);
    } finally {
      await conversation.dispose();
    }
  }, 'attached-healthy'), 20_000);
});

it('fails a reopened OpenCode 1 turn that only finishes compaction and accepts a manual resend', () => withOpenCodeEngine(async engine => {
  const { vendor } = engine;
  const initial = await openSession(engine, 'First message');
  let reopened: Awaited<ReturnType<typeof openSession>> | undefined;
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    await vendor.say('Ready.');
    await vendor.finishTurn();
    expect(await initial.outcome()).toEqual(completed);

    const message = 'MSGC';
    const conversation = reopened = await initial.reopen(message);
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    expect(vendor.prompts[1]?.conversation).toBe(vendor.prompts[0]?.conversation);

    // oc1-compact-cut.wire.jsonl:238–254. The new user message is the direct parent
    // of the summary, then the provider goes idle without an ordinary assistant answer.
    const now = Date.now();
    const info = {
      id: '$assistant', sessionID: '$conversation', parentID: '$user', role: 'assistant',
      mode: 'compaction', agent: 'compaction', summary: true,
    };
    await vendor.replay!([
      { type: 'message.updated', properties: { info: { ...info, time: { created: now } } } },
      { type: 'message.part.updated', properties: { part: {
        id: 'prt_summary', sessionID: '$conversation', messageID: '$assistant', type: 'text',
        text: 'Internal summary', time: { start: now, end: now + 1 },
      } } },
      { type: 'message.updated', properties: { info: {
        ...info, time: { created: now, completed: now + 2 }, finish: 'stop',
      } } },
      { type: 'session.compacted', properties: { sessionID: '$conversation' } },
      { type: 'session.status', properties: { sessionID: '$conversation', status: { type: 'idle' } } },
      { type: 'session.idle', properties: { sessionID: '$conversation' } },
    ]);
    await vi.waitFor(() => expect(conversation.readOutcomes()).toEqual([
      { status: 'failed', reason: expect.stringMatching(/send.*again/i) },
    ]));
    expect(vendor.prompts).toHaveLength(2);
    expect(conversation.shown()).not.toContain('Internal summary');

    await conversation.send(message);
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
    await vendor.say('Resend answered.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(completed);
    expect(conversation.shown()).toContain('Resend answered.');
  } finally {
    await (reopened ?? initial).dispose();
  }
}, 'attached-healthy'));
