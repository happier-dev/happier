import { expect, it, vi } from 'vitest';

import { withKiloEngine } from './acp';
import { openSession } from './host';

const chunk = (messageId: string, text: string) => ({
  method: 'session/update', params: { sessionId: '$conversation',
    update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } },
});

it('shows the reply arriving between prompts in transcript order', () => withKiloEngine(async engine => {
  const { vendor } = engine;
  let session = await openSession(engine, 'Launch a background helper');
  const answers = () => session.readAppTranscriptSources().rows
    .filter(row => row.role === 'agent')
    .flatMap(row => row.content.flatMap(part => part.type === 'text' && part.text.startsWith('SAY')
      ? [{ text: part.text, turnId: row.meta?.runtimeTurnId }] : []));
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    // The audit recording sends the second chunk after the prompt RPC returned.
    await vendor.replay!([
      chunk('msg_2bb7ce9d60010btqPYPGbkYZbP', 'SAYMAIN1.'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
      chunk('msg_2bb7d0d52001NIZXcZV6f6J64A', 'SAYMAIN2.'),
    ]);
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => expect(answers()).toEqual([
      { text: 'SAYMAIN1.', turnId: expect.any(String) },
      { text: 'SAYMAIN2.', turnId: null },
    ]), { timeout: 5_000 });

    // The audit gave the writer eight seconds before the next prompt.
    await vi.waitFor(() => expect(session.shown()).toContain('SAYMAIN2.'), { timeout: 5_000 });
    await session.send('MSGB and now?');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    await vendor.replay!([
      chunk('msg_2bb7d2fe1001zTOGlpoyex0s1c', 'SAYMSGB.'),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    const recorded = answers();
    expect(recorded).toEqual([
      { text: 'SAYMAIN1.', turnId: expect.any(String) },
      { text: 'SAYMAIN2.', turnId: null },
      { text: 'SAYMSGB.', turnId: expect.any(String) },
    ]);
    expect(recorded[2]?.turnId).not.toBe(recorded[0]?.turnId);

    session = await session.reopen('Open the same conversation again');
    await vi.waitFor(() => expect(vendor.prompts[2]?.resumed).toBe(vendor.prompts[0]?.conversation));
    await vendor.say('Reopened.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(answers()).toEqual(recorded);
  } finally { await session.dispose(); }
}));

it.each([
  { ending: 'Stop', stopReason: 'cancelled', status: 'cancelled' },
  { ending: 'normal completion', stopReason: 'end_turn', status: 'completed' },
])('discards trailing chunks of the same reply after $ending', ({ stopReason, status }) => withKiloEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession(engine, 'Launch a background helper');
  const replyId = 'msg_2bb7ce9d60010btqPYPGbkYZbP';
  const backgroundId = 'msg_2bb7d0d52001NIZXcZV6f6J64A';
  const transcript = () => JSON.stringify(session.readAppTranscriptSources().rows);
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    await vendor.replay!([chunk(replyId, 'SAYMAIN1.')]);
    await vi.waitFor(() => expect(transcript()).toContain('SAYMAIN1.'));

    const tail = [
      { id: '$prompt', result: { stopReason } },
      chunk(replyId, 'LATE SAME REPLY'),
      ...(status === 'cancelled' ? [chunk(replyId, 'LATE AGAIN')] : []),
      chunk(backgroundId, 'SAYMAIN2.'),
    ];
    if (status === 'cancelled') {
      await vendor.replay!(tail, true);
      await session.stop();
    } else {
      await vendor.replay!(tail);
    }

    expect(await session.outcome()).toMatchObject({ status });
    await vi.waitFor(() => expect(session.shown()).toContain('SAYMAIN2.'), { timeout: 5_000 });
    expect(transcript()).toContain('SAYMAIN1.');
    expect(transcript()).not.toContain('LATE SAME REPLY');
    expect(transcript()).not.toContain('LATE AGAIN');
  } finally { await session.dispose(); }
}));
